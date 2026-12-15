import { nightsBetween } from './dates';
import { hotelRoomPassages } from './hotel-room-evidence';
import { cancellationKind, compactQuote, includesAllTaxes, yuanAmounts } from './price-evidence';
import type { HotelQuery, Source } from './types';

type Basis = 'room_night' | 'bed_night' | 'total';
type Offer = {
  source: Source; quote: string; priceQuote: string; price?: number; basis?: Basis; totalMinor?: number;
  breakfast?: string; cancellation?: string; tax: 'included' | 'excluded' | 'unknown'; rate?: string;
};

function quoteUrl(value: string) {
  const url = new URL(value);
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^(?:spm|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.href;
}

function cancellationTerms(row: string) {
  const kind = cancellationKind(row);
  if (kind === 'unknown') return;
  const window = row.match(/(?:入住(?:前(?:\d+|一)天|当天|当日)?|\d{1,2}月\d{1,2}日)(?:的)?\d{1,2}[:：]\d{2}|(?:下单|预订成功|订单确认|付款)(?:后|起)\d+(?:小时|分钟|天)内/)?.[0];
  return [kind, window && window.replace(/当日/g, '当天').replace(/：/g, ':')].filter(Boolean).join(' · ');
}

function matchingPrice(row: string) {
  const raw = yuanAmounts(row).filter(amount => amount > 0 && Number.isSafeInteger(Math.round(amount * 100)));
  const amounts = [...new Set(raw)];
  const taxed = /含税\s*\/\s*费后\s*[¥￥](\d+(?:\.\d+)?)/.exec(row);
  if (taxed && amounts.includes(Number(taxed[1]))) return Number(taxed[1]);
  if (amounts.length === 1) return amounts[0];
  if (
    raw.length === 2 &&
    raw[0] > raw[1] &&
    raw[1] >= raw[0] * 0.35 &&
    /[¥￥]\s*\d+(?:\.\d+)?\s*[¥￥]\s*\d+(?:\.\d+)?/.test(row)
  ) {
    return raw[1];
  }
  return undefined;
}

const paidRoom = (row: string) => yuanAmounts(row).some(value => value > 0) && !/^[^¥￥]{0,36}(?:可退押金|押金金额|订金|钟点房)/.test(row);
const taxExcluded = /(?:未含|不含|不包含|不包括|未包含)税|(?:税费|税金|服务费).{0,6}(?:另收|另计|另付)|(?:另收|另计|另付).{0,6}税/;
const sameRate = (a: Offer, b: Offer) => !(a.breakfast && b.breakfast && a.breakfast !== b.breakfast || a.rate && b.rate && a.rate !== b.rate);
const equalOrUnknown = (a: string | undefined, b: string | undefined) => !a || !b || a === b;

function basisFor(row: string, room: string): Basis | undefined {
  if (/每晚|每间每晚|每床每晚|\/晚|均价/.test(row)) return /床位|每床|\/床/.test(room + row) ? 'bed_night' : 'room_night';
  if (/总价|合计|全程|共\d+晚/.test(row)) return 'total';
}

/** With assigned rooms, a single-room rate cannot prove the whole group amount. */
export function coversAssignedRooms(query: HotelQuery, basis: string | undefined, quote: string) {
  if (!query.roomOccupancy || query.rooms <= 1) return true;
  if (basis !== 'total') return false;
  const nights = nightsBetween(query.checkIn, query.checkOut);
  const text = compactQuote(quote.normalize('NFKC'));
  const amountScope = `(?<!\\d)${query.rooms}间(?:客房|房)?(?:[、，,×xX·*]|共)?(?:(\\d+)晚)?(?:的|[·：:，,])?(?:含税(?:费)?)?(?:全程|整段|房费)?(?:总价|合计|总额)`;
  const match = text.match(new RegExp(amountScope));
  return !!match && (match[1] ? Number(match[1]) === nights : /全程|整段/.test(match[0]));
}

function totalMinor(price: number, basis: Basis, query: HotelQuery) {
  const units = basis === 'total' ? 1 : nightsBetween(query.checkIn, query.checkOut) * (basis === 'bed_night' ? query.adults + (query.childAges?.length ?? 0) : query.rooms);
  const amount = Math.round(price * 100) * units;
  return units > 0 && Number.isSafeInteger(amount) ? amount : undefined;
}

function extractOffers(room: string, source: Source, query: HotelQuery): Offer[] {
  const rows = hotelRoomPassages(source.content || '', room, true);
  const candidates = rows.filter(paidRoom);
  return candidates.map(row => {
    // A separately printed policy belongs to this rate only when the source lists one priced row.
    const policy = candidates.length === 1 ? rows.filter(value => value === row || !paidRoom(value)).join('。') : row;
    const price = matchingPrice(row), basis = basisFor(row, room);
    const tax = includesAllTaxes(policy) ? 'included' : taxExcluded.test(policy) ? 'excluded' : 'unknown';
    const breakfast = row.match(/无早|不含(?:早餐|早)|含(?:单早|双早|\d份早餐|早餐)/)?.[0];
    const rate = /(?:套餐|价格方案|费率方案)[：:][「【（(]?([^」】）)，,。¥￥]{2,28})/.exec(row)?.[1];
    return { source, quote: policy, priceQuote: row, price, basis, tax, breakfast: breakfast && /^(?:无早|不含)/.test(breakfast) ? '无早' : breakfast,
      cancellation: cancellationTerms(policy), rate, totalMinor: tax === 'included' && price !== undefined && basis &&
        coversAssignedRooms(query, basis, row) ? totalMinor(price, basis, query) : undefined };
  });
}

export type HotelRoomQuoteComparison = { query: HotelQuery; offers: Offer[]; current: Offer[]; disputes: Map<Offer, string>; issue?: string };

function offerDisagreement(first: Offer, second: Offer) {
  if (!sameRate(first, second)) return;
  // Separately offered cancellation rates on one page have explicit terms.
  if (first.source.id === second.source.id && first.cancellation && second.cancellation && first.cancellation !== second.cancellation && first.totalMinor !== second.totalMinor) return;
  if (first.totalMinor !== undefined && second.totalMinor !== undefined && first.totalMinor !== second.totalMinor) return '同一住宿条件出现不同含税总价';
  if (first.price !== undefined && second.price !== undefined && first.basis === second.basis && [first.tax, second.tax].includes('included') && [first.tax, second.tax].includes('excluded')) return '同一房型的税费口径不一致';
  if (first.totalMinor !== undefined && first.totalMinor === second.totalMinor && !equalOrUnknown(first.cancellation, second.cancellation)) return '同一含税报价出现不同退改条件';
}

/** Sources are already matched to an observed property, room occupancy and stay window. */
export function compareHotelRoomQuotes(room: string, query: HotelQuery, sources: Source[]): HotelRoomQuoteComparison {
  const offers = sources.flatMap(source => extractOffers(room, source, query));
  const current = offers.filter(offer => !offers.some(other => quoteUrl(other.source.url) === quoteUrl(offer.source.url) &&
    Date.parse(other.source.queriedAt) > Date.parse(offer.source.queriedAt) && sameRate(other, offer) && other.totalMinor !== undefined));
  const disputes = new Map<Offer, string>();
  for (const [index, first] of current.entries()) for (const second of current.slice(index + 1)) {
    const issue = offerDisagreement(first, second);
    if (!issue) continue;
    if (!disputes.has(first)) disputes.set(first, issue);
    if (!disputes.has(second)) disputes.set(second, issue);
  }
  for (const offer of current) if (offer.tax === 'included' && offer.price === undefined) disputes.set(offer, '原文出现多个金额，含税房费的归属待核对');
  return { query, offers, current, disputes, issue: disputes.values().next().value };
}

export function sameHotelRateTerms(room: string, source: Source, query: HotelQuery, priceQuote: string, taxQuote: string, cancellationQuote: string) {
  return extractOffers(room, source, query).some(offer => [priceQuote, taxQuote, cancellationQuote].every(value => !value || compactQuote(offer.quote).includes(compactQuote(value))));
}

/** Old observations with different amounts never replace a newer comparable receipt. */
export function supersededHotelRoomQuote(comparison: HotelRoomQuoteComparison, sourceId: string, price: number, basis: string) {
  const reported = comparison.offers.filter(offer => offer.source.id === sourceId && offer.price === price && offer.basis === basis && offer.totalMinor !== undefined);
  return reported.length > 0 && reported.every(offer => !comparison.current.includes(offer) && !comparison.current.some(other => equivalentOffer(offer, other)));
}

function equivalentOffer(first: Offer, second: Offer) {
  return sameRate(first, second) && first.tax === second.tax && first.totalMinor === second.totalMinor &&
    (first.totalMinor !== undefined || first.price === second.price && first.basis === second.basis) && equalOrUnknown(first.cancellation, second.cancellation);
}

export function hotelSampleQuoteIssue(comparison: HotelRoomQuoteComparison, sourceId: string, quote: string, amount: number, basis: string) {
  const normalized = compactQuote(quote);
  for (const offer of comparison.offers) {
    if (offer.source.id !== sourceId || offer.basis && offer.basis !== basis || offer.price !== amount &&
      (offer.price !== undefined || !yuanAmounts(offer.priceQuote).includes(amount))) continue;
    const row = compactQuote(offer.priceQuote);
    if (!row.includes(normalized) && !normalized.includes(row)) continue;
    const issue = comparison.disputes.get(offer);
    if (issue) return issue;
    if (comparison.current.includes(offer)) continue;
    const equivalent = comparison.current.filter(other => equivalentOffer(offer, other));
    if (!equivalent.length) return '样本所在页面已更新房费或适用条件';
    const disputed = equivalent.find(other => comparison.disputes.has(other));
    if (disputed) return comparison.disputes.get(disputed);
  }
}
