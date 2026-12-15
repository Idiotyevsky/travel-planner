import type { SavedTrip, TravelPlan } from './types';

type Booking = TravelPlan['bookings'][number];

export function bookingLocked(trip: Pick<SavedTrip, 'bookedIds' | 'bookingPayments'>, id: string) {
  return trip.bookedIds.includes(id) || !!trip.bookingPayments?.some(payment => payment.bookingId === id);
}

export function bookedActivityEntries(trip: SavedTrip, booking: Booking) {
  const options = booking.options.filter(option => option.selected);
  const tokens = [booking.title, ...options.map(option => option.name)].filter(value => value.length >= 3);
  const services = tokens.flatMap(value => value.match(/\b(?:[GDZTKCYSL]\d{1,4}|[A-Z0-9]{2}\d{3,4})\b/gi) || []);
  const applicable = trip.plan.days.flatMap(day => day.items.map(item => ({ day, item }))).filter(({ item }) => item.bookingId === booking.id || !item.bookingId && item.category === (booking.category === 'ticket' ? 'sight' : booking.category));
  const linked = applicable.filter(({ item }) => item.bookingId === booking.id || tokens.some(token => (item.title + ' ' + item.location).includes(token)) || services.some(service => (item.title + ' ' + item.transport).includes(service)));
  if (!linked.length && booking.category === 'transport') return applicable.filter(({ item }) => /铁路|火车|高铁|列车|动车|航班|飞机|硬[卧座]|软卧/.test(item.title + ' ' + item.transport));
  return linked;
}
