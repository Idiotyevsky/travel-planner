import { adjustmentChanges } from './adjustment';
import { adjustmentCommitIssues } from './adjustment-transaction';
import { bookingFareConcerns } from './booking-fares';
import { reconcileBookingCosts } from './booking-ledger';
import { budgetCategory } from './budget-category';
import { directionFresh, measuredWalkingDistance, savedDirection, type DirectionQuery } from './directions';
import { flightClock, flightDisplayClocks, flightEndpointMatchesDay, mainlandFlightPlace } from './flight-clock';
import { flightTransferText } from './flight-connection';
import { flightDepartureTimes, transportDepartureWindow, type FlightWindows } from './flight-procedures';
import { checkHotelTiming } from './hotel-timing';
import { splitLocationNames } from './location-names';
import { resolvePlace, resolveServiceStation } from './route-map';
import { containsServiceId, flightTerminalKey, namesTransportService, transportServiceIds, transportServiceLabel, transportTimetable, verifyTransportService } from './transport-service';
import { activityTransportMode, isRoadReference, isScheduledTransport, roadTransportMode, transportModeLabels } from './transport-mode';
import { tripBudgetOverview } from './trip-budget';
import { checkRouteTimes } from './trip-validation';
import { sameJson } from './scoped-trip-change';
import { solveTripSchedule } from './schedule-solver';
import type { Place, RouteMode, SavedTrip, TransportSelection, TransportService, TravelPlan } from './types';
import { budgetKnownAmount, expenseTotal, transportSelectionSchema } from './types';
import { estimatedTotal, timeMinutes } from './validation';

type Booking = TravelPlan['bookings'][number];
type Item = TravelPlan['days'][number]['items'][number];
type Entry = { day: number; index: number; item: Item };
type Leg = {
  booking: Booking; before: Entry; after: Entry; outboundAnchor: Item; inboundAnchor: Item;
  departureStation: Place; arrivalStation: Place; prefix: number; suffix: number; incumbent: TransportService;
};
type Fare = Extract<ReturnType<typeof verifyTransportService>, { amount: number }>;
type Choice = Fare & { leg: Leg; index: number; delta: number; key: string; lead: number; flight?: FlightWindows; feeders?: Feeders };
type Feeders = { before: number; after: number };
type StationTarget = { name: string; city: string };

const transportScheduleLimits = { alternativesPerLeg: 2 } as const;
const confirmed = /已买|已购|已订|已付|已完成支付|用户.{0,8}指定|指定(?:车次|班次|航班)|锁定|不可更换|不能更换/;
const splitLocations = (item: Item) => splitLocationNames(item.location, item.category === 'transport');
const renderClock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const comparableName = (value: string) => value.normalize('NFKC').replace(/\s/g, '');
const airportName = (value: string) => comparableName(value).match(/^(.{2,}机场)/)?.[1].replace('国际', '');
const cityName = (value: string) => value.replace(/市$/, '');
const samePlace = (a: Place, b: Place) => a.id === b.id;
const sameServiceScope = (a: TransportService, b: TransportService) => a.mode === b.mode && a.fareClass === b.fareClass &&
  a.operator === b.operator && a.departure.date === b.departure.date && a.arrival.date === b.arrival.date;
const paired = (a: TransportService, b: TransportService, key: 'departure' | 'arrival') =>
  a[key].date === b[key].date && comparableName(a[key].station) === comparableName(b[key].station);
export const transportSelectionKey = (service: TransportService) => JSON.stringify([
  service.mode, service.operator, service.serviceId.toUpperCase(), service.fareClass,
  service.departure.date, comparableName(service.departure.station), service.arrival.date, comparableName(service.arrival.station),
  ...(service.segments ? [service.segments.map(segment => [segment.operator, segment.serviceId.toUpperCase(),
    segment.departure.date, comparableName(segment.departure.station), segment.arrival.date, comparableName(segment.arrival.station)])] : []),
]);
const duplicateReport = (booking: Booking, service: TransportService) =>
  booking.options.filter(({ transportService }) => transportService?.mode === service.mode &&
    transportService.operator === service.operator && transportServiceLabel(transportService) === transportServiceLabel(service) &&
      transportService.fareClass === service.fareClass).length !== 1;

function chinaTime(trip: SavedTrip, entry: Entry, place: Place) {
  const timezone = trip.plan.days[entry.day].timeZone;
  return mainlandFlightPlace(place.adcode) && (!timezone || ['Asia/Shanghai', 'PRC', 'Asia/Chongqing', 'Asia/Chungking', 'Asia/Harbin'].includes(timezone));
}

function usableEndpointClocks(trip: SavedTrip, service: TransportService, first: Entry, last: Entry, from: Place, to: Place) {
  const timing = service.mode === 'air' && flightClock(service);
  if (timing === 'unverified') return false;
  if (!timing) return chinaTime(trip, first, from) && chinaTime(trip, last, to);
  return flightEndpointMatchesDay(timing.departure, trip.plan.days[first.day], mainlandFlightPlace(from.adcode)) &&
    flightEndpointMatchesDay(timing.arrival, trip.plan.days[last.day], mainlandFlightPlace(to.adcode));
}

