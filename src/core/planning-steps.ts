import { z } from 'zod';
import { budgetCategory } from './budget-category';
import { dateNumber } from './dates';
import { factValidity } from './evidence-freshness';
import { fixedEventChecks } from './fixed-events';
import { segmentChoice } from './lodging';
import type { PlanningRun } from './planning-run';
import type { Source, TravelPlan, TripDraft } from './types';

export type PlanningStepId = 'overview' | `date:${string}` | 'verify' | 'commit';
export const dateStepId = (date: string): `date:${string}` => `date:${date}`;
const stepIdSchema = z.custom<PlanningStepId>(value => typeof value === 'string' && (
  value === 'overview' || value === 'verify' || value === 'commit' ||
  value.startsWith('date:') && Number.isFinite(dateNumber(value.slice(5)))
));
const fingerprintSchema = z.string().regex(/^p1:\d+:[a-f0-9]{16}$/);
export const confirmedPlanBaseSchema = z.object({ planRevision: z.number().int().nonnegative().safe(), specVersion: z.number().int().positive().safe() });
export type ConfirmedPlanBase = z.infer<typeof confirmedPlanBaseSchema>;
const reuseOutput = z.object({ specVersion: confirmedPlanBaseSchema.shape.specVersion, inputFingerprint: fingerprintSchema, outputId: fingerprintSchema });
const reuseOriginSchema = z.union([
  reuseOutput.extend({ runId: z.string().min(1).max(100) }), reuseOutput.extend(confirmedPlanBaseSchema.shape),
]);
export type PlanningReuseOrigin = z.infer<typeof reuseOriginSchema>;
const outputSchema = z.object({ inputFingerprint: fingerprintSchema, outputId: fingerprintSchema, reusedFrom: reuseOriginSchema.optional() });
const stepSchema = z.object({
  id: stepIdSchema,
  status: z.enum(['pending', 'running', 'passed', 'blocked', 'failed', 'skipped']),
  dependsOn: z.array(stepIdSchema).max(15),
  attempts: z.number().int().nonnegative(),
  inputFingerprint: fingerprintSchema,
  outputId: fingerprintSchema.optional(),
  reason: z.string().min(1).max(1200).optional(),
  priorOutput: outputSchema.optional(),
  reusedFrom: reuseOriginSchema.optional(),
}).refine(value => value.status !== 'passed' || !!value.outputId)
  .refine(value => !['blocked', 'failed', 'skipped'].includes(value.status) || !!value.reason);
export type PlanningStep = z.infer<typeof stepSchema>;
export type PlanningSteps = Partial<Record<PlanningStepId, PlanningStep>>;
export const planningStepsSchema = z.record(stepIdSchema, stepSchema).refine(
  steps => Object.keys(steps).length <= 17 && Object.entries(steps).every(([key, step]) => key === step?.id),
);

