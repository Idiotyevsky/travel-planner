import { beforeEach, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { demoTrip } from './demo';
import { generateTrip, verifyBookingEvidence } from './agent';
import { hotelCandidates, hotelAdoptionProjection, selectHotelCandidate, hotelForDate, hotelCancellationText, hotelStayScopeText } from './hotels';
import { normalizeSegmentSelections, segmentLodgingLedger, staySegmentKey } from './lodging';
import { actualStayWindows, applyHotelPriceUpdate, hotelQuery, hotelQueryUrl } from './hotel-quotes';
import { dayRouteStops, resolvePlace, placeLookupKey } from './route-map';
import { scopedPlaceName } from './place-identity';
import { comparisonPlaceNames } from './map-plan';
import { tripMarkdown } from './export';
import { parseSavedTrip } from './storage';
import { mergeMediaSources } from './media';
import { checkPlan, estimatedTotal } from './validation';
import { cancellationKind } from './price-evidence';
import { BudgetController } from './budget';
import { adjustmentCommitIssues } from './adjustment-transaction';
import type { Settings, Source } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
beforeEach(() => request.mockReset());
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true };
const signal = () => new AbortController().signal;
function multistay() {
  const trip = demoTrip(), [a, b, alternate] = trip.plan.bookings.filter(booking => booking.category === 'hotel');
  trip.draft.waypoints = ['杭州']; trip.draft.destination = '上海'; trip.plan.stay.nights = 2;
  a.city = '杭州'; a.title = '杭州甲酒店'; a.options[0].price = 100;
  b.city = '上海'; b.title = '上海乙酒店'; b.options[0].price = 200;
  alternate.city = '杭州'; alternate.title = '杭州丙酒店'; alternate.options[0].price = 120;
  trip.plan.stay.segments = [
    { checkIn: trip.plan.days[0].date, checkOut: trip.plan.days[1].date, city: '杭州', bookingId: a.id, optionIndex: 0 },
    { checkIn: trip.plan.days[1].date, checkOut: trip.plan.days[2].date, city: '上海', bookingId: b.id, optionIndex: 0 },
  ];
  normalizeSegmentSelections(trip.plan);
  for (const [index, booking] of [a, b].entries()) trip.plan.days[index] = { ...trip.plan.days[index], city: booking.city, items: [{ start: '19:00', end: '20:00', title: `入住${booking.title}`, category: 'hotel', description: '原住宿说明', location: booking.title, transport: '原接驳说明', cost: booking.options[0].price, sourceIds: [] }] };
  trip.plan.budget = trip.plan.budget.filter(row => row.category !== '住宿'); trip.plan.budget.push({ category: '住宿', ...segmentLodgingLedger(trip.plan, trip.draft), note: '分段住宿' });
  if (process.env.SHITU_QA_0325 === '1') {
    const ui = structuredClone(trip); ui.id = 'qa-system-0325'; ui.plan.title = '验收样本 · 分段住宿与费用'; ui.sources = []; ui.plan.bookings.forEach(booking => { booking.imageRefs = []; booking.options.forEach(option => { option.imageRefs = []; }); });
    writeFileSync('artifacts/system-0325-ui.json', JSON.stringify(ui, null, 2));
  }
  return { trip, a, b, alternate, key: staySegmentKey(trip.plan.stay.segments[0]) };
}

it('分段换酒店：预览等于提交，另一城市的完整活动、选择与费用保留', () => {
  const { trip, b, alternate, key } = multistay(), originalDay = structuredClone(trip.plan.days[1]);
  const candidate = hotelCandidates(trip, key).find(candidate => candidate.booking.id === alternate.id)!;
  const projected = hotelAdoptionProjection(trip, candidate)!;
  expect(hotelStayScopeText(trip, candidate)).toContain('1间×1晚');
  const next = selectHotelCandidate(trip, alternate.id, 0, trip.updatedAt, key);
  expect(next.plan.budget.find(row => row.category === '住宿')!.amount).toBe(320);
  expect(estimatedTotal(next.plan)).toBe(projected.total); expect(next.plan.days[1]).toEqual(originalDay);
  expect(hotelForDate(next, next.plan.days[1].date)?.booking.id).toBe(b.id);
  expect(next.localChange!.affectedDays).toEqual([trip.plan.days[0].date]); expect(request).not.toHaveBeenCalled();
  expect(comparisonPlaceNames(next, key)).toContain('杭州丙酒店'); expect(comparisonPlaceNames(next, key)).not.toContain('上海乙酒店');
  const lodgingExport = tripMarkdown(next).split('## 住宿建议')[1].split('## 预订清单')[0];
  expect(lodgingExport).toContain('杭州丙酒店'); expect(lodgingExport).toContain('上海乙酒店'); expect(lodgingExport).toContain('¥120/间/晚'); expect(lodgingExport).toContain('¥200/间/晚'); expect(tripMarkdown(next)).toContain('住宿：¥320');
});

