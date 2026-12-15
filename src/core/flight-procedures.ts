import { factValidity } from './evidence-freshness';
import { dateNumber } from './dates';
import { flightDisplayClocks } from './flight-clock';
import { flightConnection, type FlightTransfer } from './flight-connection';
import { flightServiceIds, flightTerminalKey, observedBoardingLead } from './transport-service';
import type { Source, TransportService, TravelPlan } from './types';
import { safeUrl, timeMinutes } from './validation';

type Option = TravelPlan['bookings'][number]['options'][number];
type Evidence = { source: Source; quote: string };
export type FlightWindows = { terminalArrivalLead: number; checkInLead: number; boardingLead: number; evidence: Evidence[]; transfer?: FlightTransfer };
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lead = '(?:航班\\s*)?起飞前\\s*([1-9]\\d{0,2})\\s*分钟';
const terminals = /机场\s*(?:T[1-9]\d?\s*(?:航站楼)?|(?:[1-9]\d?|[一二三四五六七八九])号航站楼|航站楼)(?!\d)/gi;
const calendarDates = /(\d{4})\s*(?:[-/.]|年)\s*(\d{1,2})\s*(?:[-/.]|月)\s*(\d{1,2})(?:日)?(?!\d)/g;
const uncertainRule = /适用条件待核|不适用|未确认|可能|示例|待定|暂定|另行通知|以现场为准|部分航班|节假日|仅限|无托运行李|仅手提行李|例外|或提前|中转|联程|经停|共享航班|代码共享|取消航班|航班取消/;
const patterns = {
  terminalArrivalLead: [new RegExp(`${lead}\\s*(?:到达|抵达)(?:始发|出发)?航站楼`),
    new RegExp(`(?:出发|始发)?航站楼(?:建议)?到达时间\\s*[:：]?\\s*${lead}`)],
  checkInLead: [new RegExp(`${lead}\\s*(?:停止|截止)(?:办理)?(?:机场柜台|机场|柜台)(?:值机|乘机手续)(?!(?:取消|退改))`),
    new RegExp(`(?:机场柜台|机场|柜台)(?:值机|乘机手续)(?:和行李托运|及行李托运)?(?:截止|停止)(?:时间)?\\s*[:：]?\\s*${lead}`)],
  boardingLead: [new RegExp(`${lead}\\s*(?:关闭登机口|登机口关闭|停止登机|截止登机)`),
    new RegExp(`(?:登机口关闭|停止登机|登机截止)(?:时间)?\\s*[:：]?\\s*${lead}`)],
};
const localClock = '\\s*[:：]?\\s*((?:[01]?\\d|2[0-3]):[0-5]\\d)(?!\\d)';
const absolute = {
  terminalArrivalLead: new RegExp(`建议到达(?:出发|始发)?航站楼(?:时间)?${localClock}`),
  checkInLead: new RegExp(`(?:机场柜台|机场|柜台)(?:值机|乘机手续)(?:和行李托运|及行李托运)?截止(?:时间)?${localClock}`),
  boardingLead: new RegExp(`(?:登机口关闭|停止登机|登机截止)(?:时间)?${localClock}`),
};

/** A cutoff must belong to the inspected flight, the operating airline and the origin terminal.
 * The lead for arriving at the terminal is a planning margin, separate from both deadlines. */
