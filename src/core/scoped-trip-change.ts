import { z } from 'zod';
import { budgetCategory } from './budget-category';
import { hotelStayPriceSchema, tripSchemaVersion, type SavedTrip } from './types';
import { applyBookingLedgerRecord } from './scoped-booking-ledger';
import { weatherForecastSchema, weatherProviderUrl, meteoUrl } from './weather-evidence';
import { stayPriceMatches } from './lodging';

const safeKey = z.string().min(1).max(2048).refine(key => !['__proto__', 'prototype', 'constructor'].includes(key));
const boundedIndex = z.number().int().min(0).max(10000);
const pathSchema = z.array(z.union([safeKey, boundedIndex])).min(1).max(6);
const editSchema = z.union([
  z.object({ path: pathSchema, value: z.unknown() }).strict().refine(edit => edit.value !== undefined),
  z.object({ path: pathSchema, remove: z.literal(true) }).strict(),
]);
const scopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('geography') }).strict(),
  z.object({ kind: z.literal('media'), key: safeKey }).strict(),
  z.object({ kind: z.literal('weather') }).strict(),
  z.object({ kind: z.literal('hotel'), bookingId: z.string().min(1).max(1000), optionIndex: boundedIndex, segmentKey: z.string().min(1).max(300).optional() }).strict(),
  z.object({ kind: z.literal('ledger'), key: z.string().min(1).max(16000) }).strict(),
]);

export const scopedTripChangeSchema = z.object({
  tripId: z.string().min(1).max(1000), commandId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  baseUpdatedAt: z.string().datetime(), scope: scopeSchema, edits: z.array(editSchema).max(4000),
}).strict();
export type TripScope = z.infer<typeof scopeSchema>;
export type ScopedTripChange = z.infer<typeof scopedTripChangeSchema>;
type Edit = z.infer<typeof editSchema>;
type Path = Edit['path'];
type Document = Record<string, unknown>;

const commonFields = ['checks', 'status', 'routeNeedsReview'];
const geoFields = ['mapPreparation', 'hotelMapPreparation', 'research', 'apiRuns'];
const geoMaps = ['directions', 'placeLookups', 'routeGuides'];
const hotelFields = ['localChange', 'lastAdjustment'];
const hotelPlanFields = ['stay', 'nightAssignments', 'budgetStrategy', 'hotelDecision', 'hotelDecisions'];
const legacyHotelPrices = ['price', 'priceBasis', 'priceType', 'priceScope', 'priceOrigin', 'priceIssue', 'priceText', 'estimate', 'hotelQuote', 'observedPrice', 'policyObservation', 'appliesTo', 'evidence', 'sourceIds', 'cancellation', 'stayPrices', 'comparison'];
const hotelItemFields = ['title', 'description', 'location', 'bookingId', 'sourceIds', 'cost'];
const doc = (value: unknown): Document => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Document : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const first = Object.entries(a).filter(([, value]) => value !== undefined), second = doc(b);
  return first.length === Object.values(second).filter(value => value !== undefined).length && first.every(([key, value]) => Object.hasOwn(second, key) && sameJson(value, second[key]));
}

/** Only fields owned by this action enter the write request. Optional properties
 * use an explicit remove, so an omitted field can never mean erasure. */
