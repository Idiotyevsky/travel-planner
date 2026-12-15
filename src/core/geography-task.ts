import { z } from 'zod';
import type { ApiSession } from './api-session';
import { coordinateText, directionFresh, directionKey, directionReusable, fetchDirection, savedDirection, type DirectionQuery } from './directions';
import { comparisonPlaceNames, mapPlaceNames, plannedDirections, prepareHotelComparison, prepareHotelConnections, prepareTripMap } from './map-plan';
import { hotelConnectionState } from './hotel-connections';
import { decideLocations } from './place-agent';
import { splitPlaceScope } from './place-identity';
import { planningFingerprint } from './planning-steps';
import { applyRouteChange, type RouteChangeIntent } from './route-commit';
import { fetchPlaceUpdates, pendingPlaceNames, placeLookupKey, validPlaceName, type PlaceUpdates } from './route-map';
import { sameJson, type TripScope } from './scoped-trip-change';
import { savedTripSchema } from './storage';
import { locationCity } from './trip-route';
import { placeSchema, researchEventSchema, routeModeSchema, transportSelectionSchema, type Direction, type PlaceLookup, type Progress, type SavedTrip, type Settings, type Source } from './types';
import { stationTargetName, transportSelectionGeography } from './transport-schedule-solver';
import { placeInvestigationSchema } from './place-investigation';

const roadLegSchema = z.object({ from: placeSchema, to: placeSchema, mode: routeModeSchema, city: z.string().max(300), cityd: z.string().max(300) }).strict();
const querySchema = roadLegSchema.extend({ via: z.array(roadLegSchema).max(100).optional() }).strict();
const placeNameSchema = z.string().trim().min(1).max(1000);
const keywordSchema = z.object({ name: placeNameSchema, query: z.string().trim().min(2).max(300) }).strict();
export const geographyTaskInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('routes'), queries: z.array(querySchema).max(100), force: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('prepareMap'), hotelChangeId: z.string().min(1).max(100).optional() }).strict(),
  z.object({ kind: z.literal('hotelComparison'), segmentKey: z.string().min(1).max(300).optional() }).strict(),
  z.object({ kind: z.literal('places'), names: z.array(placeNameSchema).max(300), force: z.boolean().optional(), investigate: z.boolean().optional(), keyword: keywordSchema.optional() }).strict(),
  z.object({ kind: z.literal('transportSelection'), selection: transportSelectionSchema }).strict(),
]);
export type GeographyTaskInput = z.infer<typeof geographyTaskInputSchema>;

// Keep only observations written by this task. The queued trip is the immutable scope.
const geographyOverlaySchema = z.object({
  directions: savedTripSchema.shape.directions,
  placeLookups: savedTripSchema.shape.placeLookups,
  sources: savedTripSchema.shape.sources.optional(),
  research: z.array(researchEventSchema).max(200).optional(),
  mapPreparation: savedTripSchema.shape.mapPreparation,
  hotelMapPreparation: savedTripSchema.shape.hotelMapPreparation,
});
const outcomeSchema = z.object({ message: z.string().max(1500), gaps: z.array(z.string().max(1500)).max(30).optional() });
export const geographyTaskStateSchema = z.object({
  cursor: z.number().int().min(0).max(100),
  targets: z.array(placeNameSchema).max(10).optional(),
  overlay: geographyOverlaySchema.optional(),
  pendingPreparation: z.object({ key: z.string().regex(/^prepare:p1:\d+:[a-f0-9]{16}$/), delta: geographyOverlaySchema }).optional(),
  gaps: z.array(z.string().max(1500)).max(30).optional(),
  halted: z.boolean().optional(),
  investigated: z.boolean().optional(),
  placeInvestigation: placeInvestigationSchema.optional(),
  outcome: outcomeSchema.optional(),
}).strict();
export type GeographyTaskState = z.infer<typeof geographyTaskStateSchema>;
type Overlay = z.infer<typeof geographyOverlaySchema>;
type Outcome = z.infer<typeof outcomeSchema>;
export const newGeographyTaskState = (): GeographyTaskState => ({ cursor: 0 });

