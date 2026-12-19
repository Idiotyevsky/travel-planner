import * as harness from './agent-harness';
import { matchingPassage } from './fact-scope';
import { reviewTrip } from './review-investigation';
import { reviewHash, reviewSuggestions } from './plan-review';
import { confirmedNotes, type TripSkeleton } from './skeleton-planner';
import { tripDates } from './validation';
import { repairCandidate, safeImprovement, simulateTiming } from './plan-repair';
import { displaySummary, inspect, reviewStatus, itinerarySummary } from './plan-review';
import { newPlanningRun, planningRunSchema } from './planning-run';
import { sessionGaps } from './fact-scope';
import { ApiSession } from './api-session';
import { beforeEach, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { changedScheduleDates, solveTripSchedule } from './schedule-solver';
import { dayRouteStops, detailedDayRouteStops, placeLookupKey, routeDirectionQuery } from './route-map';
import { directionKey } from './directions';
import { plannedDirections, prepareTripMap } from './map-plan';
import { generateTrip } from './agent';
import type { Place, Settings, TravelPlan } from './types';
import { scheduleDayBoundaries } from './schedule-boundaries';
import { checkRouteTimes } from './trip-validation';
import { parseSavedTrip } from './storage';
import { bookingOptionSchema } from './types';
import { sixDayTrip } from './test-fixtures/six-day-trip';
import { crossDayScheduleFixture } from './test-fixtures/local-schedule';
import { assertLocalScheduleReview, buildLocalScheduleProposal, localScheduleConnections } from './local-schedule';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { hasKey: true, hasAmapKey: false, searchEnabled: false, model: 'deepseek-flash' };
const signal = () => new AbortController().signal;
type Activity = TravelPlan['days'][number]['items'][number];
const activity = (title: string, location: string, start: string, end: string, category: Activity['category'] = 'sight'): Activity => ({
  title, location, start, end, category, description: '', transport: '步行', cost: 0, sourceIds: [],
});
const times = (items: Activity[]) => items.map(item => [item.start, item.end]);

function fixture(now = Date.now()) {
  const trip = demoTrip();
  trip.draft = { ...trip.draft, startTime: '09:00', endTime: '18:00', mustVisit: '', transport: '步行' };
  trip.plan.stay = { ...trip.plan.stay, segments: [], nights: 0 };
  trip.plan.bookings = [];
  trip.plan.days = [{ date: trip.draft.startDate, theme: '街区散步', city: '杭州', items: [
    activity('甲公园游览', '甲公园', '09:00', '09:30'),
    activity('乙街自由活动', '乙街', '09:35', '10:05'),
    activity('确认好时间的会面', '', '10:35', '11:00', 'rest'),
  ] }, { date: trip.draft.endDate, theme: '休息', city: '杭州', items: [activity('休息', '', '09:00', '11:00', 'rest')] }];
  const observedAt = new Date(now).toISOString();
  trip.placeLookups = Object.fromEntries(['甲公园', '乙街'].map((name, i) => {
    const place: Place = { id: name, name, city: '杭州市', address: name, longitude: 120 + i * .01, latitude: 30, provider: 'amap', coordinateSystem: 'gcj02' };
    return [placeLookupKey(name), { checkedAt: observedAt, selectedId: name, candidates: [place], selection: 'manual' }];
  }));
  const [from, to] = dayRouteStops(trip, 0);
  const query = routeDirectionQuery(trip, from, to)!;
  trip.directions = { [directionKey(query)]: { mode: 'walking', status: 'ready', queriedAt: observedAt, duration: 1200, distance: 1000, message: '', parts: [{ kind: 'walking', name: '步行接驳', path: [[120, 30], [120.01, 30]] }] } };
  return { trip, now };
}

beforeEach(() => request.mockReset());

it('replays the same minimum shift with preserved duration, bookings, costs and unrelated dates', () => {
  const { trip, now } = fixture(), original = structuredClone(trip);
  const first = solveTripSchedule(trip, { now });
  const second = solveTripSchedule(structuredClone(trip), { now });
  expect(first).toEqual(second);
  expect(first.days[0]).toMatchObject({ status: 'feasible', changed: true, checks: [] });
  expect(first.days[0].expanded).toBeGreaterThan(0);
  expect(times(first.trip.plan.days[0].items)).toEqual([['09:00', '09:30'], ['09:50', '10:20'], ['10:35', '11:00']]);
  expect(first.trip.plan.days[1]).toBe(trip.plan.days[1]);
  expect(first.trip.plan.budget).toBe(trip.plan.budget);
  expect(first.trip.plan.bookings).toBe(trip.plan.bookings);
  expect(trip).toEqual(original);
  expect(solveTripSchedule(first.trip, { now }).days[0]).toMatchObject({ changed: false, expanded: 0 });
  expect(request).not.toHaveBeenCalled();
});

it('locally retimes the chosen activity and moves only an adjacent flexible slot to restore the measured transfer', () => {
  const { trip, now } = fixture();
  const day = trip.plan.days[0];
  day.items[2].location = '会议室';
  const meetingPlace: Place = { id: '会议室', name: '会议室', city: '杭州市', address: '会议室', longitude: 120.02, latitude: 30, provider: 'amap', coordinateSystem: 'gcj02' };
  trip.placeLookups![placeLookupKey(meetingPlace.name)] = { checkedAt: new Date(now).toISOString(), selectedId: meetingPlace.id, candidates: [meetingPlace], selection: 'manual' };
  const [, street, meeting] = detailedDayRouteStops(trip, 0);
  const route = routeDirectionQuery(trip, street, meeting)!;
  trip.directions![directionKey(route)] = { ...Object.values(trip.directions!)[0], duration: 300, distance: 300 };
  const edit = { date: day.date, activity: day.items[0], start: '09:05', end: '09:35' };
  const result = buildLocalScheduleProposal(trip, edit, now);
  expect(times(result.plan.days[0].items)).toEqual([['09:05', '09:35'], ['09:55', '10:25'], ['10:35', '11:00']]);
  expect(result.plan.days[0].items.map(item => item.scheduleEdited)).toEqual(['explicit', 'flexible', undefined]);
  expect(result.plan.days[1]).toBe(trip.plan.days[1]);
  expect(result.plan.budget).toBe(trip.plan.budget);
  expect(result.plan.bookings).toBe(trip.plan.bookings);
  expect(result.directions).toBe(trip.directions);
  expect(result.lastAdjustment?.changes).toHaveLength(2);
  expect(localScheduleConnections(trip, result, day.date, now)).toContainEqual({
    label: '甲公园 → 乙街',
    before: { available: 5, required: 20, status: 'ready' },
    after: { available: 20, required: 20, status: 'ready' },
  });
  expect(() => assertLocalScheduleReview(trip, result, edit)).not.toThrow();
  Object.values(trip.directions!)[0].queriedAt = '2000-01-01T00:00:00Z';
  expect(() => assertLocalScheduleReview(trip, result, edit)).toThrow();
  expect(request).not.toHaveBeenCalled();
});

it('keeps an unmeasured transfer to an edited ordinary meal visible on reopen', () => {
  const { trip, now } = fixture(), day = trip.plan.days[0];
  const meal = activity('午餐', '银杏餐馆', '12:00', '13:00', 'meal');
  day.items.push(meal);
  const edit = { date: day.date, activity: meal, start: '12:10', end: '13:00' };
  const proposal = buildLocalScheduleProposal(trip, edit, now);
  expect(proposal.lastAdjustment?.issues).toEqual(expect.arrayContaining([expect.stringContaining('银杏餐馆')]));
  expect(parseSavedTrip(proposal).checks).toContainEqual(expect.objectContaining({ code: 'route_time_missing', message: expect.stringContaining('银杏餐馆') }));
});

it('blocks a known connection conflict and holds fixed or purchased activities in place', () => {
  const { trip, now } = fixture(), day = trip.plan.days[0], item = day.items[0];
  day.items[1].title = '乙街游览';
  const baseline = { date: day.date, activity: item, start: '09:01', end: '09:34' };
  expect(() => buildLocalScheduleProposal(trip, baseline, now)).toThrow('接驳缺少 19 分钟');
  expect(() => buildLocalScheduleProposal(trip, { ...baseline, end: '09:50' }, now)).toThrow('与「乙街游览」重叠');
  trip.draft.fixedCommitments = [{ date: day.date, id: 'fixed', kind: 'event', title: item.title, city: '杭州', location: item.location, startTime: item.start, endTime: item.end }];
  expect(() => buildLocalScheduleProposal(trip, baseline, now)).toThrow('已确认的固定时段');
  trip.draft.fixedCommitments = [];
  const booking = { ...demoTrip().plan.bookings[0], category: 'ticket' as const, id: 'park-ticket', title: item.title, options: [] };
  trip.plan.bookings = [booking];
  trip.bookingPayments = [{ key: 'park-payment', bookingId: booking.id, title: booking.title, amountMinor: 900, recordedAt: new Date(now).toISOString(), category: 'ticket' }];
  expect(() => buildLocalScheduleProposal(trip, baseline, now)).toThrow('实付记录');
});

it('checks the dated venue hours of a moved activity on reopen and leaves different dates as pending', () => {
  const { trip, now } = fixture();
  const day = trip.plan.days[0], item = day.items[0];
  item.sourceIds = ['opening'];
  const source = { id: 'opening', url: 'https://example.org/opening', title: item.location, queriedAt: new Date(now).toISOString(),
    kind: 'web' as const, state: 'read' as const, excerpt: '', content: `${item.location} 2001-01-01 开放时间：09:00–09:30` };
  trip.sources = [source];
  const edit = { date: day.date, activity: item, start: '09:01', end: '09:15' };
  const pending = buildLocalScheduleProposal(trip, edit, now);
  expect(parseSavedTrip(pending).checks).toContainEqual(expect.objectContaining({ code: 'activity_opening_pending' }));
  source.content = `${item.location} ${day.date} 开放时间：09:00–09:10`;
  expect(() => buildLocalScheduleProposal(trip, edit, now)).toThrow('所列营业时段为 09:00–09:10');
  source.content = `${item.location} ${day.date} 开放时间：09:00–10:00`;
  expect(parseSavedTrip(buildLocalScheduleProposal(trip, edit, now)).checks.some(check => check.code?.startsWith('activity_opening_'))).toBe(false);
});

it('moves one ordinary activity on the same clock to another same-city date and checks both route changes', () => {
  const { trip, edit, now, sourceLink } = crossDayScheduleFixture();
  const [origin, target, other] = trip.plan.days;
  const result = buildLocalScheduleProposal(trip, edit, now);
  const [from, to] = result.plan.days;
  expect(from.items).toEqual([origin.items[0], origin.items[2]]);
  expect(to.items).toEqual([target.items[0], { ...edit.activity, transport: '步行', scheduleEdited: 'explicit' },
    { ...target.items[1], start: '10:30', end: '11:00', scheduleEdited: 'flexible' }, target.items[2]]);
  expect(result.plan.days[2]).toBe(other);
  expect(result.plan.budget).toBe(trip.plan.budget);
  expect(result.plan.bookings).toBe(trip.plan.bookings);
  expect(result.directions).toBe(trip.directions);
  expect(result.lastAdjustment?.issues).toEqual([expect.stringContaining('新日期的实际费用待核对')]);
  expect(localScheduleConnections(trip, result, [origin.date, target.date], now)).toEqual(expect.arrayContaining([
    { label: `${origin.date} · 龙井茶室 → 碑廊`, after: { available: 70, required: 8, status: 'ready' } },
    { label: `${target.date} · 甲公园 → 乙街`, after: { available: 15, required: 15, status: 'ready' } },
  ]));
  const tampered = structuredClone(result);
  tampered.plan.days[1].items[1].cost = 1;
  expect(() => assertLocalScheduleReview(trip, tampered, edit)).toThrow('重新核对');
  delete trip.directions![sourceLink];
  const pending = buildLocalScheduleProposal(trip, edit, now);
  expect(pending.lastAdjustment?.issues).toContainEqual(expect.stringContaining('龙井茶室 → 碑廊'));
  expect(parseSavedTrip(pending).checks).toContainEqual(expect.objectContaining({ code: 'route_time_missing', scope: origin.date,
    message: expect.stringContaining('龙井茶室→碑廊') }));
  expect(request).not.toHaveBeenCalled();
});

it('blocks an origin detour that takes too long and rechecks destination hours on the new date', () => {
  const { trip, edit, now, sourceLink } = crossDayScheduleFixture();
  const source = trip.directions![sourceLink];
  source.duration = 80 * 60;
  expect(() => buildLocalScheduleProposal(trip, edit, now)).toThrow('龙井茶室 → 碑廊」的接驳缺少 10 分钟');
  source.duration = 480;
  trip.sources[0].content = `甲公园 ${edit.date} 开放时间：09:00–11:00\n甲公园 ${edit.targetDate} 开放时间：09:00–10:00`;
  expect(() => buildLocalScheduleProposal(trip, edit, now)).toThrow(`${edit.targetDate}「甲公园游览」安排在 09:45–10:15`);
  trip.sources[0].content = `甲公园 ${edit.date} 开放时间：09:00–11:00`;
  expect(buildLocalScheduleProposal(trip, edit, now).lastAdjustment?.issues).toContainEqual(expect.stringContaining(`${edit.targetDate}「甲公园游览」所选时段`));
});

it('keeps ambiguous city, incompatible timezone, shared cost, and dedicated transport out of cross-date edits', () => {
  const { trip, edit, now } = crossDayScheduleFixture();
  const [origin, target] = trip.plan.days;
  target.city = '杭州、上海';
  expect(() => buildLocalScheduleProposal(trip, edit, now)).toThrow('同一城市');
  target.city = '杭州';
  target.timeZone = 'America/Los_Angeles';
  expect(() => buildLocalScheduleProposal(trip, edit, now)).toThrow('时区一致');
  target.timeZone = 'PRC';
  expect(() => buildLocalScheduleProposal(trip, edit, now)).not.toThrow();
  edit.activity.costIncludedAt = origin.date;
  expect(() => buildLocalScheduleProposal(trip, edit, now)).toThrow('合并记录');
  delete edit.activity.costIncludedAt;
  origin.items.splice(1, 0, activity('龙井茶室→甲公园', '前往甲公园', '09:30', '09:40', 'transport'));
  expect(() => buildLocalScheduleProposal(trip, edit, now)).toThrow('明确指向此地点的接驳');
});

it('reports fixed or paid conflicts, invalid time windows and bounded search without changing activities', () => {
  const { trip, now } = fixture();
  const base = structuredClone(trip), date = trip.draft.startDate;
  for (const condition of ['booked', 'fixed', 'reservation', 'closing'] as const) {
    const candidate = structuredClone(base), visit = candidate.plan.days[0].items[1];
    if (condition === 'booked') {
      candidate.plan.bookings = [{ ...demoTrip().plan.bookings[0], id: 'ticket', title: '乙街自由活动', category: 'ticket', options: [] }];
      candidate.bookedIds = ['ticket'];
    } else if (condition === 'fixed') {
      candidate.draft.fixedCommitments = [{ date, id: 'fixed', kind: 'event', title: visit.title, city: '杭州', location: visit.location, startTime: visit.start, endTime: visit.end }];
    } else if (condition === 'reservation') visit.description = '预约时段为09:35';
    else candidate.plan.days[0].items[2].start = '10:10';
    const result = solveTripSchedule(candidate, { now });
    expect(result.days[0]).toMatchObject({ status: 'conflict', changed: false, checks: [expect.objectContaining({ code: 'route_time_conflict' })] });
    expect(result.trip).toBe(candidate);
  }
  const limited = solveTripSchedule(trip, { now, maxExpansionsPerDay: 3 });
  expect(limited.days[0]).toMatchObject({ status: 'limited', changed: false, expanded: 3 });
  expect(limited.trip).toBe(trip);
});

it('leaves unmeasured trips pending and reserves the original gap on unknown connections', () => {
  const { trip, now } = fixture();
  const stale = solveTripSchedule(trip, { now: now + 25 * 60 * 60 * 1000 });
  expect(stale.days[0]).toMatchObject({ status: 'pending', changed: false, checks: [expect.objectContaining({ code: 'route_time_stale' })] });
  delete trip.directions;
  const pending = solveTripSchedule(trip, { now });
  expect(pending.days[0]).toMatchObject({ status: 'pending', changed: false, checks: [expect.objectContaining({ code: 'route_time_missing' })] });
  expect(pending.trip).toBe(trip);
  const pair = fixture(now).trip;
  pair.plan.days[0].items[2] = activity('丙公园游览', '丙公园', '10:35', '11:00');
  const downstream = solveTripSchedule(pair, { now });
  expect(downstream.days[0]).toMatchObject({ status: 'conflict', changed: false, checks: [expect.objectContaining({ code: 'route_time_conflict' }), expect.objectContaining({ code: 'route_time_missing' })] });
  expect(downstream.trip).toBe(pair);
});

it('returns both confirmed requirement conflicts when the plan omits the meeting and still schedules a visit', () => {
  const { trip, now } = fixture(), date = trip.draft.startDate;
  trip.draft.fixedCommitments = [
    { id: 'meeting', kind: 'event', date, title: '客户会议', city: '杭州', location: '展览馆', startTime: '15:00', endTime: '17:00' },
    { id: 'no-visit', kind: 'no_sightseeing', date },
  ];
  const result = solveTripSchedule(trip, { now });
  expect(result.days[0]).toMatchObject({ status: 'conflict', changed: false, expanded: 0 });
  expect(result.days[0].checks.map(check => check.code)).toEqual(expect.arrayContaining(['fixed_event_missing', 'fixed_event_sightseeing']));
  expect(result.trip).toBe(trip);
});

it('runs only on touched dates for local repairs and leaves a map-only refresh unchanged', async () => {
  const { trip } = fixture(), previous = structuredClone(trip);
  trip.plan.days[0].items[0].end = '09:25';
  expect(changedScheduleDates(previous, trip)).toEqual([trip.draft.startDate]);
  const mapOnly = await prepareTripMap(trip, settings, signal());
  expect(mapOnly.plan.days).toEqual(trip.plan.days);
  const local = await prepareTripMap(trip, settings, signal(), undefined, undefined, undefined, { repairDates: changedScheduleDates(previous, trip), adjustmentBase: previous });
  expect(times(local.plan.days[0].items)).toEqual([['09:00', '09:25'], ['09:45', '10:15'], ['10:35', '11:00']]);
  expect(local.plan.days[1]).toEqual(trip.plan.days[1]);
  expect(local.checks.some(check => check.code === 'route_time_conflict')).toBe(false);
  expect(request).not.toHaveBeenCalled();
  trip.plan.days[0].items[1].start = '09:40';
  const verifiedChange = await prepareTripMap(trip, settings, signal(), undefined, undefined, undefined, { repairDates: changedScheduleDates(previous, trip), adjustmentBase: previous });
  expect(verifiedChange.plan.days[0]).toEqual(trip.plan.days[0]);
  expect(verifiedChange.checks.some(check => check.code === 'route_time_conflict')).toBe(true);
});

it('uses the actual property to invalidate dates even when the hotel booking groups two different properties', () => {
  const { trip, dates, second } = sixDayTrip();
  const next = structuredClone(trip);
  const segment = next.plan.stay.segments![1];
  segment.optionIndex = 1;
  expect(changedScheduleDates(trip, next)).toEqual([]);
  next.plan.bookings.find(booking => booking.id === second.id)!.options[1].url = 'https://hotels.ctrip.com/hotels/903.html';
  expect(changedScheduleDates(trip, next)).toEqual(dates.slice(2, 5));
});

it('repairs a flexible overlap from model output before requesting a model correction', async () => {
  const { trip } = fixture();
  trip.draft.endDate = trip.draft.startDate;
  trip.plan.days = trip.plan.days.slice(0, 1);
  trip.plan.days[0].items[1].start = '09:20';
  request.mockResolvedValue({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(trip.plan) } }] });
  const result = await generateTrip(trip.draft, settings, signal(), () => {});
  expect(times(result.plan.days[0].items)).toEqual([['09:00', '09:30'], ['09:30', '10:15'], ['10:35', '11:00']]);
  expect(request.mock.calls.map(([op]) => op)).toEqual(['chat']);
});

