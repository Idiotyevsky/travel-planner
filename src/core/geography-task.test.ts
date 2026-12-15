import { afterEach, expect, it, vi } from 'vitest';
import { ApiSession, type ProviderReplay } from './api-session';
import { demoTrip } from './demo';
import { directionKey, parseDirections } from './directions';
import { executeGeographyTask, geographyTaskStateSchema, newGeographyTaskState, type GeographyTaskInput } from './geography-task';
import { applyScopedHotelAdoption } from './hotel-adoption';
import { plannedDirections } from './map-plan';
import { applyScopedTripDocument, prepareScopedTripChange } from './scoped-trip-change';
import { applyRouteChange } from './route-commit';
import { sixDayHotelSwitch } from './test-fixtures/six-day-trip';
import { crossStationFixture } from './test-fixtures/transport-choice';
import { buildTransportSelectionProposal, transportSelectionGeography } from './transport-schedule-solver';
import type { Place, SavedTrip, Settings } from './types';

const date = '2026-12-01T03:00:00.000Z';
const names = ['甲景点', '乙景点', '丙景点'];
const settings: Settings = { model: 'deepseek-flash', searchEnabled: true, hasAmapKey: true, hasKey: true };
const route = { route: { paths: [{ distance: '1800', duration: '300', steps: [{ polyline: '113.1,40.1;113.11,40.1' }] }] } };
const nativePlace = (name: string, index: number): Place => ({ id: name, name, longitude: 113.1 + index * .01, latitude: 40.1, city: '大同市',
  address: '公开测试地址', provider: 'amap', coordinateSystem: 'gcj02' });

function fixture(known = names.length) {
  const trip = demoTrip();
  trip.kind = 'ai';
  trip.draft.origin = trip.draft.destination = '大同';
  trip.draft.transport = '自驾';
  trip.sources = [];
  trip.plan.bookings = [];
  const day = trip.plan.days[0], example = day.items[0];
  trip.plan.days = [{ ...day, city: '大同', items: names.map((name, index) => ({
    ...example, title: name, location: name, description: '实际景点', category: 'sight', transport: '驾车',
    start: `${10 + 2 * index}:00`, end: `${11 + 2 * index}:00`,
  })) }];
  trip.directions = {};
  trip.placeLookups = Object.fromEntries(names.slice(0, known).map((name, index) => [name, {
    candidates: [nativePlace(name, index)], selectedId: name, selection: 'automatic', checkedAt: date,
  }]));
  return trip;
}

function testRuntime(observed: SavedTrip, input: GeographyTaskInput) {
  let current = structuredClone(observed);
  const state = newGeographyTaskState();
  const responses = new Map<string, ReturnType<ProviderReplay['read']>>();
  const replay: ProviderReplay = {
    read: digest => responses.get(digest),
    write: (digest, value, observedAt) => { responses.set(digest, { value, observedAt }); },
  };
  const dispatch = vi.fn(async (operation: string, payload: unknown) => {
    if (operation === 'amap_route_detail') return route;
    if (operation === 'amap_poi') {
      const { keywords } = payload as { keywords: string };
      const place = nativePlace(keywords, names.indexOf(keywords));
      return { pois: [{ id: place.id, name: place.name, location: `${place.longitude},${place.latitude}`, cityname: place.city, address: place.address }] };
    }
    throw new Error('测试不应调用网页或模型');
  });
  let usage: ReturnType<ApiSession['snapshot']> | undefined;
  const session = () => new ApiSession(input.kind === 'routes' ? 'routes' : 'places', '地图测试', 'balanced', observed.id,
    async latest => { usage = latest; }, usage, dispatch, replay);
  const checkpoint = vi.fn(async () => {});
  const log = vi.fn();
  const execute = (local = state, intercept?: (key: string, after: SavedTrip) => void) => executeGeographyTask({
    input, state: local, observed, settings, signal: new AbortController().signal, session: session(), checkpoint,
    commit: async (key, _basis, scope, materialize) => {
      expect(scope).toEqual({ kind: 'geography' });
      log(key);
      const next = materialize(current);
      intercept?.(key, next);
      current = next;
      return current;
    },
  });
  return { state, execute, dispatch, checkpoint, log, current: () => current, usage: () => usage,
    edit: (materialize: (before: SavedTrip) => SavedTrip) => { current = materialize(current); } };
}

