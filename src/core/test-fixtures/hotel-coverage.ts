import { staySegmentKey } from '../lodging';
import { sixDayTrip } from './six-day-trip';

export function hotelCoverageTrip() {
  const { trip, first, second } = sixDayTrip();
  trip.plan.title = '住宿调查范围验收 · 苏州两晚';
  const lodging = trip.plan.stay.segments![1];
  const blockedIds = ['903', '904'];
  for (const [index, property] of blockedIds.entries()) {
    const url = `https://hotels.ctrip.com/hotels/${property}.html`;
    const sourceId = `page-${property}`, title = ['苏州古街酒店', '苏州河畔酒店'][index];
    const candidate = structuredClone(second);
    Object.assign(candidate, { id: `hotel-${property}`, title, url, sourceIds: [sourceId] });
    candidate.options = candidate.options.map(option => ({
      ...option, url, sourceIds: [sourceId], selected: false, price: 180, priceType: 'estimate',
    }));
    trip.plan.bookings.push(candidate);
    trip.sources.push({ id: sourceId, title, url, kind: 'web', queriedAt: trip.updatedAt, state: 'discovered', excerpt: '' });
  }
  return { trip, first, selected: second, blockedIds, segmentKey: staySegmentKey(lodging) };
}
