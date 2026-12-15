import { adjustmentCommitIssues } from './adjustment-transaction';
import { bookingLocked } from './booked-activities';
import { bookingFareConcerns, familyFareNeedsReview, sameTicketAdmission, ticketAdmissionChecks, ticketSessionOffers, ticketSessionOptionKey } from './booking-fares';
import { reconcileBookingCosts } from './booking-ledger';
import { bookingRuleGroups } from './booking-rule-evidence';
import { budgetCategory } from './budget-category';
import { hardBudgetChecks } from './budget-limits';
import { confirmedActivities, matchesConfirmedActivity, verifiedFixedEvents } from './fixed-events';
import { sameJson } from './scoped-trip-change';
import { solveTripSchedule } from './schedule-solver';
import { checkRouteTimes } from './trip-validation';
import { tripBudgetOverview } from './trip-budget';
import { expenseTotal, ticketSelectionSchema, type SavedTrip, type TicketAdmission, type TicketSelection, type TravelPlan } from './types';
import { estimatedTotal, timeMinutes } from './validation';

type Day = TravelPlan['days'][number];
type Item = Day['items'][number];
type Budget = TravelPlan['budget'];
const cityKey = (value?: string) => value?.trim().replace(/市$/, '');
const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const slot = (item: Item) => [item.title, item.start, item.end, item.location, item.bookingId, item.optionIndex];

function ticketActivity(trip: SavedTrip, bookingId: string) {
  const links = trip.plan.days.flatMap(day => day.items.filter(item => item.bookingId === bookingId).map(item => ({ day, item })));
  return links.length === 1 && links[0].item.category === 'sight' ? links[0] : undefined;
}

export function ticketSelectionComparison(trip: SavedTrip, bookingId: string) {
  const booking = trip.plan.bookings.find(value => value.id === bookingId && value.category === 'ticket');
  const entry = booking && ticketActivity(trip, bookingId);
  const option = booking?.options.find(value => value.selected);
  if (!entry || !option) return;
  return { date: entry.day.date, start: entry.item.start, end: entry.item.end, option: option.name,
    window: entry.item.ticketAdmission, price: entry.item.cost };
}

function replaceTicketBudget(stored: Budget, candidate: Budget, beforeId: string, afterId: string) {
  const owns = (row: Budget[number], id: string) => [...row.items || [], ...row.unpricedItems || []].filter(line => line.costId === id).length;
  const originalRows = stored.filter(row => owns(row, beforeId));
  const changedRows = candidate.filter(row => owns(row, afterId));
  const original = originalRows[0], changed = changedRows[0];
  const replacement = changed?.items?.find(line => line.costId === afterId);
  if (originalRows.length !== 1 || changedRows.length !== 1 || owns(original, beforeId) !== 1 || owns(changed, afterId) !== 1 ||
      !replacement || original.category !== changed.category || budgetCategory(original.category) !== 'tickets' ||
      beforeId !== afterId && stored.some(row => owns(row, afterId))) {
    throw new Error('场次票价与原门票费用无法唯一对应，请先核对账本。');
  }
  return stored.map(row => {
    if (row !== original) return row;
    const unpricedItems = row.unpricedItems?.filter(line => line.costId !== beforeId);
    const priced = (row.items || []).map(line => line.costId === beforeId ? replacement : line);
    if (!priced.includes(replacement)) priced.push(replacement);
    const incomplete = unpricedItems?.length ? true : row.unpricedItems?.length ? false : row.incomplete;
    return { ...row, items: priced, unpricedItems, incomplete, amount: incomplete ? null : expenseTotal(priced) };
  });
}

function ticketPlacements(trip: SavedTrip, origin: Day, target: Day, activity: Item, admission: TicketAdmission) {
  const duration = timeMinutes(activity.end) - timeMinutes(activity.start);
  if (!(duration > 0)) return [];
  const earliest = Math.max(timeMinutes(admission.start), target.date === trip.draft.startDate ? timeMinutes(trip.draft.startTime) : 0);
  const closing = target.date === trip.draft.endDate ? timeMinutes(trip.draft.endTime) : 1439;
  const endBy = Math.min(closing, timeMinutes(admission.end) + (admission.kind === 'entry' ? duration - 1 : 0));
  const latest = endBy - duration;
  if (latest < earliest) return [];
  const existing = target.items.filter(item => item !== activity);
  const preferred = target === origin ? timeMinutes(activity.start) : earliest;
  return Array.from({ length: existing.length + 1 }, (_, index) => {
    const previous = existing[index - 1], next = existing[index];
    const minimum = Math.max(earliest, previous ? timeMinutes(previous.end) : earliest);
    const maximum = Math.min(latest, next ? timeMinutes(next.start) - duration : latest);
    const at = Math.min(Math.max(preferred, minimum <= maximum ? minimum : earliest), minimum <= maximum ? maximum : latest);
    return { before: existing.slice(0, index), after: existing.slice(index), start: clock(at), end: clock(at + duration),
      bounds: { startAtLeast: earliest, endBy, movableWithinBounds: true }, overlap: minimum > maximum, distance: Math.abs(at - preferred) };
  }).sort((a, b) => Number(a.overlap) - Number(b.overlap) || a.distance - b.distance);
}

