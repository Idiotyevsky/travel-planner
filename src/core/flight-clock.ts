import { dateNumber } from './dates';
import type { TransportService } from './types';

const minute = 60_000;
const clockWithOffset = /(?<!\d)((?:[01]\d|2[0-3]):[0-5]\d)(?!\d)(\s*(?:\(\s*)?(?:当地(?:时间)?\s*)?(?:UTC|GMT)\s*([+−-])(\d{1,2})(?::?([0-5]\d))?(?![\d:])(?:\s+([A-Za-z_]+\/[A-Za-z0-9_+\-/]+))?\s*\)?)/gi;

/** Remove offset text from timetable columns while keeping clock positions. */
export function flightClockColumns(row: string) {
  return row.replace(clockWithOffset, (_, time: string, annotation: string) => time + ' '.repeat(annotation.length));
}

function offsetMinutes(sign: string, hours: string, minutes = '0') {
  const offset = Number(hours) * 60 + Number(minutes);
  return offset <= 14 * 60 ? (sign === '+' ? offset : -offset) : undefined;
}

function flightUtcOffsetLabel(offset: number) {
  const absolute = Math.abs(offset);
  return `UTC${offset < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
}

function zoneFormatter(zone: string) {
  return new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' });
}

function zoneOffset(formatter: Intl.DateTimeFormat, instant: number) {
  const name = formatter.formatToParts(instant).find(part => part.type === 'timeZoneName')?.value;
  if (name === 'GMT') return 0;
  const parts = name?.match(/^GMT([+-])(\d{1,2})(?::(\d{2}))?$/);
  if (parts) return offsetMinutes(parts[1], parts[2], parts[3]);
}

/** A civil-date window that may contain a clock change is not linear in HH:mm. */
export function stableDayUtcOffset(date: string, zone: string) {
  try {
    const formatter = zoneFormatter(zone);
    const midnight = dateNumber(date);
    const offsets = new Set([-14, -8, -2, 4, 10, 16, 22, 28, 34, 38].map(hour =>
      zoneOffset(formatter, midnight + hour * 60 * minute)));
    if (offsets.size === 1) return offsets.values().next().value;
  } catch { return undefined; }
}

type EndpointClock = { offset: number; zone?: string };
type FlightClockInput = Pick<TransportService, 'departure' | 'arrival' | 'quote' | 'segments'>;
type FlightClock = { departure: EndpointClock; arrival: EndpointClock; duration: number };
export function flightLocalMinute(point: TransportService['departure'], offset: number) {
  const [h, m] = point.time.split(':').map(Number);
  return dateNumber(point.date) / minute + h * 60 + m - offset;
}

export function flightClock(service: FlightClockInput): FlightClock | 'unverified' | undefined {
  if (service.segments) {
    const [first, second] = service.segments;
    const inbound = flightClock(first), onward = flightClock(second);
    if (!inbound || inbound === 'unverified' || !onward || onward === 'unverified') return 'unverified';
    const duration = flightLocalMinute(service.arrival, onward.arrival.offset) - flightLocalMinute(service.departure, inbound.departure.offset);
    if (!(duration > 0)) return 'unverified';
    return { departure: inbound.departure, arrival: onward.arrival, duration };
  }
  const row = service.quote.normalize('NFKC').replace(/(?<!\d)(\d):([0-5]\d)(?!\d)/g, '0$1:$2');
  const tags = [...row.matchAll(clockWithOffset)];
  if (!tags.length && !/\b(?:UTC|GMT)\b/i.test(row)) return;
  if (tags.length !== 2 || /\b(?:UTC|GMT)\b/i.test(flightClockColumns(row))) return 'unverified';
  const endpoints = [service.departure, service.arrival].map((point, index) => {
    const [, time, , sign, hour, minutes, zone] = tags[index];
    const offset = offsetMinutes(sign, hour, minutes);
    if (time !== point.time || offset === undefined) return;
    const instant = flightLocalMinute(point, offset);
    if (zone) {
      try {
        if (zoneOffset(zoneFormatter(zone), instant * minute) !== offset) return;
      } catch { return undefined; }
    }
    return { offset, zone, instant };
  });
  const [departure, arrival] = endpoints;
  if (!departure || !arrival) return 'unverified';
  const duration = arrival.instant - departure.instant;
  if (!(duration > 0)) return 'unverified';
  return { departure: { offset: departure.offset, zone: departure.zone }, arrival: { offset: arrival.offset, zone: arrival.zone }, duration };
}

export function flightEndpointMatchesDay(clock: EndpointClock, day: { date: string; timeZone?: string }, mainland: boolean) {
  if (mainland && clock.offset !== 480) return false;
  const zone = day.timeZone || clock.zone;
  return zone ? stableDayUtcOffset(day.date, zone) === clock.offset : mainland;
}

export function mainlandFlightPlace(adcode?: string) {
  return /^[1-6]\d{5}$/.test(adcode || '');
}

export function flightDisplayClocks(service: TransportService) {
  const timing = service.mode === 'air' && flightClock(service);
  return timing && timing !== 'unverified' ? {
    departure: `当地 ${flightUtcOffsetLabel(timing.departure.offset)}`,
    arrival: `当地 ${flightUtcOffsetLabel(timing.arrival.offset)}`,
    duration: timing.duration,
  } : undefined;
}
