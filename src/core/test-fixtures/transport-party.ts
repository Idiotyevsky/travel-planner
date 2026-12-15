import { transportSelectionKey } from '../transport-schedule-solver';
import type { SavedTrip } from '../types';
import { transportChoiceFixture } from './transport-choice';

export function attachChildTransportFares(trip: SavedTrip, now: number, rates = [55, 35]) {
  const [booking] = trip.plan.bookings;
  for (const [index, option] of booking.options.entries()) {
    const service = option.transportService!;
    const id = `${service.sourceId}-child`, url = `${option.url}/child`;
    const content = `${service.departure.date} ${service.operator || ''} ${service.serviceId} ${service.departure.station} ${service.departure.time} → ${service.arrival.station} ${service.arrival.time} ${service.fareClass} 年满6周岁且未满14周岁 儿童优惠票 每人 ¥${rates[index]}${service.mode === 'air' ? ' 已含税费和燃油附加费' : ''}`;
    trip.sources.push({ id, url, title: '对应班次的儿童票价', queriedAt: new Date(now).toISOString(), kind: 'web', state: 'read', content, excerpt: '' });
    option.sourceIds.push(id);
    booking.sourceIds.push(id);
  }
}

export function transportPartyFixture() {
  const { trip, now } = transportChoiceFixture();
  Object.assign(trip.draft, { travelers: 3, childAges: [8], companions: '亲子出游', budget: 200 });
  trip.plan.title = '成人与儿童交通费用验收';
  attachChildTransportFares(trip, now);
  const rail = trip.plan.bookings[0];
  return { trip, now, selection: { bookingId: rail.id, serviceKey: transportSelectionKey(rail.options[1].transportService!) } };
}