export function prepareScopedTripChange(current: SavedTrip, next: SavedTrip, scope: TripScope, commandId: string): ScopedTripChange {
  if (current.id !== next.id) throw new Error('局部修改不能改变行程编号。');
  const edits: Edit[] = [];
  const change = (path: Path, before: unknown, value: unknown) => {
    if (!sameJson(before, value)) edits.push(value === undefined ? { path, remove: true } : { path, value });
  };
  const changedFields = (path: Path, before: unknown, after: unknown, fields: string[]) => { for (const name of fields) change([...path, name], doc(before)[name], doc(after)[name]); };
  if (scope.kind === 'geography' || scope.kind === 'hotel') changedFields([], current, next, commonFields);
  if (scope.kind === 'geography') {
    changedFields([], current, next, geoFields);
    changedFields(['localChange'], current.localChange, next.localChange, ['pending']);
    for (const field of geoMaps) {
      const previous = doc(doc(current)[field]);
      for (const [key, value] of Object.entries(doc(doc(next)[field]))) change([field, key], previous[key], value);
    }
    next.sources.forEach((source, index) => change(['sources', index], current.sources[index], source));
  } else if (scope.kind === 'media') {
    changedFields([], current, next, ['apiRuns']);
    change(['mediaLookups', scope.key], current.mediaLookups?.[scope.key], next.mediaLookups?.[scope.key]);
    next.sources.forEach((source, index) => change(['sources', index], current.sources[index], source));
  } else if (scope.kind === 'weather') {
    changedFields([], current, next, ['apiRuns']);
    next.sources.slice(current.sources.length).forEach((source, offset) => change(['sources', current.sources.length + offset], undefined, source));
  } else if (scope.kind === 'ledger') {
    change(['bookingPayments'], current.bookingPayments?.find(record => record.key === scope.key), next.bookingPayments?.find(record => record.key === scope.key));
  } else {
    const windows = hotelScope(doc(current), scope);
    changedFields([], current, next, hotelFields);
    changedFields(['plan'], current.plan, next.plan, hotelPlanFields);
    change(['plan', 'lodgingBudget'], current.plan.budget.filter(row => budgetCategory(row.category) === 'lodging'), next.plan.budget.filter(row => budgetCategory(row.category) === 'lodging'));
    next.plan.bookings.forEach((booking, index) => {
      if (booking.category !== 'hotel') return;
      booking.options.forEach((option, room) => {
        const original = current.plan.bookings[index]?.options[room];
        const path: Path = ['plan', 'bookings', index, 'options', room];
        const target = booking.id === scope.bookingId && room === scope.optionIndex;
        changedFields(path, original, option, target && !windows.segments.length ? ['selected', ...legacyHotelPrices] : ['selected']);
        if (!target || !windows.segments.length || sameJson(original?.stayPrices, option.stayPrices)) return;
        const applies = (price: unknown) => matchesStayPrice(doc(current), price, windows.affected);
        const previous = original?.stayPrices || [], rates = option.stayPrices || [];
        if (!sameJson(previous.filter(price => !applies(price)), rates.filter(price => !applies(price)))) return invalid();
        change([...path, 'stayPrices'], previous.filter(applies), rates.filter(applies));
      });
    });
    next.plan.days.forEach((day, index) => day.items.forEach((item, row) => {
      if (item.category === 'hotel') changedFields(['plan', 'days', index, 'items', row], current.plan.days[index]?.items[row], item, hotelItemFields);
    }));
  }
  const command = scopedTripChangeSchema.parse({ tripId: current.id, commandId, baseUpdatedAt: current.updatedAt, scope, edits });
  // Validate the shape here too, so preview and desktop reject scope errors before sending.
  applyScopedTripDocument(doc(current), command);
  return command;
}

const invalid = () => { throw new Error('局部修改超出了允许范围，原行程已保留。'); };
const hotelWindows = (plan: Document) => list(doc(plan.stay).segments).map(doc);
const segmentIdentity = (segment: Document) => `${segment.checkIn}:${segment.checkOut}:${segment.city}`;
const sameCity = (a: unknown, b: unknown) => String(a || '').trim().replace(/市$/, '') === String(b || '').trim().replace(/市$/, '');
const onNight = (day: string, window: Document) => typeof window.checkIn === 'string' && typeof window.checkOut === 'string' && day >= window.checkIn && day < window.checkOut;
const hotelDates = (day: string, item: Document, windows: Document[]) => windows.some(window => /退房|离店|取.*行李|拿.*行李/.test(String(item.title || '')) ? day === window.checkOut : onNight(day, window));
const only = (value: unknown, skipped: string[]) => Object.fromEntries(Object.entries(doc(value)).filter(([key]) => !skipped.includes(key)));

function bookingLocked(trip: Document, id: unknown) {
  return list(trip.bookedIds).includes(id) || list(trip.bookingPayments).some(payment => doc(payment).bookingId === id);
}

