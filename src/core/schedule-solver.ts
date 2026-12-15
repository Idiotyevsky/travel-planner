import type { Check, SavedTrip, TravelPlan } from './types';
import { fixedEventChecks } from './fixed-events';
import { flexibleScheduleItems, scheduleActivityRouteLegs, scheduleRouteChecks, scheduleRouteLegs } from './route-timing';
import { timeMinutes } from './validation';
import { hotelAtDate } from './lodging';
import { hotelPropertyKey } from './hotels';
import { scheduleDayBoundaries } from './schedule-boundaries';

type Day = TravelPlan['days'][number];
type Activity = Day['items'][number];
type RouteLeg = ReturnType<typeof scheduleRouteLegs>[number];
type Slot = { dayIndex: number; start: number; duration: number; earliest: number; latest: number };
type SlotBounds = { startAtLeast?: number; endBy?: number; movableWithinBounds?: boolean };
type State = { start: number; end: number; moved: number; displacement: number; previous?: State };
type DayResult = { date: string; status: 'feasible' | 'pending' | 'conflict' | 'limited'; changed: boolean; expanded: number; checks: Check[] };

export const scheduleLimits = { maxShiftMinutes: 60, maxExpansionsPerDay: 2500, maxExpansionsPerTrip: 10_000 } as const;
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export function changedScheduleDates(previous: SavedTrip, next: SavedTrip): string[] {
  const lastDays = new Map(previous.plan.days.map(day => [day.date, day]));
  const lodging = (trip: SavedTrip, date: string) => [hotelAtDate(trip.plan, date, false, trip.draft), hotelAtDate(trip.plan, date, true, trip.draft)]
    .map(choice => choice && hotelPropertyKey(choice, trip.sources));
  return next.plan.days.filter(day => {
    const old = lastDays.get(day.date);
    const before = limitsForDay(previous, day), after = limitsForDay(next, day);
    return !old || old.city !== day.city || old.timeZone !== day.timeZone || JSON.stringify(old.items) !== JSON.stringify(day.items) ||
      before.opening !== after.opening || before.closing !== after.closing ||
      JSON.stringify(lodging(previous, day.date)) !== JSON.stringify(lodging(next, day.date));
  }).map(day => day.date);
}

function limitsForDay(trip: SavedTrip, day: Day) {
  return {
    opening: day.date === trip.draft.startDate ? timeMinutes(trip.draft.startTime) : 0,
    closing: day.date === trip.draft.endDate ? timeMinutes(trip.draft.endTime) : 1439,
  };
}

function timeChecks(day: Day, opening: number, closing: number): Check[] {
  const checks: Check[] = [];
  let previousEnd = opening;
  for (const [index, item] of day.items.entries()) {
    const start = timeMinutes(item.start), end = timeMinutes(item.end);
    let reason = '';
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) reason = '起止时间无效';
    else if (start < opening || end > closing) reason = '超出出发或到家时窗';
    else if (start < previousEnd) reason = '与前一项活动重叠';
    if (reason) checks.push({ severity: 'error', code: 'schedule_time_conflict', scope: `${day.date}:${index}`, message: `${day.date}「${item.title}」${reason}。` });
    previousEnd = end;
  }
  return checks;
}

function daySlots(day: Day, dayIndex: number, flexible: Set<Activity>, opening: number, closing: number, offset: number, bounds?: ReadonlyMap<Activity, SlotBounds>): Slot[] {
  return day.items.map(item => {
    const start = timeMinutes(item.start), duration = timeMinutes(item.end) - start;
    const shift = flexible.has(item) ? scheduleLimits.maxShiftMinutes : 0;
    const limit = bounds?.get(item);
    return { dayIndex, start: offset + start, duration,
      earliest: offset + Math.max(opening, limit?.movableWithinBounds ? opening : start - shift, limit?.startAtLeast ?? opening),
      latest: offset + Math.min(Math.min(closing, limit?.endBy ?? closing) - duration, limit?.movableWithinBounds ? closing : start + shift) };
  });
}

function slotBoundsChecks(day: Day, original: Day, bounds?: ReadonlyMap<Activity, SlotBounds>): Check[] {
  if (!bounds?.size) return [];
  return day.items.flatMap((item, index) => {
    const limit = bounds.get(original.items[index]);
    if (!limit || timeMinutes(item.start) >= (limit.startAtLeast ?? 0) && timeMinutes(item.end) <= (limit.endBy ?? 1439)) return [];
    return [{ code: 'schedule_connection_window', severity: 'error' as const, scope: `${day.date}:${index}`,
      message: `${day.date}「${item.title}」留给指定班次的前后接驳时间不足。` }];
  });
}

/** Turn adjacent, distinct route stops into minimum gaps after the earlier item.
 * Grouped and interleaved legs are checked against the retained route projection. */
