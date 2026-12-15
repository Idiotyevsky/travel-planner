import { mergeApiRuns, type ApiRun } from './api-usage';
import { bookedActivityEntries } from './booked-activities';
import { coordinateText, directionKey, directionTimingReady, retainSavedDirection, savedDirection, type DirectionQuery } from './directions';
import { hotelCandidates, hotelForDate, hotelPropertyKey, hotelPropertyName } from './hotels';
import { staySegmentKey } from './lodging';
import { hotelConnectionState } from './hotel-connections';
import { comparisonPlaceNames, mapPlaceNames } from './map-plan';
import { mergeMediaSources } from './media';
import { inContextCity, placeContext } from './place-context';
import { splitPlaceScope } from './place-identity';
import { placeStatus } from './place-status';
import { usableDay } from './planning-context';
import { dayRouteStops, journeyRouteStops, placeLookupKey, resolvePlace, routeDirectionQuery, selectPlace, type PlaceUpdates, type RouteStop } from './route-map';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { checkRouteTimes } from './trip-validation';
import { checkMobility, isMobilityCheck } from './mobility';
import { stationTargetName, transportSelectionGeography } from './transport-schedule-solver';
import { locationCity, routeStops } from './trip-route';
import type { DayRouteGuide, Direction, Place, PlaceLookup, ResearchEvent, RouteMode, SavedTrip, Source, TransportSelection, TravelPlan } from './types';

export type RouteChangeIntent =
  | { kind: 'direction'; query: DirectionQuery; result: Direction; usage?: ApiRun; transportSelection?: TransportSelection }
  | { kind: 'selection'; name: string; id: string }
  | { kind: 'places'; result: PlaceUpdates; keyword?: { name: string; query: string }; investigation?: boolean; usage?: ApiRun; transportSelection?: TransportSelection }
  | { kind: 'prepared'; update: SavedTrip; previous?: SavedTrip; staySegmentKey?: string; hotelChangeId?: string; usage?: ApiRun }
  | { kind: 'hotelConnections'; hotelChangeId: string; usage?: ApiRun }
  | { kind: 'routeGuides'; guides: Record<string, DayRouteGuide>; usage?: ApiRun }
  | { kind: 'usage'; usage: ApiRun };

export class RouteChangeConflict extends Error {
  constructor(readonly object: string) { super(`「${object}」在查询期间发生了变化，请核对当前地点或接驳后再试。`); }
}

const owns = <T>(record: Record<string, T> | undefined, key: string): T | undefined => record && Object.hasOwn(record, key) ? record[key] : undefined;
function stable(value: unknown) {
  return JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}
const equal = (left: unknown, right: unknown) => left === right || stable(left) === stable(right);
const placeIdentity = (place?: Place) => place && [place.id, coordinateText(place), place.city || '', place.adcode || '', place.precision || 'poi'];
const locked = (trip: SavedTrip, id: string) => trip.bookedIds.includes(id) || !!trip.bookingPayments?.some(payment => payment.bookingId === id);
function queryIdentity(query: DirectionQuery): unknown[] {
  return [placeIdentity(query.from), placeIdentity(query.to), directionKey(query), query.via?.map(queryIdentity)];
}

type Item = TravelPlan['days'][number]['items'][number];
function relatedBookings(trip: SavedTrip) {
  const byItem = new Map<Item, unknown[]>();
  for (const booking of trip.plan.bookings.filter(booking => booking.category !== 'hotel')) {
    const identity = [booking.id, booking.title, locked(trip, booking.id), booking.options.flatMap((option, index) => option.selected ? [[index, option.name]] : [])];
    for (const { item } of bookedActivityEntries(trip, booking)) {
      const references = byItem.get(item) || [];
      references.push(identity);
      byItem.set(item, references);
    }
  }
  return byItem;
}

