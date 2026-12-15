import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { prepareTripMap, plannedDirections } from './map-plan';
import { directionKey, parseDirections, savedDirection } from './directions';
import { parseSavedTrip } from './storage';
import { placeLookupKey } from './route-map';
import type { Place, Settings } from './types';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true };
const road = { route: { paths: [{ distance: '900', duration: '300', steps: [{ polyline: '113.1,40.1;113.11,40.12;113.12,40.13' }] }] } };
const place = (name: string, index: number): Place => ({ id: name, name, longitude: 113.1 + index / 100, latitude: 40.1, city: '大同市', address: '公开测试地点', provider: 'amap', coordinateSystem: 'gcj02' });
function fixture(names = ['甲景点', '乙景点']) {
  const trip = demoTrip(); trip.kind = 'ai'; trip.draft.origin = '大同'; trip.draft.destination = '大同'; trip.draft.transport = '自驾'; trip.sources = []; trip.placeLookups = {}; trip.directions = {};
  trip.plan.bookings = []; // These tests isolate roads; hotel comparison has its own fixtures.
  const day = trip.plan.days[0], item = day.items[0];
  trip.plan.days = [{ ...day, city: '大同', items: names.map((name, index) => ({ ...item, category: 'sight', title: name, location: name, transport: '驾车', start: `${9 + index}:00`.padStart(5, '0') })) }];
  return trip;
}
beforeEach(() => { request.mockReset(); });

it('规划阶段保存坐标和真实轨迹，JSON重开与再次准备都复用，不调用模型', async () => {
  const trip = fixture();
  request.mockImplementation(async (op, args) => {
    if (op === 'amap_poi') return { pois: [{ id: args.keywords, name: args.keywords, cityname: '大同市', location: args.keywords === '甲景点' ? '113.1,40.1' : '113.12,40.13' }] };
    if (op === 'amap_route_detail') return road;
    throw new Error('不应调用模型');
  });
  const saved = await prepareTripMap(trip, settings, new AbortController().signal);
  expect(saved.mapPreparation?.status).toBe('ready'); expect(Object.keys(saved.directions!)).toHaveLength(1);
  expect(request.mock.calls.map(([op]) => op)).toEqual(['amap_poi', 'amap_poi', 'amap_route_detail']);
  Object.values(saved.directions!).forEach(record => record.queriedAt = '2020-01-01T00:00:00.000Z');
  request.mockClear();
  const reopened = await prepareTripMap(parseSavedTrip(JSON.parse(JSON.stringify(saved))), settings, new AbortController().signal);
  expect(request).not.toHaveBeenCalled(); expect(reopened.mapPreparation?.status).toBe('ready');
});

it('显式准备地图只补查过期耗时，补查失败时保留轨迹和原始查询时间', async () => {
  const trip = fixture(['甲景点', '乙景点', '丙景点']);
  trip.placeLookups = Object.fromEntries(trip.plan.days[0].items.map((item, index) => {
    const target = place(item.location, index);
    return [placeLookupKey(item.location), { checkedAt: trip.updatedAt, candidates: [target], selectedId: target.id }];
  }));
  const [stale, fresh] = plannedDirections(trip);
  const original = { ...parseDirections(road, 'driving'), queriedAt: '2020-01-01T00:00:00.000Z' };
  trip.directions = { [directionKey(stale)]: original, [directionKey(fresh)]: parseDirections(road, 'driving') };
  request.mockRejectedValue(new Error('地图服务网络暂不可用'));
  const prepare = () => prepareTripMap(trip, settings, new AbortController().signal, undefined, undefined, undefined, { refreshTiming: true });
  const failed = await prepare();
  expect(request.mock.calls.map(([op]) => op)).toEqual(['amap_route_detail']);
  expect(failed.directions?.[directionKey(stale)]).toEqual(original);
  expect(failed.mapPreparation).toMatchObject({ status: 'partial', missingRoutes: 1, message: '地图服务网络暂不可用' });
  request.mockClear();
  request.mockResolvedValue(road);
  const refreshed = await prepare();
  expect(request.mock.calls.map(([op]) => op)).toEqual(['amap_route_detail']);
  expect(refreshed.directions?.[directionKey(stale)].queriedAt).not.toBe(original.queriedAt);
  expect(refreshed.directions?.[directionKey(fresh)]).toEqual(trip.directions[directionKey(fresh)]);
  expect(refreshed.mapPreparation).toMatchObject({ status: 'ready', missingRoutes: 0 });
});

it('保留局部存储冲突原样并停止查询', async () => {
  const trip = fixture();
  request.mockResolvedValue({ pois: [{ id: 'museum', name: '甲景点', cityname: '大同市', location: '113.1,40.1' }] });
  const failure = new Error('位置已在另一窗口更新');
  const publish = vi.fn().mockRejectedValueOnce(failure);
  await expect(prepareTripMap(trip, settings, new AbortController().signal, undefined, undefined, publish)).rejects.toBe(failure);
  expect(request.mock.calls.map(([op]) => op)).toEqual(['amap_poi']);
  expect(publish).toHaveBeenCalledTimes(1);
});