function crossDayFixture() {
  const { trip, now } = fixture();
  const [leftDate, rightDate] = ['2026-11-14', '2026-11-15'];
  trip.draft = { ...trip.draft, origin: '杭州', destination: '绍兴', startDate: leftDate, endDate: rightDate };
  trip.plan.days = [
    { date: leftDate, theme: '杭州傍晚', city: '杭州', timeZone: 'Asia/Shanghai', items: [
      activity('参加固定活动', '江桥公园', '22:45', '23:25'),
      activity('江桥公园自由活动', '江桥公园', '23:40', '23:55'),
    ] },
    { date: rightDate, theme: '绍兴清晨', city: '绍兴', timeZone: 'Asia/Shanghai', items: [
      activity('临河公园自由活动', '临河公园', '00:05', '00:20'),
      activity('访谈', '访谈馆', '00:35', '01:15', 'rest'),
    ] },
  ];
  trip.draft.fixedCommitments = [{ id: 'interview', date: rightDate, title: '访谈', location: '访谈馆', city: '绍兴', kind: 'event', startTime: '00:35', endTime: '01:15' }];
  trip.placeLookups = Object.fromEntries(['江桥公园', '临河公园', '访谈馆'].map((name, i) => {
    const place: Place = { id: name, name, city: i ? '绍兴市' : '杭州市', address: name, longitude: i ? 120.025 : 120, latitude: 30, provider: 'amap', coordinateSystem: 'gcj02' };
    return [placeLookupKey(name), { checkedAt: new Date(now).toISOString(), selectedId: name, candidates: [place], selection: 'manual' }];
  }));
  const [from] = dayRouteStops(trip, 0), [to] = dayRouteStops(trip, 1);
  const query = routeDirectionQuery(trip, from, to, 'walking')!;
  trip.directions = { [directionKey(query)]: { mode: 'walking', status: 'ready', queriedAt: new Date(now).toISOString(), duration: 2_400, distance: 2900, message: '', parts: [{ kind: 'walking', name: '步行接驳', path: [[120, 30], [120.025, 30]] }] } };
  return { trip, now, query };
}