it('一个城市的已订住宿不阻止更换另一个城市，但同一住宿段的已订选择不能被替换', () => {
  const { trip, b, alternate, key } = multistay(); trip.bookedIds = [b.id];
  const next = selectHotelCandidate(trip, alternate.id, 0, trip.updatedAt, key);
  expect(next.plan.bookings.find(booking => booking.id === b.id)).toEqual(b);
  trip.bookedIds.push(trip.plan.stay.segments![0].bookingId!);
  expect(() => selectHotelCandidate(trip, alternate.id, 0, trip.updatedAt, key)).toThrow('已预订');
});

it('回到同一城市时，只更换指定住宿日期段，其他日期段同一酒店仍保留', () => {
  const { trip, a, alternate, key } = multistay();
  trip.plan.stay.segments![1].city = '杭州'; trip.plan.stay.segments![1].bookingId = a.id;
  const next = selectHotelCandidate(trip, alternate.id, 0, trip.updatedAt, key);
  expect(next.plan.stay.segments!.map(segment => segment.bookingId)).toEqual([alternate.id, a.id]);
  expect(next.plan.budget.find(row => row.category === '住宿')!.amount).toBe(220);
  expect(hotelCandidates(next, key).find(candidate => candidate.booking.id === a.id)!.selected).toBe(false);
});

it('未定价住宿段保持未知，已知的另一段仍进入小计和换酒店预览', () => {
  const { trip, b, alternate, key } = multistay(); b.options[0].price = null;
  const candidate = hotelCandidates(trip, key).find(candidate => candidate.booking.id === alternate.id)!;
  const preview = hotelAdoptionProjection(trip, candidate)!;
  const next = selectHotelCandidate(trip, alternate.id, 0, trip.updatedAt, key), row = next.plan.budget.find(row => row.category === '住宿')!;
  expect(row.amount).toBeNull(); expect(row.items![0].unitPrice).toBe(120); expect(row.unpricedItems).toHaveLength(1);
  expect(preview.incomplete).toBe(true); expect(preview.total).toBe(estimatedTotal(next.plan));
});

it('退房日同时是下一站入住日时，退房与入住分别绑定对应酒店', () => {
  const { trip, a, b } = multistay(), date = trip.plan.days[1].date;
  expect(hotelForDate(trip, date, true)!.booking.id).toBe(a.id);
  expect(hotelForDate(trip, date)!.booking.id).toBe(b.id);
});

it('同一酒店分两段入住时，每段附加费分别进入活动费用与住宿账本', () => {
  const { trip, a } = multistay();
  trip.plan.stay.segments![1].bookingId = a.id;
  trip.plan.stay.segments![1].city = a.city!;
  a.options[0].extras = [{ label: '每次入住清洁费', unitPrice: 20, quantity: 1 }];
  new BudgetController(trip.draft).bindLodging(trip.plan);
  const ledger = segmentLodgingLedger(trip.plan, trip.draft);
  expect(ledger.amount).toBe(240);
  expect(trip.plan.days.slice(0, 2).map(day => day.items[0].cost)).toEqual([120, 120]);
});

it('分段住宿预期按各段实际间夜和附加费检查，不能用全程晚数摊薄超支', () => {
  const { trip, a } = multistay(); trip.draft.hotelNightlyBudget = 100;
  a.options[0].extras = [{ label: '清洁费', unitPrice: 50, quantity: 1 }];
  const messages = checkPlan(trip.plan, trip.draft).map(check => check.message);
  expect(messages.some(message => message.includes(a.title) && message.includes('¥150/间/晚') && message.includes('差额 ¥50'))).toBe(true);
  trip.plan.stay.segments![0].bookingId = '不存在的酒店';
  expect(checkPlan(trip.plan, trip.draft).some(check => check.severity === 'error' && check.message.includes('引用'))).toBe(true);
});

