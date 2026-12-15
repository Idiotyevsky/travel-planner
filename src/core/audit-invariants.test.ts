import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { BudgetController } from './budget';
import { checkPlan, parsePlan } from './validation';
import { applyHotelPriceUpdate, hotelQuery, hotelQueryUrl, refreshHotelAssurances, verifiedHotelAssurance, actualStayWindows, hotelRoomPriceIssue } from './hotel-quotes';
import { hotelCandidates, hotelCtripUrl } from './hotels';
import { normalizeSegmentSelections, segmentLodgingLedger, staySegmentKey } from './lodging';
import { unfinishedResearch, researchTasks } from './planning-tasks';
import { runToolAgent } from './agent-harness';
import { savedTripSchema } from './storage';
import type { SavedTrip, Source } from './types';

// Review-only counterexamples: no provider, browser, account or user data calls.
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

function lodgingTrip() {
  const trip = demoTrip();
  trip.draft.origin = '杭州'; trip.draft.destination = '杭州'; trip.draft.waypoints = []; trip.draft.travelers = 1; trip.draft.roomCount = 1; trip.draft.mustVisit = '';
  const hotel = trip.plan.bookings.find(b => b.category === 'hotel')!;
  hotel.title = '杭州测试酒店'; hotel.city = '杭州'; hotel.id = 'hotel-a'; hotel.url = 'https://hotels.ctrip.com/hotels/123.html';
  hotel.sourceIds = []; hotel.options = [{ ...hotel.options[0], name: '大床房', price: 100, priceType: 'estimate', priceBasis: 'room_night', selected: true, url: hotel.url, sourceIds: [], extras: [] }];
  trip.plan.bookings = [hotel]; trip.sources = []; trip.bookedIds = []; trip.plan.stay.nights = 2;
  trip.plan.stay.segments = [
    { checkIn: trip.plan.days[0].date, checkOut: trip.plan.days[1].date, city: '杭州', bookingId: hotel.id, optionIndex: 0 },
    { checkIn: trip.plan.days[1].date, checkOut: trip.plan.days[2].date, city: '杭州', bookingId: hotel.id, optionIndex: 0 },
  ];
  return trip;
}
function quoteSource(trip: SavedTrip, windowIndex: number, price: number, tax = '已含税费') {
  const window = actualStayWindows(trip)[windowIndex], key = 'hotel-a:0', query = hotelQuery(trip, key, window);
  const quote = `大床房 每晚 ¥${price}`, taxQuote = `大床房 ${tax}`;
  const source: Source = { id: `quote-${windowIndex}`, title: '杭州测试酒店', url: hotelQueryUrl(query), content: `${quote}\n${taxQuote}`, excerpt: quote, queriedAt: new Date().toISOString(), kind: 'web', state: 'read', hotelContext: { requested: query, observed: { ...query }, matched: true } };
  trip.sources.push(source);
  return { key, sourceId: source.id, quote, price, kind: 'trip_quote' as const, basis: 'room_night' as const, taxQuote, cancellationQuote: '', estimateReason: '' };
}

it('A1 已订的不同城市各一晚应只预留100+200=300，而非每家乘全程两晚', () => {
  const trip = lodgingTrip(), a = trip.plan.bookings[0], b = structuredClone(a);
  b.id = 'hotel-b'; b.title = '上海测试酒店'; b.city = '上海'; b.options[0].price = 200;
  trip.plan.bookings.push(b); trip.plan.stay.segments![1].city = '上海'; trip.plan.stay.segments![1].bookingId = b.id;
  normalizeSegmentSelections(trip.plan); trip.bookedIds = [a.id, b.id];
  const controller = new BudgetController(trip.draft); controller.reserveBooked(trip);
  expect(controller.strategy.allocations.find(a => a.category === 'lodging')!.selected).toBe(300);
});

it('A2 不含税的原文不能通过指定日期含税报价核验', () => {
  const trip = lodgingTrip(), update = quoteSource(trip, 0, 100, '不含税费，税费另收');
  expect(() => applyHotelPriceUpdate(trip, update)).toThrow();
});

it('A3 同房型两段实际报价应各自保留100与200，合计300', () => {
  const trip = lodgingTrip();
  applyHotelPriceUpdate(trip, quoteSource(trip, 0, 100));
  applyHotelPriceUpdate(trip, quoteSource(trip, 1, 200));
  expect(segmentLodgingLedger(trip.plan, trip.draft).amount).toBe(300);
});

