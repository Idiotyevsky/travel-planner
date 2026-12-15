import { resolveServiceStation } from './route-map';
import { flightClock, flightEndpointMatchesDay, mainlandFlightPlace } from './flight-clock';
import { flightDepartureTimes, flightProcedures } from './flight-procedures';
import { activityTransportMode, isScheduledTransport, linkedTransportOption, transportModeLabels } from './transport-mode';
import { namesTransportService, observedBoardingLead, transportStationsMatch, transportTimetable } from './transport-service';
import type { Check, SavedTrip } from './types';
import { timeMinutes } from './validation';

export function selectedTransportStations(trip: SavedTrip, now = Date.now()) {
  return trip.plan.bookings.flatMap(booking => {
    if (booking.category !== 'transport') return [];
    const selected = booking.options.filter(option => option.selected);
    const timetable = selected.length === 1 && transportTimetable(trip.sources, selected[0], now);
    if (!timetable || !timetable.fresh) return [];
    const { service, source } = timetable;
    return [service.departure, service.arrival].map(stop => ({ ...stop, bookingId: booking.id, sourceId: source.id, mode: service.mode,
      place: resolveServiceStation(trip, stop.station, service.mode) }));
  });
}

export function transportTimingChecks(trip: SavedTrip, now = Date.now()): Check[] {
  if (trip.kind !== 'ai') return [];
  return trip.plan.days.flatMap(day => day.items.flatMap((item, index): Check[] => {
    const mode = activityTransportMode(item, trip);
    if (!isScheduledTransport(mode)) return [];
    const scope = `${day.date}:${index}`, label = `${day.date}「${item.title}」`;
    const pending = (message: string): Check[] => [{ severity: 'warning', code: 'route_time_service_pending', scope, message: `${label}${message}` }];
    const option = linkedTransportOption(trip, item), timetable = option && transportTimetable(trip.sources, option, now);
    if (!timetable) return pending(`${transportModeLabels[mode]}的具体班次、站点或时刻缺少已读原文，前后接驳和按站点比较住宿待核对。`);
    const { service } = timetable, { departure, arrival } = service;
    const startsToday = day.date === departure.date, endsToday = day.date === arrival.date;
    const expected = [...(startsToday ? [departure.station] : []), ...(endsToday ? [arrival.station] : [])];
    if (!option?.selected || !transportStationsMatch(service, day.date, item.location) ||
        !namesTransportService(`${item.title} ${item.transport}`, service) || item.transportMode && item.transportMode !== service.mode) {
      return pending('日程中的班次、日期或站点与原文未对齐，前后接驳和按站点比较住宿待核对。');
    }
    if (timetable.conflicted) return pending('已读原文的当地时区不一致，接驳时间待重新核对。');
    if (!timetable.fresh) return pending('班次时刻已过复核期限，现有安排与原文可查，接驳时间待重新核对。');
    if (service.mode === 'air') {
      const timing = flightClock(service);
      const places = [departure, arrival].map(endpoint => resolveServiceStation(trip, endpoint.station, service.mode));
      const mainland = places.map(place => mainlandFlightPlace(place?.adcode));
      if (timing === 'unverified' || !timing && places.some((place, side) => place && !mainland[side]) ||
          timing && (startsToday && !flightEndpointMatchesDay(timing.departure, day, mainland[0]) ||
            endsToday && !flightEndpointMatchesDay(timing.arrival, day, mainland[1]))) {
        return pending('航站楼当地时区与行程时钟尚未对齐，不能确认值机、落地或接驳时间。');
      }
    }
    const flight = service.mode === 'air' && option && flightProcedures(trip.sources, option, service, now);
    if (flight && 'gap' in flight && flight.conflict) {
      return startsToday ? [{ severity: 'error', code: 'route_time_service_conflict', scope, message: `${label}${flight.gap}。` }] : [];
    }
    const windows = flight && !('gap' in flight) ? flight : undefined;
    if (startsToday && timeMinutes(item.start) > timeMinutes(departure.time) - (windows?.terminalArrivalLead ?? observedBoardingLead(service) ?? 0) ||
        endsToday && timeMinutes(item.end) < timeMinutes(arrival.time)) {
      if (startsToday && windows && timeMinutes(item.start) > timeMinutes(departure.time) - windows.terminalArrivalLead) {
        const times = flightDepartureTimes(service, windows);
        return [{ severity: 'error', code: 'route_time_service_conflict', scope,
          message: `${label}安排 ${item.start} 到航站楼，晚于建议到达时间 ${times.arrivalBy}；柜台值机 ${times.checkInBy} 截止，登机 ${times.boardBy} 截止。` }];
      }
      return [{ severity: 'error', code: 'route_time_service_conflict', scope, message: `${label}的安排与已读班次时刻不相容，无法确认赶上班次或完成下一段接驳。` }];
    }
    const missing = expected.filter(name => !resolveServiceStation(trip, name, mode));
    return [
      ...(missing.length ? pending(`的${missing.join('、')}尚未定位，市内接驳和按站点比较住宿待核对。`) : []),
      ...(startsToday && flight && 'gap' in flight ? pending(`${flight.gap}。`) : []),
      ...(endsToday && mode === 'air' && item.end === arrival.time ? pending('落地后的离机、取行李及走出航站楼时间尚未预留。') : []),
    ];
  }));
}
