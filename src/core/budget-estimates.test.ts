import { describe, expect, it } from 'vitest';
import { budgetKnownAmount, budgetRowSchema } from './types';
import { demoTrip } from './demo';
import { parseSavedTrip } from './storage';
import { estimatedTotal } from './validation';
import { tripMarkdown } from './export';
import { BudgetController } from './budget';
import { hotelCandidates, hotelProjection, selectHotelCandidate } from './hotels';

// The failure shape from an old six-day plan: explicit forecasts were put in
// unpricedItems, and quote verification was counted as a second unknown fare.
const legacyRows = () => [
  { category: '往返大交通', amount: null, incomplete: true, note: '参考硬卧票价，指定日余票未核实。', items: [{ label: '南京→大同 K372 硬卧估算', unitPrice: 310.5, quantity: 1 }, { label: '大同→南京 K371 硬卧估算', unitPrice: 310.5, quantity: 1 }], unpricedItems: [{ label: '南京—大同11月17日实际票价与余票', quantity: 1 }, { label: '大同—南京11月21日实际票价与余票', quantity: 1 }] },
  { category: '住宿', amount: 140, items: [{ label: '经济房', unitPrice: 35, quantity: 4 }], note: '4晚' },
  { category: '餐饮', amount: null, incomplete: true, items: [], unpricedItems: [{ label: '6天餐饮（50元/天估算）', quantity: 6 }], note: '按50元/天估算，含火车餐食。' },
  { category: '景区与体验', amount: null, incomplete: true, items: [{ label: '云冈石窟', unitPrice: 100, quantity: 1 }, { label: '悬空寺入园', unitPrice: 15, quantity: 1 }, { label: '悬空寺登临', unitPrice: 100, quantity: 1 }, { label: '可选华严寺', unitPrice: 50, quantity: 1 }], unpricedItems: [{ label: '云冈石窟实际预约票价与是否免票', quantity: 1 }], note: '包含可选项目估算' },
  { category: '市内交通', amount: null, incomplete: true, items: [], unpricedItems: [{ label: '大同公交/直通车/打车（约100元估算）', quantity: 1 }], note: '按100元估算。' },
  { category: '机动预留', amount: 120, note: '预留' },
];

