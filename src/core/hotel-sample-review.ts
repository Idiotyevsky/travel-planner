import { validStayDates } from './dates';
import { ctripPropertyId, hotelPropertyKey, hotelPropertyName, type HotelBooking } from './hotels';
import { observedHotelRooms } from './hotel-room-evidence';
import { compareHotelRoomQuotes, hotelSampleQuoteIssue, type HotelRoomQuoteComparison } from './hotel-room-quotes';
import type { HotelQuery, Source } from './types';
import { hotelSelectionMatches, observedStayDates, occupancyMatches, roomOccupancyKey } from './travel-party';

function observedHotelQuery(source: Source): HotelQuery | undefined {
  const context = source.hotelContext;
  if (source.kind !== 'web' || source.state !== 'read' || !context || source.engine === '拾途调查助手 (WebView2)') return;
  const { requested } = context;
  const observed = observedStayDates(context.observed, source.queriedAt);
  if (!context.matched && observed === context.observed) return;
  if (ctripPropertyId(source.url) !== requested.propertyId || !validStayDates(requested.checkIn, requested.checkOut)) return;
  if (hotelSelectionMatches(requested, observed)) return requested;
}

const queryKey = ({ propertyId, checkIn, checkOut, adults, rooms, childAges, roomOccupancy }: HotelQuery) =>
  JSON.stringify([propertyId, checkIn, checkOut, adults, rooms, [...childAges || []].sort((a, b) => (a ?? -1) - (b ?? -1)), roomOccupancyKey(roomOccupancy)]);

export function hotelObservedScopeMatches(source: Source, query: HotelQuery) {
  const observed = observedHotelQuery(source);
  return !!observed && queryKey(observed) === queryKey(query) && occupancyMatches(observed, query);
}

type PriceSample = { sourceId: string; quote: string; amount: number };
export type HotelSampleConcern = HotelRoomQuoteComparison & { issue: string; sampleRoom: string };

/** Compare a sample against the stay printed on its own receipt. */
export function hotelSampleReview(sources: Source[], bookings: HotelBooking[] = [], now = Date.now()) {
  const counts = new Map<string, number>();
  const receipts = new Map<string, { source: Source; query: HotelQuery }>();
  const groups = new Map<string, Source[]>();
  const comparisons = new Map<string, HotelRoomQuoteComparison>();
  const sourceRooms = new Map<string, string[]>();
  const candidateRooms = new Map<string, Set<string>>();
  for (const source of sources) counts.set(source.id, (counts.get(source.id) || 0) + 1);
  for (const source of sources) {
    if (counts.get(source.id) !== 1 || !(Date.parse(source.queriedAt) <= now + 60_000)) continue;
    const query = observedHotelQuery(source);
    if (!query) continue;
    receipts.set(source.id, { source, query });
    const key = queryKey(query);
    const group = groups.get(key);
    if (group) group.push(source);
    else groups.set(key, [source]);
  }
  for (const booking of bookings) if (booking.category === 'hotel') for (const option of booking.options) {
    const candidate = { booking, option };
    const key = hotelPropertyKey(candidate, sources);
    const room = option.name.replace(hotelPropertyName(candidate), '').trim();
    if (!room || !key.startsWith('ctrip:')) continue;
    if (!candidateRooms.has(key)) candidateRooms.set(key, new Set());
    candidateRooms.get(key)!.add(room);
  }

  return (sample: PriceSample, basis: string, roomLabels?: string[]): HotelSampleConcern | undefined => {
    const receipt = receipts.get(sample.sourceId);
    if (!receipt) return;
    const { source, query } = receipt;
    if (!sourceRooms.has(source.id)) sourceRooms.set(source.id, observedHotelRooms(source.content || ''));
    const key = queryKey(query);
    const labels = roomLabels || new Set([...(candidateRooms.get(`ctrip:${query.propertyId}`) || []), ...sourceRooms.get(source.id)!]);
    for (const room of labels) {
      const roomKey = `${key}:${room}`;
      let comparison = comparisons.get(roomKey);
      if (!comparison) {
        comparison = compareHotelRoomQuotes(room, query, groups.get(key)!);
        comparisons.set(roomKey, comparison);
      }
      const issue = hotelSampleQuoteIssue(comparison, sample.sourceId, sample.quote, sample.amount, basis);
      if (issue) return { ...comparison, issue, sampleRoom: room };
    }
  };
}