type RoadBinding = { query: DirectionQuery; identity: string };
function roadBindings(trip: SavedTrip, now: number, mode?: RouteMode) {
  const bindings = new Map<string, RoadBinding[]>(), attached = relatedBookings(trip);
  const add = (query: DirectionQuery, scope: unknown) => {
    const key = directionKey(query), saved = bindings.get(key) || [];
    const identity = stable([queryIdentity(query), scope]);
    if (!saved.some(binding => binding.identity === identity)) saved.push({ query, identity });
    bindings.set(key, saved);
  };
  const activityIdentity = (items: Item[]) => items.map(item => {
    const booking = attached.get(item);
    return booking || item.bookingId && item.category !== 'hotel' ? [item.category, item.title, item.location, item.start, item.end, item.bookingId, item.optionIndex, booking]
      : [item.category, item.title, item.location];
  });
  const bookedStops = (stops: RouteStop[]) => stops.flatMap(stop => {
    const linked = stop.items.filter(item => attached.has(item) || item.bookingId && item.category !== 'hotel');
    return linked.length ? [[stop.key, activityIdentity(linked)]] : [];
  });
  const hotelProperty = (date: string, checkout = false) => {
    const hotel = hotelForDate(trip, date, checkout);
    return hotel && [hotel.booking.id, hotelPropertyKey(hotel, trip.sources), locked(trip, hotel.booking.id)];
  };
  const hotelIdentity = (date: string, stops: RouteStop[]) => {
    return stops.flatMap(stop => {
      const items = stop.items.filter(item => item.category === 'hotel' || /酒店|住宿处|住宿周边/.test(item.location));
      if (items.length) return items.map(item => hotelProperty(date, /退房|取.*行李/.test(item.title)));
      return stop.category === 'hotel' ? [hotelProperty(date)] : [];
    });
  };
  const addStops = (stops: RouteStop[], date?: string) => {
    stops.slice(1).forEach((to, index) => {
      const from = stops[index];
      const segmentStops = to.incoming || [from, to];
      const details = [date || 'journey', from.key, to.key, activityIdentity(from.items), activityIdentity(to.items),
        bookedStops(segmentStops.slice(1, -1)), date && hotelIdentity(date, segmentStops)];
      const planned = routeDirectionQuery(trip, from, to);
      if (planned && (!mode || planned.mode === mode)) add(planned, details);
      if (mode) {
        const alternative = routeDirectionQuery(trip, from, to, mode);
        if (alternative) add(alternative, details);
        if (mode === 'driving') {
          const shuttle = routeDirectionQuery(trip, from, to, 'shuttle');
          if (shuttle) add(shuttle, details);
        }
      }
    });
  };
  trip.plan.days.forEach((day, index) => addStops(dayRouteStops(trip, index), day.date));
  if (mode) addStops(journeyRouteStops(trip));
  for (const boundary of scheduleDayBoundaries(trip, now)) {
    const left = trip.plan.days[boundary.before], right = trip.plan.days[boundary.before + 1];
    for (const query of boundary.queries) if (!mode || query.mode === mode) {
      add(query, ['overnight', left.date, right.date, activityIdentity(left.items.slice(-1)), activityIdentity(right.items.slice(0, 1)),
        hotelProperty(left.date)]);
    }
  }
  return bindings;
}

function sameRoad(source: RoadBinding[], current: RoadBinding[], query?: DirectionQuery) {
  return source.some(binding => (!query || equal(queryIdentity(query), queryIdentity(binding.query))) &&
    current.some(candidate => candidate.identity === binding.identity));
}

function directionUpdate(current: SavedTrip, before: SavedTrip, query: DirectionQuery, result: Direction) {
  const key = directionKey(query), label = `${query.from.name}→${query.to.name}`;
  const saved = owns(current.directions, key), previous = owns(before.directions, key);
  if (result.mode !== query.mode) throw new RouteChangeConflict(label);
  if (equal(saved, result)) return current;
  if (retainSavedDirection(savedDirection(current.directions, query), result)) return current;
  if (!equal(saved, previous)) throw new RouteChangeConflict(label);
  return { ...current, directions: { ...current.directions, [key]: result } };
}

function lookupNames(trip: SavedTrip) {
  return new Map([...mapPlaceNames(trip), ...comparisonPlaceNames(trip), ...routeStops(trip.draft)].map(name => [placeLookupKey(name), name]));
}

function locationScope(trip: SavedTrip, name: string, names: Map<string, string>, scope?: string) {
  const context = placeContext(trip, name), inPlan = names.has(placeLookupKey(name));
  if (!inPlan && !context.activity) return;
  const label = placeLookupKey(splitPlaceScope(name).name);
  const properties = new Map<string, boolean>();
  if (context.category === 'hotel') for (const candidate of hotelCandidates(trip, scope)) {
    if (placeLookupKey(hotelPropertyName(candidate)) !== label && placeLookupKey(candidate.booking.title) !== label) continue;
    const id = stable([hotelPropertyKey(candidate, trip.sources), candidate.booking.id, candidate.booking.city, locked(trip, candidate.booking.id)]);
    properties.set(id, !!candidate.selected || properties.get(id) === true);
  }
  const { city, category, area, outside, anchor, diet, activity } = context;
  return [inPlan, city, category, area, outside, anchor, diet, activity?.title, category === 'meal' && area && activity,
    [...properties].sort(([a], [b]) => a.localeCompare(b))];
}