export function buildTicketSelectionProposal(trip: SavedTrip, request: TicketSelection, now = Date.now(), stored = trip) {
  return selectTicket(trip, request, now, stored, false);
}

export function applyPlanningTicket(trip: SavedTrip, request: TicketSelection, now: number) {
  return selectTicket(trip, request, now, trip, true);
}

export function planningTicketChoices(trip: SavedTrip, now: number) {
  let limited = false;
  const groups = trip.plan.bookings.flatMap(booking => {
    if (booking.category !== 'ticket' || bookingLocked(trip, booking.id)) return [];
    const entry = ticketActivity(trip, booking.id), active = booking.options.filter(option => option.selected);
    if (!entry || active.length !== 1 || !active[0].costId || entry.item.costId !== active[0].costId) return [];
    const choices = booking.options.flatMap((option, index) => ticketSessionOffers(trip, booking, index, now).flatMap(({ observation, admission }) => {
      const target = trip.plan.days.find(day => day.date === admission.date);
      if (!target || target !== entry.day && (!cityKey(entry.day.city) || cityKey(entry.day.city) !== cityKey(target.city)) ||
          option === active[0] && (entry.item.ticketAdmission ? sameTicketAdmission(entry.item.ticketAdmission, admission) :
            target === entry.day && entry.item.start >= admission.start && entry.item.start < admission.end &&
            (admission.kind === 'entry' || entry.item.end <= admission.end) && option.price === observation.amount)) return [];
      const request = { bookingId: booking.id, optionKey: ticketSessionOptionKey(option), admission };
      const amount = observation.amount * (option.priceBasis === 'person' ? trip.draft.travelers : 1);
      return [{ request, key: JSON.stringify(request), delta: entry.item.cost === null ? 0 : amount - entry.item.cost }];
    })).sort((a, b) => a.delta - b.delta || a.key.localeCompare(b.key));
    limited ||= choices.length > 3;
    return choices.length ? [choices.slice(0, 3)] : [];
  });
  return { groups, limited };
}

