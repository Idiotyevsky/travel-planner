import { estimateSchema } from './booking-cost';
import { validateHotelEstimate } from './hotel-estimate';
import {hotelRoomQuoteMatches} from './hotel-room-evidence';
import { z } from 'zod';
import { hotelQuerySchema, type Check, type HotelQuery, type SavedTrip, type Source, type TravelPlan, type TripDraft } from './types';
import { ctripPropertyId, hotelCandidates, hotelPropertyName, type HotelCandidate } from './hotels';
import { factValidity } from './evidence-freshness';
import { nightsBetween, validStayDates } from './dates';
import { compactQuote, hasYuanPrice, cancellationDeadline, cancellationKind, includesAllTaxes } from './price-evidence';
import { hotelSegments, sameStayCity, saveStayPrice, optionForStay, segmentChoice, stayPriceMatches } from './lodging';
import { compareHotelRoomQuotes, coversAssignedRooms, sameHotelRateTerms, supersededHotelRoomQuote, type HotelRoomQuoteComparison } from './hotel-room-quotes';
import { hotelObservedScopeMatches, hotelSampleReview } from './hotel-sample-review';
import { bookingLocked } from './booked-activities';
import { hasChildren, hotelOccupancy, hotelPartyLabel, hotelRoomOccupancyLabel, occupancyMatches, roomOccupancyKey } from './travel-party';

const nextDate = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
export type StayWindow = { checkIn: string; checkOut: string; nights: number; city: string };

/** Hotel nights come from the schedule, not the duration between departure and return. */
export function actualStayWindows(trip: { draft: TripDraft; plan: Pick<TravelPlan, 'stay'> & Partial<Pick<TravelPlan, 'days' | 'nightAssignments'>> }): StayWindow[] {
  if (trip.plan.stay.segments?.length) return trip.plan.stay.segments.filter(segment => validStayDates(segment.checkIn, segment.checkOut)).map(segment => ({ ...segment, nights: nightsBetween(segment.checkIn, segment.checkOut) }));
  const nights = trip.plan.nightAssignments ? trip.plan.nightAssignments.filter(night => night.kind === 'hotel').map(night => ({ date: night.date, city: night.city })) : (trip.plan.days || []).flatMap(day => day.items.some(item => item.category === 'hotel'
    && !/退房|离店|寄存|钟点|日间/.test(item.title)
    && (/入住|住宿|过夜|休息|就寝|睡眠/.test(item.title) || Number(item.start.slice(0, 2)) >= 16))
    ? [{ date: day.date, city: day.city || trip.draft.destination }] : []);
  const result: StayWindow[] = [];
  for (const night of [...new Map(nights.map(night => [night.date, night])).values()].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = result.at(-1);
    if (last?.checkOut === night.date && last.city === night.city) { last.checkOut = nextDate(night.date); last.nights++; }
    else result.push({ checkIn: night.date, checkOut: nextDate(night.date), nights: 1, city: night.city });
  }
  return result;
}

export function hotelQuery(trip: SavedTrip, key: string, window: StayWindow): HotelQuery {
  const candidate = hotelCandidates(trip).find(candidate => candidate.key === key);
  if (!candidate) throw new Error('酒店不在当前候选中');
  const explicitId=ctripPropertyId(candidate.option.url);
  const optionIds=explicitId?[explicitId]:trip.sources.filter(source=>candidate.option.sourceIds.includes(source.id)).map(source=>ctripPropertyId(source.url)).filter(Boolean);
  const ids=[...new Set(optionIds.length?optionIds:[candidate.booking.url,...trip.sources.filter(source=>candidate.booking.sourceIds.includes(source.id)).map(source=>source.url)].map(ctripPropertyId).filter(Boolean))];
  if (ids.length !== 1) throw new Error('酒店详情身份缺失或不一致，不能向其他物业询价');
  return hotelQuerySchema.parse({ propertyId: ids[0], checkIn: window.checkIn, checkOut: window.checkOut, ...hotelOccupancy(trip.draft) });
}
export function candidateStayWindows(trip: SavedTrip, key: string): StayWindow[] {
  const candidate = hotelCandidates(trip).find(candidate => candidate.key === key);
  if (!candidate) return [];
  return candidateWindows(trip, candidate);
}

