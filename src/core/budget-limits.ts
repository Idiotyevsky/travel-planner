import { budgetCategory } from './budget-category';
import { budgetKnownAmount, type Check, type TravelPlan, type TripDraft } from './types';

const contingency = /机动|预备金|备用金|应急储备/;
export const isOutsideBudgetLabel = (label: string) => /预算外|不计入预算|另行支付|不含往返/.test(label);
const deposit = /^(?:可退|可全额退还|预计可退)(?:的)?押金(?:占用|预估)?$/;
type Budget = Pick<TravelPlan, 'budget'>;
const round = (value: number) => Math.round(value * 100) / 100;
const money = (value: number) => '¥' + value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
export const totalBudget = (draft: TripDraft) => draft.budget * (draft.budgetType === 'person' ? draft.travelers : 1);

export function spendingRows(plan: Budget, draft: Pick<TripDraft, 'includeTransport'>) {
  return plan.budget.filter(row => !contingency.test(row.category) && !isOutsideBudgetLabel(row.category) && !deposit.test(row.category) &&
    (draft.includeTransport || budgetCategory(row.category) !== 'intercity'));
}
export function contingencyAmount(plan: Budget) {
  return round(plan.budget.filter(row => contingency.test(row.category) && !isOutsideBudgetLabel(row.category)).reduce((sum, row) => sum + budgetKnownAmount(row), 0));
}

export function budgetOverview(plan: Budget, draft: TripDraft, actual?: { overage: number; paidFloor: number; unknowns: number; credit?: number }) {
  const hard = draft.budgetHardLimit === true;
  const rows = hard ? spendingRows(plan, draft) : plan.budget;
  const missing = rows.reduce((count, row) => count + (row.amount === null || row.incomplete || row.unpricedItems?.length ? Math.max(1, row.unpricedItems?.length || 0) : 0), 0);
  const unknownCosts = missing + (hard ? actual?.unknowns ?? 0 : 0);
  const estimate = rows.reduce((sum, row) => sum + budgetKnownAmount(row), 0) - (actual?.credit ?? 0);
  const amount = round(hard && actual ? Math.max(estimate + actual.overage, actual.paidFloor) : estimate);
  const ceiling = round(totalBudget(draft)), gap = round(amount - ceiling);
  return { hard, amount, ceiling, gap, unknownCosts, hasKnownAmount: amount > 0 || rows.some(row => row.amount !== null) };
}
export type BudgetOverview = ReturnType<typeof budgetOverview>;

export function hardBudgetChecks(value: BudgetOverview): Check[] {
  if (!value.hard) return [];
  if (value.gap > 0) return [{ severity: 'error', code: 'budget_hard_limit_exceeded', scope: 'trip-budget',
    message: `${value.unknownCosts ? '已知支出下限' : '预计支出'} ${money(value.amount)} 已超出预算硬上限 ${money(value.ceiling)}，${value.unknownCosts ? '至少需减少' : '需减少'} ${money(value.gap)}。${value.unknownCosts ? `另有 ${value.unknownCosts} 项待核。` : ''}` }];
  if (value.unknownCosts || !value.hasKnownAmount) return [{ severity: 'warning', code: 'budget_hard_limit_pending', scope: 'trip-budget',
    message: value.hasKnownAmount ? `已知支出下限 ${money(value.amount)}，${value.unknownCosts} 项费用或归属待核，当前无法判断是否满足预算硬上限 ${money(value.ceiling)}。` : `费用待估算，当前无法判断是否满足预算硬上限 ${money(value.ceiling)}。` }];
  return [];
}
