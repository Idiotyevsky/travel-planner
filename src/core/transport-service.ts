import { dateNumber } from './dates';
import { factValidity } from './evidence-freshness';
import { evidencePageKey } from './evidence-sources';
import { flightClock, flightClockColumns, flightLocalMinute } from './flight-clock';
import { compactQuote, yuanAmounts } from './price-evidence';
import type { PartyFareLine, SavedTrip, Source, TransportService, TravelPlan, TripDraft } from './types';
import { safeUrl, timeMinutes } from './validation';
import { splitLocationNames } from './location-names';
import { splitPlaceScope } from './place-identity';
import type { TransportResearchLeg } from './trip-route';
import { hasChildren } from './travel-party';

type Option = TravelPlan['bookings'][number]['options'][number];
const millisecondsPerDay = 86_400_000;
const railId = /^[GDZTKCYSL]\d{1,4}$/;
const airId = /^(?:[A-Z][A-Z0-9]|\d[A-Z])\d{3,4}$/;
const airIds = /(?:^|[^A-Z0-9])((?:[A-Z][A-Z0-9]|\d[A-Z])\d{3,4})(?![A-Z0-9])/gi;
const railSeat = /^(?:商务座|特等座|一等座|二等座|高级软卧|软卧|硬卧|软座|硬座|无座)(?:上铺|中铺|下铺)?$/;
const airSeat = /^(?:经济舱|高端经济舱|超级经济舱|公务舱|商务舱|头等舱)$/;
const roadWaterId = /^(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const coachSeat = /^(?:成人票|成人全价票|全价票|普通座|标准座|商务座|卧铺|成人座票)$/;
const ferrySeat = /^(?:成人票|成人全价票|全价票|普通座|普通舱|标准舱|商务舱|头等舱|一等舱|二等舱|三等舱|甲板席)$/;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalize = (text: string) => text.normalize('NFKC').trim();
const shortTime = (text: string) => text.replace(/(?<!\d)(\d):([0-5]\d)(?!\d)/g, '0$1:$2');
const fullDates = /(?<!\d)(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})(?:\s*日)?(?!\d)/g;
const clock = /(?<!\d)(?:[01]\d|2[0-3]):[0-5]\d(?!\d)/g;
const unboundAmount = /起\s*$|起价|起售|最低价|预估|约\s*[¥￥]|优惠|折扣|折后|学生票|儿童(?:优惠|全价)?票|婴儿票|全程合计|半价|会员|候补|无票|售罄|已售完|税费另计|不含税|另收|合计|总价|定金|押金/;
const otherSameRowService = /(?:^|[^A-Z0-9])([GDZTKCYSL]\d{1,4}|[A-Z][A-Z0-9]\d{3,4})(?![A-Z0-9])/gi;
const roadWaterLabels = /(?:班次(?:号)?|车次(?:号)?|船班(?:号)?|航次(?:号)?)\s*[:#]?\s*([A-Z0-9]+(?:-[A-Z0-9]+)*)(?![A-Z0-9-])/gi;
const seatText = /高级软卧|高端经济舱|超级经济舱|头等舱|商务舱|公务舱|经济舱|商务座|特等座|一等座|二等座|软卧|硬卧|软座|硬座|无座|成人全价票|成人座票|成人票|全价票|普通座|标准座|普通舱|标准舱|[一二三]等舱|甲板席|卧铺|儿童票|学生票|老人票/g;
const genericStops = /^(?:出发|到达|始发|终点|目的地|机场|航站楼|车站|火车站|汽车站|客运站|客运中心|码头|港口|客运码头|港|上车点|下车点)(?:[A-Z0-9])?$/;

export function containsServiceId(value: string, serviceId: string) {
  return new RegExp(`(?:^|[^A-Z0-9-])${escapeRegExp(serviceId)}(?![A-Z0-9-])`, 'i').test(normalize(value));
}

export function roadWaterServiceIds(value: string) {
  return [...normalize(value).matchAll(roadWaterLabels)].map(match => match[1].toUpperCase());
}

export function flightServiceIds(value: string) {
  return [...value.matchAll(airIds)].map(match => match[1].toUpperCase());
}

export const transportServiceIds = (service: TransportService) => service.segments ?
  service.segments.map(leg => leg.serviceId.toUpperCase()) : [service.serviceId.toUpperCase()];

export const transportServiceLabel = (service: TransportService) => transportServiceIds(service).join(' / ');

export function flightSegmentText(leg: NonNullable<TransportService['segments']>[number]) {
  const { departure, arrival } = leg;
  return `${leg.serviceId} ${leg.operator} · ${departure.date} ${departure.time} ${departure.station} → ${arrival.date} ${arrival.time} ${arrival.station}（两端当地时间）`;
}

export function namesTransportService(value: string, service: TransportService) {
  return transportServiceIds(service).every(id => containsServiceId(value, id));
}

export function hasTransportOperator(row: string, operator: string) {
  return new RegExp(`(?:^|[\\s|,;:]|(?:实际)?承运(?:方|人)|运营方)${escapeRegExp(normalize(operator))}(?=$|[\\s|,;:])`).test(row);
}

export function flightTerminalKey(value: string): string | undefined {
  const parts = normalize(value).replace(/\s/g, '').toUpperCase().match(/^(.{2,}机场)(?:T([1-9]\d?)(?:航站楼)?|([1-9]\d?|[一二三四五六七八九])号航站楼|(航站楼))$/);
  if (!parts) return;
  const [, airport, digit, ordinal, main] = parts;
  const number = digit || (ordinal && (/^\d/.test(ordinal) ? ordinal : '一二三四五六七八九'.indexOf(ordinal) + 1));
  return main ? `${airport}航站楼` : `${airport}T${number}`;
}

export function flightAirportKey(value: string) {
  return flightTerminalKey(value)?.replace(/(?:T[1-9]\d?|航站楼)$/, '');
}

function connectionResearchWindow(row: string, from: string, to: string) {
  if (!/联程/.test(row) || !singleFlightTicket(row) || incompleteFlight.test(row) || row.length > 1200) return;
  const fragments = row.split(/[|；;]/).filter(fragment => flightServiceIds(fragment).length);
  if (fragments.length !== 2 || flightServiceIds(row).length !== 2) return;
  const terminal = '([\\p{Script=Han}]{2,}机场\\s*(?:T[1-9]\\d?(?:航站楼)?|[1-9一二三四五六七八九]号航站楼|航站楼))';
  const leg = new RegExp(`(\\d{4}-\\d{2}-\\d{2}).{1,100}?\\s${terminal}\\s*(\\d{2}:\\d{2})\\s*(?:→|➜|⟶|->)\\s*(\\d{4}-\\d{2}-\\d{2})\\s*${terminal}\\s*(\\d{2}:\\d{2})(?!\\d)`, 'u');
  const [inbound, onward] = fragments.map(quote => {
    const match = flightClockColumns(quote).match(leg);
    if (!match) return;
    const [, aDate, aStation, aTime, bDate, bStation, bTime] = match;
    const departure = { date: aDate, station: aStation, time: aTime }, arrival = { date: bDate, station: bStation, time: bTime };
    const timing = flightClock({ departure, arrival, quote });
    if (timing && timing !== 'unverified') return { departure, arrival, timing };
  });
  if (!inbound || !onward || !inbound.departure.station.startsWith(from) || !onward.arrival.station.startsWith(to)) return;
  const hub = flightAirportKey(inbound.arrival.station);
  if (!hub || hub !== flightAirportKey(onward.departure.station) ||
      flightLocalMinute(inbound.arrival, inbound.timing.arrival.offset) >= flightLocalMinute(onward.departure, onward.timing.departure.offset)) return;
  return { departure: inbound.departure, arrival: onward.arrival };
}

/** Research takes place before the actual stations or ticket product are selected. */
export function transportResearchSlots(source: Source, leg: TransportResearchLeg, draft: TripDraft) {
  const from = escapeRegExp(leg.from.replace(/市$/, ''));
  const to = escapeRegExp(leg.to.replace(/市$/, ''));
  const stationSuffix = '(?:[\\p{Script=Han}]{0,10}(?:机场\\s*(?:T[1-9]\\d?(?:航站楼)?|[1-9一二三四五六七八九]号航站楼|航站楼)?|站|航站楼|码头|客运中心|港))?';
  const route = new RegExp(`${from}${stationSuffix}(?:\\s+(?:[01]\\d|2[0-3]):[0-5]\\d)?\\s*(?:→|➜|⟶|->|开往|至|到)\\s*(?:\\d{4}-\\d{2}-\\d{2}\\s*)?${to}${stationSuffix}(?=$|[\\s|,：:]|到达|抵达)`, 'u');
  const alignDate = (passage: string) => shortTime(normalize(passage)).replace(fullDates, (_, year: string, month: string, day: string) =>
    `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
  const fit = (departureDate: string, departureTime: string, arrivalDate: string, arrivalTime: string) => departureDate >= draft.startDate && arrivalDate <= draft.endDate &&
    (leg.boundary !== 'departure' || departureDate === draft.startDate && departureTime >= draft.startTime) &&
    (leg.boundary !== 'return' || arrivalDate === draft.endDate && arrivalTime <= draft.endTime);
  const connected = (source.content || '').split(/\r?\n/).flatMap(line => {
    const itinerary = connectionResearchWindow(alignDate(line), leg.from.replace(/市$/, ''), leg.to.replace(/市$/, ''));
    if (!itinerary) return [];
    const { departure, arrival } = itinerary;
    return fit(departure.date, departure.time, arrival.date, arrival.time) ? [`${departure.date} ${departure.time}`] : [];
  });
  const headerText = alignDate(`${source.title || ''}\n${(source.content || '').slice(0, 600)}`);
  const headerDates = [...new Set([...headerText.matchAll(fullDates)].map(match => `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`).filter(date => Number.isFinite(dateNumber(date)) && date >= draft.startDate && date <= draft.endDate))];
  const pageDate = headerDates.length === 1 ? headerDates[0] : undefined;
  const direct = (source.content || '').split(/[\n。；;]/).flatMap(passage => {
    const quote = alignDate(passage);
    const row = flightClockColumns(quote);
    if (!row || row.length > 400 || /未开行|未取得|未确认|尚待|已停运|暂停|(?:班次|列车|航班)取消|取消(?:本|该|此)?(?:班次|列车|航班)|仅示例|示意|历史|仅供参考/.test(row) || !route.test(row)) return [];
    const serviceIds = /航站楼|航班|机场|起飞/.test(row) ? flightServiceIds(row) : row.match(otherSameRowService) || [];
    const roadWater = /客运|长途汽车|大巴|轮渡|渡轮|客轮|客船|船班|航次/.test(row);
    if (serviceIds.length > 1 || serviceIds.length !== 1 && !(roadWater && roadWaterServiceIds(row).length === 1)) return [];
    const times = [...row.matchAll(clock)];
    const dates = [...row.matchAll(fullDates)].map(match => ({ index: match.index, date: `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}` }));
    if (times.length !== 2 || dates.length > 2 || dates.some(({ date }) => !Number.isFinite(dateNumber(date)))) return [];
    if (!dates.length && !pageDate) return [];
    const [depart, arrive] = times;
    const [start, end] = dates.length ? dates : [{ index: -1, date: pageDate! }, undefined];
    if (start.index > depart.index || end && (end.index <= depart.index || end.index > arrive.index)) return [];
    const nextDay = /次日|翌日|\+\s*1/.test(row);
    const arrivalDate = end?.date ?? (nextDay ? new Date(dateNumber(start.date) + millisecondsPerDay).toISOString().slice(0, 10) : start.date);
    const dayOffset = (dateNumber(arrivalDate) - dateNumber(start.date)) / millisecondsPerDay;
    const air = /航班|机场|航站楼|起飞/.test(row);
    const timing = air && flightClock({ quote, departure: { date: start.date, time: depart[0], station: '' },
      arrival: { date: arrivalDate, time: arrive[0], station: '' } });
    if (timing === 'unverified' || timing && !end || nextDay && dayOffset !== 1 ||
        !timing && (dayOffset < 0 || dayOffset > 1 || nextDay && !dayOffset || !dayOffset && arrive[0] <= depart[0])) return [];
    return fit(start.date, depart[0], arrivalDate, arrive[0]) ? [`${start.date} ${depart[0]}`] : [];
  });
  return [...new Set([...connected, ...direct])];
}

export function transportStationsMatch(service: TransportService, date: string, location: string) {
  const names = splitLocationNames(location, true).map(name => splitPlaceScope(name).name.normalize('NFKC').trim());
  const { departure, arrival } = service;
  const startsToday = date === departure.date, endsToday = date === arrival.date;
  const from = departure.station.normalize('NFKC'), to = arrival.station.normalize('NFKC');
  if (!startsToday && !endsToday) return false;
  if (names.length === 2) return names[0] === from && names[1] === to;
  return names.length === 1 && startsToday !== endsToday && names[0] === (startsToday ? from : to);
}

export function specificServiceStation(value: string, mode: TransportService['mode']) {
  const name = normalize(value);
  if (genericStops.test(name) || /待定|待核|未知|附近|周边/.test(name)) return false;
  if (mode === 'air') return !!flightTerminalKey(name) || /机场$/.test(name);
  return mode === 'coach' ? /站$|客运中心$|客运枢纽$/.test(name) : mode === 'ferry' ? /码头$|港$|客运中心$|客运站$/.test(name) : /站$|机场$|航站楼$/.test(name);
}

function stationIndex(row: string, station: string) {
  const name = escapeRegExp(normalize(station));
  const matches = [...row.matchAll(new RegExp(
    `(?:^|[\\s|,;:/→>]|从|抵达|到达|开往)(${name})(?=$|[\\s|,;:/→>]|\\d{1,2}:|发车|出发|到达)`, 'g',
  ))];
  if (matches.length !== 1) return -1;
  return matches[0].index! + matches[0][0].length - matches[0][1].length;
}

function observedTimes(row: string, service: TransportService) {
  const withoutOffsets = service.mode === 'air' ? flightClockColumns(row) : row;
  const dated = withoutOffsets.replace(fullDates, (_, year: string, month: string, day: string) => `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
  const times = [...dated.matchAll(clock)];
  const dates = [...dated.matchAll(/\d{4}-\d{2}-\d{2}/g)];
  const [fromTime, toTime] = times;
  const [fromDate, toDate] = dates;
  const { departure, arrival } = service;
  if (times.length !== 2 || fromTime[0] !== departure.time || toTime[0] !== arrival.time || dates.length < 1 || dates.length > 2 ||
      fromDate[0] !== departure.date || fromDate.index > fromTime.index || (toDate?.[0] || fromDate[0]) !== arrival.date) return false;
  if (departure.date !== arrival.date && (!toDate || toDate.index < fromTime.index || toDate.index > toTime.index)) return false;
  const timing = service.mode === 'air' && flightClock({ ...service, quote: row });
  if (timing === 'unverified' || timing && (!toDate || toDate.index < fromTime.index || toDate.index > toTime.index)) return false;
  if (/次日|翌日|\+\s*1/.test(dated) && dateNumber(arrival.date) - dateNumber(departure.date) !== millisecondsPerDay) return false;
  // Each clock must belong to its own endpoint. Check the two complete
  // spans so the destination cannot borrow a departure in a second column.
  const fromStation = stationIndex(dated, departure.station), toStation = stationIndex(dated, arrival.station);
  if (fromStation < 0 || toStation <= fromStation || fromStation >= toTime.index || toStation <= fromTime.index) return false;
  const direction = dated.slice(fromStation + normalize(departure.station).length, toStation);
  if (/←|<[-—]/.test(direction)) return false;
  if (/→|➜|⟶|[-—]>|开往|\s至\s/.test(direction)) return true;
  const separation = Math.min(toStation, toTime.index);
  return /出发|始发|发车/.test(dated.slice(0, separation)) && /到达|抵达|终到/.test(dated.slice(separation - 2));
}

const incompleteFlight = /代码共享|共享航班|实际承运方待核|经停|自行中转|自助中转|分开出票|分别出票|分开购票|分开预订|两张客票|非联程|由乘客自行|行李自理|取消(?:班次|航班)|(?:航班|班次)取消/;
export function singleFlightTicket(row: string) {
  return /同一张?(?:联程)?客票|一张(?:联程)?客票|单张(?:联程)?客票/.test(row) &&
    !/并非|不是同一|不属于同一|不在同一|并不是|非同一|无同一|不提供联程|分开(?:出票|购票|订购|预订)|分别出票|两张客票|自行中转|自助中转/.test(row);
}

function connectionRow(row: string, service: TransportService) {
  const legs = service.segments!;
  if (!/联程/.test(row) || !singleFlightTicket(row) || incompleteFlight.test(row)) return;
  const [first, second] = legs.map(leg => compactQuote(normalize(leg.quote)));
  const product = compactQuote(row);
  const start = product.indexOf(first), next = product.indexOf(second);
  if (start < 0 || next < start + first.length || product.indexOf(first, start + 1) >= 0 || product.indexOf(second, next + 1) >= 0) return;
  const listed = flightServiceIds(row);
  if (listed.length !== 2 || listed.some((id, index) => id !== legs[index].serviceId.toUpperCase())) return;
  const confirmed = legs.every(leg => !/联程|中转/.test(leg.quote) && !incompleteFlight.test(leg.quote) &&
    serviceRow(leg.quote, { ...leg, serviceId: leg.serviceId.toUpperCase(), mode: 'air', sourceId: service.sourceId, fareClass: service.fareClass }));
  if (confirmed) return row;
}

function serviceRow(line: string, service: TransportService) {
  if (line.length > 1200) return;
  const row = shortTime(normalize(line));
  if (service.segments) return connectionRow(row, service);
  if (!containsServiceId(row, service.serviceId) || !observedTimes(row, service)) return;
  if (service.operator && !hasTransportOperator(row, service.operator)) return;
  const roadWater = service.mode === 'coach' || service.mode === 'ferry';
  const listedIds = roadWater ? roadWaterServiceIds(row) : service.mode === 'air' ? flightServiceIds(row) : [...row.matchAll(otherSameRowService)].map(match => match[1].toUpperCase());
  if (listedIds.some(id => id !== service.serviceId)) return;
  if (roadWater && (!listedIds.includes(service.serviceId) ||
      !(service.mode === 'coach' ? /公路客运|长途客运|长途汽车|客运班车|客运大巴|长途大巴|汽车班次/ : /轮渡|渡轮|客轮|客船|船班|航次/).test(row))) return;
  return row;
}

function sameFlightClocks(service: TransportService, row: string) {
  if (service.mode !== 'air') return true;
  const expected = flightClock(service), observed = flightClock({ ...service, quote: row });
  if (expected === 'unverified' || observed === 'unverified') return false;
  if (!expected || !observed) return expected === observed;
  return expected.departure.offset === observed.departure.offset && expected.arrival.offset === observed.arrival.offset;
}

function observedServiceRow(source: Source, service: TransportService) {
  const quote = compactQuote(normalize(service.quote));
  const matches = (source.content || '').split(/\r?\n/).map(normalize).filter(line => compactQuote(line) === quote);
  return matches.length === 1 ? serviceRow(matches[0], service) : undefined;
}

function exactServiceFare(row: string, service: TransportService, amount: number) {
  const prices = yuanAmounts(row);
  if (prices.length !== 1 || prices[0] !== amount || unboundAmount.test(row)) return false;
  if (service.segments && (!/(?:每人|单人|\/人|成人(?:全价)?票)/.test(row) || /单段|第[一二12]段(?:票价|费用)|续程另(?:收|付|购|计)/.test(row))) return false;
  return inclusiveAirFare(row, service) && exactSeat(row, service);
}

function inclusiveAirFare(row: string, service: TransportService) {
  return service.mode !== 'air' || /(?:已含|包含|含)[^。；;]{0,16}(?:税费|民航发展基金)[^。；;]{0,18}燃油附加费|(?:已含|包含|含)燃油附加费[^。；;]{0,18}(?:税费|民航发展基金)/.test(row) &&
    !/不含|未含|不包含|另计|另付|另收|费用另算|税费待核|代码共享|共享航班/.test(row);
}

function exactSeat(row: string, service: TransportService) {
  const fareName = service.fareClass.replace(/(?:上铺|中铺|下铺)$/, '');
  const seats = [...row.matchAll(seatText)].map(match => match[0]).filter(label =>
    label === fareName || !/^(?:成人(?:全价|座)?票|儿童票)$/.test(label));
  return seats.length > 0 && seats.every(seat => seat === fareName) && row.includes(service.fareClass);
}

type PartyFare = { amount: number; lines: PartyFareLine[] };
type ServiceProof = { service: TransportService; amount: number; partyFare?: PartyFare } | { gap: string };
function serviceIdentity(option: Option) {
  const raw = option.transportService;
  if (!raw) return;
  const service = { ...raw, serviceId: raw.serviceId.toUpperCase() };
  const { departure, arrival } = service;
  const elapsedDays = (dateNumber(arrival.date) - dateNumber(departure.date)) / millisecondsPerDay;
  const duration = elapsedDays * 1440 + timeMinutes(arrival.time) - timeMinutes(departure.time);
  const timing = service.mode === 'air' && flightClock(service);
  if (service.segments) {
    const [first, second] = service.segments;
    const sameEndpoint = (a: typeof departure, b: typeof departure) =>
      a.date === b.date && a.time === b.time && normalize(a.station) === normalize(b.station);
    if (service.mode !== 'air' || first.operator !== service.operator || service.serviceId !== first.serviceId.toUpperCase() ||
      first.serviceId.toUpperCase() === second.serviceId.toUpperCase() ||
      !sameEndpoint(departure, first.departure) || !sameEndpoint(arrival, second.arrival)) return;
  }
  const validFare = service.mode === 'rail' ? railId.test(service.serviceId) && railSeat.test(service.fareClass)
    : service.mode === 'air' ? airId.test(service.serviceId) && airSeat.test(service.fareClass)
    : roadWaterId.test(service.serviceId) && !!service.operator && (service.mode === 'coach' ? coachSeat : ferrySeat).test(service.fareClass);
  if (timing === 'unverified' || (!timing && (!Number.isFinite(duration) || duration <= 0 || elapsedDays < 0 || elapsedDays > 1)) ||
      normalize(departure.station) === normalize(arrival.station) ||
      !validFare || !specificServiceStation(departure.station, service.mode) || !specificServiceStation(arrival.station, service.mode) ||
      !namesTransportService(option.name, service) || !option.name.includes(service.fareClass)) return;
  return service;
}

function readableSource(source: Source, service: TransportService) {
  return source.id === service.sourceId && source.kind === 'web' && source.state === 'read' && !!source.content && !!safeUrl(source.url);
}

/** Also accepts an expired product row as historical fare evidence. Freshness
 * requirements differ between retaining a reference price and auto-selection. */
export function exactTransportPriceEvidence(source: Source, option: Option, amount: number, service = serviceIdentity(option)) {
  if (!service || !readableSource(source, service) || !option.sourceIds.includes(source.id) ||
      amount <= 0 || option.priceOrigin || option.priceBasis !== 'person' || option.extras?.length) return;
  const row = observedServiceRow(source, service);
  return row && exactServiceFare(row, service, amount) ? service.quote : undefined;
}

export function transportFareRows(source: Source, option: Option) {
  const service = serviceIdentity(option);
  if (!service || option.priceBasis !== 'person' || option.priceOrigin || option.extras?.length || !source.content) return [];
  return source.content.split(/\r?\n/).flatMap(quote => {
    const row = serviceRow(quote, service);
    if (!row || !sameFlightClocks(service, row)) return [];
    const [amount] = yuanAmounts(row);
    if (!(amount > 0) || !exactServiceFare(row, service, amount)) return [];
    return [{ quote: quote.trim(), amount }];
  });
}

/** A dated timetable remains inspectable even when its fare is unresolved. */
export function transportTimetable(sources: readonly Source[], option: Option, now = Date.now()) {
  const service = serviceIdentity(option);
  if (!service) return;
  const matches = sources.filter(source => source.id === service.sourceId && option.sourceIds.includes(source.id));
  const source = matches[0];
  if (matches.length !== 1 || !readableSource(source, service) || !(Date.parse(source.queriedAt) <= now) || !observedServiceRow(source, service)) return;
  const hasExplicitClocks = service.mode === 'air' && flightClock(service);
  const conflicted = !!hasExplicitClocks && sources.some(candidate => option.sourceIds.includes(candidate.id) &&
    candidate.kind === 'web' && candidate.state === 'read' && safeUrl(candidate.url) && factValidity(candidate, 'schedule', now).fresh &&
    (candidate.content || '').split(/\r?\n/).some(line => {
      const row = serviceRow(line, service);
      return row && flightClock({ ...service, quote: row }) && !sameFlightClocks(service, row);
    }));
  return { service, source, fresh: !conflicted && factValidity(source, 'schedule', now).fresh, conflicted };
}

export function observedBoardingLead(service: TransportService) {
  const quote = normalize(service.quote);
  if (/节假日|另行通知|部分班次|建议|或提前|以现场为准/.test(quote)) return;
  const matches = [...quote.matchAll(/(?:发车|开船|开航|起飞)前\s*([1-9]\d{0,2})\s*分钟(?:停止|截止)(?:检票|登车|登船|登机)/g)];
  return matches.length === 1 ? Number(matches[0][1]) : undefined;
}

const ageRange = /(?<!\d)(\d{1,2})(?:\s*(?:周)?岁)?\s*[-–—~～至到]\s*(\d{1,2})\s*(?:周)?岁(?!\s*[(（]?(?:不含|未满))/g;
const ageLimit = /(?:年满|满)(\d{1,2})\s*(?:周)?岁\s*(?:且|但|至|到)?\s*未满(\d{1,2})\s*(?:周)?岁/g;
const inapplicableChildFare = /起价|起售|最低|(?:约|预估)\s*[¥￥\d]|[¥￥]\s*\d+(?:\.\d+)?\s*起|售罄|暂无|候补|折扣券|会员|学生票|儿童免票|免费乘|不占座|不占席|无座免票|限带|身高|量身高|\d\s*(?:cm|厘米|个月|天龄)|户籍|范围待核|条件待核|另收|另计|不含|未含|押金|订金|每套|每单|另购|代码共享|共享航班|单程附加|(?:USD|HKD|MOP|EUR|港元|美元|澳门元|欧元)/i;

function childFare(row: string, service: TransportService) {
  if (!/儿童(?:优惠|全价|半价)?票/.test(row) || inapplicableChildFare.test(row) ||
      !service.segments && /联程|中转/.test(row) || !inclusiveAirFare(row, service) || !exactSeat(row, service)) return;
  if (service.segments && /单段|第[一二12]段(?:票价|费用)|续程另(?:收|付|购|计)/.test(row)) return;
  const exact = [...row.matchAll(ageLimit)].map(match => [Number(match[1]), Number(match[2]) - 1]);
  const ranges = [...row.matchAll(ageRange)].map(match => [Number(match[1]), Number(match[2])]);
  const [band] = [...exact, ...ranges];
  const amounts = yuanAmounts(row);
  const [unitPrice] = amounts;
  if (exact.length + ranges.length !== 1 || band[0] > band[1] || band[1] > 18 || amounts.length !== 1 ||
      !(unitPrice >= 0) || !Number.isSafeInteger(Math.round(unitPrice * 100)) || Math.abs(unitPrice * 100 - Math.round(unitPrice * 100)) > 0.000001) return;
  return { min: band[0], max: band[1], unitPrice };
}

/** Child tiers are dated fares for the very same service and seat. The saved
 * ages are measured at trip departure, so a later ride must also fit after a possible birthday. */
export function transportPartyFare(draft: Pick<TripDraft, 'travelers' | 'childAges' | 'companions' | 'startDate'>,
  sources: readonly Source[], option: Option, now = Date.now()): PartyFare | undefined {
  const ages = draft.childAges;
  const adults = draft.travelers - (ages?.length ?? 0);
  if (!ages?.length || ages.some(age => age === null) || adults < 1 || option.price === null || option.priceType !== 'page' || option.priceIssue) return;
  const timetable = transportTimetable(sources, option, now);
  if (!timetable?.fresh || !factValidity(timetable.source, 'price', now).fresh || !exactTransportPriceEvidence(timetable.source, option, option.price, timetable.service)) return;
  const { service, source: adultSource } = timetable;
  if (service.departure.date < draft.startDate) return;
  const cited = new Set(option.sourceIds), pages = new Set(sources.filter(source => cited.has(source.id)).map(source => evidencePageKey(source.url)).filter(Boolean));
  const latest = new Map<string, string>(), eligible: { source: Source; page: string }[] = [];
  for (const source of sources) {
    const page = evidencePageKey(source.url);
    if (!page || !pages.has(page) || source.kind !== 'web' || source.state !== 'read' || !source.content || !(Date.parse(source.queriedAt) <= now)) continue;
    if (sources.filter(item => item.id === source.id).length > 1) return;
    eligible.push({ source, page });
    if (source.queriedAt > (latest.get(page) || '')) latest.set(page, source.queriedAt);
  }
  const latestAdult = eligible.filter(({ source, page }) => source.queriedAt === latest.get(page) && factValidity(source, 'price', now).fresh);
  if (latestAdult.some(({ source }) => transportFareRows(source, option).some(row => row.amount !== option.price))) return;
  const bands = eligible.flatMap(({ source, page }) => {
    const current = source.queriedAt === latest.get(page) && factValidity(source, 'price', now).fresh;
    if (!current && !cited.has(source.id)) return [];
    return source.content!.split(/\r?\n/).flatMap(quote => {
      const row = serviceRow(quote, service);
      const tier = row && sameFlightClocks(service, row) && childFare(row, service);
      return tier ? [{ ...tier, current, sourceId: source.id, quote: quote.trim() }] : [];
    });
  });

  const later = service.departure.date > draft.startDate;
  const children = new Map<string, PartyFareLine>();
  for (const age of ages as number[]) {
    const latestAge = age + Number(later);
    const overlaps = bands.filter(band => band.min <= latestAge && age <= band.max);
    const match = overlaps.find(band => band.current && band.min <= age && latestAge <= band.max);
    if (!match || overlaps.some(band => band.unitPrice !== match.unitPrice)) return;
    const key = `${match.min}:${match.max}:${match.unitPrice}`;
    const previous = children.get(key);
    const label = match.min === match.max ? `儿童票（${match.min} 岁）` : `儿童票（${match.min}–${match.max} 岁）`;
    children.set(key, previous ? { ...previous, quantity: previous.quantity + 1 } : { label, unitPrice: match.unitPrice, quantity: 1, sourceId: match.sourceId, quote: match.quote });
  }
  const lines = [{ label: '成人票', unitPrice: option.price, quantity: adults, sourceId: adultSource.id, quote: service.quote }, ...children.values()];
  const amount = lines.reduce((sum, part) => sum + Math.round(part.unitPrice * 100) * part.quantity, 0) / 100;
  return { amount, lines };
}

export function verifyTransportService(trip: SavedTrip, option: Option, now: number): ServiceProof {
  if (!option.transportService) return { gap: '缺少按日期、班次、站点、时刻和票种绑定的原文' };
  const service = serviceIdentity(option);
  if (!service) return { gap: '候选名称、班次、票种或起止时刻无法对应' };
  const timetable = transportTimetable(trip.sources, option, now);
  const source = timetable?.source;
  if (timetable?.conflicted) return { gap: '已读时刻对航站楼的当地时区标注不一致' };
  if (!source || !timetable.fresh || !factValidity(source, 'price', now).fresh) return { gap: '票价和时刻需要同一份新近读取的页面原文' };
  if (option.price === null || option.priceType !== 'page' || option.priceIssue || !exactTransportPriceEvidence(source, option, option.price, service)) {
    return { gap: service.mode === 'air' ? '页面无法同时核实该航班、舱位、人民币单人票价及包含的税费和燃油附加费' :
      '页面无法同时核实该方向、指定日期、时刻、票种和人民币单人票价' };
  }
  if (hasChildren(trip.draft)) {
    const partyFare = transportPartyFare(trip.draft, trip.sources, option, now);
    return partyFare ? { service, amount: partyFare.amount, partyFare } : { gap: '尚未核实适用儿童及成人票价的全组费用' };
  }
  return { service, amount: Math.round(option.price * trip.draft.travelers * 100) / 100 };
}