function stableObject(_key: string, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
const canonical = (input: unknown) => JSON.stringify(input, stableObject) ?? '';

/** Compact deterministic identity for local replay, never an authentication key. */
export function planningFingerprint(input: unknown): string {
  const text = canonical(input);
  let first = 2166136261, second = 5381;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  return `p1:${text.length}:${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}

type StepUpdate = Pick<PlanningStep, 'status' | 'inputFingerprint' | 'outputId' | 'reason' | 'priorOutput' | 'reusedFrom'> & { dependsOn?: PlanningStepId[] };
export function setPlanningStep(run: { steps?: PlanningSteps }, id: PlanningStepId, update: StepUpdate): void {
  const previous = run.steps?.[id];
  const priorOutput = update.status === 'passed' ? undefined : update.priorOutput ?? (
    previous?.outputId ? { inputFingerprint: previous.inputFingerprint, outputId: previous.outputId, reusedFrom: previous.reusedFrom } : previous?.priorOutput
  );
  const reusedFrom = update.status === 'passed' ? update.reusedFrom ??
    (previous?.inputFingerprint === update.inputFingerprint && previous?.outputId === update.outputId ? previous.reusedFrom : undefined) : undefined;
  const { dependsOn, ...status } = update;
  const dependencies: PlanningStepId[] = dependsOn ?? (id === 'overview' ? [] : id === 'commit' ? ['verify'] : id === 'verify'
    ? ['overview', ...Object.values(run.steps || {}).filter(step => step?.id.startsWith('date:')).map(step => step!.id).sort()]
    : ['overview']);
  run.steps = { ...run.steps, [id]: {
    id, dependsOn: dependencies, ...status, priorOutput, reusedFrom,
    attempts: (previous?.attempts ?? 0) + Number(update.status === 'running'),
    reason: update.reason?.slice(0, 1200),
  } };
}

type Overview = Omit<TravelPlan, 'days'>;
type Booking = Overview['bookings'][number];
type Option = Booking['options'][number];
type Day = TravelPlan['days'][number];
const bookingIdentity = (booking: Booking) => ({ id: booking.id, title: booking.title, city: booking.city, category: booking.category });
const selectedOption = (option: Option, optionIndex: number) => ({
  optionIndex, name: option.name, detail: option.detail, price: option.price, priceBasis: option.priceBasis, priceType: option.priceType,
  priceScope: option.priceScope, sourceIds: option.sourceIds, extras: option.extras, conditions: option.conditions,
  transportService: option.transportService && { ...option.transportService, quote: undefined },
});

function dateDemand(draft: TripDraft, date: string, confirmed = false) {
  const { startDate, endDate, startTime, endTime, fixedCommitments, ...routeDemand } = draft;
  return {
    routeDemand: confirmed ? routeDemand : { ...routeDemand, startDate, endDate },
    open: date === startDate ? startTime : undefined, close: date === endDate ? endTime : undefined,
    first: confirmed ? date === startDate : undefined, last: confirmed ? date === endDate : undefined,
    commitments: (fixedCommitments || []).filter(event => event.date === date),
  };
}

function bookingApplies(booking: Booking, option: Option, date: string) {
  const service = booking.category === 'transport' && option.transportService;
  return !service || (date >= service.departure.date && date <= service.arrival.date);
}

/** Reuse depends on the decisions that can affect this date, not a new
 * revision number for the entire overview. Unscoped selected products remain
 * dependencies of every date until the model provides explicit applicability. */
export function datePlanningFingerprint(draft: TripDraft, overview: Overview, date: string, specVersion?: number, sources: readonly Source[] = []) {
  return scheduleFingerprint(draft, overview, date, specVersion, sources);
}

function scheduleFingerprint(draft: TripDraft, overview: Overview, date: string, specVersion: number | undefined, sources: readonly Source[], confirmed = false) {
  const stays = overview.stay.segments?.filter(segment => segment.checkIn <= date && date <= segment.checkOut).map(segment => {
    const choice = segmentChoice(overview, segment, draft);
    return { ...segment, booking: choice && { ...bookingIdentity(choice.booking), option: selectedOption(choice.option, choice.optionIndex) } };
  });
  const bookings = overview.bookings.filter(booking => booking.category !== 'hotel' || !overview.stay.segments?.length).flatMap(booking => {
    const selected = booking.options.flatMap((option, index) => {
      if (!option.selected || !bookingApplies(booking, option, date)) return [];
      return [selectedOption(option, index)];
    });
    return selected.length ? [{ ...bookingIdentity(booking), options: selected }] : [];
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const cost = overview.budget.filter(row => {
    const category = budgetCategory(row.category);
    if (category === 'lodging') return !overview.stay.segments?.length;
    if (category === 'intercity') return overview.bookings.some(booking => booking.category === 'transport' &&
      booking.options.some(option => option.selected && !option.transportService));
    return category !== 'tickets' || !overview.bookings.some(booking => booking.category === 'ticket' && booking.options.some(option => option.selected));
  }).map(({ note: _note, quoteChecks: _quoteChecks, ...row }) => row);
  const selectedSources = new Set([
    ...stays?.flatMap(stay => stay.booking?.option.sourceIds || []) ?? [],
    ...bookings.flatMap(booking => booking.options.flatMap(option => option.sourceIds)),
  ]);
  const sourceVersions = sources.filter(source => selectedSources.has(source.id)).map(({ id, url, queriedAt, state, content, places }) => ({
    id, version: planningFingerprint({ url, queriedAt, state, content, places }),
  })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const night = overview.nightAssignments?.find(value => value.date === date);
  return planningFingerprint({
    rule: confirmed ? 'confirmed-schedule-date-v1' : 'schedule-date-v1', specVersion, date, ...dateDemand(draft, date, confirmed),
    fixedEvents: (overview.fixedEvents || []).filter(event => event.date === date),
    night: night && { kind: night.kind, city: night.city, bookingId: night.bookingId },
    stays, legacyStay: !overview.stay.segments?.length ? overview.stay : undefined,
    bookings, budget: cost, sourceVersions,
  });
}

function initialUnpublished(run: PlanningRun) {
  return !!run.tripId && !!run.specVersion && !run.previous && !run.mode && !run.input && !run.adjustment &&
    !run.result?.lastAdjustment && !run.savedResultUpdatedAt && run.submission?.baseUpdatedAt == null && run.status !== 'discarded';
}

function checkedOutput(value: unknown, step?: PlanningStep): step is PlanningStep & { outputId: string } {
  return value != null && step?.status === 'passed' && !!step.outputId && step.outputId === planningFingerprint(value);
}

function archivedDays(run: PlanningRun) {
  const outputs = [...run.days ?? [], ...run.plan?.days ?? [], ...run.result?.plan.days ?? []];
  const notes = [...run.warnings ?? [], ...run.result?.checks.map(check => check.message) ?? []];
  return [...new Map(outputs.filter(day => checkedOutput(day, run.steps?.[dateStepId(day.date)]) &&
    !notes.some(note => note.startsWith(`${day.date}安排待完善：`))).map(day => [day.date, day])).values()];
}

export function eligiblePlanningReuse(run: PlanningRun, archived?: PlanningRun): archived is PlanningRun {
  return !!archived && initialUnpublished(run) && initialUnpublished(archived) && archived.revision > 0 &&
    archived.id !== run.id && archived.tripId === run.tripId && archived.specVersion! < run.specVersion! &&
    (!run.reuseFromRunId || run.reuseFromRunId === archived.id) &&
    (checkedOutput(archived.overview, archived.steps?.overview) || archivedDays(archived).length > 0);
}

function provenance(archived: PlanningRun, step: PlanningStep & { outputId: string }): PlanningReuseOrigin {
  return step.reusedFrom || { runId: archived.id, specVersion: archived.specVersion!, inputFingerprint: step.inputFingerprint, outputId: step.outputId };
}

/** Include nested receipts and exchange-rate citations as well as ordinary sources. */
function sourceReferences(value: unknown): Set<string> {
  const ids = new Set<string>();
  const collect = (entry: unknown) => {
    if (Array.isArray(entry)) { entry.forEach(collect); return; }
    if (!entry || typeof entry !== 'object') return;
    for (const [key, field] of Object.entries(entry)) {
      if (typeof field === 'string' && (key === 'sourceId' || key === 'rateSourceId')) ids.add(field);
      else if (Array.isArray(field) && (key === 'sourceIds' || key === 'imageRefs')) {
        for (const item of field) if (typeof item === 'string') ids.add(key === 'imageRefs' ? item.split(':')[0] : item);
      } else collect(field);
    }
  };
  collect(value);
  return ids;
}

function archiveSources(run: PlanningRun) {
  return run.research?.sources ?? run.result?.sources ?? [];
}

function sourceReady(source: Source, now: number) {
  if (source.state !== 'read' || Date.parse(source.queriedAt) > now) return false;
  let parsed: URL;
  try { parsed = new URL(source.url); } catch { return false; }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
  return source.kind === 'web' ? !!source.content?.trim() && factValidity(source, 'price', now).fresh
    : source.kind === 'map' && !!source.places?.length && factValidity(source, 'coordinates', now).fresh;
}

function sameSources(artifact: unknown, originals: readonly Source[], sources: readonly Source[], now: number) {
  return [...sourceReferences(artifact)].every(id => {
    const original = originals.filter(source => source.id === id);
    const same = sources.filter(source => source.id === id);
    return original.length === 1 && same.length === 1 && sourceReady(original[0], now) && canonical(original[0]) === canonical(same[0]);
  });
}

export function reusedEvidenceCurrent(artifact: unknown, sources: readonly Source[], now: number) {
  return [...sourceReferences(artifact)].every(id => {
    const matches = sources.filter(source => source.id === id);
    return matches.length === 1 && sourceReady(matches[0], now);
  });
}

function quoteBinding(booking: Booking, option: Option, index: number) {
  return { bookingId: booking.id, index, url: option.url || booking.url,
    sourceIds: option.sourceIds, price: option.price, scope: option.priceScope, appliesTo: option.appliesTo,
    priceOrigin: option.priceOrigin, hotelQuote: option.hotelQuote, observedPrice: option.observedPrice,
    policyObservation: option.policyObservation, transportService: option.transportService, conditions: option.conditions,
    evidence: option.evidence, cancellation: option.cancellation, extras: option.extras,
    rules: booking.ruleObservations?.filter(rule => rule.optionIndex === undefined || rule.optionIndex === index),
  };
}

function dateQuoteBindings(draft: TripDraft, overview: Overview, date: string) {
  const stays = overview.stay.segments ?? [];
  const dated = stays.filter(segment => segment.checkIn <= date && date <= segment.checkOut).flatMap(segment => {
    const choice = segmentChoice(overview, segment, draft);
    return choice ? [quoteBinding(choice.booking, choice.option, choice.optionIndex)] : [];
  });
  const other = overview.bookings.filter(booking => booking.category !== 'hotel' || !stays.length).flatMap(booking => booking.options.flatMap((option, index) =>
    option.selected && bookingApplies(booking, option, date) ? [quoteBinding(booking, option, index)] : []));
  return [...dated, ...other].sort((a, b) => a.bookingId < b.bookingId ? -1 : a.bookingId > b.bookingId ? 1 : a.index - b.index);
}

export function reusedDateEvidenceCurrent(day: Day, draft: TripDraft, overview: Overview, sources: readonly Source[], now: number) {
  const bindings = dateQuoteBindings(draft, overview, day.date);
  return safeDay(day, draft, bindings) && reusedEvidenceCurrent([day, bindings], sources, now);
}

/** Only the public read receipts actually referenced by an unchanged input scope
 * may seed this execution. Their identifiers and original evidence state survive. */
export function reusableResearchSources(archived: PlanningRun, draft: TripDraft, now: number): Source[] {
  const overview = checkedOutput(archived.overview, archived.steps?.overview) ? archived.overview : undefined;
  const days = archivedDays(archived).filter(day => day.date >= draft.startDate && day.date <= draft.endDate &&
    canonical(dateDemand(draft, day.date)) === canonical(dateDemand(archived.draft, day.date)));
  const refs = sourceReferences([
    ...days.map(day => [day, overview && dateQuoteBindings(archived.draft, overview, day.date)]),
    overview && canonical(draft) === canonical(archived.draft) ? overview : undefined,
  ]);
  const originals = archiveSources(archived);
  const reused: Source[] = [];
  let bytes = 0;
  for (const source of originals) {
    if (!refs.has(source.id) || originals.filter(candidate => candidate.id === source.id).length !== 1 || !sourceReady(source, now)) continue;
    const size = canonical(source).length;
    if (bytes + size > 500_000 || reused.length >= 40) break;
    reused.push(structuredClone(source));
    bytes += size;
  }
  return reused;
}

export function reusableOverview(archived: PlanningRun, expectedInput: string, sources: readonly Source[], now: number) {
  const step = archived.steps?.overview;
  const overview = archived.overview;
  if (!overview || archived.overviewStatus !== 'ready' || !checkedOutput(overview, step) || step.inputFingerprint !== expectedInput ||
      !sameSources(overview, archiveSources(archived), sources, now)) return;
  return { overview: structuredClone(overview), reusedFrom: provenance(archived, step) };
}

function safeDay(day: Day, draft: TripDraft, bindings: ReturnType<typeof dateQuoteBindings>) {
  let previous = day.date === draft.startDate ? draft.startTime : '00:00';
  const latest = day.date === draft.endDate ? draft.endTime : '23:59';
  return day.items.length > 0 && day.items.every(item => {
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    const ready = clock.test(item.start) && clock.test(item.end) && item.start >= previous && item.end > item.start && item.end <= latest &&
      !!item.title.trim() && item.transport !== '待规划' && !/等待补充具体安排|当天行程待完善/.test(item.title);
    previous = item.end;
    const booking = bindings.filter(binding => binding.bookingId === item.bookingId && (item.optionIndex === undefined || item.optionIndex === binding.index));
    return ready && (item.bookingId ? booking.length === 1 : item.optionIndex === undefined);
  });
}

export function reusableDates(archived: PlanningRun, draft: TripDraft, overview: Overview, dates: readonly string[], sources: readonly Source[], now: number) {
  const old = archived.overview;
  if (!old || archived.overviewStatus !== 'ready' || !checkedOutput(old, archived.steps?.overview)) return [];
  return archivedDays(archived).flatMap(day => {
    if (!dates.includes(day.date)) return [];
    const step = archived.steps?.[dateStepId(day.date)];
    const expected = datePlanningFingerprint(draft, overview, day.date, archived.specVersion, sources);
    if (!checkedOutput(day, step) || step.inputFingerprint !== expected) return [];
    const bindings = dateQuoteBindings(draft, overview, day.date);
    if (canonical(bindings) !== canonical(dateQuoteBindings(archived.draft, old, day.date)) || !safeDay(day, draft, bindings) ||
        !sameSources([day, bindings], archiveSources(archived), sources, now)) return [];
    return [{ day: structuredClone(day), reusedFrom: provenance(archived, step) }];
  });
}

/** Only the requirements editor can bind a confirmed spec change to its formal baseline. */
export function reusableConfirmedDates(run: PlanningRun, draft: TripDraft, overview: Overview, dates: readonly string[], sources: readonly Source[], now: number) {
  const { confirmedBase: base, previous } = run;
  if (!base || !previous || run.mode || previous.id !== run.tripId || previous.status === 'research_only' ||
      !run.specVersion || run.specVersion <= base.specVersion || run.adjustment?.intent.operation !== 'itinerary' ||
      canonical(run.draft) !== canonical(draft) || canonical(run.adjustment.draft) !== canonical(draft)) return [];
  return previous.plan.days.flatMap(day => {
    const date = day.date;
    if (!dates.includes(date) || previous.plan.days.filter(value => value.date === date).length !== 1 ||
        previous.checks.some(check => check.message.startsWith(`${date}安排待完善：`) || check.severity === 'error' &&
          (check.scope?.split(':').includes(date) || check.message.startsWith(date)))) return [];
    const original = scheduleFingerprint(previous.draft, previous.plan, date, base.specVersion, previous.sources, true);
    if (original !== scheduleFingerprint(draft, overview, date, base.specVersion, sources, true)) return [];
    const bindings = dateQuoteBindings(draft, overview, date);
    if (!safeDay(day, draft, bindings) || canonical(bindings) !== canonical(dateQuoteBindings(previous.draft, previous.plan, date)) ||
        !sameSources([day, bindings], previous.sources, sources, now)) return [];
    const fixedEvents = overview.fixedEvents?.filter(event => event.date === date);
    if (fixedEventChecks({ ...overview, fixedEvents, days: [day] }, { ...draft, fixedCommitments: draft.fixedCommitments?.filter(event => event.date === date) }).length) return [];
    return [{ day: structuredClone(day), reusedFrom: { ...base, inputFingerprint: original, outputId: planningFingerprint(day) } }];
  });
}

/** Reconcile the reuse receipt after schedule checks, map repair, or save normalization. */
export function reviewConfirmedDateReuse(run: PlanningRun, draft: TripDraft, plan: TravelPlan, sources: readonly Source[], now = Date.now()) {
  const checked: string[] = [], pending: string[] = [];
  const dates = plan.days.filter(day => {
    const origin = run.steps?.[dateStepId(day.date)]?.reusedFrom;
    return !!origin && 'planRevision' in origin;
  });
  if (!dates.length) return { checked, pending };
  const originals = new Map(reusableConfirmedDates(run, draft, plan, dates.map(day => day.date), sources, now).map(({ day, reusedFrom }) => [day.date, reusedFrom]));
  for (const day of dates) {
    const id = dateStepId(day.date), step = run.steps![id]!, original = originals.get(day.date);
    const outputId = planningFingerprint(day), inputFingerprint = datePlanningFingerprint(draft, plan, day.date, run.specVersion, sources);
    if (original && original.outputId === outputId) {
      checked.push(day.date);
      setPlanningStep(run, id, { status: 'passed', inputFingerprint, outputId, reusedFrom: original });
    } else if (outputId === step.outputId) {
      const reason = '核对后发现沿用安排的依据或关联项目已变，需要重新编排。';
      setPlanningStep(run, id, { status: 'pending', inputFingerprint, reason });
      pending.push(`${day.date}安排待完善：${reason}`);
    } else setPlanningStep(run, id, { status: 'passed', inputFingerprint, outputId });
  }
  return { checked, pending };
}

export function confirmedReuseNotice(run: PlanningRun | undefined, dates: string[]) {
  if (!run?.confirmedBase || !dates.length) return;
  return { severity: 'info' as const, code: 'published_planning_reuse', message: `沿用方案第 ${run.confirmedBase.planRevision} 版中已重新核对的日期安排：${dates.join('、')}。` };
}