function itineraryLeg(trip: SavedTrip, booking: Booking, selected: number, service: TransportService): Leg | undefined {
  const references = trip.plan.days.flatMap((day, dayIndex) => day.items.flatMap((item, index) =>
    item.bookingId === booking.id ? [{ day: dayIndex, index, item }] : []));
  const first = references[0], last = references.at(-1);
  if (!first || !last || references.some(({ item }) => item.category !== 'transport' || item.optionIndex !== undefined && item.optionIndex !== selected ||
      !namesTransportService(item.title + ' ' + item.transport, service))) return;
  const firstDay = trip.plan.days[first.day], lastDay = trip.plan.days[last.day];
  if (firstDay.date !== service.departure.date || lastDay.date !== service.arrival.date) return;
  const from = comparableName(splitLocations(first.item)[0] || ''), to = comparableName(splitLocations(last.item).at(-1) || '');
  if (from !== comparableName(service.departure.station) || to !== comparableName(service.arrival.station)) return;
  if (first.day === last.day) {
    if (references.length !== 1 || splitLocations(first.item).length !== 2) return;
  } else if (references.length !== 2 || first.index !== firstDay.items.length - 1 || last.index !== 0 || last.day !== first.day + 1 ||
      timeMinutes(first.item.end) < 23 * 60 || timeMinutes(last.item.start) > 30 ||
      !trip.plan.nightAssignments?.some(night => night.date === firstDay.date && night.kind === 'transport' && night.bookingId === booking.id)) return;

  const outboundAnchor = firstDay.items[first.index - 1], inboundAnchor = lastDay.items[last.index + 1];
  const departureStation = resolveServiceStation(trip, service.departure.station, service.mode);
  const arrivalStation = resolveServiceStation(trip, service.arrival.station, service.mode);
  if (!outboundAnchor || !inboundAnchor || !departureStation || !arrivalStation ||
      cityName(departureStation.city!) === cityName(arrivalStation.city!) ||
      !usableEndpointClocks(trip, service, first, last, departureStation, arrivalStation)) return;
  const prefix = timeMinutes(service.departure.time) - timeMinutes(first.item.start);
  const suffix = timeMinutes(last.item.end) - timeMinutes(service.arrival.time);
  if (!Number.isFinite(prefix) || !Number.isFinite(suffix) || prefix < 0 || !prefix && service.mode !== 'air' || suffix < 0) return;
  return { booking, before: first, after: last, outboundAnchor, inboundAnchor, departureStation, arrivalStation, prefix, suffix, incumbent: service };
}

function feederQuery(trip: SavedTrip, item: Item, endpoint: Place, outbound: boolean) {
  const names = splitLocations(item);
  const raw = outbound ? names.at(-1) : names[0];
  const resolve = (value: string) => resolvePlace(value, trip.sources, trip.placeLookups, undefined, endpoint.city);
  const anchor = raw && resolve(raw);
  if (!anchor || anchor.precision === 'city' || !anchor.city || cityName(anchor.city) !== cityName(endpoint.city!)) return;
  const planned = activityTransportMode(item, trip);
  if (isRoadReference(planned) || isScheduledTransport(planned)) return;
  const mode: RouteMode | undefined = planned || roadTransportMode(item.transport) || roadTransportMode(trip.draft.transport);
  let from = outbound ? anchor : endpoint, to = outbound ? endpoint : anchor;
  let dedicated = false;
  if (samePlace(from, to)) {
    if (item.category !== 'transport' || names.length === 1) return { same: true, dedicated: false } as const;
    const other = resolve(outbound ? names[0] : names.at(-1)!);
    if (!other || names.length !== 2 || other.precision === 'city' || samePlace(other, endpoint)) return;
    from = outbound ? other : endpoint;
    to = outbound ? endpoint : other;
    dedicated = true;
  }
  if (!mode) return;
  return { query: { from, to, mode, city: endpoint.city!, cityd: endpoint.city! }, dedicated };
}

function connections(trip: SavedTrip, leg: Leg) {
  return [feederQuery(trip, leg.outboundAnchor, leg.departureStation, true),
    feederQuery(trip, leg.inboundAnchor, leg.arrivalStation, false)] as const;
}

const sameStationCity = (before: Place, after: Place) => !!before.city && !!after.city &&
  cityName(before.city) === cityName(after.city) && before.adcode?.slice(0, 2) === after.adcode?.slice(0, 2);
export const stationTargetName = ({ name, city }: StationTarget) => `${cityName(city)} · ${name}`;