type ScopedCommit = (operationKey: string, observed: SavedTrip, scope: TripScope, materialize: (latest: SavedTrip) => SavedTrip) => Promise<SavedTrip>;
type GeographyTask = {
  input: GeographyTaskInput;
  state: GeographyTaskState;
  observed: SavedTrip;
  settings: Settings;
  signal: AbortSignal;
  session: ApiSession;
  checkpoint: () => Promise<void>;
  commit: ScopedCommit;
  progress?: (value: Progress) => void;
};

const roadPayload = (query: DirectionQuery) => ({
  origin: coordinateText(query.from), destination: coordinateText(query.to), mode: query.mode, city: query.city, cityd: query.cityd,
});
const sourceFact = ({ id: _id, queriedAt: _queriedAt, ...source }: Source) => source;
const eventFact = ({ id: _id, startedAt: _startedAt, finishedAt: _finishedAt, ...event }: NonNullable<SavedTrip['research']>[number]) => event;
const locationFact = ({ checkedAt: _checkedAt, ...lookup }: PlaceLookup) => lookup;
const routeFact = ({ queriedAt: _queriedAt, ...direction }: Direction) => direction;
const preparationFact = <T extends { preparedAt: string }>({ preparedAt: _preparedAt, ...value }: T) => value;
const fatalRouteError = /Key|密钥|额度|权限|频繁|网络|回执未知/;

function addGaps(state: GeographyTaskState, gaps: string[]) {
  if (gaps.length) state.gaps = [...new Set([...(state.gaps || []), ...gaps.map(message => message.slice(0, 1500))])].slice(0, 30);
}

function taskProgress(task: GeographyTask, detail: string) {
  task.progress?.({ text: task.input.kind === 'transportSelection' ? '补查候选班次接驳' : task.input.kind === 'routes' ? '查询实际路线' : task.input.kind === 'places' ? '调查旅行地点' : '补齐地图资料', detail, phase: 'checking' });
}

function workingTrip(observed: SavedTrip, overlay: Overlay = {}): SavedTrip {
  return {
    ...observed,
    placeLookups: overlay.placeLookups ? { ...observed.placeLookups, ...overlay.placeLookups } : observed.placeLookups,
    directions: overlay.directions ? { ...observed.directions, ...overlay.directions } : observed.directions,
    sources: overlay.sources ? [...observed.sources, ...overlay.sources] : observed.sources,
    research: overlay.research ? [...observed.research || [], ...overlay.research] : observed.research,
    mapPreparation: overlay.mapPreparation ?? observed.mapPreparation,
    hotelMapPreparation: overlay.hotelMapPreparation ?? observed.hotelMapPreparation,
  };
}

function changedEntries<T>(before?: Record<string, T>, after?: Record<string, T>) {
  return Object.fromEntries(Object.entries(after || {}).filter(([key, value]) => !sameJson(before?.[key], value)));
}

function difference(before: SavedTrip, after: SavedTrip): Overlay {
  const priorSources = new Set(before.sources.map(source => source.id));
  const priorEvents = new Set(before.research?.map(event => event.id));
  return {
    placeLookups: changedEntries(before.placeLookups, after.placeLookups), directions: changedEntries(before.directions, after.directions),
    sources: after.sources.filter(source => !priorSources.has(source.id)),
    research: (after.research || []).filter(event => !priorEvents.has(event.id)),
    mapPreparation: sameJson(before.mapPreparation, after.mapPreparation) ? undefined : after.mapPreparation,
    hotelMapPreparation: sameJson(before.hotelMapPreparation, after.hotelMapPreparation) ? undefined : after.hotelMapPreparation,
  };
}

function remember(task: GeographyTask, delta: Overlay, saved: SavedTrip) {
  const { observed, state } = task;
  const overlay = state.overlay || {};
  const keptSources = new Set([...observed.sources, ...overlay.sources || []].map(source => source.id));
  const keptEvents = new Set([...(observed.research || []), ...overlay.research || []].map(event => event.id));
  const select = <T>(keys?: Record<string, T>, values?: Record<string, T>) =>
    Object.fromEntries(Object.keys(keys || {}).flatMap(key => values && Object.hasOwn(values, key) ? [[key, values[key]]] : []));
  const sources = saved.sources.filter(source => !keptSources.has(source.id) && delta.sources?.some(entry => sameJson(sourceFact(source), sourceFact(entry))));
  const research = (saved.research || []).filter(event => !keptEvents.has(event.id) && delta.research?.some(entry => sameJson(eventFact(event), eventFact(entry))));
  state.overlay = {
    placeLookups: { ...overlay.placeLookups, ...select(delta.placeLookups, saved.placeLookups) },
    directions: { ...overlay.directions, ...select(delta.directions, saved.directions) },
    sources: [...overlay.sources || [], ...sources], research: [...overlay.research || [], ...research].slice(-200),
    mapPreparation: (delta.mapPreparation && saved.mapPreparation) ?? overlay.mapPreparation,
    hotelMapPreparation: (delta.hotelMapPreparation && saved.hotelMapPreparation) ?? overlay.hotelMapPreparation,
  };
}

