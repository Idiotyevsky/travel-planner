import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { dayRouteStops, placeLookupKey, resolvePlace, suggestedRouteMode } from './route-map';
import { routeDirectionQuery } from './route-map';
import { hotelMapName } from './map-targets';
import { matchPlace } from './place-match';
import { prepareTripMap } from './map-plan';
import { ApiSession } from './api-session';
import type { Place, TravelPlan } from './types';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
type Activity = TravelPlan['days'][number]['items'][number];
const activity = (category: Activity['category'], location: string, title = location, transport = '步行', description = ''): Activity => ({ category, location, title, transport, description, start: '10:00', end: '11:00', cost: 0, sourceIds: [] });
const poi = (id: string, name: string, type = '风景名胜;旅游景点', longitude = 113.30): Place => ({ id, name, type, longitude, latitude: 40.1, city: '大同市', district: '平城区', address: '公开地点', coordinateSystem: 'gcj02', provider: 'amap' });
function fixture() {
  const trip = demoTrip(); trip.kind = 'ai'; trip.draft.origin = '南京'; trip.draft.destination = '大同'; trip.draft.transport = '公共交通'; trip.draft.mustVisit = ''; trip.draft.description = ''; trip.draft.notes = '';
  const hotel = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  trip.plan.bookings = [hotel]; hotel.city = '大同'; hotel.title = '大同住宿（青旅床位）'; hotel.options = [{ ...hotel.options[0], name: '须尽欢青年旅舍(大同古城火车站店) 男生八人间床位', selected: true }];
  trip.sources = [{ id: 'S1', title: '已保存的高德公开地点', url: 'https://www.amap.com/', state: 'read', kind: 'map', excerpt: '', queriedAt: new Date().toISOString(), places: [poi('station', '大同站', '交通设施服务;火车站'), poi('hotel', '须尽欢青年旅舍(大同古城火车站店)', '住宿服务;青年旅舍'), poi('wall', '北城墙'), poi('grotto', '云冈石窟', '风景名胜;世界遗产'), poi('wrong', '一念一宿民宿(大同古城南城墙永泰门广场店)', '住宿服务;旅馆'), poi('square', '大同古城-永泰门广场音乐喷泉', '风景名胜;城市广场')] }];
  trip.placeLookups = {}; trip.directions = {};
  const day = trip.plan.days[0];
  trip.plan.days = [{ ...day, date: '2026-11-17', city: '南京/夜车', items: [activity('transport', '南京站—大同站（在途）', 'K372夜车出发', 'K372普速列车')] }, { ...day, date: '2026-11-18', city: '大同', items: [activity('transport', '南京—大同（在途）', '列车在途·下午抵大同', 'K372硬卧', 'K372继续运行，下午抵大同站'), activity('hotel', hotel.title, '住宿', '出租车'), activity('meal', '大同站/武定北路周边餐饮区域', '普通晚餐'), activity('sight', '大同古城北门/武定街一带', '古城北侧漫步'), activity('rest', '青旅（手机预约）', '回旅舍休息与预约') ] }];
  return trip;
}
beforeEach(() => { request.mockReset(); });

