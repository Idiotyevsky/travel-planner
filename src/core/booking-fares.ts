import { dateNumber } from './dates';
import { budgetCategory } from './budget-category';
import { bookingUsageDates } from './booking-usage';
import { factValidity } from './evidence-freshness';
import { evidencePageKey } from './evidence-sources';
import { compactQuote } from './price-evidence';
import { amountsInCurrency, currencyNames, findProductPriceEvidence, type ProductCurrency } from './product-price-evidence';
import { transportFareRows, transportPartyFare, transportTimetable } from './transport-service';
import { expenseTotal, ticketAdmissionSchema, type Check, type SavedTrip, type Source, type TicketAdmission, type TravelPlan } from './types';
import { hasChildren, hotelOccupancy } from './travel-party';

type Booking = TravelPlan['bookings'][number];
type Option = Booking['options'][number];
type FareTrip = Pick<SavedTrip, 'draft'> & { sources: readonly Source[]; plan: Pick<TravelPlan, 'bookings'> & Partial<Pick<TravelPlan, 'days'>> };
type FareBasis = 'person' | 'total';
type Observation = { quote: string; amount: number; source: Source; date: string; session: string; basis: FareBasis; currency: ProductCurrency; terms: string };
export type BookingFareConcern = { date: string; session: string; basis: FareBasis; currency: ProductCurrency; issue: 'conflict' | 'updated' | 'other_date'; usageDates?: string[]; entries: { observation: Observation; status: 'current' | 'expired' | 'superseded' }[] };

const normalized = (text: string) => text.normalize('NFKC').trim();
const dates = /(?<!\d)(20\d{2})(?:-|年)(\d{1,2})(?:-|月)(\d{1,2})(?:日)?(?!\d)/g;
const times = /(?<!\d)([01]?\d|2[0-3]):([0-5]\d)(?!\d)/g;
const uncertainPrice = /起价|起售|[¥￥]\s*[\d.,]+\s*起|\d\s*元\s*起|最低|约\s*[¥￥\d]|预估|已售罄|暂无|候补|立减|优惠券|折扣券|另收|另计|未含|不含|押金|订金/;
const priceToken = /(?:[¥￥]|CNY|RMB|人民币|人民幣|MOP\$?|澳门[元币]|澳門[元幣]|HKD|HK\$|港[元币幣]|USD|US\$|美元|美金|EUR|€|欧元|歐元)\s*:?\s*\d[\d,.]*|\d[\d,.]*\s*(?:元|人民币|人民幣|澳门[元币]|澳門[元幣]|港[元币幣]|美元|美金|欧元|歐元|CNY|RMB|MOP|HKD|USD|EUR)/gi;
const wordKey = (value: string) => normalized(value).replace(/[\p{White_Space}\p{Punctuation}]+/gu, '').toLowerCase();
const cells = (value: string) => value.replace(/^\|\s*|\s*\|$/g, '').split(/\t+|\|/).map(cell => cell.trim());
const minor = (amount: number) => Math.round(amount * 100);
const exactMinor = (amount: number) => Number.isSafeInteger(minor(amount)) && Math.abs(amount * 100 - minor(amount)) < 0.000001;

function ticketRows(content: string) {
  let heading: string | undefined;
  return content.split(/\r?\n/).map(value => value.trim()).flatMap(quote => {
    if (!quote) { heading = undefined; return []; }
    const contents = cells(quote);
    if (contents.some(cell => /^(?:票种|票種|票类|票類|票型|产品|產品)$/.test(cell)) && contents.some(cell => /(?:价格|售价|票价|price)/i.test(cell))) {
      heading = quote;
      return [];
    }
    if (contents.length === 1) heading = undefined;
    const labels = heading ? cells(heading) : [];
    const indexes = labels.flatMap((label, index) => /价格|售价|票价|price/i.test(label) ? [index] : []);
    if (!heading || labels.length !== contents.length || indexes.length !== 1) return [{ quote, context: quote, priceHeading: '', priceCell: '', conditions: quote, dateHeader: false }];
    const [index] = indexes;
    return [{ quote: `${heading}\n${quote}`, context: quote, priceHeading: labels[index], priceCell: contents[index], conditions: contents.filter((_, column) => column !== index).join(' '),
      dateHeader: labels.some(label => /(?:适用|使用|游览|入场|参观)日期/.test(label)) }];
  });
}