async function commitGeography(task: GeographyTask, key: string, baseline: SavedTrip, intent: RouteChangeIntent) {
  task.signal.throwIfAborted();
  await task.session.flush();
  return task.commit(key, baseline, { kind: 'geography' }, current => applyRouteChange(baseline, current, intent));
}

function stampRoute(task: GeographyTask, query: DirectionQuery, result: Direction): Direction {
  const queriedAt = task.session.observationTime('amap_route_detail', roadPayload(query));
  return queriedAt ? { ...result, queriedAt } : result;
}

function placeObservation(task: GeographyTask, trip: SavedTrip, name: string, keyword?: string) {
  const search = task.session.observationTime('amap_poi', { keywords: keyword ?? splitPlaceScope(name).name, city: locationCity(trip, name) });
  const geocode = keyword ? undefined : task.session.observationTime('amap_geocode', { address: name, city: name });
  return geocode ?? search;
}

async function executeRoutes(task: GeographyTask, input: Extract<GeographyTaskInput, { kind: 'routes' }>) {
  const { state, observed } = task;
  const queries = [...new Map(input.queries.map(query => [directionKey(query), query])).values()];
  while (state.cursor < queries.length && !state.halted) {
    task.signal.throwIfAborted();
    const query = queries[state.cursor], cached = savedDirection(observed.directions, query);
    if (input.force || !directionReusable(cached) && !directionFresh(cached)) {
      taskProgress(task, `正在查询${query.from.name}至${query.to.name}的道路路线`);
      const result = stampRoute(task, query, await fetchDirection(query, task.signal, task.session));
      await commitGeography(task, `route:${state.cursor}`, observed, { kind: 'direction', query, result, usage: task.session.snapshot() });
      if (result.status !== 'ready' || result.duration === null || !directionFresh(result)) {
        const reason = result.status !== 'ready' ? result.message || '路线仍待核对'
          : result.duration === null ? '尚未取得路线耗时' : '已保存路线，原查询耗时已过期';
        addGaps(state, [`${query.from.name}至${query.to.name} · ${reason}`]);
      }
      state.halted = result.status === 'error' && fatalRouteError.test(result.message);
    }
    state.cursor++;
    await task.checkpoint();
  }
  if (state.halted && state.cursor < queries.length) addGaps(state, [`服务中断时还有${queries.length - state.cursor}段路线尚未查询`]);
  return state.gaps?.length ? '已保存可用路线，部分路段仍待核对。' : '路线查询已完成。';
}

async function publishPlaces(task: GeographyTask, key: string, before: SavedTrip, result: PlaceUpdates, keyword?: Extract<GeographyTaskInput, { kind: 'places' }>['keyword'], investigation = false) {
  const saved = await commitGeography(task, key, before, { kind: 'places', result, keyword, investigation, usage: task.session.snapshot() });
  remember(task, { placeLookups: result.lookups, sources: result.sources, research: result.events }, saved);
}

