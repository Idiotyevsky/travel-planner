import { dayRouteStops, fetchPlaceUpdates, placeLookupKey, placeResolverVersion, resolvePlace, routeDirectionQuery, validPlaceName, type PlaceUpdates } from './route-map';
import { directionKey, directionReusable, directionTimingReady, fetchDirection, retainSavedDirection, savedDirection, type DirectionQuery } from './directions';
import { locationCity } from './trip-route';
import { mergeMediaSources } from './media';
import type { ApiSession } from './api-session';
import { holdsApiAllowance } from './api-usage';
import type { SavedTrip, Settings } from './types';
import { decideLocations } from './place-agent';
import { hotelMapNames } from './map-targets';
import { placeStatus } from './place-status';
import { bindHotelLocationEvidence } from './hotel-location';
import { staySegmentKey, sameStayCity } from './lodging';
import { revalidateTrip } from './trip-validation';
import { fitFlexibleRouteTimes } from './route-timing';
import { solveTripSchedule } from './schedule-solver';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { firstPlanLimits, reviewFirstPlanSchedule } from './first-plan-solver';
import { transportConnectionQueries } from './transport-schedule-solver';
import { selectedTransportStations } from './transport-timing';
import type { PlaceInvestigationPersistence } from './place-investigation';
import { hotelConnectionState } from './hotel-connections';

export function mapPlaceNames(trip: SavedTrip): string[] {
  return [...new Map(trip.plan.days.flatMap((_, index) => dayRouteStops(trip, index)).map(stop => [placeLookupKey(stop.name), stop.name])).values()];
}
export function comparisonPlaceNames(trip: SavedTrip, segmentKey?: string): string[] {
  const segment = trip.plan.stay.segments?.find(segment => staySegmentKey(segment) === segmentKey);
  const sights = trip.plan.days.flatMap((day, index) => !segment || day.date >= segment.checkIn && day.date <= segment.checkOut && sameStayCity(day.city || '', segment.city) ? dayRouteStops(trip, index) : []).filter(stop => stop.items.some(item => item.category === 'sight')).map(stop => stop.name);
  const stations = selectedTransportStations(trip).filter(stop => !segment || stop.date >= segment.checkIn && stop.date <= segment.checkOut && (!stop.place?.city || sameStayCity(stop.place.city, segment.city))).map(stop => stop.station);
  return [...new Map([...hotelMapNames(trip, segmentKey), ...sights, ...stations].map(name => [placeLookupKey(name), name])).values()];
}
export function plannedDirections(trip: SavedTrip, includeTransportComparison = false): DirectionQuery[] {
  const queries = trip.plan.days.flatMap((_, index) => {
    const stops = dayRouteStops(trip, index);
    return stops.slice(1).flatMap((to, offset) => { const query = routeDirectionQuery(trip, stops[offset], to); return query ? [query] : []; });
  });
  const now = Date.now();
  const boundaries = scheduleDayBoundaries(trip, now).flatMap(edge => edge.queries);
  const connections = includeTransportComparison ? transportConnectionQueries(trip, now) : [];
  return [...new Map([...boundaries, ...queries, ...connections].map(query => [directionKey(query), query])).values()];
}
export function mergePlaceUpdates(trip: SavedTrip, update: PlaceUpdates): SavedTrip {
  const lookups = Object.fromEntries(Object.entries(update.lookups).map(([key, incoming]) => {
    const existing = trip.placeLookups?.[key];
    return [key, existing?.selection === 'manual' && incoming.selection !== 'manual' ? existing : incoming];
  }));
  return { ...trip, sources: mergeMediaSources(trip.sources, update.sources), placeLookups: { ...trip.placeLookups, ...lookups }, research: [...new Map([...(trip.research || []), ...update.events].map(event => [event.id, event])).values()].slice(-100), updatedAt: new Date().toISOString() };
}

