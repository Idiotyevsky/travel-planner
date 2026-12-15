import { describe, expect, it } from 'vitest';
import { BudgetController } from './budget';
import { bookingOptionSchema, emptyDraft, planSchema } from './types';
import { demoTrip } from './demo';
import { lodgingOptionTotal, segmentLodgingLedger } from './lodging';
import { bookingRows } from './booking-workbench';
import { adjustmentCommitIssues } from './adjustment-transaction';

const draft = { ...emptyDraft(), origin: '上海', destination: '杭州', startDate: '2026-11-06', endDate: '2026-11-08', travelers: 4, budget: 3000, budgetType: 'total' as const };
const hotel = (id: string, price: number, basis = 'room_night') => ({ id, title: id, category: 'hotel', priority: 'medium', strategy: '比较位置和价格', when: '', channel: '', url: '', alternative: '', options: [{ name: '标准房', price, priceType: 'estimate', priceBasis: basis }] });

describe('规划前的预算分配与候选约束', () => {
  it('分配发生在选择前，正确折算总额、间数、晚数和每晚房价上限', () => {
    const budget = new BudgetController(draft), s = budget.strategy;
    expect(s.rooms).toBe(2); expect(s.nights).toBe(2);
    expect(s.allocations.reduce((sum, item) => sum + item.target, 0) + s.buffer).toBe(3000);
    const lodging = s.allocations.find(item => item.category === 'lodging')!;
    expect(lodging.unitLimit).toBe(Math.floor(lodging.target / 4 * 100) / 100);
    expect(s.allocations.every(item => item.selected === 0)).toBe(true);
    expect(new BudgetController({ ...draft, roomCount: 3 }).strategy.rooms).toBe(3);
    expect(new BudgetController({ ...draft, budgetType: 'person' }).strategy.target).toBe(12000);
  });
  it('同城不重复计大交通，当天往返不分配住宿', () => {
    const budget = new BudgetController({ ...draft, origin: '杭州市', destination: '杭州', endDate: draft.startDate });
    expect(budget.searchLimits().intercity.total).toBe(0);
    expect(budget.searchLimits().lodging.total).toBe(0);
  });
  it('实际酒店晚数不含夜车，零晚时不选择和计收酒店', () => {
    const budget = new BudgetController(draft), plan = planSchema.parse(demoTrip().plan);
    plan.stay.nights = 1; budget.chooseLodging(plan);
    expect(budget.strategy.nights).toBe(1);
    expect(plan.budget.find(row => row.category === '住宿')?.items?.[0].quantity).toBe(2);
    plan.stay.nights = 0; budget.chooseLodging(plan);
    expect(plan.bookings.filter(item => item.category === 'hotel').every(item => item.options.every(option => !option.selected))).toBe(true);
    expect(plan.budget.find(row => row.category === '住宿')?.amount).toBe(0);
  });
  it('选贵候选前明确拒绝费用提交，不能侵占其他分类额度', () => {
    const budget = new BudgetController(draft), cap = budget.searchLimits().lodging.total;
    expect(budget.evaluate('lodging', cap + 1, '超额酒店', true).accepted).toBe(false);
    expect(budget.strategy.allocations.find(item => item.category === 'lodging')!.selected).toBe(0);
    expect(budget.evaluate('lodging', cap, '合理酒店', true).accepted).toBe(true);
  });
  it('可在总预算内调配，不能挤占已确认成本或机动费用', () => {
    const budget = new BudgetController(draft), limits = budget.searchLimits();
    budget.evaluate('food', limits.food.total, '餐饮已确认', true);
    expect(budget.reallocate({ food: 0 }, '把吃饭钱拿去升级酒店').accepted).toBe(false);
    expect(budget.reallocate({ lodging: limits.lodging.total + 100 }, '单方面提高住宿').accepted).toBe(false);
    expect(budget.reallocate({ lodging: limits.lodging.total + 100, tickets: limits.tickets.total - 100 }, '减少可选收费项目，改善住宿位置').accepted).toBe(true);
    expect(budget.searchLimits().lodging.total).toBe(limits.lodging.total + 100);
  });
  it('明确的酒店提案与预算表、每天住宿共用同一候选，不由预算程序按价格代选', () => {
    const budget = new BudgetController(draft), plan = planSchema.parse({ ...demoTrip().plan, bookings: [hotel('贵酒店', 999), hotel('经济酒店', 120), hotel('口径未知', 1, 'unknown')] });
    plan.bookings[1].options[0].selected = true;
    const chosen = budget.chooseLodging(plan)!;
    expect(chosen.booking.title).toBe('经济酒店');
    expect(plan.budget.find(row => /住宿|酒店/.test(row.category))?.amount).toBe(480);
    budget.bindLodging(plan); budget.sync(plan);
    expect(plan.days.flatMap(day => day.items).filter(item => item.category === 'hotel').every(item => item.location === '经济酒店')).toBe(true);
    expect(plan.bookings.flatMap(booking => booking.options).filter(option => option.selected)).toHaveLength(1);
    expect(plan.budgetStrategy?.allocations.find(item => item.category === 'lodging')?.selected).toBe(480);
  });
  it('预算极低时保留明确提案并标缺口，不擅自换成更便宜的酒店', () => {
    const budget = new BudgetController({ ...draft, budget: 100 }), plan = planSchema.parse({ ...demoTrip().plan, bookings: [hotel('甲酒店', 300), hotel('乙酒店', 200)] });
    plan.bookings[0].options[0].selected = true;
    expect(budget.chooseLodging(plan)?.booking.title).toBe('甲酒店');
    expect(budget.strategy.decisions.some(item => !item.accepted)).toBe(true);
    expect(plan.stay.nightlyBudget).toBe(300);
  });
  it.each([false,true])('退房后取行李保留活动用途，不变成又住一晚，也不提前占用房费（分段=%s）', segmented => {
    const localDraft = { ...draft, travelers: 2, endDate: '2026-11-07' };
    const budget = new BudgetController(localDraft), plan = planSchema.parse({ ...demoTrip().plan, bookings: [hotel('经济酒店', 120)] });
    plan.bookings[0].options[0].selected = true;
    plan.stay.nights = 1;
    const base = plan.days[0].items[0];
    plan.days = [{ ...plan.days[0], items: [
      { ...base, category: 'hotel', title: '提前寄存行李' },
      { ...base, category: 'hotel', title: '入住酒店' },
    ] }, { ...plan.days[1], items: [
      { ...base, category: 'hotel', title: '酒店退房' },
      { ...base, category: 'hotel', title: '返回酒店取行李' },
    ] }];
    plan.days[0].date=localDraft.startDate;plan.days[1].date=localDraft.endDate;
    plan.stay.segments=segmented?[{checkIn:localDraft.startDate,checkOut:localDraft.endDate,city:localDraft.destination,bookingId:'经济酒店',optionIndex:0}]:undefined;
    budget.chooseLodging(plan); budget.bindLodging(plan);
    expect(plan.days[0].items.map(item => item.cost)).toEqual([0, 120]);
    expect(plan.days[1].items.map(item => item.cost)).toEqual([0, 0]);
    expect(plan.days[1].items[1].title).toBe('取行李 · 经济酒店');
  });
  it('按明细加总，包含早餐等附加费；机动费用只保留一份', () => {
    const budget = new BudgetController(draft), plan = planSchema.parse({ ...demoTrip().plan, bookings: [hotel('含早餐选择', 120)], budget: [{ category: '景区门票', amount: 999, items: [{ label: '故宫', unitPrice: 40, quantity: 2 }, { label: '专馆', unitPrice: 10, quantity: 4 }], note: '模型合计可能错误' }, { category: '机动/杂费', amount: 300, note: '' }] });
    plan.bookings[0].options[0].extras = [{ label: '早餐', unitPrice: 30, quantity: 8 }];
    plan.bookings[0].options[0].selected = true;
    budget.chooseLodging(plan); budget.normalizeCosts(plan);
    expect(plan.budget.find(row => row.category === '景区门票')?.amount).toBe(120);
    expect(plan.budget.find(row => row.category === '住宿')?.amount).toBe(720);
    expect(plan.budget.filter(row => /机动/.test(row.category))).toHaveLength(1);
    expect(plan.budget.find(row => /机动/.test(row.category))?.amount).toBe(240);
  });
  it.each([false, true])('住宿预算、每日费用及预订均只计必付与已选附加费（分段=%s）', segmented => {
    const trip = demoTrip();
    trip.draft = { ...draft, travelers: 2, roomCount: 1, budget: 5000 };
    const budget = new BudgetController(trip.draft);
    const plan = planSchema.parse({ ...trip.plan, bookings: [hotel('湖边酒店', 100)] });
    trip.plan = plan;
    const booking = plan.bookings[0], option = booking.options[0];
    option.selected = true;
    option.extras = [
      { label: '清洁费', unitPrice: 50, quantity: 1, inclusion: 'required' },
      { label: '早餐', unitPrice: 40, quantity: 2, inclusion: 'included' },
      { label: '延迟退房', unitPrice: 30, quantity: 1, inclusion: 'optional' },
      { label: '接送', unitPrice: 15, quantity: 1, inclusion: 'optional', selected: true },
      { label: '可选停车', unitPrice: 10, quantity: 1 },
      { label: '税费已含房价', unitPrice: 20, quantity: 1 },
      { label: '可退押金', unitPrice: 200, quantity: 1 },
    ];
    plan.stay.nights = 2;
    plan.stay.segments = segmented ? [{ checkIn: draft.startDate, checkOut: draft.endDate, city: draft.destination, bookingId: booking.id, optionIndex: 0 }] : undefined;
    plan.days = [draft.startDate, '2026-11-07', draft.endDate].map((date, index) => ({
      ...plan.days[0], date, items: [{ ...plan.days[0].items[0], category: 'hotel', title: index === 2 ? '酒店退房' : '入住酒店' }],
    }));
    budget.chooseLodging(plan);
    budget.bindLodging(plan);
    budget.normalizeCosts(plan);
    expect(lodgingOptionTotal(option, trip.draft, 2)).toBe(265);
    const row = plan.budget.find(item => item.category === '住宿');
    expect(row?.amount).toBe(265);
    expect(row?.items?.slice(1).map(item => item.label)).toEqual(['清洁费', '接送']);
    expect(plan.days.map(day => day.items[0].cost)).toEqual([165, 100, 0]);
    expect(bookingRows(trip).find(item => item.key === booking.id)?.amount).toBe(265);
    if (segmented) expect(segmentLodgingLedger(plan, trip.draft).knownAmount).toBe(265);

    trip.bookedIds = [booking.id];
    const revisedBudget = new BudgetController({ ...trip.draft, roomCount: 2 });
    revisedBudget.reserveBooked(trip);
    expect(revisedBudget.strategy.allocations.find(item => item.category === 'lodging')?.selected).toBe(265);
    const next = structuredClone(trip);
    expect(adjustmentCommitIssues(trip, next).filter(issue => issue.includes('已订费用'))).toEqual([]);
    next.plan.budget.find(item => item.category === '住宿')!.amount = 250;
    expect(adjustmentCommitIssues(trip, next)).toContain('已订费用未完整保留在lodging账本中');
  });

  it('按整段报价的住宿在第一个住宿日记入全段金额', () => {
    const trip = demoTrip();
    const plan = planSchema.parse({ ...trip.plan, bookings: [hotel('套房酒店', 180, 'total')] });
    plan.bookings[0].options[0].selected = true;
    plan.stay.nights = 2;
    plan.stay.segments = undefined;
    plan.days = [draft.startDate, '2026-11-07', draft.endDate].map((date, index) => ({
      ...plan.days[0], date, items: [{ ...plan.days[0].items[0], category: 'hotel', title: index === 2 ? '酒店退房' : '入住酒店' }],
    }));
    const budget = new BudgetController(draft);
    budget.chooseLodging(plan);
    budget.bindLodging(plan);
    expect(plan.budget.find(item => item.category === '住宿')?.amount).toBe(180);
    expect(plan.days.map(day => day.items[0].cost)).toEqual([180, 0, 0]);
  });
  it('先扣除已订成本，再分配余下费用；已订房型不被更便宜的备选替换', () => {
    const previous = demoTrip(); previous.bookedIds = ['已订酒店'];
    previous.plan.bookings = planSchema.parse({ ...previous.plan, bookings: [hotel('已订酒店', 300)] }).bookings;
    previous.plan.bookings[0].options[0].selected = true;
    previous.plan.bookings[0].options.push(bookingOptionSchema.parse({ name: '其他房型', price: 90, priceType: 'estimate', priceBasis: 'room_night' }));
    const budget = new BudgetController(draft); budget.reserveBooked(previous);
    expect(budget.searchLimits().lodging.total).toBe(1200);
    expect(budget.strategy.allocations.reduce((sum, item) => sum + item.target, 0)).toBe(budget.strategy.available);
    const plan = planSchema.parse({ ...previous.plan, bookings: [...previous.plan.bookings, hotel('新酒店', 60)] });
    expect(budget.chooseLodging(plan, previous.bookedIds)?.option.price).toBe(300);
  });

  it('留空与旧版未填写住宿预期时沿用原分配', () => {
    const absent = new BudgetController({ ...draft, hotelNightlyBudget: undefined });
    const blank = new BudgetController({ ...draft, hotelNightlyBudget: null });
    expect(blank.strategy).toEqual(absent.strategy);
  });
  it('按间晚预期先分住宿额度，包含在全程预算内，多余金额释放给其他类别', () => {
    const original = new BudgetController(draft), budget = new BudgetController({ ...draft, hotelNightlyBudget: 150 });
    expect(budget.searchLimits().lodging).toMatchObject({ total: 600, unitLimit: 150 });
    expect(budget.strategy.allocations.reduce((sum, item) => sum + item.target, 0) + budget.strategy.buffer).toBeCloseTo(3000, 2);
    for (const allocation of budget.strategy.allocations.filter(item => item.category !== 'lodging')) expect(allocation.target).toBeGreaterThanOrEqual(original.strategy.allocations.find(item => item.category === allocation.category)!.target);
    expect(budget.strategy.assumptions.join('')).toContain('并非额外预算');
  });
  it('每晚查询上限保留到分，不把小数房价或低于一元的预期截成整数', () => {
    for (const expected of [150.99, .5, .29]) {
      const budget = new BudgetController({ ...draft, hotelNightlyBudget: expected });
      expect(budget.searchLimits().lodging).toMatchObject({ total: expected * 4, unitLimit: expected });
      const limits = budget.searchLimits();
      expect(budget.reallocate({ lodging: limits.lodging.total + 1, food: limits.food.total - 1 }, '增加周转额度').accepted).toBe(true);
      expect(budget.searchLimits().lodging.unitLimit).toBe(expected);
      budget.useStayNights({ stay: { area: '', reason: '', nightlyBudget: null, nights: 1 } });
      expect(budget.searchLimits().lodging.unitLimit).toBe(expected);
    }
    const budget = new BudgetController({ ...draft, hotelNightlyBudget: 150.99 });
    expect(budget.reallocate({ lodging: 603.95 }, '可分配总额不足一分钱时向下取整').accepted).toBe(true);
    expect(budget.searchLimits().lodging.unitLimit).toBe(150.98);
    expect(budget.searchLimits().lodging.unitLimit * 4).toBeLessThanOrEqual(603.95);
    expect(Number.isInteger(budget.searchLimits().food.unitLimit)).toBe(true);
  });
  it('极高住宿预期不吞掉全程预算，仍保留其他类别至少六成的原份额并说明差异', () => {
    const original = new BudgetController(draft), budget = new BudgetController({ ...draft, hotelNightlyBudget: 5000 });
    expect(budget.strategy.target).toBe(3000);
    expect(budget.strategy.allocations.reduce((sum, item) => sum + item.target, 0) + budget.strategy.buffer).toBeCloseTo(3000, 2);
    for (const allocation of budget.strategy.allocations.filter(item => item.category !== 'lodging')) expect(allocation.target).toBeGreaterThanOrEqual(original.strategy.allocations.find(item => item.category === allocation.category)!.target * .6 - .02);
    expect(budget.searchLimits().lodging.unitLimit).toBeLessThan(5000);
    expect(budget.strategy.assumptions.join('')).toContain('原住宿预期不变');
    expect(budget.strategy.estimatedFloor).toBe(original.strategy.estimatedFloor);
  });
  it('极低预期仍保留Agent明确提案的真实费用与差额', () => {
    const budget = new BudgetController({ ...draft, hotelNightlyBudget: 1 });
    const plan = planSchema.parse({ ...demoTrip().plan, bookings: [hotel('甲酒店', 200), hotel('乙酒店', 125)] });
    expect(budget.searchLimits().lodging).toMatchObject({ total: 4, unitLimit: 1 });
    plan.bookings[1].options[0].selected = true;
    expect(budget.chooseLodging(plan)?.booking.title).toBe('乙酒店');
    expect(plan.stay.nightlyBudget).toBe(125);
    expect(plan.budget.find(row => row.category === '住宿')).toMatchObject({ amount: 500 });
    expect(plan.budget.find(row => row.category === '住宿')?.note).toContain('比住宿预期多¥496');
    expect(budget.strategy.decisions.some(item => !item.accepted && item.reason.includes('预算缺口'))).toBe(true);
  });
  it('调高住宿总额度或减少酒店晚数时，不自动提高原每晚预期', () => {
    const budget = new BudgetController({ ...draft, hotelNightlyBudget: 150 });
    const limits = budget.searchLimits();
    expect(budget.reallocate({ lodging: 1000, food: limits.food.total - 400 }, '减少餐饮升级，留出额外住宿周转').accepted).toBe(true);
    expect(budget.searchLimits().lodging.unitLimit).toBe(150);
    budget.useStayNights({ stay: { area: '', reason: '', nightlyBudget: null, nights: 1 } });
    expect(budget.searchLimits().lodging.unitLimit).toBe(150);
    budget.useStayNights({ stay: { area: '', reason: '', nightlyBudget: null, nights: 0 } });
    expect(budget.reallocate({}, '保留当前额度').accepted).toBe(true);
    expect(budget.searchLimits().lodging.unitLimit).toBe(0);
  });
  it('每晚预期超出时反馈给Agent，不用廉价房型覆盖提案；附加费参与限制核算', () => {
    const budget = new BudgetController({ ...draft, hotelNightlyBudget: 150 }), limits = budget.searchLimits();
    budget.reallocate({ lodging: 1000, food: limits.food.total - 400 }, '额外保留余地');
    const plan = planSchema.parse({ ...demoTrip().plan, bookings: [hotel('原先偏贵选择', 200), hotel('房价低但含附加费', 100), hotel('满足预期酒店', 130)] });
    plan.bookings[0].options[0].selected = true;
    plan.bookings[1].options[0].extras = [{ label: '必须付的服务费', unitPrice: 250, quantity: 1 }];
    expect(budget.chooseLodging(plan)?.booking.title).toBe('原先偏贵选择');
    expect(plan.budget.find(row => row.category === '住宿')?.amount).toBe(800);
    expect(budget.evaluate('lodging', 650, '附加费也算房费').reason).toContain('超出住宿预期');
  });
  it('酒店候选还需满足全程余款，不能忽略其他分类已出现的真实超额', () => {
    const budget = new BudgetController({ ...draft, hotelNightlyBudget: 150 });
    budget.strategy.allocations.find(item => item.category === 'intercity')!.selected = budget.strategy.available;
    const plan = planSchema.parse({ ...demoTrip().plan, bookings: [hotel('已选较贵候选', 140), hotel('更低真实候选', 120)] });
    plan.bookings[0].options[0].selected = true;
    expect(budget.chooseLodging(plan)?.booking.title).toBe('已选较贵候选');
    expect(budget.strategy.decisions.some(item => !item.accepted)).toBe(true);
  });
  it('已订酒店可以高于新预期，保留已订房型和真实费用并说明，查询预期仍不抬高', () => {
    const previous = demoTrip(); previous.bookedIds = ['已订酒店'];
    previous.plan.bookings = planSchema.parse({ ...previous.plan, bookings: [hotel('已订酒店', 300)] }).bookings;
    previous.plan.bookings[0].options[0].selected = true;
    const budget = new BudgetController({ ...draft, hotelNightlyBudget: 100 }); budget.reserveBooked(previous);
    expect(budget.searchLimits().lodging).toMatchObject({ total: 1200, unitLimit: 100 });
    const plan = planSchema.parse({ ...previous.plan, bookings: [...previous.plan.bookings, hotel('低于预期新酒店', 60)] });
    expect(budget.chooseLodging(plan, previous.bookedIds)?.option.price).toBe(300);
    expect(plan.budget.find(row => row.category === '住宿')?.amount).toBe(1200);
    expect(budget.strategy.decisions.some(item => item.reason.includes('不因新住宿预期'))).toBe(true);
  });
  it('当天往返保留填写的预期但不分配酒店费用，恢复的旧预算也重新套用预期', () => {
    const dayTrip = new BudgetController({ ...draft, hotelNightlyBudget: 300, endDate: draft.startDate });
    expect(dayTrip.searchLimits().lodging).toMatchObject({ total: 0, unitLimit: 0 });
    expect(dayTrip.strategy.assumptions.join('')).toContain('当天往返');
    const oldBudget = new BudgetController(draft), budget = new BudgetController({ ...draft, hotelNightlyBudget: 100 });
    budget.strategy = structuredClone(oldBudget.strategy);
    expect(budget.searchLimits().lodging.unitLimit).toBe(100);
  });
});