function gapRequirements(day: Day, legs: RouteLeg[]) {
  const gaps = day.items.map(() => 0);
  for (const { from, to, window, status, required } of legs) {
    if (!window || window.departure === undefined || window.arrival === undefined || from.items.some(item => to.items.includes(item))) continue;
    const left = Math.max(...from.items.map(item => day.items.indexOf(item)));
    const right = Math.min(...to.items.map(item => day.items.indexOf(item)));
    if (left < 0 || right !== left + 1 || right >= day.items.length) continue;
    const reserved = status === 'ready' ? required! : window.available;
    // An arrival typed as transport uses the end of that item in the existing route window.
    const arrival = day.items[right];
    const arriving = arrival.category === 'transport' ? timeMinutes(arrival.end) - timeMinutes(arrival.start) : 0;
    gaps[right] = Math.max(gaps[right], reserved - arriving);
  }
  return gaps;
}

function better(candidate: State, previous?: State) {
  return !previous || candidate.moved < previous.moved || (candidate.moved === previous.moved && candidate.displacement < previous.displacement);
}

/** On each minute no more than one predecessor can be optimal. All states in a
 * layer have the same duration and are ordered by end time. */
function search(slots: Slot[], gaps: number[], limit: number, remaining: number) {
  let layer: State[] = [], total = 0;
  const expanded = new Map<number, number>();
  for (const [index, slot] of slots.entries()) {
    let cursor = 0, best: State | undefined;
    const choices: State[] = [];
    if (!Number.isFinite(slot.duration) || slot.duration <= 0) return { expanded, limited: false };
    for (let start = slot.earliest; start <= slot.latest; start++) {
      const count = expanded.get(slot.dayIndex) ?? 0;
      if (count >= limit || total >= remaining) return { expanded, limited: true };
      expanded.set(slot.dayIndex, count + 1);
      total++;
      while (cursor < layer.length && layer[cursor].end + gaps[index] <= start) {
        const prior = layer[cursor++];
        if (better(prior, best)) best = prior;
      }
      if (index > 0 && !best) continue;
      const delta = Math.abs(start - slot.start);
      choices.push({ start, end: start + slot.duration, moved: (best?.moved ?? 0) + Number(delta > 0), displacement: (best?.displacement ?? 0) + delta, previous: best });
    }
    if (!choices.length) return { expanded, limited: false };
    layer = choices;
  }
  let best = layer.reduce<State | undefined>((earlier, choice) => better(choice, earlier) ? choice : earlier, undefined);
  const times: State[] = [];
  while (best) { times.push(best); best = best.previous; }
  return { expanded, limited: false, times: times.reverse() };
}

function scopeChecks(trip: SavedTrip) {
  const datesById = new Map(trip.draft.fixedCommitments?.map(commitment => [commitment.id, commitment.date]));
  return fixedEventChecks(trip.plan, trip.draft).map(check => ({ check, date: check.scope ? datesById.get(check.scope) ?? check.scope : undefined }));
}

function uneditedSlots(flexible: Set<Activity>, baseline: SavedTrip, trip: SavedTrip) {
  const priorDays = new Map(baseline.plan.days.map(day => [day.date, day.items]));
  const sameSlot = (before: Activity, after: Activity) => before.title === after.title && before.location === after.location &&
    before.category === after.category && before.start === after.start && before.end === after.end;
  return new Set(trip.plan.days.flatMap(day => day.items.filter(item => flexible.has(item) && priorDays.get(day.date)?.some(prior => sameSlot(prior, item)))));
}

/** Replay bounded schedule choices against one saved snapshot. Only coupled
 * days search together. Unrelated days retain independent repairs. */
