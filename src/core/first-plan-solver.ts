import { bookedActivityEntries, bookingLocked } from './booked-activities';
import { directionKey, directionTimingReady, savedDirection, type DirectionQuery } from './directions';
import { applyPlanningHotels, knownRoomCapConflict, planningHotelChoices, planningHotelCommute, planningHotelLabels, withPlanningHotelNote } from './hotel-schedule-solver';
import { checkHotelTiming } from './hotel-timing';
import { localScheduleConnections } from './local-schedule';
import { checkMobility } from './mobility';
import { scheduleActivityRouteLegs } from './route-timing';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { changedScheduleDates, solveTripSchedule } from './schedule-solver';
import { sameJson } from './scoped-trip-change';
import { applyPlanningTicket, planningTicketChoices, ticketSelectionComparison } from './ticket-selection';
import { applyPlanningTransport, planningTransportChoices, planningTransportLabels, planningTransportReview } from './transport-schedule-solver';
import { tripBudgetOverview } from './trip-budget';
import { checkRouteTimes } from './trip-validation';
import type { Check, SavedTrip } from './types';
import { checkPlan } from './validation';

type Hotel = ReturnType<typeof planningHotelChoices>['groups'][number][number];
type Transport = ReturnType<typeof planningTransportChoices>['groups'][number][number];
type Ticket = ReturnType<typeof planningTicketChoices>['groups'][number][number];
type Choice = { kind: 'hotel'; hotel: Hotel } | { kind: 'transport'; transport: Transport } | { kind: 'ticket'; ticket: Ticket };
type Option = { choice: Choice; key: string; delta: number };
type Recipe = { choices: Choice[]; delta: number; key: string };
type Feasible = { trip: SavedTrip; choices: Choice[]; changes: string[]; amount: number; commute: number; key: string };
export const firstPlanLimits = { combinations: 48, comparisonRoutes: 8 } as const;

function combinations(groups: Option[][], budget: ReturnType<typeof tripBudgetOverview>) {
  let recipes: Recipe[] = [{ choices: [], delta: 0, key: '' }], limited = false;
  const remaining = Array<number>(groups.length + 1).fill(0);
  for (let index = groups.length - 1; index >= 0; index--) {
    remaining[index] = remaining[index + 1] + Math.min(0, ...groups[index].map(option => option.delta));
  }
  for (const [index, group] of groups.entries()) {
    const projectedGap = (recipe: Recipe) => budget.hard ? Math.max(0, Math.round((budget.gap + recipe.delta + remaining[index + 1]) * 100)) : 0;
    const next = recipes.flatMap(recipe => [recipe, ...group.map(({ choice, key, delta }) => ({
      choices: [...recipe.choices, choice], delta: recipe.delta + delta, key: `${recipe.key}/${key}`,
    }))]).sort((a, b) => projectedGap(a) - projectedGap(b) || a.choices.length - b.choices.length || a.delta - b.delta || a.key.localeCompare(b.key));
    limited ||= next.length > firstPlanLimits.combinations + 1;
    recipes = next.slice(0, firstPlanLimits.combinations + 1);
    if (recipes.every(recipe => recipe.key)) recipes.splice(-1, 1, { choices: [], delta: 0, key: '' });
  }
  return { recipes: recipes.filter(recipe => recipe.key), limited };
}

function timingChecks(trip: SavedTrip, now: number) {
  return [...checkRouteTimes(trip, now), ...checkHotelTiming(trip), ...checkMobility(trip, now)];
}

function ordersPreserved(original: SavedTrip, next: SavedTrip) {
  const orders = (trip: SavedTrip) => trip.plan.bookings.filter(booking => bookingLocked(original, booking.id))
    .map(booking => [booking, bookedActivityEntries(trip, booking).map(({ day, item }) => [day.date, item])]);
  return sameJson(orders(original), orders(next)) && sameJson(original.bookedIds, next.bookedIds) &&
    sameJson(original.bookingPayments, next.bookingPayments);
}

function routeEvidence(trip: SavedTrip, dates: string[], now: number) {
  const include = trip.plan.days.map(day => dates.includes(day.date));
  const direct = trip.plan.days.flatMap((_, index) => !include[index] ? [] : scheduleActivityRouteLegs(trip, index, now)
    .flatMap(leg => leg.query && !directionTimingReady(leg.route, now) ? [leg.query] : []));
  const overnight = scheduleDayBoundaries(trip, now).flatMap(edge => edge.check && (include[edge.before] || include[edge.before + 1]) ? edge.queries : []);
  return [...direct, ...overnight].filter(query => !directionTimingReady(savedDirection(trip.directions, query), now));
}