function replacementLeg(trip: SavedTrip, leg: Leg, service: TransportService, allowStationChange: boolean) {
  const sameDeparture = paired(leg.incumbent, service, 'departure'), sameArrival = paired(leg.incumbent, service, 'arrival');
  if (!sameServiceScope(leg.incumbent, service) || !allowStationChange && (!sameDeparture || !sameArrival)) {
    return { gap: '涉及运营方、站点、日期或票种变化' } as const;
  }
  const oldClocks = leg.incumbent.mode === 'air' && flightClock(leg.incumbent);
  const newClocks = service.mode === 'air' && flightClock(service);
  const offsets = (clocks: typeof newClocks) => clocks && clocks !== 'unverified' ? [clocks.departure.offset, clocks.arrival.offset]
    : service.mode === 'air' && mainlandFlightPlace(leg.departureStation.adcode) && mainlandFlightPlace(leg.arrivalStation.adcode) ? [480, 480] : undefined;
  if (!sameJson(offsets(oldClocks), offsets(newClocks))) return { gap: '新旧航班的出发或到达时区依据不一致' } as const;
  const feederAttached = (anchor: Item, endpoint: string, outbound: boolean) => {
    const names = splitLocations(anchor);
    const name = outbound ? names.at(-1) : names[0];
    if (anchor.category !== 'transport' || !name) return false;
    if (names.length > 1 && comparableName(name) === comparableName(endpoint)) return true;
    const airport = service.mode === 'air' && airportName(endpoint);
    return !!airport && airport === airportName(name) && (names.length > 1 || /接机|送机|航站楼/.test(anchor.title + anchor.description));
  };
  if (!sameDeparture && feederAttached(leg.outboundAnchor, leg.incumbent.departure.station, true) ||
      !sameArrival && feederAttached(leg.inboundAnchor, leg.incumbent.arrival.station, false)) {
    return { gap: '原车站有单独安排的接驳活动，请先核对并调整这项接驳' } as const;
  }
  const request = `${trip.draft.notes} ${trip.draft.description}`;
  const explicitStation = (side: 'departure' | 'arrival', place: Place) => {
    const original = leg.incumbent[side].station;
    if (comparableName(request).includes(comparableName(original))) return true;
    if (service.mode !== 'air') return false;
    const airport = airportName(original);
    if (!airport) return false;
    const city = cityName(place.city!);
    const labels = [airport, airport.startsWith(city) ? airport.slice(city.length) : airport];
    const text = comparableName(request).replace(/国际机场/g, '机场').toUpperCase();
    if (airport !== airportName(service[side].station) && labels.some(label => label.length > 2 && text.includes(label))) return true;
    const terminal = flightTerminalKey(original)?.match(/T([1-9]\d?)$/)?.[1];
    return !!terminal && labels.some(label => label.length > 2 && [label + `T${terminal}`, label + `${terminal}号航站楼`,
      Number(terminal) <= 9 ? label + `${'一二三四五六七八九'[Number(terminal) - 1]}号航站楼` : ''].some(alias => alias && text.includes(alias)));
  };
  if (!sameDeparture && explicitStation('departure', leg.departureStation) || !sameArrival && explicitStation('arrival', leg.arrivalStation)) {
    return { gap: '旅行需求中已指定原车站，请先核对站点要求' } as const;
  }
  const places: StationTarget[] = [];
  const endpoint = (side: 'departure' | 'arrival', before: Place) => {
    const { station: name } = service[side];
    if (comparableName(name) === comparableName(leg.incumbent[side].station)) return before;
    const known = resolveServiceStation(trip, name, service.mode);
    const local = resolveServiceStation(trip, name, service.mode, before.city);
    if (!local && !known) places.push({ name, city: before.city! });
    return local || known;
  };
  const departureStation = endpoint('departure', leg.departureStation), arrivalStation = endpoint('arrival', leg.arrivalStation);
  if (departureStation && !sameStationCity(leg.departureStation, departureStation) ||
    arrivalStation && !sameStationCity(leg.arrivalStation, arrivalStation)) {
    return { gap: '新旧车站不在同一出发或到达城市，需先调整跨城行程' } as const;
  }
  if (departureStation && arrivalStation && !usableEndpointClocks(trip, service, leg.before, leg.after, departureStation, arrivalStation)) {
    return { gap: '航班当地时刻与当前行程日期或时区不一致' } as const;
  }
  if (sameDeparture && sameArrival) return { leg, places };
  return { leg: departureStation && arrivalStation ? { ...leg, departureStation, arrivalStation } : undefined, places };
}

function currentFeederRoute(trip: SavedTrip, query: DirectionQuery, now: number) {
  const record = savedDirection(trip.directions, query);
  return record?.status === 'ready' && record.duration !== null && Number.isFinite(record.duration) && record.duration > 0 &&
    record.parts.length > 0 && Date.parse(record.queriedAt) <= now && directionFresh(record, now) ? record : undefined;
}

function walkingFeederConflict(trip: SavedTrip, leg: Leg, now: number) {
  const limit = trip.draft.mobility?.maxWalkingMeters;
  if (limit === undefined) return;
  for (const connection of connections(trip, leg)) {
    const query = connection?.query;
    if (!query || (query.mode !== 'walking' && query.mode !== 'transit')) continue;
    const meters = measuredWalkingDistance(currentFeederRoute(trip, query, now), now);
    if (meters !== undefined && meters > limit) return `「${query.from.name} → ${query.to.name}」的步行距离为 ${meters} 米，超过已确认的 ${limit} 米上限`;
  }
}

export function transportSelectionGeography(trip: SavedTrip, selection: TransportSelection, now = Date.now()) {
  const matches = trip.plan.bookings.filter(item => item.category === 'transport' && item.id === selection.bookingId);
  const booking = matches[0], options = booking?.options || [];
  const selected = options.findIndex(option => option.selected), current = options[selected];
  const candidates = options.flatMap((option, index) => !option.selected && option.transportService && transportSelectionKey(option.transportService) === selection.serviceKey ? [index] : []);
  if (matches.length !== 1 || options.filter(option => option.selected).length !== 1 || candidates.length !== 1) throw new Error('班次候选或原选择已发生变化。');
  const index = candidates[0], incumbent = verifyTransportService(trip, current, now), target = verifyTransportService(trip, options[index], now);
  if ('gap' in incumbent) throw new Error(incumbent.gap);
  if ('gap' in target) throw new Error(target.gap);
  if (duplicateReport(booking, incumbent.service) || duplicateReport(booking, target.service) ||
      [selected, index].some(index => bookingFareConcerns(trip, booking, index, now).length)) throw new Error('班次、适用票价或值机条件仍待核对。');
  const leg = itineraryLeg(trip, booking, selected, incumbent.service);
  if (!leg) throw new Error('缺少原班次对应的车站或前后活动。');
  if (protectedChoice(trip, booking, leg)) throw new Error('原班次已指定、预订或付款。');
  const oldWindow = transportDepartureWindow(trip.sources, current, incumbent.service, now);
  const newWindow = transportDepartureWindow(trip.sources, options[index], target.service, now);
  if ('gap' in oldWindow && incumbent.service.mode !== 'air') throw new Error(`原班次${oldWindow.gap}。`);
  if ('gap' in newWindow) throw new Error(`候选班次${newWindow.gap}。`);
  if (newWindow.flight && !leg.suffix) throw new Error('原安排尚未预留落地后离机、提取行李及走出航站楼的时间。');
  if (hasStaleText(trip, booking, leg)) throw new Error('其他日程或说明已引用现选班次，请先核对相关安排。');
  const replacement = replacementLeg(trip, leg, target.service, true);
  if ('gap' in replacement) throw new Error(replacement.gap);
  const stations = [
    !paired(leg.incumbent, target.service, 'departure') ? { name: target.service.departure.station, city: leg.departureStation.city! } : undefined,
    !paired(leg.incumbent, target.service, 'arrival') ? { name: target.service.arrival.station, city: leg.arrivalStation.city! } : undefined,
  ].filter((station): station is StationTarget => !!station);
  const feeders = replacement.leg && connections(trip, replacement.leg);
  const paths = feeders?.flatMap(connection => connection?.query ? [connection.query] : []) || [];
  const ruleEvidence = [oldWindow, newWindow].map(window => 'gap' in window ? window.gap : window.flight?.evidence.map(({ source, quote }) => [source.id, source.queriedAt, quote]));
  const binding = [selection, incumbent.service, target.service, incumbent.partyFare, target.partyFare, leg.before, leg.after, leg.outboundAnchor, leg.inboundAnchor, trip.draft.transport, trip.draft.mobility, ruleEvidence];
  return { binding, stations, places: replacement.places, paths, missing: paths.filter(query => !currentFeederRoute(trip, query, now)),
    unresolved: !!feeders?.some(connection => !connection), ready: !!replacement.leg && !!measuredFeeders(trip, replacement.leg, now),
    walkingConflict: replacement.leg && walkingFeederConflict(trip, replacement.leg, now) };
}