function candidateWindows(trip: SavedTrip, candidate: HotelCandidate): StayWindow[] {
  if (trip.plan.stay.segments?.length) return hotelSegments(trip.plan, candidate.booking).filter(segment => validStayDates(segment.checkIn, segment.checkOut)).map(segment => ({ ...segment, nights: nightsBetween(segment.checkIn, segment.checkOut) }));
  return actualStayWindows(trip).filter(window => !candidate.booking.city || sameStayCity(candidate.booking.city, window.city));
}
export function hotelQueryUrl(query: HotelQuery) {
  const url = new URL(`https://hotels.ctrip.com/hotels/${query.propertyId}.html`);
  url.search = new URLSearchParams({ checkin: query.checkIn, checkout: query.checkOut }).toString();
  if (!query.partyUnconfirmed || query.childAges?.length) url.searchParams.set('adult', String(query.adults));
  url.searchParams.set('crn', String(query.rooms));
  return url.href;
}
export function hotelContextMatches(source: Source, query: HotelQuery, now = Date.now()): boolean {
  return hotelObservedScopeMatches(source, query) && factValidity(source, 'price', now).fresh;
}

type Booking = TravelPlan['bookings'][number];
type Room = Booking['options'][number];

export function scopedHotelRoomQuotes(booking: Booking, option: Room, sources: Source[], draft: TripDraft, window: Pick<StayWindow, 'checkIn' | 'checkOut'>, now = Date.now()) {
  const propertyId = ctripPropertyId(option.url) || ctripPropertyId(booking.url);
  if (!propertyId || !validStayDates(window.checkIn, window.checkOut)) return;
  const query = { propertyId, checkIn: window.checkIn, checkOut: window.checkOut, ...hotelOccupancy(draft) };
  const room = option.name.replace(hotelPropertyName({ booking, option }), '').trim();
  return compareHotelRoomQuotes(room, query, sources.filter(source => hotelObservedScopeMatches(source, query) && Date.parse(source.queriedAt) <= now + 60_000 &&
    sources.filter(item => item.id === source.id).length === 1));
}

type Concern = HotelRoomQuoteComparison & { issue: string; sampleRoom?: string };

function hotelEstimateConcerns(option: Room, review: ReturnType<typeof hotelSampleReview>): Concern[] {
  const observation = option.observedPrice;
  const estimate = observation ? observation.estimate : option.estimate;
  const reference = observation?.kind !== 'trip_quote' ? observation : undefined;
  const basis = estimate?.basis || reference?.basis;
  if (!basis) return [];
  const samples = estimate?.evidence || (reference ? [{ sourceId: reference.sourceId, quote: reference.quote, amount: reference.price }] : []);
  const concerns = new Map<string, Concern>();
  for (const sample of samples) {
    const concern = review(sample, basis);
    if (!concern) continue;
    const { query, sampleRoom, issue } = concern;
    const key = `${query.propertyId}:${query.checkIn}:${query.checkOut}:${query.adults}:${query.rooms}:${roomOccupancyKey(query.roomOccupancy)}:${sampleRoom}:${issue}`;
    if (!concerns.has(key)) concerns.set(key, { ...concern, issue: `住宿估算样本待核对：${issue}` });
  }
  return [...concerns.values()];
}

export function hotelQuoteConcerns(trip: SavedTrip, candidate: HotelCandidate, now = Date.now()): Concern[] {
  let review: ReturnType<typeof hotelSampleReview> | undefined;
  return candidateWindows(trip, candidate)
    .filter(window => !candidate.segmentKey || `${window.checkIn}:${window.checkOut}:${window.city}` === candidate.segmentKey)
    .flatMap(window => {
      const scoped = optionForStay(candidate.booking.options[candidate.optionIndex], window, trip.draft);
      const evidence = scopedHotelRoomQuotes(candidate.booking, scoped, trip.sources, trip.draft, window, now);
      if (evidence?.issue) return [{ ...evidence, issue: evidence.issue }];
      const observation = scoped.observedPrice;
      if (evidence && observation && supersededHotelRoomQuote(evidence, observation.sourceId, observation.price, observation.basis)) {
        return [{ ...evidence, issue: '同一页面已更新含税价格或退改条件，请重新核价' }];
      }
      const adopted = scoped.hotelQuote;
      if (evidence && adopted && scoped.price !== null && !observation && supersededHotelRoomQuote(evidence, adopted.sourceId, scoped.price, scoped.priceBasis)) {
        return [{ ...evidence, issue: '同一页面已更新含税价格或退改条件，当前金额仍按已采用的参考记录显示' }];
      }
      if (!scoped.estimate && (!observation || observation.kind === 'trip_quote')) return [];
      review ??= hotelSampleReview(trip.sources, trip.plan.bookings, now);
      return hotelEstimateConcerns(scoped, review);
    });
}