function hotelScope(trip: Document, scope: Extract<TripScope, { kind: 'hotel' }>) {
  const plan = doc(trip.plan), bookings = list(plan.bookings).map(doc);
  const booking = bookings.find(value => value.id === scope.bookingId && value.category === 'hotel');
  if (!booking || !list(booking.options)[scope.optionIndex] || bookingLocked(trip, scope.bookingId)) return invalid();
  const segments = hotelWindows(plan);
  const affected = segments.filter(window => (!scope.segmentKey || segmentIdentity(window) === scope.segmentKey) && (booking.city ? sameCity(booking.city, window.city) : window.bookingId === booking.id || segments.length === 1));
  if (segments.length && !affected.length || scope.segmentKey && !segments.length) return invalid();
  if (affected.some(window => bookingLocked(trip, window.bookingId)) || !segments.length && bookings.some(value => value.category === 'hotel' && bookingLocked(trip, value.id))) return invalid();
  return { segments, affected };
}

function matchesStayPrice(trip: Document, value: unknown, affected: Document[]) {
  const [stay] = affected, rate = hotelStayPriceSchema.safeParse(value);
  return affected.length === 1 && rate.success && typeof stay.checkIn === 'string' && typeof stay.checkOut === 'string' &&
    stayPriceMatches(rate.data, { checkIn: stay.checkIn, checkOut: stay.checkOut }, trip.draft as SavedTrip['draft']);
}

function assign(value: Document, path: Path, edit: Edit) {
  let node: Document | unknown[] = value;
  for (let index = 0; index < path.length - 1; index++) {
    const key = path[index], child = Array.isArray(node) ? (typeof key === 'number' ? node[key] : undefined) : typeof key === 'string' ? node[key] : undefined;
    if (child && typeof child === 'object') { node = child as Document | unknown[]; continue; }
    if (!Array.isArray(node) && typeof key === 'string' && child == null && typeof path[index + 1] === 'string') { node = node[key] = {}; continue; }
    return invalid();
  }
  const key = path.at(-1)!;
  if (Array.isArray(node)) {
    if (typeof key !== 'number' || key > node.length || 'remove' in edit) return invalid();
    node[key] = structuredClone(edit.value);
  } else if (typeof key === 'string') {
    if ('remove' in edit) delete node[key]; else node[key] = structuredClone(edit.value);
  } else return invalid();
}

function setLodgingBudget(plan: Document, edit: Edit, segmented: boolean) {
  if ('remove' in edit || !Array.isArray(edit.value) || edit.value.length > 4 || edit.value.some(row => budgetCategory(String(doc(row).category)) !== 'lodging')) return invalid();
  const budget = list(plan.budget); const other = budget.filter(row => budgetCategory(String(doc(row).category)) !== 'lodging');
  const at = budget.findIndex(row => budgetCategory(String(doc(row).category)) === 'lodging');
  other.splice(segmented || at < 0 ? other.length : at, 0, ...structuredClone(edit.value));
  plan.budget = other;
}

function allowsGeography(trip: Document, edit: Edit) {
  const [first, key] = edit.path;
  if (edit.path.length === 1 && geoFields.includes(String(first))) return true;
  if (edit.path.length !== 2 || 'remove' in edit) return false;
  if (first === 'localChange' && key === 'pending') {
    const prior = doc(trip.localChange).pending;
    return Array.isArray(prior) && Array.isArray(edit.value) && new Set(edit.value).size === edit.value.length &&
      edit.value.every(flag => (flag === 'map_connections' || flag === 'travel_times') && prior.includes(flag));
  }
  if (geoMaps.includes(String(first)) && typeof key === 'string') {
    const incoming = doc(edit.value), existing = doc(doc(trip[first as string])[key]);
    if (first === 'directions') return ['ready', 'partial', 'error'].includes(String(incoming.status)) && typeof incoming.queriedAt === 'string' &&
      incoming.queriedAt >= String(existing.queriedAt || '') && !(existing.status === 'ready' && incoming.status === 'error');
    if (first === 'routeGuides') return typeof incoming.generatedAt === 'string' && typeof incoming.headline === 'string' && Array.isArray(incoming.legs);
    return typeof incoming.checkedAt === 'string' && Array.isArray(incoming.candidates) && incoming.candidates.length <= 10;
  }
  if (first === 'sources' && typeof key === 'number') {
    const older = list(trip.sources)[key];
    return key < 200 && (older ? sameJson(only(older, ['images', 'guideLinks']), only(edit.value, ['images', 'guideLinks'])) : typeof doc(edit.value).id === 'string');
  }
  return false;
}