function withDecision(trip: SavedTrip, checks: Check[]) {
  if (!checks.length) return trip;
  const replaced = new Set(checks.map(check => check.code));
  return { ...trip, checks: [...trip.checks.filter(check => !replaced.has(check.code)), ...checks] };
}

export function reviewFirstPlanSchedule(trip: SavedTrip, now: number) {
  const routes = new Map<string, DirectionQuery>();
  if (trip.kind !== 'ai') return { trip, routes: [] as DirectionQuery[] };
  const originalBudget = tripBudgetOverview(trip), originalTiming = timingChecks(trip, now);
  const originalChecks = checkPlan(trip.plan, trip.draft, originalBudget, trip.sources, now);
  const roomCap = knownRoomCapConflict(trip);
  const timeConflict = originalTiming.some(check => check.severity === 'error');
  const planConflict = originalChecks.some(check => check.severity === 'error');
  const budgetPending = originalBudget.hard && originalBudget.unknownCosts > 0;
  const transport = planningTransportChoices(trip, now);
  const needsRepair = timeConflict || planConflict || roomCap || budgetPending || transport.timeConflict;

  const hotel = planningHotelChoices(trip, now), ticket = planningTicketChoices(trip, now);
  const groups: Option[][] = [
    ...transport.groups.map(group => group.map(value => ({ ...value, choice: { kind: 'transport' as const, transport: value } }))),
    ...hotel.groups.map(group => group.map(value => ({ ...value, choice: { kind: 'hotel' as const, hotel: value } }))),
    ...ticket.groups.map(group => group.map(value => ({ ...value, choice: { kind: 'ticket' as const, ticket: value } }))),
  ];
  const { recipes, limited: searchLimited } = combinations(groups, originalBudget);
  const gaps = new Set<string>();
  const feasible: Feasible[] = [];
  const warningKey = (check: Check) => `${check.code}:${check.scope}`;
  const originalWarnings = new Set(originalTiming.filter(check => check.severity === 'warning').map(warningKey));
  let examined = 0, minimumGap: number | undefined;
  for (const recipe of recipes) {
    examined++;
    const hotels = recipe.choices.flatMap(choice => choice.kind === 'hotel' ? [choice.hotel] : []);
    const services = recipe.choices.flatMap(choice => choice.kind === 'transport' ? [choice.transport] : []);
    const tickets = recipe.choices.flatMap(choice => choice.kind === 'ticket' ? [choice.ticket] : []);
    const staged = applyPlanningTransport(trip, services);
    if (!staged) { gaps.add('候选班次的票价无法与账本逐项对应。'); continue; }
    let candidate = staged;
    try {
      candidate = applyPlanningHotels(candidate, hotels);
      for (const option of tickets) candidate = applyPlanningTicket(candidate, option.request, now);
    } catch (error) {
      gaps.add(error instanceof Error ? error.message : '候选无法与当前日程或费用对应。');
      continue;
    }
    const budget = tripBudgetOverview(candidate);
    if (budget.hard && (budget.gap > 0 || budget.unknownCosts) || knownRoomCapConflict(candidate)) {
      if (budget.gap > 0 && budget.hard) minimumGap = Math.min(minimumGap ?? Infinity, budget.gap);
      gaps.add(budget.unknownCosts && budget.hard ? '仍有费用缺少依据，无法确认预算硬上限。' : '组合的全程支出或房价仍超过已确认上限。');
      continue;
    }
    const dates = changedScheduleDates(trip, candidate);
    candidate = solveTripSchedule(candidate, { now, dates, adjustmentBase: trip }).trip;
    const hard = [...checkPlan(candidate.plan, candidate.draft, budget, candidate.sources, now), ...timingChecks(candidate, now)]
      .filter(check => check.severity === 'error');
    if (hard.length || !ordersPreserved(trip, candidate)) {
      gaps.add(hard[0]?.message || '组合改动了固定或已订安排。');
      continue;
    }

    const transportReview = planningTransportReview(candidate, services, now);
    const commute = planningHotelCommute(candidate, hotels, now);
    const pending = localScheduleConnections(trip, candidate, dates, now).find(connection => connection.after?.status === 'pending' &&
      !transportReview.measured.has(connection.label.replace(/^\d{4}-\d{2}-\d{2} · /, '')) &&
      (connection.before?.status !== 'pending' || (connection.after.available ?? 0) < (connection.before.available ?? 0)));
    const newWarning = timingChecks(candidate, now).find(check => check.severity === 'warning' && !originalWarnings.has(warningKey(check)));
    if (transportReview.issues.length || commute === undefined || pending || newWarning) {
      gaps.add(transportReview.issues[0] || (pending ? `「${pending.label}」缺少可核对的接驳耗时。` : newWarning?.message) || '备选酒店的入住条件或接驳仍需核对。');
      const oldKeys = new Set(routeEvidence(trip, dates, now).map(directionKey));
      for (const query of [...transportReview.routes, ...routeEvidence(candidate, dates, now).filter(query => !oldKeys.has(directionKey(query)))]) {
        if (routes.size >= firstPlanLimits.comparisonRoutes) break;
        routes.set(directionKey(query), query);
      }
      continue;
    }

    const changes = [...planningHotelLabels(hotels), ...planningTransportLabels(services), ...tickets.map(({ request }) => {
      const result = ticketSelectionComparison(candidate, request.bookingId)!;
      const title = candidate.plan.bookings.find(booking => booking.id === request.bookingId)?.title;
      return `${title}采用${result.date} ${result.start}–${result.end}「${result.option}」`;
    })];
    feasible.push({ trip: candidate, choices: recipe.choices, changes, amount: budget.amount, commute, key: recipe.key });
    if (feasible.length === 3) break;
  }

  if (feasible.length) {
    const ranked = feasible.sort((a, b) => a.choices.length - b.choices.length || a.commute - b.commute || a.amount - b.amount || a.key.localeCompare(b.key));
    const describe = ({ changes, amount, commute }: Feasible) => `${changes.join('、')}，预计 ¥${amount}${commute ? `，变更酒店接驳约 ${commute} 分钟` : ''}`;
    if (!needsRepair) {
      const message = `首版保留当前安排。已核对的其他组合包括${ranked.slice(0, 2).map(describe).join('；')}。实际库存和成交金额在订购时确认。`;
      return { trip: withDecision(trip, [{ code: 'external_plan_combination', severity: 'info', message }]), routes: [] as DirectionQuery[] };
    }
    const [chosen, ...alternatives] = ranked;
    const money = chosen.amount === originalBudget.amount ? '' : `已知全程支出由 ¥${originalBudget.amount} 调整为 ¥${chosen.amount}。`;
    const other = alternatives.map(describe);
    const message = `联合核对 ${examined} 个组合后，${chosen.changes.join('、')}。${money}${other.length ? `其他已通过核对的组合包括${other.join('；')}。` : ''}实际库存和成交金额在订购时确认。`;
    const kinds = new Set(chosen.choices.map(choice => choice.kind));
    const codes = ['external_plan_combination', ...(kinds.has('hotel') ? ['external_hotel_schedule_choice'] : []),
      ...(kinds.has('ticket') ? ['external_ticket_schedule_choice'] : []), ...(kinds.has('transport') ? ['external_transport_schedule_choice'] : [])];
    const result = kinds.has('hotel') ? withPlanningHotelNote(chosen.trip, message) : chosen.trip;
    return { trip: withDecision(result, codes.map(code => ({ code, severity: 'info', message }))), routes: [] as DirectionQuery[] };
  }

  if (!needsRepair) return { trip, routes: [] as DirectionQuery[] };

  const limited = searchLimited || transport.limited || hotel.limited || ticket.limited;
  const why = [...new Set([...gaps, ...transport.gaps])].slice(0, 5).join(' ');
  const over = minimumGap === undefined ? '' : `已测算的候选中，最小超出额为 ¥${minimumGap}。`;
  const reason = `${examined ? `核对了 ${examined} 个组合。` : ''}${limited ? '已达到本轮候选搜索范围。' : ''}目前缺少同时满足时间、费用和已确认安排的替代组合。${over}${why || (timeConflict || planConflict ? [...originalTiming, ...originalChecks].find(check => check.severity === 'error')?.message || '' : '')}`;
  const codes = ['external_plan_combination', ...(hotel.groups.length ? ['external_hotel_schedule_choice'] : []),
    ...(ticket.groups.length ? ['external_ticket_schedule_choice'] : []), ...(transport.groups.length || transport.gaps.length ? ['external_transport_schedule_choice'] : [])];
  return { trip: withDecision(trip, codes.map(code => ({ code, severity: 'warning', message: reason }))), routes: [...routes.values()] };
}

export function solveFirstPlanSchedule(trip: SavedTrip, now: number) {
  return reviewFirstPlanSchedule(trip, now).trip;
}
