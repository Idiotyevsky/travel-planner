/** Regression requirements from the 0.3.24 repository audit.
 * All trips are synthetic; no API calls, real storage writes, or production changes. */
import { describe, expect, it } from 'vitest';
import { demoTrip } from './demo';
import { verifyBookingEvidence } from './agent';
import { mergeMediaSources } from './media';
import { selectHotelCandidate, hotelAdoptionProjection, hotelCandidates } from './hotels';
import { adjustmentCommitIssues } from './adjustment-transaction';
import { dayRouteStops, placeLookupKey } from './route-map';
import { checkPlan, estimatedTotal, tripDates } from './validation';
import { hotelCancellationText } from './hotels';
import { parseSavedTrip } from './storage';
import type { Place, Source } from './types';

function source(url: string, content: string, id = 'S1'): Source {
  return { id, url, title: '测试酒店', content, excerpt: '', kind: 'web', state: 'read', queriedAt: new Date().toISOString() };
}
function quotedTrip(price = 100) {
  const trip = demoTrip();
  const booking = trip.plan.bookings.find(b => b.category === 'hotel')!;
  booking.url = 'https://hotels.ctrip.com/hotels/111.html';
  const option = booking.options[0];
  Object.assign(option, { name: '双床房', price, priceType: 'page', evidence: '双床房 每晚含早 ¥1000', sourceIds: ['S1'], url: booking.url });
  trip.sources = [source(booking.url, option.evidence)];
  return { trip, booking, option };
}

describe('Repository audit: price and evidence boundaries', () => {
  it('R1: 100 yuan must not validate against a 1000 yuan source', () => {
    const { trip, option } = quotedTrip();
    verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(s => s.url)), trip.draft);
    expect(option.priceType).not.toBe('page');
    expect(option.price).toBeNull();
  });

  it('R2: a model taxInclusive flag cannot establish a taxed trip quote without tax evidence', () => {
    const { trip, booking, option } = quotedTrip(1000);
    const query = { propertyId: '111', checkIn: trip.draft.startDate, checkOut: trip.draft.endDate, adults: trip.draft.travelers, rooms: 1 };
    trip.sources[0].hotelContext = { requested: query, observed: { checkIn: query.checkIn, checkOut: query.checkOut, adults: query.adults, rooms: 1 }, matched: true };
    option.hotelQuote = { ...query, sourceId: 'S1', taxInclusive: true, cancellationQuote: '', checkedAt: new Date().toISOString() };
    verifyBookingEvidence(trip.plan, trip.sources, new Set([booking.url]), trip.draft);
    expect(option.priceScope).not.toBe('trip_quote');
  });

  it('R3: a different date source must not overwrite an already cited snapshot', () => {
    const first = source('https://hotels.ctrip.com/hotels/111.html?checkin=2026-11-01&checkout=2026-11-02', '双床房 ¥100', 'S1');
    const second = source('https://hotels.ctrip.com/hotels/111.html?checkin=2026-11-05&checkout=2026-11-06', '双床房 ¥300', 'S2');
    const merged = mergeMediaSources([first], [second]);
    expect(merged.find(s => s.id === 'S1')).toEqual(first);
    expect(merged).toHaveLength(2);
  });

  it('R4: generic cancellation text must not become a date-specific free-cancellation badge', () => {
    const { trip, option } = quotedTrip(1000);
    option.cancellation = '入住当天18:00前免费取消';
    option.comparison!.cancellationType = 'free';
    verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(s => s.url)), trip.draft);
    expect(hotelCancellationText(option)).not.toBe('可免费取消');
  });

  it('R5: loading an old trip quote must demote expired assurance without making requests', () => {
    const { trip, option } = quotedTrip(1000);
    const time = '2025-01-01T00:00:00.000Z';
    trip.sources[0].queriedAt = time;
    option.priceScope = 'trip_quote';
    option.hotelQuote = { propertyId: '111', checkIn: trip.draft.startDate, checkOut: trip.draft.endDate, adults: trip.draft.travelers, rooms: 1, taxInclusive: true, sourceId: 'S1', cancellationQuote: '', checkedAt: time };
    const loaded = parseSavedTrip(trip);
    expect(loaded.plan.bookings.find(b => b.id === 'demo-hotel')!.options[0].priceScope).not.toBe('trip_quote');
  });
});

