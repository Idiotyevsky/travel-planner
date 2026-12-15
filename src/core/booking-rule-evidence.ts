import type { BookingRule, BookingRuleObservation } from './booking-rule-schema';
import { factValidity } from './evidence-freshness';
import { compactQuote } from './price-evidence';
import type { Check, SavedTrip, Source, TravelPlan } from './types';
import { roadWaterServiceIds, singleFlightTicket, transportServiceIds } from './transport-service';
import { evidencePageKey as pageKey } from './evidence-sources';
import { bookingUsageDates } from './booking-usage';
import { dateNumber } from './dates';

type Booking = TravelPlan['bookings'][number];
type Kind = BookingRule['kind'];
type DateState = 'other_date' | 'date_review';
type ObservationState = 'current' | 'superseded' | 'secondary' | 'expired' | 'unavailable' | DateState;
type GroupState = 'supported' | 'conflict' | 'review' | 'expired' | 'unavailable' | DateState;
export const bookingRuleLabels: Record<Kind, string> = { booking: '订购方式', cancellation: '退改规则', conditions: '使用条件', time: '预约与放票时间' };

const textKey = (value: string) => compactQuote(value.normalize('NFKC')).toLowerCase();

function namesFor(booking: Booking, quote: string) {
  const text = textKey(quote);
  const matches = booking.options.map((option, index) => ({ index, name: textKey(option.name) }))
    .filter(({ name }) => name.length >= 2 && text.includes(name));
  return matches.filter(({ name }) => !matches.some(other => other.name.length > name.length && other.name.includes(name)));
}

/** Bind the observation to the actual option and dated service, even if an index is reused. */
export function bookingRuleBinding(booking: Booking, index?: number) {
  const option = index === undefined ? undefined : booking.options[index];
  const service = option?.transportService;
  return JSON.stringify([booking.id, booking.title, booking.city, booking.category, option?.name,
    service && [service.mode, service.serviceId, service.fareClass, ...[service.departure, service.arrival].map(point => [point.date, point.time, point.station]), ...(service.operator ? [service.operator] : []),
      ...(service.segments ? [service.segments.map(({ operator, serviceId, departure, arrival }) => [operator, serviceId, departure, arrival])] : [])]]);
}

export function bookingRuleAssociation(booking: Booking, rule: BookingRule, source: Source) {
  const option = rule.optionIndex === undefined ? undefined : booking.options[rule.optionIndex];
  if (rule.optionIndex !== undefined && !option) return;
  const names = namesFor(booking, rule.quote);
  const page = pageKey(source.url), productPage = pageKey(option?.url || ''), bookingPage = pageKey(booking.url);
  if (!page) return;
  if (option) {
    if (names.length && (names.length !== 1 || names[0].index !== rule.optionIndex)) return;
    const namedClass = rule.quote.match(/成人票|儿童票|学生票|老年票|优待票|二等座|一等座|商务座|硬卧|软卧|经济舱|公务舱|普通舱|标准舱|商务舱|[一二三]等舱|普通座|标准座/g) || [];
    if (namedClass.length && namedClass.some(name => !option.name.includes(name) && !option.transportService?.fareClass.includes(name))) return;
    if (option.transportService) {
      const service = option.transportService;
      const ids = service.mode === 'rail' ? rule.quote.match(/\b[GDZTKCSYL]\d{1,5}\b/gi)
        : service.mode === 'air' ? rule.quote.match(/\b(?:[A-Z][A-Z0-9]|[0-9][A-Z])\d{3,4}\b/gi) : roadWaterServiceIds(rule.quote);
      const applicable = transportServiceIds(service);
      const named = ids?.map(id => id.toUpperCase()) || [];
      if (named.some(id => !applicable.includes(id)) ||
          service.segments && (!singleFlightTicket(rule.quote) || !applicable.every(id => named.includes(id)))) return;
    }
    const exclusive = page === productPage && booking.options.every(other => other === option || pageKey(other.url) !== page) &&
      (page !== bookingPage || booking.options.length === 1);
    if (!names.length && !exclusive && !(booking.options.length === 1 && page === bookingPage)) return;
    return { direct: exclusive || page === bookingPage };
  }
  if (names.length && booking.options.length > 1) return;
  if (!names.length && page !== bookingPage && !rule.quote.includes(booking.title)) return;
  return { direct: page === bookingPage };
}

