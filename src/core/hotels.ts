import { hotelReadiness } from './hotel-readiness';
import type { SavedTrip, TravelPlan, TripDraft } from './types';
import { budgetKnownAmount } from './types';
import { checkPlan, totalBudget, tripDates } from './validation';
import { BudgetController, budgetCategory } from './budget';
import { applyHotelPriceUpdate, actualStayWindows, hotelQuoteConcerns, hotelQueryUrl, verifiedHotelAssurance } from './hotel-quotes';
import { hotelSegments, lodgingOptionTotal, projectSegmentHotel, segmentChoice, segmentLodgingLedger, hotelAtDate, stayScopeContains, staySegmentKey, optionForStay, saveStayPrice } from './lodging';
import { nightsBetween } from './dates';
import { cancellationKind } from './price-evidence';
import { hasChildren, hotelOccupancy, hotelPartyLabel, occupancyMatches } from './travel-party';

export type HotelBooking = TravelPlan['bookings'][number];
export type HotelOption = HotelBooking['options'][number];
export type HotelCandidate = { key: string; booking: HotelBooking; option: HotelOption; optionIndex: number; total: number | null; nights?: number; segmentKey?: string; selected?: boolean };
export type HotelGroup = { key: string; name: string; candidates: HotelCandidate[] };
export function hotelStayScopeText(trip: SavedTrip, candidate: HotelCandidate): string {
  const windows = hotelSegments(trip.plan, candidate.booking, candidate.segmentKey);
  const dates = windows.map(segment => `${segment.city} ${segment.checkIn}至${segment.checkOut}`).join('、');
  const nights = candidate.nights ?? trip.plan.stay.nights ?? Math.max(0, tripDates(trip.draft).length - 1);
  const party = hotelOccupancy(trip.draft);
  const count = hasChildren(trip.draft) ? hotelPartyLabel(party) : `${trip.draft.travelers}人`;
  return `${dates ? dates + '；' : ''}${count}，${party.rooms}间×${nights}晚（本次费用计算范围）`;
}
const concreteHotelName = (value: string) => value.match(/^(.+?(?:青年旅舍|青年旅社|酒店|旅舍|旅社|客栈|民宿|宾馆|公寓|旅馆|青旅|招待所)(?:[（(][^）)]*[）)])?)(?:\s|$)/)?.[1];
export function hotelPropertyName(candidate: Pick<HotelCandidate, 'booking' | 'option'>): string {
  return concreteHotelName(candidate.option.name) || candidate.booking.title;
}
export function ctripPropertyId(value: string): string | undefined {
  if (!isCtripUrl(value)) return;
  const url = new URL(value);
  return url.pathname.match(/\/(?:hotels|hoteldetail)\/(\d+)(?:[/.]|$)/i)?.[1]
    || [...url.searchParams].find(([key, value]) => /^hotelid$/i.test(key) && /^\d+$/.test(value))?.[1];
}
export function hotelPropertyKey(candidate: Pick<HotelCandidate, 'booking' | 'option'>, sources: SavedTrip['sources'] = []): string {
  const urls = [candidate.option.url, ...sources.filter(source => candidate.option.sourceIds.includes(source.id)).map(source => source.url)];
  const id = urls.map(ctripPropertyId).find(Boolean);
  if (id) return `ctrip:${id}`;
  const name = hotelPropertyName(candidate);
  // A grouped budget heading is not a property ID. Named properties in old options
  // remain separate even if the parent booking has only its selected property's URL.
  if (name !== candidate.booking.title) return `name:${name.replace(/[\s（）()·]/g, '').toLowerCase()}`;
  const parent = ctripPropertyId(candidate.booking.url);
  return parent ? `ctrip:${parent}` : `booking:${candidate.booking.id}`;
}
/** Presentation projection only: retain original booking IDs/option indices for selection. */
export function hotelGroups(trip: SavedTrip, segmentKey?: string): HotelGroup[] {
  const groups = new Map<string, HotelGroup>();
  for (const candidate of hotelCandidates(trip, segmentKey)) {
    const key = hotelPropertyKey(candidate, trip.sources), name = hotelPropertyName(candidate);
    const group = groups.get(key);
    if (group) group.candidates.push(candidate); else groups.set(key, { key, name, candidates: [candidate] });
  }
  return [...groups.values()];
}
export function hotelCancellationText(option: HotelOption): string {
  const quote = option.policyObservation?.dateBound ? option.policyObservation.quote : option.priceScope === 'trip_quote' ? option.hotelQuote?.cancellationQuote || '' : '';
  const derived = quote ? cancellationKind(quote) : 'unknown';
  if (derived === 'free' && option.comparison?.cancellationType === 'non_refundable' || derived === 'non_refundable' && option.comparison?.cancellationType === 'free') return '退改依据存在冲突，需补查';
  const type = derived === 'free' && /确认后|预订后|下单后|\d+\s*分钟内/.test(quote) ? 'limited' : derived !== 'unknown' ? derived : option.comparison?.cancellationType || 'unknown';
  if (type === 'free' && (!option.cancellation.trim() || /未知|未显示|未列|未查|待确认|待核|需.*确认|不明确/.test(option.cancellation))) return '取消条件待确认';
  if (!option.policyObservation?.dateBound && option.priceScope !== 'trip_quote') return '退改条件仅作参考';
  return { free: '可免费取消', limited: '限时 / 条件取消', non_refundable: '不可免费取消', unknown: '退改待确认' }[type];
}
export const ctripHome = 'https://hotels.ctrip.com/';
export function isCtripHotelDetail(value: string): boolean {
  if (!isCtripUrl(value)) return false;
  const url = new URL(value);
  return /\/(?:hotels|hoteldetail)\/\d+/i.test(url.pathname) || /\/hotels\/detail\/?$/i.test(url.pathname) && [...url.searchParams].some(([key, value]) => /^hotelid$/i.test(key) && /^\d+$/.test(value));
}
export function isCtripUrl(value: string): boolean {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && (url.hostname === 'ctrip.com' || url.hostname.endsWith('.ctrip.com')); } catch { return false; }
}
/** Same public property and dates, on the origin backed by the saved login profile. */
export function ctripHotelSessionUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    if (url.hostname === 'hotels.ctrip.com' && isCtripHotelDetail(value)) return url.href;
    if (!['m.ctrip.com', 'wap.ctrip.com', 'mm.ctrip.com'].includes(url.hostname)) return;
    const id = url.pathname.match(/^\/(?:html5|webapp)\/hotel\/hoteldetail\/(\d+)(?:\.html)?\/?$/i)?.[1];
    if (!id) return;
    const target = new URL(`https://hotels.ctrip.com/hotels/${id}.html`);
    for (const [key, value] of url.searchParams) {
      const lower = key.toLowerCase(), name = /^(checkin|checkindate|indate)$/.test(lower) ? 'checkin' : /^(checkout|checkoutdate|outdate)$/.test(lower) ? 'checkout' : /^(adult|adults|children|crn)$/.test(lower) ? lower : undefined;
      if (name) target.searchParams.append(name, value);
    }
    return target.href;
  } catch { return; }
}
export function hotelTotal(option: HotelOption, draft: TripDraft, nights = Math.max(0, tripDates(draft).length - 1)): number | null {
  return lodgingOptionTotal(option, draft, nights);
}
export function hotelCandidates(trip: SavedTrip, segmentKey?: string): HotelCandidate[] {
  const nightsKnown=!!trip.plan.stay.segments?.length || trip.plan.stay.nights !== undefined || actualStayWindows(trip).length>0;
  return trip.plan.bookings.filter(booking => booking.category === 'hotel').flatMap(booking => {
    const segments = hotelSegments(trip.plan, booking, segmentKey);
    if (segmentKey && !segments.length) return [];
    const nights = trip.plan.stay.segments?.length ? segments.reduce((sum, segment) => sum + nightsBetween(segment.checkIn, segment.checkOut), 0) : trip.plan.stay.nights ?? trip.plan.budgetStrategy?.nights ?? Math.max(0, trip.plan.days.length - 1);
    return booking.options.map((storedOption, optionIndex) => {
      const option = segments.length === 1 ? optionForStay(storedOption, segments[0], trip.draft) : storedOption;
      const total = segments.length ? segments.reduce<number | null>((sum, segment) => { const price = hotelTotal(optionForStay(storedOption, segment, trip.draft), trip.draft, nightsBetween(segment.checkIn, segment.checkOut)); return sum === null || price === null ? null : sum + price; }, 0) : hotelTotal(option, trip.draft, nights);
      return { key: `${booking.id}:${optionIndex}`, booking, option, optionIndex, nights, segmentKey,
      selected: trip.plan.stay.segments?.length ? segments.some(segment => { const choice = segmentChoice(trip.plan, segment); return choice?.booking.id === booking.id && choice.optionIndex === optionIndex; }) : option.selected,
      total: !nightsKnown || trip.plan.stay.segments?.length && !segments.length ? null : total };
    });
  });
}
export function selectedHotel(trip: SavedTrip, segmentKey?: string) { return hotelCandidates(trip, segmentKey).find(candidate => candidate.selected); }
export function hotelForDate(trip: SavedTrip, date: string, checkout = false) {
  if (!trip.plan.stay.segments?.length) return selectedHotel(trip);
  const choice = hotelAtDate(trip.plan, date, checkout);
  return choice && hotelCandidates(trip).find(candidate => candidate.booking.id === choice.booking.id && candidate.optionIndex === choice.optionIndex);
}
export function hotelProjection(trip: SavedTrip, candidate: HotelCandidate) {
  if (candidate.total === null) return null;
  const other = trip.plan.budget.filter(row => budgetCategory(row.category) !== 'lodging');
  const lodging = trip.plan.stay.segments?.length ? projectSegmentHotel(trip.plan, trip.draft, candidate.booking.id, candidate.optionIndex, candidate.segmentKey) : undefined;
  const total = Math.round((other.reduce((sum, row) => sum + budgetKnownAmount(row), 0) + (lodging?.knownAmount ?? candidate.total)) * 100) / 100;
  return { total, margin: totalBudget(trip.draft) - total, incomplete: !!lodging?.incomplete || other.some(row => row.amount === null) };
}
/** Preview the same observed price that an explicit adoption will commit. */
export function hotelAdoptionProjection(trip: SavedTrip, candidate: HotelCandidate) {
  if (hotelQuoteConcerns(trip, candidate).length) return null;
  const observation = candidate.option.observedPrice;
  if (!observation) return hotelProjection(trip, candidate);
  const option = { ...candidate.option, price: observation.price, priceBasis: observation.basis, priceType: observation.kind === 'estimate' ? 'estimate' as const : 'page' as const };
  if (trip.plan.stay.segments?.length) {
    const copy = { ...trip, plan: { ...trip.plan, bookings: structuredClone(trip.plan.bookings) } };
    const stored = copy.plan.bookings.find(booking => booking.id === candidate.booking.id)!.options[candidate.optionIndex];
    for (const segment of hotelSegments(trip.plan, candidate.booking, candidate.segmentKey)) saveStayPrice(stored, segment, trip.draft, option);
    return hotelProjection(copy, { ...candidate, option, total: hotelTotal(option, trip.draft, candidate.nights) });
  }
  return hotelProjection(trip, { ...candidate, option, total: hotelTotal(option, trip.draft, trip.plan.stay.nights) });
}
export function hotelCtripUrl(candidate: HotelCandidate, trip?: SavedTrip) {
  // Continue with the actual query that produced the new evidence, not an old
  // mobile link carrying another date or the default two-adult selection.
  if (trip) {
    const windows = hotelSegments(trip.plan, candidate.booking, candidate.segmentKey);
    const propertyId = ctripPropertyId(candidate.option.url) || ctripPropertyId(candidate.booking.url);
    const occupancy = hotelOccupancy(trip.draft);
    if (windows.length === 1 && propertyId) {
      return hotelQueryUrl({ propertyId, checkIn: windows[0].checkIn, checkOut: windows[0].checkOut, ...occupancy });
    }
    const evidenceIds = [candidate.option.hotelQuote?.sourceId, candidate.option.observedPrice?.sourceId, candidate.option.policyObservation?.sourceId];
    for (const id of evidenceIds) {
      const source = trip.sources.find(source => source.id === id), query = source?.hotelContext?.requested;
      if (source && query && hotelPropertyKey(candidate, trip.sources) === `ctrip:${query.propertyId}` && occupancyMatches(query, occupancy) && query.checkIn >= trip.draft.startDate && query.checkOut <= trip.draft.endDate && isCtripHotelDetail(source.url)) return hotelQueryUrl(query);
    }
    if (hasChildren(trip.draft) && propertyId) return `https://hotels.ctrip.com/hotels/${propertyId}.html`;
  }
  if (isCtripUrl(candidate.option.url)) return candidate.option.url;
  const specific = trip?.sources.find(source => candidate.option.sourceIds.includes(source.id) && !!ctripPropertyId(source.url));
  if (specific) return specific.url;
  const name = hotelPropertyName(candidate);
  if (name === candidate.booking.title && isCtripUrl(candidate.booking.url)) return candidate.booking.url;
  return trip?.sources.find(source => candidate.booking.sourceIds.includes(source.id) && !!ctripPropertyId(source.url) && source.title.includes(name))?.url;
}
export function hasCtripEvidence(candidate: HotelCandidate, trip: SavedTrip) {
  return [...candidate.option.sourceIds, ...candidate.booking.sourceIds].some(id => trip.sources.some(source => source.id === id && isCtripUrl(source.url) && source.state === 'read'));
}
export function needsHotelPriceCheck(candidate: HotelCandidate, trip: SavedTrip) {
  if (hotelQuoteConcerns(trip, candidate).length) return true;
  const windows = hotelSegments(trip.plan, candidate.booking, candidate.segmentKey);
  const scope = windows.length ? windows.map(window => ({ ...window, nights: nightsBetween(window.checkIn, window.checkOut) })) : actualStayWindows(trip);
  return !verifiedHotelAssurance(candidate.booking, candidate.option, trip.sources, trip.draft, scope) || !candidate.option.hotelQuote?.cancellationQuote || hotelCancellationText(candidate.option).includes('冲突');
}

