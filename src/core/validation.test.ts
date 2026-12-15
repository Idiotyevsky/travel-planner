import { describe, expect, it } from 'vitest';
import { demoTrip } from './demo';
import { checkPlan, dateNumber, draftErrors, estimatedTotal, parseJson, parsePlan, safeUrl, timeMinutes, totalBudget, tripDates } from './validation';
import { parseSavedTrip } from './storage';
import { tripMarkdown } from './export';

describe('旅行约束与预算', () => {
  it('床位房预算校验按人数和晚数计算，导出保留数值、口径而不被登录提示覆盖', () => {
    const trip = demoTrip(); trip.draft.travelers = 3; trip.draft.roomCount = 1; trip.draft.hotelNightlyBudget = 50; trip.plan.stay.nights = 2;
    const hotel = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
    const option = hotel.options[0]; Object.assign(option, { name: '独立床位', price: 40, priceBasis: 'bed_night', priceType: 'estimate', priceText: '登录看低价' });
    expect(checkPlan(trip.plan, trip.draft).some(check => check.message.includes('全程住宿差额 ¥140'))).toBe(true);
    const text = tripMarkdown(trip);
    expect(text).toContain('¥40/人/晚（床位）（规划估算）'); expect(text).toContain('全部同行人住宿预计 ¥240'); expect(text).toContain('页面价格说明：登录看低价');
  });
  it('恢复的历史行程若有时间冲突，会显示待检查状态并保留原安排', () => {
    const trip = demoTrip(); trip.status = 'complete';
    trip.plan.days[0].items[1].start = trip.plan.days[0].items[0].start;
    const restored = parseSavedTrip(trip);
    expect(restored.status).toBe('needs_review'); expect(restored.checks.some(check => check.message.includes('时间重叠'))).toBe(true);
    expect(restored.plan.days[0].items[1].start).toBe(trip.plan.days[0].items[1].start);
  });
  it('包含首尾日期，正确跨月跨年', () => {
    expect(tripDates({ startDate: '2026-12-31', endDate: '2027-01-02' })).toEqual(['2026-12-31', '2027-01-01', '2027-01-02']);
  });
  it('拒绝不存在的日期和超出14天的范围', () => {
    expect(Number.isNaN(dateNumber('2026-02-29'))).toBe(true);
    expect(tripDates({ startDate: '2026-01-01', endDate: '2026-01-15' })).toEqual([]);
    expect(tripDates({ startDate: '2026-01-02', endDate: '2026-01-01' })).toEqual([]);
  });
  it('严格校验24小时时间', () => {
    expect(timeMinutes('23:59')).toBe(1439);
    expect(Number.isNaN(timeMinutes('24:00'))).toBe(true);
    expect(Number.isNaN(timeMinutes('9:00'))).toBe(true);
  });
  it('区分人均预算与所有人总预算', () => {
    const { draft } = demoTrip();
    expect(totalBudget({ ...draft, budget: 1200, travelers: 3, budgetType: 'person' })).toBe(3600);
    expect(totalBudget({ ...draft, budget: 1200, travelers: 3, budgetType: 'total' })).toBe(1200);
  });
  it('住宿预期预算可留空，非法金额有明确提示，不叠加旅行总预算', () => {
    const { draft } = demoTrip();
    for (const hotelNightlyBudget of [undefined, null, 300, 199.5]) {
      expect(draftErrors({ ...draft, hotelNightlyBudget })).toEqual([]);
      expect(totalBudget({ ...draft, hotelNightlyBudget })).toBe(totalBudget(draft));
    }
    for (const hotelNightlyBudget of [0, -1, NaN, Infinity, 10000001]) expect(draftErrors({ ...draft, hotelNightlyBudget }).join()).toContain('住宿预期预算');
  });
  it('当天往返时拒绝结束早于出发', () => {
    const { draft } = demoTrip();
    expect(draftErrors({ ...draft, endDate: draft.startDate, startTime: '18:00', endTime: '09:00' }).join()).toContain('返回时间');
  });
  it('示例覆盖完整日期且不超预算', () => {
    const { draft, plan } = demoTrip();
    expect(checkPlan(plan, draft).filter(item => item.severity === 'error')).toEqual([]);
  });
  it('总额未超支但已选住宿含附加费超预期时仍提示，未知报价不宣称满足', () => {
    const { draft, plan } = demoTrip(); draft.hotelNightlyBudget = 100;
    const hotel = plan.bookings.find(booking => booking.category === 'hotel')!;
    hotel.options.forEach(option => { option.selected = false; });
    const option = hotel.options[0]; option.selected = true; option.price = 90; option.priceBasis = 'room_night'; option.priceType = 'estimate';
    option.extras = [{ label: '必付附加费', unitPrice: 30, quantity: 2 }];
    expect(checkPlan(plan, draft).map(item => item.message).join()).toContain('超出住宿预期');
    option.price = null;
    expect(checkPlan(plan, draft).map(item => item.message).join()).toContain('暂无法判断是否满足住宿预期');
  });
  it('已知全程或人均住宿报价也按间晚数折算，与酒店比较口径相同', () => {
    const { draft, plan } = demoTrip(); draft.hotelNightlyBudget = 300; plan.stay.nights = 2;
    const hotel = plan.bookings.find(booking => booking.category === 'hotel')!;
    hotel.options.forEach(option => { option.selected = false; });
    const option = hotel.options[0]; option.selected = true; option.price = 600; option.priceBasis = 'total'; option.priceType = 'estimate'; option.extras = [];
    expect(checkPlan(plan, draft).some(item => item.message.includes('住宿预期'))).toBe(false);
    option.priceBasis = 'person'; option.price = 350;
    expect(checkPlan(plan, draft).map(item => item.message).join()).toContain('折合 ¥350/间/晚');
    option.priceBasis = 'unknown';
    expect(checkPlan(plan, draft).map(item => item.message).join()).toContain('暂无法判断是否满足住宿预期');
  });
  it('折算每晚价的四舍五入不能掩盖全程住宿多出的一分钱', () => {
    const { draft, plan } = demoTrip(); draft.roomCount = 2; draft.hotelNightlyBudget = 100; plan.stay.nights = 2;
    const hotel = plan.bookings.find(booking => booking.category === 'hotel')!;
    hotel.options.forEach(option => { option.selected = false; });
    const option = hotel.options[0]; option.selected = true; option.price = 99.99; option.priceBasis = 'room_night'; option.priceType = 'estimate';
    option.extras = [{ label: '附加费', unitPrice: .05, quantity: 1 }];
    expect(checkPlan(plan, draft).map(item => item.message).join()).toContain('全程住宿差额 ¥0.01');
  });
  it('发现漏日与时间重叠', () => {
    const { draft, plan } = demoTrip();
    plan.days[0].items[1].start = '10:30';
    plan.days.pop();
    const messages = checkPlan(plan, draft).map(item => item.message).join();
    expect(messages).toContain('时间重叠'); expect(messages).toContain('完整覆盖');
  });
  it('发现首日过早、末日过晚以及超支', () => {
    const { draft, plan } = demoTrip();
    plan.days[0].items[0].start = '08:00';
    plan.days[2].items.at(-1)!.end = '23:00';
    plan.budget[0].amount = 99999;
    const messages = checkPlan(plan, draft).map(item => item.message).join();
    expect(messages).toContain('早于'); expect(messages).toContain('超过最晚'); expect(messages).toContain('目标预算');
  });
});