it('重现跨夜抵达记录：第二天只显示大同的车站、真实旅舍和城墙，原时间线不变', () => {
  const trip = fixture(), before = JSON.stringify(trip.plan), stops = dayRouteStops(trip, 1);
  expect(stops.map(stop => stop.name)).toEqual(['大同站', '须尽欢青年旅舍(大同古城火车站店)', '北城墙', '须尽欢青年旅舍(大同古城火车站店)']);
  expect(stops.every(stop => stop.place && stop.place.precision !== 'city')).toBe(true);
  expect(suggestedRouteMode(stops[0], stops[1], trip.draft.transport)).toBe('driving');
  expect(JSON.stringify(trip.plan)).toBe(before);
});
it('不同酒店被装在同一预算标题下时，地图采用选中选项里的酒店名称', () => {
  const trip = fixture(); expect(hotelMapName(trip)).toBe('须尽欢青年旅舍(大同古城火车站店)');
  trip.plan.bookings[0].options[0].name = '千屿绿岛青年旅舍(大同火车站店) 标准双床房';
  expect(hotelMapName(trip)).toBe('千屿绿岛青年旅舍(大同火车站店)');
});
it('行政区前缀不阻止复用已查到的景点，景点关键词不匹配同名酒店', () => {
  const trip = fixture(), places = trip.sources[0].places!;
  expect(matchPlace('大同市云冈区云冈石窟景区', places)?.id).toBe('grotto');
  expect(matchPlace('永泰门广场', places)?.id).toBe('square');
  expect(matchPlace('大同古城南城墙永泰门广场', places.filter(place => place.id === 'wrong'), 'sight')).toBeUndefined();
});
it('旧版错误自动选择被类型检查拦截，已有正确广场坐标仍可复用', () => {
  const trip = fixture(), name = '永泰门广场', wrong = trip.sources[0].places!.find(place => place.id === 'wrong')!;
  trip.placeLookups = { [placeLookupKey(name)]: { checkedAt: new Date().toISOString(), resolverVersion: 3, selection: 'automatic', selectedId: wrong.id, candidates: [wrong] } };
  expect(resolvePlace(name, trip.sources, trip.placeLookups, 'sight')?.id).toBe('square');
});
it('前夜已回旅舍时，次日主要地图以旅舍出发；云冈长名称与公交落点合并', () => {
  const trip = fixture(), day = trip.plan.days[1];
  trip.plan.days.push({ ...day, date: '2026-11-19', items: [activity('transport', '大同站—云冈石窟（3路公交）', '去云冈', '公交'), activity('sight', '大同市云冈区云冈石窟景区', '参观'), activity('rest', '请尽快锁定青旅(大同古城或站前)', '回旅舍休息')] });
  expect(dayRouteStops(trip, 2).map(stop => stop.name)).toEqual(['须尽欢青年旅舍(大同古城火车站店)', '大同站', '云冈石窟', '须尽欢青年旅舍(大同古城火车站店)']);
});
it('当天真实跨城出发仍保留两端，不因到达字样误裁剪', () => {
  const trip = fixture(); trip.plan.days[0].items = []; trip.plan.days[1].items = [activity('transport', '南京站—大同站', '当天列车出发并到达', '高铁')];
  expect(dayRouteStops(trip, 1).map(stop => stop.name)).toEqual(['南京站', '大同站']);
});
it('景区摆渡使用单独的道路参考模式，不拿普通公交绕行耗时冒充摆渡', () => {
  const trip = fixture(), from = { key: 'a', name: '游客中心', category: 'transport', items: [], place: poi('a', '游客中心') }, to = { key: 'b', name: '景区', category: 'sight', items: [activity('sight', '景区', '参观', '游客中心摆渡车')], place: poi('b', '景区', '风景名胜', 113.4) };
  expect(suggestedRouteMode(from, to, '公共交通')).toBe('shuttle');
  expect(routeDirectionQuery(trip, from, to)?.mode).toBe('driving');
  expect(routeDirectionQuery(trip, from, to, 'transit')?.mode).toBe('driving');
});
it('先完成已知地点的道路，歧义Agent最多两轮且没有网页权限', async () => {
  const trip = fixture(); trip.plan.days = [{ ...trip.plan.days[1], items: [activity('sight', '同名古寺')] }]; trip.sources = [];
  let chats = 0;
  request.mockImplementation(async (op, args) => {
    if (op === 'amap_poi') return { pois: [{ id: 'a', name: '同名古寺', location: '113.3,40.1', cityname: '大同市' }, { id: 'b', name: '同名古寺', location: '113.4,40.1', cityname: '大同市' }] };
    expect(op).toBe('chat'); chats++;
    expect(args.tools.map((tool: { function: { name: string } }) => tool.function.name)).not.toContain('search_web');
    return { choices: [{ message: { tool_calls: [{ id: 'bad', type: 'function', function: { name: 'read_page', arguments: JSON.stringify({ url: 'https://example.com/tickets' }) } }] } }] };
  });
  await prepareTripMap(trip, { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true }, new AbortController().signal);
  expect(chats).toBe(2); expect(request.mock.calls.filter(([op]) => op === 'read_page')).toHaveLength(0);
});
it('网页研究不能耗尽主要地图的预留额度，仍遵守同一次操作总上限', async () => {
  const session = new ApiSession('planning', '地图预留', 'economy'); session.reserveForMap(10); request.mockResolvedValue({}); const signal = new AbortController().signal;
  for (let i = 0; i < 20; i++) await session.request('read_page', { url: `https://example.com/${i}` }, signal);
  await expect(session.request('read_page', { url: 'https://example.com/extra' }, signal)).rejects.toThrow('预留');
  for (let i = 0; i < 10; i++) await session.request('amap_route_detail', { index: i }, signal, { stage: 'routes', essential: true });
  await expect(session.request('amap_route_detail', { index: 11 }, signal, { essential: true })).rejects.toThrow('30');
  expect(request).toHaveBeenCalledTimes(30);
});

it('市区的古寺不能被自动匹配到同名县城寺庙，明确县名和手选仍优先',()=>{
  const city={...poi('urban','泉州大开元寺'),city:'泉州市',district:'鲤城区'};
  const county={...poi('other','永春开元寺'),city:'泉州市',district:'永春县'};
  const candidates=[county,city];
  expect(matchPlace('泉州开元寺',candidates,'sight')).toBe(city);
  expect(matchPlace('开元寺',[county],'sight')).toBeUndefined();
  expect(matchPlace('永春开元寺',candidates,'sight')).toBe(county);
  const lookup={checkedAt:new Date().toISOString(),selection:'automatic' as const,candidates,selectedId:county.id,decision:{kind:'exact' as const,reason:'唯一匹配',evidenceUrls:[]}};
  expect(resolvePlace('泉州开元寺',[],{泉州开元寺:lookup},'sight','泉州')).toBe(city);
  expect(resolvePlace('泉州开元寺',[],{泉州开元寺:{...lookup,selection:'manual'}},'sight','泉州')).toBe(county);
});
