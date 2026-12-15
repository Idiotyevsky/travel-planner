import { dateNumber } from './dates';
import type { TravelPlan } from './types';

type Booking = TravelPlan['bookings'][number];
type Day = TravelPlan['days'][number];

/** Explicit activity links and dated services identify the actual product use. */
export function bookingUsageDates(booking: Booking, days: readonly Day[] = [], optionIndex?: number) {
  const services = booking.category === 'transport' ? booking.options.flatMap((option, index) =>
    option.transportService && (optionIndex === undefined ? option.selected || booking.options.length === 1 : index === optionIndex)
      ? [option.transportService.departure.date] : []) : [];
  if (services.length) return [...new Set(services)].sort();
  const assigned = days.filter(day => day.items.some(item => item.bookingId === booking.id &&
    (optionIndex === undefined || (item.optionIndex === undefined ? booking.options[optionIndex]?.selected || booking.options.length === 1 : item.optionIndex === optionIndex))));
  return [...new Set(assigned.map(day => day.date).filter(date => Number.isFinite(dateNumber(date))))].sort();
}
