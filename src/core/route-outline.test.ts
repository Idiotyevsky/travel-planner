import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { dayRouteStops, detailedDayRouteStops, routeDirectionQuery, suggestedRouteMode } from './route-map';
import { isDestinationMeal } from './route-outline';
import { mapPlaceNames, prepareTripMap } from './map-plan';
import { directionKey, parseDirections, savedDirection } from './directions';
import type { Place, TravelPlan } from './types';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
type Activity = TravelPlan['days'][number]['items'][number];
const activity = (category: Activity['category'], location: string, title = location, description = ''): Activity => ({ category, location, title, description, start: '09:00', end: '10:00', transport: '驾车', cost: 0, sourceIds: [] });
function fixture(items: Activity[]) {
  const trip = demoTrip(); trip.draft.origin = '大同'; trip.draft.destination = '大同'; trip.draft.description = ''; trip.draft.mustVisit = ''; trip.draft.notes = ''; trip.draft.transport = '自驾';
  trip.plan.days = [{ ...trip.plan.days[0], city: '大同', items }]; trip.sources = []; trip.placeLookups = {}; trip.directions = {};
  return trip;
}
beforeEach(() => { request.mockReset(); });

it('地图保留酒店和主要景点，普通餐馆、补水与长椅休息不成点；原行程完整保留', () => {
  const trip = fixture([
    activity('hotel', '测试酒店'), activity('meal', '普通面馆', '随便吃碗面'), activity('rest', '景区外补水处'),
    activity('sight', '云冈石窟'), activity('sight', '云冈石窟景区入口', '入园安检'), activity('meal', '景区附近'),
    activity('sight', '华严寺'), activity('rest', '路边长椅'), activity('meal', '随缘饭馆'), activity('hotel', '测试酒店'),
  ]);
  const original = JSON.stringify(trip.plan), stops = dayRouteStops(trip, 0);
  expect(stops.map(stop => stop.name)).toEqual(['测试酒店', '云冈石窟', '华严寺', '测试酒店']);
  expect(mapPlaceNames(trip)).toEqual(['测试酒店', '云冈石窟', '华严寺']);
  expect(JSON.stringify(trip.plan)).toBe(original); expect(trip.plan.days[0].items).toHaveLength(10);
});

it('具体餐馆只有作为专程目的地或用户点名时才进入地图，普通具名餐馆也默认隐藏', () => {
  const food = activity('meal', '凤临阁(古城店)', '午餐'), trip = fixture([activity('sight', '华严寺'), food]);
  expect(dayRouteStops(trip, 0).map(stop => stop.name)).toEqual(['华严寺']);
  food.title = '专程去凤临阁品尝烧麦'; expect(isDestinationMeal(trip, food)).toBe(true);
  expect(dayRouteStops(trip, 0).map(stop => stop.name)).toEqual(['华严寺', '凤临阁(古城店)']);
  food.title = '午餐'; trip.draft.mustVisit = '凤临阁'; expect(isDestinationMeal(trip, food)).toBe(true);
});

it('不必专程、未确定餐厅和用户排除的馆子不会因关键词被误当成美食目的地', () => {
  const trip = fixture([]), food = activity('meal', '凤临阁', '午餐', '不必为了这家馆子专程跑，按路程随便吃。');
  expect(isDestinationMeal(trip, food)).toBe(false);
  food.title = '专程去凤临阁'; trip.draft.notes = '这次不去凤临阁'; expect(isDestinationMeal(trip, food)).toBe(false);
  trip.draft.notes = ''; food.location = '景区附近'; expect(isDestinationMeal(trip, food)).toBe(false);
});

it('同一博物院内部的入口、游览和出口归为一个主要地点', () => {
  const trip = fixture([
    activity('sight', '故宫博物院午门', '入院'), activity('sight', '故宫博物院中轴线', '参观'),
    activity('meal', '故宫内餐饮区'), activity('sight', '故宫博物院神武门', '出园'), activity('sight', '景山公园南门区域'),
  ]);
  const stops = dayRouteStops(trip, 0);
  expect(stops.map(stop => stop.name)).toEqual(['故宫博物院', '景山公园']);
  expect(stops[0].items).toHaveLength(3);
});

it('必要的景区接驳中心保留，市区、县城与泛称游客中心不额外增加节点', () => {
  const trip = fixture([
    activity('hotel', '测试酒店'), activity('transport', '市区→恒山游客中心', '乘车到换乘中心', '必须在游客中心接驳'),
    activity('transport', '游客中心→悬空寺', '景区接驳车'), activity('sight', '悬空寺景区'),
    activity('meal', '悬空寺/恒山游客中心周边'), activity('rest', '恒山游客中心', '等候接驳与休整'),
    activity('transport', '浑源→大同市区'), activity('hotel', '测试酒店'),
  ]);
  expect(dayRouteStops(trip, 0).map(stop => stop.name)).toEqual(['测试酒店', '恒山游客中心', '悬空寺景区', '恒山游客中心', '测试酒店']);
});

