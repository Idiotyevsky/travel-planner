import { describe, expect, it } from 'vitest';
import { overviewSchema, parseOverview } from './overview-parser';

const option = (name = '标准房') => ({ name, price: 120, priceType: 'estimate', priceBasis: 'room_night', selected: true });
const booking = (title = '测试酒店') => ({ id: title, title, category: 'hotel', priority: 'medium', strategy: '比较退改后预订', when: '出行前', channel: '携程', url: '', alternative: '另一家酒店', options: [option()] });
const overview = () => ({ title: '合成测试行程', summary: '按预算比较酒店与门票', budget: [{ category: '住宿', amount: 240, note: '两晚估算' }, { category: '餐饮', amount: 100, note: '估算' }], bookings: [booking()], stay: { area: '市区', reason: '方便接驳', nightlyBudget: 120, nights: 2 }, packing: ['雨伞'], tips: ['提前查看预约入口'], budgetActions: [] });

describe('方案总览按字段恢复', () => {
  it('有效结果严格解析，不添加修复说明或改变金额', () => {
    const value = overview();
    expect(parseOverview(value)).toEqual({ overview: overviewSchema.parse(value), warnings: [] });
  });

  it('单条坏费用不会清空其他费用、具体酒店和有效候选', () => {
    const raw = { ...overview(), budget: [{ category: '交通', amount: 80, note: '估算' }, { category: '住宿', amount: '无法确认', note: '价格待核实' }, null] };
    const result = parseOverview(raw);
    expect(result.overview.budget[0].amount).toBe(80);
    expect(result.overview.budget[1].amount).toBeNull();
    expect(result.overview.budget).toHaveLength(2);
    expect(result.overview.bookings[0].title).toBe('测试酒店');
    expect(result.overview.bookings[0].options[0].price).toBe(120);
    expect(result.warnings.join()).toContain('费用第2项');
    expect(result.warnings.join()).toContain('费用第3项');
  });

  it('一项明细格式错误仍保留同分类有效明细，并明确合计未完整', () => {
    const result = parseOverview({ ...overview(), budget: [{ category: '景区', amount: null, note: '部分价格未核实', items: [{ label: '门票', unitPrice: 50, quantity: 2 }, { label: '接驳车', unitPrice: '未知', quantity: 2 }] }] });
    expect(result.overview.budget[0].amount).toBeNull();
    expect(result.overview.budget[0].items).toEqual([{ label: '门票', unitPrice: 50, quantity: 2 }]);
    expect(result.overview.budget[0].unpricedItems).toEqual([{ label: '接驳车', quantity: 2 }]);
    expect(result.overview.budget[0].incomplete).toBe(true);
    expect(result.overview.budget[0].note).toContain('不能视作完整总价');
  });

  it('坏候选报价改为未知，保留具体酒店和同组其他候选', () => {
    const result = parseOverview({ ...overview(), bookings: [{ ...booking(), options: [{ ...option('价格待查房型'), price: '待核实', priceType: 'page', evidence: '不可沿用的价格文字' }, option('可用房型'), null] }, booking('另一家酒店')] });
    expect(result.overview.bookings).toHaveLength(2);
    const options = result.overview.bookings[0].options;
    expect(options).toHaveLength(2);
    expect(options[0]).toMatchObject({ name: '价格待查房型', price: null, priceType: 'unknown', evidence: '' });
    expect(options[1].price).toBe(120);
    expect(result.warnings.join()).toContain('报价');
    expect(result.warnings.join()).toContain('候选第3项');
  });

  it('附加费用不完整时不能只保留房费并伪装完整报价', () => {
    const result = parseOverview({ ...overview(), bookings: [{ ...booking(), options: [{ ...option(), extras: [{ label: '税费', unitPrice: null, quantity: 2 }, { label: '早餐', unitPrice: 10, quantity: 2 }] }] }] });
    const recovered = result.overview.bookings[0].options[0];
    expect(recovered.price).toBeNull(); expect(recovered.priceType).toBe('unknown');
    expect(recovered.extras).toEqual([{ label: '早餐', unitPrice: 10, quantity: 2 }]);
    expect(recovered.conditions).toContain('合计待核实');
    expect(result.warnings.join()).toContain('附加费用');
  });

  it('坏预订类型只影响该项，缺失说明不抹去有效具体酒店', () => {
    const { strategy: _strategy, ...missingDescription } = booking('保留酒店');
    const result = parseOverview({ ...overview(), bookings: [{ ...booking('坏类型'), category: 'unknown' }, missingDescription] });
    expect(result.overview.bookings).toHaveLength(1);
    expect(result.overview.bookings[0].title).toBe('保留酒店');
    expect(result.overview.bookings[0].strategy).toContain('待补齐');
    expect(result.warnings.join()).toContain('项目类型');
    expect(result.warnings.join()).toContain('预订说明');
  });

  it('住宿建议坏字段独立恢复，不丢实际晚数和其它已查信息', () => {
    const result = parseOverview({ ...overview(), stay: { area: '已查区域', reason: null, nightlyBudget: '未知', nights: 2 } });
    expect(result.overview.stay).toMatchObject({ area: '已查区域', nights: 2, nightlyBudget: null });
    expect(result.warnings.join()).toContain('住宿依据');
    expect(result.warnings.join()).toContain('每晚参考价');
  });

  it('坏引用数组保留其中真实字符串，不牵连同项候选', () => {
    const result = parseOverview({ ...overview(), bookings: [{ ...booking(), sourceIds: ['S1', null], options: [{ ...option(), sourceIds: ['S2', 3] }] }] });
    expect(result.overview.bookings[0].sourceIds).toEqual(['S1']);
    expect(result.overview.bookings[0].options[0].sourceIds).toEqual(['S2']);
    expect(result.warnings.join()).toContain('来源引用');
  });

  it('预算完全不可用仍保留具体候选，未知金额不改成0', () => {
    const result = parseOverview({ ...overview(), budget: [null] });
    expect(result.overview.budget).toHaveLength(1);
    expect(result.overview.budget[0].amount).toBeNull();
    expect(result.overview.bookings[0].title).toBe('测试酒店');
    expect(result.warnings.join()).toContain('不能按免费计算');
  });

  it('只有费用备注格式错误时仍保留已知分类金额', () => {
    const result = parseOverview({ ...overview(), budget: [{ category: '交通', amount: 80, note: null }] });
    expect(result.overview.budget[0].amount).toBe(80);
    expect(result.warnings.join()).toContain('费用第1项');
    const priced = parseOverview({ ...overview(), budget: [{ category: '交通', note: null, items: [{ label: '车票', unitPrice: 80, quantity: 1 }] }] });
    expect(priced.overview.budget[0].amount).toBe(80);
  });

  it('明细有原始未知价时使用预算模式保留未知标记和有效小计', () => {
    const result = parseOverview({ ...overview(), budget: [{ category: '交通', amount: null, note: '回程待核价', items: [{ label: '去程', unitPrice: 80, quantity: 1 }, { label: '回程', unitPrice: null, quantity: 1 }] }] });
    expect(result.overview.budget[0]).toMatchObject({ amount: null, items: [{ label: '去程', unitPrice: 80, quantity: 1 }], unpricedItems: [{ label: '回程', quantity: 1 }], incomplete: true });
    expect(result.overview.bookings[0].title).toBe('测试酒店');
  });

  it('附属清单中的坏元素只影响该元素，并记录提示', () => {
    const result = parseOverview({ ...overview(), packing: ['外套', null], tips: [23, '查预约'], budgetActions: [{ title: '不完整建议' }] });
    expect(result.overview.packing).toEqual(['外套']); expect(result.overview.tips).toEqual(['查预约']);
    expect(result.overview.budgetActions).toEqual([]);
    expect(result.warnings.join()).toContain('行李清单'); expect(result.warnings.join()).toContain('旅行提示'); expect(result.warnings.join()).toContain('调整建议');
  });

  it('无有用字段或非对象仍明确失败，由主流程保留资料兜底', () => {
    for (const value of [null, [], '无法整理', {}, { unknown: '忽略' }, { bookings: [null], budget: [] }]) expect(() => parseOverview(value)).toThrow();
  });
});