export function enforceCtripHotels(plan: Pick<TravelPlan, 'bookings'>, sources: SavedTrip['sources'], bookedIds: string[] = []) {
  for (const booking of plan.bookings.filter(item => item.category === 'hotel' && !bookedIds.includes(item.id))) {
    booking.channel = '携程';
    booking.url = isCtripUrl(booking.url) ? booking.url : '';
    booking.sourceIds = booking.sourceIds.filter(id => sources.some(source => source.id === id && isCtripUrl(source.url)));
    for (const option of booking.options) {
      option.url = isCtripUrl(option.url) ? option.url : '';
      option.sourceIds = option.sourceIds.filter(id => sources.some(source => source.id === id && isCtripUrl(source.url)));
      const cited = [...option.sourceIds, ...booking.sourceIds];
      if (!option.url) option.url = sources.find(source => cited.includes(source.id) && isCtripUrl(source.url) && /(?:hotels\/\d+|hoteldetail\/\d+)/i.test(source.url))?.url || '';
      if (!cited.length) { option.price = null; option.priceType = 'unknown'; option.priceText = ''; option.evidence = ''; option.selected = false; }
      else if (option.priceType === 'page' && !option.sourceIds.some(id => sources.some(source => source.id === id && source.state === 'read' && isCtripUrl(source.url)))) { option.priceType = option.price === null ? 'unknown' : 'estimate'; option.evidence = ''; option.priceText = ''; }
    }
  }
}