function sameSelection(left?: PlaceLookup, right?: PlaceLookup) {
  const chosen = (lookup?: PlaceLookup) => lookup && [lookup.selectedId || null, lookup.selection || null, placeIdentity(lookup.candidates.find(place => place.id === lookup.selectedId))];
  return equal(chosen(left), chosen(right));
}

function lookupUpdate(now: PlaceLookup | undefined, before: PlaceLookup | undefined, result: PlaceLookup, label: string, explicit: boolean) {
  if (equal(now, result)) return now;
  if (!equal(now, before)) {
    if (now?.selection === 'manual' && now.selectedId && result.selection !== 'manual' && !explicit) return now;
    if (now && result.queryStatus === 'error') return now;
    if (now && before && sameSelection(now, before) && now.checkedAt > result.checkedAt) return now;
    throw new RouteChangeConflict(label);
  }
  if (now && result.queryStatus === 'error' && now.queryStatus !== 'error' && now.selectedId) return now;
  if (now?.selectedId && now.selection !== 'automatic' && result.selection !== 'manual' && !explicit) {
    // Preserve the user's confirmed coordinate, including its original ID and precision.
    const known = new Set(now.candidates.map(place => place.id));
    const candidates = [...now.candidates, ...result.candidates.filter(place => !known.has(place.id))].slice(0, 10);
    return equal(candidates, now.candidates) ? now : { ...now, candidates };
  }
  return result;
}

function verifySegment(observed: SavedTrip, current: SavedTrip, scope?: string) {
  if (!scope) return;
  const exists = (trip: SavedTrip) => trip.plan.stay.segments?.some(segment => staySegmentKey(segment) === scope);
  if (!exists(observed) || !exists(current)) throw new RouteChangeConflict('住宿段地图');
}

function scopedLookups(observed: SavedTrip, before: SavedTrip, current: SavedTrip, results: Record<string, PlaceLookup>, keyword?: { name: string; query: string }, scope?: string, investigation = false, stationNames?: Map<string, string>) {
  if (!Object.keys(results).length) return current.placeLookups;
  const firstNames = lookupNames(observed), latestNames = lookupNames(current);
  verifySegment(observed, current, scope);
  const originalSegment = scope && new Set(comparisonPlaceNames(observed, scope).map(placeLookupKey));
  const latestSegment = scope && new Set(comparisonPlaceNames(current, scope).map(placeLookupKey));
  const updates = { ...current.placeLookups };
  for (const [key, lookup] of Object.entries(results)) {
    // The comparison preparer can also bind existing evidence for other days.
    if (originalSegment && !originalSegment.has(key)) continue;
    const station = stationNames?.get(key);
    const name = station || firstNames.get(key) || (keyword && placeLookupKey(keyword.name) === key ? keyword.name : key);
    const target = locationScope(observed, name, firstNames, scope);
    if (!station && (!target || latestSegment && !latestSegment.has(key) || !equal(target, locationScope(current, name, latestNames, scope)))) throw new RouteChangeConflict(name);
    const selected = lookup.selectedId && lookup.candidates.find(place => place.id === lookup.selectedId);
    const expectedCity = station ? splitPlaceScope(station).city || '' : locationCity(current, name);
    if (lookup.selectedId && (!selected || !inContextCity(selected, expectedCity))) throw new RouteChangeConflict(name);
    const explicit = !investigation && !!keyword && placeLookupKey(keyword.name) === key && !!lookup.selectedId;
    const updated = lookupUpdate(owns(updates, key), owns(before.placeLookups, key), lookup, name, explicit);
    if (updated) Object.defineProperty(updates, key, { value: updated, enumerable: true, configurable: true, writable: true });
  }
  return updates;
}

function transportGeographyScope(observed: SavedTrip, current: SavedTrip, selection: TransportSelection, now: number) {
  try {
    const original = transportSelectionGeography(observed, selection, now);
    const latest = transportSelectionGeography(current, selection, now);
    if (equal(original.binding, latest.binding)) return { original, latest };
  } catch { /* The candidate ceased to apply while the provider was running. */ }
  throw new RouteChangeConflict('候选班次及两端接驳');
}