afterEach(() => vi.useRealTimers());

it('only fetches new stations and new feeder roads, and refuses a stale candidate receipt', async () => {
  const { trip, stations, selection } = crossStationFixture();
  const runtime = testRuntime(trip, { kind: 'transportSelection', selection });
  runtime.dispatch.mockImplementation(async (operation, value) => {
    if (operation === 'amap_route_detail') {
      const query = value as { origin: string; destination: string };
      return { route: { paths: [{ distance: '800', duration: '1200', steps: [{ polyline: `${query.origin};${query.destination}` }] }] } };
    }
    expect(operation).toBe('amap_poi');
    const input = value as { keywords: string; city: string };
    const place = stations.find(station => station.name === input.keywords)!;
    expect(input.city).toBe(place.city?.replace(/市$/, ''));
    return { pois: [{ ...place, location: `${place.longitude},${place.latitude}`, cityname: place.city }] };
  });
  const outcome = await runtime.execute();
  const saved = runtime.current();
  expect(outcome.gaps).toBeUndefined();
  expect(runtime.dispatch.mock.calls.map(([operation]) => operation)).toEqual(['amap_poi', 'amap_poi', 'amap_route_detail', 'amap_route_detail']);
  expect(saved.plan).toEqual(trip.plan);
  expect(buildTransportSelectionProposal(saved, selection).plan.days[0].items[1].location).toBe('上海南站→杭州西站');
  const [query] = transportSelectionGeography(saved, selection).paths;
  const result = saved.directions![directionKey(query)];
  const changed = { ...saved, bookedIds: [selection.bookingId] };
  expect(() => applyRouteChange(saved, changed, { kind: 'direction', query, result, transportSelection: selection })).toThrow('发生了变化');
});

it('replays a recorded route receipt after local failure with its original timestamp and saves on the latest trip', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(date));
  const trip = fixture(), queries = plannedDirections(trip);
  const runtime = testRuntime(trip, { kind: 'routes', queries, force: true });
  await expect(runtime.execute(undefined, () => { throw new Error('本次写入未确认'); })).rejects.toThrow('本次写入未确认');
  expect(runtime.state.cursor).toBe(0);
  expect(runtime.dispatch).toHaveBeenCalledTimes(1);
  runtime.edit(current => ({ ...current, packedItems: ['证件'] }));
  vi.setSystemTime(new Date('2026-12-03T03:00:00.000Z'));
  const restored = geographyTaskStateSchema.parse(structuredClone(runtime.state));
  expect((await runtime.execute(restored)).gaps?.join('')).toContain('原查询耗时已过期');
  expect(runtime.dispatch).toHaveBeenCalledTimes(2);
  expect(runtime.current().packedItems).toEqual(['证件']);
  expect(runtime.current().directions?.[directionKey(queries[0])]?.queriedAt).toBe(date);
  expect(runtime.current().directions?.[directionKey(queries[1])]?.queriedAt).toBe('2026-12-03T03:00:00.000Z');
  expect(restored.cursor).toBe(2);
  expect(runtime.usage()?.calls.filter(call => call.dispatched)).toHaveLength(2);
});

function changedHotelFixture() {
  const fixture = sixDayHotelSwitch(), { trip, intent } = fixture;
  const changed = applyScopedHotelAdoption(trip, trip, intent);
  const command = prepareScopedTripChange(trip, changed, { kind: 'hotel', ...intent }, 'new-property');
  const saved = applyScopedTripDocument(trip, command) as SavedTrip;
  return { ...fixture, changed: saved };
}