/** The finishing pass asks for the same saved local legs used by the comparison. */
export function transportConnectionQueries(trip: SavedTrip, now: number): DirectionQuery[] {
  return trip.plan.bookings.filter(booking => booking.category === 'transport').flatMap(booking => {
    const index = booking.options.findIndex(option => option.selected);
    if (index < 0 || booking.options.filter(option => option.selected).length !== 1) return [];
    const timetable = transportTimetable(trip.sources, booking.options[index], now);
    const leg = timetable?.fresh && itineraryLeg(trip, booking, index, timetable.service);
    return leg ? connections(trip, leg).flatMap(connection => connection?.query ? [connection.query] : []) : [];
  });
}

function measuredFeeders(trip: SavedTrip, leg: Leg, now: number): Feeders | undefined {
  const minutes = connections(trip, leg).map((connection, index) => {
    if (!connection) return;
    if (!connection.query) return 0;
    const record = currentFeederRoute(trip, connection.query, now);
    if (!record) return;
    const limit = trip.draft.mobility?.maxWalkingMeters;
    if (limit !== undefined && (connection.query.mode === 'walking' || connection.query.mode === 'transit')) {
      const meters = measuredWalkingDistance(record, now);
      if (meters === undefined || meters > limit) return;
    }
    const required = Math.ceil(record.duration! / 60);
    if (!connection.dedicated) return required;
    const item = index === 0 ? leg.outboundAnchor : leg.inboundAnchor;
    return timeMinutes(item.end) - timeMinutes(item.start) >= required ? 0 : undefined;
  });
  if (minutes[0] !== undefined && minutes[1] !== undefined) return { before: minutes[0], after: minutes[1] };
}

function checkedTimes(leg: Leg, service: TransportService, feeders: Feeders, lead: number) {
  const start = timeMinutes(service.departure.time) - Math.max(leg.prefix, lead), end = timeMinutes(service.arrival.time) + leg.suffix;
  const outbound = timeMinutes(leg.outboundAnchor.end), inbound = timeMinutes(leg.inboundAnchor.start);
  const before = start - outbound - feeders.before, after = inbound - end - feeders.after;
  const withinDay = start >= 0 && end < 1440 &&
    (leg.before.day === leg.after.day ? start < end : start < timeMinutes(leg.before.item.end) && end > timeMinutes(leg.after.item.start));
  return { start, end, before, after, withinDay, ready: withinDay && before >= 0 && after >= 0 };
}

function protectedChoice(trip: SavedTrip, booking: Booking, leg: Leg) {
  if (trip.bookedIds.includes(booking.id) || trip.bookingPayments?.some(payment => payment.bookingId === booking.id)) return true;
  const request = `${trip.draft.notes} ${trip.draft.description}`;
  const planned = [leg.before.item, leg.after.item].map(item => `${item.title} ${item.description}`).join(' ');
  const matches = (value: string) => transportServiceIds(leg.incumbent).some(id => containsServiceId(value, id));
  return matches(request) || confirmed.test(planned + booking.strategy) ||
    trip.plan.fixedEvents?.some(event => matches(event.sourceText)) ||
    trip.draft.fixedCommitments?.some(event => event.kind === 'event' && matches(event.title));
}

function ledgerLines(trip: SavedTrip, id: string) {
  return trip.plan.budget.flatMap(row => (row.items || []).filter(line => line.costId === id).map(line => ({ row, line })));
}

function costIsBound(trip: SavedTrip, booking: Booking, option: Booking['options'][number], fare: Fare) {
  if (!option.costId) return false;
  const [entry, duplicate] = ledgerLines(trip, option.costId);
  const activities = trip.plan.days.flatMap(day => day.items).filter(item => item.bookingId === booking.id);
  return !!entry && !duplicate && budgetCategory(entry.row.category) === 'intercity' && expenseTotal([entry.line]) === fare.amount &&
    (fare.partyFare ? entry.line.quantity === 1 && sameJson(entry.line.partyFare, fare.partyFare.lines) :
      !entry.line.partyFare && entry.line.quantity === trip.draft.travelers && entry.line.unitPrice === option.price) &&
    !trip.plan.budget.some(row => row.unpricedItems?.some(line => line.costId === option.costId)) &&
    activities.length > 0 && activities.every(item => item.costId === option.costId);
}