function scopeOf(quote: string) {
  const text = quote.normalize('NFKC');
  const tokens = text.match(/20\d{2}(?:-|年)\d{1,2}(?:-|月)\d{1,2}日?|\d{1,2}月\d{1,2}日|周[一二三四五六日天]|非?(?:工作日|周末|法定节假日|节假日)|假期|春节|国庆|五一|清明|端午|中秋|元旦|暑期|寒假|旺季|淡季|未使用|未核销|已使用|已核销|开车前|开车后|起飞前|起飞后|过期|首次|成人|儿童|学生|老人|线下|线上|现场|小程序|官网|第三方|团体|散客/g) || [];
  return [...new Set(tokens.map(value => value === '未核销' ? '未使用' : value === '已核销' ? '已使用' : value))].sort();
}

function ruleDateState(quote: string, dates: string[]): DateState | undefined {
  const useText = quote.normalize('NFKC').split(/[,，。；;\n]/).filter(sentence =>
    !/(?:发布于|发布日期|发布时间|更新于|更新时间|于.{0,18}(?:发布|更新))/.test(sentence) &&
    (!/(?:放票日期|售票日期|起售日期|起售时间|开售日期|开始预约日期|预约日期|预约时间)\s*[:：]/.test(sentence) ||
      /(?:适用|使用|游览|参观|入场|乘车|出行)日期/.test(sentence))).join('，');
  const tokens = [...useText.matchAll(/(?<!\d)(?:(20\d{2})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})(?:日)?|\d{1,2}月\d{1,2}日)(?!\d)/g)];
  if (!tokens.length) return;
  if (!dates.length || tokens.some(token => !token[1])) return 'date_review';
  const values = tokens.map(token => `${token[1]}-${token[2].padStart(2, '0')}-${token[3].padStart(2, '0')}`);
  if (values.some(date => !Number.isFinite(dateNumber(date)))) return 'date_review';
  if (tokens.length > 2 || /(?:预售|起售|开售|放票|发布|更新)\s*(?:于|自|从)?\s*20\d{2}|20\d{2}.{0,24}(?:开始|起)?(?:预售|起售|开售|放票)/.test(useText)) return 'date_review';
  const first = tokens[0], [from, to] = values;
  const after = useText.slice(first.index + first[0].length);
  if (tokens.length === 1 && /^\s*(?:至|到|~|～|—|–|－|-)\s*\d/.test(after)) return 'date_review';
  const range = tokens.length === 2 && /^\s*(?:至|到|~|～|—|–|－|-)+\s*$/.test(useText.slice(first.index + first[0].length, tokens[1].index));
  if (range && to < from) return 'date_review';
  const latest = tokens.length === 1 && /(?:截至|截止至|有效期至|退改截止至)\s*$/.test(useText.slice(0, first.index));
  const earliest = tokens.length === 1 && /^\s*(?:起|以后|及以后|开始执行|开始适用)/.test(after);
  const matches = dates.filter(date => range ? date >= from && date <= to : latest ? date <= from : earliest ? date >= from : values.includes(date));
  return matches.length === dates.length ? undefined : matches.length ? 'date_review' : 'other_date';
}