it('取消保证区分否定语句和真正的免费取消窗口', () => {
  for (const text of ['入住18:00后不可免费取消', '不支持免费取消，18:00前仅支持改期', '18:00前无法免费取消']) expect(cancellationKind(text)).not.toBe('free');
  expect(cancellationKind('入住当天18:00前免费取消，之后不可取消')).toBe('free');
  expect(cancellationKind('不可取消，不予退款')).toBe('non_refundable');
});

it('跨城同名地点采用各自已有坐标；城市限定身份与原日程分离', () => {
  const trip = demoTrip(), original = structuredClone(trip.plan);
  for (const [index, city] of ['成都', '上海'].entries()) trip.plan.days[index] = { ...trip.plan.days[index], city, items: [{ ...trip.plan.days[index].items[0], category: 'sight', location: '人民公园', title: '游览人民公园' }] };
  const places = ['成都', '上海'].map((city, index) => ({ id: city, city, name: '人民公园', address: '', longitude: 104 + index * 17, latitude: 30, provider: 'amap' as const, coordinateSystem: 'gcj02' as const }));
  trip.placeLookups = { [placeLookupKey('人民公园')]: { checkedAt: new Date().toISOString(), candidates: places, selectedId: '成都', queryCity: '成都', selection: 'manual' } };
  expect(dayRouteStops(trip, 0)[0].name).toBe('成都 · 人民公园'); expect(dayRouteStops(trip, 1)[0].place?.id).toBe('上海');
  expect(scopedPlaceName(trip, '上海人民公园', '上海')).toBe('上海人民公园');
  expect(resolvePlace('上海 · 人民公园', [], trip.placeLookups, 'sight', '上海')?.id).toBe('上海');
  expect(trip.plan.days[0].items[0].location).toBe('人民公园'); expect(original.title).toBe(trip.plan.title);
});

it('补照片不能把新正文搭配旧报价的已核实页面条件', () => {
  const url = 'https://hotels.ctrip.com/hotels/111.html', stamp = new Date().toISOString();
  const original: Source = { id: 'S1', url, title: '酒店', kind: 'web', state: 'read', queriedAt: stamp, excerpt: '', content: '双床房 ¥100', hotelContext: { requested: { propertyId: '111', checkIn: '2027-01-01', checkOut: '2027-01-02', adults: 1, rooms: 1 }, observed: {}, matched: false } };
  const merged = mergeMediaSources([original], [{ id: '', url, title: '酒店', kind: 'web', state: 'read', queriedAt: stamp, excerpt: '', content: '双床房 ¥900', images: [] }]);
  expect(merged[0]).toEqual(original); expect(merged[1].hotelContext).toBeUndefined(); expect(merged[1].id).not.toBe('S1');
});

it('合法含税房型报价经过工具写入、主规划校验、存档重开仍保持同等保证，过期后保留金额并降级', () => {
  const { trip, a } = multistay(); a.url = a.options[0].url = 'https://hotels.ctrip.com/hotels/111.html'; a.options[0].sourceIds = ['S1'];
  const priceQuote = `${a.options[0].name} 每间每晚 ¥100，已含税费和服务费`, cancel = `${a.options[0].name} 入住当天18:00前免费取消`;
  const query = hotelQuery(trip, `${a.id}:0`, actualStayWindows(trip)[0]);
  trip.sources = [{ id: 'S1', url: hotelQueryUrl(query), title: a.title, kind: 'web', state: 'read', content: `${priceQuote}\n${cancel}`, excerpt: '', queriedAt: new Date().toISOString(), hotelContext: { requested: query, observed: query, matched: true } }];
  applyHotelPriceUpdate(trip, { key: `${a.id}:0`, sourceId: 'S1', quote: priceQuote, price: 100, kind: 'trip_quote', basis: 'room_night', taxQuote: priceQuote, cancellationQuote: cancel });
  verifyBookingEvidence(trip.plan, trip.sources, new Set([a.url, trip.sources[0].url]), trip.draft);
  const loaded = parseSavedTrip(trip), room = loaded.plan.bookings.find(booking => booking.id === a.id)!.options[0];
  expect(room.priceScope).toBe('trip_quote'); expect(hotelCancellationText(room)).toBe('可免费取消');
  vi.useFakeTimers(); try { vi.setSystemTime(Date.now() + 3 * 3600000); const old = parseSavedTrip(loaded).plan.bookings.find(booking => booking.id === a.id)!.options[0]; expect(old.price).toBe(100); expect(old.priceScope).not.toBe('trip_quote'); expect(hotelCancellationText(old)).not.toBe('可免费取消'); } finally { vi.useRealTimers(); }
});