async function executePlaces(task: GeographyTask, input: Extract<GeographyTaskInput, { kind: 'places' }>) {
  const { state, observed, settings, signal, session } = task;
  if (!state.targets) {
    state.targets = input.force ? [...new Set(input.names.filter(validPlaceName))].slice(0, 10) : pendingPlaceNames(observed, input.names);
    await task.checkpoint();
  }
  while (state.cursor < state.targets.length && !state.halted) {
    signal.throwIfAborted();
    const name = state.targets[state.cursor], before = workingTrip(observed, state.overlay);
    const result = await fetchPlaceUpdates(before, [name], signal, true, input.keyword, { ...settings, hasKey: false }, detail => taskProgress(task, detail), session);
    const observedAt = placeObservation(task, before, name, input.keyword?.name === name ? input.keyword.query : undefined);
    if (observedAt) {
      const lookup = result.lookups[placeLookupKey(name)];
      if (lookup && result.sources.length) lookup.checkedAt = observedAt;
      result.sources.forEach(source => { source.queriedAt = observedAt; });
    }
    await publishPlaces(task, `place:${state.cursor}`, before, result, input.keyword);
    addGaps(state, result.errors);
    state.halted = !!result.errors.length;
    state.cursor++;
    await task.checkpoint();
  }
  const before = workingTrip(observed, state.overlay);
  const unresolved = state.placeInvestigation?.names ?? state.targets.filter(name => {
    const lookup = before.placeLookups?.[placeLookupKey(name)];
    return lookup && !lookup.selectedId;
  });
  if (!state.investigated && !state.halted && input.investigate && (settings.hasKey || state.placeInvestigation) && observed.kind === 'ai' && unresolved.length) {
    taskProgress(task, '正在核对尚未定位的地点');
    const lookups = structuredClone(Object.fromEntries(unresolved.map(name => [placeLookupKey(name), before.placeLookups![placeLookupKey(name)]])));
    const sources: Source[] = [];
    const result = await decideLocations(before, unresolved, lookups, sources, settings, signal, detail => taskProgress(task, detail), session, 'full', {
      resume: state.placeInvestigation,
      checkpoint: async value => { state.placeInvestigation = value; await task.checkpoint(); },
    });
    await publishPlaces(task, 'place-investigation', before, { sources, lookups, ...result }, input.keyword, true);
    addGaps(state, result.errors);
    state.investigated = true;
    delete state.placeInvestigation;
    await task.checkpoint();
  }
  const result = workingTrip(observed, state.overlay);
  addGaps(state, state.targets.filter(name => !result.placeLookups?.[placeLookupKey(name)]?.selectedId).map(name => `${name}的位置仍待核对`));
  return state.gaps?.length ? '已保存地点调查结果，部分位置仍待核对。' : '地点调查已完成。';
}

async function executeTransportSelection(task: GeographyTask, input: Extract<GeographyTaskInput, { kind: 'transportSelection' }>) {
  const { observed, state, signal, settings, session } = task;
  const inspect = (trip: SavedTrip) => transportSelectionGeography(trip, input.selection);
  if (!state.targets) {
    state.targets = inspect(observed).places.map(stationTargetName);
    await task.checkpoint();
  }
  while (state.cursor < state.targets.length && !state.halted) {
    signal.throwIfAborted();
    const before = workingTrip(observed, state.overlay), name = state.targets[state.cursor];
    const available = inspect(before);
    if (available.places.some(station => stationTargetName(station) === name)) {
      taskProgress(task, `正在定位${name}`);
      const result = await fetchPlaceUpdates(before, [name], signal, true, undefined, { ...settings, hasKey: false }, undefined, session);
      const observedAt = placeObservation(task, before, name);
      if (observedAt && result.lookups[placeLookupKey(name)] && result.sources.length) {
        result.lookups[placeLookupKey(name)].checkedAt = observedAt;
        result.sources.forEach(source => { source.queriedAt = observedAt; });
      }
      const saved = await commitGeography(task, `candidate-place:${state.cursor}`, before,
        { kind: 'places', result, transportSelection: input.selection, usage: session.snapshot() });
      remember(task, { placeLookups: result.lookups, sources: result.sources }, saved);
      addGaps(state, result.errors);
      state.halted = !!result.errors.length;
    }
    state.cursor++;
    await task.checkpoint();
  }
  while (!state.halted) {
    signal.throwIfAborted();
    const before = workingTrip(observed, state.overlay), available = inspect(before);
    const index = state.cursor - state.targets.length, query = available.paths[index];
    if (!query) break;
    if (available.missing.some(path => directionKey(path) === directionKey(query))) {
      taskProgress(task, `正在核对${query.from.name}至${query.to.name}的接驳`);
      const result = stampRoute(task, query, await fetchDirection(query, signal, session));
      const saved = await commitGeography(task, `candidate-route:${index}`, before,
        { kind: 'direction', query, result, transportSelection: input.selection, usage: session.snapshot() });
      remember(task, { directions: { [directionKey(query)]: result } }, saved);
      if (result.status !== 'ready') addGaps(state, [`${query.from.name}至${query.to.name} · ${result.message || '路线用时仍待核对'}`]);
      state.halted = result.status === 'error' && fatalRouteError.test(result.message);
    }
    state.cursor++;
    await task.checkpoint();
  }
  const outcome = inspect(workingTrip(observed, state.overlay));
  addGaps(state, [...outcome.places.map(station => `${stationTargetName(station)}尚未定位`),
    ...outcome.missing.map(query => `${query.from.name}至${query.to.name}缺少近期接驳用时`),
    ...(outcome.walkingConflict ? [outcome.walkingConflict] : []),
    ...(outcome.unresolved ? ['前后活动的位置、接驳方式或原预订仍需核对'] : []),
    ...(!outcome.ready && !outcome.places.length && !outcome.missing.length && !outcome.unresolved && !outcome.walkingConflict ? ['接驳步行距离或已留出的用时仍需核对'] : [])]);
  return outcome.ready ? '候选班次接驳依据已保存，可核对改选。' : '候选班次仍有待核事项，已保存本次查到的资料。';
}