function ruleClaims(quote: string) {
  const text = quote.normalize('NFKC');
  const claims: Record<string, string> = {};
  const yesNo = (key: string, no: RegExp, yes: RegExp) => {
    const negative = no.test(text);
    const positive = yes.test(text.replace(no, ''));
    if (negative !== positive) claims[key] = negative ? 'no' : 'yes';
  };
  yesNo('refund', /(?:不可|不能|不得|不予|不允许|不支持|无法|概不)退(?:票|款|换)?/g,
    /可(?:以|免费)?(?:申请)?退(?:票|款)|支持退(?:票|款)|允许退(?:票|款)/);
  yesNo('freeRefund', /(?:不可|不支持|不能)免费退(?:票|款)|退(?:票|款)收取(?:一定)?手续费/g, /免费退(?:票|款)|退票免手续费/);
  yesNo('reservation', /(?:无需|不用|不必|不需要|不须|免)(?:提前|线上|在线|现场|实名|电话){0,2}预约|预约可选/g,
    /(?:须|需|必须|需要|请先)(?:提前|线上|在线|现场|实名|电话){0,2}预约|预约后(?:方可|才能)/);
  yesNo('changes', /(?:不可|不能|不得|不支持)改签/g, /(?:可|支持|允许)改签/);
  const release = /起售|开售|放票|开放预约|开始预约/;
  const clock = [...text.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)];
  if (release.test(text) && clock.length === 1) claims.releaseClock = `${clock[0][1].padStart(2, '0')}:${clock[0][2]}`;
  const lead = text.match(/提前\s*(\d{1,3})\s*天/);
  if (release.test(text) && lead) claims.releaseLead = String(Number(lead[1]));
  return claims;
}

function overlap(left: Record<string, string>, right: Record<string, string>) {
  return Object.keys(left).filter(key => Object.hasOwn(right, key));
}

function observedKind(claims: Record<string, string>, proposed: Kind): Kind {
  const fields = Object.keys(claims);
  if (fields.length && fields.every(key => ['refund', 'freeRefund', 'changes'].includes(key))) return 'cancellation';
  if (fields.length && fields.every(key => key === 'reservation')) return 'conditions';
  if (fields.length && fields.every(key => key === 'releaseClock' || key === 'releaseLead')) return 'time';
  return proposed;
}

type Entry = { rule: BookingRuleObservation; source?: Source; state: ObservationState; direct: boolean; page?: string; claims: Record<string, string> };
type Group = { kind: Kind; optionIndex?: number; qualifiers: string[]; entries: Entry[]; state: GroupState; preferred?: Entry };

export function bookingRuleGroups(booking: Booking, sources: readonly Source[], options: { now?: number; days?: readonly TravelPlan['days'][number][] } = {}): Group[] {
  const now = options.now ?? Date.now();
  const groups = new Map<string, Group>();
  for (const rule of booking.ruleObservations || []) {
    const matches = sources.filter(item => item.id === rule.sourceId);
    const source = matches.length === 1 ? matches[0] : undefined;
    const association = source && bookingRuleAssociation(booking, rule, source);
    const tied = (rule.binding === undefined || rule.binding === bookingRuleBinding(booking, rule.optionIndex)) && rule.bookingId === booking.id;
    const valid = !!association && tied && !!source?.content && source.kind === 'web' && source.state === 'read' && source.queriedAt === rule.checkedAt &&
      !!textKey(rule.quote) && textKey(source.content).includes(textKey(rule.quote));
    const dateState = valid && ruleDateState(rule.quote, bookingUsageDates(booking, options.days, rule.optionIndex));
    const state: ObservationState = !valid ? 'unavailable' : dateState || (factValidity(source, 'rules', now).fresh ? 'current' : 'expired');
    const qualifiers = scopeOf(rule.quote);
    const claims = ruleClaims(rule.quote), kind = observedKind(claims, rule.kind);
    const key = JSON.stringify([kind, rule.optionIndex, qualifiers]);
    const group = groups.get(key) || { kind, optionIndex: rule.optionIndex, qualifiers, entries: [], state: 'unavailable' as const };
    group.entries.push({ rule, source, state, direct: !!association?.direct, page: source && pageKey(source.url), claims });
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const rank = (left: Entry, right: Entry) => Number(right.direct) - Number(left.direct) || Date.parse(right.rule.checkedAt) - Date.parse(left.rule.checkedAt) || left.rule.sourceId.localeCompare(right.rule.sourceId);
    group.entries.sort(rank);
    const observed = group.entries.filter(entry => entry.state === 'current' || entry.state === 'expired');
    const equivalent = (left: Entry, right: Entry) => textKey(left.rule.quote) === textKey(right.rule.quote);
    const contrasts = (left: Entry, right: Entry) => overlap(left.claims, right.claims).some(key => left.claims[key] !== right.claims[key]);
    for (const entry of observed) {
      if (observed.some(other => other.page === entry.page && Date.parse(other.rule.checkedAt) > Date.parse(entry.rule.checkedAt) &&
          (equivalent(entry, other) || overlap(entry.claims, other.claims).length))) entry.state = 'superseded';
    }
    const newest = observed.filter(entry => entry.state === 'current');
    const direct = newest.filter(entry => entry.direct);
    for (const entry of newest.filter(entry => !entry.direct)) {
      if (direct.some(other => contrasts(other, entry)) && !direct.some(left => direct.some(right => contrasts(left, right)))) entry.state = 'secondary';
    }
    const candidates = newest.filter(entry => entry.state === 'current');
    if (!candidates.length) group.state = group.entries.some(entry => entry.state === 'date_review') ? 'date_review'
      : group.entries.some(entry => entry.state === 'other_date') ? 'other_date'
        : group.entries.some(entry => entry.state === 'expired') ? 'expired' : 'unavailable';
    else if (candidates.some(left => candidates.some(right => contrasts(left, right)))) group.state = 'conflict';
    else if (candidates.some(left => candidates.some(right => !equivalent(left, right)))) group.state = 'review';
    else { group.state = 'supported'; group.preferred = candidates[0]; }
  }
  return [...groups.values()];
}