it('J05 refreshes only the roads affected by the second property and preserves the booked train, meeting and stale unrelated routes', async () => {
  const { trip, changed, dates, places, segmentKey } = changedHotelFixture();
  expect(changed.localChange).toMatchObject({ connectionStays: [segmentKey], pending: ['map_connections', 'travel_times'] });
  expect(changed.plan.budget.find(row => row.category === '住宿')?.amount).toBe(2240);
  expect(changed.plan.days.slice(0, 2)).toEqual(trip.plan.days.slice(0, 2));
  const runtime = testRuntime(changed, { kind: 'prepareMap', hotelChangeId: changed.localChange!.id });
  runtime.dispatch.mockImplementation(async (operation, value) => {
    if (operation === 'amap_route_detail') return route;
    expect(operation).toBe('amap_poi');
    const { keywords } = value as { keywords: string };
    const place = places.find(place => place.name === keywords)!;
    expect(place).toBeDefined();
    return { pois: [{ ...place, location: `${place.longitude},${place.latitude}`, cityname: place.city }] };
  });
  const finished = await runtime.execute();
  const saved = runtime.current();
  expect(finished.gaps).toBeUndefined();
  expect(saved.localChange?.pending).toEqual([]);
  expect(saved.routeNeedsReview).toBe(false);
  expect(saved.checks.some(check => check.code === 'route_time_stale' && check.scope?.startsWith(dates[1]))).toBe(true);
  expect(saved.plan).toEqual(changed.plan);
  expect(saved.bookedIds).toEqual(trip.bookedIds);
  expect(saved.bookingPayments).toEqual(trip.bookingPayments);
  expect(saved.bookingPayments).toHaveLength(1);
  for (const [key, cached] of Object.entries(trip.directions || {})) expect(saved.directions?.[key]).toEqual(cached);
  const requests = runtime.dispatch.mock.calls.filter(([operation]) => operation === 'amap_route_detail');
  expect(requests.length).toBeGreaterThan(0);
  for (const [, payload] of requests) expect(JSON.stringify(payload)).toContain('120.510000,31.320000');
  const sync = prepareScopedTripChange(changed, saved, { kind: 'geography' }, 'second-stay-check');
  expect(sync.edits).toContainEqual({ path: ['localChange', 'pending'], value: [] });
  expect((applyScopedTripDocument(changed, sync) as SavedTrip).localChange?.pending).toEqual([]);
  expect(() => applyScopedTripDocument(changed, { ...sync, edits: [{ path: ['localChange', 'bookingId'], value: 'other' }] })).toThrow('允许范围');
  expect(() => applyScopedTripDocument(saved, { ...sync, edits: [{ path: ['localChange', 'pending'], value: ['travel_times'] }] })).toThrow('允许范围');
});

it('preserves travel-time review after finding a route that cannot fit the schedule', async () => {
  const { changed, places, dates } = changedHotelFixture();
  for (const place of places) changed.placeLookups![place.id] = { candidates: [place], selectedId: place.id, selection: 'manual', checkedAt: date };
  changed.plan.days[3].items.at(-1)!.start = '16:02';
  const runtime = testRuntime(changed, { kind: 'prepareMap', hotelChangeId: changed.localChange!.id });
  const outcome = await runtime.execute();
  expect(outcome.message).toContain('当前活动时间仍需核对');
  expect(outcome.gaps?.some(gap => gap.includes(dates[3]) && gap.includes('缺少3分钟'))).toBe(true);
  expect(runtime.current().localChange?.pending).toEqual(['travel_times']);
  expect(runtime.current().routeNeedsReview).toBe(true);
  expect(runtime.current().plan.days).toEqual(changed.plan.days);
});

