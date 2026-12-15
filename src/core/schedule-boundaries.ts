import type { Check, Place, RouteMode, SavedTrip, TravelPlan } from './types';
import { dateNumber } from './dates';
import { directionFresh, savedDirection, type DirectionQuery } from './directions';
import { hotelForDate, hotelPropertyName } from './hotels';
import { contextCities } from './location-names';
import { nightCoverage } from './night-coverage';
import { splitPlaceScope } from './place-identity';
import { overnightTransport } from './plan-consistency';
import { dayRouteStops, resolvePlace, routeDirectionQuery, type RouteStop } from './route-map';
import { timeMinutes } from './validation';
import { activityTransportMode, isScheduledTransport, roadTransportMode } from './transport-mode';
import { transportTimetable } from './transport-service';
import { flightClock, flightEndpointMatchesDay, mainlandFlightPlace, stableDayUtcOffset } from './flight-clock';

type Day = TravelPlan['days'][number];
type Item = Day['items'][number];
const minute = 60_000, dayMinutes = 24 * 60;
const narrowOvernightMargin = 180;

export type DayBoundary = {
  before: number;
  offset?: number;
  minimum?: number;
  available?: number;
  queries: DirectionQuery[];
  check?: Check;
  hotelNight?: string;
  missingPlaces?: string[];
};

function normalizedCity(value = '') {
  const names = contextCities(value);
  return names.length === 1 ? names[0].replace(/市$/, '') : '';
}

function cityOf(day: Day, item: Item, stop?: RouteStop) {
  const city = stop?.place?.city || splitPlaceScope(stop?.name || item.location).city;
  return normalizedCity(city || (item.category === 'transport' ? undefined : day.city));
}

function dayUtcOffset(day: Day, place?: Place) {
  // Older records can only inherit China time from a saved administrative POI.
  const observedOffset = place?.adcode && /^[1-8]\d{5}$/.test(place.adcode) ? 480 : undefined;
  if (!day.timeZone) return observedOffset;
  const minutes = stableDayUtcOffset(day.date, day.timeZone);
  return observedOffset === undefined || observedOffset === minutes ? minutes : undefined;
}

function samePlace(from: RouteStop, to: RouteStop) {
  return from.place && to.place && (from.place.id === to.place.id || from.place.longitude === to.place.longitude && from.place.latitude === to.place.latitude);
}

const vehicle = /火车|列车|高铁|动车|硬卧|软卧|夜车|卧铺|航班|机场|夜航|飞机|\b[GDZTKCYSL]\d{1,4}\b/;

