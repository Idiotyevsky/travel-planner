import { request } from '../platform/bridge';
import type { Direction, DirectionStep, Place, RouteMode } from './types';

export type DirectionQuery = { from: Place; to: Place; mode: RouteMode; city: string; cityd: string; via?: DirectionQuery[] };
type ObjectData = Record<string, unknown>;
const object = (value: unknown): ObjectData => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectData : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const number = (value: unknown): number | null => typeof value === 'string' && value.trim() || typeof value === 'number' ? Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null : null;
export const coordinateText = (place: Place) => `${place.longitude.toFixed(6)},${place.latitude.toFixed(6)}`;
const cityKey = (city: string) => city.trim().replace(/市$/, '');
const directionPrefix = (query: DirectionQuery) => `amap-road-v1:${query.mode}:${coordinateText(query.from)}:${coordinateText(query.to)}:`;
export const directionKey = (query: DirectionQuery) => `${directionPrefix(query)}${query.mode === 'transit' ? cityKey(query.city) : ''}:${query.mode === 'transit' ? cityKey(query.cityd) : ''}`;
export const directionFresh = (value?: Direction, now = Date.now()) => !!value && now - Date.parse(value.queriedAt) < (value.status === 'error' ? 60000 : 24 * 3600000);
/** Geometry is a saved planning result, not a daily expiring decision. Refresh is explicit. */
export const directionReusable = (value?: Direction) => !!value && value.status !== 'error' && value.parts.length > 0;
export const directionTimingReady = (value: Direction | undefined, now: number) =>
  directionReusable(value) && value?.status === 'ready' && typeof value.duration === 'number' && directionFresh(value, now);
export function measuredWalkingDistance(route: Direction | undefined, now = Date.now()) {
  if (!route || route.status === 'error' || !directionFresh(route, now)) return;
  return route.mode === 'walking' ? route.distance ?? undefined : route.walkingDistance;
}

/** A refresh with less evidence must not hide a usable saved observation. */
export function retainSavedDirection(saved: Direction | undefined, incoming: Direction) {
  if (!saved) return false;
  return saved.queriedAt > incoming.queriedAt || directionReusable(saved) &&
    (!directionReusable(incoming) || saved.status === 'ready' && incoming.status === 'partial' || saved.duration !== null && incoming.duration === null);
}
function directSavedDirection(records: Record<string, Direction> | undefined, query: DirectionQuery): Direction | undefined {
  const direct = records?.[directionKey(query)];
  if (direct) return direct;
  // Read old cache keys without making the user regenerate their saved routes.
  const prefix = directionPrefix(query);
  return Object.entries(records || {}).find(([key]) => {
    if (!key.startsWith(prefix)) return false;
    const [city, cityd] = key.slice(prefix.length).split(':');
    return query.mode !== 'transit' || cityKey(city || '') === cityKey(query.city) && cityKey(cityd || '') === cityKey(query.cityd);
  })?.[1];
}
export function savedDirection(records: Record<string, Direction> | undefined, query: DirectionQuery): Direction | undefined {
  const direct = directSavedDirection(records, query);
  if (directionReusable(direct) || !query.via?.length) return direct;
  const segments = query.via;
  if (coordinateText(segments[0].from) !== coordinateText(query.from) || coordinateText(segments.at(-1)!.to) !== coordinateText(query.to) || segments.some((segment, index) => index > 0 && coordinateText(segments[index - 1].to) !== coordinateText(segment.from))) return direct;
  const cached = segments.map(segment => directSavedDirection(records, segment));
  if (cached.some(record => !directionReusable(record))) return direct;
  const values = cached as Direction[], parts = values.flatMap(record => record.parts);
  if (parts.length > 2000) return direct;
  const sum = (field: 'distance' | 'duration') => values.some(record => record[field] === null) ? null : values.reduce((total, record) => total + record[field]!, 0);
  const walking = values.map(record => record.mode === 'walking' ? record.distance : record.mode === 'driving' ? 0 : record.walkingDistance);
  const walkingDistance = walking.every((distance): distance is number => typeof distance === 'number') ? walking.reduce((total, distance) => total + distance, 0) : undefined;
  return { mode: query.mode, status: values.some(record => record.status === 'partial') ? 'partial' : 'ready', queriedAt: values.map(record => record.queriedAt).sort()[0], distance: sum('distance'), duration: sum('duration'), walkingDistance, parts, message: '复用已保存的实际分段轨迹；中途用餐和休息不单独标点。' };
}
export const modeNames: Record<RouteMode, string> = { driving: '驾车', walking: '步行', transit: '公交 / 地铁' };

