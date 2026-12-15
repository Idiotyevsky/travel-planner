import { hotelSources, propertySources } from './hotel-evidence';
import { checkHotelTiming } from './hotel-timing';
import { hotelCandidates, hotelPropertyKey, selectHotelCandidate, selectedHotel, type HotelCandidate } from './hotels';
import { hotelSegments, optionForStay, segmentChoice, stayScopeContains } from './lodging';
import { usableDay } from './planning-context';
import { tripBudgetOverview } from './trip-budget';
import { checkHotelSelection, checkRouteTimes } from './trip-validation';
import { checkMobility, isMobilityCheck } from './mobility';
import type { SavedTrip } from './types';
import { checkPlan } from './validation';

export type HotelAdoptionIntent = { bookingId: string; optionIndex: number; segmentKey?: string };
const changed = '所选住宿段、房型依据或相关安排已更新，请重新核对房型后再采用。';

function conflict(intent: HotelAdoptionIntent) {
  return Object.assign(new Error(changed), { code: 'trip_object_conflict', scope: { kind: 'hotel', objectId: intent.segmentKey || intent.bookingId } });
}

function snapshotText(value: unknown): string {
  return JSON.stringify(value, (_, child: unknown) => child && typeof child === 'object' && !Array.isArray(child)
    ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => a.localeCompare(b))) : child);
}

// Selection and per-date rates in other segments can change independently.
function roomSnapshot(trip: SavedTrip, choice: Pick<HotelCandidate, 'booking' | 'option' | 'optionIndex'> | undefined) {
  if (!choice) return null;
  const { booking, option, optionIndex } = choice;
  const { selected: _selected, stayPrices: _otherDates, imageRefs: _roomImages, ...room } = option;
  return { bookingId: booking.id, title: booking.title, city: booking.city, url: booking.url, sourceIds: booking.sourceIds, property: hotelPropertyKey(choice, trip.sources), optionIndex, room };
}

/** Inputs that must remain consistent with the stay and price shown before choosing. */
export function hotelAdoptionDependencies(trip: SavedTrip, { bookingId, optionIndex, segmentKey }: HotelAdoptionIntent) {
  const { plan, draft } = trip;
  const candidate = hotelCandidates(trip, segmentKey).find(value => value.booking.id === bookingId && value.optionIndex === optionIndex);
  if (!candidate) throw new Error('这个酒店候选或住宿段已经失效，请重新打开行程');
  const segmented = !!plan.stay.segments?.length;
  const segments = hotelSegments(plan, candidate.booking, segmentKey);
  if (segmented && !segments.length) throw new Error('这家酒店不属于当前住宿段，请重新选择');
  const incumbent = selectedHotel(trip, segmentKey);
  const relevantBookings = new Set([bookingId]);
  const adopted = segmented ? segments.map(segment => {
    const choice = segmentChoice(plan, segment, draft);
    if (segment.bookingId) relevantBookings.add(segment.bookingId);
    if (choice) relevantBookings.add(choice.booking.id);
    return { segment, room: roomSnapshot(trip, choice) };
  }) : [];
  if (!segmented) for (const booking of plan.bookings.filter(value => value.category === 'hotel')) relevantBookings.add(booking.id);
  const options = segmented ? segments.map(segment => roomSnapshot(trip, {
    ...candidate, option: optionForStay(candidate.booking.options[optionIndex], segment, draft),
  })) : [roomSnapshot(trip, candidate)];
  const cited = new Set([
    ...candidate.booking.sourceIds,
    ...options.flatMap(value => {
      if (!value) return [];
      const { room } = value;
      return [...room.sourceIds, ...(room.estimate?.evidence.map(item => item.sourceId) || []),
        ...(room.observedPrice?.estimate?.evidence.map(item => item.sourceId) || []),
        room.observedPrice?.sourceId, room.hotelQuote?.sourceId, room.policyObservation?.sourceId, room.priceOrigin?.sourceId, room.priceOrigin?.rateSourceId];
    }),
  ]);
  const propertyPages = new Set([
    ...propertySources(trip, candidate).map(source => source.id),
    ...hotelSources(trip, candidate.key).map(source => source.id),
  ]);
  const nights = (date: string) => !segmented || segments.some(segment => segment.checkIn <= date && date < segment.checkOut);
  const dates = (date: string) => !segmented || segments.some(segment => segment.checkIn <= date && date <= segment.checkOut);
  return {
    draft, kind: trip.kind, segmented, lodgingNights: segmented ? undefined : plan.stay.nights,
    adopted: segmented ? adopted : roomSnapshot(trip, incumbent), options,
    sources: trip.sources.filter(source => cited.has(source.id) || propertyPages.has(source.id)).map(source => ({
      id: source.id, url: source.url, title: source.title, content: source.content, queriedAt: source.queriedAt, kind: source.kind, state: source.state, hotelContext: source.hotelContext,
    })),
    timeline: plan.days.filter(day => dates(day.date)).map(day => ({
      date: day.date, city: day.city, items: day.items.map(item => {
        if (item.category !== 'hotel') return { category: item.category, start: item.start, end: item.end, location: item.location };
        if (!segmented || stayScopeContains(segments, day.date, item.title)) return item;
        return { category: item.category, start: item.start, end: item.end };
      }),
    })),
    nights: plan.nightAssignments?.filter(night => nights(night.date)),
    booked: trip.bookedIds.filter(id => relevantBookings.has(id)).sort(),
    payments: trip.bookingPayments?.filter(payment => relevantBookings.has(payment.bookingId)).sort((a, b) => a.key.localeCompare(b.key)) || [],
  };
}

export function applyScopedHotelAdoption(observed: SavedTrip, latest: SavedTrip, intent: HotelAdoptionIntent): SavedTrip {
  if (observed.id !== latest.id) throw conflict(intent);
  const basis = hotelAdoptionDependencies(observed, intent);
  let current: ReturnType<typeof hotelAdoptionDependencies>;
  try { current = hotelAdoptionDependencies(latest, intent); } catch { throw conflict(intent); }
  if (snapshotText(basis) !== snapshotText(current)) throw conflict(intent);
  const next = selectHotelCandidate(latest, intent.bookingId, intent.optionIndex, latest.updatedAt, intent.segmentKey);
  if (next.localChange?.id === latest.localChange?.id) return latest;
  if (latest.lastAdjustment) next.lastAdjustment = structuredClone(latest.lastAdjustment);
  const old = new Set(checkPlan(latest.plan, latest.draft, tripBudgetOverview(latest)).map(check => check.message));
  const retained = latest.checks.filter(check => !isMobilityCheck(check) && !old.has(check.message) && !check.code?.startsWith('hotel_checkin_') && !check.code?.startsWith('route_time_') && !check.code?.startsWith('budget_hard_limit_') && check.code !== 'hotel_candidate_incomplete' && check.code !== 'hotel_operation_review' && check.code !== 'hotel_decision_unresolved');
  const checks = [...new Map([...checkPlan(next.plan, next.draft, tripBudgetOverview(next)), ...checkHotelTiming(next), ...checkRouteTimes(next), ...checkMobility(next), ...checkHotelSelection(next), ...retained]
    .map(check => [JSON.stringify([check.code, check.scope, check.message]), check])).values()];
  next.checks = checks;
  next.status = !next.plan.days.some(usableDay) ? 'research_only' : checks.some(check => check.severity !== 'info') || next.routeNeedsReview ? 'needs_review' : 'complete';
  return next;
}
