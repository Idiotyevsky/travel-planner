import { expect, it } from 'vitest';
import { applyBookingRule } from './booking-rules';
import { bookingRuleChecks, bookingRuleGroups, bookingRuleText } from './booking-rule-evidence';
import { demoTrip } from './demo';
import { tripMarkdown } from './export';
import { parseSavedTrip } from './storage';
import { encodeTripBackup, decodeTripBackup } from './trip-backup';
import { bookingOptionSchema, type Source } from './types';
import type { BookingRule } from './booking-rule-schema';

function fixture() {
  const now = Date.now(), trip = demoTrip();
  const booking = trip.plan.bookings.find(item => item.category === 'ticket')!;
  booking.title = '文化馆门票';
  booking.url = 'https://example.org/tickets';
  booking.options = [bookingOptionSchema.parse({ name: '成人票', url: booking.url }), bookingOptionSchema.parse({ name: '学生票', url: booking.url })];
  const store = (id: string, quote: string, url = `https://example.org/notice/${id}`, offset = 0) => {
    const source: Source = { id, url, kind: 'web', state: 'read', content: quote, title: `票务公告 ${id}`, excerpt: '', queriedAt: new Date(now + offset).toISOString() };
    trip.sources.push(source);
    return source;
  };
  const add = (source: Source, kind: BookingRule['kind'] = 'cancellation') => applyBookingRule(trip,
    { bookingId: booking.id, optionIndex: 0, kind, sourceId: source.id, quote: source.content! }, new Set([source.url]));
  return { now, trip, booking, store, add };
}

it('保存同一票种及条件的冲突原文，并可通过备份重新推导冲突与待办', async () => {
  const { trip, booking, store, add } = fixture();
  const a = store('A', '文化馆成人票未使用可申请退票。');
  const b = store('B', '文化馆成人票未使用也不允许退票。');
  const original = structuredClone(booking);
  expect(add(a)).toBe(true);
  expect(add(b)).toBe(true);
  expect(add(b)).toBe(false);
  const { ruleObservations: rules, ...rest } = booking;
  expect(rest).toEqual(original);
  expect(rules?.map(rule => rule.sourceId)).toEqual(['A', 'B']);
  const restored = await decodeTripBackup(await encodeTripBackup(trip));
  expect(restored.schemaVersion).toBe(4);
  const groups = bookingRuleGroups(restored.plan.bookings.find(item => item.id === booking.id)!, restored.sources);
  expect(groups).toEqual([expect.objectContaining({ state: 'conflict', optionIndex: 0 })]);
  expect(bookingRuleText(groups, 'cancellation', '可退', 0)).toBe('规则冲突待核对');
  expect(restored.checks).toContainEqual(expect.objectContaining({ code: 'booking_rule_conflict', scope: booking.id }));
  expect(tripMarkdown(restored)).toContain(a.content);
  expect(tripMarkdown(restored)).toContain(b.content);
});

it('优先具体订购页，保留早期及相关页面原文，失败的更新不改变已读时间', () => {
  const { trip, booking, store, add, now } = fixture();
  const old = store('old', '文化馆成人票可申请退票。', `${booking.url}?utm_source=old`, -5000);
  const direct = store('direct', '文化馆成人票不可退票。', booking.url, -1000);
  const guide = store('guide', '文化馆成人票可退票。', undefined, -500);
  for (const source of [old, direct, guide]) add(source);
  const blocked = store('failed', '访问受限，请稍后再试。', booking.url);
  blocked.state = 'blocked';
  expect(() => add(blocked)).toThrow('实际读取');
  const groups = bookingRuleGroups(booking, trip.sources, { now });
  expect(groups[0]).toMatchObject({ state: 'supported', preferred: { rule: { sourceId: 'direct', checkedAt: direct.queriedAt } } });
  expect(Object.fromEntries(groups[0].entries.map(entry => [entry.rule.sourceId, entry.state]))).toEqual({ direct: 'current', old: 'superseded', guide: 'secondary' });
  const expired = bookingRuleGroups(booking, trip.sources, { now: now + 8 * 86400000 });
  expect(expired[0].state).toBe('expired');
  expect(bookingRuleText(expired, 'cancellation', '', 0)).toBe('规则资料已过期');
  expect(bookingRuleChecks(parseSavedTrip(trip))).toHaveLength(0);
});

it('区分周末与工作日的适用规则，拒绝将学生票规则绑定成人票', () => {
  const { trip, booking, store, add } = fixture();
  add(store('weekend', '成人票周末不可退票。'));
  add(store('weekday', '成人票工作日可申请退票。'));
  expect(() => add(store('student', '学生票工作日可以申请退票。', booking.url))).toThrow('无法明确绑定');
  const groups = bookingRuleGroups(booking, trip.sources);
  expect(groups.map(group => [group.qualifiers, group.state])).toEqual([[['周末', '成人'], 'supported'], [['工作日', '成人'], 'supported']]);
  expect(bookingRuleText(groups, 'cancellation', '可退', 0)).toContain('适用范围');
});

