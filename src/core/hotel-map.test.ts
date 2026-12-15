import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { prepareHotelComparison, prepareTripMap } from './map-plan';
import { hotelMapNames } from './map-targets';
import { placeStatus } from './place-status';
import { parseSavedTrip } from './storage';
import { ApiSession } from './api-session';
import type { Place, Settings } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true };
const road = { route: { paths: [{ distance: '900', duration: '300', steps: [{ polyline: '113.1,40.1;113.12,40.13' }] }] } };
const point = (name: string, index = 0): Place => ({ id: name, name, longitude: 113.1 + index / 100, latitude: 40.1, city: '大同市', address: '测试位置，不是实测坐标', provider: 'amap', coordinateSystem: 'gcj02', type: '住宿服务;宾馆酒店' });
function fixture(count = 3) {
  const trip = demoTrip(); trip.kind = 'ai'; trip.draft.destination = '大同'; trip.draft.origin = '大同'; trip.sources = []; trip.placeLookups = {}; trip.directions = {};
  const base = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  trip.plan.bookings = Array.from({ length: count }, (_, i) => ({ ...structuredClone(base), id: `hotel-${i}`, title: `候选${i}酒店`, city: '大同', options: [{ ...base.options[0], name: '大床房', selected: i === 0 }] }));
  trip.plan.days = [{ ...trip.plan.days[0], city: '大同', items: [{ ...trip.plan.days[0].items[0], category: 'rest', title: '自由休息', location: '当地', transport: '', cost: 0 }] }];
  return trip;
}
beforeEach(() => { request.mockReset(); });

it('候选酒店未查询、查询出错、没有结果、存在歧义和已定位分别呈现，不虚称已经调查', () => {
  const trip = fixture(), name = hotelMapNames(trip)[0];
  expect(placeStatus(trip, name).kind).toBe('not_queried');
  const lookup = { checkedAt: new Date().toISOString(), candidates: [] as Place[] };
  trip.placeLookups = { [name]: { ...lookup, queryStatus: 'error', queryError: '测试网络中断' } };
  expect(placeStatus(trip, name)).toMatchObject({ kind: 'failed', reason: '测试网络中断' });
  trip.placeLookups[name] = { ...lookup, queryStatus: 'success' };
  expect(placeStatus(trip, name).kind).toBe('empty');
  trip.placeLookups[name].candidates = [point(name, 1), { ...point(name, 2), id: 'second' }];
  expect(placeStatus(trip, name).kind).toBe('ambiguous');
  trip.placeLookups[name].selectedId = name;
  expect(placeStatus(trip, name).kind).toBe('located'); expect(request).not.toHaveBeenCalled();
});

it('复用已读来源坐标时，地图和详情采用同一个已定位状态，不依赖重复建立lookup', async () => {
  const trip = fixture(1), name = hotelMapNames(trip)[0], place = point(name);
  trip.sources = [{ id: 'S1', title: '测试高德位置', url: 'https://www.amap.com/', excerpt: '', queriedAt: new Date().toISOString(), kind: 'map', state: 'read', places: [place] }];
  expect(placeStatus(trip, name)).toMatchObject({ kind: 'located', place });
  const saved = await prepareHotelComparison(trip, settings, new AbortController().signal);
  expect(saved.placeLookups?.[name].selectedId).toBe(name); expect(request).not.toHaveBeenCalled();
});

it('批量补齐全部候选，超过10家不静默截断，同酒店多房型只查询一次，重开不重查', async () => {
  const trip = fixture(13); trip.plan.bookings[0].options.push({ ...trip.plan.bookings[0].options[0], name: '双床房' });
  const original = JSON.stringify(trip.plan);
  request.mockImplementation(async (op, args) => {
    expect(op).toBe('amap_poi'); expect(args.city).toBe('大同');
    return { pois: [{ id: args.keywords, name: args.keywords, cityname: '大同市', location: '113.1,40.1', type: '住宿服务;宾馆酒店' }] };
  });
  const saved = await prepareHotelComparison(trip, settings, new AbortController().signal);
  expect(request).toHaveBeenCalledTimes(13); expect(saved.hotelMapPreparation?.missingPlaces).toEqual([]);
  expect(JSON.stringify(saved.plan)).toBe(original); expect(saved.directions).toEqual({});
  request.mockClear();
  await prepareHotelComparison(parseSavedTrip(JSON.parse(JSON.stringify(saved))), settings, new AbortController().signal);
  expect(request).not.toHaveBeenCalled();
});