export function hotelQuoteChecks(trip: SavedTrip): Check[] {
  const candidates = hotelCandidates(trip);
  const concerns: Check[] = candidates.flatMap(candidate => hotelQuoteConcerns(trip, candidate).map(({ query, issue, sampleRoom }) => ({
    severity: 'warning' as const, code: 'hotel_quote_review', scope: candidate.key,
    message: `${candidate.booking.title} · ${candidate.option.name} · ${sampleRoom ? `样本房型 ${sampleRoom} · ` : ''}${query.checkIn} 至 ${query.checkOut}，${hotelPartyLabel(query)}、${query.rooms}间。${issue}，请${sampleRoom ? '换用有效样本或补查报价' : '补查该住宿段报价'}。`,
  })));
  if (!hasChildren(trip.draft) && !trip.draft.roomAssignments) return concerns;
  const occupancy = hotelOccupancy(trip.draft);
  const family = candidates.flatMap(candidate => {
    if (!(candidate.selected ?? candidate.option.selected) || bookingLocked(trip, candidate.booking.id)) return [];
    const windows = candidateWindows(trip, candidate).filter(window => !candidate.segmentKey || `${window.checkIn}:${window.checkOut}:${window.city}` === candidate.segmentKey);
    return windows.flatMap(window => verifiedHotelAssurance(candidate.booking, optionForStay(candidate.option, window, trip.draft), trip.sources, trip.draft, [window]) ? [] : [{
      severity: 'warning' as const, code: 'hotel_party_quote', scope: candidate.key,
      message: `${candidate.booking.title} ${window.checkIn} 至 ${window.checkOut}，${hotelPartyLabel(occupancy)}。${occupancy.roomOccupancy ? '已记录各间住客，需核对同一分房的含税整段总价。' : occupancy.rooms > 1 ? '请核对各房间的住客分配和儿童费用。' : '请核对该房型的儿童年龄、入住条件及可能的额外费用。'}`,
    }]);
  });
  return [...concerns, ...new Map(family.map(check => [check.message, check])).values()];
}

/** New plans rebuild lodging totals from these scoped prices. Previously adopted
 * trips use the read-only checks instead, so a re-open never rewrites their ledger. */
export function withholdDisputedHotelPrices(plan: Pick<TravelPlan, 'bookings' | 'stay'> & Partial<Pick<TravelPlan, 'days' | 'nightAssignments'>>, sources: Source[], draft: TripDraft, protectedIds: readonly string[]) {
  const windows = actualStayWindows({ plan, draft });
  const review = hotelSampleReview(sources, plan.bookings);
  let withheld = false;
  const disputed = (option: Room, issue: string): Room => ({ ...option, price: null, priceType: 'unknown', priceText: '', evidence: '', estimate: option.observedPrice?.estimate || option.estimate,
    hotelQuote: undefined, observedPrice: undefined, priceOrigin: undefined, priceScope: undefined, appliesTo: `${issue}，该房价待核对。` });
  for (const booking of plan.bookings.filter(item => item.category === 'hotel' && !protectedIds.includes(item.id))) {
    const relevant = plan.stay.segments?.length ? hotelSegments(plan, booking) : windows.filter(window => !booking.city || sameStayCity(window.city, booking.city));
    for (const stored of booking.options) {
      for (const window of relevant) {
        const option = optionForStay(stored, window, draft);
        const quote = scopedHotelRoomQuotes(booking, option, sources, draft, window);
        const issue = quote?.issue || hotelEstimateConcerns(option, review)[0]?.issue;
        if (!issue) continue;
        withheld ||= option.price !== null || !!option.observedPrice;
        const held = disputed(option, issue);
        if (!plan.stay.segments?.length) Object.assign(stored, held);
        saveStayPrice(stored, window, draft, held);
      }
    }
  }
  return withheld;
}

