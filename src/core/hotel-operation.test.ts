import { expect, it } from 'vitest';
import { BudgetController } from './budget';
import { applyScopedHotelAdoption } from './hotel-adoption';
import { collectHotelFacts } from './hotel-facts';
import { deferUnavailableStay } from './hotel-planning';
import { hotelReadiness } from './hotel-readiness';
import { hotelCandidates } from './hotels';
import { segmentChoice, segmentLodgingLedger, staySegmentKey } from './lodging';
import { applyScopedTripDocument, prepareScopedTripChange } from './scoped-trip-change';
import { parseSavedTrip } from './storage';
import type { SavedTrip } from './types';
import { sixDayHotelSwitch } from './test-fixtures/six-day-trip';

const notice = '酒店歇业中，将于2027-04-04起营业';

function fixture() {
  const data = sixDayHotelSwitch();
  const source = data.trip.sources.find(source => source.id === 'page-903')!;
  source.queriedAt = '2025-12-03T12:00:00.000Z';
  const original = source.content!;
  source.content = `${original}\n${notice}\n若您仍想预订此酒店，请调整您的入住时间\n真实住客点评`;
  const candidate = (key = data.segmentKey) => hotelCandidates(data.trip, key).find(item => item.booking.id === data.intent.bookingId)!;
  return { ...data, candidate, source, original };
}

it('excludes a priced room during an overlapping shutdown and cites the property notice rather than a review or nearby listing', () => {
  const { trip, intent, candidate, source, original } = fixture();
  expect(hotelReadiness(trip, candidate())).toMatchObject({ adoptable: false, comparable: false, priceSupported: false, operatingNotice: { quote: notice } });
  expect(collectHotelFacts(trip, intent.segmentKey)).toEqual(expect.arrayContaining([expect.objectContaining({ dimension: 'policy', scope: 'property', sourceId: source.id, quote: notice })]));
  expect(() => applyScopedHotelAdoption(trip, trip, intent)).toThrow(/歇业时段/);
  const segment = trip.plan.stay.segments![1];
  segment.checkIn = '2027-04-04';
  expect(hotelReadiness(trip, candidate(staySegmentKey(segment)))).toMatchObject({ comparable: true, adoptable: true, operatingNotice: undefined });
  segment.checkIn = '2027-04-03';
  for (const section of ['真实住客点评', '附近的酒店']) {
    source.content = `${original}\n${section}\n${notice}`;
    expect(hotelReadiness(trip, candidate())).toMatchObject({ adoptable: true, operatingNotice: undefined });
  }
  const falseSource = { ...source, url: 'https://example.invalid/hotels/903.html', id: 'foreign-status', content: notice };
  trip.sources.push(falseSource);
  expect(hotelReadiness(trip, candidate()).operatingNotice).toBeUndefined();
});

it('requires an explicit newer property notice to settle an open-ended shutdown', () => {
  const { trip, candidate, source, original } = fixture();
  source.content = `${original}\n酒店暂停营业`;
  const newer = { ...source, id: 'newer-903', queriedAt: '2025-12-05T12:00:00.000Z', content: original };
  trip.sources.push(newer);
  expect(hotelReadiness(trip, candidate()).operatingNotice?.issue).toContain('营业状态待重新核对');
  newer.content += '\n酒店已恢复营业';
  expect(hotelReadiness(trip, candidate())).toMatchObject({ adoptable: true, operatingNotice: undefined });
});

it('holds an unavailable new proposal and lets a later verified choice clear the hold through the scoped write', () => {
  const { trip, segmentKey, second, intent } = fixture();
  const budget = new BudgetController(trip.draft);
  const closed = trip.plan.bookings.find(booking => booking.id === intent.bookingId)!;
  budget.applyLodging(trip.plan, closed, closed.options[0], true, segmentKey);
  budget.bindLodging(trip.plan);
  const first = structuredClone(trip.plan.stay.segments![0]);
  expect(deferUnavailableStay(trip, budget, segmentKey)).toContain('住宿待选');
  const pending = parseSavedTrip(trip);
  expect(pending.plan.stay.segments).toEqual([first, { city: '苏州', checkIn: '2027-04-03', checkOut: '2027-04-05', selectionPending: true }]);
  expect(segmentLodgingLedger(pending.plan, pending.draft)).toMatchObject({ knownAmount: 1080, incomplete: true });
  expect(pending.plan.days[3].items.at(-1)).toMatchObject({ location: '住宿地点待定', cost: null });
  expect(pending.plan.nightAssignments![2].bookingId).toBeUndefined();
  expect(pending.bookingPayments).toEqual(trip.bookingPayments);
  const replacement = { bookingId: second.id, optionIndex: 1, segmentKey };
  const next = applyScopedHotelAdoption(pending, pending, replacement);
  const updated = applyScopedTripDocument(pending, prepareScopedTripChange(pending, next, { kind: 'hotel', ...replacement }, 'reopen-stay')) as SavedTrip;
  expect(updated.plan.stay.segments![1].selectionPending).toBeUndefined();
  expect(segmentChoice(updated.plan, updated.plan.stay.segments![1])?.booking.id).toBe(second.id);
  expect(segmentLodgingLedger(updated.plan, updated.draft).amount).toBe(2240);
});

it('keeps a recorded hotel reservation and cost intact when a newer shutdown notice is found', () => {
  const { trip, intent, segmentKey } = fixture();
  const budget = new BudgetController(trip.draft);
  const closed = trip.plan.bookings.find(booking => booking.id === intent.bookingId)!;
  budget.applyLodging(trip.plan, closed, closed.options[0], true, segmentKey);
  trip.bookedIds.push(closed.id);
  expect(deferUnavailableStay(trip, budget, segmentKey)).toBeUndefined();
  const reopened = parseSavedTrip(trip);
  expect(reopened.bookedIds).toContain(closed.id);
  expect(reopened.plan.stay.segments![1].bookingId).toBe(closed.id);
  expect(reopened.plan.budget.find(row => row.category === '住宿')?.amount).toBe(2240);
  expect(reopened.checks).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'hotel_operation_review', message: expect.stringContaining('请联系酒店核对已有预订') })]));
});
