import { mkdir, mkdtemp, rm, rmdir } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ViteDevServer } from 'vite';
import { expect, it, vi } from 'vitest';
import { previewBridge } from '../../server/preview-bridge';
import { loadTrips, saveTrip } from '../platform/bridge';
import { reconcileBookingCosts } from './booking-ledger';
import { bookingRows } from './booking-workbench';
import { budgetOverview } from './budget-limits';
import { demoTrip } from './demo';
import { tripMarkdown } from './export';
import { hotelAdoptionProjection, hotelCandidates, selectHotelCandidate } from './hotels';
import { segmentLodgingLedger, staySegmentKey } from './lodging';
import { nightCoverage } from './night-coverage';
import { overnightTransportNights } from './plan-consistency';
import { prepareTripWrite } from './planning-submission';
import { scheduleRouteLegs } from './route-timing';
import { parseSavedTrip } from './storage';
import { TripCommits } from './trip-commits';
import { bookingOptionSchema, type SavedTrip } from './types';
import { sixDayTrip } from './test-fixtures/six-day-trip';
import { checkPlan, estimatedTotal } from './validation';

function isolatedPreview(directory: string) {
  type Middleware = (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  let handle: Middleware | undefined;
  const plugin = previewBridge({ directory, offline: true });
  if (typeof plugin.configureServer !== 'function') throw new Error('缺少预览桥接');
  plugin.configureServer({
    config: { server: { port: 1420 } },
    middlewares: { use: (_path: string, callback: Middleware) => { handle = callback; } },
  } as unknown as ViteDevServer);
  if (!handle) throw new Error('缺少预览请求处理函数');
  const middleware = handle;
  return vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toMatch(/^\/__bridge\/(?:save_trip|load_trips)$/);
    const request = Object.assign(Readable.from([Buffer.from(String(init.body))]), {
      method: 'POST', url: url.slice('/__bridge'.length), headers: { host: '127.0.0.1:1420', 'content-type': 'application/json' },
    });
    let body = '';
    const response = { statusCode: 200, setHeader() {}, end(value: string) { body = value; } };
    await middleware(request as unknown as IncomingMessage, response as unknown as ServerResponse);
    return new Response(body, { status: response.statusCode });
  });
}