/** Shared by the planner, explicit price tools and stored assurance checks. */
export function hotelRoomPriceIssue(room: string, source: Source, quote: string, price: number, basis: string): string | undefined {
  const text = compactQuote(quote), label = compactQuote(room);
  if (!source.content || !hotelRoomQuoteMatches(source.content,room,quote)) return '报价原文必须逐字对应本房型，不能把别的房型金额拿来估算';
  if (!hasYuanPrice(text, price) || /押金|订金|定金/.test(text)) return '金额必须是房费原文，押金或预付款不能当作房价';
  if (basis === 'total' && (!/总价|合计|全程|共\d+晚/.test(text) || /每晚|每间每晚|均[¥￥]|\/晚/.test(text))) return '每晚参考价不能当作全程总价，整段报价需要明确总额依据';
  if (['room_night', 'bed_night'].includes(basis) && /总价|合计|全程|共\d+晚/.test(text) && !/每晚|每间每晚|每床每晚|\/晚|均价/.test(text)) return '整段总价不能当作每晚单价，需要当前房型的明确每晚房费';
  if (basis === 'bed_night' && !/床位|每床|\/床/.test(text + label)) return '按床位计费需要床位房型或每床价格依据';
  if (basis === 'room_night' && /床位|每床|\/床/.test(label)) return '床位房不能按整间房计费';
}
function roomPolicyValid(source: Source, room: string, quote: string, purpose: 'tax' | 'cancellation') {
  const text = compactQuote(quote), label = compactQuote(room);
  return label.length >= 2 && text.includes(label) && !!source.content && compactQuote(source.content).includes(text)
    && !/大床房|双床房|标准间|家庭房|套房|床位/.test(text.slice(text.indexOf(label) + label.length))
    && (purpose === 'tax' ? includesAllTaxes(text)
      : /取消|退改|退款/.test(text) && (!/免费取消/.test(text) || cancellationDeadline(text)));
}
export function verifiedHotelAssurance(booking: TravelPlan['bookings'][number], option: TravelPlan['bookings'][number]['options'][number], sources: Source[], draft: TripDraft, windows: StayWindow[], now = Date.now()): boolean {
  const receipt = option.hotelQuote, matching = sources.filter(source => source.id === receipt?.sourceId), source = matching.length === 1 ? matching[0] : undefined;
  const propertyId = ctripPropertyId(option.url) || ctripPropertyId(booking.url);
  const room = option.name.replace(hotelPropertyName({ booking, option }), '').trim();
  if (!receipt || !source || !propertyId || !option.sourceIds.includes(source.id) || option.price === null || !receipt.taxInclusive || receipt.checkedAt !== source.queriedAt) return false;
  const query = { propertyId, checkIn: receipt.checkIn, checkOut: receipt.checkOut, ...hotelOccupancy(draft) };
  const comparison = scopedHotelRoomQuotes(booking, option, sources, draft, query, now);
  return !!comparison && !comparison.issue && !supersededHotelRoomQuote(comparison, source.id, option.price, option.priceBasis) &&
    occupancyMatches(receipt, query) && windows.some(window => window.checkIn === query.checkIn && window.checkOut === query.checkOut)
    && hotelContextMatches(source, query, now) && coversAssignedRooms(query, option.priceBasis, option.evidence)
    && !hotelRoomPriceIssue(room, source, option.evidence, option.price, option.priceBasis)
    && roomPolicyValid(source, room, receipt.taxQuote || '', 'tax') && (!receipt.cancellationQuote || roomPolicyValid(source, room, receipt.cancellationQuote, 'cancellation'))
    && sameHotelRateTerms(room, source, query, option.evidence, receipt.taxQuote || '', receipt.cancellationQuote);
}

