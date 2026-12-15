import type { SavedTrip } from './types';
import { budgetCategory } from './budget';
import { estimatedTotal, checkPlan, timeMinutes } from './validation';
import { bookingRuleHistorySchemaVersion, budgetKnownAmount, type TravelPlan, type TripDraft } from './types';
import { checkRouteTimes } from './trip-validation';
import { checkMobility } from './mobility';
import { bookingCostProjection } from './booking-ledger';
import { lodgingOptionTotal, segmentChoice, segmentLodgingLedger } from './lodging';
import { bookedActivityEntries, bookingLocked } from './booked-activities';
import { tripBudgetOverview } from './trip-budget';
import { bookingLedgerForecasts, bookingPaymentKey } from './booking-payments';
import { bookingRows } from './booking-workbench';
import { sameJson } from './scoped-trip-change';
import { dateNumber } from './dates';
import { transportTimetable } from './transport-service';

function bookedActivities(trip: SavedTrip, booking: TravelPlan['bookings'][number]) {
  return bookedActivityEntries(trip, booking).map(({ day, item }) => ({ date: day.date, start: item.start, end: item.end, title: item.title, location: item.location,
    transport: item.transport, transportMode: item.transportMode, bookingId: item.bookingId, optionIndex: item.optionIndex, cost: item.cost }));
}

type OrderTime = { date: string; start?: string; end?: string };

function orderedHotelStays(trip: SavedTrip, bookingId: string) {
  return (trip.plan.stay.segments || []).flatMap(segment => {
    const choice = segmentChoice(trip.plan, segment);
    if ((segment.bookingId || choice?.booking.id) !== bookingId) return [];
    return [{ checkIn: segment.checkIn, checkOut: segment.checkOut, city: segment.city, option: choice?.optionIndex ?? segment.optionIndex }];
  }).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
}

function outsideTravelWindow(time: OrderTime, draft: TripDraft) {
  if (!Number.isFinite(dateNumber(time.date))) return;
  if (time.date < draft.startDate || time.date > draft.endDate) return '在新的旅行日期之外';
  if (time.start && time.date === draft.startDate && timeMinutes(time.start) < timeMinutes(draft.startTime)) return '早于新的出发时窗';
  if (time.end && time.date === draft.endDate && timeMinutes(time.end) > timeMinutes(draft.endTime)) return '晚于新的到家时窗';
}

/** Reject only newly incompatible dates or times proven by the current order links. */
export function protectedScheduleConflicts(previous: SavedTrip, draft: TripDraft) {
  if (previous.draft.startDate === draft.startDate && previous.draft.endDate === draft.endDate &&
      previous.draft.startTime === draft.startTime && previous.draft.endTime === draft.endTime) return [];
  const { plan } = previous, conflicts = new Set<string>();
  for (const booking of plan.bookings.filter(booking => bookingLocked(previous, booking.id))) {
    const linked = plan.days.flatMap(day => day.items.filter(item => item.bookingId === booking.id)
      .map(item => ({ date: day.date, start: item.start, end: item.end, optionIndex: item.optionIndex })));
    const points: OrderTime[] = [...linked];
    if (booking.category === 'transport') for (const [index, option] of booking.options.entries()) {
      if (!option.selected && booking.options.length !== 1 && !linked.some(item => item.optionIndex === index)) continue;
      const service = transportTimetable(previous.sources, option)?.service;
      if (service) points.push({ date: service.departure.date, start: service.departure.time }, { date: service.arrival.date, end: service.arrival.time });
    }
    if (booking.category === 'hotel') {
      const stays = orderedHotelStays(previous, booking.id);
      for (const stay of stays) points.push({ date: stay.checkIn }, { date: stay.checkOut });
      if (!stays.length) for (const night of plan.nightAssignments || []) {
        const date = dateNumber(night.date);
        if (night.kind === 'hotel' && night.bookingId === booking.id && Number.isFinite(date)) {
          points.push({ date: night.date }, { date: new Date(date + 86_400_000).toISOString().slice(0, 10) });
        }
      }
    }
    for (const time of points) {
      const reason = outsideTravelWindow(time, draft);
      if (reason && reason !== outsideTravelWindow(time, previous.draft)) conflicts.add(`「${booking.title}」的 ${time.date} 安排${reason}`);
    }
  }
  return [...conflicts];
}