function allowsHotel(trip: Document, edit: Edit, scope: Extract<TripScope, { kind: 'hotel' }>, windows: ReturnType<typeof hotelScope>) {
  const [root, field, index, middle, row, leaf] = edit.path;
  if (edit.path.length === 1 && hotelFields.includes(String(root))) return root !== 'lastAdjustment' || 'remove' in edit;
  if (root !== 'plan') return false;
  if (edit.path.length === 2 && hotelPlanFields.includes(String(field))) return true;
  if (edit.path.length !== 6 || typeof index !== 'number' || typeof row !== 'number' || typeof leaf !== 'string') return false;
  const entry = doc(list(doc(trip.plan)[field as string])[index]);
  if (field === 'days' && middle === 'items') {
    const item = doc(list(entry.items)[row]);
    return item.category === 'hotel' && typeof entry.date === 'string' && (!windows.segments.length || hotelDates(entry.date, item, windows.affected)) && hotelItemFields.includes(leaf);
  }
  if (field !== 'bookings' || middle !== 'options' || entry.category !== 'hotel' || !list(entry.options)[row] || bookingLocked(trip, entry.id)) return false;
  if (leaf === 'selected') return !('remove' in edit) && typeof edit.value === 'boolean';
  if (entry.id !== scope.bookingId || row !== scope.optionIndex) return false;
  return windows.segments.length ? leaf === 'stayPrices' : legacyHotelPrices.includes(leaf);
}

function allowsMedia(trip: Document, edit: Edit, scope: Extract<TripScope, { kind: 'media' }>) {
  if ('remove' in edit) return false;
  const [field, key] = edit.path;
  if (edit.path.length === 1 && field === 'apiRuns') return Array.isArray(edit.value) && edit.value.length <= 50;
  if (edit.path.length !== 2) return false;
  const value = doc(edit.value);
  if (field === 'mediaLookups' && key === scope.key) {
    const existing = doc(doc(trip.mediaLookups)[scope.key]);
    return typeof value.checkedAt === 'string' && value.checkedAt >= String(existing.checkedAt || '') && typeof value.message === 'string' && value.message.length <= 1500;
  }
  if (field !== 'sources' || typeof key !== 'number' || key >= 200 || value.kind !== 'web' || value.state !== 'read') return false;
  const sources = list(trip.sources);
  const existing = sources[key];
  if (existing) return sameJson(only(existing, ['images', 'guideLinks']), only(value, ['images', 'guideLinks']));
  return typeof value.id === 'string' && !!value.id && !sources.some(source => doc(source).id === value.id);
}

function allowsWeather(trip: Document, edit: Edit) {
  if ('remove' in edit) return false;
  const [field, key] = edit.path;
  if (edit.path.length === 1 && field === 'apiRuns') return Array.isArray(edit.value) && edit.value.length <= 50;
  const sources = list(trip.sources);
  const source = doc(edit.value);
  return edit.path.length === 2 && field === 'sources' && key === sources.length && key < 200 && source.kind === 'weather' && source.state === 'read' && source.url === (doc(source.weatherForecast).provider === 'open_meteo' ? meteoUrl : weatherProviderUrl) &&
    typeof source.id === 'string' && source.id.startsWith('weather-') && !sources.some(existing => doc(existing).id === source.id) && weatherForecastSchema.safeParse(source.weatherForecast).success;
}

function replaceStayPrice(trip: Document, next: Document, edit: Edit, affected: Document[]) {
  const [, , bookingIndex, , roomIndex] = edit.path;
  if (typeof bookingIndex !== 'number' || typeof roomIndex !== 'number') return invalid();
  const booking = doc(list(doc(trip.plan).bookings)[bookingIndex]);
  const option = doc(list(booking.options)[roomIndex]);
  const applies = (price: unknown) => matchesStayPrice(trip, price, affected);
  const incoming = 'remove' in edit ? undefined : edit.value;
  if (!Array.isArray(incoming) || incoming.length !== 1 || !applies(incoming[0])) return invalid();
  const parsed = hotelStayPriceSchema.safeParse(incoming[0]);
  const remaining = list(option.stayPrices).filter(price => !applies(price));
  if (!parsed.success || remaining.length >= 56) return invalid();
  assign(next, edit.path, { path: edit.path, value: [...remaining, incoming[0]] });
}

