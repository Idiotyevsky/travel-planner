import { expenseTotal, type TravelPlan, type TripDraft, type ExpenseLine } from './types';
import { nightsBetween } from './dates';
import { bookingExtraLines } from './booking-charges';
import { hotelOccupancy, occupancyMatches } from './travel-party';

type Plan = Pick<TravelPlan, 'stay' | 'bookings'> & Partial<Pick<TravelPlan, 'nightAssignments'>>;
export type StaySegment = NonNullable<TravelPlan['stay']['segments']>[number];
export const staySegmentKey = (segment: StaySegment) => `${segment.checkIn}:${segment.checkOut}:${segment.city}`;
export const sameStayCity = (a: string, b: string) => a.trim().replace(/市$/, '') === b.trim().replace(/市$/, '');
type Option = Plan['bookings'][number]['options'][number];
export function stayPriceMatches(value: { checkIn: string; checkOut: string } & ReturnType<typeof hotelOccupancy>, segment: Pick<StaySegment, 'checkIn' | 'checkOut'>, draft: TripDraft) {
  return value.checkIn === segment.checkIn && value.checkOut === segment.checkOut && occupancyMatches(value, hotelOccupancy(draft));
}
/** A display/calculation view; the underlying room and other dates remain unchanged. */
export function optionForStay(option: Option, segment: Pick<StaySegment, 'checkIn' | 'checkOut'>, draft: TripDraft): Option {
  const price = option.stayPrices?.find(price => stayPriceMatches(price, segment, draft));
  const pricing = price ? (({ checkIn: _in, checkOut: _out, adults: _adults, rooms: _rooms, childAges: _ages, partyUnconfirmed: _party, roomOccupancy: _split, ...value }) => value)(price) : {};
  const projected = { ...option, ...(price ? { hotelQuote: undefined, observedPrice: undefined, policyObservation: undefined, priceScope: undefined, priceOrigin: undefined, priceIssue: undefined, estimate: undefined } : {}), ...pricing };
  if (projected.comparison) projected.comparison = structuredClone(projected.comparison);
  if (projected.policyObservation) projected.policyObservation = { ...projected.policyObservation };
  if (projected.policyObservation?.dateBound && (!projected.policyObservation.stayScope || !stayPriceMatches(projected.policyObservation.stayScope, segment, draft))) projected.policyObservation.dateBound = false;
  if (projected.priceScope === 'trip_quote' && (!projected.hotelQuote || !stayPriceMatches(projected.hotelQuote, segment, draft))) {
    projected.priceScope = 'page_reference'; delete projected.hotelQuote;
    projected.appliesTo = '保留此前参考金额。当前住宿段的日期、住客或分房条件尚未核实。';
    if (projected.observedPrice?.kind === 'trip_quote') delete projected.observedPrice;
  }
  return projected;
}
export function saveStayPrice(option: Option, segment: Pick<StaySegment, 'checkIn' | 'checkOut'>, draft: TripDraft, value: Option) {
  const { name: _name, detail: _detail, conditions: _conditions, url: _url, imageRefs: _images, selected: _selected, stayPrices: _prices, ...pricing } = value;
  const scope = { checkIn: segment.checkIn, checkOut: segment.checkOut, ...hotelOccupancy(draft) };
  option.stayPrices = [...(option.stayPrices || []).filter(price => !stayPriceMatches(price, segment, draft)), structuredClone({ ...pricing, ...scope })];
}
export function stayScopeContains(segments: StaySegment[], date: string, title: string) {
  return segments.some(segment => /退房|离店|取.*行李|拿.*行李/.test(title) ? segment.checkOut === date : segment.checkIn <= date && date < segment.checkOut);
}
export function segmentChoice(plan: Plan, segment: StaySegment, draft?: TripDraft) {
  if (segment.selectionPending) return;
  const eligible = plan.bookings.filter(booking => booking.category === 'hotel' && (!booking.city || sameStayCity(booking.city, segment.city)) && (booking.id === segment.bookingId || !segment.bookingId && !!booking.city && sameStayCity(booking.city, segment.city)));
  const choices = eligible.flatMap(booking => booking.options.map((option, optionIndex) => ({ booking, option, optionIndex }))).filter(choice => segment.bookingId
    ? segment.optionIndex !== undefined ? choice.optionIndex === segment.optionIndex : choice.option.selected || choice.booking.options.length === 1
    : choice.option.selected);
  const choice = choices.length === 1 ? choices[0] : undefined;
  return choice && draft ? { ...choice, option: optionForStay(choice.option, segment, draft) } : choice;
}
export function hotelSegments(plan: Plan, booking: Plan['bookings'][number], key?: string): StaySegment[] {
  const segments = plan.stay.segments || [];
  return segments.filter(segment => (!key || staySegmentKey(segment) === key) && (booking.city ? sameStayCity(segment.city, booking.city) : segment.bookingId === booking.id || segments.length === 1));
}
export function normalizeSegmentSelections(plan: Plan, scope?: { segments: StaySegment[]; bookings: Set<string> }): void {
  if (!plan.stay.segments?.length) return;
  const selected = plan.stay.segments.map(segment => ({ segment, choice: segmentChoice(plan, segment) }));
  for (const { segment, choice } of selected) if (choice && (!scope || scope.segments.includes(segment))) { segment.bookingId = choice.booking.id; segment.optionIndex = choice.optionIndex; }
  for (const booking of plan.bookings.filter(booking => booking.category === 'hotel' && (!scope || scope.bookings.has(booking.id)))) booking.options.forEach((option, optionIndex) => { option.selected = selected.some(value => value.choice?.booking.id === booking.id && value.choice.optionIndex === optionIndex); });
}
export function assignSegmentHotel(plan: Plan, booking: Plan['bookings'][number], optionIndex: number, key?: string): void {
  if (!Number.isInteger(optionIndex) || !booking.options[optionIndex]) throw new Error('房型引用无效，未改变住宿日期段。');
  const segments = hotelSegments(plan, booking, key);
  if (!segments.length) throw new Error('这家酒店没有对应的住宿城市或日期段，不能改写其他城市的住宿。');
  const priorBookings = new Set(segments.flatMap(segment => {
    const existing = segmentChoice(plan, segment)?.booking.id || segment.bookingId;
    return existing ? [existing] : [];
  }));
  for (const segment of segments) {
    delete segment.selectionPending;
    segment.bookingId = booking.id; segment.optionIndex = optionIndex;
    for (const night of plan.nightAssignments || []) if (night.kind === 'hotel' && segment.checkIn <= night.date && night.date < segment.checkOut) { night.bookingId = booking.id; night.city = segment.city; }
  }
  priorBookings.add(booking.id);
  normalizeSegmentSelections(plan, { segments, bookings: priorBookings });
}
export function markHotelPriceAdopted(plan: Plan, draft: TripDraft, booking: Plan['bookings'][number], optionIndex: number, key?: string): void {
  const option = booking.options[optionIndex], scopes = hotelSegments(plan, booking, key), adoptedSources = new Set<string>();
  for (const segment of scopes) {
    const value = optionForStay(option, segment, draft);
    if (value.observedPrice) adoptedSources.add(value.observedPrice.sourceId);
    delete value.observedPrice; saveStayPrice(option, segment, draft, value);
  }
  if (!scopes.length || option.observedPrice && adoptedSources.has(option.observedPrice.sourceId)) delete option.observedPrice;
}
export function lodgingOptionCharges(option: Option, draft: TripDraft, nights: number) {
  const quantity = option.priceBasis === 'room_night' ? (draft.roomCount ?? Math.ceil(draft.travelers / 2)) * nights : option.priceBasis === 'bed_night' ? draft.travelers * nights : option.priceBasis === 'person' ? draft.travelers : option.priceBasis === 'total' ? 1 : null;
  const extras = bookingExtraLines(option);
  const base: ExpenseLine | null = option.price !== null && option.priceType !== 'unknown' && quantity !== null
    ? { label: option.name, unitPrice: option.price, quantity, priceType: option.priceType === 'estimate' ? 'estimate' : 'reference' }
    : null;
  return { base, extras, amount: base ? expenseTotal([base, ...extras]) : null };
}

