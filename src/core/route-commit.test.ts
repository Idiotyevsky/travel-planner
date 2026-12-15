import { expect, it } from 'vitest';
import { apiRunSchema } from './api-usage';
import { demoTrip } from './demo';
import { directionKey, parseDirections } from './directions';
import { plannedDirections } from './map-plan';
import { applyRouteChange, RouteChangeConflict } from './route-commit';
import type { Place, PlaceLookup, ResearchEvent, Source } from './types';

const time = '2026-11-07T09:00:00.000Z';
const later = '2026-11-07T09:02:00.000Z';
const now = Date.parse(later);
const road = parseDirections({ route: { paths: [{ distance: '1800', duration: '1200', steps: [{ polyline: '113.1,40.1;113.11,40.1' }] }] } }, 'driving');
road.queriedAt = later;
const place = (id: string, name: string, longitude: number): Place => ({ id, name, longitude, latitude: 40.1, city: '大同市', adcode: '140200', address: '测试地点', provider: 'amap', coordinateSystem: 'gcj02' });
const first = place('museum-a', '北门博物馆', 113.1), second = place('square-a', '东城广场', 113.11), alternate = place('square-b', second.name, 113.12);
const lookup = (selected: Place, extra: Place[] = [], selection: 'manual' | 'automatic' = 'automatic'): PlaceLookup => ({ checkedAt: time, queryCity: '大同', candidates: [selected, ...extra], selectedId: selected.id, selection });
function fixture() {
  const trip = demoTrip(); trip.kind = 'ai'; trip.sources = []; trip.directions = {};
  trip.draft.origin = trip.draft.destination = '大同';
  trip.draft.transport = '自驾';
  trip.plan.bookings = [];
  const day = trip.plan.days[0], item = day.items[0];
  trip.plan.days = [{ ...day, city: '大同', items: [first, second].map((target, index) => ({ ...item,
    title: target.name, location: target.name, category: 'sight', description: '固定公开地点', transport: '驾车',
    start: index ? '10:10' : '09:00', end: index ? '11:30' : '10:00',
  })) }];
  trip.placeLookups = { [first.name]: lookup(first), [second.name]: lookup(second, [alternate], 'manual') };
  trip.status = 'complete';
  trip.checks = [{ code: 'route_time_missing', severity: 'warning', message: '缺失路线' }, { code: 'currency_reference', severity: 'warning', message: '费用另行核对' }];
  return trip;
}

it('uses the newest snapshot for an unrelated edit and recomputes only map timing checks', () => {
  const observed = fixture(), current = structuredClone(observed), query = plannedDirections(observed)[0];
  expect(query).toBeDefined();
  const usage = apiRunSchema.parse({ id: 'route-usage', tripId: observed.id, title: '路线', kind: 'routes', policy: 'balanced', status: 'completed', startedAt: time, updatedAt: later, calls: [] });
  current.packedItems = [current.plan.packing[0]];
  current.plan.summary = '另一窗口编辑了旅行说明';
  const next = applyRouteChange(observed, current, { kind: 'direction', query, result: road, usage }, now);
  expect(next.plan).toEqual(current.plan);
  expect(next.packedItems).toEqual(current.packedItems);
  expect(next.directions?.[directionKey(query)]).toEqual(road);
  expect(next.apiRuns).toEqual([usage]);
  expect(next.checks.map(check => check.code)).toEqual(['currency_reference', 'route_time_conflict']);
  expect(current.directions).toEqual({});
});

it('rejects obsolete endpoint choices, newly booked connections, and another result for the same road', () => {
  const observed = fixture(), selectionChanged = structuredClone(observed);
  selectionChanged.placeLookups![second.name].selectedId = alternate.id;
  expect(() => applyRouteChange(observed, selectionChanged, { kind: 'direction', query: plannedDirections(observed)[0], result: road }, now)).toThrow(RouteChangeConflict);
  selectionChanged.placeLookups![second.name] = lookup({ ...second, id: 'new-property-at-same-coordinates' });
  expect(directionKey(plannedDirections(selectionChanged)[0])).toBe(directionKey(plannedDirections(observed)[0]));
  expect(() => applyRouteChange(observed, selectionChanged, { kind: 'direction', query: plannedDirections(observed)[0], result: road }, now)).toThrow(RouteChangeConflict);
  observed.plan.days[0].items[1].bookingId = 'admission';
  observed.plan.bookings.push({ ...demoTrip().plan.bookings.find(booking => booking.category === 'ticket')!, id: 'admission', title: second.name });
  const current = structuredClone(observed), query = plannedDirections(observed)[0], intent = { kind: 'direction' as const, query, result: road };
  current.bookedIds = ['admission'];
  expect(() => applyRouteChange(observed, current, intent, now)).toThrow(RouteChangeConflict);
  current.bookedIds = [];
  current.directions![directionKey(query)] = { ...road, duration: 900 };
  expect(() => applyRouteChange(observed, current, intent, now)).toThrow(RouteChangeConflict);
});