/** A user choice updates costs locally; route changes remain explicit until rechecked. */
export function selectHotelCandidate(trip: SavedTrip, bookingId: string, optionIndex: number, expectedUpdatedAt = trip.updatedAt, segmentKey?: string): SavedTrip {
  if (expectedUpdatedAt !== trip.updatedAt) throw new Error('行程已更新，请重新查看酒店候选后选择，避免覆盖新安排');
  const next = structuredClone(trip), booking = next.plan.bookings.find(item => item.id === bookingId && item.category === 'hotel');
  const option = booking?.options[optionIndex];
  if (!booking || !option) throw new Error('这个酒店候选已经失效，请重新打开行程');
  const current = selectedHotel(next, segmentKey);
  const sameSelection = current?.booking.id === bookingId && current.optionIndex === optionIndex;
  const affectedSegments = hotelSegments(next.plan, booking, segmentKey);
  const alreadyApplied = next.plan.stay.segments?.length ? affectedSegments.length > 0 && affectedSegments.every(segment => { const selected = segmentChoice(next.plan, segment); return selected?.booking.id === bookingId && selected.optionIndex === optionIndex; }) : sameSelection;
  const candidate = hotelCandidates(next, segmentKey).find(candidate => candidate.booking.id === bookingId && candidate.optionIndex === optionIndex);
  if (!candidate) throw new Error('这家酒店不属于当前住宿段，请重新选择。');
  const { option: displayed } = candidate;
  const priorStays = next.plan.stay.segments?.length ? affectedSegments.map(segment => segmentChoice(next.plan, segment, next.draft)) : [current];
  const property = hotelPropertyKey(candidate, next.sources);
  const locationChanged = priorStays.some(prior => !prior || hotelPropertyKey(prior, next.sources) !== property);
  const changedStays = affectedSegments.filter((_, index) => !priorStays[index] || hotelPropertyKey(priorStays[index], next.sources) !== property).map(staySegmentKey);
  const quoteConcerns = hotelQuoteConcerns(next, candidate);
  if (quoteConcerns.length) throw new Error(quoteConcerns.map(concern => concern.issue).join('；'));
  if (alreadyApplied && !displayed.observedPrice && (!next.plan.stay.segments?.length || segmentLodgingLedger(next.plan, next.draft).amount === next.plan.budget.find(row => budgetCategory(row.category) === 'lodging')?.amount)) return next;
  const protectedBookings = new Set([bookingId, ...priorStays.flatMap(stay => stay ? [stay.booking.id] : []), ...affectedSegments.flatMap(segment => segment.bookingId ? [segment.bookingId] : [])]);
  if (!next.plan.stay.segments?.length) for (const hotel of next.plan.bookings.filter(item => item.category === 'hotel')) protectedBookings.add(hotel.id);
  if (next.bookedIds.some(id => protectedBookings.has(id))) throw new Error('已有酒店记录为已预订，请先核对退改并取消“已订”标记，再更换住宿');
  if (next.bookingPayments?.some(payment => protectedBookings.has(payment.bookingId))) throw new Error('所选住宿涉及已有实付记录，请先核对原订单和付款，避免替换已付房型');
  const readiness = hotelReadiness(next, candidate);
  if(!readiness.adoptable)throw new Error(`这家酒店尚不能采用具体房型：${readiness.gaps.join('；')}。先补齐资料，原选择保留。`);
  if (displayed.observedPrice) {
    const observation = displayed.observedPrice;
    const segment = affectedSegments[0];
    if (affectedSegments.length > 1) throw new Error('请先选定住宿日期段，再采用对应房型金额');
    applyHotelPriceUpdate(next, { key: `${bookingId}:${optionIndex}`, estimate: observation.estimate || displayed.estimate, sourceId: observation.sourceId, quote: observation.quote, price: observation.price, kind: observation.kind, basis: observation.basis, estimateReason: observation.note, taxQuote: observation.taxQuote, cancellationQuote: observation.cancellationQuote }, true, segment && staySegmentKey(segment));
    if (segment) {
      const adopted = optionForStay(option, segment, next.draft);
      delete adopted.observedPrice;
      saveStayPrice(option, segment, next.draft, adopted);
    } else delete option.observedPrice;
    const updatedReadiness=hotelReadiness(next,hotelCandidates(next,segmentKey).find(c=>c.booking.id===bookingId && c.optionIndex===optionIndex)!);
    if(!updatedReadiness.adoptable)throw new Error(`新查价格不能按当前要求采用：${updatedReadiness.gaps.join('；')}。原选择保留。`);
  }
  const budget = new BudgetController(next.draft);
  if (next.plan.budgetStrategy) budget.strategy = structuredClone(next.plan.budgetStrategy);
  // A local property choice must match the displayed projection. Repairing an
  // older itinerary's overnight count belongs to an explicit plan revision.
  budget.applyLodging(next.plan, booking, option, true, segmentKey);
  budget.bindLodging(next.plan, next.plan.stay.segments?.length ? affectedSegments : undefined); budget.sync(next.plan);
  const updateDecision = (decision: NonNullable<SavedTrip['plan']['hotelDecision']>) => {
    if (next.plan.stay.segments?.length && !decision.segmentKey) { decision.status = 'stale'; return; }
    if (decision.segmentKey && !affectedSegments.some(segment => staySegmentKey(segment) === decision.segmentKey)) return;
    decision.status = 'user_selected'; decision.selectedKey = `${bookingId}:${optionIndex}`;
    decision.reason = locationChanged ? '已采用你选择的酒店和房型，接驳待核对。' : '已采用你选择的房型和对应费用。';
  };
  if (next.plan.hotelDecision) updateDecision(next.plan.hotelDecision);
  next.plan.hotelDecisions?.forEach(updateDecision);
  // Commit only after deterministic invariants pass. Maps and travel times have
  // explicit pending dependencies; a new hotel does not silently rewrite sightseeing.
  const untouched = (value: SavedTrip) => ({
    activities: value.plan.days.map(day => ({ date: day.date, items: day.items.filter(item => item.category !== 'hotel' || trip.plan.stay.segments?.length && !stayScopeContains(affectedSegments, day.date, item.title)) })),
    costs: value.plan.budget.filter(row => budgetCategory(row.category) !== 'lodging'),
    bookings: value.plan.bookings.filter(item => item.category !== 'hotel'),
    stays: value.plan.stay.segments?.filter(segment => !affectedSegments.some(scope => staySegmentKey(scope) === staySegmentKey(segment))).map(segment => {
      const choice = segmentChoice(value.plan, segment, value.draft);
      if (!choice) return { segment };
      const { selected: _selected, stayPrices: _prices, ...option } = choice.option;
      return { segment, bookingId: choice.booking.id, optionIndex: choice.optionIndex, option };
    }),
    nights: value.plan.nightAssignments?.filter(night => !affectedSegments.some(segment => segment.checkIn <= night.date && night.date < segment.checkOut)),
    packedItems: value.packedItems, sources: value.sources, bookedIds: value.bookedIds, bookingPayments: value.bookingPayments,
    directions: value.directions, placeLookups: value.placeLookups,
  });
  if (JSON.stringify(untouched(trip)) !== JSON.stringify(untouched(next))) throw new Error('住宿变更影响了无关安排，未提交；原行程已保留');
  const expectedTotal = next.plan.stay.segments?.length ? segmentLodgingLedger(next.plan, next.draft).amount : hotelTotal(option, next.draft, next.plan.stay.nights);
  const actualTotal = next.plan.budget.find(row => budgetCategory(row.category) === 'lodging')?.amount;
  if (expectedTotal !== actualTotal) throw new Error('房费数量与预算未对齐，未提交；原行程已保留');
  next.routeNeedsReview = locationChanged ? true : trip.routeNeedsReview; next.updatedAt = new Date().toISOString(); next.status = 'needs_review';
  delete next.lastAdjustment;
  const unresolved = trip.localChange?.pending.length ? trip.localChange : undefined;
  const connectionStays = affectedSegments.length && (!unresolved || unresolved.connectionStays)
    ? [...new Set([...(unresolved?.connectionStays || []), ...changedStays])] : undefined;
  next.localChange = { id: crypto.randomUUID(), kind: 'hotel_selection', baseUpdatedAt: trip.updatedAt, committedAt: next.updatedAt, bookingId, optionIndex, connectionStays,
    affectedDays: next.plan.days.filter((day, index) => JSON.stringify(day) !== JSON.stringify(trip.plan.days[index])).map(day => day.date),
    checks: ['房费与间夜数量一致', '其他活动、费用、预订与网页资料保留'], pending: locationChanged ? ['map_connections', 'travel_times'] : unresolved?.pending || [] };
  const previousPlanChecks = new Set(checkPlan(trip.plan, trip.draft).map(check => check.message));
  next.checks = [...new Map([...checkPlan(next.plan, next.draft), ...next.checks.filter(check => !previousPlanChecks.has(check.message) && /网页|查询|资料|模型|待完善|已保留/.test(check.message))].map(check => [check.message, check])).values()];
  return next;
}