export function flightProcedures(sources: readonly Source[], option: Option, service: TransportService, now = Date.now()): FlightWindows | { gap: string; conflict?: boolean } {
  if (service.segments) {
    const transfer = flightConnection(sources, option.sourceIds, service, now);
    if (!transfer || 'gap' in transfer) return transfer || { gap: '联程中转仍待核对' };
    const [first] = service.segments;
    const origin = flightProcedures(sources, option, { ...service, ...first, serviceId: first.serviceId.toUpperCase(), segments: undefined }, now);
    return 'gap' in origin ? origin : { ...origin, transfer, evidence: [...origin.evidence, ...transfer.evidence] };
  }
  const terminal = flightTerminalKey(service.departure.station);
  if (!terminal || !flightTerminalKey(service.arrival.station)) return { gap: '出发或到达的具体航站楼仍待核对' };
  const operator = service.operator?.normalize('NFKC').trim();
  if (!operator || /代码共享|共享航班|实际承运方待核|中转|联程|经停/.test(service.quote)) return { gap: '实际承运航空公司或直飞条件仍待核对' };
  const airline = new RegExp(`(?:^|[\\s|：:,，;；]|实际承运(?:方|人)|承运(?:方|人)|运营方)${escape(operator)}(?=$|[\\s|：:,，;；])`);
  const rows = sources.flatMap(source => {
    if (!option.sourceIds.includes(source.id) || source.kind !== 'web' || source.state !== 'read' || !safeUrl(source.url) ||
        !factValidity(source, 'rules', now).fresh || sources.filter(item => item.id === source.id).length !== 1) return [];
    return (source.content || '').split(/\r?\n/).flatMap(quote => {
      const row = quote.normalize('NFKC').trim();
      if (!row || row.length > 1200 || uncertainRule.test(row) || !airline.test(row) ||
          !flightServiceIds(row).includes(service.serviceId) || flightServiceIds(row).some(id => id !== service.serviceId)) return [];
      const dates = [...row.matchAll(calendarDates)].map(([, year, month, day]) => `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
      // A separate rule must name the one departure date and terminal. The original timetable
      // can also carry the arrival date and terminal because both endpoints were verified together.
      const quotedAirports = [...row.matchAll(terminals)];
      const firstAirport = quotedAirports[0];
      const departureAirport = terminal.slice(0, terminal.indexOf('机场') + 2);
      const hasOrigin = firstAirport && row.slice(0, firstAirport.index + 2).replace(/\s/g, '').endsWith(departureAirport) &&
        flightTerminalKey(departureAirport + firstAirport[0].slice(2)) === terminal;
      const exactTimetable = source.id === service.sourceId && row.replace(/\s+/g, '') === service.quote.normalize('NFKC').replace(/\s+/g, '');
      if (dates[0] !== service.departure.date || !hasOrigin ||
          !exactTimetable && (dates.length !== 1 || quotedAirports.length !== 1)) return [];
      return [{ row, source, quote: quote.trim() }];
    });
  });

  const evidence = new Map<string, Evidence>();
  const read = (field: keyof typeof patterns) => {
    const values = new Set<number>();
    const start = timeMinutes(service.departure.time);
    for (const { row, source, quote } of rows) {
      const relative = patterns[field].flatMap(label => [...row.matchAll(new RegExp(label.source, 'g'))].map(match => Number(match[1])));
      const local = [...row.matchAll(new RegExp(absolute[field].source, 'g'))].map(match => start - timeMinutes(match[1].padStart(5, '0')));
      for (const value of [...relative, ...local]) {
        if (!(value > 0 && value <= 360)) continue;
        values.add(value);
        evidence.set(`${source.id}:${quote}`, { source, quote });
      }
    }
    return { value: values.size === 1 ? values.values().next().value : undefined, conflict: values.size > 1 };
  };
  const terminalArrival = read('terminalArrivalLead'), checkIn = read('checkInLead'), boarding = read('boardingLead');
  if (terminalArrival.conflict || checkIn.conflict || boarding.conflict) return { gap: '已读原文对航站楼到达建议、柜台值机或登机截止时间不一致' };
  const { value: terminalArrivalLead } = terminalArrival, { value: checkInLead } = checkIn, { value: boardingLead } = boarding;
  if (terminalArrivalLead === undefined || checkInLead === undefined || boardingLead === undefined) {
    const missing = [terminalArrivalLead === undefined ? '建议到达航站楼时间' : '', checkInLead === undefined ? '机场柜台值机截止' : '', boardingLead === undefined ? '登机截止' : ''].filter(Boolean);
    return { gap: `缺少与航班日期、承运方和出发航站楼一致的${missing.join('、')}` };
  }
  if (!(terminalArrivalLead > checkInLead && checkInLead > boardingLead)) return { gap: '航站楼到达建议、柜台值机和登机截止时间的先后不一致' };
  return { terminalArrivalLead, checkInLead, boardingLead, evidence: [...evidence.values()] };
}

export function transportDepartureWindow(sources: readonly Source[], option: Option, service: TransportService, now: number):
  { lead: number; flight?: FlightWindows } | { gap: string } {
  if (service.mode === 'air') {
    const flight = flightProcedures(sources, option, service, now);
    return 'gap' in flight ? flight : { lead: flight.terminalArrivalLead, flight };
  }
  const lead = service.mode === 'rail' ? observedBoardingLead(service) ?? 0 : observedBoardingLead(service);
  return lead === undefined ? { gap: '停止检票时间待核对' } : { lead };
}

export function flightDepartureTimes(service: TransportService, windows: FlightWindows) {
  const { date, time } = service.departure;
  const display = flightDisplayClocks(service);
  const cutoff = (minutes: number) => {
    const local = new Date(dateNumber(date) + (timeMinutes(time) - minutes) * 60_000).toISOString();
    const day = local.slice(0, 10), clock = local.slice(11, 16);
    const caption = day === date ? clock : `${day} ${clock}`;
    return display ? `${caption}（${display.departure}）` : caption;
  };
  return { arrivalBy: cutoff(windows.terminalArrivalLead), checkInBy: cutoff(windows.checkInLead), boardBy: cutoff(windows.boardingLead) };
}
