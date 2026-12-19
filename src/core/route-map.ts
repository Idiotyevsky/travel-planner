import {countyHomonym} from './place-match';
import { z } from 'zod';
import { request } from '../platform/bridge';
import { cleanPlaceName } from './media';
import { placeSchema, type ActivityTransportMode, type TransportService, type Place, type PlaceLookup, type SavedTrip, type Source, type TravelPlan, type Settings, type ResearchEvent } from './types';
import { locationCity, routeStops } from './trip-route';
import type { DirectionQuery } from './directions';
import { inContextCity, placeContext } from './place-context';
import { decideLocations } from './place-agent';
import type { ApiSession } from './api-session';
import { splitLocationNames } from './location-names';
import { outlineRouteStops } from './route-outline';
import { dailyTransportNames, hotelMapName, mapLocationName } from './map-targets';
import { matchPlace, placeFits } from './place-match';
import { matchHotelLocation } from './hotel-location';
import { scopedPlaceName, splitPlaceScope } from './place-identity';
import { hotelForDate } from './hotels';
import { activityTransportMode, inferredTransportMode, isRoadReference, isScheduledTransport, linkedTransportOption, roadTransportMode } from './transport-mode';
import { flightTerminalKey, specificServiceStation, transportTimetable } from './transport-service';