function selectTicket(trip: SavedTrip, request: TicketSelection, now: number, stored: SavedTrip, planning: boolean) {
  const selection = ticketSelectionSchema.parse(request), { admission } = selection;
  const bookings = trip.plan.bookings.filter(item => item.id === selection.bookingId && item.category === 'ticket');
  if (bookings.length !== 1) throw new Error('原票务项目已经变化，请从当前行程重新选择。');
  const booking = bookings[0];
  if (bookingLocked(trip, booking.id)) throw new Error('这项门票已有预订或实付记录，请先核对原订单。');
  const entry = ticketActivity(trip, booking.id), target = trip.plan.days.find(day => day.date === admission.date);
  if (!entry || !target) throw new Error('场次需要对应旅途中一项明确关联的景区活动。');
  const { day: origin, item: activity } = entry;
  if (origin !== target && (!cityKey(origin.city) || cityKey(origin.city) !== cityKey(target.city))) throw new Error('新场次不在同一城市的行程日，请先核对跨城安排。');
  if (origin !== target && (origin.items.length < 2 || target.items.length >= 20)) throw new Error('跨日后有一天会缺少安排，或活动数量超过当天上限。');
  if (confirmedActivities(trip.draft).some(event => event.date === origin.date && matchesConfirmedActivity(event, activity, origin.city)) ||
    verifiedFixedEvents(trip.plan, trip.draft).some(event => event.date === origin.date &&
      (activity.title.includes(event.title) || event.location && activity.location.includes(event.location)))) {
    throw new Error('这项活动属于已确认的固定安排，请先在旅行需求中修改。');
  }
  const index = booking.options.findIndex(option => ticketSessionOptionKey(option) === selection.optionKey);
  const active = booking.options.filter(option => option.selected), previous = active[0];
  if (index < 0 || active.length !== 1 || !previous.costId || activity.costId !== previous.costId ||
      activity.optionIndex !== undefined && booking.options[activity.optionIndex] !== previous) {
    throw new Error('当前票种、实际活动或原费用明细无法唯一对应。');
  }
  if (activity.ticketAdmission && previous === booking.options[index] && sameTicketAdmission(activity.ticketAdmission, admission)) {
    throw new Error('该场次已经在当前行程中。');
  }
  const offer = ticketSessionOffers(trip, booking, index, now).find(value => sameTicketAdmission(value.admission, admission));
  if (!offer) throw new Error('这个场次的日期、适用票价或原文已有变化，请重新核对门票资料。');
  const { observation } = offer;
  const option = { ...booking.options[index], selected: true, price: observation.amount, priceType: 'page' as const, priceIssue: undefined,
    priceText: '', evidence: observation.quote, sourceIds: [...new Set([observation.source.id, ...booking.options[index].sourceIds])],
    appliesTo: `${admission.date} ${admission.start}–${admission.end} ${admission.kind === 'entry' ? '入场' : '使用'}，实际库存待订购时核对。` };
  if (familyFareNeedsReview(trip.draft, booking, option, trip.sources)) throw new Error('所选场次仍缺少全部成人与儿童的适用票价。');
  const replacement = { ...booking, options: booking.options.map((item, position) => position === index ? option : { ...item, selected: false }) };
  const bookingSet = trip.plan.bookings.map(value => value === booking ? replacement : value);
  const scopes = [...new Set([origin.date, target.date])];
  const lockedIds = [...new Set([...trip.bookedIds, ...trip.bookingPayments?.map(payment => payment.bookingId) || []])];
  const routeBaseline = new Set(checkRouteTimes(trip, now).map(check => check.message));
  const originalNeighbor = origin.items.indexOf(activity);
  let failure: string | undefined;
  let deferred: SavedTrip | undefined;
  const placements = ticketPlacements(trip, origin, target, activity, admission);
  for (const placement of planning ? placements.slice(0, 4) : placements) {
    const moved: Item = { ...activity, start: placement.start, end: placement.end, optionIndex: index, ticketAdmission: admission, scheduleEdited: 'explicit',
      sourceIds: [...new Set([...activity.sourceIds, observation.source.id])] };
    const marker = planning && origin !== target ? { scheduleEdited: 'cross_day' as const } : {};
    const seed = trip.plan.days.map(day => day === target ? { ...day, ...marker, items: [...placement.before, moved, ...placement.after] } :
      day === origin ? { ...day, ...marker, items: day.items.filter(item => item !== activity) } : day);
    const trial = { ...trip, plan: { ...trip.plan, days: seed, bookings: bookingSet } };
    const adjustable = [origin.items[originalNeighbor - 1], origin.items[originalNeighbor + 1], placement.before.at(-1), placement.after[0]];
    const { trip: scheduled, days } = solveTripSchedule(trial, { now, dates: scopes, adjustmentBase: trip,
      adjustableItems: new Set(adjustable.filter((item): item is Item => !!item)), bounds: new Map([[moved, placement.bounds]]) });
    const conflict = days.find(day => scopes.includes(day.date) && (day.status === 'conflict' || day.status === 'limited'));
    if (conflict && !planning) { failure ??= conflict.checks.find(check => check.severity === 'error')?.message; continue; }
    const candidate = structuredClone(scheduled);
    const updatedBooking = candidate.plan.bookings.find(value => value.id === booking.id)!;
    if (bookingFareConcerns(candidate, updatedBooking, index, now).length) throw new Error('采用日期或时段仍有不同票价依据，请先核对报价。');
    const conflictsInRules = bookingRuleGroups(updatedBooking, candidate.sources, { days: candidate.plan.days, now })
      .some(group => group.state === 'conflict' && (group.kind === 'conditions' || group.kind === 'time') &&
        (group.optionIndex === undefined || group.optionIndex === index));
    if (conflictsInRules) throw new Error('新场次的预约或使用条件存在冲突，请先核对原文。');
    const ledgerChecks = reconcileBookingCosts(candidate.plan, candidate.sources, candidate.draft, lockedIds);
    const updated = updatedBooking.options[index], current = ticketActivity(candidate, booking.id);
    if (!updated.costId || !current || ledgerChecks.some(check => check.scope === updated.costId) ||
      ticketAdmissionChecks(candidate, now).some(check => check.severity === 'error' && (planning ?
        check.scope === `${admission.date}:${current.item.start}` : check.scope?.startsWith(admission.date)))) {
      throw new Error('改选后的场次或票价未能与活动明细对应。');
    }
    const budget = replaceTicketBudget(stored.plan.budget, candidate.plan.budget, previous.costId, updated.costId);
    const storedActivities = new Map<Item, Item>();
    for (const day of trip.plan.days.filter(day => scopes.includes(day.date))) {
      const original = stored.plan.days.find(value => value.date === day.date);
      if (stored.updatedAt !== trip.updatedAt || stored.id !== trip.id || !original ||
          !sameJson(day.items.map(slot), original.items.map(slot))) throw new Error('当前活动已有更新，请重新打开行程。');
      day.items.forEach((item, index) => storedActivities.set(item, original.items[index]));
    }
    const planDays = stored.plan.days.map(day => {
      if (!scopes.includes(day.date)) return day;
      const layout = seed.find(value => value.date === day.date)!;
      const finalized = candidate.plan.days.find(value => value.date === day.date)!;
      return { ...day, ...marker, items: finalized.items.map((item, position) => {
        const source = layout.items[position], raw = storedActivities.get(source === moved ? activity : source)!;
        if (source === moved) return { ...raw, start: item.start, end: item.end, optionIndex: index, ticketAdmission: admission, scheduleEdited: 'explicit' as const,
          sourceIds: item.sourceIds, cost: item.cost, costId: item.costId, costIncludedAt: item.costIncludedAt };
        if (source.start === item.start && source.end === item.end) return raw;
        return { ...raw, start: item.start, end: item.end, scheduleEdited: 'flexible' as const };
      }) };
    });
    const rawBooking = stored.plan.bookings.find(item => item.id === booking.id);
    if (!rawBooking || !sameJson(rawBooking.options.map(ticketSessionOptionKey), booking.options.map(ticketSessionOptionKey))) {
      throw new Error('票种记录已有更新，请从当前行程重新选择。');
    }
    const storedBookings = stored.plan.bookings.map(item => item !== rawBooking ? item : { ...item, options: item.options.map((entry, position) => {
      if (position !== index) return { ...entry, selected: false };
      return { ...entry, ...option, costId: updated.costId };
    }) });
    const budgetStrategy = stored.plan.budgetStrategy && { ...stored.plan.budgetStrategy, allocations: stored.plan.budgetStrategy.allocations.map(allocation =>
      budgetCategory(allocation.category) === 'tickets' ? candidate.plan.budgetStrategy?.allocations.find(value => value.category === allocation.category) || allocation : allocation) };
    const pending = checkRouteTimes(candidate, now).filter(check => check.severity === 'warning' && !routeBaseline.has(check.message))
      .filter(check => scopes.some(date => check.scope?.includes(date))).map(check => check.message);
    const result: SavedTrip = { ...stored, plan: { ...stored.plan, days: planDays, bookings: storedBookings, budget, budgetStrategy },
      lastAdjustment: { title: `改用「${option.name}」场次`, instruction: `将「${activity.title}」调整到 ${admission.date} ${current.item.start}–${current.item.end}。`,
        requestedAt: new Date(now).toISOString(), status: 'applied', disposition: 'committed', operation: 'itinerary', beforeTotal: estimatedTotal(stored.plan),
        afterTotal: estimatedTotal({ budget }), changes: [`${origin.date} ${activity.start}–${activity.end} → ${admission.date} ${current.item.start}–${current.item.end}`],
        issues: pending } };
    if (planning) {
      const projected = { ...result, lastAdjustment: trip.lastAdjustment };
      if (!conflict) return projected;
      deferred ??= projected;
      continue;
    }
    const overBudget = hardBudgetChecks(tripBudgetOverview(result)).find(check => check.severity === 'error');
    if (overBudget) throw new Error(overBudget.message);
    const issues = adjustmentCommitIssues(trip, result, now);
    if (!issues.length) return result;
    failure ??= issues.join('；');
  }
  if (deferred) return deferred;
  throw new Error(failure || '已确认的活动、开放时段或接驳无法容纳所选场次。');
}

export function assertTicketSelectionReview(current: SavedTrip, result: SavedTrip, selection: TicketSelection) {
  const verified = buildTicketSelectionProposal(current, selection);
  const changes = (trip: SavedTrip) => {
    const fare = trip.plan.bookings.find(booking => booking.id === selection.bookingId)?.options.find(option => option.selected);
    return { ticket: ticketSelectionComparison(trip, selection.bookingId), receipt: [fare?.evidence, fare?.sourceIds],
      days: trip.plan.days.map(day => [day.date, day.items.map(slot)]), budget: tripBudgetOverview(trip), pending: trip.lastAdjustment?.issues };
  };
  if (!sameJson(changes(verified), changes(result))) throw new Error('场次、接驳或费用已变化，请重新核对草案后再采用。');
}