export function lodgingOptionTotal(option: Option, draft: TripDraft, nights: number): number | null {
  return lodgingOptionCharges(option, draft, nights).amount;
}

export function lodgingDayAmount(option: Option, draft: TripDraft, firstNight: boolean): number | null {
  const { base, amount } = lodgingOptionCharges(option, draft, 1);
  if (!base || firstNight) return amount;
  return option.priceBasis === 'room_night' || option.priceBasis === 'bed_night' ? expenseTotal([base]) : 0;
}

export function segmentLodgingLedger(plan: Plan, draft: TripDraft, bookedHotelId?: string) {
  const groups = new Map<string, { choice: NonNullable<ReturnType<typeof segmentChoice>>; nights: number; dates: string[] }>();
  const unknowns: { label: string; quantity: number }[] = [], items: ExpenseLine[] = [];
  for (const segment of plan.stay.segments || []) {
    const choice = segmentChoice(plan, segment, draft), nights = nightsBetween(segment.checkIn, segment.checkOut);
    if (bookedHotelId && (choice?.booking.id || segment.bookingId) !== bookedHotelId) continue;
    if (!choice || !nights || lodgingOptionTotal(choice.option, draft, nights) === null) { unknowns.push({ label: `${segment.city} ${segment.checkIn}至${segment.checkOut}住宿尚无完整估算`, quantity: Math.max(1, nights) }); continue; }
    const key = `${choice.booking.id}:${choice.optionIndex}:${segment.checkIn}:${segment.checkOut}`, prior = groups.get(key);
    if (prior) { prior.nights += nights; prior.dates.push(`${segment.checkIn}至${segment.checkOut}`); }
    else groups.set(key, { choice, nights, dates: [`${segment.checkIn}至${segment.checkOut}`] });
  }
  for (const { choice: { booking, option }, nights, dates } of groups.values()) {
    const { base, extras } = lodgingOptionCharges(option, draft, nights);
    if (base) items.push({ ...base, label: `${booking.title} / ${option.name}（${dates.join('、')}）`, basis: `${nights}晚，按此日期段所选酒店计费；${option.appliesTo || '指定日期实际报价仍需核实'}`.slice(0, 1500) }, ...extras);
  }
  const knownAmount = expenseTotal(items);
  return { amount: unknowns.length ? null : knownAmount, knownAmount, items, unpricedItems: unknowns, incomplete: !!unknowns.length };
}
export function projectSegmentHotel(plan: Plan, draft: TripDraft, bookingId: string, optionIndex: number, key?: string) {
  const copy = structuredClone(plan), booking = copy.bookings.find(booking => booking.id === bookingId)!;
  assignSegmentHotel(copy, booking, optionIndex, key);
  return segmentLodgingLedger(copy, draft);
}
export function hotelAtDate(plan: Plan, date: string, checkout = false, draft?: TripDraft) {
  const segments = plan.stay.segments || [];
  const segment = (checkout ? segments.find(segment => segment.checkOut === date) : undefined) || segments.find(segment => segment.checkIn <= date && date < segment.checkOut);
  return segment ? segmentChoice(plan, segment, draft) : undefined;
}