it('已读资料中的唯一地点直接绑定，已有人工或Agent选择不再查询', async () => {
  const trip = fixture(), first = place('甲景点', 0), second = place('乙景点', 1);
  trip.sources = [{ id: 'S1', title: '规划已查到的坐标', url: 'https://www.amap.com/', excerpt: '', kind: 'map', state: 'read', queriedAt: new Date().toISOString(), places: [first, second] }];
  trip.placeLookups = { [placeLookupKey('甲景点')]: { checkedAt: new Date().toISOString(), candidates: [first], selectedId: first.id, selection: 'manual' } };
  request.mockResolvedValue(road);
  const result = await prepareTripMap(trip, settings, new AbortController().signal);
  expect(request.mock.calls.map(([op]) => op)).toEqual(['amap_route_detail']);
  expect(result.placeLookups!.甲景点.selection).toBe('manual'); expect(result.placeLookups!.乙景点.selectedId).toBe('乙景点');
});

it('准备两个已知地点的道路不等待后续疑点的模型调查', async () => {
  const trip = fixture(['甲景点', '乙景点', '同名古寺']); let routeReadyBeforeAgent = false;
  request.mockImplementation(async (op, args) => {
    if (op === 'amap_route_detail') { routeReadyBeforeAgent = true; return road; }
    if (op === 'amap_poi') return { pois: args.keywords === '同名古寺' ? [{ id: 'temple-a', name: '同名古寺', cityname: '大同市', location: '113.15,40.2' }, { id: 'temple-b', name: '同名古寺', cityname: '大同市', location: '113.3,40.3' }] : [{ id: args.keywords, name: args.keywords, cityname: '大同市', location: args.keywords === '甲景点' ? '113.1,40.1' : '113.12,40.13' }] };
    expect(routeReadyBeforeAgent).toBe(true); throw new Error('模拟疑点调查中断');
  });
  const updates: number[] = [];
  const result = await prepareTripMap(trip, settings, new AbortController().signal, undefined, undefined, async value => { updates.push(Object.keys(value.directions || {}).length); });
  expect(updates).toContain(1); expect(result.mapPreparation?.status).toBe('partial');
  expect(result.placeLookups!.甲景点.selectedId).toBe('甲景点');
});

it('换一个地点仅使相关路段失效，不清空其他已保存轨迹', async () => {
  const trip = fixture(['甲景点', '乙景点', '丙景点', '丁景点']);
  trip.placeLookups = Object.fromEntries(['甲景点', '乙景点', '丙景点', '丁景点'].map((name, index) => [placeLookupKey(name), { checkedAt: new Date().toISOString(), candidates: [place(name, index)], selectedId: name, selection: 'automatic' as const }]));
  for (const query of plannedDirections(trip)) trip.directions![directionKey(query)] = parseDirections(road, 'driving');
  trip.placeLookups!.乙景点.candidates[0].longitude += .01;
  request.mockResolvedValue(road);
  const result = await prepareTripMap(trip, settings, new AbortController().signal);
  expect(request.mock.calls.map(([op]) => op)).toEqual(['amap_route_detail', 'amap_route_detail']);
  expect(plannedDirections(result).every(query => savedDirection(result.directions, query)?.parts.length)).toBe(true);
});

it('旧版带城市字符串的路线键保持可读，城市简称不会重复触发查询', async () => {
  const trip = fixture();
  trip.placeLookups = Object.fromEntries(['甲景点', '乙景点'].map((name, index) => [placeLookupKey(name), { checkedAt: new Date().toISOString(), candidates: [place(name, index)], selectedId: name }]));
  const query = plannedDirections(trip)[0], record = parseDirections(road, 'driving'); record.queriedAt = '2020-01-01T00:00:00.000Z';
  trip.directions = { [directionKey(query).replace(/:$/, '大同市:大同市')]: record };
  const result = await prepareTripMap(trip, settings, new AbortController().signal);
  expect(request).not.toHaveBeenCalled(); expect(result.mapPreparation?.status).toBe('ready');
});

it('缺少配置或服务失败时保存缺口，不改变已经完成的行程', async () => {
  const trip = fixture(), original = JSON.stringify(trip.plan);
  const result = await prepareTripMap(trip, { ...settings, hasAmapKey: false }, new AbortController().signal);
  expect(request).not.toHaveBeenCalled(); expect(result.mapPreparation?.missingPlaces).toEqual(['甲景点', '乙景点']); expect(JSON.stringify(result.plan)).toBe(original);
});
