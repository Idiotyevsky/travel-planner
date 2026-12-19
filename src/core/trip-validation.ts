import { reviewHash, itinerarySummary } from './plan-review';
import { sessionGaps } from './fact-scope';
import { checkPriceCurrencies } from './price-currency';
import { quarantineBookingPrices } from './booking-price-validation';
import {checkHotelTiming} from './hotel-timing';
import { hotelReadiness } from './hotel-readiness';
import { validateHotelDecisionSnapshot } from './hotel-facts';
import { hotelCandidates } from './hotels';
import { reconcileBookingCosts } from './booking-ledger';
import { datesPending, overviewPending, pendingDate, usableDay } from './planning-context';
import type { Check, SavedTrip, TravelPlan } from './types';
import { checkPlan } from './validation';
import { scheduleActivityRouteLegs, scheduleRouteChecks } from './route-timing';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { budgetCategory } from './budget';
import { hotelAtDate, segmentChoice, segmentLodgingLedger, staySegmentKey } from './lodging';
import { tripBudgetOverview } from './trip-budget';
import { bookingRuleChecks } from './booking-rule-evidence';
import { hotelQuoteChecks } from './hotel-quotes';
import { transportTimingChecks } from './transport-timing';
import { refreshResearchGoalChecks } from './planning-tasks';
import { checkMobility, isMobilityCheck } from './mobility';

function reconcileQuarantinedLodging(trip: SavedTrip) {
  const { plan, draft } = trip;
  const unverified = (option?: TravelPlan['bookings'][number]['options'][number]) => option?.price === null && !!option.priceIssue;
  const segments = plan.stay.segments;
  if (segments?.length) {
    if (!segments.some(segment => unverified(segmentChoice(plan, segment, draft)?.option))) return;
    const lodging = segmentLodgingLedger(plan, draft);
    plan.budget = plan.budget.filter(row => budgetCategory(row.category) !== 'lodging');
    plan.budget.push({ category: '住宿', ...lodging, note: '按住宿段汇总有依据的费用，待核价格保留为缺口。' });
    for (const day of plan.days) for (const item of day.items.filter(item => item.category === 'hotel')) {
      const checkout = /退房|离店|取.*行李|拿.*行李/.test(item.title);
      if (item.cost !== 0 && unverified(hotelAtDate(plan, day.date, checkout, draft)?.option)) item.cost = null;
    }
    plan.stay.nightlyBudget = null;
    return;
  }
  const affected = plan.bookings.filter(booking => booking.category === 'hotel' && booking.options.some(option => option.selected && unverified(option)));
  if (!affected.length) return;
  plan.budget = plan.budget.filter(row => budgetCategory(row.category) !== 'lodging');
  plan.budget.push({ category: '住宿', amount: null, items: [], incomplete: true, note: '已选房型金额待核查。', unpricedItems: affected.map(booking => ({ label: booking.title, quantity: Math.max(1, plan.stay.nights || 0) })) });
  plan.stay.nightlyBudget = null;
  for (const day of plan.days) for (const item of day.items) {
    if (item.category === 'hotel' && item.cost !== 0 && (!item.bookingId || affected.some(booking => booking.id === item.bookingId))) item.cost = null;
  }
}

/** A local validation pass only: opening a trip never invokes providers or models. */
export function checkRouteTimes(trip: SavedTrip, now = Date.now()): Check[] {
  const hasGeoData = Object.keys(trip.placeLookups || {}).length > 0 || Object.keys(trip.directions || {}).length > 0;
  const legs = trip.plan.days.flatMap((day, index) => scheduleRouteChecks(day.date, scheduleActivityRouteLegs(trip, index, now, true)));
  return [
    ...transportTimingChecks(trip, now),
    ...(hasGeoData ? legs : legs.map(check => check.code === 'route_time_missing' ? { ...check, severity: 'info' as const } : check)),
    ...scheduleDayBoundaries(trip, now).flatMap(edge => edge.check ? [edge.check] : []),
  ];
}