describe('Repository audit: multi-stop planning and commit boundaries', () => {
  it('R6: choosing a hotel for Hangzhou must preserve the Shanghai overnight', () => {
    const trip = demoTrip();
    trip.draft.waypoints = ['杭州']; trip.draft.destination = '上海';
    trip.plan.stay.nights = 2;
    const [a, b] = trip.plan.bookings.filter(b => b.category === 'hotel');
    a.city = '杭州'; a.title = '杭州甲酒店'; a.options[0].price = 100;
    b.city = '上海'; b.title = '上海乙酒店'; b.options[0].price = 200; b.options[0].selected = true;
    trip.plan.stay.segments = [
      { checkIn: trip.plan.days[0].date, checkOut: trip.plan.days[1].date, city: '杭州', bookingId: a.id },
      { checkIn: trip.plan.days[1].date, checkOut: trip.plan.days[2].date, city: '上海', bookingId: b.id },
    ];
    const hotelItem = structuredClone(trip.plan.days[0].items.find(i => i.category === 'hotel')!);
    trip.plan.days[0].city = '杭州'; trip.plan.days[0].items = [{ ...hotelItem, start: '19:00', end: '20:00', title: '入住杭州甲酒店', location: a.title }];
    trip.plan.days[1].city = '上海'; trip.plan.days[1].items = [{ ...hotelItem, start: '19:00', end: '20:00', title: '入住上海乙酒店', location: b.title }];
    // Make an actual selection change to trigger the normal local commit.
    a.options[0].selected = false;
    const next = selectHotelCandidate(trip, a.id, 0);
    expect.soft(next.plan.days[1].items[0].location).toBe('上海乙酒店');
    expect.soft(next.plan.bookings.find(v => v.id === b.id)!.options[0].selected).toBe(true);
    expect.soft(next.plan.budget.find(v => v.category === '住宿')!.amount).toBe(300);
  });

  it('R7: same-named places in two cities must not reuse the first city coordinate', () => {
    const trip = demoTrip();
    trip.draft.origin = '重庆'; trip.draft.waypoints = ['成都']; trip.draft.destination = '上海';
    const makePlace = (id: string, city: string, longitude: number): Place => ({ id, name: '人民公园', city, longitude, latitude: 30, address: '', provider: 'amap', coordinateSystem: 'gcj02', type: '风景名胜' });
    const chengdu = makePlace('chengdu', '成都', 104), shanghai = makePlace('shanghai', '上海', 121);
    for (const [index, city] of ['成都', '上海'].entries()) trip.plan.days[index] = { ...trip.plan.days[index], city, items: [{ start: '10:00', end: '12:00', category: 'sight', title: '游览人民公园', location: '人民公园', description: '', transport: '步行', cost: 0, sourceIds: [] }] };
    trip.placeLookups = { [placeLookupKey('人民公园')]: { checkedAt: new Date().toISOString(), candidates: [chengdu, shanghai], selectedId: chengdu.id, selection: 'automatic', queryCity: '成都', resolverVersion: 5 } };
    expect(dayRouteStops(trip, 1)[0].place?.id).toBe('shanghai');
  });

  it('R8: preserving a booked record cannot authorize changing its train in the daily schedule', () => {
    const previous = demoTrip(); previous.bookedIds = ['demo-train'];
    previous.plan.bookings[0].options = [{ ...structuredClone(previous.plan.bookings.find(b => b.category === 'hotel')!.options[0]), name: 'D123 二等座', price: 200, priceBasis: 'person' }];
    previous.plan.days[0].items[0].title = '乘 D123 出发';
    const next = structuredClone(previous);
    next.plan.days[0].items[0].title = '改乘 G999 出发';
    next.lastAdjustment = { title: '只补查门票规则', instruction: '只补查门票规则', requestedAt: new Date().toISOString(), status: 'applied', beforeTotal: 0, afterTotal: 0, changes: ['实际车次改变'], issues: [] };
    expect(adjustmentCommitIssues(previous, next).length).toBeGreaterThan(0);
  });

  it('R8b: preserving a booked record cannot authorize erasing its ledger expense', () => {
    const previous = demoTrip(); previous.bookedIds = ['demo-train'];
    previous.plan.bookings[0].options = [{ ...structuredClone(previous.plan.bookings.find(b => b.category === 'hotel')!.options[0]), name: 'D123 二等座', price: 200, priceBasis: 'person' }];
    const next = structuredClone(previous);
    next.plan.budget.find(row => row.category === '往返交通')!.amount = 0;
    next.lastAdjustment = { title: '只补查门票规则', instruction: '只补查门票规则', requestedAt: new Date().toISOString(), status: 'applied', beforeTotal: 0, afterTotal: 0, changes: ['已订交通费用归零'], issues: [] };
    expect(adjustmentCommitIssues(previous, next).length).toBeGreaterThan(0);
  });

  it('R9: a partial result with an empty issue list still cannot pass the commit gate', () => {
    const previous = demoTrip(), next = structuredClone(previous);
    next.lastAdjustment = { title: '调整', instruction: '调整', requestedAt: new Date().toISOString(), status: 'partial', beforeTotal: 0, afterTotal: 0, changes: [], issues: [] };
    expect(adjustmentCommitIssues(previous, next).length).toBeGreaterThan(0);
  });

  it('R10: calendar-normalized invalid hotel dates must be rejected', () => {
    const trip = demoTrip();
    trip.draft.startDate = '2027-02-28'; trip.draft.endDate = '2027-03-04';
    trip.draft.mustVisit = '';
    trip.plan.days = tripDates(trip.draft).map(date => ({ date, theme: '自由活动', city: '杭州', items: [{ start: '10:00', end: '12:00', title: '自由活动', category: 'rest', location: '杭州', description: '', transport: '', cost: 0, sourceIds: [] }] }));
    trip.plan.stay.nights = 1;
    trip.plan.stay.segments = [{ checkIn: '2027-02-30', checkOut: '2027-03-03', city: '杭州' }];
    expect(checkPlan(trip.plan, trip.draft).some(c => c.message.includes('无效入住'))).toBe(true);
  });
});