function stampPreparation(task: GeographyTask, raw: SavedTrip, priorRaw: SavedTrip, priorStamped: SavedTrip): SavedTrip {
  const changedRoads = changedEntries(priorRaw.directions, raw.directions);
  const routeByKey = new Map((Object.keys(changedRoads).length ? plannedDirections(raw) : []).map(query => [directionKey(query), query]));
  const directions = Object.fromEntries(Object.entries(raw.directions || {}).map(([key, value]) => {
    if (sameJson(priorRaw.directions?.[key], value)) return [key, priorStamped.directions?.[key] ?? value];
    const query = routeByKey.get(key);
    return [key, query ? stampRoute(task, query, value) : value];
  }));
  const names = [...mapPlaceNames(raw), ...comparisonPlaceNames(raw)];
  const observations = new Map(names.flatMap(name => {
    const time = placeObservation(task, raw, name);
    return time ? [[name, time] as const] : [];
  }));
  const placeLookups = { ...raw.placeLookups };
  for (const [name, checkedAt] of observations) {
    const key = placeLookupKey(name), lookup = placeLookups[key];
    if (lookup && sameJson(priorRaw.placeLookups?.[key], lookup)) { placeLookups[key] = priorStamped.placeLookups?.[key] ?? lookup; continue; }
    if (lookup && lookup.queryStatus === 'success' && lookup.selection !== 'manual') placeLookups[key] = { ...lookup, checkedAt };
  }
  const priorSources = new Map(priorRaw.sources.map(source => [source.id, source])), stampedSources = new Map(priorStamped.sources.map(source => [source.id, source]));
  const sources = raw.sources.map(source => {
    if (priorSources.has(source.id)) return { ...source, queriedAt: stampedSources.get(source.id)?.queriedAt ?? source.queriedAt };
    const time = observations.get(source.title.replace(/^高德地点 · /, ''));
    return time && source.kind === 'map' ? { ...source, queriedAt: time } : source;
  });
  return { ...raw, directions, placeLookups, sources };
}

function preparedKey(delta: Overlay) {
  return `prepare:${planningFingerprint({
    directions: Object.fromEntries(Object.entries(delta.directions || {}).map(([key, value]) => [key, routeFact(value)])),
    places: Object.fromEntries(Object.entries(delta.placeLookups || {}).map(([key, value]) => [key, locationFact(value)])),
    sources: delta.sources?.map(sourceFact), events: delta.research?.map(eventFact),
    map: delta.mapPreparation && preparationFact(delta.mapPreparation), hotelMap: delta.hotelMapPreparation && preparationFact(delta.hotelMapPreparation),
  })}`;
}

async function applyPendingPreparation(task: GeographyTask, scope: { staySegmentKey?: string; hotelChangeId?: string }) {
  const pending = task.state.pendingPreparation;
  if (!pending) return;
  const previous = workingTrip(task.observed, task.state.overlay);
  const update = workingTrip(previous, pending.delta);
  const saved = await commitGeography(task, pending.key, task.observed, { kind: 'prepared', update, previous, ...scope, usage: task.session.snapshot() });
  remember(task, pending.delta, saved);
  delete task.state.pendingPreparation;
  await task.checkpoint();
}

