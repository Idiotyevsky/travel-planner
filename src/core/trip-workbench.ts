import { planningWorkRemaining } from './planning-context';
import type { Check, SavedTrip } from './types';
import { tripDates } from './validation';
import { hardBudgetChecks } from './budget-limits';
import { tripBudgetOverview } from './trip-budget';
import { bookingRuleChecks } from './booking-rule-evidence';
import { hotelQuoteChecks } from './hotel-quotes';
import { bookingFareChecks } from './booking-fares';
import { isMobilityCheck } from './mobility';

export function planChecksForDisplay(checks: Check[]) {
  const combination = checks.find(check => check.code === 'external_plan_combination');
  const hasHotelDecisionGap = checks.some(check => check.code === 'hotel_decision_unresolved');
  const hasTransportTimingGap = checks.some(check => check.code === 'transport_service_pending' || check.code === 'booking_cost_ambiguous');
  return checks.filter(check => {
    if (combination && check !== combination && check.code?.endsWith('_schedule_choice') && check.message === combination.message) return false;
    // Deduplicate untyped hotel-review summary warnings when a structured hotel_decision_unresolved already exists.
    if (hasHotelDecisionGap && !check.code && /综合比较(?:尚未完成|为暂定推荐)/.test(check.message)) return false;
    // Avoid repeating transport research gaps when structured transport timing/cost checks already surface the same leg.
    if (hasTransportTimingGap && check.code === 'research_goal_pending' && check.scope?.startsWith('transport:')) return false;
    return true;
  });
}

export function tripWorkbench(trip: SavedTrip) {
  const { overview, dates } = planningWorkRemaining(undefined, trip);
  const budget = tripBudgetOverview(trip), budgetChecks = hardBudgetChecks(budget);
  const pending = [...budgetChecks, ...hotelQuoteChecks(trip), ...bookingRuleChecks(trip), ...bookingFareChecks(trip), ...planChecksForDisplay(trip.checks).filter(check => check.severity !== 'info' && !check.code?.startsWith('budget_hard_limit_') && !check.code?.startsWith('booking_rule_') && check.code !== 'hotel_quote_review' && check.code !== 'booking_price_conflict')];
  const blocking = pending.filter(check => check.severity === 'error');
  const mealPending = pending.some(check => check.code === 'diet_meal_unverified');
  const unsettled = budgetChecks.some(check => check.code === 'budget_hard_limit_pending') || trip.routeNeedsReview || pending.some(check => isMobilityCheck(check) || check.code === 'activity_opening_pending' || check.code === 'ticket_session_pending' || check.code?.startsWith('route_time_') || check.code === 'hotel_candidate_incomplete' || check.code === 'hotel_quote_review' || check.code === 'booking_price_conflict' || check.code?.startsWith('booking_rule_'));
  const preparedDays = Math.max(0, tripDates(trip.draft).length - dates.length);
  const state = trip.kind === 'demo' ? '示例行程'
    : budgetChecks.some(check => check.severity === 'error') ? '有冲突待决定'
    : overview || dates.length ? '部分可用'
    : blocking.length ? '有冲突待决定'
    : unsettled || mealPending ? '部分可用' : '可按方案准备';
  const nextCheck = blocking[0]?.message || (overview ? '方案总览仍需补齐。' : dates.length ? `还有 ${dates.length} 天的每日安排待补齐。` : pending[0]?.message);

  const bookingTasks = trip.plan.bookings.filter(item => !trip.bookedIds.includes(item.id) && (item.priority === 'high' || item.options.some(option => option.selected)));
  return { state, preparedDays, nextCheck, pending, ...budget, bookingTasks };
}