export async function prepareHotelConnections(trip: SavedTrip, settings: Settings, signal: AbortSignal, onProgress: (detail: string) => void, session: ApiSession, onUpdate: (trip: SavedTrip) => Promise<void>) {
  if (!settings.hasAmapKey) return ['尚未配置高德 Web 服务 Key，暂时只能核对已保存的接驳资料。'];
  let next = trip;
  const attemptedPlaces = new Set<string>();
  for (;;) {
    const names = hotelConnectionState(next, Date.now()).missingPlaces.filter(name => validPlaceName(name) && !attemptedPlaces.has(name)).slice(0, 10);
    if (!names.length) break;
    names.forEach(name => attemptedPlaces.add(name));
    const update = await fetchPlaceUpdates(next, names, signal, true, undefined, settings, onProgress, session, async partial => {
      next = mergePlaceUpdates(next, partial);
      await onUpdate(next);
    });
    if (update.errors.length) return update.errors;
  }
  const attemptedRoutes = new Set<string>();
  for (;;) {
    const queries = hotelConnectionState(next, Date.now()).missingRoutes.filter(query => !attemptedRoutes.has(directionKey(query)));
    if (!queries.length) break;
    for (const query of queries) {
      signal.throwIfAborted();
      const key = directionKey(query);
      attemptedRoutes.add(key);
      onProgress(`正在核对${query.from.name}至${query.to.name}的接驳`);
      const result = await fetchDirection(query, signal, session);
      if (!retainSavedDirection(savedDirection(next.directions, query), result)) {
        next = { ...next, directions: { ...next.directions, [key]: result } };
        await onUpdate(next);
      }
      if (result.status === 'error' && /Key|密钥|额度|权限|频繁|网络/.test(result.message)) return [result.message];
    }
  }
  return [];
}
/** Bind observed coordinates once. Existing model/manual choices remain authoritative. */
export function bindSavedPlaces(trip: SavedTrip): SavedTrip {
  trip = structuredClone(trip);
  bindHotelLocationEvidence(trip);
  const lookups = { ...trip.placeLookups };
  const stops = [...trip.plan.days.flatMap((_, index) => dayRouteStops(trip, index)), ...hotelMapNames(trip).map(name => ({ name, category: 'hotel', place: undefined, lookupName: undefined }))];
  for (const stop of stops) {
    const name = stop.name, key = placeLookupKey(name), place = resolvePlace(name, trip.sources, lookups, stop.category, locationCity(trip, name)) || stop.place;
    if (!place || lookups[key]?.selectedId && resolvePlace(name, [], lookups, stop.category)) continue;
    const sources = trip.sources.filter(source => source.state === 'read' && source.places?.some(value => value.id === place.id));
    const area = stop.lookupName !== undefined && stop.lookupName !== name;
    lookups[key] = { checkedAt: sources[0]?.queriedAt || new Date().toISOString(), candidates: [place], selectedId: place.id, resolverVersion: placeResolverVersion, queryCity: locationCity(trip, name), selection: 'automatic', decision: { kind: area ? 'area' : 'exact', reason: area ? `主要地点概览复用已保存的“${place.name}”作为接驳落点，内部细节保留在时间线。` : '复用本次规划已取得的唯一匹配坐标，不重新调查。', evidenceUrls: sources.map(source => source.url).slice(0, 8) } };
  }
  return { ...trip, placeLookups: lookups };
}

/** Locate comparison candidates without generating alternatives' road networks or
 * calling a model. Query only missing coordinates and persist every completed batch. */