/** A saved estimate survives; a dated guarantee must still be backed and current. No IO. */
export function refreshHotelAssurances(plan: Pick<TravelPlan, 'bookings'> & Partial<Pick<TravelPlan, 'stay' | 'days' | 'nightAssignments'>>, sources: Source[], draft: TripDraft): void {
  const windows = plan.stay ? actualStayWindows({ plan: { stay: plan.stay, days: plan.days, nightAssignments: plan.nightAssignments }, draft }) : [];
  for (const booking of plan.bookings.filter(booking => booking.category === 'hotel')) for (const stored of booking.options) {
    const entries = [{ option: stored, scope: windows, target: stored }, ...(stored.stayPrices || []).map(price => ({ option: { ...stored, ...price }, scope: windows.filter(window => window.checkIn === price.checkIn && window.checkOut === price.checkOut), target: price }))];
    for (const { option, scope, target } of entries) {
    const proven = verifiedHotelAssurance(booking, option, sources, draft, scope);
    const disputed = scope.some(window => scopedHotelRoomQuotes(booking, option, sources, draft, window)?.issue);
    if (option.priceScope === 'trip_quote' && !proven) {
      option.priceScope = option.sourceIds.some(id => sources.some(source => source.id === id && factValidity(source, 'price').fresh)) ? 'page_reference' : 'stale_reference';
      option.appliesTo = disputed ? '同一住宿条件的报价待核对，当前金额为已保存的参考。' : '保留此前参考金额；指定日期、人数、含税与退改保证未获当前有效证据支持。';
    }
    if (option.observedPrice?.kind === 'trip_quote' && !proven) { option.observedPrice.kind = 'reference'; option.observedPrice.note = '此前保存的房型参考价；指定条件保证已失效或证据不完整。'; }
    const observation = option.policyObservation, policy = sources.find(source => source.id === observation?.sourceId);
    const room = option.name.replace(hotelPropertyName({ booking, option }), '').trim();
    const property = ctripPropertyId(option.url) || ctripPropertyId(booking.url);
    const policyBound = !disputed && !!observation && !!policy && observation.scope === 'room' && !!property && roomPolicyValid(policy, room, observation.quote, 'cancellation')
      && scope.some(window => hotelContextMatches(policy, { propertyId: property, checkIn: window.checkIn, checkOut: window.checkOut, ...hotelOccupancy(draft) }));
    if (observation) {
      observation.dateBound = policyBound;
      if (policyBound && policy?.hotelContext) observation.stayScope = { ...policy.hotelContext.requested };
    }
    const cancellation = policyBound ? observation!.quote : proven ? option.hotelQuote!.cancellationQuote : '';
    if (option.comparison) option.comparison.cancellationType = cancellationKind(cancellation);
    Object.assign(target, { priceScope: option.priceScope, appliesTo: option.appliesTo, observedPrice: option.observedPrice, policyObservation: option.policyObservation, comparison: option.comparison });
    }
  }
}

export const hotelPriceUpdateSchema = z.object({
  estimate: estimateSchema.optional(), key: z.string(), sourceId: z.string(), quote: z.string().min(6).max(1400),
  price: z.number().finite().positive(), kind: z.enum(['reference', 'estimate', 'trip_quote']),
  basis: z.enum(['room_night', 'bed_night', 'total']),
  estimateReason: z.string().max(1000).default(''), cancellationQuote: z.string().max(1400).default(''),
  taxQuote: z.string().max(1400).default(''),
}).strict();
export type HotelPriceUpdate = z.infer<typeof hotelPriceUpdateSchema>;
export const hotelPolicyUpdateSchema = z.object({ key: z.string(), sourceId: z.string(), quote: z.string().min(6).max(1400), scope: z.enum(['room', 'property']) }).strict();
export type HotelPolicyUpdate = z.infer<typeof hotelPolicyUpdateSchema>;
const compact = (text: string) => text.replace(/\s+/g, '');