function hasStaleText(trip: SavedTrip, booking: Booking, leg: Leg) {
  const services = transportServiceIds(leg.incumbent);
  return [trip.plan.summary, ...trip.plan.tips, booking.title, booking.strategy, booking.when, booking.alternative,
    ...trip.plan.budgetActions.flatMap(action => [action.title, action.tradeoff, action.instruction]),
    ...trip.plan.days.flatMap(day => [day.theme, ...day.items.filter(item => item.bookingId !== booking.id)
      .map(item => `${item.title} ${item.description}`)]),
  ].some(value => services.some(id => containsServiceId(value, id)));
}

function transportBookings(trip: SavedTrip) {
  return trip.plan.bookings.filter(booking => booking.category === 'transport' && booking.options.length > 1 &&
    (booking.options.some(option => option.transportService) || /高铁|火车|列车|动车|铁路|航班|机票|大交通|长途客运|公路客运|长途汽车|轮渡|客轮/.test(booking.title)));
}

function knownUnallocatedOutsideFare(trip: SavedTrip, booking: Booking) {
  const ids = new Set(booking.options.flatMap(option => option.costId || []));
  return trip.plan.budget.some(row => (budgetCategory(row.category) === 'intercity' ||
    booking.title.length >= 3 && row.category.includes(booking.title)) &&
    (row.amount === null || budgetKnownAmount(row) > 0 && !row.items?.length ||
      [...row.items || [], ...row.unpricedItems || []].some(line => !line.costId || ids.has(line.costId))));
}

function choicesFor(trip: SavedTrip, now: number, manual?: TransportSelection) {
  const groups: Choice[][] = [], gaps: string[] = [];
  let limited = false, timeConflict = false;
  const bookings = manual ? trip.plan.bookings.filter(booking => booking.category === 'transport' && booking.id === manual.bookingId) : transportBookings(trip);
  for (const booking of bookings) {
    const note = (reason: string) => gaps.push(`${booking.title}${reason}`);
    if (trip.plan.bookings.filter(value => value.id === booking.id).length !== 1) { note('预订编号重复'); continue; }
    const selected = booking.options.findIndex(option => option.selected);
    if (selected < 0 || booking.options.filter(option => option.selected).length !== 1) { note('现选班次不明确'); continue; }
    const current = booking.options[selected], incumbent = verifyTransportService(trip, current, now);
    if ('gap' in incumbent) { note(incumbent.gap); continue; }
    if (bookingFareConcerns(trip, booking, selected, now).length) { note('原班次票价待重新核对'); continue; }
    if (duplicateReport(booking, incumbent.service)) { note('现选车次与票种存在重复观察'); continue; }
    const leg = itineraryLeg(trip, booking, selected, incumbent.service);
    if (!leg) { note('缺少已绑定到具体站点、当地日期、时区或前后活动的行程记录'); continue; }
    const window = transportDepartureWindow(trip.sources, current, incumbent.service, now);
    if ('gap' in window && incumbent.service.mode !== 'air') { note(`原班次${window.gap}`); continue; }
    if (incumbent.service.mode === 'air' && !leg.suffix) { note('原安排尚未预留落地后离机、提取行李及走出航站楼的时间'); continue; }
    const feeders = measuredFeeders(trip, leg, now);
    timeConflict ||= 'gap' in window || !!feeders && !checkedTimes(leg, incumbent.service, feeders, window.lead).ready;
    if (!feeders && !manual) note('接驳缺少近期同方向的可用路线耗时');
    if (protectedChoice(trip, booking, leg)) { note('已有指定班次、预订或实付记录'); continue; }
    const bound = costIsBound(trip, booking, current, incumbent);
    const simpleOutside = manual && !trip.draft.includeTransport && !knownUnallocatedOutsideFare(trip, booking);
    if (!bound && !simpleOutside || !manual && !trip.draft.includeTransport) { note('原票价与独立账本明细的归属仍待核对'); continue; }
    if (hasStaleText(trip, booking, leg)) { note('其他日程或说明已引用现选班次'); continue; }
    const alternatives = booking.options.flatMap((option, index): Choice[] => {
      if (index === selected) return [];
      if (manual && (!option.transportService || transportSelectionKey(option.transportService) !== manual.serviceKey)) return [];
      if (bookingFareConcerns(trip, booking, index, now).length) { note(`候选「${option.name}」票价待重新核对`); return []; }
      const target = verifyTransportService(trip, option, now);
      if ('gap' in target) { note(`候选「${option.name}」${target.gap}`); return []; }
      if (duplicateReport(booking, target.service)) {
        note(`候选「${option.name}」存在重复或冲突的班次观察`);
        return [];
      }
      const window = transportDepartureWindow(trip.sources, option, target.service, now);
      if ('gap' in window) { note(`候选「${option.name}」${window.gap}`); return []; }
      const replacement = replacementLeg(trip, leg, target.service, !!manual);
      if ('gap' in replacement) { note(`候选「${option.name}」${replacement.gap}`); return []; }
      if (!replacement.leg) { note(`候选「${option.name}」的${replacement.places.map(stationTargetName).join('、')}尚未定位`); return []; }
      const newFeeders = measuredFeeders(trip, replacement.leg, now);
      if (!newFeeders) {
        const conflict = walkingFeederConflict(trip, replacement.leg, now);
        note(`候选「${option.name}」${conflict || '的接驳缺少近期同方向的可用路线耗时或步行距离'}`);
        if (manual) return [];
      }
      const timing = checkedTimes(replacement.leg, target.service, newFeeders || { before: 0, after: 0 }, window.lead);
      if (!timing.withinDay) { note(`候选「${option.name}」接驳或停留时间不足`); return []; }
      return [{ ...target, leg: replacement.leg, index, delta: target.amount - incumbent.amount,
        key: `${booking.id}:${index}`, lead: window.lead, flight: window.flight, feeders: newFeeders }];
    }).sort((a, b) => a.delta - b.delta || a.index - b.index);
    limited ||= alternatives.length > transportScheduleLimits.alternativesPerLeg;
    if (alternatives.length) groups.push(alternatives.slice(0, transportScheduleLimits.alternativesPerLeg));
  }
  return { groups, gaps, limited, timeConflict };
}

