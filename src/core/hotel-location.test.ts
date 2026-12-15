import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingOptionSchema, type Place } from './types';
import { bindHotelLocationEvidence, matchHotelLocation, sameHotelAddress } from './hotel-location';
import { parseSavedTrip } from './storage';
import { hotelAddressEvidence } from './hotel-evidence';
import { collectHotelFacts, verifiedHotelQuote } from './hotel-facts';
import { placeLookupKey, fetchPlaceUpdates } from './route-map';
import { prepareHotelComparison } from './map-plan';
import { placeStatus } from './place-status';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const name = '丽度商务酒店(大同古城百盛购物中心店)';
const point: Place = { id: 'B0G2U60640', name: '丽度商务酒店(大同古城店)', address: '红旗街怡景尚都6号门面房', city: '大同市', district: '平城区', longitude: 113.295631, latitude: 40.070216, provider: 'amap', coordinateSystem: 'gcj02', type: '住宿服务;宾馆酒店' };
function fixture() {
  const trip = demoTrip(); trip.kind = 'ai'; trip.draft.origin = '大同'; trip.draft.destination = '大同';
  const base = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  trip.plan.bookings = [{ ...base, id: 'H4', title: name, city: '大同', url: 'https://m.ctrip.com/html5/hotel/hoteldetail/67841153.html', sourceIds: ['S16'], options: [bookingOptionSchema.parse({ name: '设计行政大床房', price: 90, priceType: 'estimate', priceBasis: 'room_night', sourceIds: ['S16'], url: 'https://m.ctrip.com/html5/hotel/hoteldetail/67841153.html', selected: true })] }];
  trip.sources = [{ id: 'S16', title: name, url: 'https://m.ctrip.com/html5/hotel/hoteldetail/67841153.html#1', kind: 'web', state: 'read', excerpt: '', queriedAt: new Date().toISOString(), content: `${name}\n距新南公路客运站驾车4.5公里,约13分钟 | 平城区红旗街怡景尚都6号门面房\n地图\n设计行政大床房\n1张1.8米大床\n2人入住` }];
  trip.placeLookups = { [placeLookupKey(name)]: { checkedAt: new Date().toISOString(), queryCity: '大同', queryStatus: 'success', candidates: [point], selection: 'automatic', decision: { kind: 'unresolved', reason: '分店名不同，尚未匹配', evidenceUrls: [] } } };
  trip.hotelMapPreparation = { preparedAt: new Date().toISOString(), missingPlaces: [name], message: '部分位置尚未匹配' };
  trip.plan.days.forEach(day => day.items = [{ ...day.items[0], category: 'rest', title: '自由休息', location: '当地' }]);
  return trip;
}
beforeEach(() => request.mockReset());

it('实际丽度页面地址与已返回的高德门店一致，旧记录打开及再次保存恢复可直接定位', () => {
  const original = fixture(), raw = JSON.stringify(original), loaded = parseSavedTrip(JSON.parse(raw));
  expect(placeStatus(loaded, name)).toMatchObject({ kind: 'located', place: point });
  expect(loaded.placeLookups?.[placeLookupKey(name)].decision?.reason).toContain('具体地址');
  expect(loaded.placeLookups?.[placeLookupKey(name)].decision?.evidenceUrls).toContain(original.sources[0].url);
  expect(loaded.hotelMapPreparation?.missingPlaces).toEqual([]);
  expect(JSON.stringify(original)).toBe(raw);
  expect(parseSavedTrip(JSON.parse(JSON.stringify(loaded))).placeLookups?.[placeLookupKey(name)].selectedId).toBe(point.id);
  expect(request).not.toHaveBeenCalled();
});

it('新查询和规划前的酒店位置补齐采用相同规则，无须模型补做确定性判断', async () => {
  const trip = fixture(); trip.placeLookups = {};
  request.mockResolvedValue({ pois: [{ ...point, cityname: point.city, adname: point.district, location: `${point.longitude},${point.latitude}` }] });
  const update = await fetchPlaceUpdates(trip, [name], new AbortController().signal, true, undefined, { model: 'deepseek-flash', searchEnabled: true, hasAmapKey: true, hasKey: true });
  expect(update.lookups[placeLookupKey(name)].selectedId).toBe(point.id);
  expect(request).toHaveBeenCalledTimes(1); expect(request.mock.calls[0][0]).toBe('amap_poi');
  request.mockClear();
  await prepareHotelComparison({ ...trip, placeLookups: update.lookups, sources: [...trip.sources, ...update.sources.map((source, i) => ({ ...source, id: `M${i}` }))] }, { model: 'deepseek-flash', searchEnabled: true, hasAmapKey: true, hasKey: true }, new AbortController().signal);
  expect(request).not.toHaveBeenCalled();
});

it('同城、同楼却不同酒店主体，同名不同门牌/楼层、不同城市和多个匹配门店均不能误定位', () => {
  const trip = fixture();
  for (const place of [{ ...point, name: '别家商务酒店(大同古城店)' }, { ...point, address: '红旗街怡景尚都16号门面房' }, { ...point, city: '太原市' }, { ...point, type: '餐饮服务' }]) expect(matchHotelLocation(trip, name, [place], '大同')).toBeUndefined();
  expect(matchHotelLocation(trip, name, [point, { ...point, id: 'second', longitude: 113.3 }], '大同')).toBeUndefined();
  expect(sameHotelAddress('红旗街怡景尚都6号2楼', '红旗街怡景尚都6号3楼')).toBe(false);
  expect(sameHotelAddress('红旗街', '红旗街怡景尚都6号门面房')).toBe(false);
});

it('网页必须确实已读且属于本酒店，其他酒店正文、摘要和通用区域描述不能证明地址', () => {
  const trip = fixture();
  trip.sources[0].state = 'discovered'; expect(matchHotelLocation(trip, name, [point], '大同')).toBeUndefined();
  trip.sources[0].state = 'read'; trip.sources[0].url = 'https://hotels.ctrip.com/hotels/99999.html'; expect(matchHotelLocation(trip, name, [point], '大同')).toBeUndefined();
  trip.sources[0].url = trip.plan.bookings[0].url; trip.sources[0].content = '坐落于大同古城商业区，附近的酒店 | 红旗街怡景尚都6号门面房';
  expect(hotelAddressEvidence(trip, 'H4:0')).toEqual([]); expect(matchHotelLocation(trip, name, [point], '大同')).toBeUndefined();
});

it('人工指定保留；同店别名的地图地址可成为可验证事实，引用不会因名称差异被误作失效', () => {
  const trip = fixture(), key = placeLookupKey(name); trip.placeLookups![key].selection = 'manual';
  expect(bindHotelLocationEvidence(trip)).toEqual([]); expect(trip.placeLookups![key].selectedId).toBeUndefined();
  trip.placeLookups![key].selection = 'automatic'; trip.sources.push({ id: 'M1', title: '高德实际门店', url: 'https://www.amap.com/', kind: 'map', state: 'read', excerpt: '', queriedAt: new Date().toISOString(), places: [point] });
  bindHotelLocationEvidence(trip);
  const fact = collectHotelFacts(trip).find(fact => fact.id === 'map-address:H4:0:M1');
  expect(fact?.quote).toBe(point.address); expect(verifiedHotelQuote(trip, 'H4:0', 'M1', point.address)).toBe(true);
});