describe('预计费用与实际报价核查分离', () => {
  it('完整恢复旧记录明确写出的估算，核查事项不再形成重复的未知费用', () => {
    const rows = legacyRows().map(row => budgetRowSchema.parse(row));
    expect(rows.map(row => row.amount)).toEqual([621, 140, 300, 265, 100, 120]);
    expect(rows[0].quoteChecks).toHaveLength(2); expect(rows[3].quoteChecks).toHaveLength(1);
    expect(rows[2].items?.[0]).toMatchObject({ unitPrice: 50, quantity: 6, priceType: 'estimate' });
    expect(rows.every(row => !row.unpricedItems?.length)).toBe(true);
    expect(rows.reduce((sum, row) => sum + budgetKnownAmount(row), 0)).toBe(1546);
    expect(rows.map(row => budgetRowSchema.parse(row))).toEqual(rows);
  });

  it.each(['预算上限100元，预计不超过100元', '预计80～100元', '估算100元起', '预计50元/人/天', '预计120元/间/晚', '预计100元或免票', '尚未获得价格'])('不把额度、区间、复合单位或未知价格当作可直接计入的估算：%s', label => {
    const row = budgetRowSchema.parse({ category: '费用', amount: null, note: '', unpricedItems: [{ label, quantity: 6 }] });
    expect(row.amount).toBeNull(); expect(budgetKnownAmount(row)).toBe(0); expect(row.unpricedItems).toHaveLength(1);
  });

  it('只恢复明确的整项估算；没有数量时不从每日单价推断天数', () => {
    expect(budgetRowSchema.parse({ category: '市内交通', amount: null, note: '公交按100元估算。' }).amount).toBe(100);
    expect(budgetRowSchema.parse({ category: '餐饮', amount: null, note: '按50元/天估算。' }).amount).toBeNull();
    expect(budgetRowSchema.parse({ category: '餐饮', amount: null, note: '', unpricedItems: [{ label: '全程餐饮合计300元估算', quantity: 6 }] }).amount).toBe(300);
  });

  it('不吞掉缺少回程、其他票种、另收费用或不相干地点的真实缺口', () => {
    const missing = ['大同—南京11月21日实际票价与余票', '南京—大同实际儿童票价', '南京—大同实际软卧票价', '南京—大同实际行李另收费用与价格', '南京—大同实际早餐报价', '北京—大同实际票价'];
    const row = budgetRowSchema.parse({ category: '往返大交通', amount: null, items: [{ label: '南京→大同 成人硬卧估算', unitPrice: 310.5, quantity: 1 }], unpricedItems: missing.map(label => ({ label, quantity: 1 })), note: '' });
    expect(row.amount).toBeNull(); expect(budgetKnownAmount(row)).toBe(310.5); expect(row.unpricedItems?.map(item => item.label)).toEqual(missing); expect(row.quoteChecks).toBeUndefined();
  });

  it('已有同名明细不重复加总；已知总额无明细时不擅自重建合计', () => {
    const label = '全程餐饮300元估算';
    const row = budgetRowSchema.parse({ category: '餐饮', amount: null, note: '', items: [{ label, unitPrice: 300, quantity: 1 }], unpricedItems: [{ label, quantity: 1 }] });
    expect(row.amount).toBe(300); expect(row.items).toHaveLength(1);
    const existingTotal = budgetRowSchema.parse({ category: '餐饮', amount: 400, note: '', unpricedItems: [{ label, quantity: 1 }] });
    expect(existingTotal.amount).toBeNull(); expect(existingTotal.unpricedItems).toHaveLength(1);
    expect(budgetKnownAmount(existingTotal)).toBe(400);
  });

  it('明确完整的数值明细可以自行加总；未声明完整的旧小计继续保留缺口', () => {
    const row = { category: '餐饮', amount: null, note: '', items: [{ label: '两人三天', unitPrice: 50, quantity: 6, priceType: 'estimate' }] };
    expect(budgetRowSchema.parse({ ...row, incomplete: false }).amount).toBe(300);
    expect(budgetRowSchema.parse(row).amount).toBeNull();
  });

  it('旧行程打开、酒店切换、预算账本和导出使用同一个完整预计金额，原对象不被改写', () => {
    const original = demoTrip(); original.draft.budget = 1500; original.draft.budgetType = 'total'; original.draft.travelers = 1; original.draft.roomCount = 1;
    original.draft.startDate = '2026-11-17'; original.draft.endDate = '2026-11-22';
    original.plan.stay.nights = 4; original.plan.budgetStrategy = new BudgetController(original.draft).strategy;
    original.plan.budget = legacyRows() as typeof original.plan.budget;
    const hotel = original.plan.bookings.find(booking => booking.category === 'hotel')!;
    original.plan.bookings = [hotel]; hotel.options = [{ ...hotel.options[0], price: 35, priceBasis: 'room_night', selected: true }, { ...hotel.options[0], name: '另一房型', price: 66, priceBasis: 'room_night', selected: false }];
    const snapshot = JSON.stringify(original), loaded = parseSavedTrip(original);
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(estimatedTotal(loaded.plan)).toBe(1546);
    expect(loaded.plan.budgetStrategy!.allocations.find(item => item.category === 'food')?.selected).toBe(300);
    expect(loaded.plan.budgetStrategy!.allocations.find(item => item.category === 'local')?.selected).toBe(100);
    const candidate = hotelCandidates(loaded)[1];
    expect(hotelProjection(loaded, candidate)).toEqual({ total: 1670, margin: -170, incomplete: false });
    const switched = selectHotelCandidate(loaded, candidate.booking.id, candidate.optionIndex);
    expect(switched.plan.budget.find(row => row.category === '餐饮')?.amount).toBe(300);
    const markdown = tripMarkdown(loaded);
    expect(markdown).toContain('预计总费用 ¥1546'); expect(markdown).toContain('报价与库存核查'); expect(markdown).toContain('规划估算'); expect(markdown).not.toContain('待补齐');
    expect(parseSavedTrip(JSON.parse(JSON.stringify(loaded))).plan.budget).toEqual(loaded.plan.budget);
    expect(loaded.checks.some(check => check.message.includes('高 ¥46'))).toBe(true);
    expect(loaded.checks.some(check => check.message.includes('费用缺少估算依据'))).toBe(false);
  });
});