/** A useful policy observation is retained even when no new room price is found. */
export function applyHotelPolicyUpdate(trip: SavedTrip, value: unknown, allowStoredReference = false): void {
  const update = hotelPolicyUpdateSchema.parse(value), candidate = hotelCandidates(trip).find(candidate => candidate.key === update.key);
  if (!candidate || bookingLocked(trip, candidate.booking.id)) throw new Error('已有预订或账目的房型政策不可自动改写');
  const matching = trip.sources.filter(source => source.id === update.sourceId);
  const source = matching.length === 1 && matching[0].state === 'read' ? matching[0] : undefined;
  const property = ctripPropertyId(candidate.option.url) || ctripPropertyId(candidate.booking.url);
  if (!source?.content || !property || ctripPropertyId(source.url) !== property || !allowStoredReference && !factValidity(source, 'rules').fresh || !compact(source.content).includes(compact(update.quote)) || !/取消|退改|退款|押金|入住|接待|早餐/.test(update.quote)) throw new Error('政策必须来自本酒店新近读取的相关原文');
  const room = compact(candidate.option.name.replace(hotelPropertyName(candidate), '').trim());
  if (update.scope === 'room' && (room.length < 2 || !compact(update.quote).includes(room))) throw new Error('房型政策必须含当前完整房型名，物业通用政策只能作为property参考');
  if (update.scope === 'room' && /大床房|双床房|标准间|家庭房|套房|床位/.test(compact(update.quote).slice(compact(update.quote).indexOf(room) + room.length))) throw new Error('政策引用跨到其他房型，不能作为本房型条件');
  const windows = candidateStayWindows(trip, update.key), window = windows.find(window => source.hotelContext?.requested.checkIn === window.checkIn && source.hotelContext.requested.checkOut === window.checkOut) || (windows.length === 1 ? windows[0] : undefined);
  const dateBound = update.scope === 'room' && !!window && hotelContextMatches(source, hotelQuery(trip, update.key, window));
  const original = candidate.booking.options[candidate.optionIndex], option = window ? optionForStay(original, window, trip.draft) : { ...original };
  option.policyObservation = { sourceId: update.sourceId, quote: update.quote, scope: update.scope, checkedAt: source.queriedAt, dateBound, ...(window ? { stayScope: { checkIn: window.checkIn, checkOut: window.checkOut, ...hotelOccupancy(trip.draft) } } : {}) };
  option.sourceIds = [...new Set([...option.sourceIds, source.id])];
  // General policy or another date cannot be promoted into a cancellation guarantee.
  if (/取消|退改|退款/.test(update.quote)) {
    option.cancellation = `${dateBound ? '对应本次页面条件' : '网页政策参考，未证明本次日期适用'}：${update.quote}`;
    if (option.comparison) option.comparison = { ...option.comparison, cancellationType: dateBound ? cancellationKind(update.quote) : 'unknown' };
  }
  Object.assign(original, { policyObservation: option.policyObservation, cancellation: option.cancellation, sourceIds: [...new Set([...original.sourceIds, source.id])] });
  if (window) saveStayPrice(original, window, trip.draft, option);
}