export function planningTransportChoices(trip: SavedTrip, now: number) {
  return choicesFor(trip, now);
}

function applyChoice(trip: SavedTrip, { leg, index, service, lead, flight, partyFare }: Choice) {
  const booking = trip.plan.bookings.find(item => item.id === leg.booking.id)!;
  booking.options.forEach((option, optionIndex) => { option.selected = optionIndex === index; });
  const start = renderClock(timeMinutes(service.departure.time) - Math.max(leg.prefix, lead));
  const end = renderClock(timeMinutes(service.arrival.time) + leg.suffix);
  const departure = trip.plan.days[leg.before.day].items[leg.before.index];
  const arrival = trip.plan.days[leg.after.day].items[leg.after.index];
  if (!paired(leg.incumbent, service, 'departure') || !paired(leg.incumbent, service, 'arrival')) {
    const oldDeparture = leg.incumbent.departure.station, oldArrival = leg.incumbent.arrival.station;
    if (booking.title.includes(oldDeparture) && booking.title.includes(oldArrival)) {
      booking.title = booking.title.replace(oldDeparture, service.departure.station).replace(oldArrival, service.arrival.station);
    }
    departure.location = departure === arrival ? `${service.departure.station}→${service.arrival.station}` : service.departure.station;
    if (arrival !== departure) arrival.location = service.arrival.station;
  }
  departure.start = start;
  arrival.end = end;
  const vehicle = service.mode === 'rail' ? '列车' : transportModeLabels[service.mode];
  const title = `乘${transportServiceLabel(service)}${departure === arrival ? '' : '夜间'}${service.segments ? '联程' : ''}${vehicle}`;
  const departureVerb = flight ? '起飞' : '发车';
  const airport = flight && flightDepartureTimes(service, flight);
  const procedures = airport ? `建议 ${airport.arrivalBy} 前到达航站楼，柜台值机截止 ${airport.checkInBy}，登机截止 ${airport.boardBy}。计划保留落地后 ${leg.suffix} 分钟离开航站楼。` : '';
  const clocks = flightDisplayClocks(service);
  const departureClock = `${service.departure.date} ${service.departure.time}${clocks ? `（${clocks.departure}）` : ''}`;
  const arrivalClock = `${service.arrival.date} ${service.arrival.time}${clocks ? `（${clocks.arrival}）` : ''}`;
  const transfer = flight?.transfer && service.segments ? `在 ${service.segments[0].arrival.station} 到达，转至 ${service.segments[1].departure.station}。${flightTransferText(flight.transfer)}。` : '';
  const description = `${departureClock}从${service.departure.station}${departureVerb}，${arrivalClock}到${service.arrival.station}，票种${service.fareClass}。${transfer}${procedures}实际余票和付款金额待订购时核对。`;
  for (const item of new Set([departure, arrival])) {
    item.optionIndex = index;
    item.title = item === departure ? title : `${title}到达`;
    item.description = description;
    item.transport = vehicle;
    if (item.transportMode || service.mode !== 'rail') item.transportMode = service.mode;
    item.sourceIds = [...new Set([service.sourceId, ...(flight?.evidence || []).map(({ source }) => source.id), ...(partyFare?.lines || []).map(line => line.sourceId)])];
    delete item.imageRefs;
  }
}

function timeChecks(trip: SavedTrip, now: number) {
  return [...checkRouteTimes(trip, now), ...checkHotelTiming(trip)];
}

export function planningTransportLabels(choices: Choice[]) {
  return choices.map(({ leg, service }) => `${leg.booking.title}采用${transportServiceLabel(service)} ${service.fareClass}`);
}

export function planningTransportReview(trip: SavedTrip, choices: Choice[], now: number) {
  const issues: string[] = [], routes: DirectionQuery[] = [];
  const measured = new Set<string>();
  for (const { leg, index, service } of choices) {
    const booking = trip.plan.bookings.find(item => item.id === leg.booking.id)!;
    const window = transportDepartureWindow(trip.sources, booking.options[index], service, now);
    if ('gap' in window) { issues.push(`「${service.serviceId}」${window.gap}。`); continue; }
    const current = itineraryLeg(trip, booking, index, service);
    const feeders = current && measuredFeeders(trip, current, now);
    if (!current || !feeders) {
      issues.push(`「${service.serviceId}」前后接驳缺少近期同方向的可用路线耗时或步行距离。`);
      if (current) routes.push(...connections(trip, current).flatMap(connection => connection?.query && !currentFeederRoute(trip, connection.query, now) ? [connection.query] : []));
      continue;
    }
    const timing = checkedTimes(current, service, feeders, window.lead);
    connections(trip, current).forEach(connection => {
      if (connection?.query) measured.add(`${connection.query.from.name} → ${connection.query.to.name}`);
    });
    if (!timing.withinDay) issues.push(`「${service.serviceId}」的班次时段无法对应当天安排。`);
    if (timing.before < 0) issues.push(`「${service.serviceId}」发车前接驳缺少 ${-timing.before} 分钟。`);
    if (timing.after < 0) issues.push(`「${service.serviceId}」到站后接驳缺少 ${-timing.after} 分钟。`);
  }
  return { issues, routes, measured };
}