function newEvidence(current: Source[], incoming: Source[]) {
  const extra = incoming.filter(source => !current.some(saved => saved.url === source.url && saved.kind === source.kind && saved.state === source.state && saved.content === source.content &&
    equal(saved.places, source.places) && equal(saved.hotelContext, source.hotelContext)));
  const added = extra.length ? mergeMediaSources(current, extra).slice(current.length) : [];
  return added.length ? [...current, ...added] : current;
}

function mergeResearch(current: SavedTrip['research'], incoming: ResearchEvent[]) {
  return incoming.length ? [...new Map([...(current || []), ...incoming].map(event => [event.id, event])).values()] : current;
}

function geographicChecks(trip: SavedTrip, now: number) {
  const checks = [...trip.checks.filter(check => !check.code?.startsWith('route_time_') && !isMobilityCheck(check)), ...checkRouteTimes(trip, now), ...checkMobility(trip, now)];
  return { ...trip, checks, status: !trip.plan.days.some(usableDay) || trip.status === 'research_only' ? 'research_only' as const : checks.some(check => check.severity !== 'info') || trip.routeNeedsReview ? 'needs_review' as const : 'complete' as const };
}

function applyPrepared(observed: SavedTrip, current: SavedTrip, intent: RouteChangeIntent & { kind: 'prepared' }, now: number) {
  const { update, previous = observed, staySegmentKey } = intent;
  if (update.id !== observed.id || previous.id !== observed.id) throw new RouteChangeConflict('地图准备');
  const lookupChanges = Object.fromEntries(Object.entries(update.placeLookups || {}).filter(([key, value]) => !equal(owns(previous.placeLookups, key), value)));
  const placeLookups = Object.keys(lookupChanges).length ? scopedLookups(previous, previous, current, lookupChanges, undefined, staySegmentKey) : current.placeLookups;
  const sources = newEvidence(current.sources, update.sources.filter(source => !previous.sources.some(prior => prior.id === source.id && equal(prior, source))));
  const oldEvents = new Set((previous.research || []).map(event => event.id));
  const events = (update.research || []).filter(event => !oldEvents.has(event.id));
  let next: SavedTrip = { ...current, placeLookups, sources, research: mergeResearch(current.research, events) };
  const changes = Object.entries(update.directions || {}).filter(([key, value]) => !equal(owns(previous.directions, key), value));
  if (changes.length) {
    const captured = roadBindings(update, now), active = roadBindings(next, now);
    for (const [key, value] of changes) {
      const source = captured.get(key) || [], query = source[0]?.query;
      if (!query || !sameRoad(source, active.get(key) || [])) throw new RouteChangeConflict(query ? `${query.from.name}→${query.to.name}` : '已查询路段');
      next = directionUpdate(next, previous, query, value);
    }
  }
  if (update.mapPreparation && !equal(previous.mapPreparation, update.mapPreparation)) {
    const missingPlaces = mapPlaceNames(next).filter(name => !resolvePlace(name, next.sources, next.placeLookups, undefined, locationCity(next, name)));
    const routes = [...roadBindings(next, now).values()].map(bindings => bindings[0].query);
    const missingRoutes = routes.filter(query => !directionTimingReady(savedDirection(next.directions, query), now)).length;
    const partial = !!(missingPlaces.length || missingRoutes);
    const incoming = update.mapPreparation;
    if (!next.mapPreparation || incoming.preparedAt >= next.mapPreparation.preparedAt) next = {
      ...next, mapPreparation: { preparedAt: incoming.preparedAt, missingPlaces, missingRoutes, status: partial ? 'partial' : 'ready',
        message: partial && incoming.missingRoutes === missingRoutes && equal(incoming.missingPlaces, missingPlaces) && incoming.message ? incoming.message
          : partial ? '已保存可用地点与路线。其余位置或时长仍待核对。' : '地点与路线已随方案保存。' },
      routeNeedsReview: !next.localChange?.pending.length && !partial && !checkRouteTimes(next, now).length ? false : next.routeNeedsReview,
    };
  }
  if (update.hotelMapPreparation && !equal(previous.hotelMapPreparation, update.hotelMapPreparation)) {
    verifySegment(observed, current, staySegmentKey);
    const missingPlaces = comparisonPlaceNames(next, staySegmentKey).filter(name => !placeStatus(next, name).place);
    if (!next.hotelMapPreparation || update.hotelMapPreparation.preparedAt >= next.hotelMapPreparation.preparedAt) next = {
      ...next, hotelMapPreparation: { preparedAt: update.hotelMapPreparation.preparedAt, missingPlaces,
        message: missingPlaces.length && equal(missingPlaces, update.hotelMapPreparation.missingPlaces) && update.hotelMapPreparation.message ? update.hotelMapPreparation.message
          : missingPlaces.length ? '部分候选位置仍需核对。' : '酒店与主要景点位置已保存。' },
    };
  }
  return next;
}