/** Price, room, tax and cancellation must have a single accountable source. */
export function applyHotelPriceUpdate(trip: SavedTrip, value: unknown, allowStoredReference = false, segmentKey?: string): void {
  const update = hotelPriceUpdateSchema.parse(value);
  const candidate = hotelCandidates(trip).find(candidate => candidate.key === update.key);
  if (!candidate) throw new Error('只能更新当前实际酒店房型');
  if (bookingLocked(trip, candidate.booking.id)) throw new Error('已有预订或账目的房型与金额不可自动改写');
  const windows = candidateStayWindows(trip, update.key).filter(window => !segmentKey || `${window.checkIn}:${window.checkOut}:${window.city}` === segmentKey);
  if (segmentKey && !windows.length) throw new Error('本次报价没有对应的住宿日期段');
  if(update.estimate) {
    if(update.kind!=='estimate')throw new Error('估算不能伪装为页面报价');
    const estimate=validateHotelEstimate(trip,update.key,update.estimate,allowStoredReference);
    if (allowStoredReference) {
      const concern = hotelEstimateConcerns({ ...candidate.option, estimate, observedPrice: undefined }, hotelSampleReview(trip.sources, trip.plan.bookings))[0];
      if (concern) throw new Error(concern.issue);
    }
    const original=candidate.booking.options[candidate.optionIndex];
    const window=windows.find(w=>w.checkIn===estimate.checkIn && w.checkOut===estimate.checkOut);
    if (!window) throw new Error('估算日期与所选住宿段不一致');
    const option=optionForStay(original,window,trip.draft);
    if (scopedHotelRoomQuotes(candidate.booking, option, trip.sources, trip.draft, window)?.issue) return;
    if(option.priceScope==='trip_quote' && verifiedHotelAssurance(candidate.booking,option,trip.sources,trip.draft,[window]))return;
    option.estimate=estimate;option.price=estimate.amount;option.priceBasis=estimate.basis;option.priceType='estimate';option.priceScope='page_reference';
    option.priceOrigin=undefined;option.priceIssue=undefined;option.priceText='';
    option.appliesTo=estimate.reason;option.evidence='';delete option.hotelQuote;
    option.sourceIds=[...new Set([...option.sourceIds,...estimate.evidence.map(e=>e.sourceId)])];
    option.observedPrice={estimate,price:estimate.amount,basis:estimate.basis==='person'?'total':estimate.basis,kind:'estimate',sourceId:estimate.evidence[0].sourceId,quote:estimate.evidence[0].quote,checkedAt:estimate.checkedAt,note:estimate.reason,taxQuote:'',cancellationQuote:''};
    if (!segmentKey) Object.assign(original,option);
    saveStayPrice(original,window,trip.draft,option);return;
  }
  const matching = trip.sources.filter(source => source.id === update.sourceId);
  const source = matching.length === 1 && matching[0].state === 'read' ? matching[0] : undefined;
  const propertyId = ctripPropertyId(candidate.option.url) || ctripPropertyId(candidate.booking.url);
  const fresh = source && factValidity(source, 'price').fresh;
  if (!source?.content || !propertyId || ctripPropertyId(source.url) !== propertyId || !fresh && !(allowStoredReference && update.kind !== 'trip_quote')) throw new Error('需要本酒店新近读取的携程正文，不能借用其他酒店、搜索摘要或过期资料');
  const body = compact(source.content), quote = compact(update.quote);
  const room = compact(candidate.option.name.replace(hotelPropertyName(candidate), '').trim());
  if (!hotelRoomQuoteMatches(source.content,room,quote)) throw new Error('报价原文必须逐字对应本房型，不能把别的房型金额拿来估算');
  const priceIssue = hotelRoomPriceIssue(room, source, update.quote, update.price, update.basis);
  if (priceIssue) throw new Error(priceIssue);
  if (update.kind !== 'trip_quote') {
    const concern = hotelSampleReview(trip.sources)({ ...update, amount: update.price }, update.basis, [room]);
    if (concern) throw new Error(`住宿估算样本待核对：${concern.issue}`);
  }
  if (update.kind === 'estimate' && update.estimateReason.trim().length < 8) throw new Error('估算须说明采用该参考价的假设与日期差异，不能把预算上限当作报价');
  if (update.basis === 'total' && windows.length !== 1) throw new Error('分段住宿不能用一段总价冒充全部住宿费用');
  const original = candidate.booking.options[candidate.optionIndex];
  const window = windows.find(window => source.hotelContext?.requested.checkIn === window.checkIn && source.hotelContext.requested.checkOut === window.checkOut) || (windows.length === 1 ? windows[0] : undefined);
  const option = window ? optionForStay(original, window, trip.draft) : { ...original };
  const comparison = window && scopedHotelRoomQuotes(candidate.booking, option, trip.sources, trip.draft, window);
  if (update.kind === 'trip_quote') {
    if (!window || !trip.plan.stay.segments?.length && trip.plan.stay.nights !== undefined && windows.reduce((sum, window) => sum + window.nights, 0) !== trip.plan.stay.nights) throw new Error('住宿日期未完整对应实际晚数，不能宣称已核实全程报价');
    const query = hotelQuery(trip, update.key, window);
    if (!hotelContextMatches(source, query)) throw new Error('页面实际入住日、退房日、住客人数、年龄或各间分房未匹配，链接参数不能证明选中条件');
    if (!coversAssignedRooms(query, update.basis, update.quote)) throw new Error('报价原文须显示全部房间在这段住期的合计，单间费用不能当作分房后的总价');
    if (!update.taxQuote || !body.includes(compact(update.taxQuote)) || !compact(update.taxQuote).includes(room) || !includesAllTaxes(update.taxQuote)) throw new Error('没有本次房型含税依据，不能标记为指定日期含税报价');
    if (update.cancellationQuote && (!body.includes(compact(update.cancellationQuote)) || !compact(update.cancellationQuote).includes(room) || !/取消|退改|退款/.test(update.cancellationQuote) || /免费取消/.test(update.cancellationQuote) && !/\d{1,2}:\d{2}|\d+\s*(?:分钟|小时|天)内|不可取消/.test(update.cancellationQuote))) throw new Error('退改依据须对应同一房型和明确截止时间或窗口，不能采用物业通用政策');
    if (!roomPolicyValid(source, room, update.taxQuote, 'tax') || update.cancellationQuote && !roomPolicyValid(source, room, update.cancellationQuote, 'cancellation')) throw new Error('含税或退改原文跨到其他房型，不能作为本次房型条件');
    if (!sameHotelRateTerms(room, source, query, update.quote, update.taxQuote, update.cancellationQuote)) throw new Error('房价、含税和退改必须对应同一房型费率方案');
    if (comparison?.issue || comparison && supersededHotelRoomQuote(comparison, source.id, update.price, update.basis)) return;
    option.hotelQuote = { ...query, taxInclusive: true, sourceId: source.id, taxQuote: update.taxQuote, cancellationQuote: update.cancellationQuote, checkedAt: source.queriedAt };
    const split = hotelRoomOccupancyLabel(query);
    option.appliesTo = `${query.checkIn} 至 ${query.checkOut}，${hotelPartyLabel(query)}，${query.rooms} 间。${split ? `${split}。` : ''}页面条件已匹配，含税。`;
    option.priceScope = 'trip_quote';
    if (update.cancellationQuote) option.cancellation = update.cancellationQuote;
  } else {
    if (comparison?.issue || comparison && supersededHotelRoomQuote(comparison, source.id, update.price, update.basis)) return;
    // Keep a proven trip quote when a later investigation obtains only a weaker reference.
    if (option.priceScope === 'trip_quote' && option.hotelQuote && factValidity({ ...source, queriedAt: option.hotelQuote.checkedAt }, 'price').fresh) return;
    delete option.hotelQuote;
    option.priceScope = fresh ? 'page_reference' : 'stale_reference';
    option.appliesTo = update.kind === 'estimate' ? update.estimateReason : '网页房型参考价；页面日期、人数、税费或房量尚未与本次住宿完整匹配';
  }
  option.price = update.price; option.priceBasis = update.basis;
  option.priceOrigin = undefined; option.priceIssue = undefined; option.estimate = undefined;
  option.observedPrice = { price: update.price, basis: update.basis, kind: update.kind, sourceId: source.id, quote: update.quote, checkedAt: source.queriedAt, note: update.kind === 'estimate' ? update.estimateReason : option.appliesTo, taxQuote: update.taxQuote, cancellationQuote: update.cancellationQuote };
  option.priceType = update.kind === 'estimate' ? 'estimate' : 'page';
  option.priceText = update.kind === 'estimate' ? `规划估算：${update.estimateReason}` : update.quote;
  option.evidence = update.quote;
  option.sourceIds = [...new Set([...option.sourceIds, source.id])];
  if (!segmentKey) Object.assign(original, option);
  if (window) saveStayPrice(original, window, trip.draft, option);
}