export function applyPlanningTransport(trip: SavedTrip, choices: Choice[]) {
  if (!choices.length) return trip;
  const next = structuredClone(trip);
  const ledgerOutsideChoices = (value: SavedTrip, excluding: Set<string>) => value.plan.budget.map(({ amount, items, ...row }) => {
    const kept = items?.filter(line => !line.costId || !excluding.has(line.costId));
    return { ...row, items: kept, amount: items?.length === kept?.length ? amount : undefined };
  });
  const retired = new Set(choices.map(({ leg }) => leg.booking.options.find(option => option.selected)!.costId!));
  choices.forEach(choice => applyChoice(next, choice));
  const protectedIds = [...new Set([...next.bookedIds, ...(next.bookingPayments || []).map(payment => payment.bookingId)])];
  const ledgerChecks = reconcileBookingCosts(next.plan, next.sources, next.draft, protectedIds);
  const added = new Set<string>();
  for (const choice of choices) {
    const { leg, index } = choice;
    const booking = next.plan.bookings.find(item => item.id === leg.booking.id)!;
    const option = booking.options[index];
    if (!option.costId || !costIsBound(next, booking, option, choice)) return;
    added.add(option.costId);
  }
  if (ledgerChecks.some(check => check.scope && added.has(check.scope)) || [...retired].some(id => !added.has(id) && ledgerLines(next, id).length) ||
      JSON.stringify(ledgerOutsideChoices(trip, retired)) !== JSON.stringify(ledgerOutsideChoices(next, added))) return;
  return next;
}

export function transportSelectionComparison(trip: SavedTrip, bookingId: string, now = Date.now()) {
  const booking = trip.plan.bookings.find(item => item.category === 'transport' && item.id === bookingId);
  const option = booking?.options.find(item => item.selected);
  if (!booking || !option) return;
  const proof = verifyTransportService(trip, option, now);
  if ('gap' in proof) return;
  const leg = itineraryLeg(trip, booking, booking.options.indexOf(option), proof.service);
  const feeders = leg && measuredFeeders(trip, leg, now);
  const window = transportDepartureWindow(trip.sources, option, proof.service, now);
  const timing = !('gap' in window) && leg && feeders && checkedTimes(leg, proof.service, feeders, window.lead);
  const flight = !('gap' in window) && window.flight && {
    ...flightDepartureTimes(proof.service, window.flight), exitMinutes: leg?.suffix, transfer: window.flight.transfer,
  };
  return { ...proof, before: timing ? timing.before : undefined, after: timing ? timing.after : undefined, feeders, flight: flight || undefined };
}

function keepTransportScope(stored: SavedTrip, original: SavedTrip, candidate: SavedTrip, choice: Choice) {
  const id = choice.leg.booking.id;
  const before = choice.leg.booking.options.find(option => option.selected)!;
  const updated = candidate.plan.bookings.find(booking => booking.id === id)!;
  const previousLine = before.costId && ledgerLines(original, before.costId)[0];
  if (previousLine && ledgerLines(stored, before.costId!).length !== 1) throw new Error('原票价还没有对应的本机费用明细，请先核对账本。');
  const raw = stored.plan.bookings.find(booking => booking.id === id);
  if (!raw || stored.updatedAt !== original.updatedAt ||
    !sameJson(raw.options.map(option => option.transportService && transportSelectionKey(option.transportService)),
      updated.options.map(option => option.transportService && transportSelectionKey(option.transportService)))) {
    throw new Error('原班次记录已有更新，请从当前行程重新选择。');
  }
  const bookings = stored.plan.bookings.map(booking => booking !== raw ? booking : {
    ...booking, title: updated.title, options: booking.options.map((option, index) => ({
      ...option, selected: updated.options[index].selected, costId: updated.options[index].costId ?? option.costId,
    })),
  });
  const budget = stored.plan.budget.map(row => {
    if (!before.costId || !row.items?.some(line => line.costId === before.costId)) return row;
    const [replacement, duplicate] = ledgerLines(candidate, updated.options[choice.index].costId || '');
    if (!replacement || duplicate || replacement.row.category !== row.category ||
        ledgerLines(stored, before.costId).length !== 1) throw new Error('票价无法唯一对应到原费用行，请先核对账本。');
    const items = row.items.map(line => line.costId === before.costId ? replacement.line : line);
    return { ...row, items, amount: row.incomplete || row.unpricedItems?.length ? null : expenseTotal(items) };
  });
  const days = stored.plan.days.map((day, index) => {
    const previous = original.plan.days[index], next = candidate.plan.days[index];
    if (sameJson(previous, next)) return day;
    if (day.date !== previous?.date || next?.date !== previous.date || !sameJson(day.items.map(item => [item.title, item.start, item.end, item.location, item.bookingId]),
      previous.items.map(item => [item.title, item.start, item.end, item.location, item.bookingId]))) {
      throw new Error('受影响日程已有更新，请从当前行程重新选择。');
    }
    return { ...day, items: day.items.map((item, position) => {
      const changed = next.items[position];
      if (item.bookingId === id) {
        const { imageRefs: _images, ...content } = item;
        const { title, description, location, transport, transportMode, optionIndex, cost, costId, costIncludedAt, sourceIds } = changed;
        return { ...content, start: changed.start, end: changed.end, title, description, location, transport, transportMode, optionIndex, cost, costId, costIncludedAt, sourceIds };
      }
      if (sameJson(previous.items[position], changed)) return item;
      return { ...item, start: changed.start, end: changed.end };
    }) };
  });
  const budgetStrategy = previousLine && stored.plan.budgetStrategy ? { ...stored.plan.budgetStrategy,
    allocations: stored.plan.budgetStrategy.allocations.map(allocation => {
      if (budgetCategory(allocation.category) !== 'intercity') return allocation;
      const selected = budget.filter(row => budgetCategory(row.category) === 'intercity').reduce((sum, row) => sum + budgetKnownAmount(row), 0);
      return { ...allocation, selected: Math.round(selected * 100) / 100, remaining: Math.round((allocation.target - selected) * 100) / 100 };
    }),
  } : stored.plan.budgetStrategy;
  return { ...stored, plan: { ...stored.plan, bookings, budget, days, budgetStrategy } };
}

