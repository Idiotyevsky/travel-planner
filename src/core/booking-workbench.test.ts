import { describe, it, expect } from 'vitest';
import { demoTrip } from './demo';
import { bookingRows } from './booking-workbench';
describe('booking workbench projection', () => {
  it('shows selected lodging, not all candidates', () => {
    const trip = demoTrip();
    expect(trip.plan.bookings.filter(b => b.category === 'hotel').length).toBeGreaterThan(1);
    expect(bookingRows(trip).filter(r => r.category === 'hotel')).toHaveLength(1);
  });
  it('keeps previously recorded hotel reservations after changing selection', () => {
    const trip = demoTrip(), hotels = trip.plan.bookings.filter(b => b.category === 'hotel');
    trip.bookedIds = [hotels[1].id];
    const rows = bookingRows(trip).filter(r => r.category === 'hotel');
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.booking?.id === hotels[1].id)?.booked).toBe(true);
  });
  it('does not turn missing prices into zero', () => {
    const trip = demoTrip();
    trip.plan.bookings.forEach(b => b.options.forEach(o => {o.price = null; o.priceType = 'unknown';}));
    expect(bookingRows(trip).every(r => r.amount === null)).toBe(true);
  });
  it('offers one lodging selection task when no hotel is selected', () => {
    const trip = demoTrip(); trip.plan.stay.segments = [];
    trip.plan.bookings.forEach(b => b.options.forEach(o => o.selected = false));
    const rows = bookingRows(trip).filter(r => r.category === 'hotel');
    expect(rows).toHaveLength(1); expect(rows[0].booking).toBeUndefined();
  });
  it('groups repeated hotel segments without duplicating the booked control', () => {
    const trip = demoTrip(), hotel = trip.plan.bookings.find(b => b.category === 'hotel')!;
    trip.plan.stay.segments = [{city:'杭州',checkIn:'2026-11-01',checkOut:'2026-11-02',bookingId:hotel.id,optionIndex:0},{city:'杭州',checkIn:'2026-11-03',checkOut:'2026-11-04',bookingId:hotel.id,optionIndex:0}];
    const rows = bookingRows(trip).filter(r => r.category === 'hotel');
    expect(rows).toHaveLength(1); expect(rows[0].dates).toHaveLength(2); expect(rows[0].stays).toHaveLength(2);
    expect(rows[0].stays?.[1].date).toBe('2026-11-03—2026-11-04');
  });
});