it('keeps the affected stay pending across new room choices and rejects a result for a superseded adoption', () => {
  const { changed, second, segmentKey } = changedHotelFixture();
  const current = applyScopedHotelAdoption(changed, changed, { bookingId: second.id, optionIndex: 0, segmentKey });
  const room = applyScopedHotelAdoption(current, current, { bookingId: second.id, optionIndex: 1, segmentKey });
  expect(room.localChange).toMatchObject({ connectionStays: [segmentKey], pending: ['map_connections', 'travel_times'] });
  expect(() => applyRouteChange(current, room, { kind: 'hotelConnections', hotelChangeId: current.localChange!.id })).toThrow('住宿接驳');
});

it('resolves a pending prepared road before looking for other locations on resume', async () => {
  const trip = fixture(1), runtime = testRuntime(trip, { kind: 'prepareMap' });
  await expect(runtime.execute(undefined, (_key, next) => {
    if (Object.keys(next.directions || {}).length) throw new Error('路线回执暂未确认');
  })).rejects.toThrow('路线回执暂未确认');
  expect(runtime.current().placeLookups?.乙景点?.selectedId).toBe('乙景点');
  expect(runtime.dispatch.mock.calls.map(([operation]) => operation)).toEqual(['amap_poi', 'amap_route_detail']);
  const restored = geographyTaskStateSchema.parse(structuredClone(runtime.state));
  const pendingKey = restored.pendingPreparation!.key;
  runtime.log.mockClear();
  const finished = await runtime.execute(restored);
  expect(runtime.log.mock.calls[0]).toEqual([pendingKey]);
  expect(restored.pendingPreparation).toBeUndefined();
  expect(runtime.dispatch.mock.calls.map(([operation]) => operation)).toEqual(['amap_poi', 'amap_route_detail', 'amap_poi', 'amap_route_detail']);
  expect(runtime.current().mapPreparation?.status).toBe('ready');
  expect(finished.gaps).toBeUndefined();
});

it('does not make a retained old route fresh when a map refresh returns weaker evidence', async () => {
  const trip = fixture(), routes = plannedDirections(trip);
  const old = { ...parseDirections(route, 'driving'), queriedAt: '2020-01-01T03:00:00.000Z' };
  trip.directions = { [directionKey(routes[0])]: old };
  const runtime = testRuntime(trip, { kind: 'prepareMap' });
  runtime.dispatch.mockResolvedValueOnce({ route: { paths: [] } });
  const finished = await runtime.execute();
  expect(runtime.current().directions?.[directionKey(routes[0])]).toEqual(old);
  expect(runtime.current().mapPreparation).toMatchObject({ status: 'partial', missingRoutes: 1 });
  expect(finished.gaps?.join('')).toContain('1段路线');
});

it('checkpoints individual place lookups and resumes at the next missing location', async () => {
  const trip = fixture(0), runtime = testRuntime(trip, { kind: 'places', names, force: true });
  await expect(runtime.execute(undefined, key => { if (key === 'place:1') throw new Error('保存中断'); })).rejects.toThrow('保存中断');
  expect(runtime.state.cursor).toBe(1);
  expect(runtime.current().placeLookups?.甲景点?.selectedId).toBe('甲景点');
  const restored = geographyTaskStateSchema.parse(structuredClone(runtime.state));
  const finished = await runtime.execute(restored);
  expect(runtime.dispatch.mock.calls.map(([, request]) => (request as { keywords: string }).keywords)).toEqual(names);
  expect(restored.cursor).toBe(3);
  expect(finished.gaps).toBeUndefined();
  expect(runtime.current().sources).toHaveLength(3);
});

it('prepares a hotel comparison without dispatching provider route or model requests', async () => {
  const trip = fixture(0), runtime = testRuntime(trip, { kind: 'hotelComparison' });
  const finished = await runtime.execute();
  expect(runtime.dispatch.mock.calls.map(([operation]) => operation)).toEqual(['amap_poi', 'amap_poi', 'amap_poi']);
  expect(finished.gaps).toBeUndefined();
  expect(runtime.current().hotelMapPreparation?.missingPlaces).toEqual([]);
  expect(runtime.current().plan).toEqual(trip.plan);
});
