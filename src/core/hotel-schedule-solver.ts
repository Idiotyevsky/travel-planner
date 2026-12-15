import { budgetCategory } from './budget-category';
import { bookedActivityEntries } from './booked-activities';
import { nightsBetween } from './dates';
import { directionKey } from './directions';
import { factValidity } from './evidence-freshness';
import { hotelRequirements, validateHotelDecisionSnapshot } from './hotel-facts';
import { hotelPublicBody, propertySources } from './hotel-evidence';
import { verifiedHotelAssurance } from './hotel-quotes';
import { hotelReadiness } from './hotel-readiness';
import { hotelCandidates, hotelPropertyKey, selectHotelCandidate, type HotelCandidate } from './hotels';
import { checkHotelTiming } from './hotel-timing';
import { segmentChoice, staySegmentKey, type StaySegment } from './lodging';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { solveTripSchedule } from './schedule-solver';
import { scheduleRouteLegs } from './route-timing';
import { tripBudgetOverview } from './trip-budget';
import { checkRouteTimes } from './trip-validation';
import { checkPlan } from './validation';
import type { SavedTrip } from './types';

export const hotelScheduleLimits = { alternativesPerStay: 2, combinations: 24 } as const;
type Choice = { segment: StaySegment; current: Pick<HotelCandidate, 'booking' | 'option'>; candidate: HotelCandidate; key: string; delta: number };
type Combination = { changes: Choice[]; delta: number; key: string };
type CandidateResult = { trip: SavedTrip; amount: number; moves: number; commute: number; key: string; changes: Choice[] };

function quoteReady(trip: SavedTrip, candidate: HotelCandidate, segment: StaySegment, now: number) {
  const option = candidate.option;
  if (option.observedPrice || option.priceScope !== 'trip_quote' || !hotelReadiness(trip, candidate).adoptable) return false;
  if (!verifiedHotelAssurance(candidate.booking, option, trip.sources, trip.draft, [{ ...segment, nights: nightsBetween(segment.checkIn, segment.checkOut) }], now)) return false;
  const requirements = hotelRequirements(trip.draft);
  if (requirements.some(requirement => requirement.hard && ['accessible', 'bathroom'].includes(requirement.id))) return false;
  return !requirements.some(requirement => requirement.hard && requirement.id === 'refundable') || /免费取消/.test(option.hotelQuote?.cancellationQuote || '');
}

export function planningHotelChoices(trip: SavedTrip, now: number) {
  const groups: Choice[][] = [];
  let limited = false;
  const decisions = [...trip.plan.hotelDecisions || [], ...trip.plan.hotelDecision ? [trip.plan.hotelDecision] : []];
  for (const segment of trip.plan.stay.segments || []) {
    const scope = staySegmentKey(segment), incumbent = segmentChoice(trip.plan, segment, trip.draft);
    if (!incumbent || trip.bookedIds.includes(incumbent.booking.id) || decisions.some(decision => decision.status === 'user_selected' && (!decision.segmentKey || decision.segmentKey === scope))) continue;
    if (trip.bookingPayments?.some(payment => payment.bookingId === incumbent.booking.id)) continue;
    const candidates = hotelCandidates(trip, scope), current = candidates.find(candidate => candidate.booking.id === incumbent.booking.id && candidate.optionIndex === incumbent.optionIndex);
    if (!current?.selected || current.total === null) continue;
    const distinct = new Set<string>();
    const alternatives = candidates.filter(candidate => !candidate.selected && candidate.total !== null && !trip.bookedIds.includes(candidate.booking.id) && !trip.bookingPayments?.some(payment => payment.bookingId === candidate.booking.id))
      .filter(candidate => !decisions.some(decision => decision.segmentKey === scope && decision.status !== 'stale' && decision.comparisons.some(comparison => comparison.key === candidate.key && comparison.fit === 'exclude')))
      .sort((a, b) => a.total! - b.total! || a.key.localeCompare(b.key)).filter(candidate => {
        const identity = hotelPropertyKey(candidate, trip.sources);
        if (distinct.has(identity) || !quoteReady(trip, candidate, segment, now)) return false;
        distinct.add(identity);
        return true;
      });
    limited ||= alternatives.length > hotelScheduleLimits.alternativesPerStay;
    if (alternatives.length) groups.push(alternatives.slice(0, hotelScheduleLimits.alternativesPerStay).map(candidate => ({
      segment, current: incumbent, candidate, key: `${scope}=${candidate.key}`, delta: candidate.total! - current.total!,
    })));
  }
  return { groups, limited };
}