export function protectedScheduleMessage(conflicts: string[]) {
  return `${conflicts.slice(0, 3).join('；')}${conflicts.length > 3 ? `，另有 ${conflicts.length - 3} 项冲突` : ''}。请调整旅行日期或时窗，或先核对已有订单。`;
}

function settlementLinkIssues(previous: SavedTrip, next: SavedTrip) {
  const records = previous.bookingPayments || [];
  if (!records.length) return [];
  const priorRows = bookingRows(previous), nextRows = bookingRows(next);
  const priorKeys = new Set(priorRows.map(row => bookingPaymentKey(row, previous.draft)));
  const nextKeys = new Set(nextRows.map(row => bookingPaymentKey(row, next.draft)));
  const before = bookingLedgerForecasts(previous, priorRows), after = bookingLedgerForecasts(next, nextRows);
  return records.flatMap(record => {
    if (priorKeys.has(record.key) && !nextKeys.has(record.key)) return [`已有账目与原订购项目的关联会丢失：${record.title}`];
    if (record.category === 'transport' && previous.draft.includeTransport !== next.draft.includeTransport) return [];
    const forecast = before.get(record.key);
    return forecast !== undefined && forecast !== after.get(record.key) ? [`已有账目的原费用明细被改写：${record.title}`] : [];
  });
}

/** A failed proposal remains in the run checkpoint; it cannot replace the approved trip. */
export function retainApprovedTrip(previous: SavedTrip, proposal: SavedTrip, issues: string[]): SavedTrip {
  const next = structuredClone(previous);
  // Rejected work has no new committed revision. Later local edits must still
  // target the approved snapshot, including its original concurrency token.
  next.sources = proposal.sources;
  next.research = proposal.research;
  next.apiRuns = proposal.apiRuns;
  next.checks = [...next.checks, ...issues.map(issue => ({ severity: 'warning' as const, message: `本次调整待完成：${issue}` }))];
  next.lastAdjustment = { title: '未完成的调整', instruction: '继续整理上次调整', requestedAt: proposal.updatedAt, beforeTotal: estimatedTotal(previous.plan), ...proposal.lastAdjustment, status: 'unchanged', disposition: 'rejected', afterTotal: estimatedTotal(previous.plan), changes: [], issues: [...new Set(issues)] };
  return next;
}