/** Adjacent days may constrain each other only through saved, applicable facts. */
export function scheduleDayBoundaries(trip: SavedTrip, now: number): DayBoundary[] {
  const days = trip.plan.days, nights = new Map(nightCoverage(trip.plan, trip.draft).map(night => [night.date, night]));
  if (days.length < 2) return [];
  const stops = days.map((_, index) => dayRouteStops(trip, index));
  return days.slice(0, -1).flatMap((left, before) => {
    const right = days[before + 1], departure = left.items.at(-1), arrival = right.items[0], night = nights.get(left.date);
    if (!departure || !arrival || dateNumber(right.date) - dateNumber(left.date) !== dayMinutes * minute) return [];
    const from = stops[before].filter(stop => stop.items.includes(departure)).at(-1);
    const to = stops[before + 1].find(stop => stop.items.includes(arrival));
    const fromCity = cityOf(left, departure, from), toCity = cityOf(right, arrival, to);
    const acrossCities = !!fromCity && !!toCity && fromCity !== toCity;
    const scope = `${left.date}:${right.date}`, label = `${left.date} 至 ${right.date}「${from?.name || fromCity || departure.title} → ${to?.name || toCity || arrival.title}」`;
    const pending = (reason: string, queries: DirectionQuery[] = [], stale = false): DayBoundary => ({ before, queries, check: { severity: 'warning', scope, code: stale ? 'route_time_stale' : 'route_time_missing', message: `${label}${reason}。` } });
    const previousZone = dayUtcOffset(left, from?.place), nextZone = dayUtcOffset(right, to?.place);
    const offset = previousZone !== undefined && nextZone !== undefined ? dayMinutes + previousZone - nextZone : undefined;
    const elapsed = timeMinutes(arrival.start) - timeMinutes(departure.end), available = offset !== undefined && Number.isFinite(elapsed) ? offset + elapsed : undefined;
    const review = acrossCities || available !== undefined && available < narrowOvernightMargin;
    const measured = (minimum: number, queries: DirectionQuery[]): DayBoundary => {
      const check = available === undefined ? undefined : minimum > available ? {
        severity: 'error' as const, code: 'route_time_cross_day_conflict', scope,
        message: `${label}跨日衔接需要至少${minimum}分钟，当前仅有${Math.max(0, available)}分钟，缺少${minimum - available}分钟。`,
      } : undefined;
      return { before, offset, available, minimum, queries, check };
    };
    const crossing = overnightTransport(trip.plan, left, right, night?.kind === 'transport' ? night.bookingId : undefined);
    if (crossing) {
      const option = crossing.option, mode = option?.transportService?.mode;
      if (option?.transportService && mode === 'air') {
        const clocks = flightClock(option.transportService);
        if (clocks) {
          const timetable = transportTimetable(trip.sources, option, now);
          if (clocks === 'unverified' || !timetable?.fresh ||
            !flightEndpointMatchesDay(clocks.departure, left, mainlandFlightPlace(from?.place?.adcode)) ||
            !flightEndpointMatchesDay(clocks.arrival, right, mainlandFlightPlace(to?.place?.adcode))) {
            return [pending('跨夜航班的两端当地日期和时区仍待核对')];
          }
          // The itinerary's midnight fragments are local display boundaries.
          // The verified flight spans them and has no intervening ground route.
          return [{ before, queries: [] }];
        }
      }
      if (option && (mode === 'coach' || mode === 'ferry') && !transportTimetable(trip.sources, option, now)?.fresh) {
        return [pending('跨夜客运班次已配对，仍需核对适用时刻的原文和时效')];
      }
      return [available === undefined ? pending('跨夜车段已配对，仍需确认两端当地时区') : measured(0, [])];
    }
    if (night?.kind === 'transport') return [pending('尚未在午夜两侧找到同一车次或同一已选班次')];

    // A daytime rail or flight has its own service window. City labels on the
    // two days do not by themselves prove the last or first endpoint of that leg.
    const hotelNight = night?.kind === 'hotel' ? left.date : undefined;
    const hotelBoundary = (boundary: DayBoundary, missingPlaces?: string[]): DayBoundary => hotelNight ? { ...boundary, hotelNight, missingPlaces } : boundary;
    if (!from || !to || !from.place || !to.place || from.place.precision === 'city' || to.place.precision === 'city') return acrossCities || hotelNight && review
      ? [hotelBoundary(pending('跨日衔接的实际起讫位置待核对'), [from, to].flatMap(stop => stop && (!stop.place || stop.place.precision === 'city') ? [stop.lookupName || stop.name] : []))] : [];
    if (night?.kind !== 'hotel' && samePlace(from, to)) return available === undefined ? [] : [measured(0, [])];
    if (acrossCities && [departure, arrival].some(item => isScheduledTransport(activityTransportMode(item, trip)) || vehicle.test(item.title + item.transport))) {
      return [pending('班次与前后活动之间的具体接驳及用时待核对')];
    }
    const mode: RouteMode | undefined = roadTransportMode(trip.draft.transport);
    if (!mode) return review ? [hotelBoundary(pending('跨日衔接的交通方式及时刻待核对'))] : [];
    if (night?.kind === 'self_arranged') return review ? [pending('住宿自理，夜间停留位置和跨日衔接待核对')] : [];
    const route = [from];
    if (night?.kind === 'hotel') {
      const hotel = hotelForDate(trip, left.date);
      if (!hotel || night.bookingId && hotel.booking.id !== night.bookingId) return review ? [hotelBoundary(pending('过夜酒店的选择与接驳待核对'))] : [];
      const name = hotelPropertyName(hotel);
      const place = resolvePlace(name, trip.sources, trip.placeLookups, 'hotel', night.city);
      if (!place || place.precision === 'city') return review ? [hotelBoundary(pending('夜间住宿的位置还未确认'), [name])] : [];
      const lodging = { key: place.id, name, place, category: 'hotel', items: [] };
      if (!samePlace(lodging, from) && !samePlace(lodging, to)) route.push(lodging);
    }
    route.push(to);
    const queries = route.slice(1).flatMap((stop, index) => {
      const query = routeDirectionQuery(trip, route[index], stop, mode);
      return query ? [query] : [];
    });
    if (!queries.length) return available === undefined ? [] : [hotelBoundary(measured(0, []))];
    // Query a saved gap only for a known cross-city move or an overnight
    // boundary with a narrow margin. Same-city open nights at ordinary times
    // can reuse existing data without duplicating routine map work.
    const records = queries.map(query => savedDirection(trip.directions, query));
    if (!review && !records.some(Boolean)) return [];
    if (available === undefined) return [hotelBoundary(pending('当地时区或跨日时刻待核对', queries))];
    if (records.some(record => record?.status !== 'ready' || record.duration === null || !Number.isFinite(record.duration) || (record.duration ?? -1) < 0)) return [hotelBoundary(pending('跨日交通耗时待核对', queries))];
    if (records.some(record => !directionFresh(record, now))) return [hotelBoundary(pending('跨日路线耗时已过期，需要重新核对', queries, true))];
    return [hotelBoundary(measured(records.reduce((total, record) => total + Math.ceil(record!.duration! / 60), 0), queries))];
  });
}