function combinationsFor(trip: SavedTrip, now: number) {
  let combinations: Combination[] = [{ changes: [], delta: 0, key: '' }];
  let { groups, limited } = planningHotelChoices(trip, now);
  for (const options of groups) {
    combinations = combinations.flatMap(previous => [previous, ...options.map(choice => ({
      changes: [...previous.changes, choice], delta: previous.delta + choice.delta, key: `${previous.key}/${choice.key}`,
    }))]).sort((a, b) => a.delta - b.delta || a.changes.length - b.changes.length || a.key.localeCompare(b.key));
    limited ||= combinations.length > hotelScheduleLimits.combinations;
    combinations = combinations.slice(0, hotelScheduleLimits.combinations);
  }
  return { combinations: combinations.filter(combination => combination.changes.length), limited };
}

function involvedDates(trip: SavedTrip, changes: Choice[]) {
  return trip.plan.days.filter(day => changes.some(({ segment }) => day.date >= segment.checkIn && day.date <= segment.checkOut)).map(day => day.date);
}

export function applyPlanningHotels(trip: SavedTrip, changes: Choice[]) {
  if (!changes.length) return trip;
  let next = trip;
  for (const { segment, candidate } of changes) next = selectHotelCandidate(next, candidate.booking.id, candidate.optionIndex, next.updatedAt, staySegmentKey(segment));
  // Local selection shares the same transaction rules. The planner owns the
  // result and does not record its own decision as a user action.
  next.localChange = trip.localChange;
  next.plan.hotelDecision = structuredClone(trip.plan.hotelDecision);
  next.plan.hotelDecisions = structuredClone(trip.plan.hotelDecisions);
  next.routeNeedsReview = trip.routeNeedsReview;
  next.updatedAt = trip.updatedAt;
  validateHotelDecisionSnapshot(next);
  return next;
}

function unchangedBookings(before: SavedTrip, after: SavedTrip) {
  return before.plan.bookings.filter(booking => before.bookedIds.includes(booking.id)).every(booking => {
    const next = after.plan.bookings.find(item => item.id === booking.id);
    const activities = (trip: SavedTrip) => bookedActivityEntries(trip, booking).map(entry => [entry.day.date, entry.item]);
    return JSON.stringify(next) === JSON.stringify(booking) && JSON.stringify(activities(before)) === JSON.stringify(activities(after));
  });
}

export function planningHotelCommute(trip: SavedTrip, changes: Choice[], now: number) {
  let minutes = 0;
  const boundaries = scheduleDayBoundaries(trip, now);
  for (const { segment, current, candidate } of changes) {
    if (hotelPropertyKey(current, trip.sources) === hotelPropertyKey(candidate, trip.sources)) continue;
    const sources = propertySources(trip, candidate);
    if (!sources.some(source => factValidity(source, 'rules', now).fresh && /入住时间\s*[：:]?\s*(?:[01]?\d|2[0-3]):[0-5]\d\s*(?:后|以后|起)/.test(hotelPublicBody(source)))) return;
    if (boundaries.some(edge => edge.check && trip.plan.days[edge.before].date >= segment.checkIn && trip.plan.days[edge.before].date < segment.checkOut)) return;
    const hotel = candidate.booking.id;
    const legs = trip.plan.days.flatMap((day, index) => day.date >= segment.checkIn && day.date <= segment.checkOut ? scheduleRouteLegs(trip, index, now) : [])
      .filter(leg => [leg.from, leg.to].some(stop => stop.items.some(item => item.category === 'hotel' && item.bookingId === hotel)));
    if (!legs.length || legs.some(leg => leg.status !== 'ready' || !leg.window || !leg.query)) return;
    minutes += legs.reduce((sum, leg) => sum + leg.required!, 0);
  }
  return minutes;
}

export function planningHotelLabels(changes: Choice[]) {
  return changes.map(({ candidate, segment }) => `${segment.city} ${segment.checkIn} 至 ${segment.checkOut}采用${candidate.booking.title}「${candidate.option.name}」`);
}

export function withPlanningHotelNote(trip: SavedTrip, reason: string) {
  const stay = { ...trip.plan.stay, reason: `${trip.plan.stay.reason}\n${reason}`.slice(-10_000) };
  const row = trip.plan.budget.find(expense => budgetCategory(expense.category) === 'lodging');
  const budget = trip.plan.budget.map(expense => expense === row ? { ...expense, note: `${expense.note}\n${reason}`.slice(-2_000) } : expense);
  return { ...trip, plan: { ...trip.plan, stay, budget } };
}

