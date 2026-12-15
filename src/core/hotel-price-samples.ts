import type { SavedTrip } from './types';
import { ctripPropertyId, hotelCandidates, hotelPropertyKey, hotelPropertyName } from './hotels';
import { hotelRoomPassages, observedHotelRooms } from './hotel-room-evidence';
import { factValidity } from './evidence-freshness';
import { yuanAmounts } from './price-evidence';
import { hotelFactRef } from './hotel-fact-refs';
import { hotelSampleReview } from './hotel-sample-review';

/** Host-owned receipts. The model selects samples, it need not copy long rows
 * or reconstruct currency amounts from a compressed page summary. */
export function hotelPriceSamples(trip: SavedTrip) {
  const result = new Map<string, { id:string; propertyId:string; room:string; sourceId:string; quote:string; amount:number; basis:'room_night'|'bed_night'; observedAt:string }>();
  const review = hotelSampleReview(trip.sources);
  for (const candidate of hotelCandidates(trip)) {
    const property = hotelPropertyKey(candidate, trip.sources);
    const candidateRoom = candidate.option.name.replace(hotelPropertyName(candidate), '').trim();
    for (const source of trip.sources) {
      const propertyId = ctripPropertyId(source.url);
      if (!propertyId || property !== `ctrip:${propertyId}` || source.state !== 'read' || !source.content || !factValidity(source, 'price_reference').fresh) continue;
      const rooms=[...new Set([candidateRoom,...observedHotelRooms(source.content)])];
      for (const room of rooms) for (const quote of hotelRoomPassages(source.content, room)) {
        if (/总价|合计|押金|订金|定金|小时|钟点|积分|里程|担保|保额|立减|满\d+减|红包|优惠券|[美港澳]元|HKD|MOP|USD/i.test(quote)) continue;
        // Multi-night totals cannot silently become a nightly sample.
        if (!/每(?:间|床)?每?晚|\/晚|均价/.test(quote) && !/^\s*[\s\S]{0,700}?(?<!\d)1晚/.test(source.content)) continue;
        const tax = /含税\s*\/\s*费后\s*[¥￥](\d+(?:\.\d+)?)/.exec(quote);
        const amounts = yuanAmounts(quote);
        const strikethroughPair =
          amounts.length === 2 &&
          amounts[0] > amounts[1] &&
          amounts[1] >= amounts[0] * 0.35 &&
          /[¥￥]\s*\d+(?:\.\d+)?\s*[¥￥]\s*\d+(?:\.\d+)?/.test(quote);
        const amount = tax
          ? Number(tax[1])
          : amounts.length === 1
            ? amounts[0]
            : strikethroughPair
              ? amounts[1]
              : undefined;
        if (!amount || !amounts.includes(amount)) continue;
        if (amount < 30 || (amount > 8000 && !/总统套房|独栋别墅|庄园|安缦|宝格丽|柏悦/.test(room + quote))) continue;
        const id = 'P' + hotelFactRef(`${source.id}:${room}:${quote}:${amount}`).slice(1);
        const sample = { id, propertyId, room, sourceId:source.id, quote, amount, basis: /床位|每床/.test(room + quote) ? 'bed_night' as const : 'room_night' as const, observedAt:source.queriedAt };
        if (!review(sample, sample.basis, [room])) result.set(id, sample);
      }
    }
  }
  return [...result.values()];
}
