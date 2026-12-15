import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { collectPageImages } from '../../src-tauri/src/browser/images.js';
import { demoTrip } from './demo';
import { entityImages, fetchEntityMedia, hotelMediaTarget, mergeMediaSources, observedImages, verifyMediaReferences } from './media';
import { hotelCandidates } from './hotels';
import { parseSavedTrip } from './storage';
import { dayRouteStops, mapCoordinates, observedPlaces, resolvePlace } from './route-map';
import type { Source } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
beforeEach(() => { request.mockReset(); });
const page = (url: string, id = 'S1'): Source => ({ id, title: '测试酒店甲', url, excerpt: '', queriedAt: new Date().toISOString(), kind: 'web', state: 'read', images: [{ id: 'Iroom', url: 'https://images.example.com/room.jpg', caption: '舒适双床房', kind: 'photo' }, { id: 'Ioutside', url: 'https://images.example.com/outside.jpg', caption: '酒店外观', kind: 'photo' }] });
function setup() {
  const trip = demoTrip(), booking = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  booking.title = '测试酒店甲'; booking.url = 'https://hotels.ctrip.com/hotels/detail/?hotelId=123'; booking.sourceIds = ['S1']; booking.options[0].sourceIds = ['S1'];
  trip.sources = [page(booking.url)];
  const candidate = hotelCandidates(trip).find(candidate => candidate.booking.id === booking.id)!;
  return { trip, target: hotelMediaTarget(candidate) };
}
describe('真实网页图片与地图资料', () => {
  it('同时读取懒加载照片、导览图与OG封面，过滤头像和小图，并保持编号稳定', () => {
    const { document } = parseHTML('<html><head><meta property="og:image" content="https://cdn.example.com/cover.jpg"></head><body><img src="/small.png" width="20" height="20"><img data-src="/room.jpg" alt="舒适双床房" width="800" height="600"><img src="/avatar.jpg" width="300" height="300"><a href="/guide.png">景区导览图</a></body></html>');
    const images = collectPageImages(document.body as unknown as ParentNode, 'https://official.example.com/visit', '景区');
    expect(images.map(image => image.url)).toEqual(['https://official.example.com/guide.png', 'https://official.example.com/room.jpg', 'https://cdn.example.com/cover.jpg']);
    expect(images[0].kind).toBe('map');
    const oldId = images[1].id; document.body.insertBefore(document.createElement('img'), document.body.firstChild);
    expect(collectPageImages(document.body as unknown as ParentNode, 'https://official.example.com/visit', '景区').find(image => image.url.endsWith('room.jpg'))?.id).toBe(oldId);
    expect(collectPageImages(document.body as unknown as ParentNode, 'https://hotels.ctrip.com/hotels/list', '酒店列表')).toEqual([]);
  });
  it('不同hotelId的图片不能混用，环境照片不会标成当前房型', () => {
    const { trip, target } = setup();
    trip.sources.push({ ...page('https://hotels.ctrip.com/hotels/detail/?hotelId=456', 'S2'), title: '另一个酒店', images: [{ id: 'Iwrong', url: 'https://images.example.com/wrong.jpg', caption: '舒适双床房', kind: 'photo' }] });
    target.sourceIds.push('S2'); target.imageRefs = ['S2:Iwrong'];
    const images = entityImages(trip, target);
    expect(images).toHaveLength(2); expect(images[0].scope).toBe('room'); expect(images[1].scope).toBe('property');
    expect(images.some(image => image.url.endsWith('wrong.jpg'))).toBe(false);
  });
  it('只保留已读页面实际观察到的图片引用，备份往返保留图文资料', () => {
    const { trip } = setup(), booking = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
    booking.imageRefs = ['S1:Iroom', 'S1:invented', 'S99:Iroom']; verifyMediaReferences(trip.plan, trip.sources);
    expect(booking.imageRefs).toEqual(['S1:Iroom']); expect(parseSavedTrip(trip).sources[0].images).toEqual(trip.sources[0].images);
    expect(observedImages([{ id: 'I1', url: 'file:///secret', caption: '', kind: 'photo' }, { id: 'I2', url: 'http://127.0.0.1/private.jpg', kind: 'photo' }])).toEqual([]);
  });
  it('图片补查直接读取原详情页，合并资料不修改方案、预算或已订记录', async () => {
    const { trip, target } = setup(), before = JSON.stringify(trip);
    request.mockResolvedValue({ title: target.title, url: target.url, content: '酒店公开介绍'.repeat(50), blocked: false, images: [trip.sources[0].images![0]], links: [] });
    const result = await fetchEntityMedia(trip, target, new AbortController().signal);
    expect(request.mock.calls.every(call => call[0] === 'read_page')).toBe(true);
    expect(result.sources).toHaveLength(1); expect(JSON.stringify(trip)).toBe(before);
    expect(mergeMediaSources(trip.sources, result.sources)[0].id).toBe('S1');
    const other = mergeMediaSources(trip.sources, [page('https://hotels.ctrip.com/hotels/detail/?hotelId=456')]);
    expect(other).toHaveLength(2); expect(other[0].images).toEqual(trip.sources[0].images);
  });
  it('地点查询只接受有效坐标；重名地点不自动定位，连续重复地点合并', () => {
    const places = observedPlaces({ pois: [{ id: '1', name: '测试景点', location: '116.4,39.9', address: '示例地址' }, { id: 'bad', name: '非法坐标', location: '999,999' }] });
    expect(places).toHaveLength(1);
    const source = { ...page('https://www.amap.com/'), places };
    expect(resolvePlace('测试景点', [source])?.id).toBe('1');
    expect(resolvePlace('测试景点', [{ ...source, places: [...places, { ...places[0], id: '2' }] }])).toBeUndefined();
    const trip = demoTrip(), item = trip.plan.days[0].items[0]; trip.plan.days[0].items = [{ ...item, location: '测试景点' }, { ...item, location: '测试景点' }]; trip.sources = [source];
    expect(dayRouteStops(trip, 0)).toHaveLength(1); expect(dayRouteStops(trip, 0)[0].items).toHaveLength(2);
    expect(mapCoordinates(places[0])).toEqual([116.4, 39.9]);
  });
});
