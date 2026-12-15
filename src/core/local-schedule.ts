import { adjustmentCommitIssues } from './adjustment-transaction';
import { bookedActivityEntries, bookingLocked } from './booked-activities';
import { directionKey, measuredWalkingDistance } from './directions';
import { confirmedActivities, matchesConfirmedActivity, verifiedFixedEvents } from './fixed-events';
import { contextCities, splitLocationNames } from './location-names';
import { splitPlaceScope } from './place-identity';
import { detailedDayRouteStops } from './route-map';
import { flexibleScheduleItems, scheduleActivityRouteLegs, scheduleLegEndpoints } from './route-timing';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { solveTripSchedule } from './schedule-solver';
import { sameJson } from './scoped-trip-change';
import { inferredTransportMode, isRoadReference, isScheduledTransport, transportModeLabels } from './transport-mode';
import { localScheduleEditSchema, type LocalScheduleEdit, type SavedTrip, type TravelPlan } from './types';
import { estimatedTotal } from './validation';
import { editedVenueHoursChecks } from './venue-hours';

type Day = TravelPlan['days'][number];
type Item = Day['items'][number];
type Timing = { available?: number; required?: number; walking?: number; status: 'ready' | 'pending' };
type Connection = { label: string; before?: Timing; after?: Timing };
const visibleSlot = ({ title, location, category, start, end, scheduleEdited }: Item) => ({ title, location, category, start, end, scheduleEdited });

export function activityTimeLock(trip: SavedTrip, day: Day, item: Item) {
  if (item.category === 'transport' || item.category === 'hotel') return '交通和住宿时段随各自的班次或订单调整。';
  const related = trip.plan.bookings.filter(booking => booking.id === item.bookingId ||
    booking.category === 'ticket' && bookedActivityEntries(trip, booking).some(entry => entry.day === day && entry.item === item));
  if (related.some(booking => bookingLocked(trip, booking.id))) return '这项活动涉及已订项目或实付记录，请先核对订单。';
  if (item.bookingId || item.optionIndex !== undefined || item.ticketAdmission || related.length) return '这项活动有关联票种或预订，请先核对可用时段。';
  const ambiguousOrder = item.category === 'sight' && trip.plan.bookings.some(booking => booking.category === 'ticket' &&
    bookingLocked(trip, booking.id) && !bookedActivityEntries(trip, booking).length &&
    (!booking.city || !day.city || day.city.includes(booking.city) || booking.city.includes(day.city)));
  if (ambiguousOrder) return '当天可能涉及尚未定位到活动的已订门票，请先核对订单。';
  if (confirmedActivities(trip.draft).some(event => event.date === day.date && matchesConfirmedActivity(event, item, day.city)) ||
    verifiedFixedEvents(trip.plan, trip.draft).some(event => event.date === day.date &&
      (item.title.includes(event.title) || event.location && item.location.includes(event.location)))) return '这项活动对应已确认的固定时段，请先更新旅行需求。';
  if (/已预约|已预订|已购票|已经购票|固定场次|场次|开演|预约时段|演出时间|会议|会面|接送/.test(item.title + item.description)) {
    return '这项活动包含预约、场次或约定时间，请先核对原安排。';
  }
  return '';
}

function city(value = '') {
  const names = contextCities(value.normalize('NFKC'));
  return names.length === 1 && !/待定|待核|未知|未定/.test(names[0]) ? names[0].replace(/市$/, '') : '';
}

function sameDayTimeZone(left?: string, right?: string) {
  const canonical = (zone: string) => new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  try { return canonical(left || right || 'UTC') === canonical(right || left || 'UTC'); }
  catch { return false; }
}

export function activityMoveDates(trip: SavedTrip, origin: Day, item: Item): Day[] {
  if (origin.items.length < 2 || crossDateActivityLock(trip, origin, item)) return [];
  const cityName = city(origin.city);
  if (!cityName) return [];
  const placeCities = detailedDayRouteStops(trip, trip.plan.days.indexOf(origin)).filter(stop => stop.items.includes(item))
    .flatMap(stop => [stop.place?.city, splitPlaceScope(stop.name).city]).filter((name): name is string => !!name);
  if (placeCities.some(name => city(name) !== cityName)) return [];
  return trip.plan.days.filter(day => day !== origin && day.items.length < 20 && day.date >= trip.draft.startDate && day.date <= trip.draft.endDate &&
    city(day.city) === cityName && sameDayTimeZone(origin.timeZone, day.timeZone));
}