export type RouteStop = { key: string; name: string; category: string; items: TravelPlan['days'][number]['items']; place?: Place; lookupName?: string; incoming?: RouteStop[] };
export type LocateOptions = { force?: boolean; prepareMap?: boolean; hotelChangeId?: string; hotelComparison?: boolean; staySegmentKey?: string; investigate?: boolean; selection?: { name: string; id: string }; routes?: DirectionQuery[]; forceRoutes?: boolean; keyword?: { name: string; query: string }; onProgress?: (detail: string) => void; usageOperationId?: string };
export type PlaceUpdates = { sources: Source[]; lookups: Record<string, PlaceLookup>; errors: string[]; events: ResearchEvent[] };
export const placeLookupKey = (name: string) => cleanPlaceName(name);
export const placeResolverVersion = 6;
export function observedPlaces(value: unknown): Place[] {
  const parsed = z.object({ pois: z.array(z.object({ id: z.string(), name: z.string(), location: z.string(), address: z.unknown().optional(), cityname: z.unknown().optional(), adname: z.unknown().optional(), type: z.unknown().optional(), adcode: z.unknown().optional() })).default([]) }).safeParse(value);
  if (!parsed.success) return [];
  return parsed.data.pois.flatMap(poi => {
    const coordinates = poi.location.split(',');
    if (coordinates.length !== 2 || coordinates.some(value => !value.trim())) return [];
    const [longitude, latitude] = coordinates.map(Number);
    const text = (value: unknown) => typeof value === 'string' ? value : undefined;
    const place = placeSchema.safeParse({ id: poi.id, name: poi.name, longitude, latitude, address: text(poi.address) || '', city: text(poi.cityname), district: text(poi.adname), type: text(poi.type), adcode: text(poi.adcode), provider: 'amap', coordinateSystem: 'gcj02' });
    return place.success && (latitude !== 0 || longitude !== 0) ? [place.data] : [];
  }).slice(0, 10);
}
export function validPlaceName(name: string): boolean {
  return cleanPlaceName(name).length >= 2 && !/^(?:家|住处|住宿处|住宿区域|住宿周边|目的地|出发车站|酒店|酒店附近|当地|市区|途中|车上|火车上|列车上|大巴上|机上|船上|码头|上车点|下车点|待定站点|待核站点)$/.test(cleanPlaceName(name)) && splitLocationNames(name, true).length <= 1 && !/→|->|—>/.test(name);
}
export function resolvePlace(name: string, sources: Source[], lookups?: SavedTrip['placeLookups'], category?: string, city?: string): Place | undefined {
  if (!validPlaceName(name)) return;
  const lookup = lookups?.[placeLookupKey(name)];
  const scope = splitPlaceScope(name), expectedCity = scope.city || city;
  const legacy = scope.city ? lookups?.[placeLookupKey(scope.name)] : undefined;
  const active = lookup || legacy;
  const selected = active?.candidates.find(place => place.id === active.selectedId);
  if (selected && (!expectedCity || inContextCity(selected, expectedCity)) && (active?.selection === 'manual' || (placeFits(scope.name, selected, category) && !(active?.decision?.kind==='exact' && countyHomonym(scope.name,selected))))) return selected;
  // "near/outside a place" is an activity area, not the same POI as the place itself.
  if (/景区外|出口附近|入口附近|周边|附近|一带|外围/.test(name)) return;
  const places = [...new Map([...sources.flatMap(source => source.state === 'read' ? source.places || [] : []), ...active?.candidates || []].map(place => [place.id, place])).values()];
  return matchPlace(scope.name, expectedCity ? places.filter(place => inContextCity(place, expectedCity)) : places, category);
}
export function resolveServiceStation(trip: SavedTrip, name: string, mode: TransportService['mode'], city?: string) {
  const qualified = city && `${city.replace(/市$/, '')} · ${name}`;
  const direct = (qualified && resolvePlace(qualified, trip.sources, trip.placeLookups, 'transport', city)) ||
    resolvePlace(name, trip.sources, trip.placeLookups, 'transport', city);
  const confirmed = !direct && !city ? Object.entries(trip.placeLookups || {}).flatMap(([key, lookup]) => {
    const selected = lookup.candidates.find(place => place.id === lookup.selectedId);
    return selected?.city && key === placeLookupKey(`${selected.city.replace(/市$/, '')} · ${name}`) ? [selected] : [];
  }) : [];
  const place = direct || (confirmed.length === 1 ? confirmed[0] : undefined);
  if (!place?.city || place.precision === 'city' || !specificServiceStation(name, mode)) return;
  const terminal = mode === 'air' && flightTerminalKey(name);
  if (terminal ? flightTerminalKey(place.name) !== terminal : place.name.normalize('NFKC').replace(/\s/g, '') !== name.normalize('NFKC').replace(/\s/g, '')) return;
  return place;
}
export function pendingPlaceNames(trip: SavedTrip, names: string[], now = Date.now()): string[] {
  return [...new Map(names.filter(validPlaceName).map(name => [placeLookupKey(name), name])).values()].filter(name => {
    if (resolvePlace(name, trip.sources, trip.placeLookups, undefined, locationCity(trip, name))) return false;
    const lookup = trip.placeLookups?.[placeLookupKey(name)];
    return !lookup || lookup.resolverVersion !== placeResolverVersion || lookup.queryCity !== locationCity(trip, name) || now - Date.parse(lookup.checkedAt) > 12 * 3600000;
  }).slice(0, 10);
}
export function detailedDayRouteStops(trip: SavedTrip, dayIndex: number): RouteStop[] {
  const stops: RouteStop[] = [];
  const day = trip.plan.days[dayIndex];
  if (!day) return stops;
  const arrivalCity = (index: number, side: 'arrival' | 'departure') => {
    const neighbor = day.items[index], option = neighbor && linkedTransportOption(trip, neighbor);
    const service = option && transportTimetable(trip.sources, option)?.service;
    const endpoint = service?.[side];
    return service && endpoint?.date === day.date ? resolveServiceStation(trip, endpoint.station, service.mode)?.city : undefined;
  };
  for (const [index, item] of day.items.entries()) {
    const raw = item.location || item.title;
    const names = dailyTransportNames(trip, item, dayIndex, splitLocationNames(raw, item.category === 'transport'));
    for (const value of names) {
      const returningHome = /^(?:家|住处)$/.test(value) && item.category === 'transport' && /回家|到家|返家|至住处|回住处/.test(item.title);
      const dayHotel = hotelForDate(trip, trip.plan.days[dayIndex].date, /退房|取.*行李/.test(item.title));
      const name = returningHome ? value : mapLocationName(trip, /^(?:家|出发地)$/.test(value) ? trip.draft.origin : /^(?:住宿处|住处|住宿周边|酒店)$/.test(value) ? dayHotel ? hotelMapName(trip, dayHotel)! : value : value, item, trip.plan.days[dayIndex].date);
      if (!name.trim()) continue;
      const previous = stops.at(-1), normalized = cleanPlaceName(name);
      const locate = (category?: string) => {
        const direct = resolvePlace(name, trip.sources, trip.placeLookups, category, locationCity(trip, name, day.city));
        if (direct || item.category === 'transport' || splitPlaceScope(name).city) return direct;
        // On a cross-city day, the main city can differ from an immediate station stop's city.
        const city = [...new Set([arrivalCity(index - 1, 'arrival'), arrivalCity(index + 1, 'departure')].filter(Boolean))];
        return city.length === 1 ? resolvePlace(name, trip.sources, trip.placeLookups, category, city[0]) : undefined;
      };
      if (previous?.key === normalized) {
        if (!previous.items.includes(item)) previous.items.push(item);
        if (['hotel', 'sight', 'transport'].includes(item.category) && (previous.category === 'rest' || previous.category === 'meal')) { previous.name = name; previous.category = item.category; previous.place = locate(item.category); }
      }
      else stops.push({ key: normalized, name, category: item.category, items: [item], place: locate(item.category === 'rest' || item.category === 'meal' ? undefined : item.category) });
    }
  }
  return stops;
}
export function dayRouteStops(trip: SavedTrip, dayIndex: number): RouteStop[] {
  return outlineRouteStops(trip, detailedDayRouteStops(trip, dayIndex), dayIndex).map(stop => {
    const name = scopedPlaceName(trip, stop.name, locationCity(trip, stop.name, trip.plan.days[dayIndex]?.city));
    return name === stop.name ? stop : { ...stop, name, key: placeLookupKey(name), lookupName: name };
  });
}
export function journeyRouteStops(trip: SavedTrip): RouteStop[] {
  const observedStops = trip.plan.days.flatMap((_, index) => detailedDayRouteStops(trip, index));
  return routeStops(trip.draft).map((name, index) => {
    const related = trip.plan.days.flatMap(day => day.items).filter(item => item.location.includes(name) || item.title.includes(name));
    const saved = resolvePlace(name, trip.sources, trip.placeLookups);
    // Reuse the itinerary's actual terminal, not an invented city-centre point.
    // Multiple terminals remain unresolved rather than choosing one by rank.
    const terminals = [...new Map(observedStops.filter(stop => stop.category === 'transport' && stop.place?.city && inContextCity(stop.place, name) && stop.items.some(item => {
      const mode = activityTransportMode(item, trip);
      return isScheduledTransport(mode) && specificServiceStation(stop.place!.name, mode);
    })).map(stop => [stop.place!.id, stop])).values()];
    const terminal = !saved && terminals.length === 1 ? terminals[0] : undefined;
    return { key: `${placeLookupKey(name)}-${index}`, name: terminal?.name || name, category: 'transport', items: terminal ? terminal.items : related, place: saved || terminal?.place };
  });
}
export function suggestedRouteMode(from: RouteStop, to: RouteStop, fallback: string, trip?: SavedTrip): ActivityTransportMode {
  const shared = from.items.filter(item => to.items.includes(item));
  const skipped = to.incoming?.slice(1, -1).flatMap(stop => stop.items) || [];
  const modes = [...shared, ...skipped].map(item => activityTransportMode(item, trip)).filter(mode => mode !== undefined);
  const inService = modes.find(isScheduledTransport) || modes.find(isRoadReference) || modes[0];
  if (inService) return inService;
  const localArrival = to.items.filter(item => !isScheduledTransport(activityTransportMode(item, trip))).map(item => item.transport.split(/[，；;。]/)[0]).join(' ');
  const namedConnection = inferredTransportMode(localArrival);
  if (isRoadReference(namedConnection) && namedConnection) return namedConnection;
  return roadTransportMode(localArrival) || roadTransportMode(fallback) || 'driving';
}
export function routeDirectionQuery(trip: SavedTrip, from: RouteStop, to: RouteStop, override?: ActivityTransportMode): DirectionQuery | undefined {
  const planned = suggestedRouteMode(from, to, trip.draft.transport, trip);
  const mode = isScheduledTransport(planned) || isRoadReference(planned) ? planned : override || planned;
  const make = (a: RouteStop, b: RouteStop, travel: ActivityTransportMode): DirectionQuery | undefined => {
    if (!a.place || !b.place || isScheduledTransport(travel) || a.place.longitude === b.place.longitude && a.place.latitude === b.place.latitude) return;
    return { from: a.place, to: b.place, mode: travel === 'shuttle' || travel === 'special_bus' ? 'driving' : travel, city: a.place.city || locationCity(trip, a.name), cityd: b.place.city || locationCity(trip, b.name) };
  };
  const query = make(from, to, mode);
  if (!query) return;
  const path = to.incoming;
  if (path && path.length > 2 && path.every(stop => !!stop.place)) {
    const via = path.slice(1).flatMap((stop, index) => {
      const previous = path[index], travel = suggestedRouteMode(previous, stop, trip.draft.transport, trip);
      if (isScheduledTransport(travel) || isRoadReference(travel) && !isRoadReference(mode)) return [];
      const segment = make(previous, stop, isRoadReference(travel) ? travel : override || travel); return segment ? [segment] : [];
    });
    if (via.length) query.via = via;
  }
  return query;
}
export async function fetchPlaceUpdates(trip: SavedTrip, names: string[], signal: AbortSignal, force = false, keyword?: { name: string; query: string }, settings?: Settings, onProgress?: (detail: string) => void, session?: ApiSession, onUpdate?: (update: PlaceUpdates) => Promise<void>) {
  const sources: Source[] = [], lookups: Record<string, PlaceLookup> = {}, errors: string[] = [], events: ResearchEvent[] = [];
  const queries = force ? [...new Set(names)].filter(validPlaceName).slice(0, 10) : pendingPlaceNames(trip, names);
  const queryApi = (operation: Parameters<typeof request>[0], payload: unknown) => session ? session.request(operation, payload, signal, { stage: 'places', essential: true }) : request(operation, payload, signal);
  for (const name of queries) {
    signal.throwIfAborted();
    try {
      const previous = trip.placeLookups?.[placeLookupKey(name)];
      // A saved user override remains authoritative even if a later service search changes ranking.
      if (previous?.selectedId && previous.selection !== 'automatic' && keyword?.name !== name) { lookups[placeLookupKey(name)] = { ...previous, resolverVersion: placeResolverVersion, selection: 'manual' }; continue; }
      const city = locationCity(trip, name);
      onProgress?.(`正在查找${name}的地点资料`);
      const query = keyword?.name === name ? keyword.query.trim() : splitPlaceScope(name).name;
      const payload = { keywords: query, city };
      const data = await queryApi('amap_poi', payload);
      let queriedAt = session?.observationTime('amap_poi', payload) ?? new Date().toISOString();
      const context = placeContext(trip, name);
        let places = observedPlaces(data).filter(place => inContextCity(place, city));
        const hotelMatch = context.category === 'hotel' ? matchHotelLocation(trip, name, places, city) : undefined;
        let selectedId = context.area ? undefined : context.category === 'hotel' ? hotelMatch?.place.id : matchPlace(query, places, context.category)?.id;
      const isCity = routeStops(trip.draft).some(value => cleanPlaceName(value) === cleanPlaceName(name));
      if (isCity && !selectedId && !keyword) {
        const geo = await queryApi('amap_geocode', { address: name, city: name }) as { geocodes?: { location?: string; formatted_address?: string; level?: string }[] };
        const cities = (geo.geocodes || []).filter(value => /市|区县|区|县/.test(value.level || '')).flatMap((value, index) => observedPlaces({ pois: [{ id: `geocode-${placeLookupKey(name)}-${index}`, name: value.formatted_address || name, location: value.location, address: value.formatted_address || name }] })).map(place => ({ ...place, precision: 'city' as const }));
        if (cities.length) {
          places = cities; selectedId = cities.length === 1 ? cities[0].id : undefined;
          queriedAt = session?.observationTime('amap_geocode', { address: name, city: name }) ?? queriedAt;
        }
      }
      const url = `https://www.amap.com/search?query=${encodeURIComponent(`${city} ${query}`)}`;
        lookups[placeLookupKey(name)] = { checkedAt: queriedAt, candidates: places, selectedId, resolverVersion: placeResolverVersion, queryCity: city, queryStatus: 'success', selection: 'automatic', decision: selectedId ? { kind: hotelMatch?.kind || 'exact', reason: hotelMatch?.reason || (places.find(place => place.id === selectedId)?.precision === 'city' ? '按行政区地理编码采用城市参考点，用于全程范围展示；不代表具体车站或景区入口。' : '结合查询城市，采用高德返回的唯一名称匹配地点。'), evidenceUrls: [url, ...(hotelMatch?.evidenceUrls || [])] } : { kind: 'unresolved', reason: places.length ? '高德返回了候选位置，名称和位置尚未唯一匹配。' : '高德没有返回可匹配的位置，需进一步调查名称或地址。', evidenceUrls: [url] } };
      sources.push({ id: '', title: `高德地点 · ${name}`, url, excerpt: places.length ? '实际名称、城市、地址、类型和坐标；有歧义时由地点 Agent 继续调查并决策。' : '本次未找到可定位地点，需由助手继续调查。', queriedAt, kind: 'map', state: 'read', engine: '高德 Web 服务', places });
    } catch (error) {
      signal.throwIfAborted();
      const message = (error instanceof Error ? error.message : '地点查询未完成').slice(0, 1500), previous = trip.placeLookups?.[placeLookupKey(name)];
      errors.push(message);
      lookups[placeLookupKey(name)] = { ...previous, checkedAt: new Date().toISOString(), candidates: previous?.candidates || [], resolverVersion: placeResolverVersion, queryCity: locationCity(trip, name), queryStatus: 'error', queryError: message };
      await onUpdate?.({ sources: [], lookups: { [placeLookupKey(name)]: lookups[placeLookupKey(name)] }, errors: [message], events: [] });
      break;
    }
    await onUpdate?.({ sources: [sources.at(-1)!], lookups: { [placeLookupKey(name)]: lookups[placeLookupKey(name)] }, errors: [], events: [] });
  }
  const unresolved = queries.filter(name => lookups[placeLookupKey(name)] && !lookups[placeLookupKey(name)].selectedId);
  if (unresolved.length && !errors.length && settings?.hasKey && trip.kind === 'ai') {
    const result = await decideLocations(trip, unresolved, lookups, sources, settings, signal, onProgress, session); events.push(...result.events); errors.push(...result.errors);
  } else for (const name of unresolved) {
    const lookup = lookups[placeLookupKey(name)];
    if (lookup.queryStatus === 'error') continue;
    lookup.decision = { kind: 'unresolved', reason: !lookup.candidates.length ? '高德没有返回可匹配的位置，需进一步调查名称或地址。' : '已取得位置候选，名称、城市和类型尚不足以唯一匹配；保留已有安排，助手可继续调查。', evidenceUrls: lookup.decision?.evidenceUrls || [] };
  }
  return { sources, lookups, errors, events };
}
export function selectPlace(trip: SavedTrip, name: string, id: string): SavedTrip {
  const key = placeLookupKey(name), lookup = trip.placeLookups?.[key];
  if (!lookup?.candidates.some(place => place.id === id)) throw new Error('这个地点不在查询候选中，请重新查询后选择');
  return { ...trip, placeLookups: { ...trip.placeLookups, [key]: { ...lookup, selectedId: id, selection: 'manual', resolverVersion: placeResolverVersion, decision: { kind: 'specific', reason: '采用你主动指定的地点，助手后续补查会保留此选择。', evidenceUrls: [] } } }, updatedAt: new Date().toISOString() };
}
// AMap uses its own GCJ-02 place coordinates in longitude/latitude order.
export const mapCoordinates = (place: Place): [number, number] => [place.longitude, place.latitude];