function validateHotelProjection(previous: Document, next: Document, scope: Extract<TripScope, { kind: 'hotel' }>, windows: ReturnType<typeof hotelScope>) {
  const priorPlan = doc(previous.plan), plan = doc(next.plan), segments = hotelWindows(plan);
  const stayFields = ['area', 'reason', 'nights', 'nightlyBudget', 'segments'];
  if (segments.length !== windows.segments.length || !sameJson(only(priorPlan.stay, stayFields), only(plan.stay, stayFields))) return invalid();
  for (const [index, segment] of segments.entries()) {
    const old = windows.segments[index];
    const expected = windows.affected.includes(old) ? { ...old, bookingId: scope.bookingId, optionIndex: scope.optionIndex } : old;
    if (expected !== old) delete expected.selectionPending;
    if (!sameJson(expected, segment)) return invalid();
  }
  const oldNights = list(priorPlan.nightAssignments), nights = list(plan.nightAssignments);
  if (nights.length !== oldNights.length) return invalid();
  for (const [index, night] of nights.entries()) {
    const original = doc(oldNights[index]);
    const window = original.kind === 'hotel' && windows.affected.find(segment => onNight(String(original.date), segment));
    if (!sameJson(night, window ? { ...original, bookingId: scope.bookingId, city: window.city } : original)) return invalid();
  }
  const selections = list(plan.bookings).map(doc);
  for (let index = 0; index < selections.length; index++) {
    const booking = selections[index];
    if (booking.category !== 'hotel') continue;
    const original = doc(list(priorPlan.bookings)[index]);
    list(booking.options).forEach((option, room) => {
      const selected = Boolean(doc(option).selected), wasSelected = Boolean(doc(list(original.options)[room]).selected);
      if (segments.length && selected === wasSelected && (booking.id !== scope.bookingId || room !== scope.optionIndex)) return;
      const expected = segments.length ? segments.some(window => window.bookingId === booking.id && window.optionIndex === room) : booking.id === scope.bookingId && room === scope.optionIndex;
      if (selected !== expected) return invalid();
    });
  }
  const localChange = doc(next.localChange);
  if (localChange.bookingId !== scope.bookingId || localChange.optionIndex !== scope.optionIndex) return invalid();
}

export function applyScopedTripDocument(trip: Document, change: ScopedTripChange): Document {
  const scope = change.scope;
  if (trip.id !== change.tripId || Number(trip.schemaVersion ?? 1) > tripSchemaVersion) return invalid();
  if (scope.kind === 'ledger') {
    if (!change.edits.length) return trip;
    const [edit] = change.edits;
    if (change.edits.length !== 1 || edit.path.length !== 1 || edit.path[0] !== 'bookingPayments') return invalid();
    return applyBookingLedgerRecord(trip, scope.key, 'remove' in edit ? undefined : edit.value) ?? invalid();
  }
  const next = structuredClone(trip);
  const seen = new Set<string>();
  const windows = scope.kind === 'hotel' ? hotelScope(trip, scope) : undefined;
  for (const edit of change.edits) {
    const key = JSON.stringify(edit.path);
    if (seen.has(key)) return invalid();
    seen.add(key);
    if ((scope.kind === 'geography' || scope.kind === 'hotel') && edit.path.length === 1 && commonFields.includes(String(edit.path[0]))) { assign(next, edit.path, edit); continue; }
    if (scope.kind === 'geography') {
      if (!allowsGeography(trip, edit)) return invalid();
    } else if (scope.kind === 'media') {
      if (!allowsMedia(next, edit, scope)) return invalid();
    } else if (scope.kind === 'weather') {
      if (!allowsWeather(next, edit)) return invalid();
    } else {
      if (key === '["plan","lodgingBudget"]') { setLodgingBudget(doc(next.plan), edit, Boolean(windows!.segments.length)); continue; }
      if (!allowsHotel(trip, edit, scope, windows!)) return invalid();
      if (windows!.segments.length && edit.path.length === 6 && edit.path[1] === 'bookings' && edit.path[5] === 'stayPrices') {
        replaceStayPrice(trip, next, edit, windows!.affected); continue;
      }
    }
    assign(next, edit.path, edit);
  }
  if (scope.kind === 'hotel' && change.edits.length) validateHotelProjection(trip, next, scope, windows!);
  return next;
}