/** Each returned run is independent. Invalid or absent geometry must never become an invented straight link. */
export function polylineRuns(value: unknown): [number, number][][] {
  if (typeof value !== 'string') return [];
  const runs: [number, number][][] = []; let run: [number, number][] = [];
  const flush = () => { if (run.length >= 2) runs.push(run); run = []; };
  for (const token of value.split(';')) {
    const fields = token.split(',');
    const [lng, lat] = fields.map(Number);
    if (fields.length !== 2 || fields.some(value => !value.trim()) || !Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 85) { flush(); continue; }
    if (!run.length || run[run.length - 1][0] !== lng || run[run.length - 1][1] !== lat) run.push([lng, lat]);
  }
  flush(); return runs;
}
export function parseDirections(data: unknown, mode: RouteMode, queriedAt = new Date().toISOString()): Direction {
  const route = object(object(data).route), path = object(array(mode === 'transit' ? route.transits : route.paths)[0]);
  const result: Direction = { mode, status: 'ready', queriedAt, distance: number(path.distance), duration: number(path.duration), message: '', parts: [] };
  const stepsSummary: DirectionStep[] = [];
  if (mode === 'transit') {
    result.fare = number(path.cost);
    const walkingDistance = number(path.walking_distance);
    if (walkingDistance !== null) result.walkingDistance = walkingDistance;
  }
  if (mode === 'walking') result.fare = 0;
  let missing = false, points = 0;
  const add = (value: unknown, kind: Direction['parts'][number]['kind'], name: string) => {
    const paths = polylineRuns(value);
    if (paths.length > 1) missing = true;
    if (!paths.length) { missing = true; return; }
    for (const geometry of paths) {
      points += geometry.length;
      if (points > 30000 || result.parts.length >= 2000) { missing = true; return; }
      result.parts.push({ kind, name: name.slice(0, 200), path: geometry });
    }
  };
  const walk = (value: unknown) => {
    const walking = object(value), steps = array(walking.steps);
    const walkDist = number(walking.distance), walkDur = number(walking.duration);
    if (walkDist && walkDist >= 40) {
      stepsSummary.push({ kind: 'walk', label: `步行 ${Math.round(walkDist)} 米`, distance: walkDist, duration: walkDur ?? undefined });
    }
    for (const step of steps) {
      const item = object(step), tokens = typeof item.polyline === 'string' ? item.polyline.split(';') : [];
      // AMap can encode a one-metre turn using two identical rounded coordinates.
      // It has no drawable length; it is not a missing transit leg.
      const coordinates = tokens[0]?.split(',').map(Number);
      const collapsedTurn = number(item.distance) !== null && number(item.distance)! <= 1 && tokens.length >= 2 && tokens.every(token => token === tokens[0]) && coordinates?.length === 2 && coordinates.every(Number.isFinite) && Math.abs(coordinates[0]) <= 180 && Math.abs(coordinates[1]) <= 85;
      if (!collapsedTurn) add(item.polyline, 'walking', String(item.instruction || item.road || '步行'));
    }
    if (!steps.length && number(walking.distance)! > 0) missing = true;
  };
  if (mode === 'transit') {
    for (const value of array(path.segments)) {
      const segment = object(value); walk(segment.walking);
      const bus = object(array(object(segment.bus).buslines)[0]);
      if (Object.keys(bus).length) {
        const rawName = String(bus.name || '公交 / 地铁');
        const shortLine = rawName.replace(/\([^)]*\)/g, '').trim() || rawName;
        const isSubway = /地铁|轻轨|轨道|APM|磁浮|快线/i.test(`${rawName} ${String(bus.type || '')}`);
        const fromStop = typeof object(bus.departure_stop).name === 'string' ? String(object(bus.departure_stop).name) : undefined;
        const toStop = typeof object(bus.arrival_stop).name === 'string' ? String(object(bus.arrival_stop).name) : undefined;
        const viaNum = number(bus.via_num);
        stepsSummary.push({
          kind: isSubway ? 'subway' : 'bus',
          label: shortLine.slice(0, 60),
          ...(fromStop ? { fromStop } : {}),
          ...(toStop ? { toStop } : {}),
          ...(viaNum !== null ? { viaStops: Math.round(viaNum) + 1 } : {}),
          ...(number(bus.distance) !== null ? { distance: number(bus.distance)! } : {}),
          ...(number(bus.duration) !== null ? { duration: number(bus.duration)! } : {}),
        });
        add(bus.polyline, 'transit', rawName);
      }
      for (const key of ['railway', 'taxi']) {
        const part = object(segment[key]);
        // AMap emits railway:{alters:[],spaces:[],via_stops:[]} even for a bus-only
        // segment. Empty metadata is not an unreturned railway connection.
        const present = typeof part.name === 'string' && part.name.trim() || typeof part.id === 'string' && part.id.trim() || (number(part.distance) || 0) > 0 || typeof part.polyline === 'string' && part.polyline.trim();
        if (present) {
          stepsSummary.push({
            kind: key === 'railway' ? 'rail' : 'taxi',
            label: String(part.name || (key === 'railway' ? '城际铁路' : '出租车')).slice(0, 60),
            ...(number(part.distance) !== null ? { distance: number(part.distance)! } : {}),
            ...(number(part.duration) !== null ? { duration: number(part.duration)! } : {}),
          });
          if (part.polyline) add(part.polyline, 'transit', String(part.name || '换乘')); else missing = true;
        }
      }
    }
  } else {
    const majorRoads: string[] = [];
    for (const value of array(path.steps)) {
      const step = object(value);
      const road = typeof step.road === 'string' ? step.road.trim() : '';
      if (road && !majorRoads.includes(road) && majorRoads.length < 4) majorRoads.push(road);
      add(step.polyline, mode, String(step.instruction || step.road || modeNames[mode]));
    }
    if (result.distance !== null || majorRoads.length) {
      stepsSummary.push({
        kind: mode === 'walking' ? 'walk' : 'drive',
        label: majorRoads.length ? `${mode === 'walking' ? '沿' : '经'}${majorRoads.slice(0, 3).join(' · ')}` : modeNames[mode],
        ...(result.distance !== null ? { distance: result.distance } : {}),
        ...(result.duration !== null ? { duration: result.duration } : {}),
      });
    }
  }
  if (stepsSummary.length) result.steps = stepsSummary.slice(0, 40);
  if (!result.parts.length) { result.status = 'error'; result.message = '未取得可绘制的真实路线；不会用起终点直线替代。'; }
  else if (missing) { result.status = 'partial'; result.message = '只绘制接口实际返回的路段；缺少轨迹的换乘或接驳部分未连线。'; }
  else result.message = '已取得高德真实路线';
  return result;
}
export function createRoadOverlays(SDK: { Polyline: new (options: Record<string, unknown>) => unknown }, parts: Direction['parts']): unknown[] {
  return parts.map(part => new SDK.Polyline({ path: part.path, strokeColor: part.kind === 'walking' ? '#509b88' : part.kind === 'transit' ? '#9164ba' : '#3778d6', strokeWeight: 5, strokeOpacity: .9, strokeStyle: 'solid', lineJoin: 'round', isOutline: true, outlineColor: '#fff', borderWeight: 1, zIndex: 40 }));
}
const inFlight = new Map<string, Promise<Direction>>();
export async function fetchDirection(query: DirectionQuery, signal: AbortSignal, session?: import('./api-session').ApiSession, stage = 'routes'): Promise<Direction> {
  const key = directionKey(query); let pending = inFlight.get(key);
  if (!pending) {
    const payload = { origin: coordinateText(query.from), destination: coordinateText(query.to), mode: query.mode, city: query.city, cityd: query.cityd };
    pending = (session ? session.request('amap_route_detail', payload, signal, { stage, essential: true }) : request('amap_route_detail', payload, signal)).then(data => parseDirections(data, query.mode, session?.observationTime('amap_route_detail', payload)));
    inFlight.set(key, pending); void pending.finally(() => inFlight.delete(key)).catch(() => {});
  }
  try { const result = await pending; signal.throwIfAborted(); return result; }
  catch (error) { signal.throwIfAborted(); return { mode: query.mode, status: 'error', queriedAt: new Date().toISOString(), parts: [], distance: null, duration: null, message: error instanceof Error ? error.message : '路线查询未完成' }; }
}
