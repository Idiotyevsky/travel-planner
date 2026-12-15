import { hotelCandidates, selectedHotel, hotelPropertyName, hotelForDate, type HotelCandidate } from './hotels';
import { splitLocationNames } from './location-names';
import type { SavedTrip, TravelPlan } from './types';
import { linkedTransportOption } from './transport-mode';
import { containsServiceId, transportTimetable } from './transport-service';

type Activity = TravelPlan['days'][number]['items'][number];
/** Options in older plans sometimes contain different actual hotels under one budget heading. */
export function hotelMapName(trip: SavedTrip, candidate: HotelCandidate | undefined = selectedHotel(trip)): string | undefined {
  if (!candidate) return;
  return hotelPropertyName(candidate);
}
/** All actual properties, including alternatives; room variants share one POI. */
export function hotelMapNames(trip: SavedTrip, segmentKey?: string): string[] {
  return [...new Set(hotelCandidates(trip, segmentKey).map(candidate => hotelMapName(trip, candidate)).filter((name): name is string => !!name))];
}
export function mapLocationName(trip: SavedTrip, value: string, item: Activity, date?: string): string {
  const selected = date ? hotelForDate(trip, date, /退房|取.*行李/.test(item.title)) : selectedHotel(trip), hotel = selected ? hotelMapName(trip, selected) : undefined;
  if (hotel && (value === selected?.booking.title || /^(?:酒店|住宿处|住宿周边|住宿区域|青旅)(?:[（(].*)?$/.test(value) || /^(?:请尽快锁定|返回|回)(?:酒店|青旅)/.test(value))) return hotel;
  if (item.category === 'sight' || item.category === 'transport') {
    let name = value.replace(/[（(][^）)]*(?:公交|直通车|摆渡|活动区域|在途|途中|列车)[^）)]*[）)]/g, '').trim();
    if (item.category === 'sight') { name = name.replace(/[（(].*?[）)]/g, '').split(/[\/、]/)[0].replace(/(?:一带|周边)$/, '').trim(); name = name.match(/([一-龥]{1,2}门广场)/)?.[1] || name; }
    return name;
  }
  return value;
}
/** An overnight arrival belongs on the arrival city's daily map, without repeating yesterday's departure. */
export function dailyTransportNames(trip: SavedTrip, item: Activity, dayIndex: number, names: string[]): string[] {
  const option = linkedTransportOption(trip, item);
  const timetable = option && transportTimetable(trip.sources, option);
  if (timetable && containsServiceId(`${item.title} ${item.transport}`, timetable.service.serviceId)) {
    const { departure, arrival } = timetable.service, day = trip.plan.days[dayIndex]?.date;
    if (departure.date !== arrival.date && names.every(name => name === departure.station || name === arrival.station)) {
      if (day === departure.date && names.includes(departure.station)) return [departure.station];
      if (day === arrival.date && names.includes(arrival.station)) return [arrival.station];
    }
  }
  if (item.category !== 'transport' || !/列车|高铁|动车|硬卧|软卧|火车/.test(item.transport)) return names;
  const text = `${item.title} ${item.description}`, train = text.match(/\b[GDZTKCYSL]\d{1,4}\b/i)?.[0];
  const relevant = trip.plan.days.flatMap(day => day.items).filter(other => other.category === 'transport' && (train ? `${other.title} ${other.description} ${other.transport}`.includes(train) : true));
  const stations = [...new Set(relevant.flatMap(other => splitLocationNames(other.location, true)).filter(name => /^.{2,}(?:站|机场)$/.test(name)))];
  const normalized = names.map(name => {
    const matches = stations.filter(station => station.startsWith(name.replace(/市$/, '')));
    return !/站|机场/.test(name) && matches.length === 1 ? matches[0] : name;
  });
  const prior = trip.plan.days[dayIndex - 1]?.items.some(other => other.category === 'transport' && (train ? `${other.title} ${other.description} ${other.transport}`.includes(train) : /夜车|过夜|夜间|在途/.test(`${other.title} ${other.description}`)));
  return prior && /抵|到达/.test(text) && /继续|在途|途中|前日|昨|夜|跨夜/.test(text) ? normalized.slice(-1) : normalized;
}