it('先保存主要路线，候选酒店只补地点，不生成各个备选的道路、不调用模型', async () => {
  const trip = fixture(2), base = demoTrip().plan.days[0].items[0];
  trip.plan.days[0].items = ['甲景点', '乙景点'].map((name, i) => ({ ...base, title: name, location: name, category: 'sight', transport: '驾车', start: `${10 + i}:00` }));
  request.mockImplementation(async (op, args) => {
    if (op === 'amap_route_detail') return road;
    expect(op).toBe('amap_poi');
    return { pois: [{ id: args.keywords, name: args.keywords, cityname: '大同市', location: args.keywords === '甲景点' ? '113.1,40.1' : '113.12,40.13', type: args.keywords.includes('酒店') ? '住宿服务;宾馆酒店' : '风景名胜;风景名胜' }] };
  });
  const saved = await prepareTripMap(trip, settings, new AbortController().signal);
  expect(request.mock.calls.map(([op]) => op)).toEqual(['amap_poi', 'amap_poi', 'amap_route_detail', 'amap_poi', 'amap_poi']);
  expect(saved.hotelMapPreparation?.missingPlaces).toEqual([]); expect(Object.keys(saved.directions!)).toHaveLength(1);
});

it('候选的同名餐饮商户不被误选，失败原因落盘且后续未查询酒店保持未查询', async () => {
  const trip = fixture(3), names = hotelMapNames(trip);
  request.mockImplementation(async (_, args) => {
    if (args.keywords === names[1]) throw new Error('测试高德网络中断');
    return { pois: [{ id: 'food', name: names[0], cityname: '大同市', location: '113.1,40.1', type: '餐饮服务;咖啡厅' }] };
  });
  const saved = parseSavedTrip(JSON.parse(JSON.stringify(await prepareHotelComparison(trip, settings, new AbortController().signal))));
  expect(placeStatus(saved, names[0]).place).toBeUndefined(); expect(placeStatus(saved, names[0]).kind).toBe('ambiguous');
  expect(placeStatus(saved, names[1])).toMatchObject({ kind: 'failed', reason: '测试高德网络中断' });
  expect(placeStatus(saved, names[2]).kind).toBe('not_queried'); expect(request).toHaveBeenCalledTimes(2);
});

it('新规划的候选补齐阶段不重复调查本轮已经查过但未匹配的景点', async () => {
  const trip = fixture(1), base = demoTrip().plan.days[0].items[0];
  trip.plan.days[0].items = [{ ...base, category: 'sight', title: '待匹配景点', location: '待匹配景点', transport: '步行' }];
  request.mockImplementation(async (op, args) => {
    expect(op).toBe('amap_poi'); return { pois: args.keywords === '待匹配景点' ? [] : [{ id: args.keywords, name: args.keywords, cityname: '大同市', location: '113.1,40.1' }] };
  });
  await prepareTripMap(trip, { ...settings, hasKey: false }, new AbortController().signal);
  expect(request.mock.calls.filter(([, args]) => args.keywords === '待匹配景点')).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(2);
});

it('候选使用原操作剩余额度，超过共享上限不外发请求，也不重算道路', async () => {
  const session = new ApiSession('planning', '候选地图额度测试', 'economy'), signal = new AbortController().signal;
  request.mockResolvedValue({});
  for (let i = 0; i < 29; i++) await session.request('search', { query: `模拟已用额度${i}` }, signal);
  request.mockImplementation(async (_, args) => ({ pois: [{ id: args.keywords, name: args.keywords, cityname: '大同市', location: '113.1,40.1' }] }));
  const saved = await prepareHotelComparison(fixture(2), settings, signal, undefined, session);
  expect(request).toHaveBeenCalledTimes(30); expect(saved.hotelMapPreparation?.missingPlaces).toHaveLength(1);
  expect(saved.hotelMapPreparation?.message).toContain('30'); expect(saved.directions).toEqual({});
});