export async function prepareHotelComparison(trip: SavedTrip, settings: Settings, signal: AbortSignal, onProgress?: (detail: string) => void, session?: ApiSession, onUpdate?: (trip: SavedTrip) => Promise<void>, options?: { skipReason?: string; retryUnresolved?: boolean; segmentKey?: string }): Promise<SavedTrip> {
  let next = bindSavedPlaces(structuredClone(trip));
  const pending = comparisonPlaceNames(next, options?.segmentKey).filter(name => validPlaceName(name) && !placeStatus(next, name).place && (options?.retryUnresolved !== false || !next.placeLookups?.[placeLookupKey(name)]));
  let message = options?.skipReason || (!settings.hasAmapKey ? '尚未配置高德 Web 服务 Key，候选位置尚未查询。' : '');
  if (!message) for (let offset = 0; offset < pending.length; offset += 10) {
    signal.throwIfAborted();
    const publish = async (update: PlaceUpdates) => { next = mergePlaceUpdates(next, update); await onUpdate?.(next); };
    const result = await fetchPlaceUpdates(next, pending.slice(offset, offset + 10), signal, true, undefined, { ...settings, hasKey: false }, onProgress, session, publish);
    await publish(result);
    if (result.errors.length) { message = result.errors[0]; break; }
  }
  const missingPlaces = comparisonPlaceNames(next, options?.segmentKey).filter(name => !placeStatus(next, name).place);
  next.hotelMapPreparation = { preparedAt: new Date().toISOString(), missingPlaces, message: message || (missingPlaces.length ? '部分位置尚未匹配，已保存查询结果和具体缺口。' : '酒店与主要景点位置已保存，打开比较地图直接使用。') };
  await onUpdate?.(next); return next;
}

