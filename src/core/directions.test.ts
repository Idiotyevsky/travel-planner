import { beforeEach, expect, it, vi } from 'vitest';
import { createRoadOverlays, directionKey, fetchDirection, parseDirections, polylineRuns } from './directions';
import { dayRouteStops, fetchPlaceUpdates, pendingPlaceNames, resolvePlace, suggestedRouteMode } from './route-map';
import { demoTrip } from './demo';
import { parseSavedTrip } from './storage';
import type { Place } from './types';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const place = (id: string, name: string, longitude = 116.4): Place => ({ id, name, longitude, latitude: 39.9, address: '北京', provider: 'amap', coordinateSystem: 'gcj02' });
const roadData = { route: { paths: [{ distance: '1700', duration: '480', steps: [{ instruction: '沿真实道路转弯', polyline: '116.4,39.9;116.401,39.901;116.403,39.9' }, { polyline: '116.403,39.9;116.41,39.9' }] }] } };
beforeEach(() => request.mockReset());

it('完整保留服务返回的弯曲道路坐标，地图绘制使用这些坐标而非起终点直线', () => {
  const result = parseDirections(roadData, 'driving');
  expect(result.status).toBe('ready'); expect(result.distance).toBe(1700); expect(result.duration).toBe(480);
  expect(result.parts[0].path).toEqual([[116.4, 39.9], [116.401, 39.901], [116.403, 39.9]]);
  const calls: Record<string, unknown>[] = []; class Polyline { constructor(options: Record<string, unknown>) { calls.push(options); } }
  createRoadOverlays({ Polyline }, result.parts); expect(calls[0].path).toEqual(result.parts[0].path); expect(calls).toHaveLength(2);
  createRoadOverlays({ Polyline }, []); expect(calls).toHaveLength(2);
});
it('没有轨迹、失败或非法坐标时不制造连线，断裂轨迹不会跨缺失位置连接', () => {
  expect(parseDirections({ route: { paths: [{ distance: '1000', duration: '20' }] } }, 'driving').status).toBe('error');
  expect(polylineRuns('116.4,39.9;116.401,39.901;bad;116.5,39.9;116.51,39.91')).toHaveLength(2);
  expect(polylineRuns('116,39;999,999;117,40')).toEqual([]);
});
it('公交分别保留步行与公交/地铁实际轨迹；没有轨迹的铁路接驳明确标为部分结果', () => {
  const result = parseDirections({ route: { transits: [{ distance: '6000', duration: '1800', segments: [{ walking: { steps: [{ polyline: '116.4,39.9;116.401,39.901' }] }, bus: { buslines: [{ name: '地铁测试线', polyline: '116.401,39.901;116.42,39.92;116.45,39.91' }] } }, { railway: { name: '铁路换乘，无轨迹' } }] }] } }, 'transit');
  expect(result.status).toBe('partial'); expect(result.parts.map(part => part.kind)).toEqual(['walking', 'transit']); expect(result.parts[1].path).toHaveLength(3);
});
it('真实高德公交响应中的空铁路/出租车元数据不会让完整公交路线误报缺失', () => {
  const result = parseDirections({ route: { transits: [{ distance: '600', duration: '300', segments: [{ walking: { distance: '50', steps: [{ polyline: '113.30,40.10;113.31,40.10' }] }, bus: { buslines: [{ name: '公交线路', polyline: '113.31,40.10;113.32,40.11;113.33,40.11' }] }, railway: { alters: [], spaces: [], via_stops: [] }, taxi: [] }] }] } }, 'transit');
  expect(result.status).toBe('ready'); expect(result.parts).toHaveLength(2);
});
it('不同方向和不同交通方式使用不同缓存；并发相同路段只查询一次，结果随行程保存', async () => {
  const query = { from: place('a', '甲'), to: place('b', '乙', 116.41), mode: 'driving' as const, city: '北京', cityd: '北京' };
  expect(directionKey(query)).not.toBe(directionKey({ ...query, mode: 'walking' })); expect(directionKey(query)).not.toBe(directionKey({ ...query, from: query.to, to: query.from }));
  request.mockResolvedValue(roadData);
  const [first, second] = await Promise.all([fetchDirection(query, new AbortController().signal), fetchDirection(query, new AbortController().signal)]);
  expect(request).toHaveBeenCalledTimes(1); expect(second).toEqual(first);
  const trip = demoTrip(); trip.directions = { [directionKey(query)]: first };
  expect(parseSavedTrip(JSON.parse(JSON.stringify(trip))).directions).toEqual(trip.directions);
});
it('支持两字地名，拆分箭头交通段并保留每个端点与未定位地点', () => {
  const trip = demoTrip(), item = trip.plan.days[0].items[0]; trip.draft.origin = '南京'; trip.draft.destination = '大同';
  trip.plan.days[0].items = [{ ...item, category: 'transport', title: '高铁出行', location: '南京 → 大同', transport: '高铁' }, { ...item, location: '悬空寺', category: 'sight' }];
  expect(dayRouteStops(trip, 0).map(stop => stop.name)).toEqual(['南京', '大同', '悬空寺']);
  expect(pendingPlaceNames(trip, ['南京', '大同'])).toEqual(['南京', '大同']);
  const stops = dayRouteStops(trip, 0); expect(suggestedRouteMode(stops[0], stops[1], '高铁优先')).toBe('rail');
});
it('城市名可查询地理编码参考点；景区名称别称匹配，重名仍需用户确认', async () => {
  const trip = demoTrip(); trip.sources = []; trip.draft.origin = '南京';
  request.mockResolvedValueOnce({ pois: [] }).mockResolvedValueOnce({ geocodes: [{ level: '市', formatted_address: '江苏省南京市', location: '118.796877,32.060255' }] });
  const result = await fetchPlaceUpdates(trip, ['南京'], new AbortController().signal);
  expect(result.lookups['南京'].candidates[0].precision).toBe('city'); expect(result.lookups['南京'].selectedId).toBeDefined();
  const sources = [{ id: 's', title: '', url: 'https://amap.com/', excerpt: '', kind: 'map' as const, state: 'read' as const, queriedAt: new Date().toISOString(), places: [place('a', '西湖风景名胜区')] }];
  expect(resolvePlace('西湖', sources)?.id).toBe('a'); expect(resolvePlace('西湖', [{ ...sources[0], places: [...sources[0].places, place('b', '西湖景区')] }])).toBeUndefined();
});