export function buildTransportSelectionProposal(trip: SavedTrip, request: TransportSelection, now = Date.now(), stored = trip) {
  const selection = transportSelectionSchema.parse(request);
  const { groups, gaps } = choicesFor(trip, now, selection);
  const choice = groups[0]?.[0];
  if (!choice?.feeders) throw new Error(gaps[0] || '这条班次已被采用、候选已变化，或缺少可替换的行程记录。');
  const { leg, service, feeders } = choice;
  const previousOption = leg.booking.options.find(option => option.selected)!;
  const withLedger = !!previousOption.costId && ledgerLines(trip, previousOption.costId).length > 0;
  let candidate: SavedTrip | undefined;
  if (withLedger) {
    candidate = applyPlanningTransport({ ...trip, draft: { ...trip.draft, includeTransport: true } }, [choice]);
    if (candidate) candidate.draft = trip.draft;
  } else {
    candidate = structuredClone(trip);
    applyChoice(candidate, choice);
    const entries = candidate.plan.days.flatMap(day => day.items.filter(item => item.bookingId === leg.booking.id)
      .map(item => ({ item, date: day.date })));
    const costId = candidate.plan.bookings.find(item => item.id === leg.booking.id)?.options[choice.index]?.costId;
    entries.forEach(({ item }, index) => {
      item.cost = index ? null : choice.amount;
      item.costId = costId;
      item.costIncludedAt = index ? entries[0].date : undefined;
    });
  }
  if (!candidate) throw new Error('替代票价无法与原费用明细逐项对应。');
  const dates = [...new Set([service.departure.date, service.arrival.date])];
  const outbound = candidate.plan.days[leg.before.day].items[leg.before.index - 1];
  const inbound = candidate.plan.days[leg.after.day].items[leg.after.index + 1];
  const timing = checkedTimes(leg, service, feeders, choice.lead);
  const bounds = new Map([[outbound, { endBy: timing.start - feeders.before }], [inbound, { startAtLeast: timing.end + feeders.after }]]);
  candidate = solveTripSchedule(candidate, { now, dates, adjustmentBase: trip, adjustableItems: new Set(bounds.keys()), bounds }).trip;
  const comparison = transportSelectionComparison(candidate, selection.bookingId, now);
  if (comparison?.before === undefined || comparison.after === undefined) throw new Error('替换后的时刻或前后接驳缺少可用依据。');
  if (comparison.before < 0 || comparison.after < 0) {
    const sides = [comparison.before < 0 ? `出发接驳缺少 ${-comparison.before} 分钟` : '',
      comparison.after < 0 ? `到站后接驳缺少 ${-comparison.after} 分钟` : ''].filter(Boolean);
    throw new Error(`「${service.serviceId}」${sides.join('，')}。请核对前后活动或另选班次。`);
  }
  const originalIssues = new Set(timeChecks(trip, now).map(check => check.message));
  const newTiming = timeChecks(candidate, now).filter(check => !originalIssues.has(check.message));
  const price = (amount: number) => `¥${Math.round(amount * 100) / 100}`;
  const changes = [`全部同行人票价 ${price(choice.amount - choice.delta)} → ${price(choice.amount)}`,
    ...adjustmentChanges(trip, candidate.draft, candidate.plan)];
  const lastAdjustment: NonNullable<SavedTrip['lastAdjustment']> = {
    title: `改用 ${transportServiceLabel(service)} ${service.fareClass}`, instruction: `采用 ${service.departure.date} ${service.departure.station} → ${service.arrival.station} 的 ${transportServiceLabel(service)} 候选。`,
    requestedAt: new Date(now).toISOString(), status: 'applied', disposition: 'committed', operation: 'itinerary',
    beforeTotal: estimatedTotal(trip.plan), afterTotal: estimatedTotal(candidate.plan), changes,
    issues: newTiming.filter(check => check.severity === 'warning').map(check => check.message),
  };
  candidate = { ...candidate, lastAdjustment };
  const issues = [...new Set([...newTiming.filter(check => check.severity === 'error').map(check => check.message), ...adjustmentCommitIssues(trip, candidate, now)])];
  if (issues.length) throw new Error(issues.join('；'));
  const result = keepTransportScope(stored, trip, candidate, choice);
  return { ...result, lastAdjustment, checks: result.checks.filter(check => check.code !== 'external_transport_schedule_choice' ||
    !containsServiceId(check.message, leg.incumbent.serviceId)) };
}

export function assertTransportSelectionReview(current: SavedTrip, result: SavedTrip, selection: TransportSelection) {
  const verified = buildTransportSelectionProposal(current, selection);
  const change = (trip: SavedTrip) => ({
    selected: trip.plan.bookings.find(booking => booking.id === selection.bookingId)?.options.filter(option => option.selected)
      .map(option => [option.transportService, option.price, option.costId]),
    slots: trip.plan.days.map(day => [day.date, day.items.map(item => [item.title, item.location, item.start, item.end, item.cost, item.costIncludedAt,
      item.bookingId === selection.bookingId ? [item.description, item.sourceIds] : undefined])]),
    partyFare: trip.plan.budget.flatMap(row => row.items || []).filter(line => line.partyFare && trip.plan.bookings.some(booking =>
      booking.id === selection.bookingId && booking.options.some(option => option.selected && option.costId === line.costId))).map(line => line.partyFare),
    issues: trip.lastAdjustment?.issues, totals: tripBudgetOverview(trip),
  });
  if (!sameJson(change(verified), change(result))) throw new Error('班次、接驳或费用已变化，请重新核对草案后再采用。');
}