it('班次变化时保留历史规则原文并降级核验状态', () => {
  const { trip, store, now } = fixture();
  const rail = trip.plan.bookings.find(item => item.category === 'transport')!;
  const date = trip.draft.startDate;
  rail.options = [bookingOptionSchema.parse({ name: 'G131 二等座', url: rail.url, transportService: {
    mode: 'rail', serviceId: 'G131', fareClass: '二等座', departure: { date, time: '08:10', station: '杭州东站' },
    arrival: { date, time: '09:10', station: '上海虹桥站' }, sourceId: 'proof', quote: 'G131 二等座 08:10 杭州东站至上海虹桥站 09:10。',
  } })];
  const source = store('rail', 'G131 二等座可通过12306改签。', rail.url);
  applyBookingRule(trip, { bookingId: rail.id, optionIndex: 0, sourceId: source.id, quote: source.content!, kind: 'cancellation' }, new Set([rail.url]));
  expect(bookingRuleGroups(rail, trip.sources, { now })[0].state).toBe('supported');
  rail.options[0].transportService!.departure.time = '08:30';
  expect(bookingRuleGroups(rail, trip.sources, { now })[0]).toMatchObject({ state: 'unavailable', entries: [{ state: 'unavailable', rule: { quote: source.content } }] });
});

it('预约要求按照原文含义比较，覆盖提案使用不同规则字段的情况', () => {
  const { trip, booking, store, add } = fixture();
  add(store('request', '文化馆成人票必须提前预约。'), 'time');
  add(store('walk-in', '文化馆成人票不需要提前预约。'), 'conditions');
  const groups = bookingRuleGroups(booking, trip.sources);
  expect(groups).toEqual([expect.objectContaining({ kind: 'conditions', state: 'conflict' })]);
  expect(bookingRuleText(groups, 'time', '无需预约', 0)).toBe('规则冲突待核对');
});

it('同一旅行内改参观日，原规则仍可从备份和导出核对，当前日期采用新原文', async () => {
  const { trip, booking, store, add } = fixture();
  const [first, second] = trip.plan.days;
  booking.options[0].selected = true;
  first.items[0].bookingId = booking.id;
  first.items[0].optionIndex = 0;
  const before = store('prior-date', `适用日期：${first.date}。文化馆成人票必须提前预约。`);
  add(before, 'time');
  const groups = () => bookingRuleGroups(booking, trip.sources, { days: trip.plan.days });
  expect(bookingRuleText(groups(), 'time', '', 0)).toBe(before.content);
  delete first.items[0].bookingId;
  delete first.items[0].optionIndex;
  second.items[0].bookingId = booking.id;
  second.items[0].optionIndex = 0;
  expect(bookingRuleText(groups(), 'time', '原预约提示', 0)).toBe('原规则适用于其他日期');
  expect(bookingRuleChecks(trip)).toContainEqual(expect.objectContaining({ code: 'booking_rule_other_date', scope: booking.id }));
  const restored = await decodeTripBackup(await encodeTripBackup(trip));
  expect(tripMarkdown(restored)).toContain('原文适用于其他日期');
  expect(restored.plan.bookings.find(item => item.id === booking.id)?.ruleObservations?.[0].quote).toBe(before.content);
  const after = store('current-date', `使用日期：${second.date}。文化馆成人票无需提前预约。`);
  add(after, 'time');
  expect(bookingRuleText(groups(), 'time', '', 0)).toBe(after.content);
  expect(bookingRuleChecks(trip).some(check => check.code === 'booking_rule_other_date')).toBe(false);
});

it('规则的起止日期可覆盖多次参观，缺少年份或行程日期时原文待核', () => {
  const { trip, booking, store, add } = fixture();
  const [first, second, third] = trip.plan.days;
  booking.options[0].selected = true;
  first.items[0].bookingId = second.items[0].bookingId = booking.id;
  add(store('range', `文化馆成人票适用日期：${first.date} 至 ${second.date}，未使用可退票。`));
  const groups = () => bookingRuleGroups(booking, trip.sources, { days: trip.plan.days });
  expect(groups()[0].state).toBe('supported');
  third.items[0].bookingId = booking.id;
  expect(groups()[0].state).toBe('date_review');
  add(store('yearless', '文化馆成人票使用日期：4月29日，可退票。'));
  expect(groups()[1].state).toBe('date_review');
  add(store('publication', '公告发布于2027-04-29。文化馆成人票可申请退票。'));
  expect(groups()[2].state).toBe('supported');
});