it('车站和跨城铁路端点保留，抵达后去景点不会把前一段铁路模式沿用到后面', () => {
  const trip = fixture([
    { ...activity('transport', '南京站→大同站', '夜车'), transport: '普速列车' },
    { ...activity('transport', '大同站→云冈石窟'), transport: '公交' }, activity('sight', '云冈石窟'),
  ]);
  const stops = dayRouteStops(trip, 0);
  expect(stops.map(stop => stop.name)).toEqual(['南京站', '大同站', '云冈石窟']);
  expect(suggestedRouteMode(stops[0], stops[1], '自驾')).toBe('rail');
  expect(suggestedRouteMode(stops[1], stops[2], '自驾')).toBe('transit');
  expect(stops[2].category).toBe('sight');
});

it('省略普通餐馆的标记后复用已有分段真轨迹，不自动重新查询或补画直线', async () => {
  const trip = fixture([activity('sight', '甲景点'), activity('meal', '普通面馆'), activity('sight', '乙景点')]);
  trip.plan.bookings = []; // Road reuse fixture has no hotel candidates to prepare.
  const places: Place[] = ['甲景点', '普通面馆', '乙景点'].map((name, index) => ({ id: name, name, longitude: 113.1 + index / 100, latitude: 40, address: '', city: '大同市', provider: 'amap', coordinateSystem: 'gcj02' }));
  trip.sources = [{ id: 'S1', title: '已保存的公开坐标', url: 'https://www.amap.com/', kind: 'map', state: 'read', queriedAt: new Date().toISOString(), excerpt: '', places }];
  const raw = detailedDayRouteStops(trip, 0);
  for (const [index, stop] of raw.slice(1).entries()) {
    const query = routeDirectionQuery(trip, raw[index], stop)!;
    trip.directions![directionKey(query)] = parseDirections({ route: { paths: [{ distance: '100', duration: '60', steps: [{ polyline: `${113.1 + index / 100},40;${113.105 + index / 100},40.005;${113.11 + index / 100},40` }] }] } }, 'driving');
  }
  const main = dayRouteStops(trip, 0), query = routeDirectionQuery(trip, main[0], main[1])!, result = savedDirection(trip.directions, query)!;
  expect(result.parts).toHaveLength(2); expect(result.distance).toBe(200); expect(result.parts[0].path).toHaveLength(3);
  const saved = await prepareTripMap(trip, { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true }, new AbortController().signal);
  expect(request).not.toHaveBeenCalled(); expect(saved.mapPreparation?.status).toBe('ready');
  expect(savedDirection(trip.directions, routeDirectionQuery(trip, main[0], main[1], 'walking')!)).toBeUndefined();
  delete trip.directions![directionKey(routeDirectionQuery(trip, raw[1], raw[2])!)];
  expect(savedDirection(trip.directions, query)).toBeUndefined();
});

it('普通三餐和休息组成的一天不会为了凑节点而查询餐馆', async () => {
  const trip = fixture([activity('meal', '随缘面馆'), activity('rest', '附近长椅'), activity('meal', '景区周边')]);
  trip.plan.bookings = [];
  const result = await prepareTripMap(trip, { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true }, new AbortController().signal);
  expect(dayRouteStops(trip, 0)).toEqual([]); expect(request).not.toHaveBeenCalled(); expect(result.plan.days[0].items).toHaveLength(3);
});

it('酒店早餐仍可作为出发点，真正返回酒店午休保留，沿路椅子休息不占点', () => {
  const trip = fixture([]), hotel = trip.plan.bookings.find(booking => booking.category === 'hotel' && booking.options.some(option => option.selected))!.title;
  trip.plan.days[0].items = [activity('meal', hotel, '酒店早餐'), activity('sight', '云冈石窟'), activity('rest', hotel, '返回酒店午休'), activity('rest', '路边长椅', '歇十分钟'), activity('sight', '华严寺'), activity('hotel', hotel)];
  expect(dayRouteStops(trip, 0).map(stop => stop.name)).toEqual([hotel, '云冈石窟', hotel, '华严寺', hotel]);
  expect(dayRouteStops(trip, 0)[0].category).toBe('hotel');
});

it('返程只显示一次车站，不把候车厅另列，也不把返家住处误认成旅行酒店', () => {
  const trip = fixture([]), hotel = trip.plan.bookings.find(booking => booking.category === 'hotel' && booking.options.some(option => option.selected))!.title;
  trip.plan.days[0].items = [activity('hotel', hotel, '退房'), activity('transport', '酒店→大同南站', '去车站'), activity('transport', '大同南站候车厅', '安检候车'), { ...activity('transport', '大同南站→南京南站', '高铁回南京'), transport: '高铁' }, activity('transport', '南京南站→住处', '南京南站至住处')];
  expect(dayRouteStops(trip, 0).map(stop => stop.name)).toEqual([hotel, '大同南站', '南京南站']);
});