/** Called before publishing a plan, or by an explicit completion action; never on map mount. */
export async function prepareTripMap(trip: SavedTrip, settings: Settings, signal: AbortSignal, onProgress?: (detail: string) => void, session?: ApiSession, onUpdate?: (trip: SavedTrip) => Promise<void>, options?: { fitFlexibleVisits?: boolean; repairDates?: string[]; adjustmentBase?: SavedTrip; compareInitialChoices?: boolean; refreshTiming?: boolean; investigateAmbiguous?: boolean; places?: PlaceInvestigationPersistence; placeInvestigationSaved?: boolean }): Promise<SavedTrip> {
  let next = bindSavedPlaces(structuredClone(trip));
  const warnings: string[] = [];
  const attemptedRoutes = new Set<string>(); let routesStopped = false;
  const queryReadyRoutes = async () => {
    if (routesStopped || !settings.hasAmapKey) return;
    for (const query of plannedDirections(next, options?.compareInitialChoices)) {
      signal.throwIfAborted();
      const key = directionKey(query), saved = savedDirection(next.directions, query);
      if (attemptedRoutes.has(key) || (options?.refreshTiming ? directionTimingReady(saved, Date.now()) : directionReusable(saved))) continue;
      attemptedRoutes.add(key);
      onProgress?.(`正在保存${query.from.name}至${query.to.name}的实际路线`);
      const result = await fetchDirection(query, signal, session);
      if (!retainSavedDirection(saved, result)) next = { ...next, directions: { ...next.directions, [key]: result }, updatedAt: new Date().toISOString() };
      await onUpdate?.(next);
      if (result.status === 'error' && /Key|密钥|额度|权限|频繁|网络/.test(result.message)) { warnings.push(result.message); routesStopped = true; break; }
    }
  };
  const publish = async (update: PlaceUpdates) => { next = mergePlaceUpdates(next, update); await onUpdate?.(next); await queryReadyRoutes(); };
  const continuing = options?.places?.resume;
  if (settings.hasAmapKey || continuing) {
    const pending = continuing || options?.placeInvestigationSaved ? [] : mapPlaceNames(next).filter(name => validPlaceName(name) && !resolvePlace(name, next.sources, next.placeLookups));
    for (let offset = 0; offset < pending.length; offset += 10) {
      signal.throwIfAborted();
      // Finish deterministic geography and available roads before any optional ambiguity investigation.
      const result = await fetchPlaceUpdates(next, pending.slice(offset, offset + 10), signal, true, undefined, { ...settings, hasKey: false }, onProgress, session, publish);
      await publish(result); warnings.push(...result.errors);
      if (result.errors.length) break;
    }
    if (!continuing) await queryReadyRoutes();
    const ambiguous = continuing?.names ?? mapPlaceNames(next).filter(name => !resolvePlace(name, next.sources, next.placeLookups) && next.placeLookups?.[placeLookupKey(name)]?.candidates.length);
    const shouldInvestigate = options?.investigateAmbiguous !== false || !!continuing;
    if (shouldInvestigate && !options?.placeInvestigationSaved && (settings.hasKey || continuing) && ambiguous.length && !warnings.length) {
      const lookups = structuredClone(Object.fromEntries(ambiguous.map(name => [placeLookupKey(name), next.placeLookups![placeLookupKey(name)]])));
      const sources: SavedTrip['sources'] = [];
      const result = await decideLocations(next, ambiguous, lookups, sources, settings, signal, onProgress, session, 'geography', options?.places);
      await publish({ sources, lookups, errors: [], events: result.events }); warnings.push(...result.errors);
    }
  } else warnings.push('未配置高德 Web 服务 Key，当前保留文字地点与参考安排；配置后可按需补齐坐标与路线。');
  // Main routes have priority. Alternatives use only the remaining shared allowance.
  next = await prepareHotelComparison(next, settings, signal, onProgress, session, onUpdate, { retryUnresolved: false, skipReason: warnings.find(message => /Key|密钥|额度|权限|频繁|网络/.test(message)) });
  if (options?.fitFlexibleVisits || options?.repairDates?.length) {
    const result = solveTripSchedule(next, { now: Date.now(), dates: options.repairDates, adjustmentBase: options.adjustmentBase });
    next = result.trip;
    const walkingRepairs = result.days.filter(day => day.status === 'conflict' && day.checks.filter(check => check.severity === 'error').every(check => check.code === 'route_time_conflict')).map(day => day.date);
    if (options.fitFlexibleVisits && walkingRepairs.length) next = fitFlexibleRouteTimes(next, new Set(walkingRepairs));
  }
  if (options?.compareInitialChoices) {
    const now = Date.now(), review = reviewFirstPlanSchedule(next, now);
    const stage = '备选组合接驳';
    let remaining = firstPlanLimits.comparisonRoutes - (session?.run.calls.filter(call => call.stage === stage && holdsApiAllowance(call)).length ?? 0);
    let refreshed = false;
    if (settings.hasAmapKey && !routesStopped && !warnings.some(message => /Key|密钥|额度|权限|频繁|网络/.test(message))) {
      for (const query of review.routes) {
        signal.throwIfAborted();
        if (remaining <= 0 || session && !session.availableServices(true)) break;
        const key = directionKey(query), saved = savedDirection(next.directions, query);
        if (attemptedRoutes.has(key) || directionTimingReady(saved, now)) continue;
        attemptedRoutes.add(key);
        remaining--;
        onProgress?.(`正在核对备选组合的${query.from.name}至${query.to.name}接驳`);
        const result = await fetchDirection(query, signal, session, stage);
        if (result.status === 'error' && /Key|密钥|额度|权限|频繁|网络/.test(result.message)) { warnings.push(result.message); break; }
        if (retainSavedDirection(saved, result)) continue;
        next = { ...next, directions: { ...next.directions, [key]: result }, updatedAt: new Date().toISOString() };
        refreshed = true;
        await onUpdate?.(next);
      }
    }
    next = refreshed ? reviewFirstPlanSchedule(next, Date.now()).trip : review.trip;
  }
  next.mapPreparation = mapSummary(next,options,warnings);
  next = revalidateTrip(next);
  await onUpdate?.(next);
  return next;
}

export function mapSummary(next: SavedTrip, options?: {compareInitialChoices?:boolean;refreshTiming?:boolean}, warnings:string[]=[]): NonNullable<SavedTrip['mapPreparation']> {
  const missingPlaces = mapPlaceNames(next).filter(name => !resolvePlace(name, next.sources, next.placeLookups));
  const now = Date.now();
  const missingRoutes = plannedDirections(next, options?.compareInitialChoices).filter(query => {
    const saved = savedDirection(next.directions, query);
    return options?.refreshTiming ? !directionTimingReady(saved, now) : saved?.status !== 'ready';
  }).length;
  return { preparedAt: new Date().toISOString(), status: missingPlaces.length || missingRoutes ? 'partial' : 'ready', missingPlaces, missingRoutes, message: warnings[0] || (missingPlaces.length || missingRoutes ? '部分地图资料尚未取得，已保存现有结果；打开地图不会重新调查。' : '地点与路线已随方案保存，打开地图直接展示。') };
}