it('an unsuccessful or incomplete refresh keeps a usable route without erasing history', () => {
  const observed = fixture(), query = plannedDirections(observed)[0];
  const old = { ...road, queriedAt: time };
  observed.directions![directionKey(query)] = old;
  for (const result of [
    { ...road, parts: [], status: 'error' as const, duration: null },
    { ...road, status: 'partial' as const },
  ]) {
    const after = applyRouteChange(observed, observed, { kind: 'direction', query, result }, now);
    expect(after.directions?.[directionKey(query)]).toEqual(old);
  }
});

it('preserves a confirmed position during an automatic search and protects its same-ID coordinate', () => {
  const observed = fixture(), local = structuredClone(observed);
  const result = { lookups: { [second.name]: { ...lookup(alternate), checkedAt: later } }, sources: [], events: [], errors: [] };
  const auto = applyRouteChange(observed, local, { kind: 'places', result }, now);
  expect(auto.placeLookups?.[second.name].selectedId).toBe(second.id);
  const selected = applyRouteChange(observed, local, { kind: 'selection', name: second.name, id: alternate.id }, now);
  expect(selected.placeLookups?.[second.name]).toMatchObject({ selectedId: alternate.id, selection: 'manual' });
  local.placeLookups![second.name].candidates[1].longitude += .4;
  expect(() => applyRouteChange(observed, local, { kind: 'selection', name: second.name, id: alternate.id }, now)).toThrow(RouteChangeConflict);
});

it('merges location evidence with unrelated price edits and keeps earlier investigation history', () => {
  const observed = fixture(), current = structuredClone(observed);
  current.plan.days[0].items[0].cost = 85;
  const event: ResearchEvent = { id: 'fresh-location', title: '地点调查', tool: 'amap_poi', detail: '', status: 'success', startedAt: later, initiatedBy: 'system' };
  current.research = Array.from({ length: 101 }, (_, index) => ({ ...event, id: `earlier-${index}`, startedAt: time }));
  const incoming = { ...lookup(first), checkedAt: later };
  const next = applyRouteChange(observed, current, {
    kind: 'places', result: { lookups: { [first.name]: incoming }, sources: [], events: [event], errors: [] },
  }, now);
  expect(next.placeLookups?.[first.name]).toEqual(incoming);
  expect(next.plan.days[0].items[0].cost).toBe(85);
  expect(next.research).toEqual([...current.research, event]);
});

it('保存重新接续的地点调查时保留同时手选的位置与其他地点结果', () => {
  const observed = fixture();
  observed.placeLookups![second.name] = { ...lookup(second, [alternate]), selectedId: undefined, selection: 'automatic' };
  const current = applyRouteChange(observed, observed, { kind: 'selection', name: second.name, id: alternate.id }, now);
  const incoming = { ...lookup(first), checkedAt: later };
  const next = applyRouteChange(observed, current, {
    kind: 'places', investigation: true, keyword: { name: second.name, query: second.name },
    result: { lookups: { [first.name]: incoming, [second.name]: lookup(second) }, sources: [], events: [], errors: [] },
  }, now);
  expect(next.placeLookups?.[first.name]).toEqual(incoming);
  expect(next.placeLookups?.[second.name]).toEqual(current.placeLookups?.[second.name]);
});

it('prepared checkpoints merge only new geography, keep source identity and recompute readiness on the final snapshot', () => {
  const observed = fixture(), current = structuredClone(observed), query = plannedDirections(observed)[0];
  const source: Source = { id: 'map-source', title: '地点查询', kind: 'map', state: 'read', queriedAt: later, url: 'https://www.amap.com/search?query=test', excerpt: '', places: [first] };
  const earlier = { ...source, id: 'kept-source', title: '原文证据', kind: 'web' as const, url: 'https://example.org/', content: '证据内容', places: undefined };
  current.sources = [earlier];
  current.routeNeedsReview = true;
  const update = structuredClone(observed);
  update.sources = [source];
  update.directions![directionKey(query)] = { ...road, duration: 300 };
  update.plan.title = '更新内携带的其他字段不能覆盖当前行程';
  const interim = applyRouteChange(observed, current, { kind: 'prepared', update }, now);
  expect(interim.sources).toEqual([earlier, source]);
  const finished = { ...update, mapPreparation: { preparedAt: later, status: 'ready' as const, missingPlaces: [], missingRoutes: 0, message: '' } };
  const final = applyRouteChange(observed, interim, { kind: 'prepared', previous: update, update: finished }, now);
  expect(final.plan).toEqual(current.plan);
  expect(final.sources).toEqual(interim.sources);
  expect(final.mapPreparation).toMatchObject({ status: 'ready', missingRoutes: 0 });
  expect(final.routeNeedsReview).toBe(false);
  expect(final.checks).toEqual(current.checks.filter(check => check.code !== 'route_time_missing'));
});