it('J02/F04/J05 六日两城保留已订夜车和会议，第二段房型换价 ¥80 并按正式流程重开', async () => {
  const { trip, dates, first, second, trainId } = sixDayTrip();
  const initialLedger = segmentLodgingLedger(trip.plan, trip.draft);
  expect(initialLedger.items.map(({ unitPrice, quantity }) => [unitPrice, quantity])).toEqual([[270, 4], [310, 4]]);
  expect(initialLedger.amount).toBe(2320);
  expect(checkPlan(trip.plan, trip.draft).filter(check => check.severity === 'error')).toEqual([]);
  expect(overnightTransportNights(trip.plan)).toEqual([dates[4]]);
  expect(nightCoverage(trip.plan, trip.draft).map(night => [night.date, night.kind, night.bookingId])).toEqual(
    dates.slice(0, -1).map((date, index) => [date, index < 4 ? 'hotel' : 'transport', index < 2 ? first.id : index < 4 ? second.id : trainId]),
  );

  const segmentKey = staySegmentKey(trip.plan.stay.segments![1]);
  const candidate = hotelCandidates(trip, segmentKey).find(item => item.booking.id === second.id && item.optionIndex === 1)!;
  expect(candidate.total).toBe(1160);
  const projection = hotelAdoptionProjection(trip, candidate);
  expect(projection).toMatchObject({ total: estimatedTotal(trip.plan) - 80, incomplete: true });
  const previewRoot = join(process.cwd(), '.local');
  await mkdir(previewRoot, { recursive: true });
  const directory = await mkdtemp(join(previewRoot, 'shitu-multicity-'));
  try {
    const firstBridge = isolatedPreview(directory);
    vi.stubGlobal('fetch', firstBridge);
    let stored: SavedTrip | undefined = await saveTrip(trip);
    const commits = new TripCommits(id => stored?.id === id ? stored : undefined, saveTrip, saved => { stored = saved; });
    const saved = await commits.update(trip, current => prepareTripWrite(selectHotelCandidate(current, second.id, 1, trip.updatedAt, segmentKey)));
    expect(saved.localChange?.affectedDays).toEqual(dates.slice(2, 4));
    expect(saved.localChange?.pending).toEqual([]);
    expect(saved.routeNeedsReview).toBe(trip.routeNeedsReview);
    expect(firstBridge.mock.calls.map(([url]) => url)).toEqual(['/__bridge/save_trip', '/__bridge/save_trip']);
    const reopenedBridge = isolatedPreview(directory);
    vi.stubGlobal('fetch', reopenedBridge);
    const records = await loadTrips();
    expect(records).toHaveLength(1);
    const reopened = parseSavedTrip(records[0]);
    expect(reopened.updatedAt).toBe(saved.updatedAt);
    expect(reopenedBridge.mock.calls.map(([url]) => url)).toEqual(['/__bridge/load_trips']);

    expect(reopened.plan.stay.segments?.map(segment => [segment.bookingId, segment.optionIndex])).toEqual([[first.id, 0], [second.id, 1]]);
    expect(reopened.plan.nightAssignments).toEqual(trip.plan.nightAssignments);
    expect(segmentLodgingLedger(reopened.plan, reopened.draft).amount).toBe(2240);
    expect(reopened.plan.budget.find(row => row.category === '住宿')?.amount).toBe(2240);
    expect(reopened.plan.days.flatMap(day => day.items.filter(item => item.category === 'hotel').map(item => item.cost))).toEqual([540, 540, 580, 580]);
    expect(estimatedTotal(reopened.plan)).toBe(projection?.total);
    expect(budgetOverview(reopened.plan, reopened.draft)).toMatchObject({ hard: true, amount: 3190, unknownCosts: 1 });
    expect(reopened.plan.budget.filter(row => row.category !== '住宿')).toEqual(trip.plan.budget.filter(row => row.category !== '住宿'));
    expect(reopened.bookedIds).toEqual([trainId]);
    for (const id of [first.id, trainId, 'foreign-ticket']) {
      expect(reopened.plan.bookings.find(booking => booking.id === id)).toEqual(trip.plan.bookings.find(booking => booking.id === id));
    }
    expect(reopened.plan.budget.find(row => row.category === '往返大交通')?.items).toMatchObject([{ costId: 'night-train-cost', unitPrice: 150, quantity: 3 }]);
    expect(reopened.sources.find(source => source.id === 'foreign-source')?.content).toContain('MOP$80');
    expect(bookingRows(reopened).find(row => row.key === trainId)).toMatchObject({ booked: true, amount: 450 });
    expect(reopened.plan.days.filter((_, index) => ![2, 3].includes(index))).toEqual(trip.plan.days.filter((_, index) => ![2, 3].includes(index)));
    expect(reopened.draft.fixedCommitments).toEqual(trip.draft.fixedCommitments);
    expect(reopened.directions).toEqual(trip.directions);
    expect(scheduleRouteLegs(reopened, 1)).toContainEqual(expect.objectContaining({ status: 'ready', required: 15 }));
    expect(checkPlan(reopened.plan, reopened.draft).filter(check => check.severity === 'error')).toEqual([]);
    const markdown = tripMarkdown(reopened);
    expect(markdown).toContain('住宿：¥2240');
    expect(markdown).toContain(`- ${dates[4]} · 在途过夜 · K372 苏州站至上海站夜车`);
    expect(markdown).not.toContain(`- ${dates[5]} · 在途过夜`);
  } finally {
    vi.unstubAllGlobals();
    await rm(join(directory, 'preview.json'), { force: true });
    await rm(join(directory, 'preview.json.tmp'), { force: true });
    await rmdir(directory);
  }
});

it('同一跨夜班次换成另一预订或航班时，原交通中过夜归属无效', () => {
  const { trip, dates, second } = sixDayTrip();
  trip.plan.days[5].items[0].bookingId = second.id;
  expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({
    severity: 'error', code: 'night_transport_mismatch', scope: dates[4],
  }));
  trip.plan.days[5].items[0].bookingId = trip.plan.days[4].items[0].bookingId;
  for (const [index, service] of ['CA1234', 'CA4321'].entries()) {
    const item = trip.plan.days[index + 4].items[0];
    Object.assign(item, { title: `${service} 夜航`, transport: '航班' });
  }
  expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({
    severity: 'error', code: 'night_transport_mismatch', scope: dates[4],
  }));
});

