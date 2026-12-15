import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { currentTicketPrice, familyFareNeedsReview } from './booking-fares';
import { hotelQuery, hotelQueryUrl, hotelContextMatches } from './hotel-quotes';
import { hotelCandidates } from './hotels';
import { stayPriceMatches } from './lodging';
import { parseSavedTrip } from './storage';
import { tripMarkdown } from './export';
import { hasChildren, hotelOccupancy } from './travel-party';
import { draftErrors } from './validation';
import { bookingOptionSchema, type Source } from './types';

it('family lodging evidence matches child age, counts and room scope instead of using the URL', () => {
  const trip = demoTrip();
  const booking = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  booking.url = booking.options[0].url = 'https://hotels.ctrip.com/hotels/9833899.html';
  Object.assign(trip.draft, { companions: '亲子出游', travelers: 3, roomCount: 1, childAges: [8] });
  const hotel = hotelCandidates(trip).find(candidate => candidate.booking.id === booking.id)!;
  const window = { checkIn: trip.draft.startDate, checkOut: trip.draft.endDate, city: '杭州', nights: 2 };
  const query = hotelQuery(trip, hotel.key, window);
  const source: Source = { id: 'family-room', title: '家庭房', kind: 'web', state: 'read', url: hotelQueryUrl(query), excerpt: '', queriedAt: new Date().toISOString(),
    hotelContext: { requested: query, observed: { ...query, children: 0 }, matched: true } };
  expect(new URL(source.url).searchParams.get('adult')).toBe('2');
  expect(query.childAges).toEqual([8]);
  expect(hotelContextMatches(source, query)).toBe(false);
  source.hotelContext!.observed.children = 1;
  expect(hotelContextMatches(source, query)).toBe(true);
  expect(hotelContextMatches(source, { ...query, childAges: [10] })).toBe(false);
  expect(hotelContextMatches(source, { ...query, rooms: 2 })).toBe(false);
  expect(stayPriceMatches(query, window, { ...trip.draft, childAges: [null] })).toBe(false);
  expect(hotelOccupancy({ ...trip.draft, childAges: undefined }).partyUnconfirmed).toBe(true);
  expect(draftErrors({ ...trip.draft, travelers: 1 })).toContain('同行人数应包含至少一位成人');
});

it('adult fares are retained as evidence but do not become a whole family amount', () => {
  const trip = demoTrip();
  Object.assign(trip.draft, { companions: '亲子出游', travelers: 3, childAges: [8] });
  const booking = trip.plan.bookings.find(booking => booking.category === 'ticket')!;
  const option = bookingOptionSchema.parse({ name: '西湖成人门票', priceBasis: 'person', price: 100, priceType: 'page', selected: true, sourceIds: ['fare'] });
  booking.options = [option];
  trip.sources = [{ id: 'fare', title: '票价表', url: 'https://example.com/booking', kind: 'web', state: 'read', queriedAt: new Date().toISOString(), excerpt: '', content: '西湖成人门票 ¥100' }];
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  const stored = reopened.plan.bookings.find(value => value.id === booking.id)!;
  expect(hasChildren(reopened.draft)).toBe(true);
  expect(stored.options[0].price).toBe(100);
  expect(currentTicketPrice(reopened, stored, stored.options[0]).price).toBeNull();
  expect(reopened.checks.some(check => check.code === 'booking_price_party' && check.scope === stored.id)).toBe(true);
  expect(tripMarkdown(reopened)).toMatch(/2 位成人、1 位儿童（8 岁）/);
  reopened.bookedIds = [stored.id];
  expect(currentTicketPrice(reopened, stored, stored.options[0]).price).toBe(100);
});

it('family package requires the exact group and all child ages inside the evidence range', () => {
  const trip = demoTrip();
  Object.assign(trip.draft, { companions: '亲子出游', travelers: 3, childAges: [8] });
  const booking = trip.plan.bookings.find(booking => booking.category === 'ticket')!;
  const option = bookingOptionSchema.parse({ name: '西湖亲子套票2大1小', priceBasis: 'total', price: 220, priceType: 'page', sourceIds: ['package'] });
  booking.options = [option];
  const sources: Source[] = [{ id: 'package', title: '票价表', url: 'https://example.com/booking', kind: 'web', state: 'read', queriedAt: new Date().toISOString(), excerpt: '', content: '西湖亲子套票2大1小（儿童年龄6至12岁）总价¥220' }];
  expect(familyFareNeedsReview(trip.draft, booking, option, sources)).toBe(false);
  expect(familyFareNeedsReview({ ...trip.draft, childAges: [13] }, booking, option, sources)).toBe(true);
  expect(familyFareNeedsReview({ ...trip.draft, childAges: [null] }, booking, option, sources)).toBe(true);
});