function ticketFixture() {
  const trip = demoTrip(), ticket = trip.plan.bookings.find(booking => booking.category === 'ticket')!;
  ticket.url = 'https://official.example.com/tickets'; ticket.title = '测试景区门票'; ticket.sourceIds = ['T1'];
  ticket.options = [structuredClone(trip.plan.bookings.find(booking => booking.category === 'hotel')!.options[0])];
  ticket.options[0].name = '成人票'; ticket.options[0].price = 50; ticket.options[0].priceBasis = 'person'; ticket.options[0].url = ticket.url;
  trip.sources = [{ id: 'T1', url: ticket.url, title: ticket.title, kind: 'web', state: 'read', queriedAt: new Date().toISOString(), excerpt: '', content: '测试景区成人票未使用可在游览日前一天18:00前申请免费退票。' }];
  const update = { bookingId: ticket.id, optionIndex: 0, sourceId: 'T1', quote: trip.sources[0].content!, kind: 'cancellation' };
  const completion = (updates: unknown[]) => ({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'submit', type: 'function', function: { name: 'submit_booking_rules', arguments: JSON.stringify({ updates, gaps: [] }) } }] } }] });
  return { trip, ticket, update, completion };
}
it('补查门票规则通过独立工具提交，不重排任何日程、住宿、票种或账本', async () => {
  const { trip, ticket, update, completion } = ticketFixture(), before = structuredClone(trip);
  request.mockResolvedValue(completion([update]));
  const next = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'booking_evidence', category: 'ticket', instruction: '补查退改规则' });
  expect(request).toHaveBeenCalledTimes(1); expect(request.mock.calls[0][0]).toBe('chat');
  expect(next.plan.days).toEqual(before.plan.days); expect(next.plan.budget).toEqual(before.plan.budget); expect(next.plan.stay).toEqual(before.plan.stay);
  expect(next.plan.bookings.find(booking => booking.id === ticket.id)!.options[0].price).toBe(50);
  expect(next.lastAdjustment).toMatchObject({ operation: 'booking_evidence', status: 'applied', disposition: 'committed' });
  expect(parseSavedTrip(next).plan.bookings.find(booking => booking.id === ticket.id)!.ruleObservations).toHaveLength(1);
  const bad = structuredClone(next); bad.plan.days[0].items[0].title = '未经授权的重排'; expect(adjustmentCommitIssues(trip, bad)).toContain('规则补查越界改写了需求、票种、班次、金额或行程');
});

it('只查到退改原文时保留已查成果，并如实列出预约、票种适用条件缺口', async () => {
  const { trip, update, completion } = ticketFixture(); request.mockResolvedValue(completion([update]));
  const next = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'booking_evidence', category: 'ticket', instruction: '补查预约、退改和适用条件' });
  expect(next.lastAdjustment).toMatchObject({ status: 'partial', disposition: 'committed' }); expect(next.lastAdjustment!.issues.join()).toMatch(/预约/); expect(next.lastAdjustment!.issues.join()).toMatch(/适用/);
});

it('补规则时混入改价字段会拒绝整批提案，失败回执不能被包装为已提交', async () => {
  const { trip, update, completion } = ticketFixture(); request.mockResolvedValue(completion([{ ...update, price: 1 }]));
  const next = await generateTrip(trip.draft, settings, signal(), () => {}, trip, { operation: 'booking_evidence', category: 'ticket', instruction: '补查退改规则' });
  expect(next.plan).toEqual(trip.plan); expect(next.lastAdjustment!.disposition).toBe('rejected');
});