function timeChecks(trip: SavedTrip, now: number) {
  return [...checkRouteTimes(trip, now), ...checkHotelTiming(trip)];
}

export function knownRoomCapConflict(trip: SavedTrip) {
  const cap = trip.draft.hotelNightlyBudget;
  if (cap == null || !hotelRequirements(trip.draft).some(requirement => requirement.id === 'budget' && requirement.hard)) return false;
  const rooms = trip.draft.roomCount ?? Math.ceil(trip.draft.travelers / 2);
  return trip.plan.stay.segments?.some(segment => hotelCandidates(trip, staySegmentKey(segment)).some(candidate =>
    candidate.selected && candidate.total !== null && candidate.total > cap * rooms * nightsBetween(segment.checkIn, segment.checkOut))) ?? false;
}

/** Choose only when the current proposal has a concrete conflict and every
 * changed product and route is independently supported by existing evidence. */
export function solveHotelSchedule(trip: SavedTrip, now: number) {
  const skip = { trip, status: 'unchanged' as const, reason: '', examined: 0 };
  if (trip.kind !== 'ai' || !trip.plan.stay.segments?.length) return skip;
  const originalBudget = tripBudgetOverview(trip), originalChecks = timeChecks(trip, now);
  const budgetConflict = originalBudget.hard && originalBudget.gap > 0, roomCapConflict = knownRoomCapConflict(trip);
  const actionable = originalChecks.some(check => check.severity === 'error' && (check.code === 'hotel_checkin_conflict' ||
    check.code === 'route_time_cross_day_conflict' || check.code === 'route_time_conflict' && trip.plan.bookings.some(booking => booking.category === 'hotel' && check.message.includes(booking.title))));
  if (!budgetConflict && !roomCapConflict && !actionable) return skip;
  const { combinations, limited } = combinationsFor(trip, now);
  const originalPending = new Set(originalChecks.filter(check => check.severity === 'warning').map(check => check.code + ':' + check.scope));
  const routes = (trip: SavedTrip) => scheduleDayBoundaries(trip, now).flatMap(edge => edge.queries.map(directionKey));
  const originalRoutes = new Set(routes(trip));
  const results: CandidateResult[] = [];
  let examined = 0;
  for (const combination of combinations) {
    examined++;
    let candidate: SavedTrip;
    try { candidate = applyPlanningHotels(trip, combination.changes); } catch { continue; }
    const budget = tripBudgetOverview(candidate);
    if (budget.hard && (budget.gap > 0 || budget.unknownCosts) || knownRoomCapConflict(candidate)) continue;
    const trial = solveTripSchedule(candidate, { now, dates: involvedDates(candidate, combination.changes) });
    candidate = trial.trip;
    const checks = timeChecks(candidate, now);
    if (checks.some(check => check.severity === 'error' || check.severity === 'warning' && !originalPending.has(check.code + ':' + check.scope))) continue;
    if (scheduleDayBoundaries(candidate, now).some(edge => edge.check && edge.queries.some(query => !originalRoutes.has(directionKey(query))))) continue;
    if (checkPlan(candidate.plan, candidate.draft, budget).some(check => check.severity === 'error') || !unchangedBookings(trip, candidate)) continue;
    const commute = planningHotelCommute(candidate, combination.changes, now);
    if (commute === undefined) continue;
    results.push({ trip: candidate, amount: budget.amount, moves: combination.changes.length, commute, key: combination.key, changes: combination.changes });
  }
  const result = results.sort((a, b) => a.moves - b.moves || a.commute - b.commute || a.amount - b.amount || a.key.localeCompare(b.key))[0];
  if (!result) return { trip, status: limited ? 'limited' as const : 'pending' as const, examined, reason: `${budgetConflict || roomCapConflict ? '现有住宿组合涉及预算硬上限冲突。' : '现有行程有待处理的时间冲突。'}${limited ? '在本轮的住宿候选搜索上限内，' : ''}尚未找到可由保存的指定日期报价、入住条件及接驳资料共同支持的替代组合。` };
  const change = planningHotelLabels(result.changes).join('、');
  const reason = `联合核对 ${examined} 个住宿与日程组合后，${change}。${budgetConflict || roomCapConflict ? `已知支出由 ¥${originalBudget.amount} 调整为 ¥${result.amount}。` : ''}${result.commute ? `变更酒店的已保存接驳合计 ${result.commute} 分钟。` : ''}房价依据对应入住条件的页面，实际库存待订购时确认。`;
  return { trip: withPlanningHotelNote(result.trip, reason), status: 'chosen' as const, reason, examined };
}