export function solveTripSchedule(trip: SavedTrip, options: {
  now: number; dates?: readonly string[]; maxExpansionsPerDay?: number; adjustmentBase?: SavedTrip;
  adjustableItems?: ReadonlySet<Activity>; bounds?: ReadonlyMap<Activity, SlotBounds>;
}): { trip: SavedTrip; days: DayResult[] } {
  const limit = Math.min(scheduleLimits.maxExpansionsPerDay, Math.max(0, Math.floor(options.maxExpansionsPerDay ?? scheduleLimits.maxExpansionsPerDay)));
  const requested = options.dates ? new Set(options.dates) : undefined;
  const fixedChecks = scopeChecks(trip), candidates = flexibleScheduleItems(trip);
  // A later route refresh cannot override time choices already audited as part of an edit.
  const flexible = options.adjustmentBase ? uneditedSlots(candidates, options.adjustmentBase, trip) : candidates;
  if (options.adjustableItems) for (const item of flexible) if (!options.adjustableItems.has(item)) flexible.delete(item);
  const inspectLegs = options.adjustableItems ? scheduleActivityRouteLegs : scheduleRouteLegs;
  const days: DayResult[] = [], nextDays = [...trip.plan.days];
  const boundaries = new Map(scheduleDayBoundaries(trip, options.now).map(edge => [edge.before, edge]));
  for (const edge of boundaries.values()) if (edge.check?.severity === 'warning') {
    const last = trip.plan.days[edge.before].items.at(-1), first = trip.plan.days[edge.before + 1].items[0];
    if (last) flexible.delete(last);
    if (first) flexible.delete(first);
  }
  const groups: number[][] = [];
  trip.plan.days.forEach((_, index) => {
    const edge = boundaries.get(index - 1);
    if (edge?.minimum !== undefined && edge.available !== undefined && edge.available - edge.minimum < 2 * scheduleLimits.maxShiftMinutes) groups.at(-1)?.push(index);
    else groups.push([index]);
  });
  let remaining: number = scheduleLimits.maxExpansionsPerTrip;
  for (const indices of groups) {
    if (requested && !indices.some(index => requested.has(trip.plan.days[index].date))) continue;
    const inputs = indices.map(index => {
      const day = trip.plan.days[index], { opening, closing } = limitsForDay(trip, day);
      const legs = inspectLegs(trip, index, options.now), fixed = fixedChecks.filter(value => value.date === day.date).map(value => value.check);
      const boundaryChecks = [boundaries.get(index - 1)?.check, boundaries.get(index)?.check].filter((value): value is Check => !!value);
      return { index, day, opening, closing, legs, fixed,
        checks: [...fixed, ...timeChecks(day, opening, closing), ...slotBoundsChecks(day, day, options.bounds), ...scheduleRouteChecks(day.date, legs), ...boundaryChecks] };
    });
    const results: DayResult[] = inputs.map(input => {
      const hasError = input.checks.some(check => check.severity === 'error');
      return { date: input.day.date, changed: false, expanded: 0, checks: input.checks,
        status: hasError ? 'conflict' : input.checks.length || input.legs.some(leg => !leg.window) ? 'pending' : 'feasible' };
    });
    days.push(...results);
    if (!results.some(result => result.status === 'conflict') || inputs.some(input => input.fixed.some(check => check.severity === 'error'))) continue;

    const slots: Slot[] = [], gaps: number[] = [], offsets = new Map<number, number>();
    let offset = 0;
    for (const [position, { index, day, opening, closing, legs }] of inputs.entries()) {
      const edge = position ? boundaries.get(index - 1) : undefined;
      offset += edge?.offset ?? 0;
      offsets.set(index, offset);
      const allowed = !requested || requested.has(day.date);
      slots.push(...daySlots(day, index, allowed ? flexible : new Set(), opening, closing, offset, allowed ? options.bounds : undefined));
      const dayGaps = gapRequirements(day, legs);
      if (edge?.minimum !== undefined) dayGaps[0] = edge.minimum;
      gaps.push(...dayGaps);
    }
    const { expanded, limited, times } = search(slots, gaps, limit, remaining);
    for (const [position, input] of inputs.entries()) {
      results[position].expanded = expanded.get(input.index) ?? 0;
      remaining -= results[position].expanded;
      if (limited && results[position].status === 'conflict') results[position].status = 'limited';
    }
    if (!times) continue;

    const candidateDays = [...nextDays];
    let cursor = 0;
    for (const { index, day } of inputs) {
      const offset = offsets.get(index)!;
      const items = day.items.map(item => {
        const time = times[cursor++], start = time.start - offset;
        return start === timeMinutes(item.start) ? item : { ...item, start: clock(start), end: clock(time.end - offset) };
      });
      candidateDays[index] = items.every((item, position) => item === day.items[position]) ? day : { ...day, items };
    }
    const candidateTrip = { ...trip, plan: { ...trip.plan, days: candidateDays } };
    const nextBoundaries = new Map(scheduleDayBoundaries(candidateTrip, options.now).map(edge => [edge.before, edge.check]));
    const validated = inputs.map(({ day, index, opening, closing, legs: currentLegs, fixed }) => {
      const candidate = candidateDays[index], legs = inspectLegs(candidateTrip, index, options.now);
      const boundaryChecks = [nextBoundaries.get(index - 1), nextBoundaries.get(index)].filter((value): value is Check => !!value);
      const checks = [...fixed, ...timeChecks(candidate, opening, closing), ...slotBoundsChecks(candidate, day, options.bounds), ...scheduleRouteChecks(candidate.date, legs), ...boundaryChecks];
      const uncertainGapShrinks = currentLegs.some((leg, i) => {
        const next = legs[i];
        return !next || next.from.key !== leg.from.key || next.to.key !== leg.to.key || (leg.status !== 'ready' && (next.window?.available ?? 0) < (leg.window?.available ?? 0));
      });
      return { checks, invalid: uncertainGapShrinks || checks.some(check => check.severity === 'error'), pending: checks.length > 0 || legs.some(leg => !leg.window) };
    });
    if (validated.some(value => value.invalid)) continue;
    for (const [position, { index, day }] of inputs.entries()) {
      const { checks, pending } = validated[position];
      Object.assign(results[position], { checks, status: pending ? 'pending' : 'feasible', changed: day !== candidateDays[index] });
      nextDays[index] = candidateDays[index];
    }
  }
  for (const { date, check } of fixedChecks) {
    if (!date || (requested && !requested.has(date)) || trip.plan.days.some(day => day.date === date)) continue;
    days.push({ date, status: 'conflict', changed: false, expanded: 0, checks: [check] });
  }
  return { trip: days.some(day => day.changed) ? { ...trip, plan: { ...trip.plan, days: nextDays } } : trip, days };
}