async function executePreparation(task: GeographyTask, input: Extract<GeographyTaskInput, { kind: 'prepareMap' | 'hotelComparison' }>) {
  const { state, observed, settings, signal, session } = task;
  const hotelComparison = input.kind === 'hotelComparison', staySegmentKey = hotelComparison ? input.segmentKey : undefined;
  const hotelChangeId = input.kind === 'prepareMap' ? input.hotelChangeId : undefined;
  const scope = { staySegmentKey, hotelChangeId };
  // A resumed preparer can discover ready work in a different order. Resolve
  // the original scoped write before it may issue a different command.
  await applyPendingPreparation(task, scope);
  let previous = workingTrip(observed, state.overlay);
  let previousRaw = previous;
  const report = (detail: string) => taskProgress(task, detail);
  const publish = async (raw: SavedTrip) => {
    const update = stampPreparation(task, raw, previousRaw, previous);
    const delta = difference(previous, update);
    if (Object.keys(delta.directions || {}).length || Object.keys(delta.placeLookups || {}).length || delta.sources?.length ||
        delta.research?.length || delta.mapPreparation || delta.hotelMapPreparation) {
      state.pendingPreparation = { key: preparedKey(delta), delta };
      await applyPendingPreparation(task, scope);
    }
    previous = update;
    previousRaw = raw;
  };
  const lookupSettings = { ...settings, hasKey: false };
  if (hotelChangeId) {
    report('核对换酒店所涉及的地点、路线和时长。');
    const errors = await prepareHotelConnections(previous, lookupSettings, signal, report, session, publish);
    const saved = await commitGeography(task, 'hotel-connections', observed, { kind: 'hotelConnections', hotelChangeId, usage: session.snapshot() });
    const review = hotelConnectionState(saved, Date.now());
    if (review.timeReady) return '住宿接驳与时长已核对，原有活动安排已保留。';
    addGaps(state, [...errors, ...(review.missingStay ? ['住宿日期或所选房源仍待确认'] : []),
      ...review.missingPlaces.map(name => `${name}的位置仍待核对`),
      ...(review.missingRoutes.length ? [`${review.missingRoutes.length}段住宿接驳缺少有效路线或时长`] : []),
      ...review.checks.map(check => check.message)]);
    return review.mapReady ? '住宿接驳路线已保存，当前活动时间仍需核对。' : '已保存查到的住宿接驳资料，部分路线仍待核对。';
  }
  report('复用已保存的地点和路线，补查缺失资料。');
  const prepare = hotelComparison ? prepareHotelComparison : prepareTripMap;
  await prepare(previous, lookupSettings, signal, report, session, publish, { segmentKey: staySegmentKey, refreshTiming: !hotelComparison });
  const map = state.overlay?.mapPreparation, hotelMap = state.overlay?.hotelMapPreparation;
  if (map?.status === 'partial') addGaps(state, [map.message, ...map.missingPlaces.map(name => `${name}的位置仍待核对`), ...(map.missingRoutes ? [`${map.missingRoutes}段路线的耗时或轨迹仍待核对`] : [])]);
  if (hotelMap?.missingPlaces.length) addGaps(state, [hotelMap.message, ...hotelMap.missingPlaces.map(name => `${name}的位置仍待核对`)]);
  return (hotelComparison ? hotelMap?.message : map?.message) || '地图资料已保存。';
}

/** Continue a user-requested geographical operation from saved inputs and service receipts. */
export async function executeGeographyTask(task: GeographyTask): Promise<Outcome> {
  const { state, input, signal } = task;
  signal.throwIfAborted();
  if (state.outcome) return state.outcome;
  if (!task.settings.hasAmapKey && !state.placeInvestigation && !(input.kind === 'prepareMap' && input.hotelChangeId)) {
    addGaps(state, ['尚未配置高德 Web 服务 Key，请在「设置 → 地图」中保存后继续。']);
    return { message: '地图查询尚未开始。', gaps: state.gaps };
  }
  const message = input.kind === 'routes' ? await executeRoutes(task, input)
    : input.kind === 'places' ? await executePlaces(task, input)
    : input.kind === 'transportSelection' ? await executeTransportSelection(task, input)
    : await executePreparation(task, input);
  signal.throwIfAborted();
  state.outcome = { message: message.slice(0, 1500), gaps: state.gaps?.length ? state.gaps : undefined };
  await task.checkpoint();
  return state.outcome;
}