it('jointly repairs a measured cross-city boundary by moving two adjacent days while retaining the confirmed interview', () => {
  const { trip, now, query } = crossDayFixture();
  const original = structuredClone(trip);
  expect(plannedDirections(trip).map(directionKey)).toContain(directionKey(query));
  expect(checkRouteTimes(trip, now)).toEqual([expect.objectContaining({ code: 'route_time_cross_day_conflict', scope: '2026-11-14:2026-11-15', message: expect.stringContaining('缺少30分钟') })]);
  const result = solveTripSchedule(trip, { now });
  expect(result.days.map(result => [result.status, result.changed])).toEqual([['feasible', true], ['feasible', true]]);
  expect(result.trip.plan.days.map(day => times(day.items))).toEqual([
    [['22:45', '23:25'], ['23:25', '23:40']],
    [['00:20', '00:35'], ['00:35', '01:15']],
  ]);
  expect(solveTripSchedule(structuredClone(trip), { now })).toEqual(result);
  expect(trip).toEqual(original);
  expect(result.trip.plan.bookings).toBe(trip.plan.bookings);
  expect(result.trip.plan.budget).toBe(trip.plan.budget);
  expect(result.trip.draft.fixedCommitments).toBe(trip.draft.fixedCommitments);
  expect(checkRouteTimes(parseSavedTrip(JSON.parse(JSON.stringify(result.trip))), now)).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

it('holds the adjacent date and booked slot fixed for a scoped repair, and retains the conflict at the search limit', () => {
  const { trip, now } = crossDayFixture();
  const scoped = solveTripSchedule(trip, { now, dates: [trip.draft.startDate] });
  expect(scoped.trip).toBe(trip);
  expect(scoped.days).toHaveLength(2);
  expect(scoped.days.some(result => result.status === 'conflict')).toBe(true);
  const locked = structuredClone(trip);
  locked.plan.bookings = [{ ...demoTrip().plan.bookings[0], id: 'park-ticket', title: '江桥公园自由活动', category: 'ticket', options: [] }];
  locked.bookedIds = ['park-ticket'];
  locked.plan.days[0].items[1].bookingId = 'park-ticket';
  expect(solveTripSchedule(locked, { now }).trip).toBe(locked);
  const limited = solveTripSchedule(trip, { now, maxExpansionsPerDay: 3 });
  expect(limited.trip).toBe(trip);
  expect(limited.days.some(result => result.status === 'limited')).toBe(true);
});

it('compares adjacent local times on the same time axis and defers stale evidence or a clock transition', () => {
  const { trip, now } = crossDayFixture();
  trip.plan.days[1].timeZone = 'Asia/Tokyo';
  expect(scheduleDayBoundaries(trip, now)).toMatchObject([{ available: -50, check: { severity: 'error' } }]);
  const stale = solveTripSchedule(trip, { now: now + 25 * 3600_000 });
  expect(stale.trip).toBe(trip);
  expect(stale.days.every(day => day.status === 'pending')).toBe(true);
  expect(stale.days[0].checks).toMatchObject([{ code: 'route_time_stale' }]);
  trip.plan.days[0].date = trip.draft.startDate = '2026-10-24';
  trip.plan.days[1].date = trip.draft.endDate = '2026-10-25';
  trip.plan.days[1].timeZone = 'Europe/Paris';
  expect(scheduleDayBoundaries(trip, now)).toMatchObject([{ check: { code: 'route_time_missing', message: expect.stringContaining('当地时区') } }]);
});

it('preserves booked midnight segments and flags mismatched services instead of inventing a connection', () => {
  const { trip, now } = crossDayFixture(), [left, right] = trip.plan.days;
  const id = 'night-train';
  trip.draft.fixedCommitments = undefined;
  trip.plan.bookings = [{ ...demoTrip().plan.bookings[0], id, title: 'Z12 夜车', category: 'transport', options: [bookingOptionSchema.parse({ name: 'Z12', price: 180, selected: true })] }];
  trip.bookedIds = [id];
  trip.plan.nightAssignments = [{ date: left.date, kind: 'transport', city: '在途', bookingId: id, note: '' }];
  left.items = [{ ...activity('Z12 列车出发', '杭州东站', '23:05', '23:59', 'transport'), transport: 'Z12 列车', bookingId: id }];
  right.items = [{ ...activity('Z12 列车续程抵达', '绍兴站', '00:00', '01:15', 'transport'), transport: 'Z12 列车', bookingId: id }];
  expect(scheduleDayBoundaries(trip, now)).toMatchObject([{ minimum: 0, available: 1, queries: [] }]);
  expect(solveTripSchedule(trip, { now }).trip).toBe(trip);
  right.items[0].title = 'Z13 列车续程抵达';
  right.items[0].transport = 'Z13 列车';
  expect(scheduleDayBoundaries(trip, now)).toMatchObject([{ check: { code: 'route_time_missing', message: expect.stringContaining('同一车次') } }]);
  expect(solveTripSchedule(trip, { now }).trip).toBe(trip);
  expect(request).not.toHaveBeenCalled();
});

it('requires both measured legs through the selected lodging and never substitutes a direct bypass', () => {
  const { trip, now, query } = crossDayFixture();
  const date = trip.draft.startDate, name = '松林酒店';
  trip.plan.bookings = [{ ...demoTrip().plan.bookings[0], id: 'hotel', title: name, city: '杭州', category: 'hotel', options: [bookingOptionSchema.parse({ name: '标准间', price: 100, selected: true })] }];
  trip.plan.stay.segments = [{ city: '杭州', bookingId: 'hotel', optionIndex: 0, checkIn: date, checkOut: trip.draft.endDate }];
  trip.plan.nightAssignments = [{ date, city: '杭州', bookingId: 'hotel', kind: 'hotel', note: '' }];
  const place: Place = { ...query.from, name, id: name, address: name, longitude: 120.01 };
  trip.placeLookups![placeLookupKey(name)] = { checkedAt: new Date(now).toISOString(), selectedId: name, candidates: [place], selection: 'manual' };
  const [edge] = scheduleDayBoundaries(trip, now);
  expect(edge.check?.code).toBe('route_time_missing');
  expect(edge.queries.map(step => [step.from.name, step.to.name])).toEqual([['江桥公园', name], [name, '临河公园']]);
  const direct = trip.directions![directionKey(query)];
  edge.queries.forEach((step, index) => {
    trip.directions![directionKey(step)] = { ...direct, duration: index ? 1500 : 900 };
  });
  expect(scheduleDayBoundaries(trip, now)).toMatchObject([{ minimum: 40, check: { severity: 'error' } }]);
  expect(solveTripSchedule(trip, { now }).trip.plan.nightAssignments).toBe(trip.plan.nightAssignments);

  trip.plan.days[1].city = '杭州';
  trip.plan.days[1].items = [activity('江桥公园自由活动', '江桥公园', '00:05', '00:20')];
  trip.placeLookups![placeLookupKey('杭州 · 江桥公园')] = trip.placeLookups![placeLookupKey('江桥公园')];
  expect(scheduleDayBoundaries(trip, now)[0].queries.map(step => [step.from.name, step.to.name])).toEqual([['江桥公园', name], [name, '江桥公园']]);
});

it('V2 按秒向上取整，局部调整后不得挤占后面的会面',()=>{
  const {trip,now}=fixture();
  Object.values(trip.directions!)[0].duration=947;
  expect(inspect(trip,now).legs[0].deficit).toBe(11);
  // An unlocated appointment must not lose travel time.
  expect(repairCandidate(trip,now).trip).toBe(trip);
  trip.plan.days[0].items[2].location='乙街';
  const result=repairCandidate(trip,now);
  expect(result.action).toBe('shift');
  expect(result.trip.plan.days[0].items[1].start).toBe('09:46');
  expect(result.trip.plan.days[0].items[2]).toEqual(trip.plan.days[0].items[2]);
  expect(trip.plan.days[0].items[1].start).toBe('09:35');
  const bad=structuredClone(result.trip);
  bad.plan.days[0].items[2].start='10:05';
  expect(safeImprovement(trip,bad,now)).toBe(false);
});
it('V2 不把过期路线或同名远途当作可移动时间',()=>{
  const {trip,now}=fixture();
  Object.values(trip.directions!)[0].duration=51239;
  expect(inspect(trip,now).findings.some(c=>c.code==='review_place')).toBe(true);
  expect(repairCandidate(trip,now).trip).toBe(trip);
  expect(inspect(trip,now+86400001).legs[0].deficit).toBeUndefined();
});
it('V2 场次无对应凭证时只预留时间，保护已订演出',()=>{
  const {trip}=fixture();
  const item=trip.plan.days[0].items[0];
  item.title='泉州木偶剧院提线木偶戏';
  item.sourceIds=['五月演出表'];
  trip.draft.endDate=trip.plan.days[0].date;
  trip.checks=sessionGaps(trip);
  expect(trip.checks[0].code).toBe('ticket_session_unverified');
  expect(reviewStatus(trip)).toContain('待核实');
  expect(itinerarySummary(trip.plan)).toContain('09:00 泉州木偶剧院');
  item.bookingId='locked';trip.bookedIds=['locked'];
  expect(sessionGaps(trip)).toHaveLength(0);
});
it('V2 两次复核共用检查点，恢复后不重复移动同一活动',async()=>{
  const {trip}=fixture();
  trip.plan.days[0].items.pop();
  const run=newPlanningRun(trip.draft,'review-test');
  run.reviewV2={version:1,mode:'local',elapsed:0,expanded:0,decisions:[],attempts:[]};
  const runtime={run,save:vi.fn().mockResolvedValue(undefined)};
  const checked=await reviewTrip(trip,'after_map',runtime,settings,{} as ApiSession,signal());
  const restored={...run,reviewV2:planningRunSchema.parse(JSON.parse(JSON.stringify(run))).reviewV2};
  const finished=await reviewTrip(checked,'after_dining',{...runtime,run:restored},settings,{} as ApiSession,signal());
  expect(finished.plan.days).toEqual(checked.plan.days);
  expect(restored.reviewV2?.decisions).toHaveLength(1);
  expect(restored.reviewV2?.decisions[0]).toMatchObject({before:15,after:0});
});

it('V2 初稿过长仅压缩说明，日期或实际必去缺失时禁止交接',()=>{
  const {trip}=fixture();
  const draft={...trip.draft,mustVisit:'西湖',notes:'甲'.repeat(2700)};
  const skeleton:TripSkeleton={title:'杭州散步',summary:'漫步湖边',stayArea:'西湖',stayReason:'就近住宿',budgetSplit:[],
    days:tripDates(draft).map(date=>({date,city:'杭州',theme:'湖边散步',highlights:['西湖'],flavorHint:'乙'.repeat(140)}))};
  const result=confirmedNotes(skeleton,draft);
  expect(result).toContain(draft.notes);
  for(const date of tripDates(draft))expect(result).toContain(date);
  expect(confirmedNotes(skeleton,{...draft,notes:'甲'.repeat(2999)})).toBeUndefined();
  expect(confirmedNotes({...skeleton,days:skeleton.days.slice(1)},draft)).toBeUndefined();
  for(const d of skeleton.days)d.highlights=['仅路过西湖'];
  expect(confirmedNotes(skeleton,draft)).toBeUndefined();
});
type Loop=Parameters<typeof harness.runPiToolLoop>[0];
const invoke=async (o:Loop,name:string,args:unknown)=>{
  const result=await o.tools.find(t=>t.name===name)!.execute(name,args);
  return JSON.parse((result.content[0] as {text:string}).text);
};
function scriptPi(script:(o:Loop)=>Promise<void>){
  return vi.spyOn(harness,'runPiToolLoop').mockImplementation(async o=>{
    await script(o);
    return {events:[],messages:[],rounds:1,calls:1,errorMessage:undefined};
  });
}
it('V2 默认只检查，补查失败恢复后不再发送同一路段',async()=>{
  const {trip}=fixture();
  trip.plan.days[0].items.pop();
  trip.plan.days[0].items[1].category='meal';
  trip.plan.days[0].items[1].title='预约用餐';
  trip.directions={};
  const run=newPlanningRun(trip.draft,'recover-meal');
  const runtime={run,save:vi.fn().mockResolvedValue(undefined)};
  const query=vi.fn().mockRejectedValue(new Error('离线'));
  const session={availableModels:()=>4,availableServices:()=>5,request:query} as unknown as ApiSession;
  const enabled={...settings,hasAmapKey:true};
  expect(await reviewTrip(trip,'after_dining',runtime,enabled,session,signal())).toBe(trip);
  expect(query).not.toHaveBeenCalled();
  run.reviewV2!.mode='assisted';
  const spy=scriptPi(async o=>{
    await invoke(o,'check_route',{issue:JSON.parse(o.userPrompt).routes[0]});
    await invoke(o,'commit_plan',{candidate:'',suggestions:[]});
  });
  await reviewTrip(trip,'after_dining',runtime,enabled,session,signal());
  const restored={...run,reviewV2:planningRunSchema.parse(JSON.parse(JSON.stringify(run))).reviewV2};
  await reviewTrip(trip,'after_dining',{...runtime,run:restored},enabled,session,signal());
  spy.mockRestore();
  expect(query).toHaveBeenCalledTimes(1);
  expect(restored.reviewV2?.attempts).toHaveLength(1);
});

it('V2 只检查模式不移动活动，旧总览的日期冲突不会带入展示',async()=>{
  const {trip}=fixture();
  trip.plan.summary='次日上午游览甲公园。';
  const original=structuredClone(trip);
  const run=newPlanningRun(trip.draft,'observe');
  await reviewTrip(trip,'after_map',{run,save:vi.fn()},settings,{} as ApiSession,signal());
  expect(trip).toEqual(original);
  expect(inspect(trip,Date.now()).findings.some(c=>c.code==='review_summary')).toBe(true);
  expect(displaySummary(trip.plan)).not.toContain('次日上午');
  expect(run.reviewV2?.decisions).toEqual([]);
});

it('专项调查只认可同日、同场馆的正文线索，拒绝旧排期和取消通知',()=>{
  const goal={city:'泉州',venue:'木偶剧院',date:'2026-12-27',time:'17:00',show:true};
  const page={id:'S1',url:'https://example.org/',title:'木偶剧院',excerpt:'',queriedAt:new Date().toISOString(),
    content:'2026年12月27日 17：00 提线木偶戏',kind:'web' as const,state:'read' as const};
  expect(matchingPassage(goal,page)).toBe(page.content);
  expect(matchingPassage(goal,{...page,state:'discovered'})).toBeUndefined();
  for(const content of ['2026年5月27日 17:00','2026年12月27日 18:00','2026年12月27日 17:00 停演']){
    expect(matchingPassage(goal,{...page,content})).toBeUndefined();
  }
});
it('专项调查缺正文则打开详情，保留引用且不改费用',async()=>{
  const {trip}=fixture();
  trip.plan.days[0].items[0].title='观看木偶戏';
  const run=newPlanningRun(trip.draft,'investigate');
  run.reviewV2={version:1,mode:'assisted',attempts:[],decisions:[],expanded:0,elapsed:0};
  const request=vi.fn().mockResolvedValueOnce({results:[{title:'甲公园',url:'https://example.org/calendar'}]})
    .mockResolvedValueOnce({title:'甲公园',content:trip.draft.startDate+' 09:00 木偶戏开演'});
  const session={availableServices:()=>3,availableModels:()=>4,request,observationTime:()=>undefined} as unknown as ApiSession;
  const spy=scriptPi(async o=>{
    const result=await invoke(o,'search_evidence',{query:'甲公园木偶戏',topic:'ticket'});
    await invoke(o,'read_evidence',{sourceId:result.results[0].sourceId});
    await invoke(o,'commit_plan',{candidate:'',suggestions:[]});
  });
  const saved=await reviewTrip(trip,'after_dining',{run,save:vi.fn()},{...settings,searchEnabled:true},session,signal());
  spy.mockRestore();
  expect(request.mock.calls.map(c=>c[0])).toEqual(['search','read_page']);
  expect(saved.research?.at(-1)?.result).toContain('同日线索');
  expect(saved.plan.budget).toEqual(trip.plan.budget);
  expect(sessionGaps(saved)).toHaveLength(1);
  expect(run.reviewV2.attempts).toHaveLength(2);
});

it('Pi 能提出跨日建议但不能改动付费安排，冲突解决后自动隐藏',async()=>{
  const {trip}=fixture();
  trip.plan.days[0].items.pop();
  trip.plan.days[0].items[1].cost=45;
  const run=newPlanningRun(trip.draft,'pi-review');
  run.reviewV2={version:1,mode:'assisted',attempts:[],decisions:[],expanded:0,elapsed:0};
  const spy=scriptPi(async o=>{
    const issue=JSON.parse(o.userPrompt).issues.find((v:{problem:string})=>v.problem.includes('还差')).issue;
    await invoke(o,'commit_plan',{candidate:'',suggestions:[{issue,text:'考虑把乙街移至次日，先确认开放时间。'}]});
  });
  try{
    const session=new ApiSession('planning','比较');
    const saved=await reviewTrip(trip,'after_dining',{run,save:vi.fn()},settings,session,signal());
    expect(saved.plan).toEqual(trip.plan);
    expect(reviewSuggestions(saved)[0]).toContain('移至次日');
    saved.directions={};
    expect(reviewSuggestions(saved)).toEqual([]);
  }finally{spy.mockRestore();}
});
it('Pi 无法提交未试算的编号，保留原行程',async()=>{
  const {trip}=fixture();
  trip.plan.days[0].items.pop();
  const run=newPlanningRun(trip.draft,'pi-invalid');
  run.reviewV2={version:1,mode:'assisted',attempts:[],decisions:[],expanded:0,elapsed:0};
  const spy=scriptPi(async o=>{
    await invoke(o,'commit_plan',{candidate:'forged',suggestions:[]});
  });
  try{
    const result=await reviewTrip(trip,'after_dining',{run,save:vi.fn()},settings,new ApiSession('planning','比较'),signal());
    expect(reviewHash(result)).toBe(reviewHash(trip));
    expect(result.research?.at(-1)?.status).toBe('error');
    expect(spy).toHaveBeenCalledTimes(1);
  }finally{spy.mockRestore();}
});
it('Pi 提出自定义时间，先试算再提交，只有已验算的时间可以落地',async()=>{
  const {trip,now}=fixture();
  trip.plan.days[0].items.pop();
  const edit={day:0,item:1,start:'09:55',end:'10:25'};
  expect(()=>simulateTiming(trip,[{...edit,item:0}],now)).toThrow();
  expect(()=>simulateTiming(trip,[{...edit,end:'10:00'}],now)).toThrow();
  const run=newPlanningRun(trip.draft,'pi-proposal');
  run.reviewV2={version:1,mode:'assisted',attempts:[],decisions:[],expanded:0,elapsed:0};
  const spy=scriptPi(async o=>{
    const dry=await invoke(o,'simulate_changes',{edits:[edit]});
    expect(trip.plan.days[0].items[1].start).toBe('09:35');
    await invoke(o,'commit_plan',{candidate:dry.candidate,suggestions:[]});
  });
  try{
    const saved=await reviewTrip(trip,'after_dining',{run,save:vi.fn()},settings,new ApiSession('planning','比较'),signal());
    expect(saved.plan.days[0].items[1].start).toBe('09:55');
    expect(saved.planReview?.changes[0]).toContain('09:55');
    expect(run.reviewV2.decisions[0]).toMatchObject({before:15,after:0});
  }finally{spy.mockRestore();}
});

it('真实 Pi 循环通过工作区工具试算后提交，共用模型额度且不触发网络查询',async()=>{
  const {trip}=fixture();
  trip.plan.days[0].items.pop();
  const run=newPlanningRun(trip.draft,'pi-loop');
  run.reviewV2={version:1,mode:'assisted',attempts:[],decisions:[],expanded:0,elapsed:0};
  const edit={day:0,item:1,start:'09:53',end:'10:23'};
  const id=reviewHash(simulateTiming(trip,[edit],Date.now()));
  const emit=(name:string,args:unknown)=>({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,
    tool_calls:[{id:'tool-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]});
  request.mockResolvedValueOnce(emit('simulate_changes',{edits:[edit]}))
    .mockResolvedValueOnce(emit('commit_plan',{candidate:id,suggestions:[]}));
  const session=new ApiSession('planning','完整循环');
  const saved=await reviewTrip(trip,'after_dining',{run,save:vi.fn()},settings,session,signal());
  expect(request.mock.calls.map(c=>c[0])).toEqual(['chat','chat']);
  expect(JSON.stringify(request.mock.calls[1][1])).toContain(id);
  expect(saved.plan.days[0].items[1].start).toBe('09:53');
  expect(session.snapshot().calls.map(c=>c.stage)).toEqual(['plan-review','plan-review']);
});
