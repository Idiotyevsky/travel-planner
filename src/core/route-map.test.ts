import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { fetchPlaceUpdates, journeyRouteStops, mapCoordinates, observedPlaces, pendingPlaceNames, placeLookupKey, resolvePlace, selectPlace } from './route-map';
import { parseSavedTrip } from './storage';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const poi = (id: string, name: string) => ({ id, name, location: '116.397499,39.908722', address: `测试地址${id}` });
beforeEach(() => request.mockReset());

it('重名地点由用户确认；选择随行程保存，非法选择不能写入', async () => {
  const trip = demoTrip(); trip.sources = [];
  request.mockResolvedValue({ pois: [poi('a', '测试公园'), poi('b', '测试公园')] });
  const update = await fetchPlaceUpdates(trip, ['测试公园'], new AbortController().signal);
  const next = { ...trip, sources: update.sources.map((source, index) => ({ ...source, id: `S${index}` })), placeLookups: update.lookups };
  expect(resolvePlace('测试公园', next.sources, next.placeLookups)).toBeUndefined();
  const chosen = selectPlace(next, '测试公园', 'b');
  expect(resolvePlace('测试公园', chosen.sources, chosen.placeLookups)?.id).toBe('b');
  expect(resolvePlace('测试公园', chosen.sources, parseSavedTrip(chosen).placeLookups)?.id).toBe('b');
  expect(chosen.plan).toEqual(trip.plan);
  expect(() => selectPlace(chosen, '测试公园', 'fabricated')).toThrow('候选');
});
it('唯一精确命中可自动定位；缓存重名和空结果，只有过期或主动重试才再次查询', async () => {
  const trip = demoTrip(); trip.sources = [];
  request.mockResolvedValueOnce({ pois: [poi('a', '测试公园'), poi('b', '测试公园南门')] }).mockResolvedValueOnce({ pois: [] });
  const update = await fetchPlaceUpdates(trip, ['测试公园', '测试公园', '测试车站'], new AbortController().signal);
  expect(request).toHaveBeenCalledTimes(2);
  expect(update.lookups[placeLookupKey('测试公园')].selectedId).toBe('a');
  const next = { ...trip, placeLookups: update.lookups };
  expect(pendingPlaceNames(next, ['测试公园', '测试车站'])).toEqual([]);
  expect(pendingPlaceNames(next, ['测试公园', '测试车站'], Date.now() + 13 * 3600000)).toEqual(['测试车站']);
  request.mockResolvedValue({ pois: [] });
  await fetchPlaceUpdates(next, ['测试车站'], new AbortController().signal, true);
  expect(request).toHaveBeenCalledTimes(3);
});
it('一次查询中途失败会保留已完成资料，并停止继续消耗查询额度', async () => {
  const trip = demoTrip(); trip.sources = [];
  request.mockResolvedValueOnce({ pois: [poi('a', '测试公园')] }).mockRejectedValueOnce(new Error('高德额度达到上限'));
  const update = await fetchPlaceUpdates(trip, ['测试公园', '测试车站', '测试寺院'], new AbortController().signal);
  expect(update.sources).toHaveLength(1); expect(update.errors).toEqual(['高德额度达到上限']); expect(request).toHaveBeenCalledTimes(2);
});
it('直接使用高德经纬度，不再转换到其他地图坐标；不接受缺失坐标或通用地点', () => {
  const places = observedPlaces({ pois: [poi('a', '测试公园'), { ...poi('b', '坏坐标'), location: ',39' }, { ...poi('c', '坏坐标'), location: '0,0' }] });
  expect(places).toHaveLength(1); expect(mapCoordinates(places[0])).toEqual([116.397499, 39.908722]);
  expect(pendingPlaceNames(demoTrip(), ['住宿处', '酒店', '家', '机场→市区'])).toEqual([]);
});
it('全程跨城图复用行程中唯一的真实车站，不把站点冒充城市中心或另查坐标', () => {
  const trip = demoTrip(); trip.draft.origin = '南京'; trip.draft.destination = '大同'; trip.draft.waypoints = [];
  const item = { ...trip.plan.days[0].items[0], category: 'transport' as const, title: 'K372硬卧', location: '南京站→大同站', transport: '列车' };
  trip.plan.days = [{ ...trip.plan.days[0], city: '南京', items: [item] }]; trip.placeLookups = {};
  const places = observedPlaces({ pois: [{ ...poi('n', '南京站'), cityname: '南京市', type: '交通设施服务;火车站' }, { ...poi('d', '大同站'), cityname: '大同市', type: '交通设施服务;火车站' }] });
  trip.sources = [{ id: 'S1', title: '已读高德地点', url: 'https://restapi.amap.com/v3/place/text', excerpt: '', queriedAt: new Date().toISOString(), state: 'read', kind: 'map', places }];
  expect(journeyRouteStops(trip).map(stop => [stop.name, stop.place?.id])).toEqual([['南京站', 'n'], ['大同站', 'd']]);
  trip.plan.days[0].items.push({ ...item, title: '高铁接驳', location: '南京南站' });
  trip.sources[0].places!.push({ ...places[0], id: 's', name: '南京南站' });
  expect(journeyRouteStops(trip)[0].place).toBeUndefined();
  trip.placeLookups[placeLookupKey('南京')] = { checkedAt: new Date().toISOString(), candidates: [{ ...places[0], id: 'manual', name: '用户指定出发点' }], selectedId: 'manual', selection: 'manual' };
  expect(journeyRouteStops(trip)[0].place?.id).toBe('manual');
  expect(request).not.toHaveBeenCalled();
});