/** Rebase a completed geographical operation onto the latest trip without model or provider calls. */
export function applyRouteChange(observed: SavedTrip, current: SavedTrip, intent: RouteChangeIntent, now = Date.now()): SavedTrip {
  if (observed.id !== current.id || 'usage' in intent && intent.usage?.tripId && intent.usage.tripId !== current.id) throw new RouteChangeConflict('行程');
  if ('hotelChangeId' in intent && intent.hotelChangeId &&
      (observed.localChange?.id !== intent.hotelChangeId || current.localChange?.id !== intent.hotelChangeId)) throw new RouteChangeConflict('住宿接驳');
  let next = { ...current };
  if (intent.kind === 'selection') {
    const key = placeLookupKey(intent.name), old = owns(observed.placeLookups, key), saved = owns(current.placeLookups, key);
    const chosen = saved?.candidates.find(place => place.id === intent.id);
    if (!old || !chosen || !sameSelection(old, saved) || !inContextCity(chosen, locationCity(current, intent.name)) ||
        !equal(placeIdentity(old.candidates.find(place => place.id === intent.id)), placeIdentity(chosen))) throw new RouteChangeConflict(intent.name);
    const scope = locationScope(observed, intent.name, lookupNames(observed));
    if (!scope || !equal(scope, locationScope(current, intent.name, lookupNames(current)))) throw new RouteChangeConflict(intent.name);
    next = selectPlace(current, intent.name, intent.id);
  } else if (intent.kind === 'direction') {
    const { query, result } = intent, key = directionKey(query);
    if (intent.transportSelection) {
      const { original, latest } = transportGeographyScope(observed, current, intent.transportSelection, now);
      const contains = (routes: DirectionQuery[]) => routes.some(route => equal(queryIdentity(route), queryIdentity(query)));
      if (!contains(original.paths) || !contains(latest.paths)) throw new RouteChangeConflict(`${query.from.name}→${query.to.name}`);
    } else if (!sameRoad(roadBindings(observed, now, query.mode).get(key) || [], roadBindings(current, now, query.mode).get(key) || [], query)) throw new RouteChangeConflict(`${query.from.name}→${query.to.name}`);
    next = directionUpdate(current, observed, query, result);
  } else if (intent.kind === 'places') {
    const { result } = intent;
    const stations = intent.transportSelection && transportGeographyScope(observed, current, intent.transportSelection, now).latest.stations;
    const stationNames = stations ? new Map(stations.map(station => { const name = stationTargetName(station); return [placeLookupKey(name), name]; })) : undefined;
    if (stationNames && Object.keys(result.lookups).some(key => !stationNames.has(key))) throw new RouteChangeConflict('候选车站范围');
    const placeLookups = scopedLookups(observed, observed, current, result.lookups, intent.keyword, undefined, intent.investigation, stationNames);
    next = { ...current, placeLookups, research: mergeResearch(current.research, result.events), sources: newEvidence(current.sources, result.sources) };
  } else if (intent.kind === 'prepared') next = applyPrepared(observed, current, intent, now);
  else if (intent.kind === 'routeGuides') {
    next = { ...current, routeGuides: { ...(current.routeGuides || {}), ...intent.guides } };
  }
  else if (intent.kind === 'hotelConnections' && current.localChange) {
    const review = hotelConnectionState(next, now);
    const pending = current.localChange.pending.filter(flag => flag === 'map_connections' ? !review.mapReady : !review.timeReady);
    next = { ...next, localChange: { ...current.localChange, pending }, routeNeedsReview: !!pending.length };
  }
  if ('usage' in intent && intent.usage) next = { ...next, apiRuns: mergeApiRuns(current.apiRuns, [intent.usage]) };
  return intent.kind === 'usage' ? next : geographicChecks(next, now);
}