describe('Control cases: validate the probe setup', () => {
  it('a matching numeric page reference remains usable', () => {
    const { trip, option } = quotedTrip(1000);
    verifyBookingEvidence(trip.plan, trip.sources, new Set(trip.sources.map(s => s.url)), trip.draft);
    expect(option.priceType).toBe('page'); expect(option.priceScope).toBe('page_reference');
  });
  it('a single-city hotel selection matches its projected budget', () => {
    const trip = demoTrip(), candidate = hotelCandidates(trip)[1];
    const projected = hotelAdoptionProjection(trip, candidate)!;
    const next = selectHotelCandidate(trip, candidate.booking.id, candidate.optionIndex);
    expect(estimatedTotal(next.plan)).toBe(projected.total);
  });
  it('direct alteration of a booked booking record is blocked', () => {
    const trip = demoTrip(); trip.bookedIds = ['demo-train'];
    const next = structuredClone(trip); next.plan.bookings[0].title = '其他车票';
    next.lastAdjustment = { title: '调整', instruction: '调整', requestedAt: new Date().toISOString(), status: 'applied', beforeTotal: 0, afterTotal: 0, changes: [], issues: [] };
    expect(adjustmentCommitIssues(trip, next).some(issue => issue.includes('已预订'))).toBe(true);
  });
  it('different properties retain independent source snapshots', () => {
    expect(mergeMediaSources([source('https://hotels.ctrip.com/hotels/111.html', '正文', 'S1')], [source('https://hotels.ctrip.com/hotels/222.html', '正文', 'S2')])).toHaveLength(2);
  });
});