export function checkHotelSelection(trip: SavedTrip): Check[] {
  const segments = trip.plan.stay.segments;
  const candidates = segments?.length ? segments.flatMap(segment => hotelCandidates(trip, staySegmentKey(segment))) : hotelCandidates(trip);
  const readinessChecks: Check[] = candidates.filter(candidate => candidate.selected).flatMap(candidate => {
    const readiness = hotelReadiness(trip, candidate);
    const scope = candidate.segmentKey || candidate.key;
    if (readiness.operatingNotice) return [{ severity: 'warning', code: 'hotel_operation_review', scope,
      message: `${candidate.booking.title}：${readiness.operatingNotice.issue}。${trip.bookedIds.includes(candidate.booking.id) ? '请联系酒店核对已有预订。' : '请核对本段住宿。'}` }];
    return readiness.adoptable || trip.bookedIds.includes(candidate.booking.id) ? [] : [{ severity: 'warning', code: 'hotel_candidate_incomplete', scope, message: `${candidate.booking.title}仍是待完善的住宿提案：${readiness.gaps.join('；')}` }];
  });
  const decisions = trip.plan.hotelDecisions?.length ? trip.plan.hotelDecisions : trip.plan.hotelDecision ? [trip.plan.hotelDecision] : [];
  const decisionChecks: Check[] = decisions.filter(decision => decision.status !== 'recommended' && decision.status !== 'user_selected').map(decision => ({
    code: 'hotel_decision_unresolved', scope: decision.segmentKey || 'stay', severity: 'warning',
    message: decision.status==='stale' ? '原住宿比较的条件或判断规则已更新，历史结论仅供参考；已选住宿和费用保留。' : `住宿${decision.status === 'provisional' ? '为暂定选择' : '比较尚未完成'}：${decision.reason || '需要补充决策依据'}`,
  }));
  return [...decisionChecks, ...readinessChecks];
}

export function revalidateTrip(trip: SavedTrip): SavedTrip {
  const protectedIds = [...new Set([...trip.bookedIds, ...(trip.bookingPayments || []).map(payment => payment.bookingId)])];
  const priceChecks = quarantineBookingPrices(trip.plan, trip.sources, protectedIds, { draft: trip.draft, hold: false });
  reconcileQuarantinedLodging(trip);
  const ledgerChecks = reconcileBookingCosts(trip.plan, trip.sources, trip.draft, protectedIds);
  validateHotelDecisionSnapshot(trip);
  if(trip.planReview && trip.planReview.fingerprint!==reviewHash(trip)){
    trip={...trip,plan:{...trip.plan,summary:itinerarySummary(trip.plan)},planReview:{fingerprint:reviewHash(trip),changes:[]}};
  }
  const planChecks = checkPlan(trip.plan, trip.draft, tripBudgetOverview(trip), trip.sources);
  const oldPlanChecks = new Set(planChecks.map(check => check.message));
  const retained = refreshResearchGoalChecks(trip.checks, trip.sources, trip.draft).filter(check => {
    if (check.code?.startsWith('diet_meal_') || check.code?.startsWith('activity_opening_') || check.code?.startsWith('ticket_session_') || isMobilityCheck(check)) return false;
    if (check.code === 'hotel_decision_unresolved' || check.code === 'hotel_candidate_incomplete' || check.code === 'hotel_operation_review' || check.code === 'hotel_quote_review' || check.code?.startsWith('route_time_') || check.code?.startsWith('currency_') || check.code?.startsWith('booking_price_') || check.code?.startsWith('booking_rule_') || check.code?.startsWith('budget_hard_limit_') || check.code === 'booking_cost_ambiguous' || oldPlanChecks.has(check.message)) return false;
    return check.code === 'published_planning_reuse' || check.code === 'research_goal_pending' || check.code?.startsWith('external_') || check.severity === 'warning' && (
      /网页|查询|资料|模型|调查|本次调整|已保留/.test(check.message) || check.message.startsWith(overviewPending) || check.message === datesPending || !!pendingDate(check.message)
    );
  });
  const checks = [...new Map([...sessionGaps(trip), ...planChecks, ...checkHotelTiming(trip), ...checkRouteTimes(trip), ...checkMobility(trip), ...checkHotelSelection(trip), ...hotelQuoteChecks(trip), ...priceChecks, ...ledgerChecks, ...checkPriceCurrencies(trip.plan, trip.sources, trip.bookedIds), ...bookingRuleChecks(trip), ...retained.filter(c=>!c.code?.startsWith('hotel_checkin_'))].map(check => [`${check.code || ''}:${check.scope || ''}:${check.message}`, check])).values()];
  return { ...trip, checks, status: !trip.plan.days.some(usableDay) ? 'research_only' : trip.routeNeedsReview || checks.some(check => check.severity !== 'info') ? 'needs_review' : 'complete' };
}
