import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { demoTrip } from '../core/demo';
import { CostBasis, JourneyBookings, preparationBookings } from './JourneySections';

describe('旅行页面分组', () => {
  it('keeps hotel alternatives and unpacked items out of reservations', () => {
    const trip = demoTrip();
    const hotel = trip.plan.bookings.find(b => b.category === 'hotel')!;
    hotel.options[0].selected = true;
    const other = structuredClone(hotel);
    other.id = 'other';
    other.options.forEach(o => o.selected = false);
    trip.plan.bookings.push(other);
    trip.plan.stay.segments = [];
    trip.bookedIds = [hotel.id];
    const {todo, done} = preparationBookings(trip);
    expect(done.map(b => b.id)).toEqual([hotel.id]);
    expect(todo.every(b => b.category !== 'hotel')).toBe(true);
    expect(todo.length).toBeLessThanOrEqual(trip.plan.bookings.length - 2);
  });
  it('separates walk-in visits from bookings and transport', () => {
    const trip = demoTrip();
    const ticket = trip.plan.bookings.find(b => b.category === 'ticket')!;
    ticket.when = ticket.strategy = '无需预约';
    ticket.options = [{...trip.plan.bookings[0].options[0], detail: '无需预约', conditions: '', price: 0}];
    trip.bookedIds = [];
    expect(preparationBookings(trip).walkIn).toContain(ticket);
    const html = renderToStaticMarkup(<JourneyBookings trip={trip} view="travel" onToggle={()=>{}} onDetail={()=>{}}/>);
    expect(html).not.toContain(ticket.title);
    expect(html).toContain(trip.plan.bookings.find(b=>b.category === 'transport')!.title);
  });
  it('keeps missing prices visible even when a budget exists', () => {
    expect(renderToStaticMarkup(<CostBasis plan={demoTrip().plan} missing={2}/>)).toContain('2 项');
  });
});
