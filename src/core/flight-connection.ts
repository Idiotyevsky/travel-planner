import { factValidity } from './evidence-freshness';
import { evidencePageKey } from './evidence-sources';
import { flightClock, flightLocalMinute } from './flight-clock';
import { flightAirportKey, flightServiceIds, hasTransportOperator, singleFlightTicket } from './transport-service';
import type { Source, TransportService } from './types';
import { safeUrl } from './validation';

type TransferRule = { minimum: number; baggage: 'through' | 'recheck' };
type RuleEvidence = { source: Source; quote: string };
export type FlightTransfer = TransferRule & { available: number; evidence: RuleEvidence[] };
const dates = /(?<!\d)(\d{4})\s*(?:年|[-/.])\s*(\d{1,2})\s*(?:月|[-/.])\s*(\d{1,2})(?:日)?(?!\d)/g;
const disqualified = /未确认|不保证|可能|待核|待定|示例|仅供参考|仅限|另行通知|以现场为准|取决于|建议先确认|可申请|部分航班|除外|例外|分开(?:出票|订购|预订|购票)|分别出票|两张客票|非联程|自行中转|自助中转|需另办签证|代码共享|共享航班|机场变更|跨机场|不含[^，,。；;]{0,20}(?:安检|通关|海关|行李|托运|摆渡|接驳|换航站楼)/;
const minimumTransfer = /(?:最短|最低|最少)(?:中转|转机)(?:衔接)?时间\s*(?:[:：为是]\s*)?([1-9]\d{0,3})\s*分钟/g;
const bagThrough = /(?:托运)?行李(?:可|已|全程)?直挂/;
const bagRecheck = /(?:需|必须|含|包含|涵盖)(?:先)?提取(?:托运)?行李[^。；;]{0,25}(?:重新托运|再托运)/;
const terminalMarkers = /机场\s*(?:T[1-9]\d?\s*(?:航站楼)?|(?:[1-9]\d?|[一二三四五六七八九])号航站楼|航站楼)(?!\d)/gi;

function ruleForFlight(row: string, segments: NonNullable<TransportService['segments']>): TransferRule | undefined {
  const [first, second] = segments;
  if (disqualified.test(row) || !singleFlightTicket(row)) return;
  const ids = flightServiceIds(row);
  if (ids.length !== 2 || ids[0] !== first.serviceId.toUpperCase() || ids[1] !== second.serviceId.toUpperCase()) return;
  const days = [...new Set([...row.matchAll(dates)].map(([, y, m, d]) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`))];
  const tripDays = [...new Set([first.arrival.date, second.departure.date])];
  if (days.length !== tripDays.length || days.some((day, index) => day !== tripDays[index])) return;
  const arrival = first.arrival.station.normalize('NFKC').replace(/\s/g, '');
  const departure = second.departure.station.normalize('NFKC').replace(/\s/g, '');
  const text = row.replace(/\s/g, '').toUpperCase();
  const inboundId = text.indexOf(ids[0]), outboundId = text.indexOf(ids[1]);
  const from = text.indexOf(arrival.toUpperCase(), inboundId + ids[0].length);
  const to = text.indexOf(departure.toUpperCase(), outboundId + ids[1].length);
  const markers = [...row.matchAll(terminalMarkers)];
  if (from < 0 || from >= outboundId || (to < 0 && (arrival !== departure || !/同(?:一)?航站楼/.test(row))) ||
      markers.length !== (to < 0 ? 1 : 2)) return;
  const secondId = row.toUpperCase().indexOf(ids[1]);
  if (!hasTransportOperator(row.slice(0, secondId), first.operator) ||
      first.operator !== second.operator && !hasTransportOperator(row.slice(row.indexOf('机场') + 2), second.operator)) return;
  const values = [...row.matchAll(minimumTransfer)];
  if (values.length !== 1 || /(?:不适用|不包含|不含|不支持|无法|不得|不能|不可)\s*(?:托运)?行李直挂/.test(row)) return;
  const [minimum] = values.map(match => Number(match[1]));
  const recheck = row.match(bagRecheck)?.[0];
  const through = bagThrough.test(row) && !/不直挂|需(?:先)?提取(?:托运)?行李|重新托运/.test(row);
  if (through === !!recheck || recheck && (bagThrough.test(row) || !/^(?:含|包含|涵盖)/.test(recheck))) return;
  return { minimum, baggage: through ? 'through' : 'recheck' };
}

export function flightTransferText(transfer: FlightTransfer) {
  return `中转 ${transfer.available} 分钟，最低 ${transfer.minimum} 分钟，余量 ${transfer.available - transfer.minimum} 分钟，${transfer.baggage === 'through' ? '行李直挂' : '需提取行李并重新托运'}`;
}

/** A station default is insufficient when the applicable flight pair and baggage procedure are unknown. */
export function flightConnection(sources: readonly Source[], cited: readonly string[], service: TransportService, now = Date.now()):
  FlightTransfer | { gap: string; conflict?: boolean } | undefined {
  if (!service.segments) return;
  const [first, second] = service.segments;
  const hub = flightAirportKey(first.arrival.station);
  if (!hub || hub !== flightAirportKey(second.departure.station)) return { gap: '联程涉及换机场或中转航站楼未明确' };
  const inbound = flightClock(first), onward = flightClock(second);
  if (!inbound || inbound === 'unverified' || !onward || onward === 'unverified') return { gap: '两段航班当地时刻仍待核对' };
  if (inbound.arrival.offset !== onward.departure.offset && (!inbound.arrival.zone || inbound.arrival.zone !== onward.departure.zone)) {
    return { gap: '同一机场的进港与续程时区偏移不一致，缺少当地时钟变化依据' };
  }
  const available = flightLocalMinute(second.departure, onward.departure.offset) - flightLocalMinute(first.arrival, inbound.arrival.offset);
  if (available <= 0) return { gap: '第二段起飞时刻早于或等于前段落地', conflict: true };
  const pages = new Set(sources.filter(source => cited.includes(source.id)).map(source => evidencePageKey(source.url)).filter(Boolean));
  const latest = new Map<string, number>();
  const inspected = sources.flatMap(source => {
    const page = evidencePageKey(source.url), observed = Date.parse(source.queriedAt);
    if (!page || !pages.has(page) || source.kind !== 'web' || source.state !== 'read' || !safeUrl(source.url) ||
        !(observed <= now) || !factValidity(source, 'rules', now).fresh ||
        sources.filter(candidate => candidate.id === source.id).length !== 1) return [];
    latest.set(page, Math.max(latest.get(page) ?? -Infinity, observed));
    return [{ source, page, observed }];
  });
  const evidence = inspected.flatMap(({ source, page, observed }) => {
    if (latest.get(page) !== observed || !cited.includes(source.id)) return [];
    return (source.content || '').split(/\r?\n/).flatMap(quote => {
      const row = quote.normalize('NFKC').trim();
      const rule = row.length <= 1200 && ruleForFlight(row, service.segments!);
      return rule ? [{ ...rule, source, quote: quote.trim() }] : [];
    });
  });
  const rule = evidence[0];
  if (!rule) return { gap: '缺少适用于这两段航班、日期和航站楼的最低中转时间及行李规则' };
  if (evidence.some(item => item.minimum !== rule.minimum || item.baggage !== rule.baggage)) {
    return { gap: '最低中转时间或行李安排的已读原文不一致' };
  }
  if (available < rule.minimum) return { gap: `联程中转仅有 ${available} 分钟，低于已核实的最低 ${rule.minimum} 分钟`, conflict: true };
  return { available, minimum: rule.minimum, baggage: rule.baggage, evidence };
}