function crossDateActivityLock(trip: SavedTrip, day: Day, item: Item) {
  if (item.costIncludedAt || item.costId && trip.plan.days.some(day => day.items.some(entry => entry !== item && entry.costId === item.costId))) {
    return '这项活动的费用与其他日程合并记录，请先核对费用归属。';
  }
  if (/\d{4}[-年/\.]\d{1,2}[-月/\.]\d{1,2}|仅(?:本日|当天|周[一二三四五六日天])|只在/.test(`${item.title} ${item.description}`)) {
    return '原活动说明包含指定日期或适用日期限制，请先核对新日期。';
  }
  const places = splitLocationNames(item.location).filter(name => name.length > 2).map(name => splitPlaceScope(name).name);
  const citesPlace = (value: string) => places.some(place => value.includes(place));
  if (day.items.some(entry => entry !== item && (entry.category === 'transport' && citesPlace(entry.title + entry.location) ||
    citesPlace(entry.transport) && /从|出发|接驳|前往|抵达|步行|乘/.test(entry.transport)))) {
    return '原日期另有明确指向此地点的接驳安排，请先核对接驳再移动活动。';
  }
  return '';
}

function connections(trip: SavedTrip, date: string, now: number) {
  const index = trip.plan.days.findIndex(day => day.date === date);
  const result = new Map<string, { label: string; timing: Timing; binding: string }>();
  if (index < 0) return result;
  const counts = new Map<string, number>();
  for (const leg of scheduleActivityRouteLegs(trip, index, now)) {
    const route = scheduleLegEndpoints(leg), occurrence = counts.get(route) || 0;
    counts.set(route, occurrence + 1);
    const clockBinding = leg.window ? '' : [...leg.from.items, ...leg.to.items].map(item => `${item.start}–${item.end}`).join(',');
    const walking = trip.draft.mobility?.maxWalkingMeters === undefined ? undefined : measuredWalkingDistance(leg.route, now);
    result.set(`${route}:${occurrence}`, {
      label: `${leg.from.name} → ${leg.to.name}`,
      binding: `${leg.query ? directionKey(leg.query) : leg.mode}|${clockBinding}`,
      timing: { available: leg.window?.available, required: leg.status === 'ready' ? leg.required : undefined,
        ...(walking === undefined ? {} : { walking }),
        status: leg.status === 'ready' && leg.window ? 'ready' : 'pending' },
    });
  }
  for (const edge of scheduleDayBoundaries(trip, now).filter(edge => edge.before === index || edge.before === index - 1)) {
    const left = trip.plan.days[edge.before], right = trip.plan.days[edge.before + 1];
    const from = left.items.at(-1), to = right.items[0];
    result.set(`overnight:${left.date}:${right.date}`, {
      label: `跨日接驳 ${left.date} ${from?.title || ''} → ${right.date} ${to?.title || ''}`,
      binding: [from?.title, from?.location, to?.title, to?.location,
        ...(edge.available === undefined ? [from?.end, to?.start] : []), ...edge.queries.map(directionKey)].join('|'),
      timing: { available: edge.available, required: edge.minimum,
        status: edge.available !== undefined && edge.minimum !== undefined ? 'ready' : 'pending' },
    });
  }
  return result;
}

export function localScheduleConnections(before: SavedTrip, after: SavedTrip, dates: string | readonly string[], now = Date.now()): Connection[] {
  const scopes = typeof dates === 'string' ? [dates] : [...new Set(dates)];
  const read = (trip: SavedTrip) => new Map(scopes.flatMap(date => [...connections(trip, date, now)].map(([key, value]) => {
    const overnight = key.startsWith('overnight:');
    return [overnight ? key : `${date}:${key}`, { ...value, label: scopes.length > 1 && !overnight ? `${date} · ${value.label}` : value.label }] as const;
  })));
  const original = read(before), edited = read(after);
  return [...new Set([...original.keys(), ...edited.keys()])].flatMap(key => {
    const previous = original.get(key), next = edited.get(key);
    return sameJson(previous, next) ? [] : [{ label: next?.label || previous!.label, before: previous?.timing, after: next?.timing }];
  });
}