export const fareIssueText = { conflict: '同一票种、日期与适用条件出现不同报价', updated: '原报价所在页面已更新金额', other_date: '原票价未覆盖当前使用日期' } as const;

function ticketObservations(booking: Booking, option: Option, source: Source, page: string): Observation[] {
  const place = wordKey(booking.title), optionPage = evidencePageKey(option.url), bookingPage = evidencePageKey(booking.url);
  const associated = page === optionPage && booking.options.every(other => other === option || evidencePageKey(other.url) !== page) || page === bookingPage;
  const alternatives = booking.options.filter(other => other !== option).map(other => other.name);
  const content = source.content || '';
  const namedVenue = place.length >= 3 && !/^(?:景点|景区|场馆|项目|游览)?(?:入场|参观|游览|体验)?(?:门票|套票|预约|票务|票价)$/.test(place);
  const identifiedPage = namedVenue && (wordKey(source.title) === place || content.split(/\r?\n/, 3).some(row => wordKey(row) === place));
  const title = normalized(booking.title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const venueField = new RegExp(`(?:^|[\\p{White_Space}\\p{Punctuation}])${title}(?=$|[\\p{White_Space}\\p{Punctuation}])`, 'iu');
  return ticketRows(content).flatMap(({ quote, context, priceHeading, priceCell, conditions, dateHeader }): Observation[] => {
    const row = normalized(context);
    if (row.length > 1000 || uncertainPrice.test(row) || !associated && !identifiedPage && !(namedVenue && venueField.test(row))) return [];
    const dateMatches = [...row.matchAll(dates)], [day] = dateMatches;
    if (dateMatches.length !== 1) return [];
    const date = `${day[1]}-${day[2].padStart(2, '0')}-${day[3].padStart(2, '0')}`;
    if (!Number.isFinite(dateNumber(date))) return [];
    const useDate = dateHeader || /(?:适用|使用|游览|入场|参观)日期|仅限|当日有效/.test(row);
    if (!useDate && /发布于|发布日期|更新时间|更新于|售票日期|放票日期/.test(row)) return [];
    const clockMatches = [...row.matchAll(times)];
    const clocks = clockMatches.map(match => `${match[1].padStart(2, '0')}:${match[2]}`);
    const allDay = /全天|全日|不限场次/.test(row), session = clocks.join('–') || (allDay ? '全天' : '');
    if (!session && !useDate || clocks.length > 2 || allDay && clocks.length > 0) return [];
    const perPerson = /每(?:位|人)|[/／](?:人|位)(?:\b|[^次]|$)|人均/.test(row);
    const perPack = /每(?:份|套|单)|[/／](?:份|套|单)/.test(row);
    if (perPerson === perPack) return [];
    const basis = perPerson ? 'person' : 'total';
    if (basis !== option.priceBasis) return [];
    const priceContext = `${priceHeading} ${row}`;
    const declared = (Object.keys(currencyNames) as ProductCurrency[]).filter(currency => currency !== 'CNY' && new RegExp(currencyNames[currency], 'i').test(priceContext));
    if (declared.length > 1 || declared.length && (/[¥￥]|CNY|RMB|人民币|人民幣/i.test(priceContext))) return [];
    const currency = declared[0] || 'CNY';
    const amounts = [...new Set(amountsInCurrency(row, currency))];
    const bare = /^(?:\d[\d,]*)(?:\.\d{1,2})?$/.test(normalized(priceCell)) ? Number(normalized(priceCell).replace(/,/g, '')) : undefined;
    const amount = amounts.length === 1 ? amounts[0] : amounts.length === 0 ? bare ?? (currency === 'CNY' && /免费/.test(row) ? 0 : undefined) : undefined;
    if (amount === undefined || !exactMinor(amount) || !findProductPriceEvidence(quote, option.name, amount, { alternatives, currency })) return [];
    const residue = wordKey(normalized(conditions).replace(priceToken, '').replace(dates, '').replace(times, '').replace(/全天|全日|不限场次|每位|每人|人均|每份|每套|每单|[/／](?:人|位|份|套|单)|票价|售价|价格|人民币|人民幣|免费|使用日期|适用日期|使用时段|适用时段|场次/g, ''));
    const terms = [place, wordKey(option.name)].filter(Boolean).reduce((value, part) => value.replace(part, ''), residue);
    return [{ source, quote, amount, date, session, basis, currency, terms }];
  });
}

function observations(trip: FareTrip, booking: Booking, option: Option, now: number) {
  if (booking.category === 'hotel' || !['person', 'total'].includes(option.priceBasis)) return [];
  const service = booking.category === 'transport' && transportTimetable(trip.sources, option, now)?.service;
  if (booking.category === 'transport' && !service) return [];
  const ids = new Map<string, number>();
  for (const source of trip.sources) ids.set(source.id, (ids.get(source.id) || 0) + 1);
  return trip.sources.flatMap(source => {
    const observed = Date.parse(source.queriedAt), page = evidencePageKey(source.url);
    if (!page || ids.get(source.id) !== 1 || source.state !== 'read' || source.kind !== 'web' || !(observed <= now) || !source.content) return [];
    if (service) return transportFareRows(source, option).filter(({ amount }) => exactMinor(amount)).map(({ amount, quote }): Observation => ({ source, amount, quote,
      date: service.departure.date, session: `${service.departure.time} ${service.departure.station} → ${service.arrival.date} ${service.arrival.time} ${service.arrival.station}`,
      currency: 'CNY', basis: 'person', terms: quote.match(/[^；;，,。|]*(?:退票|退款|退改|改签|含税|托运|行李|渠道|限购|含餐)[^；;，,。|]*/g)?.map(value => compactQuote(value.replace(priceToken, ''))).join('|') || '',
    }));
    return ticketObservations(booking, option, source, page);
  });
}

function ticketDateScope(trip: FareTrip, booking: Booking, index: number) {
  const dates = bookingUsageDates(booking, trip.plan.days, index);
  const applies = (date: string) => dates.length ? dates.includes(date) : date >= trip.draft.startDate && date <= trip.draft.endDate;
  return { dates, applies };
}

function matchesReceipt(offer: Observation, receipt: string) {
  return !!receipt && [offer.quote, ...offer.quote.split('\n')].some(line => compactQuote(line) === receipt);
}

function adoptedTicketOffers(option: Option, offers: Observation[]) {
  const receipt = compactQuote(option.priceOrigin?.quote || option.evidence);
  const amount = option.priceOrigin?.amount ?? option.price;
  const cited = offers.filter(offer => option.sourceIds.includes(offer.source.id) && offer.currency === (option.priceOrigin?.currency || 'CNY') &&
    (amount === null ? option.priceIssue === 'quote_conflict' && !!receipt : minor(offer.amount) === minor(amount)));
  return receipt ? cited.filter(offer => matchesReceipt(offer, receipt)) : cited;
}

/** Choose a matching dated receipt over an earlier row from the same page. */
export function applicableTicketFareEvidence(trip: FareTrip, booking: Booking, index: number, now = Date.now()) {
  const option = booking.options[index];
  if (booking.category !== 'ticket' || !option || option.priceOrigin || option.price === null) return;
  const { applies } = ticketDateScope(trip, booking, index);
  return adoptedTicketOffers(option, observations(trip, booking, option, now)).filter(offer => applies(offer.date))
    .sort((a, b) => b.source.queriedAt.localeCompare(a.source.queriedAt))[0];
}

const entryLabel = /^(?:入场|入园|验票)(?:时段|时间窗)$/;
const visitLabel = /^(?:参观|游览|使用|活动)(?:时段|时间窗)$|^(?:预约|参观|游览)场次$/;
const exactWindow = /^(\d{1,2}:[0-5]\d)\s*(?:至|到|[-–—~～])\s*(\d{1,2}:[0-5]\d)$/;
const uncertainAdmission = /仅限本地|限户籍|限身高|身高限制|仅限学生|学生证|军人|优待证|旅行团专用|待定|暂未开放|停止入园|场次待核/;

function admissionFrom(observation: Observation): TicketAdmission | undefined {
  if (!observation.session || observation.session === '全天') return;
  const [first, second] = observation.quote.normalize('NFKC').split('\n');
  if (uncertainAdmission.test(observation.quote)) return;
  const candidates = second ? cells(first).flatMap((label, index) => {
    if (!entryLabel.test(label) && !visitLabel.test(label)) return [];
    return [{ label, value: cells(second)[index] || '' }];
  }) : [...first.matchAll(/(入场时段|入园时段|验票时段|入场时间窗|入园时间窗|验票时间窗|参观时段|游览时段|使用时段|活动时段|参观时间窗|游览时间窗|使用时间窗|活动时间窗|预约场次|参观场次|游览场次)\s*[:：]?\s*(\d{1,2}:[0-5]\d\s*(?:至|到|[-–—~～])\s*\d{1,2}:[0-5]\d)(?!\d)/g)]
    .map(match => ({ label: match[1], value: match[2] }));
  if (candidates.length !== 1) return;
  const [field] = candidates, range = field.value.match(exactWindow);
  if (!range) return;
  const start = range[1].padStart(5, '0'), end = range[2].padStart(5, '0');
  if (`${start}–${end}` !== observation.session) return;
  const parsed = ticketAdmissionSchema.safeParse({ date: observation.date, kind: entryLabel.test(field.label) ? 'entry' : 'visit', start, end });
  return parsed.success ? parsed.data : undefined;
}

export function ticketSessionOptionKey(option: Option) {
  return JSON.stringify([wordKey(option.name), option.priceBasis, evidencePageKey(option.url)]);
}

/** A displayed slot needs a dated product and an explicit admission/use window.
 * A release clock, a hotel-style date range or an unlabeled time is insufficient. */
export function ticketSessionOffers(trip: FareTrip, booking: Booking, index: number, now = Date.now()) {
  const option = booking.options[index];
  if (booking.category !== 'ticket' || !option || option.priceOrigin || option.extras?.length ||
    booking.options.filter(other => ticketSessionOptionKey(other) === ticketSessionOptionKey(option)).length !== 1) return [];
  const rows = observations(trip, booking, option, now);
  const recentByPage = new Map<string, string>();
  for (const source of trip.sources) {
    const page = evidencePageKey(source.url);
    if (!page || source.kind !== 'web' || source.state !== 'read' || !source.content || !(Date.parse(source.queriedAt) <= now)) continue;
    if (source.queriedAt > (recentByPage.get(page) || '')) recentByPage.set(page, source.queriedAt);
  }
  const groups = new Map<string, { observation: Observation; admission: TicketAdmission }[]>();
  for (const observation of rows) {
    const page = evidencePageKey(observation.source.url);
    if (!option.sourceIds.includes(observation.source.id) && !booking.sourceIds.includes(observation.source.id) &&
      page !== evidencePageKey(booking.url) && page !== evidencePageKey(option.url)) continue;
    const admission = admissionFrom(observation);
    if (!admission || admission.date < trip.draft.startDate || admission.date > trip.draft.endDate) continue;
    if (observation.source.queriedAt !== recentByPage.get(evidencePageKey(observation.source.url) || '')) continue;
    const key = JSON.stringify(admission);
    const offers = groups.get(key) || [];
    offers.push({ observation, admission });
    groups.set(key, offers);
  }
  return [...groups.values()].flatMap(group => {
    const latest = group.filter(({ observation }) => factValidity(observation.source, 'price', now).fresh);
    const agreement = new Set(group.map(({ observation }) => JSON.stringify([observation.amount, observation.basis, observation.currency, observation.terms])));
    if (!latest.length || agreement.size !== 1 || latest.some(({ observation }) => observation.currency !== 'CNY')) return [];
    return latest.sort((a, b) => b.observation.source.queriedAt.localeCompare(a.observation.source.queriedAt)).slice(0, 1);
  }).sort((a, b) => a.admission.date.localeCompare(b.admission.date) || a.admission.start.localeCompare(b.admission.start));
}

export function sameTicketAdmission(first: TicketAdmission, second: TicketAdmission) {
  return first.date === second.date && first.kind === second.kind && first.start === second.start && first.end === second.end;
}

export function ticketAdmissionChecks(trip: FareTrip, now = Date.now()): Check[] {
  return (trip.plan.days || []).flatMap(day => day.items.flatMap((item): Check[] => {
    const window = item.ticketAdmission;
    if (!window) return [];
    const scope = `${day.date}:${item.start}`, label = `${day.date}「${item.title}」`;
    if (window.date !== day.date || item.start < window.start || item.start >= window.end ||
      window.kind === 'visit' && item.end > window.end) {
      return [{ code: 'ticket_session_conflict', severity: 'error', scope, message: `${label}已超出采用票种的${window.date} ${window.start}–${window.end}时段。` }];
    }
    const booking = trip.plan.bookings.find(value => value.id === item.bookingId && value.category === 'ticket');
    const index = item.optionIndex;
    if (!booking || index === undefined || !booking.options[index]?.selected) {
      return [{ code: 'ticket_session_conflict', severity: 'error', scope, message: `${label}与采用的场次票种无法对应。` }];
    }
    const option = booking.options[index];
    if (!ticketSessionOffers(trip, booking, index, now).some(({ admission, observation }) =>
      sameTicketAdmission(admission, window) && observation.amount === option.price && option.sourceIds.includes(observation.source.id))) {
      return [{ code: 'ticket_session_pending', severity: 'warning', scope, message: `${label}的场次与适用票价需要重新核对原文。` }];
    }
    return [];
  }));
}

export function bookingFareConcerns(trip: FareTrip, booking: Booking, index: number, now = Date.now()): BookingFareConcern[] {
  const option = booking.options[index];
  if (!option) return [];
  const groups = new Map<string, Observation[]>();
  const observed = observations(trip, booking, option, now);
  const scope = ticketDateScope(trip, booking, index);
  const offers = booking.category === 'ticket' ? observed.filter(offer => offer.session && scope.applies(offer.date)) : observed;
  const scopeKey = (offer: Observation) => JSON.stringify([offer.date, offer.session, offer.basis, offer.currency, offer.terms]);
  const receipt = compactQuote(option.priceOrigin?.quote || option.evidence);
  const adopted = booking.category === 'ticket' ? adoptedTicketOffers(option, observed) : [];
  const quoteCoversUse = scope.dates.length ? scope.dates.every(date => adopted.some(offer => offer.date === date)) : adopted.some(offer => scope.applies(offer.date));
  const wrongDates: BookingFareConcern[] = !quoteCoversUse
    ? adopted.map(observation => ({ date: observation.date, session: observation.session || '场次未注明', usageDates: scope.dates,
      basis: observation.basis, currency: observation.currency, issue: 'other_date', entries: [{ observation,
        status: factValidity(observation.source, 'price', now).fresh ? 'current' : 'expired' }] })) : [];
  if (wrongDates.length) return wrongDates;
  const bound = booking.category === 'ticket' && receipt ? offers.find(offer => option.sourceIds.includes(offer.source.id) && matchesReceipt(offer, receipt)) : undefined;
  for (const offer of offers) {
    const key = scopeKey(offer);
    if (bound && key !== scopeKey(bound)) continue;
    const list = groups.get(key) || [];
    if (!list.some(value => value.source.id === offer.source.id && value.quote === offer.quote)) list.push(offer);
    groups.set(key, list);
  }
  return [...groups.values()].flatMap((offers): BookingFareConcern[] => {
    const latest = new Map<string, number>();
    for (const offer of offers) {
      const page = evidencePageKey(offer.source.url)!;
      latest.set(page, Math.max(latest.get(page) || -Infinity, Date.parse(offer.source.queriedAt)));
    }
    const entries = offers.map((observation): BookingFareConcern['entries'][number] => ({ observation,
      status: Date.parse(observation.source.queriedAt) < latest.get(evidencePageKey(observation.source.url)!)! ? 'superseded' : factValidity(observation.source, 'price', now).fresh ? 'current' : 'expired',
    }));
    const active = new Set(entries.filter(entry => entry.status !== 'superseded').map(entry => minor(entry.observation.amount)));
    const { date, session, basis, currency } = offers[0];
    const adopted = currency === 'CNY' ? option.priceOrigin ? null : option.price : option.priceOrigin?.currency === currency ? option.priceOrigin.amount : null;
    const outdated = entries.some(({ observation, status }) => status === 'superseded' && !active.has(minor(observation.amount)) &&
      (option.priceIssue === 'quote_conflict' || adopted != null && option.sourceIds.includes(observation.source.id) && minor(observation.amount) === minor(adopted)));
    return active.size > 1 || outdated ? [{ date, session, basis, currency, issue: active.size > 1 ? 'conflict' : 'updated', entries }] : [];
  });
}

export function bookingFareChecks(trip: FareTrip): Check[] {
  return trip.plan.bookings.flatMap(booking => booking.options.flatMap((option, index) => {
    const concerns = bookingFareConcerns(trip, booking, index);
    return concerns.length ? concerns.map(concern => ({ code: 'booking_price_conflict', severity: 'warning' as const, scope: booking.id,
      message: `${booking.title} · ${option.name}（${concern.date} ${concern.session}）${fareIssueText[concern.issue]}，请核对适用票价。`,
    })) : option.priceIssue === 'quote_conflict' ? [{ code: 'booking_price_conflict', severity: 'warning' as const, scope: booking.id,
      message: `${booking.title} · ${option.name}待重新核价和采用，当前费用仍待核对。`,
    }] : [];
  }));
}

export const familyFareGap = '成人、儿童适用票种及全组费用待核';

export function familyFareNeedsReview(draft: SavedTrip['draft'], booking: Booking, option: Option, sources: readonly Source[]) {
  if (booking.category === 'hotel' || option.price === null || !hasChildren(draft)) return false;
  if (booking.category === 'transport' && option.transportService) return !transportPartyFare(draft, sources, option);
  const party = hotelOccupancy(draft), ages = party.childAges;
  if (option.priceBasis !== 'total' || option.priceType !== 'page' || option.priceOrigin || option.priceIssue || !ages?.length || party.partyUnconfirmed) return true;
  const counts = /(?<!\d)(\d{1,2})\s*(?:位|名)?(?:大(?:人)?|成人)\s*(?:[+＋及与和、,，]\s*)?(\d{1,2})\s*(?:位|名)?(?:小(?:孩)?|儿童)/g;
  const matchesGroup = (value: string) => {
    const groups = [...normalized(value).matchAll(counts)];
    return groups.length === 1 && Number(groups[0][1]) === party.adults && Number(groups[0][2]) === ages.length;
  };
  if (!/亲子|家庭/.test(option.name) || !matchesGroup(option.name)) return true;
  const alternatives = booking.options.filter(candidate => candidate !== option).map(candidate => candidate.name);
  return !sources.some(source => {
    if (source.kind !== 'web' || source.state !== 'read' || !option.sourceIds.includes(source.id) || !source.content) return false;
    const quote = findProductPriceEvidence(source.content, option.name, option.price!, { alternatives });
    if (!quote || !matchesGroup(quote) || !/套餐|套票|家庭票|亲子票/.test(quote) || /另收费|另购|每人|每位|\d\s*(?:cm|米)|身高|限户籍/.test(quote)) return false;
    const limits = [...normalized(quote).matchAll(/儿童(?:年龄)?\s*(?:[：:]\s*)?(\d{1,2})\s*(?:[-~～至—])\s*(\d{1,2})\s*(?:周)?岁/g)];
    if (limits.length !== 1) return false;
    return ages.every(age => age !== null && age >= Number(limits[0][1]) && age <= Number(limits[0][2]));
  });
}

export function bookingFareEvidenceSignature(trip: FareTrip, booking: Booking) {
  return JSON.stringify(booking.options.map((option, index) => {
    const scope = ticketDateScope(trip, booking, index);
    return observations(trip, booking, option, Date.now()).filter(item => booking.category !== 'ticket' || scope.applies(item.date))
      .map(item => [item.source.id, item.quote, item.amount, item.currency, item.date, item.session, item.basis, item.terms]);
  }));
}

/** The adopted amount stays in storage and in paid records. Current projections use applicable evidence. */
export function currentTicketPrice(trip: FareTrip & Pick<SavedTrip, 'bookedIds' | 'bookingPayments'>, booking: Booking, option: Option) {
  if (option.price === null || trip.bookedIds.includes(booking.id) || trip.bookingPayments?.some(payment => payment.bookingId === booking.id)) return option;
  if (familyFareNeedsReview(trip.draft, booking, option, trip.sources)) return { ...option, price: null, priceType: 'unknown' as const, priceText: '', appliesTo: familyFareGap };
  if (booking.category !== 'ticket' || !bookingFareConcerns(trip, booking, booking.options.indexOf(option)).some(concern => concern.issue === 'other_date')) return option;
  return { ...option, price: null, priceType: 'unknown' as const, priceText: '', appliesTo: `${fareIssueText.other_date}，请核对当前日期的票价。` };
}

export function withoutUnsettledFareCosts(trip: SavedTrip) {
  const protectedIds = new Set([...trip.bookedIds, ...trip.bookingPayments?.map(payment => payment.bookingId) || []]);
  const unsettled = trip.plan.bookings.flatMap(booking => {
    const category = booking.category === 'ticket' ? 'tickets' : budgetCategory(booking.title) === 'local' ? 'local' : 'intercity';
    if (protectedIds.has(booking.id) || booking.category === 'hotel' || category === 'intercity' && !trip.draft.includeTransport) return [];
    return booking.options.flatMap((option, index) => option.selected && (option.priceIssue === 'quote_conflict' || familyFareNeedsReview(trip.draft, booking, option, trip.sources) || option.price !== null && bookingFareConcerns(trip, booking, index).length) ? [{ option, category }] : []);
  });
  if (!unsettled.length) return { plan: trip.plan, unknowns: 0 };
  const ledger = trip.plan.budget.flatMap(row => [...(row.items || []), ...(row.unpricedItems || [])]);
  const ambiguous = new Set(unsettled.filter(({ option }) => !option.costId || !ledger.some(line => line.costId === option.costId)).map(({ category }) => category));
  const ids = unsettled.flatMap(({ option }) => option.costId ? [option.costId, ...(option.extras || []).flatMap(extra => extra.costId || [])] : []);
  const countedPending = new Set(trip.plan.budget.flatMap(row => (row.unpricedItems || []).map(line => line.costId)));
  const budget = trip.plan.budget.map(row => {
    const category = budgetCategory(row.category);
    const opaque = category && category !== 'lodging' && category !== 'food' && ambiguous.has(category);
    const items = row.items?.filter(({ costId }) => costId ? !ids.some(id => costId === id || costId.startsWith(`${id}:extra:`)) : !opaque);
    if (opaque && !items?.length && row.amount !== null) return { ...row, amount: null, items: [] };
    if (!items || !opaque && items.length === row.items?.length) return row;
    return { ...row, items, amount: row.amount === null ? null : expenseTotal(items) };
  });
  const affectedCostIds = new Set(ids);
  const bookings = new Map(trip.plan.bookings.map(booking => [booking.id, booking]));
  const options = new Set(unsettled.map(entry => entry.option));
  const days = trip.plan.days.map(day => ({ ...day, items: day.items.map(item => {
    const booking = item.bookingId && bookings.get(item.bookingId);
    const option = booking && (item.optionIndex === undefined ? booking.options.find(option => option.selected) : booking.options[item.optionIndex]);
    return option && options.has(option) || item.costId && affectedCostIds.has(item.costId) ? { ...item, cost: null, costIncludedAt: undefined } : item;
  }) }));
  return { plan: { ...trip.plan, budget, days }, unknowns: unsettled.filter(({ option, category }) => !countedPending.has(option.costId) && !ambiguous.has(category)).length +
    [...ambiguous].filter(category => !budget.some(row => budgetCategory(row.category) === category && row.amount === null)).length };
}
