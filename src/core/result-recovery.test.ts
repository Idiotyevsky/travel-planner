import { describe, expect, it } from 'vitest';
import { demoTrip } from './demo';
import { canRecoverOverview, recoverOverviewCopy } from './result-recovery';
import { estimatedTotal } from './validation';

function brokenTrip() {
  const trip = demoTrip(); trip.kind = 'ai';
  const { days: _days, ...overview } = structuredClone(trip.plan);
  const raw = { ...overview, budget: [{ category: '住宿', amount: null, note: '第四晚未知', items: [{ label: '三晚房费', unitPrice: 78, quantity: 3 }, { label: '待定一晚', unitPrice: null, quantity: 1 }] }] };
  trip.rawResponse = JSON.stringify(raw);
  trip.plan.bookings = []; trip.plan.budget = [{ category: '费用待整理', amount: null, note: '总览失效' }];
  trip.checks.push({ severity: 'warning', message: '方案总览待完善：模型字段不完整' });
  return trip;
}
describe('从本机原始返回恢复结果', () => {
  it('恢复具体候选和已知小计为新副本，保留未知项、原行程和待检查状态', () => {
    const trip = brokenTrip(), before = JSON.stringify(trip);
    expect(canRecoverOverview(trip)).toBe(true);
    const copy = recoverOverviewCopy(trip);
    expect(copy.id).not.toBe(trip.id); expect(copy.plan.title).toContain('恢复副本');
    expect(copy.plan.bookings.length).toBeGreaterThan(3);
    expect(copy.plan.budget[0]).toMatchObject({ amount: null, incomplete: true, unpricedItems: [{ label: '待定一晚', quantity: 1 }] });
    expect(estimatedTotal(copy.plan)).toBe(234);
    expect(copy.plan.days).toEqual(trip.plan.days); expect(copy.status).toBe('needs_review');
    expect(copy.checks.some(check => check.message.includes('尚未重新规划'))).toBe(true);
    expect(JSON.stringify(trip)).toBe(before); expect(canRecoverOverview(copy)).toBe(false);
  });
  it('正常方案或没有原始记录时不提供恢复，不覆盖用户后续选择', () => {
    const trip = demoTrip(); expect(canRecoverOverview(trip)).toBe(false);
    expect(() => recoverOverviewCopy(trip)).toThrow('没有可恢复');
    const broken = brokenTrip(); broken.rawResponse = '';
    expect(canRecoverOverview(broken)).toBe(false);
  });
  it('原始内容只有每日安排时明确无法恢复，不创建空白副本', () => {
    const trip = brokenTrip(); trip.rawResponse = JSON.stringify({ days: trip.plan.days });
    expect(() => recoverOverviewCopy(trip)).toThrow('没有找到可恢复');
  });
});
