import type { Check, SavedTrip, TravelPlan } from './types';
import type { RouteStop } from './route-map';
import { dayRouteStops, detailedDayRouteStops, routeDirectionQuery, suggestedRouteMode } from './route-map';
import { savedDirection, directionFresh, measuredWalkingDistance } from './directions';
import { verifiedFixedEvents } from './fixed-events';
import { timeMinutes } from './validation';
import { bookedActivityEntries, bookingLocked } from './booked-activities';
import { isScheduledTransport, transportModeLabels } from './transport-mode';

type Activity = TravelPlan['days'][number]['items'][number];

/** Time between actual activities, excluding unrelated meals/rests in the gap. */
export function routeTimeWindow(day: TravelPlan['days'][number], from: RouteStop, to: RouteStop) {
  const shared = from.items.filter(item => item.category === 'transport' && to.items.includes(item));
  const departures = from.items.filter(item => !to.items.includes(item));
  const arrivals = to.items.filter(item => !from.items.includes(item));
  if (departures.length && arrivals.length) {
    // The map sometimes collapses a hotel neighbourhood into the next
    // hotel stop. A local transfer leaving this stop is travel time, not dwell.
    const departure = Math.max(...departures.map(item => {
      const [origin,destination]=item.location.split('→').map(s=>s.trim());
      const toHotel=arrivals.some(a=>a.category==='hotel') && item.category==='transport' &&
        ['walking','transit','driving'].includes(item.transportMode || '') &&
        origin===from.name && destination && destination!==origin &&
        /酒店|宾馆|住处|片区|一带/.test(destination+item.title);
      return timeMinutes(toHotel?item.start:item.end);
    }));
    // A transport item whose location is its destination arrives at its end.
    // Counting its start as arrival incorrectly reports a zero-minute transfer.
    const arrival = Math.min(...arrivals.map(item => timeMinutes(item.category === 'transport' ? item.end : item.start)));
    const occupied = day.items.filter(item => item.category !== 'transport' && !from.items.includes(item) && !to.items.includes(item))
      .reduce((sum, item) => sum + Math.max(0, Math.min(arrival, timeMinutes(item.end)) - Math.max(departure, timeMinutes(item.start))), 0);
    return { available: Math.max(0, arrival - departure - occupied), departure, arrival, arrivals };
  }
  if (shared.length) return { available: shared.reduce((sum, item) => sum + timeMinutes(item.end) - timeMinutes(item.start), 0), arrivals: [] };
}

export function scheduleRouteLegs(trip: SavedTrip, dayIndex: number, now = Date.now(), stops = dayRouteStops(trip, dayIndex)) {
  const day = trip.plan.days[dayIndex];
  return stops.slice(1).flatMap((to, index) => {
    const from = stops[index];
    const mode = suggestedRouteMode(from, to, trip.draft.transport, trip);
    if (isScheduledTransport(mode)) return [];
    const window = routeTimeWindow(day, from, to);
    const service = mode === 'shuttle' || mode === 'special_bus' ? mode : undefined;
    const query = service ? undefined : routeDirectionQuery(trip, from, to);
    if (!query && !service && from.place && to.place) return [];
    const route = query && savedDirection(trip.directions, query);
    const required = route && route.status !== 'error' && route.duration !== null ? Math.ceil(route.duration / 60) : undefined;
    return [{ from, to, mode, query, route, window, required, status: required === undefined ? 'missing' as const : directionFresh(route, now) ? 'ready' as const : 'stale' as const, service }];
  });
}

export function scheduleLegEndpoints({ from, to }: ReturnType<typeof scheduleRouteLegs>[number]) {
  return JSON.stringify([from.place?.id || from.lookupName || from.name, to.place?.id || to.lookupName || to.name]);
}

/** Activity editing also checks the named stops omitted from the map overview. */
export function scheduleActivityRouteLegs(trip: SavedTrip, dayIndex: number, now: number, editedOnly = false) {
  const primary = scheduleRouteLegs(trip, dayIndex, now);
  const day = trip.plan.days[dayIndex];
  const limitToEditedItems = editedOnly && day.scheduleEdited !== 'cross_day';
  if (limitToEditedItems && !day.items.some(item => item.scheduleEdited)) return primary;
  const represented = new Set(primary.map(scheduleLegEndpoints));
  const detail = scheduleRouteLegs(trip, dayIndex, now, detailedDayRouteStops(trip, dayIndex));
  return [...primary, ...detail.filter(leg => !represented.has(scheduleLegEndpoints(leg)) &&
    (!limitToEditedItems || leg.from.items.some(item => item.scheduleEdited) || leg.to.items.some(item => item.scheduleEdited)))];
}