describe('模型返回值、导入与导出', () => {
  it('一个待定晚数的未知单价不清空酒店、门票、车次或已知费用，也不当作免费', () => {
    const trip = demoTrip(), raw = JSON.parse(JSON.stringify(trip.plan));
    raw.budget = [{ category: '住宿', amount: null, note: '部分日期未核价', items: [{ label: '已知三晚', unitPrice: 78, quantity: 3 }, { label: '待定一晚', unitPrice: null, quantity: 1 }] }];
    const parsed = parsePlan(JSON.stringify(raw), new Set());
    expect(parsed.bookings).toHaveLength(trip.plan.bookings.length);
    expect(parsed.budget[0]).toMatchObject({ amount: null, incomplete: true, items: [{ label: '已知三晚', unitPrice: 78, quantity: 3 }], unpricedItems: [{ label: '待定一晚', quantity: 1 }] });
    expect(estimatedTotal(parsed)).toBe(234);
    expect(checkPlan(parsed, trip.draft).some(check => check.message.includes('费用缺少估算依据'))).toBe(true);
    const stored = parseSavedTrip({ ...trip, plan: parsed });
    expect(stored.plan.budget[0]).toEqual(parsed.budget[0]);
    expect(tripMarkdown(stored)).toContain('¥234 + 缺少估算');
    expect(tripMarkdown(stored)).toContain('待定一晚');
  });
  it('仅查到去程明细时保留已知小计，不宣称往返费用已齐全', () => {
    const trip = demoTrip(), raw = JSON.parse(JSON.stringify(trip.plan));
    raw.budget = [{ category: '往返大交通', amount: null, note: '返程未定', items: [{ label: '去程', unitPrice: 310.5, quantity: 1 }] }];
    const parsed = parsePlan(JSON.stringify(raw), new Set());
    expect(parsed.budget[0].amount).toBeNull(); expect(estimatedTotal(parsed)).toBe(310.5);
  });
  it('住宿预期随备份和文档保留，缺少新字段的旧行程仍可导入', () => {
    const trip = demoTrip(); trip.draft.hotelNightlyBudget = 299.5;
    const restored = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
    expect(restored.draft.hotelNightlyBudget).toBe(299.5);
    expect(tripMarkdown(restored)).toContain('¥299.5/间/晚（包含在旅行总预算内）');
    delete trip.draft.hotelNightlyBudget;
    expect(() => parseSavedTrip(JSON.parse(JSON.stringify(trip)))).not.toThrow();
    expect(tripMarkdown(trip)).toContain('按总预算自动安排');
  });
  it('修复真实联调中出现的提前闭合根对象，不丢失酒店与预算字段', () => {
    expect(parseJson('{"title":"旅行","budget":[{"amount":80}]},"bookings":[{"id":"hotel"}],"stay":{"area":"城区"},"tips":[]}')).toEqual({ title: '旅行', budget: [{ amount: 80 }], bookings: [{ id: 'hotel' }], stay: { area: '城区' }, tips: [] });
  });
  it('移除伪造来源和可执行链接，保留可靠链接', () => {
    const { plan } = demoTrip();
    plan.days[0].items[0].sourceIds = ['S1', 'made-up'];
    plan.bookings[0].url = 'javascript:alert(1)';
    const parsed = parsePlan(`\`\`\`json\n${JSON.stringify(plan)}\n\`\`\``, new Set(['S1']));
    expect(parsed.days[0].items[0].sourceIds).toEqual(['S1']);
    expect(parsed.bookings[0].url).toBe('');
    expect(safeUrl('https://www.12306.cn/')).toBe('https://www.12306.cn/');
    expect(safeUrl('https://secret@example.com/')).toBeUndefined();
  });
  it('拒绝字段不完整、负费用和错误分类的行程', () => {
    expect(() => parsePlan('{"title":"test"}', new Set())).toThrow();
    const { plan } = demoTrip(); plan.budget[0].amount = -1;
    expect(() => parsePlan(JSON.stringify(plan), new Set())).toThrow();
  });
  it('导入时重新校验并去除无效预订状态', () => {
    const trip = demoTrip(); trip.bookedIds = ['demo-train', 'unknown', 'demo-train'];
    trip.packedItems = [trip.plan.packing[0], '已被调整移除的物品', trip.plan.packing[0]];
    const parsed = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
    expect(parsed.bookedIds).toEqual(['demo-train']);
    expect(parsed.packedItems).toEqual([trip.plan.packing[0]]);
    expect(tripMarkdown(parsed)).toContain(`- [x] ${trip.plan.packing[0]}`);
    expect(parsed.checks.some(check => check.severity === 'info')).toBe(true);
    expect(() => parseSavedTrip({ id: 'corrupt' })).toThrow('备份格式');
  });
  it('恢复误放在最后一家酒店内的方案字段，不丢弃已有候选或猜测字段值', () => {
    const raw = '{"title":"北京两日","bookings":[{"id":"hotel","stay":{"area":"前门","nightlyBudget":null},"packing":["身份证"],"tips":["携程房价待核"]}]}';
    expect(parseJson(raw)).toEqual({ title: '北京两日', bookings: [{ id: 'hotel' }], stay: { area: '前门', nightlyBudget: null }, packing: ['身份证'], tips: ['携程房价待核'] });
    const ambiguous = { title: '北京两日', bookings: [{ stay: { area: '甲' } }, { stay: { area: '乙' } }] };
    expect(parseJson(JSON.stringify(ambiguous))).toEqual(ambiguous);
  });
  it('导出覆盖行程、预订、衣物、预算与来源状态', () => {
    const markdown = tripMarkdown(demoTrip());
    for (const text of ['示例方案', '费用预算', '预订清单', '行李清单', '信息来源', '无实时查询来源']) expect(markdown).toContain(text);
  });
});
