import { expect, it, vi } from 'vitest';
import { extractRequirements, resolveTripAdjustment } from './agent';
import { bookingPaymentKey, setBookingPayment } from './booking-payments';
import { bookingRows } from './booking-workbench';
import { demoTrip } from './demo';
import { tripMarkdown } from './export';
import { parseSavedTrip } from './storage';
import { tripBudgetOverview } from './trip-budget';
import { tripWorkbench } from './trip-workbench';
import { checkPlan } from './validation';
import { bookingOptionSchema, type Settings } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false };
const reply = (data: unknown) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] });

function fixture() {
  const trip = demoTrip();
  trip.kind = 'ai';
  trip.checks = [];
  trip.draft = { ...trip.draft, budget: 100, budgetType: 'person', budgetHardLimit: true, travelers: 2, includeTransport: false };
  trip.plan.budget = [
    { category: '往返交通', amount: 350, note: '' },
    { category: '可退押金', amount: 200, note: '' },
    { category: '机动预留', amount: 50, note: '' },
    { category: '餐饮', amount: 120, note: '' },
    { category: '门票', amount: null, note: '', items: [{ label: '已知门票', unitPrice: 60, quantity: 1 }], unpricedItems: [{ label: '预约费', quantity: 1 }] },
  ];
  return trip;
}

it('J03 preserves a readable proposal and shows a lower bound while costs below the hard cap remain unknown', () => {
  const trip = fixture();
  expect(tripBudgetOverview(trip)).toMatchObject({ amount: 180, ceiling: 200, unknownCosts: 1, hard: true });
  expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({ severity: 'warning', code: 'budget_hard_limit_pending', message: expect.stringContaining('无法判断') }));
  expect(tripWorkbench(trip)).toMatchObject({ state: '部分可用', preparedDays: 3 });
  expect(tripMarkdown(trip)).toContain('预算硬上限 ¥200 / 已知支出下限 ¥180，是否符合上限待核');
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  expect(reopened.draft.budgetHardLimit).toBe(true);
  expect(reopened.plan.days).toHaveLength(3);
  expect(reopened.checks).toContainEqual(expect.objectContaining({ code: 'budget_hard_limit_pending' }));
});

it('reports a known excess with a minimum gap, and keeps old soft-budget records as warnings', () => {
  const trip = fixture();
  trip.plan.budget[3].amount = 145.1;
  expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({ severity: 'error', code: 'budget_hard_limit_exceeded', message: expect.stringContaining('至少需减少 ¥5.1') }));
  expect(tripWorkbench(trip).state).toBe('有冲突待决定');
  delete trip.draft.budgetHardLimit;
  expect(checkPlan(trip.plan, trip.draft)).not.toContainEqual(expect.objectContaining({ code: 'budget_hard_limit_exceeded' }));
  expect(checkPlan(trip.plan, trip.draft)).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringContaining('比目标预算') }));
});

it('counts linked payment overruns once, and clears the hard warning after a true estimate reaches the cap', () => {
  const trip = demoTrip();
  trip.kind = 'ai';
  trip.checks = [];
  trip.draft = { ...trip.draft, budgetHardLimit: true, budget: 880, budgetType: 'total' };
  trip.plan.budget = [{ category: '住宿', amount: 880, note: '' }];
  const row = bookingRows(trip).find(row => row.category === 'hotel')!;
  const key = bookingPaymentKey(row, trip.draft)!;
  expect(tripWorkbench(trip).state).toBe('可按方案准备');
  const paid = setBookingPayment(trip, key, 89_001, null);
  expect(tripBudgetOverview(paid)).toMatchObject({ amount: 890.01, gap: 10.01 });
  expect(tripWorkbench(paid).nextCheck).toContain('¥10.01');
});

it('uses a current in-budget receipt as an independent lower bound when its old estimate is unallocated', () => {
  const trip = fixture();
  const booking = trip.plan.bookings.find(record => record.category === 'ticket')!;
  booking.title = '会展门票';
  booking.options = [bookingOptionSchema.parse({ name: '单日票', selected: true, price: null })];
  const row = bookingRows(trip).find(record => record.booking === booking)!;
  const key = bookingPaymentKey(row, trip.draft)!;
  const partial = setBookingPayment(trip, key, 15000, null);
  expect(tripBudgetOverview(partial)).toMatchObject({ amount: 180, gap: -20, unknownCosts: 2 });
  const paid = setBookingPayment(partial, key, 50000, 15000);
  expect(tripBudgetOverview(paid)).toMatchObject({ amount: 500, gap: 300, unknownCosts: 2 });
  expect(tripWorkbench(paid)).toMatchObject({ state: '有冲突待决定', nextCheck: expect.stringContaining('至少需减少 ¥300') });
  const reopened = parseSavedTrip(JSON.parse(JSON.stringify(paid)));
  expect(reopened.checks).toContainEqual(expect.objectContaining({ code: 'budget_hard_limit_exceeded', severity: 'error' }));

  const outside = structuredClone(paid);
  outside.plan.budget.push({ category: '预算外 · 会展门票', amount: 500, note: '' });
  expect(tripBudgetOverview(outside)).toMatchObject({ amount: 180, gap: -20 });
  expect(tripWorkbench(outside).state).toBe('部分可用');

  const historical = structuredClone(paid);
  historical.plan.bookings.find(record => record.category === 'ticket')!.options[0].name = '另一个票种';
  expect(tripBudgetOverview(historical)).toMatchObject({ amount: 180, gap: -20, unknownCosts: 2 });
  expect(tripWorkbench(historical).state).toBe('部分可用');
});

it('requires a user selection to activate or relax a hard budget', async () => {
  const trip = fixture(), signal = new AbortController().signal;
  request.mockResolvedValueOnce(reply({ budgetHardLimit: true, budget: 900 }));
  const soft = await extractRequirements('预算900元', { ...trip.draft, budgetHardLimit: undefined }, settings, signal);
  expect(soft.budgetHardLimit).toBeUndefined();
  expect(soft.budget).toBe(900);

  request.mockResolvedValueOnce(reply({ budgetHardLimit: false, budget: 900, includeTransport: true }));
  const confirmed = await extractRequirements('希望试试更多景点', trip.draft, settings, signal);
  expect(confirmed).toMatchObject({ budgetHardLimit: true, budget: 100, includeTransport: false });

  request.mockResolvedValueOnce(reply({ operation: 'itinerary', instruction: '调整路线', acceptance: ['已改路线'], requirements: { budgetHardLimit: false, budget: 999 } }));
  await expect(resolveTripAdjustment(trip, '调整路线', settings, signal)).rejects.toThrow('已确认的预算硬上限');
});
