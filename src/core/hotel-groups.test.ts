import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingOptionSchema, type Source } from './types';
import { hotelCandidates, hotelGroups, hotelCtripUrl, hotelPropertyName, selectHotelCandidate, selectedHotel } from './hotels';
import { hotelMediaTarget } from './media';
import { hotelMapName } from './map-targets';
import { hotelComparisonCoverage, hotelResearchCoverage, hotelResearchPolicy } from './hotel-research';
import { researchTasks, unfinishedResearch } from './planning-tasks';
import { ResearchSession } from './research';
import { hotelCoverageTrip } from './test-fixtures/hotel-coverage';
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const url = (id: number, dates = '') => `https://hotels.ctrip.com/hotels/${id}.html${dates}`;

it('同店多房型只算一家，其他入住日期的受限回执不能用来判断当前住宿段', () => {
  const { trip, segmentKey, selected, blockedIds } = hotelCoverageTrip();
  const [previous, current] = trip.plan.stay.segments!;
  const restricted: Source = { id: 'blocked-prior', kind: 'web', state: 'blocked', queriedAt: trip.updatedAt,
    title: '请登录后查看', url: 'https://passport.ctrip.com/login', excerpt: '',
    hotelContext: { requested: { propertyId: blockedIds[0], checkIn: previous.checkIn, checkOut: previous.checkOut, adults: 3, rooms: 2 }, observed: {}, matched: false } };
  const candidates = hotelCandidates(trip, segmentKey);
  const currentCoverage = () => hotelComparisonCoverage(trip.sources, candidates, item => item.booking.id === selected.id, current);
  trip.sources.push(restricted);
  expect(currentCoverage().comparableRooms.size).toBe(2);
  expect(currentCoverage().comparableProperties.size).toBe(1);
  expect(currentCoverage().blockedProperties.size).toBe(0);
  trip.sources.push({ ...structuredClone(restricted), id: 'blocked-current',
    hotelContext: { ...restricted.hotelContext!, requested: { ...restricted.hotelContext!.requested, checkIn: current.checkIn, checkOut: current.checkOut } } });
  expect([...currentCoverage().blockedProperties]).toEqual([`ctrip:${blockedIds[0]}`]);
});
const grouped = () => {
  const trip = demoTrip(), booking = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  trip.plan.bookings = [booking]; booking.title = '大同住宿（青旅床位）'; booking.url = url(101);
  booking.options = ['须尽欢青年旅舍(大同古城火车站店) 男生八人间床位', '千屿绿岛青年旅舍(大同火车站店) 标准双床房', '观我青年旅舍 男生四人间床位'].map((name, index) => bookingOptionSchema.parse({ name, price: [35, 66, 50][index], priceType: 'estimate', priceBasis: 'room_night', selected: index === 0, url: url(101 + index), sourceIds: [`S${index}`] }));
  return trip;
};

it('旧记录把三家酒店放在同一预订下时显示三组，原始ID与选项索引不变', () => {
  const trip = grouped(), before = JSON.stringify(trip), groups = hotelGroups(trip);
  expect(groups.map(group => group.name)).toEqual(['须尽欢青年旅舍(大同古城火车站店)', '千屿绿岛青年旅舍(大同火车站店)', '观我青年旅舍']);
  expect(groups.map(group => group.candidates[0].optionIndex)).toEqual([0, 1, 2]); expect(JSON.stringify(trip)).toBe(before);
  expect(new Set(groups.map(group => hotelMediaTarget(group.candidates[0]).key)).size).toBe(3);
  const next = selectHotelCandidate(trip, trip.plan.bookings[0].id, 1);
  expect(hotelPropertyName(selectedHotel(next)!)).toBe(groups[1].name); expect(hotelMapName(next)).toBe(groups[1].name);
  expect(next.plan.budget.find(row => row.category === '住宿')?.amount).toBe(132); expect(trip.plan.bookings[0].options[0].selected).toBe(true);
});
it('同一家酒店不同房型与日期URL合并，房型不混入其他酒店，来源链接能区分缺失URL的旧候选', () => {
  const trip = grouped(), booking = trip.plan.bookings[0];
  booking.options.push(bookingOptionSchema.parse({ ...booking.options[0], name: '高级大床房', selected: false, url: url(101, '?checkin=2026-11-18&checkout=2026-11-22') }));
  expect(hotelGroups(trip).map(group => group.candidates.length)).toEqual([2, 1, 1]);
  booking.options[1].url = ''; trip.sources = [{ id: 'S1', url: url(102), title: '千屿绿岛', queriedAt: new Date().toISOString(), excerpt: '', kind: 'web', state: 'read' }];
  expect(hotelGroups(trip)).toHaveLength(3);
  const alternative = hotelGroups(trip)[1].candidates[0];
  expect(hotelCtripUrl(alternative, trip)).toBe(url(102)); expect(hotelMediaTarget(alternative, trip).url).toBe(url(102));
});
it('覆盖统计按实际携程酒店ID去重，不把列表页、房型数量或访问受限页当成已读多家', () => {
  const make = (address: string, state: Source['state'] = 'read'): Source => ({ id: address, title: '杭州酒店', url: address, kind: 'web', state, queriedAt: new Date().toISOString(), excerpt: '' });
  const sources = [make(url(1)), make(url(1, '?adult=2')), make(url(2), 'blocked'), make('https://hotels.ctrip.com/hotels/list'), make('https://not-ctrip.example/hotels/3.html')];
  expect(hotelResearchCoverage(sources)).toEqual({ discovered: 2, read: 1 }); expect(hotelResearchPolicy('balanced')).toEqual({ discover: 10, read: 5 });
});
it('调查读过一家酒店不等于住宿比较完成；按额度模式设置深度并保留不足范围', async () => {
  const trip = demoTrip(), settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true, apiPolicy: 'balanced' as const };
  const tasks = researchTasks(trip.draft, 2, settings);
  const make = (index: number): Source => ({ id: `S${index}`, title: '杭州携程酒店', content: '杭州酒店实际正文。大床房每晚¥100，酒店地址：杭州测试路1号。', excerpt: '', url: url(index), kind: 'web', state: 'read', queriedAt: new Date().toISOString() });
  expect(unfinishedResearch(tasks, Array.from({ length: 5 }, (_, i) => ({ ...make(i), content: '杭州是一座美丽的城市' })), new Map(), trip.draft).some(id => id.startsWith('hotel:'))).toBe(true);
  expect(unfinishedResearch(tasks, [make(1)], new Map(), trip.draft).some(id => id.startsWith('hotel:'))).toBe(true);
  expect(unfinishedResearch(tasks, Array.from({ length: 5 }, (_, i) => make(i)), new Map(), trip.draft).some(id => id.startsWith('hotel:'))).toBe(false);
  request.mockReset().mockResolvedValue({ title: '杭州酒店详情', content: '杭州酒店实际正文房型与退改说明', links: [] });
  const research = new ResearchSession(settings, new AbortController().signal, () => {});
  research.sources = Array.from({ length: 3 }, (_, index) => ({ ...make(index), state: 'discovered' as const })); research.sources.forEach(source => research.topics.set(source.id, 'hotel'));
  await research.ensureReadCoverage(3); expect(request).toHaveBeenCalledTimes(3); expect(hotelResearchCoverage(research.sources).read).toBe(3);
});