/** This check is independent of the model's self-audit. */
export function adjustmentCommitIssues(previous: SavedTrip, next: SavedTrip, now = Date.now()): string[] {
  const issues: string[] = [];
  const previousRouteErrors = new Set([...checkRouteTimes(previous, now), ...checkMobility(previous, now)].filter(check => check.severity === 'error').map(check => check.message));
  issues.push(...[...checkRouteTimes(next, now), ...checkMobility(next, now)].filter(check => check.severity === 'error' && !previousRouteErrors.has(check.message)).map(check => check.message));
  const boundedEvidence = ['hotel_evidence', 'booking_evidence'].includes(next.lastAdjustment?.operation || '');
  const bookingEvidence = next.lastAdjustment?.operation === 'booking_evidence';
  const stripRules = (booking: TravelPlan['bookings'][number] | undefined) => {
    if (!bookingEvidence || !booking || booking.category === 'hotel') return booking;
    const { ruleObservations: _observations, ...rest } = booking;
    return rest;
  };
  if (!boundedEvidence && next.lastAdjustment?.status !== 'applied') issues.push('调整尚未通过验收', ...next.lastAdjustment?.issues || []);
  if (JSON.stringify(next.bookedIds) !== JSON.stringify(previous.bookedIds)) issues.push('调整不能更改已订状态');
  if (!sameJson(next.bookingPayments || [], previous.bookingPayments || [])) issues.push('调整不能改写已有付款和冲减账目');
  issues.push(...settlementLinkIssues(previous, next));
  const protectedIds = new Set([...previous.bookedIds, ...(previous.bookingPayments || []).map(payment => payment.bookingId)]);
  const floors = new Map<string, number>();
  for (const booking of previous.plan.bookings.filter(booking => protectedIds.has(booking.id))) {
    const kind = previous.bookedIds.includes(booking.id) ? '已预订' : '已有账目的';
    if (JSON.stringify(stripRules(next.plan.bookings.find(item => item.id === booking.id))) !== JSON.stringify(stripRules(booking))) issues.push(`${kind}项目被改写：${booking.title}`);
    if (JSON.stringify(bookedActivities(previous, booking)) !== JSON.stringify(bookedActivities(next, booking))) issues.push(`${kind}项目的实际日期、班次或安排被改写：${booking.title}`);
    if (booking.category === 'hotel') {
      const stays = orderedHotelStays(previous, booking.id);
      if (stays.length && !sameJson(stays, orderedHotelStays(next, booking.id))) issues.push(`${kind}酒店的入住、退房或房型日期被改写：${booking.title}`);
      const nights = (trip: SavedTrip) => (trip.plan.nightAssignments || []).filter(night => night.bookingId === booking.id && night.kind === 'hotel').map(night => night.date).sort();
      const knownNights = nights(previous);
      if (!stays.length && knownNights.length && !sameJson(knownNights, nights(next))) issues.push(`${kind}酒店的过夜日期被改写：${booking.title}`);
    }
    const option = booking.options.find(option => option.selected) || (booking.options.length === 1 ? booking.options[0] : undefined);
    const category = booking.category === 'hotel' ? 'lodging' : booking.category === 'ticket' ? 'tickets' : 'intercity';
    let amount: number | null = null;
    if (booking.category === 'hotel' && previous.plan.stay.segments?.length) {
      amount = segmentLodgingLedger(previous.plan, previous.draft, booking.id).knownAmount;
    } else if (option) {
      const nights = previous.plan.stay.nights ?? previous.plan.budgetStrategy?.nights ?? previous.plan.days.length - 1;
      amount = booking.category === 'hotel' ? lodgingOptionTotal(option, previous.draft, nights) : bookingCostProjection(previous, booking, option).amount;
    }
    if (amount !== null) floors.set(category, (floors.get(category) || 0) + amount);
  }
  for (const [category, floor] of floors) {
    const amount = (trip: SavedTrip) => trip.plan.budget.filter(row => budgetCategory(row.category) === category).reduce((sum, row) => sum + budgetKnownAmount(row), 0);
    if (amount(next) + .005 < floor && !(boundedEvidence && amount(previous) === amount(next))) issues.push(`已订费用未完整保留在${category}账本中`);
  }
  const beforeErrors = new Set(checkPlan(previous.plan, previous.draft, tripBudgetOverview(previous), previous.sources).filter(check => check.severity === 'error').map(check => check.message));
  issues.push(...checkPlan(next.plan, next.draft, tripBudgetOverview(next), next.sources).filter(check => check.severity === 'error' && !beforeErrors.has(check.message)).map(check => check.message));
  if (next.lastAdjustment?.operation === 'hotel_evidence') {
    if (JSON.stringify(next.draft) !== JSON.stringify(previous.draft) || JSON.stringify(next.plan.days) !== JSON.stringify(previous.plan.days)) issues.push('酒店资料更新越界改写需求或每日行程');
    const immutable = (trip: SavedTrip) => ({ ...trip.plan, bookings: trip.plan.bookings.filter(booking => booking.category !== 'hotel'), budget: trip.plan.budget.filter(row => budgetCategory(row.category) !== 'lodging'), hotelDecision: undefined, hotelDecisions: undefined, budgetStrategy: undefined });
    if (JSON.stringify(immutable(previous)) !== JSON.stringify(immutable(next))) issues.push('酒店资料更新越界改写其他方案内容');
  }
  if (bookingEvidence) {
    const immutable = (trip: SavedTrip) => ({ draft: trip.draft, plan: { ...trip.plan, bookings: trip.plan.bookings.map(booking => {
      if (booking.category === 'hotel') return booking;
      if ((next.schemaVersion || 1) >= bookingRuleHistorySchemaVersion) return stripRules(booking);
      const { strategy: _strategy, when: _when, sourceIds: _sources, ruleObservations: _rules, ...fixed } = booking;
      return { ...fixed, options: booking.options.map(option => { const { cancellation: _cancellation, conditions: _conditions, sourceIds: _optionSources, ...fixedOption } = option; return fixedOption; }) };
    }) } });
    if (JSON.stringify(immutable(previous)) !== JSON.stringify(immutable(next))) issues.push('规则补查越界改写了需求、票种、班次、金额或行程');
  }
  return [...new Set(issues)];
}
