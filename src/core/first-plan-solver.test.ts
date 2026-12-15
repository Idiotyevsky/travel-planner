import { describe, expect, it, vi } from 'vitest';
import { ApiSession } from './api-session';
import { directionKey } from './directions';
import { reviewFirstPlanSchedule, solveFirstPlanSchedule } from './first-plan-solver';
import { prepareTripMap } from './map-plan';
import { firstPlanCombinationFixture } from './test-fixtures/first-plan-combination';
import { tripBudgetOverview } from './trip-budget';
import type { Settings } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

describe('首次行程联动比较', () => {
  it('三种变更缺一就会超硬预算，联合选择后保留两端行程和固定会议', () => {
    const { trip, now, next } = firstPlanCombinationFixture(), original = structuredClone(trip);
    const result = solveFirstPlanSchedule(trip, now);
    expect(tripBudgetOverview(trip).amount).toBe(520);
    expect(tripBudgetOverview(result), JSON.stringify(result.checks)).toMatchObject({ amount: 340, unknownCosts: 0, gap: -5 });
    expect(result.plan.days[0].items[1]).toMatchObject({ title: '乘G103列车', cost: 120 });
    expect(result.plan.days[0].items[2]).toEqual(original.plan.days[0].items[2]);
    expect(result.plan.stay.segments?.[0]).toMatchObject({ optionIndex: 1, bookingId: 'meeting-hotel' });
    expect(result.plan.days[1].items[1]).toMatchObject({ start: '13:00', end: '14:00', cost: 100, ticketAdmission: { date: next } });
    expect(result.plan.budget.filter(row => row.category === '景区门票')).toMatchObject([{ amount: 100, items: [{ unitPrice: 50, quantity: 2 }] }]);
    expect(result.plan.nightAssignments).toEqual(original.plan.nightAssignments);
    expect(result.plan.budget.find(row => row.category === '餐饮')).toEqual(original.plan.budget[1]);
    expect(result.checks).toContainEqual(expect.objectContaining({ code: 'external_plan_combination', severity: 'info',
      message: expect.stringMatching(/双床房.*G103.*13:00–14:00.*¥520.*¥340/) }));
    expect(result.lastAdjustment).toBeUndefined();
    expect(solveFirstPlanSchedule(structuredClone(trip), now)).toEqual(result);
    expect(trip).toEqual(original);
  });

  it('缺少晚一日的场次或原门票已有订单时，保留原方案并给出实际缺口', () => {
    const fixture = firstPlanCombinationFixture();
    const { trip, now } = fixture;
    trip.bookedIds = ['museum-ticket'];
    const protectedResult = solveFirstPlanSchedule(trip, now);
    expect(protectedResult.plan).toBe(trip.plan);
    expect(protectedResult.checks).toContainEqual(expect.objectContaining({ code: 'external_plan_combination', severity: 'warning',
      message: expect.stringContaining('最小超出额为 ¥55') }));

    const noSlot = firstPlanCombinationFixture();
    const page = noSlot.trip.sources.find(source => source.id === 'ticket-page')!;
    page.content = page.content!.split('\n').filter(line => !line.includes(noSlot.next)).join('\n');
    const result = solveFirstPlanSchedule(noSlot.trip, noSlot.now);
    expect(result.plan).toBe(noSlot.trip.plan);
    expect(result.checks).toContainEqual(expect.objectContaining({ code: 'external_plan_combination', severity: 'warning',
      message: expect.stringContaining('最小超出额为 ¥5') }));
  });

  it('记录通过时窗和预算校验的另一个组合，保留各自的日期与金额', () => {
    const { trip, now } = firstPlanCombinationFixture();
    trip.draft.budget = 360;
    const result = solveFirstPlanSchedule(trip, now);
    expect(tripBudgetOverview(result).amount).toBe(340);
    expect(result.checks.find(check => check.code === 'external_plan_combination')?.message).toMatch(/其他已通过核对.*2026-12-08 14:30–15:30.*¥350/);
  });

  it('查询仅用于备选方案的新接驳，取得前保持原方案，取得后才能采用', async () => {
    const { trip, now, routes } = firstPlanCombinationFixture();
    const alternative = routes.get('会展中心→会展商务酒店')!;
    delete trip.directions![alternative];
    const review = reviewFirstPlanSchedule(trip, now);
    expect(review.trip.plan).toBe(trip.plan);
    expect(review.routes.map(directionKey)).toEqual([alternative]);
    const settings: Settings = { model: 'deepseek-flash', hasKey: false, hasAmapKey: true, searchEnabled: false };
    const call = vi.fn(async (operation, raw) => {
      expect(operation).toBe('amap_route_detail');
      expect(raw).toMatchObject({ origin: '119.030000,30.000000', destination: '119.040000,30.000000' });
      return { route: { paths: [{ duration: '720', distance: '700', steps: [{ polyline: '119.03,30;119.04,30' }] }] } };
    });
    const session = new ApiSession('planning', '联动验收', 'economy', trip.id, undefined, undefined, call);
    const generated = await prepareTripMap(trip, settings, new AbortController().signal, undefined, session, undefined, { compareInitialChoices: true });
    expect(call).toHaveBeenCalledTimes(1);
    expect(tripBudgetOverview(generated).amount).toBe(340);
    expect(generated.directions?.[alternative]).toMatchObject({ status: 'ready', duration: 720 });
    const receipt = session.run.calls.find(entry => entry.stage === '备选组合接驳')!;
    const exhausted = { ...session.snapshot(), calls: Array.from({ length: 8 }, (_, index) => ({ ...receipt, id: `previous-route-${index}` })) };
    call.mockClear();
    const recovered = new ApiSession('planning', '恢复原额度', 'economy', trip.id, undefined, exhausted, call);
    const pending = await prepareTripMap(trip, settings, new AbortController().signal, undefined, recovered, undefined, { compareInitialChoices: true });
    expect(call).not.toHaveBeenCalled();
    expect(tripBudgetOverview(pending).amount).toBe(520);
  });
});
