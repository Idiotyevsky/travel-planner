import type { Check, TravelPlan, TripDraft } from './types';
import { hasEveningRoomUse, overnightTransport, overnightTransportNights } from './plan-consistency';
import { segmentChoice, sameStayCity } from './lodging';
import { validStayDates } from './dates';

export type NightCoverage = { date: string; city: string; kind: 'hotel' | 'transport' | 'self_arranged' | 'unresolved'; bookingId?: string; basis: 'explicit' | 'segment' | 'legacy' | 'missing'; note: string };
const nightLabels = { hotel: '酒店住宿', transport: '在途过夜', self_arranged: '住宿自理', unresolved: '过夜待安排' };

export function nightSummary(plan: TravelPlan, night: NightCoverage) {
  const booking = plan.bookings.find(item => item.id === night.bookingId && item.category === night.kind);
  return [nightLabels[night.kind], night.kind === 'transport' ? booking?.title : night.city,
    night.kind === 'hotel' ? booking?.title : undefined].filter(Boolean).join(' · ');
}
const selfArranged = (draft: TripDraft) => `${draft.notes}。${draft.description}`.split(/[。；;，,\n]/).some(clause =>
  !/(?:不|不要|不想|不能|无需|并非|不是|未).{0,8}(?:住宿自理|自行安排住宿|亲友家|朋友家|家里)/.test(clause)
  && /(?:住宿自理|自行安排住宿|住在?亲友家|住在?朋友家|住在?家里)/.test(clause));

/** Legacy inference is a compatibility view, never a silently saved decision. */
export function nightCoverage(plan: TravelPlan, draft: TripDraft): NightCoverage[] {
  const transport = new Set(overnightTransportNights(plan));
  const selected = plan.bookings.filter(booking => booking.category === 'hotel' && booking.options.some(option => option.selected));
  const fullLegacyStay = !plan.stay.segments?.length && (plan.stay.nights ?? plan.days.length - 1) === plan.days.length - 1 && selected.length === 1;
  return plan.days.slice(0, -1).map(day => {
    const explicit = plan.nightAssignments?.find(night => night.date === day.date);
    if (explicit) return { ...explicit, basis: 'explicit' as const };
    if (plan.nightAssignments) return { date: day.date, city: day.city || draft.destination, kind: 'unresolved', basis: 'missing', note: '计划未提供这晚的休息归属' };
    const segment = plan.stay.segments?.find(segment => validStayDates(segment.checkIn, segment.checkOut) && segment.checkIn <= day.date && day.date < segment.checkOut);
    if (segment) return { date: day.date, city: segment.city, kind: 'hotel', bookingId: segmentChoice(plan, segment)?.booking.id, basis: 'segment', note: '依据明确住宿日期段' };
    if (transport.has(day.date)) return { date: day.date, city: day.city || '', kind: 'transport', basis: 'legacy', note: '依据连续跨日交通安排' };
    if (fullLegacyStay && (!selected[0].city || sameStayCity(selected[0].city, day.city || draft.destination))) return { date: day.date, city: day.city || draft.destination, kind: 'hotel', bookingId: selected[0].id, basis: 'legacy', note: '旧记录按全程已选住宿估算；尚未提供逐夜数据' };
    if (selfArranged(draft)) return { date: day.date, city: day.city || draft.destination, kind: 'self_arranged', basis: 'legacy', note: '依据需求中的住宿自理安排' };
    return { date: day.date, city: day.city || draft.destination, kind: 'unresolved', basis: 'missing', note: '未找到对应住宿段、跨夜交通或用户自行安排依据' };
  });
}

export function checkNightCoverage(plan: TravelPlan, draft: TripDraft): Check[] {
  const checks: Check[] = [], coverage = nightCoverage(plan, draft);
  const validDates = new Set(coverage.map(night => night.date)), ids = new Set<string>();
  for (const night of plan.nightAssignments || []) {
    if (!validDates.has(night.date) || ids.has(night.date)) checks.push({ severity: 'error', message: `${night.date}的过夜归属重复或不属于旅行期间的夜晚。` });
    ids.add(night.date);
    if (night.kind === 'self_arranged' && !selfArranged(draft)) checks.push({ severity: 'error', message: `${night.date}标为住宿自理，但需求没有相应依据，不能省略过夜安排。` });
    if (night.kind === 'hotel') {
      const segment = plan.stay.segments?.find(segment => validStayDates(segment.checkIn, segment.checkOut) &&
        segment.checkIn <= night.date && night.date < segment.checkOut);
      const bookings = plan.bookings.filter(booking => booking.id === night.bookingId && booking.category === 'hotel');
      const wrongBooking = night.bookingId && (bookings.length !== 1 || (bookings[0].city && !sameStayCity(bookings[0].city, night.city)));
      const chosen = segment && segmentChoice(plan, segment);
      const wrongSegment = segment && (!sameStayCity(segment.city, night.city) ||
        (night.bookingId && (segment.bookingId || chosen?.booking.id) && night.bookingId !== (segment.bookingId || chosen?.booking.id)));
      if (wrongBooking || wrongSegment || (!segment && (plan.stay.segments?.length || !bookings.length))) checks.push({
        severity: 'error', code: 'night_hotel_mismatch', scope: night.date, message: `${night.date}的住宿归属与酒店或入住日期段不一致。`,
      });
    }
    if (night.kind === 'transport' && validDates.has(night.date)) {
      const index = plan.days.findIndex(day => day.date === night.date);
      if (!overnightTransport(plan, plan.days[index], plan.days[index + 1], night.bookingId)) checks.push({
        severity: 'error', code: 'night_transport_mismatch', scope: night.date,
        message: `${night.date}的在途过夜需要午夜前后安排同一个班次，并与填写的交通预订相符。`,
      });
    }
  }
  for (const [index, night] of coverage.entries()) {
    if (!overnightTransport(plan, plan.days[index], plan.days[index + 1])) continue;
    const lodging = plan.stay.segments?.find(segment => validStayDates(segment.checkIn, segment.checkOut) &&
      segment.checkIn <= night.date && night.date < segment.checkOut);
    const competing = lodging || night.kind === 'hotel' ? '又计入了住宿' : night.kind === 'self_arranged' ? '又填了自理住宿'
      : hasEveningRoomUse(plan.days[index]) ? '同时还安排了晚间客房活动' : '';
    if (competing) checks.push({
      severity: 'error', code: 'night_transport_overlap', scope: night.date,
      message: `${night.date}已有连续的跨夜班次，${competing}，请核对该晚安排和对应费用。`,
    });
  }
  const missing = coverage.filter(night => night.kind === 'unresolved');
  if (plan.nightAssignments && plan.stay.nights !== undefined && coverage.filter(night => night.kind === 'hotel').length !== plan.stay.nights) checks.push({ severity: 'error', message: `逐夜安排中的酒店晚数与住宿记录${plan.stay.nights}晚不一致，需统一实际入住与费用数量。` });
  if (missing.length) checks.push({ severity: 'error', message: `以下夜晚缺少明确住宿或在途过夜安排：${missing.map(night => `${night.date}（${night.city}）`).join('、')}。` });
  return checks;
}
