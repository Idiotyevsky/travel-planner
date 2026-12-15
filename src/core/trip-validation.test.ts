import { expect, it } from 'vitest';
import { budgetKnownAmount } from './types';
import { demoTrip } from './demo';
import { revalidateTrip } from './trip-validation';

it('住宿折算缺证只撤下受影响的住宿段，同城第二段保留已知小计', () => {
  const trip = demoTrip();
  trip.kind = 'ai';
  const [first, second, last] = trip.plan.days;
  const hotel = trip.plan.bookings.find(booking => booking.id === 'demo-hotel')!;
  const other = trip.plan.bookings.find(booking => booking.id === 'demo-hotel-value')!;
  hotel.city = other.city = '杭州';
  hotel.options[0].price = 72;
  hotel.options[0].priceOrigin = {
    amount: 80, currency: 'MOP', sourceId: 'missing-room', quote: 'MOP 80',
    rateToCny: 0.9, rateBase: 1, rateSourceId: 'missing-rate', rateQuote: '', observedAt: trip.updatedAt,
  };
  other.options[0].price = 120;
  trip.plan.stay.segments = [
    { checkIn: first.date, checkOut: second.date, city: '杭州', bookingId: hotel.id, optionIndex: 0 },
    { checkIn: second.date, checkOut: last.date, city: '杭州', bookingId: other.id, optionIndex: 0 },
  ];
  const firstRoom = first.items.find(item => item.category === 'hotel')!;
  Object.assign(firstRoom, { title: '办理当晚入住', cost: 72, bookingId: hotel.id });
  second.items.push({ ...firstRoom, cost: 120, bookingId: other.id });

  const checked = revalidateTrip(trip);
  const lodging = checked.plan.budget.find(line => line.category === '住宿')!;
  expect(lodging.amount).toBeNull();
  expect(budgetKnownAmount(lodging)).toBe(120);
  expect(lodging.unpricedItems).toHaveLength(1);
  expect(firstRoom.cost).toBeNull();
  expect(second.items.at(-1)?.cost).toBe(120);
  expect(checked.plan.stay.nightlyBudget).toBeNull();
  expect(checked.checks.some(check => check.code === 'currency_conversion_missing')).toBe(true);
});