it('酒店总晚数正确时，酒店和夜车仍不能占同一晚', () => {
  const { trip, dates, second } = sixDayTrip();
  const segment = trip.plan.stay.segments![1];
  Object.assign(segment, { checkIn: dates[3], checkOut: dates[5] });
  trip.plan.nightAssignments![4] = { date: dates[4], city: segment.city, kind: 'hotel', bookingId: second.id, note: '' };
  const checks = checkPlan(trip.plan, trip.draft);
  expect(checks).toContainEqual(expect.objectContaining({
    severity: 'error', code: 'night_transport_overlap', scope: dates[4],
  }));
  expect(checks).not.toContainEqual(expect.objectContaining({ message: expect.stringContaining('酒店最多') }));
  expect(tripMarkdown(trip)).toContain(`${dates[4]} · 酒店住宿 · 苏州 · 苏州城景酒店 · 需核对`);
});

it('夜车出发前的晚间客房活动需要核对，寄存行李不占住宿夜', () => {
  const { trip, dates } = sixDayTrip();
  const hotel = trip.plan.days[3].items.find(item => item.category === 'hotel')!;
  const evening = { ...hotel, start: '18:00', end: '19:00' };
  trip.plan.days[4].items.unshift(evening);
  expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({
    code: 'night_transport_overlap', scope: dates[4], severity: 'error',
  }));
  evening.title = '寄存行李';
  expect(checkPlan(trip.plan, trip.draft)).not.toContainEqual(expect.objectContaining({ code: 'night_transport_overlap' }));
});

function itemizedBooking() {
  const trip = demoTrip();
  const booking = trip.plan.bookings.find(item => item.category === 'ticket')!;
  const fee = { label: '取票服务费', costId: 'saved-service-fee', unitPrice: 25, quantity: 1 };
  booking.options = [bookingOptionSchema.parse({
    name: '预约成人票', selected: true, price: 100, priceType: 'estimate', priceBasis: 'person',
    costId: 'saved-adult-ticket', extras: [fee],
  })];
  trip.draft.travelers = 4;
  trip.bookedIds = [booking.id];
  trip.plan.bookings = [booking];
  trip.plan.budget = [{ category: '门票', amount: 325, note: '', items: [
    { label: '预约成人票', costId: 'saved-adult-ticket', unitPrice: 100, quantity: 3 }, fee,
  ] }];
  return { trip, booking };
}

it('显式票款和附加费编号各记一次，保留已经购买的数量', () => {
  const { trip, booking } = itemizedBooking();
  for (let pass = 0; pass < 2; pass++) {
    expect(reconcileBookingCosts(trip.plan, trip.sources, trip.draft, trip.bookedIds)).toEqual([]);
  }
  expect(trip.plan.budget[0].items?.map(line => [line.costId, line.quantity])).toEqual([['saved-adult-ticket', 3], ['saved-service-fee', 1]]);
  expect(bookingRows(trip).find(row => row.key === booking.id)?.amount).toBe(325);
});

it.each(['另一票种', '附加费', '两条不同预算明细'])('保留原账并提示待核，费用编号冲突来自%s', conflict => {
  const { trip, booking } = itemizedBooking();
  const option = booking.options[0];
  if (conflict === '另一票种') {
    booking.options.push(bookingOptionSchema.parse({ name: '预约学生票', price: 50, priceType: 'estimate', priceBasis: 'person', costId: option.costId }));
  } else if (conflict === '附加费') {
    option.extras![0].costId = option.costId;
  } else {
    trip.plan.budget[0].items?.push({ label: '另一笔历史扣款', costId: option.costId, unitPrice: 30, quantity: 1 });
  }
  const original = structuredClone(trip.plan.budget[0].items);
  const warnings = reconcileBookingCosts(trip.plan, trip.sources, trip.draft, trip.bookedIds);
  expect(warnings.map(check => check.code)).toEqual(['booking_cost_ambiguous']);
  expect(trip.plan.budget[0].items).toEqual(original);
});