/** New observations may be saved without changing adopted prices or their ledger. */
export function retainAdoptedHotelPrices(previous: SavedTrip, next: SavedTrip): void {
  for (const booking of next.plan.bookings.filter(booking => booking.category === 'hotel')) for (const [index, option] of booking.options.entries()) {
    const old = previous.plan.bookings.find(item => item.id === booking.id)?.options[index];
    if (!old) continue;
    const selected = previous.plan.stay.segments?.filter(segment => { const choice = segmentChoice(previous.plan, segment); return choice?.booking.id === booking.id && choice.optionIndex === index; }) || [];
    if (!old.selected && !selected.length) continue;
    const incoming = option, retained = structuredClone(old);
    booking.options[index] = retained;
    if (!selected.length) retained.observedPrice = incoming.observedPrice;
    retained.policyObservation = incoming.policyObservation || old.policyObservation;
    for (const price of incoming.stayPrices || []) {
      const segment = selected.find(segment => stayPriceMatches(price, segment, previous.draft));
      if (segment) {
        const adopted = optionForStay(old, segment, previous.draft);
        saveStayPrice(retained, segment, previous.draft, { ...adopted, observedPrice: price.observedPrice, policyObservation: price.policyObservation || adopted.policyObservation });
      } else saveStayPrice(retained, price, previous.draft, { ...incoming, ...price });
    }
  }
}
