import { directionKey, directionTimingReady, savedDirection } from './directions';
import { hotelPropertyName, selectedHotel } from './hotels';
import { sameStayCity, segmentChoice, staySegmentKey } from './lodging';
import { scopedPlaceName, splitPlaceScope } from './place-identity';
import { placeLookupKey, resolvePlace, routeDirectionQuery, type RouteStop } from './route-map';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { scheduleRouteChecks, scheduleRouteLegs } from './route-timing';
import type { SavedTrip } from './types';

export function hotelConnectionState(trip: SavedTrip, now: number) {
  const keys = trip.localChange?.connectionStays;
  const segments = (trip.plan.stay.segments || []).filter(segment => !keys || keys.includes(staySegmentKey(segment)));
  const stays = segments.map(segment => ({ segment, hotel: segmentChoice(trip.plan, segment, trip.draft) }));
  const legacyHotel = trip.plan.stay.segments?.length ? undefined : selectedHotel(trip);
  const missingStay = keys ? keys.length !== stays.length || stays.some(stay => !stay.hotel)
    : !legacyHotel && (!stays.length || stays.some(stay => !stay.hotel));
  const missingPlaces = new Set<string>();
  const expectPlace = (hotel: NonNullable<ReturnType<typeof segmentChoice>>, city?: string) => {
    const name = scopedPlaceName(trip, hotelPropertyName(hotel), city);
    const place = resolvePlace(name, trip.sources, trip.placeLookups, 'hotel', city);
    if (!place || place.precision === 'city') missingPlaces.add(name);
  };
  for (const { segment, hotel } of stays) if (hotel) expectPlace(hotel, segment.city);
  if (legacyHotel) expectPlace(legacyHotel, legacyHotel.booking.city);

  const days = trip.plan.days.flatMap((day, index) => {
    const hotels = legacyHotel ? [legacyHotel] : stays.flatMap(({ segment, hotel }) =>
      hotel && segment.checkIn <= day.date && day.date <= segment.checkOut ? [hotel] : []);
    if (!hotels.length) return [];
    const hotelStop = (stop: RouteStop) => {
      const { name, city } = splitPlaceScope(stop.name);
      const locatedCity = city || stop.place?.city;
      return hotels.some(hotel => placeLookupKey(hotelPropertyName(hotel)) === placeLookupKey(name) &&
        (!locatedCity || !hotel.booking.city || sameStayCity(locatedCity, hotel.booking.city)));
    };
    const legs = scheduleRouteLegs(trip, index, now).filter(({ from, to }) =>
      [from, to, ...(to.incoming || [])].some(hotelStop));
    const queries = legs.flatMap(({ from, to, query, service }) => {
      const stops = [from, to, ...(to.incoming || []).filter(hotelStop)];
      const missing = stops.filter(stop => !stop.place || stop.place.precision === 'city');
      for (const stop of missing) missingPlaces.add(stop.lookupName || stop.name);
      const road = query || (service ? routeDirectionQuery(trip, from, to) : undefined);
      return road && !missing.length ? [road] : [];
    });
    return [{ queries, checks: scheduleRouteChecks(day.date, legs) }];
  });
  const boundaries = scheduleDayBoundaries(trip, now).filter(({ hotelNight }) => hotelNight &&
    (legacyHotel || stays.some(({ segment }) => segment.checkIn <= hotelNight && hotelNight < segment.checkOut)));
  for (const edge of boundaries) for (const name of edge.missingPlaces || []) missingPlaces.add(name);
  const queries = [...new Map([...days, ...boundaries].flatMap(edge => edge.queries).map(query => [directionKey(query), query])).values()];
  const missingRoutes = queries.filter(query => !directionTimingReady(savedDirection(trip.directions, query), now));
  const checks = [...days.flatMap(day => day.checks), ...boundaries.flatMap(edge => edge.check ? [edge.check] : [])];
  const mapReady = !missingStay && !missingPlaces.size && !missingRoutes.length;
  return { mapReady, timeReady: mapReady && !checks.length, missingStay, missingPlaces: [...missingPlaces], missingRoutes, checks };
}