it('A4 只核实第一住宿段，第二段不能展示指定日期报价保证', () => {
  const trip = lodgingTrip(); applyHotelPriceUpdate(trip, quoteSource(trip, 0, 100));
  refreshHotelAssurances(trip.plan, trip.sources, trip.draft);
  const second = hotelCandidates(trip, staySegmentKey(trip.plan.stay.segments![1]))[0];
  expect(second.option.priceScope).not.toBe('trip_quote');
});

it('A5 第二段酒店预订入口必须带第二段入住日期', () => {
  const trip = lodgingTrip(); applyHotelPriceUpdate(trip, quoteSource(trip, 0, 100));
  const second = hotelCandidates(trip, staySegmentKey(trip.plan.stay.segments![1]))[0];
  expect(new URL(hotelCtripUrl(second, trip)!).searchParams.get('checkin')).toBe(trip.plan.stay.segments![1].checkIn);
});

it('A6 全程两晚总价不能被接纳为每间每晚单价', () => {
  const source: Source = { id: 'S1', title: '测试酒店', url: 'https://hotels.ctrip.com/hotels/123.html', content: '大床房 共2晚 总价¥400', excerpt: '', kind: 'web', state: 'read', queriedAt: new Date().toISOString() };
  expect(hotelRoomPriceIssue('大床房', source, source.content!, 400, 'room_night')).toBeDefined();
});

it('A7 重复预订编号修复后仍必须唯一', () => {
  const trip = lodgingTrip(); const a = trip.plan.bookings[0]; a.id = 'booking-2';
  trip.plan.bookings.push(structuredClone(a));
  const parsed = parsePlan(JSON.stringify(trip.plan), new Set());
  expect(new Set(parsed.bookings.map(b => b.id)).size).toBe(parsed.bookings.length);
});

it('A8 空洞的跨夜计划应识别缺少住宿或交通中过夜安排', () => {
  const trip = lodgingTrip(); trip.plan.stay.nights = 0; trip.plan.stay.segments = []; trip.plan.bookings = [];
  trip.draft.origin = '南京'; trip.draft.destination = '杭州'; trip.draft.notes = '从南京出发，在杭州连续游玩三天，需要安排每天的住宿，不住亲友家。';
  trip.plan.days = trip.plan.days.map(day => ({ date: day.date, city: '杭州', theme: '游玩', items: [{ start: '10:00', end: '11:00', title: '公园游览', category: 'sight', description: '', location: '杭州公园', transport: '步行', cost: 0, sourceIds: [] }] }));
  expect(checkPlan(trip.plan, trip.draft).some(c => c.severity === 'error' && /住宿|过夜/.test(c.message))).toBe(true);
});

it('A9 缺乏具体景区事实的城市网页不能完成景区票务调查验收', () => {
  const trip = lodgingTrip(); trip.draft.includeTransport = false;
  const tasks = researchTasks(trip.draft, 0, { searchEnabled: true, hasAmapKey: false });
  const source: Source = { id: 'S1', title: '杭州城市介绍', url: 'https://example.com/a', content: '杭州是一座美丽的城市。', excerpt: '', state: 'read', kind: 'web', queriedAt: new Date().toISOString() };
  expect(unfinishedResearch(tasks, [source], new Map([['S1','ticket']]), trip.draft)).toContain('ticket:杭州');
});

it('A10 有未完成验收任务时不能只凭模型纯文字将调查标为completed', async () => {
  request.mockResolvedValueOnce({ choices: [{ finish_reason: 'stop', message: { content: '调查完成。' } }] });
  const state = await runToolAgent({ settings: { model: 'test', hasKey: true, searchEnabled: true, hasAmapKey: false }, signal: new AbortController().signal, tools: [], messages: [{ role: 'user', content: '查询' }], remaining: () => ['pending-ticket-facts'], execute: async () => ({}), finishPolicy: 'text' });
  expect(state.status).not.toBe('completed');
});

it('C1 阳性对照：有匹配日期与含税原文的报价仍应通过', () => {
  const trip = lodgingTrip(); applyHotelPriceUpdate(trip, quoteSource(trip, 0, 100));
  expect(verifiedHotelAssurance(trip.plan.bookings[0], trip.plan.bookings[0].options[0], trip.sources, trip.draft, actualStayWindows(trip))).toBe(true);
});

it('C2 阳性对照：合成样本满足当前持久化schema', () => {
  expect(savedTripSchema.safeParse(lodgingTrip()).success).toBe(true);
});