export function scheduleRouteChecks(date: string, legs: ReturnType<typeof scheduleRouteLegs>): Check[] {
  const checks: Check[] = [], missing: string[] = [];
  for (const { from, to, window, required, status, service, mode } of legs) {
    const scope = `${date}:${from.key}:${to.key}`, label = `${from.name}→${to.name}`;
    if (service) checks.push({ severity: 'warning', code: 'route_time_service_pending', scope, message: `${date}「${label}」的${transportModeLabels[service]}时刻、候车或实际用时待核对。驾车耗时仅供参考。` });
    else if (status === 'missing') missing.push(label);
    else if (status === 'stale') checks.push({ severity: 'warning', code: 'route_time_stale', scope, message: `${date}「${label}」复用已存路线；耗时数据已过期，未视作最新交通条件。` });
    else if (window && mode==='walking' && required!==undefined && required>90 && required>3*Math.max(0,window.available)) checks.push({severity:'error',code:'route_time_conflict',scope,message:date+'「'+label+'」步行耗时异常（实际路线约需'+required+'分钟），请先核对同名地点和出入口。'});
    else if (window && required !== undefined && required > window.available) checks.push({ severity: 'error', code: 'route_time_conflict', scope, message: `${date}「${label}」实际路线约需${required}分钟，安排仅留${window.available}分钟，缺少${required - window.available}分钟；后续安排尚未通过衔接检查。` });
  }
  if (missing.length) checks.push({ severity: 'warning', code: 'route_time_missing', scope: date, message: `${date}有${missing.length}段主要接驳尚无完整位置或耗时依据（${missing.slice(0, 3).join('、')}${missing.length > 3 ? '等' : ''}）；暂不能确认衔接可行。` });
  return checks;
}

export function flexibleScheduleItems(trip: SavedTrip): Set<Activity> {
  const locked = new Set<Activity>(), fixed = verifiedFixedEvents(trip.plan, trip.draft);
  const retainedBookings = trip.plan.bookings.filter(booking => bookingLocked(trip, booking.id));
  const knownIds = new Set(retainedBookings.map(booking => booking.id));
  let unmatchedBooking = [...trip.bookedIds, ...trip.bookingPayments?.map(payment => payment.bookingId) || []].some(id => !knownIds.has(id));
  for (const booking of retainedBookings) {
    const entries = bookedActivityEntries(trip, booking);
    for (const { item } of entries) locked.add(item);
    if (booking.category === 'ticket' && !entries.length) unmatchedBooking = true;
  }
  return new Set(trip.plan.days.flatMap(day => day.items.filter(item =>
    (item.category === 'sight' || item.category === 'rest') && item.scheduleEdited !== 'explicit' && !unmatchedBooking && !locked.has(item) &&
    !item.bookingId && item.optionIndex === undefined && !item.costId && !item.costIncludedAt && ((item.cost === 0 && !item.sourceIds.length) ||
      (item.cost == null || item.cost===0) && /无需门票|免门票|免费开放/.test(item.description) && /小憩|缓步|漫步/.test(item.title+item.description)) &&
    /漫步|慢行|散步|步行游览|拍照|闲逛|自由活动|小憩|缓步/.test(item.title + item.description) &&
    !/预约|预订|已订|购票|定时|场次|开演|会议|会面|开放|闭馆|闭园|截止|\d{1,2}[:：]\d{2}/.test(item.title + item.description) &&
    !fixed.some(event => event.date === day.date && (event.location && (item.location + item.title + item.description).includes(event.location) || (item.title + item.description).includes(event.title)))
  )));
}

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
/** New-plan finishing only. Reserve an observed walk inside a free, unbooked
 * stroll. Never move fixed/paid activities, change the visit's end, or run on reopen. */
export function fitFlexibleRouteTimes(trip: SavedTrip, dates?: ReadonlySet<string>): SavedTrip {
  const next = structuredClone(trip), flexible = flexibleScheduleItems(next);
  next.plan.days.forEach((day, dayIndex) => {
    if (dates && !dates.has(day.date)) return;
    const stops = dayRouteStops(next, dayIndex);
    stops.slice(1).forEach((to, offset) => {
      const from = stops[offset], query = routeDirectionQuery(next, from, to);
      if (!query || query.mode !== 'walking' || day.items.length >= 20) return;
      const route = savedDirection(next.directions, query), window = routeTimeWindow(day, from, to);
      if (!route || route.status === 'error' || route.duration === null || !directionFresh(route) || !window || window.departure === undefined || window.arrival === undefined) return;
      const limit = next.draft.mobility?.maxWalkingMeters;
      const walking = measuredWalkingDistance(route);
      if (next.draft.mobility?.stepFree || limit !== undefined && (walking === undefined || walking > limit)) return;
      const required = Math.ceil(route.duration / 60), visit = window.arrivals.find(item => timeMinutes(item.start) === window.arrival);
      if (required <= window.available || !visit || visit.category !== 'sight' || !flexible.has(visit)) return;
      const end = window.departure + required, originalEnd = timeMinutes(visit.end);
      // Keep at least half the original visit and 30 minutes (15 for a short stroll). Any intervening
      // activity requires a proper replan, not an automatic timing edit.
      if (originalEnd - end < Math.max(/小憩|缓步/.test(visit.title+visit.description) ? 15 : 30, (originalEnd - window.arrival) / 2) || day.items.some(item => item !== visit && timeMinutes(item.start) < end && timeMinutes(item.end) > window.departure)) return;
      day.items.splice(day.items.indexOf(visit), 0, {
        start: clock(window.departure), end: clock(end), title: `步行前往${to.name}`, category: 'transport',
        description: `按已保存的高德步行路线预留${required}分钟（约${route.distance ?? '—'}米）；随后自由游览结束时间不变。`,
        location: `${from.name}→${to.name}`, transport: '步行', cost: 0, sourceIds: [], imageRefs: [],
      });
      visit.start = clock(end);
    });
  });
  return next;
}