export const bookingRuleStateLabels: Record<GroupState, string> = {
  supported: '已读页面依据', conflict: '规则冲突待核对', review: '多份规则待核对', expired: '规则资料已过期', unavailable: '规则归属或原文待核对',
  other_date: '原规则适用于其他日期', date_review: '适用日期待核对',
};
export const bookingRuleObservationLabels: Record<ObservationState, string> = {
  current: '有效期内原文', superseded: '同一页面已有更新原文', secondary: '关联页面参考，优先采用具体订购页', expired: '已过期的历史原文', unavailable: '原文或适用对象待核对',
  other_date: '原文适用于其他日期', date_review: '原文日期适用范围待核对',
};

export function bookingRuleScope(booking: Booking, group: Group) {
  const label = group.optionIndex === undefined ? '整项订购' : booking.options[group.optionIndex]?.name || '历史票种或班次';
  return [label, ...group.qualifiers].join(' · ');
}

export function bookingRuleText(groups: Group[], kind: Kind, fallback: string, optionIndex?: number) {
  const relevantKinds = groups.filter(group => group.kind === kind || group.entries.some(entry => entry.rule.kind === kind));
  const specific = relevantKinds.filter(group => group.optionIndex === optionIndex);
  const general = relevantKinds.filter(group => group.optionIndex === undefined);
  const scoped = specific.some(group => group.state !== 'other_date') || optionIndex === undefined ? specific : general.length ? general : specific;
  const relevant = scoped.some(group => group.state !== 'other_date') ? scoped.filter(group => group.state !== 'other_date') : scoped;
  if (relevant.length > 0 && relevant.every(group => group.state === 'other_date')) return bookingRuleStateLabels.other_date;
  if (relevant.length === 1) return relevant[0].preferred?.rule.quote ?? bookingRuleStateLabels[relevant[0].state];
  if (relevant.length) return '有多项适用范围，请按对应条件核对规则原文。';
  return /^(?:已读页面规则参考|页面预约 \/ 放票规则参考|页面规则参考，适用产品以原文为准|页面适用条件参考)：/.test(fallback)
    ? '请按规则原文核对适用的票种或班次。' : fallback;
}

export function bookingRuleChecks(trip: Pick<SavedTrip, 'plan' | 'sources'>): Check[] {
  return trip.plan.bookings.filter(booking => booking.category !== 'hotel').flatMap(booking => {
    const groups = bookingRuleGroups(booking, trip.sources, { days: trip.plan.days });
    return groups.filter(group => group.state !== 'supported' && (group.state !== 'other_date' || !groups.some(current =>
      current.state === 'supported' && current.kind === group.kind && (current.optionIndex === group.optionIndex || current.optionIndex === undefined))))
    .map(group => ({ severity: 'warning' as const, code: `booking_rule_${group.state}`, scope: booking.id,
      message: `「${booking.title}」${bookingRuleScope(booking, group)}的${bookingRuleLabels[group.kind]}：${bookingRuleStateLabels[group.state]}。请补查对应票种或班次的最新页面规则。` }));
  });
}