function nearbyFlexibleItems(trip: SavedTrip, original: Day, shifted: Day, from: number, to: number) {
  const eligible = flexibleScheduleItems(trip), affected = new Set<Item>();
  for (const [day, index] of [[original, from], [shifted, to]] as const) {
    for (const direction of [-1, 1]) {
      for (let position = index + direction; eligible.has(day.items[position]); position += direction) {
        affected.add(day.items[position]);
      }
    }
  }
  return affected;
}

export function buildLocalScheduleProposal(trip: SavedTrip, request: LocalScheduleEdit, now = Date.now(), stored = trip) {
  const { date, targetDate = date, activity, start, end } = localScheduleEditSchema.parse(request);
  const origin = trip.plan.days.find(day => day.date === date);
  const matches = origin?.items.filter(item => sameJson(item, activity)) || [];
  if (!origin || matches.length !== 1) throw new Error('这项活动已变化或无法唯一定位，请从当前日程重新选择。');
  const item = matches[0], lock = activityTimeLock(trip, origin, item);
  if (lock) throw new Error(lock);
  const target = trip.plan.days.find(day => day.date === targetDate);
  const crossDay = targetDate !== date;
  if (!target) throw new Error('请选择这次旅行已安排的日期。');
  if (crossDay) {
    const relation = crossDateActivityLock(trip, origin, item);
    if (relation) throw new Error(relation);
    if (origin.items.length < 2 || target.items.length >= 20) throw new Error('移动后有一天会缺少安排，或活动数量超过当天上限。');
    if (!activityMoveDates(trip, origin, item).includes(target)) throw new Error('请选择同一城市、当地时区一致的行程日。');
  }
  if (start >= end) throw new Error('结束时间必须晚于开始时间。');
  if (!crossDay && start === item.start && end === item.end) throw new Error('请填写新的活动时段。');
  if (targetDate === trip.draft.startDate && start < trip.draft.startTime || targetDate === trip.draft.endDate && end > trip.draft.endTime) {
    throw new Error('新时段超出已确认的出发或到家时间。');
  }

  const mode = inferredTransportMode(item.transport);
  const transport = crossDay && item.transport ? mode && !isScheduledTransport(mode) && !isRoadReference(mode) ? transportModeLabels[mode] : '接驳待核对' : item.transport;
  const moved: Item = { ...item, start, end, transport, scheduleEdited: 'explicit' };
  const marker = crossDay ? { scheduleEdited: 'cross_day' as const } : {};
  const shifted: Day = { ...target, ...marker, items: [...target.items.filter(entry => entry !== item), moved].sort((a, b) => a.start.localeCompare(b.start)) };
  const layout = trip.plan.days.map(day => day === target ? shifted : day === origin ? { ...day, ...marker, items: day.items.filter(entry => entry !== item) } : day);
  const seed = { ...trip, plan: { ...trip.plan, days: layout } };
  const dates = crossDay ? [date, targetDate].sort() : [date];
  const adjustableItems = nearbyFlexibleItems(trip, origin, shifted, origin.items.indexOf(item), shifted.items.indexOf(moved));
  const { trip: candidate } = solveTripSchedule(seed, { now, dates, adjustmentBase: trip, adjustableItems });
  const changes = [crossDay ? `「${item.title}」${date} ${item.start}–${item.end} → ${targetDate} ${start}–${end}` :
    `${date}「${item.title}」${item.start}–${item.end} → ${start}–${end}`];
  const originalItems = new Map<Item, Item>();
  if (stored.id !== trip.id || stored.updatedAt !== trip.updatedAt) throw new Error('本机行程版本已有变化，请重开日程后再调整。');
  for (const day of new Set([origin, target])) {
    const raw = stored.plan.days.find(entry => entry.date === day.date);
    if (!raw || !sameJson(raw.items.map(visibleSlot), day.items.map(visibleSlot))) throw new Error('本机行程版本已有变化，请重开日程后再调整。');
    day.items.forEach((entry, index) => originalItems.set(entry, raw.items[index]));
  }
  const reviewedDays = [...candidate.plan.days];
  const days = stored.plan.days.map(day => {
    if (!dates.includes(day.date)) return day;
    const index = trip.plan.days.findIndex(entry => entry.date === day.date);
    const planned = layout[index], updated = candidate.plan.days[index];
    reviewedDays[index] = { ...updated, items: updated.items.map((entry, position) => entry === planned.items[position] ? entry : { ...entry, scheduleEdited: 'flexible' }) };
    const items = updated.items.map((entry, position) => {
      const prior = planned.items[position], raw = originalItems.get(prior === moved ? item : prior)!;
      if (prior === moved) return { ...raw, start, end, transport, scheduleEdited: 'explicit' as const };
      if (entry === prior) return raw;
      changes.push(`${crossDay ? day.date : '同日'}接驳所需调整「${entry.title}」至 ${entry.start}–${entry.end}`);
      return { ...raw, start: entry.start, end: entry.end, scheduleEdited: 'flexible' as const };
    });
    const overlap = items.findIndex((entry, position) => position > 0 && entry.start < items[position - 1].end &&
      (!day.items.includes(entry) || !day.items.includes(items[position - 1])));
    if (overlap >= 0) {
      const other = planned.items[overlap] === moved ? items[overlap - 1] : items[overlap];
      throw new Error(`${crossDay ? `${day.date} ` : ''}新时段与「${other.title}」重叠，请另选时段。`);
    }
    return { ...day, ...marker, items };
  });

  const connections = localScheduleConnections(trip, candidate, dates, now);
  const pending = connections.filter(({ after }) => after?.status === 'pending').map(({ label }) => `「${label}」在新时段的接驳用时待核对。`);
  const conflicts = connections.filter(({ after }) => after?.available !== undefined && after.required !== undefined && after.available < after.required)
    .map(({ label, after }) => `「${label}」的接驳缺少 ${after!.required! - after!.available!} 分钟。`);
  const walkingLimit = trip.draft.mobility?.maxWalkingMeters;
  if (walkingLimit !== undefined) for (const { label, after } of connections) {
    if (after?.walking !== undefined && after.walking > walkingLimit) conflicts.push(`「${label}」需步行 ${after.walking} 米，超过每段接驳 ${walkingLimit} 米的上限。`);
  }
  const hours = editedVenueHoursChecks([{ ...shifted, items: [moved] }], trip.sources, now);
  if (crossDay && item.cost !== null && item.cost > 0) pending.push(`${targetDate}「${item.title}」沿用原参考费用，新日期的实际费用待核对。`);
  const total = estimatedTotal(trip.plan);
  const lastAdjustment: SavedTrip['lastAdjustment'] = {
    title: crossDay ? `移动「${item.title}」到另一日` : `调整「${item.title}」的时段`,
    instruction: crossDay ? `将「${item.title}」从 ${date} 移到 ${targetDate} ${start}–${end}，核对两天受影响的接驳。` :
      `将 ${date} 的活动调整到 ${start}–${end}，核对这次变化涉及的接驳。`,
    requestedAt: new Date(now).toISOString(), status: 'applied', disposition: 'committed', operation: 'itinerary',
    beforeTotal: total, afterTotal: total, changes, issues: [...pending, ...hours.filter(check => check.severity === 'warning').map(check => check.message)],
  };
  const checked = { ...candidate, plan: { ...candidate.plan, days: reviewedDays }, lastAdjustment };
  const checks = [...new Set([...conflicts, ...hours.filter(check => check.severity === 'error').map(check => check.message), ...adjustmentCommitIssues(trip, checked, now)])];
  if (checks.length) throw new Error(checks.join('；'));
  return { ...stored, plan: { ...stored.plan, days }, lastAdjustment };
}

export function assertLocalScheduleReview(current: SavedTrip, result: SavedTrip, edit: LocalScheduleEdit, stored = current) {
  const verified = buildLocalScheduleProposal(current, edit, Date.now(), stored);
  if (!sameJson(verified.plan, result.plan) || !sameJson(verified.lastAdjustment?.issues, result.lastAdjustment?.issues)) {
    throw new Error('路线或场地资料状态已有变化，请重新核对草案后再采用。');
  }
}
