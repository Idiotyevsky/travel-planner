import { beforeEach, describe, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { dayRouteStops, fetchPlaceUpdates, pendingPlaceNames, placeLookupKey, placeResolverVersion, resolvePlace, suggestedRouteMode, validPlaceName } from './route-map';
import { locationCity } from './trip-route';
import { splitLocationNames } from './location-names';
import { inContextCity, placeContext } from './place-context';
import { parseSavedTrip } from './storage';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

function nightTrain() {
  const trip = demoTrip(); trip.kind = 'ai'; trip.sources = [];
  trip.draft.origin = '南京'; trip.draft.destination = '大同';
  trip.plan.days[0].city = '南京/火车上';
  const base = trip.plan.days[0].items[0];
  trip.plan.days[0].items = [
    { ...base, title: '南京站候车', location: '南京站', transport: '地铁至南京站' },
    { ...base, title: 'K372夜车南京—大同', location: '南京站—大同站（火车上）', transport: '普速列车' },
  ];
  return trip;
}
beforeEach(() => { request.mockReset(); });
describe('跨城交通地点与城市的回归', () => {
  it('车上标签不作为城市或POI，车程拆成真实起终车站并合并重复站点', () => {
    const trip = nightTrain(), stops = dayRouteStops(trip, 0);
    expect(stops.map(stop => stop.name)).toEqual(['南京站', '大同站']);
    expect(stops[0].items).toHaveLength(2);
    expect(locationCity(trip, '南京站')).toBe('南京'); expect(locationCity(trip, '大同站')).toBe('大同');
    expect(placeContext(trip, '大同站')).toMatchObject({ city: '大同', category: 'transport' });
    expect(suggestedRouteMode(stops[0], stops[1], trip.draft.transport)).toBe('rail');
  });
  it.each(['南京站—大同站（火车上）', '南京站至大同站途中', '南京站→大同站', '南京站-大同站'])('识别实际出现的交通地点格式：%s', raw => {
    expect(splitLocationNames(raw, true)).toEqual(['南京站', '大同站']); expect(validPlaceName(raw)).toBe(false);
  });
  it('留在火车上的活动不产生虚假地点，酒店店名中的括号保留', () => {
    expect(splitLocationNames('火车上', true)).toEqual([]);
    expect(validPlaceName('火车上')).toBe(false);
    expect(splitLocationNames('同顺快捷旅店(大同古城墙东门店)')).toEqual(['同顺快捷旅店(大同古城墙东门店)']);
  });
  it('以地点明确的城市优先，不将出发地车站限定到目的地，也不把街道名当城市', () => {
    const trip = nightTrain(); delete trip.plan.days[0].city;
    expect(locationCity(trip, '南京站')).toBe('南京');
    trip.draft.destination = '上海'; trip.plan.days[0].city = '上海/火车上'; trip.plan.days[0].items[0].location = '南京路步行街';
    expect(locationCity(trip, '南京路步行街')).toBe('上海');
  });
  it('旧版失败缓存会自动重查，两个车站均只用高德定位，无需让模型反复研究', async () => {
    const trip = nightTrain();
    trip.placeLookups = { 南京站: { checkedAt: new Date().toISOString(), candidates: [], resolverVersion: 2, selection: 'automatic', decision: { kind: 'unresolved', reason: '本轮调查达到次数上限', evidenceUrls: [] } } };
    expect(pendingPlaceNames(trip, ['南京站'])).toEqual(['南京站']);
    request.mockImplementation(async (op, args) => {
      expect(op).toBe('amap_poi'); expect(['南京', '大同']).toContain(args.city);
      return { pois: [{ id: args.keywords, name: args.keywords, cityname: args.city + '市', type: '交通设施服务;火车站', location: args.city === '南京' ? '118.797,32.087' : '113.31,40.12' }] };
    });
    const result = await fetchPlaceUpdates(trip, dayRouteStops(trip, 0).map(stop => stop.name), new AbortController().signal, false, undefined, { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true });
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.lookups.南京站).toMatchObject({ selectedId: '南京站', resolverVersion: placeResolverVersion, queryCity: '南京' });
    expect(result.lookups.大同站.selectedId).toBe('大同站');
    const saved = parseSavedTrip({ ...trip, placeLookups: result.lookups });
    expect(saved.placeLookups?.南京站.queryCity).toBe('南京');
    expect(pendingPlaceNames(saved, ['南京站', '大同站'])).toEqual([]);
  });
  it('空的旧定位结果不应挡住已保存的可靠高德坐标', () => {
    const trip = nightTrain(); const name = '南京站';
    trip.placeLookups = { [placeLookupKey(name)]: { checkedAt: new Date().toISOString(), candidates: [], resolverVersion: 2 } };
    trip.sources = [{ id: 'S1', title: '高德地点', url: 'https://www.amap.com/', excerpt: '', queriedAt: new Date().toISOString(), kind: 'map', state: 'read', places: [{ id: 'station', name, longitude: 118.797, latitude: 32.087, provider: 'amap', coordinateSystem: 'gcj02', address: '', city: '南京市' }] }];
    expect(resolvePlace(name, trip.sources, trip.placeLookups)?.id).toBe('station');
  });
  it('县域查询允许所在地级市下的相应县，避免误删悬空寺等有效地点', () => {
    const place = { id: 'temple', name: '悬空寺', longitude: 113.71, latitude: 39.66, provider: 'amap' as const, coordinateSystem: 'gcj02' as const, address: '', city: '大同市', district: '浑源县' };
    expect(inContextCity(place, '浑源县')).toBe(true); expect(inContextCity(place, '南京')).toBe(false);
  });
});
