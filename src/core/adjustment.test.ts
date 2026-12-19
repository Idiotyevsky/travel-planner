import { beforeEach, describe, expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { generateTrip, resolveTripAdjustment } from './agent';
import { applyAdjustmentPatch, substantivePlanChanged } from './adjustment';
import { bookingOptionSchema, type SavedTrip, type Settings } from './types';
import { tripDates } from './validation';
import { parseSavedTrip } from './storage';
import { hotelCandidates } from './hotels';
import { BudgetController } from './budget';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false };
const completion = (value: unknown) => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] });
const signal = () => new AbortController().signal;
const chosenAction = { title: '放宽到家时间改Z284硬卧回程', instruction: '本次按明确要求不选；仅作信息备选。若用户后续放宽末班时限，可改Z284硬卧310.5元。', tradeoff: '11/22次日04:59才到南京，不满足21:00前到家' };
const intent = { operation: 'itinerary', instruction: '11月22日乘Z284硬卧回程，11月23日到南京后接驳回家，放宽原到家时限，不增加游玩和住宿。', requirements: { endDate: '2026-11-23', endTime: '09:00' }, acceptance: ['返程实际选中Z284硬卧', '往返费用改为621元', '11月22日上车、23日到家，酒店只住4晚'] };
function previousTrip(): SavedTrip {
  const trip = demoTrip();
  trip.draft = { ...trip.draft, origin: '南京', destination: '大同', travelers: 1, startDate: '2026-11-17', endDate: '2026-11-22', budget: 2000, budgetType: 'total' };
  trip.plan.days = tripDates(trip.draft).map(date => ({ ...structuredClone(trip.plan.days[0]), date }));
  trip.plan.budget = [{ category: '往返大交通', amount: 996.5, note: '估算' }, { category: '住宿', amount: 600, note: '5晚' }, { category: '餐饮', amount: 400, note: '估算' }, { category: '景区与体验', amount: 235, note: '' }, { category: '市内交通', amount: 100, note: '' }, { category: '机动预留', amount: 160, note: '' }];
  const transport = trip.plan.bookings[0];
  transport.id = 'return'; transport.title = '大同→南京回程';
  transport.options = [bookingOptionSchema.parse({ name: 'G467二等座', price: 686, selected: true, priceType: 'estimate', priceBasis: 'person' }), bookingOptionSchema.parse({ name: 'Z284硬卧', price: 310.5, selected: false, priceType: 'estimate', priceBasis: 'person' })];
  const hotel = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  hotel.options = [bookingOptionSchema.parse({ name: '大床房', price: 120, selected: true, priceType: 'estimate', priceBasis: 'room_night' })];
  trip.plan.bookings = [transport, hotel]; trip.plan.stay.nights = 5;
  trip.plan.budgetActions = [{ ...chosenAction, saving: 375.5 }];
  const budget = new BudgetController(trip.draft);
  budget.chooseLodging(trip.plan); budget.normalizeCosts(trip.plan); budget.bindLodging(trip.plan); budget.sync(trip.plan);
  return trip;
}
beforeEach(() => { request.mockReset(); });

describe('点选取舍后执行和验收调整', () => {
  it('将选中标题和取舍传入意图整理，更新冲突的原到家条件', async () => {
    const previous = previousTrip();
    request.mockResolvedValueOnce(completion(intent));
    const resolved = await resolveTripAdjustment(previous, chosenAction, settings, signal());
    expect(resolved.draft.endDate).toBe('2026-11-23'); expect(resolved.draft.endTime).toBe('09:00');
    expect(resolved.draft.budget).toBe(2000); expect(previous.draft.endDate).toBe('2026-11-22');
    const prompt = JSON.stringify(request.mock.calls[0][1]);
    expect(prompt).toContain(chosenAction.title); expect(prompt).toContain(chosenAction.tradeoff); expect(prompt).toContain('优先于旧建议');
  });
  it('到家延后后同步实际车次、总额、日期与真实住宿晚数，并持久化实际变化', async () => {
    const previous = previousTrip(), next = structuredClone(previous.plan), requirements = { ...previous.draft, ...intent.requirements };
    next.days = tripDates(requirements).map(date => ({ ...structuredClone(next.days[0]), date }));
    next.bookings[0].options[0].selected = false; next.bookings[0].options[1].selected = true;
    next.budget[0] = { category: '往返大交通', amount: 621, note: '硬卧去310.5+硬卧回310.5' }; next.stay.nights = 4;
    next.days.at(-2)!.items = [{ ...next.days[0].items[0], title: '乘Z284硬卧回南京', category: 'transport', start: '13:13', end: '23:59', cost: 310.5 }];
    next.days.at(-1)!.items = [{ ...next.days[0].items[0], title: '抵达南京并回家', category: 'transport', start: '04:59', end: '06:00', cost: 0 }];
    next.stay.segments = [{ checkIn: '2026-11-18', checkOut: '2026-11-22', city: '大同', bookingId: next.bookings[1].id, optionIndex: 0 }];
    next.bookings[1].city = '大同';
    next.days[0].items = [{ ...next.days[0].items[0], title: '乘Z283夜车赴大同', category: 'transport', start: '19:00', end: '23:59', location: '南京站→大同站', transport: 'Z283硬卧' }];
    next.days[1].items.unshift({ ...next.days[0].items[0], title: 'Z283夜车续程抵达大同', start: '00:00', end: '08:00' });
    next.days.at(-1)!.items.unshift({ ...next.days.at(-2)!.items[0], title: 'Z284列车续程', start: '00:00', end: '04:59' });
    previous.draft.travelResearch=[{city:'大同',place:'云冈石窟',topic:'route',kind:'评论',stance:'提醒',excerpt:'云冈石窟午后排队较长',url:'https://www.xiaohongshu.com/explore/123456789012'}];
    request.mockResolvedValueOnce(completion({...intent,requirements:{...intent.requirements,travelResearch:[]}})).mockResolvedValueOnce(completion(next)).mockResolvedValueOnce(completion({ applied: true, issues: [] }));
    const result = await generateTrip(previous.draft, settings, signal(), () => {}, previous, chosenAction);
    expect(result.draft.travelResearch).toEqual(previous.draft.travelResearch);
    expect(parseSavedTrip(JSON.parse(JSON.stringify(result))).draft.travelResearch).toEqual(previous.draft.travelResearch);
    expect(JSON.stringify(request.mock.calls[1][1])).toContain('云冈石窟午后排队较长');
    expect(JSON.stringify(request.mock.calls[1][1])).not.toContain('xiaohongshu.com/explore');
    expect(result.draft.endDate).toBe('2026-11-23'); expect(result.plan.days).toHaveLength(7);
    expect(result.plan.bookings[0].options.find(option => option.selected)?.name).toBe('Z284硬卧');
    expect(result.plan.budget.find(row => row.category === '往返大交通')?.amount).toBe(621);
    expect(result.plan.budget.find(row => row.category === '住宿')?.amount).toBe(480);
    expect(result.plan.budgetStrategy?.nights).toBe(4);
    expect(hotelCandidates(result).find(candidate => candidate.option.selected)?.total).toBe(480);
    expect(result.lastAdjustment?.status).toBe('applied'); expect(result.lastAdjustment?.changes.join(' ')).toContain('Z284硬卧');
    expect(result.plan.budgetActions.some(action => action.title === chosenAction.title)).toBe(false);
    expect(parseSavedTrip(result).lastAdjustment).toEqual(result.lastAdjustment);
    expect(JSON.stringify(request.mock.calls[1][1])).toContain('已经被用户放宽');
    if (process.env.SHITU_QA_FIXTURE === '1') {
      const { writeFile } = await import('node:fs/promises');
      await writeFile('artifacts/adjustment-qa-example.json', JSON.stringify({ ...result, id: 'qa-adjustment-z284-example', kind: 'demo', plan: { ...result.plan, title: '调整结果演示 · Z284（测试数据）' } }, null, 2));
    }
  });
  it('结果只是重复旧方案时，尝试一次修正后明确显示未落实', async () => {
    const previous = previousTrip();
    request.mockResolvedValueOnce(completion({ ...intent, requirements: {} })).mockResolvedValueOnce(completion(previous.plan)).mockResolvedValueOnce(completion({ applied: false, issues: ['实际选中仍是G467，费用996.5元没有更新'] })).mockResolvedValueOnce(completion({})).mockResolvedValueOnce(completion({ applied: false, issues: ['实际选中仍是G467'] }));
    const result = await generateTrip(previous.draft, settings, signal(), () => {}, previous, chosenAction);
    expect(result.lastAdjustment?.status).toBe('unchanged');
    expect(result.lastAdjustment?.issues.join(' ')).toContain('G467');
    expect(request).toHaveBeenCalledTimes(5);
    expect(result.checks.some(check => check.message.includes('本次调整待完成'))).toBe(true);
  });
  it('修正阶段只替换受影响记录，同时保留已订项目', () => {
    const previous = previousTrip(), locked = structuredClone(previous.plan.bookings[0]);
    const next = applyAdjustmentPatch(previous.plan, { bookings: [{ ...locked, title: '错误替换已订交通' }], removeBookingIds: [locked.id], budget: [{ category: '餐饮', amount: 350, note: '减少可选消费' }] }, [locked.id]);
    expect(next.bookings.find(booking => booking.id === locked.id)).toEqual(locked);
    expect(next.days).toEqual(previous.plan.days);
    expect(next.budget.find(row => row.category === '往返大交通')?.amount).toBe(996.5);
    expect(next.budget.find(row => row.category === '餐饮')?.amount).toBe(350);
    expect(previous.plan.budget.find(row => row.category === '餐饮')?.amount).toBe(400);
  });
  it('验收发现仍选旧票种时，执行补丁并重新核对金额与选项', async () => {
    const previous = previousTrip(), booking = structuredClone(previous.plan.bookings[0]);
    booking.options = [bookingOptionSchema.parse({ name: '悬空寺入园及登临', price: 115, selected: true, priceType: 'estimate', priceBasis: 'person' })];
    booking.title = '悬空寺门票'; booking.category = 'ticket'; previous.plan.bookings[0] = booking;
    const revised = structuredClone(booking); revised.options[0] = bookingOptionSchema.parse({ ...revised.options[0], name: '悬空寺入园票', price: 15 });
    request.mockResolvedValueOnce(completion({ operation: 'itinerary', instruction: '放弃登临，仅保留入园', requirements: {}, acceptance: ['采用15元入园票，费用减少100元'] })).mockResolvedValueOnce(completion(previous.plan)).mockResolvedValueOnce(completion({ applied: false, issues: ['仍采用115元票种，费用未减少'] })).mockResolvedValueOnce(completion({ bookings: [revised], budget: [{ category: '景区与体验', amount: 135, note: '入园15+云冈100+摆渡20，估算' }] })).mockResolvedValueOnce(completion({ applied: true, issues: [] }));
    const result = await generateTrip(previous.draft, settings, signal(), () => {}, previous, '放弃登临，仅保留入园');
    expect(result.lastAdjustment?.status).toBe('applied');
    expect(result.plan.bookings.find(item => item.id === booking.id)?.options[0].price).toBe(15);
    expect(result.plan.budget.find(row => row.category === '景区与体验')?.amount).toBe(135);
    expect(result.lastAdjustment!.beforeTotal - result.lastAdjustment!.afterTotal).toBe(100);
    expect(request).toHaveBeenCalledTimes(5);
  });
  it('改写建议、摘要和证据编号不能作为落实依据', () => {
    const previous = previousTrip(), next = structuredClone(previous.plan);
    next.summary = '已完成调整'; next.budgetActions = []; next.days[0].items[0].sourceIds = ['S99'];
    expect(substantivePlanChanged(previous, previous.draft, next)).toBe(false);
  });
  it('新字段为空及属性顺序变化不算已调整，住宿预期实际修改会被记录', () => {
    const previous = previousTrip(); delete previous.draft.hotelNightlyBudget;
    const draft = { hotelNightlyBudget: null, ...previous.draft };
    expect(substantivePlanChanged(previous, draft, previous.plan)).toBe(false);
    expect(substantivePlanChanged(previous, { ...draft, hotelNightlyBudget: 300 }, previous.plan)).toBe(true);
  });
  it('意图整理失败时保留原方案，不进入新的规划调用', async () => {
    const previous = previousTrip(), before = JSON.stringify(previous);
    request.mockResolvedValueOnce(completion({ operation: 'itinerary', instruction: '不完整' }));
    await expect(generateTrip(previous.draft, settings, signal(), () => {}, previous, chosenAction)).rejects.toThrow();
    expect(JSON.stringify(previous)).toBe(before); expect(request).toHaveBeenCalledTimes(1);
  });
  it('重规划连接失败时保留原有费用和每日安排，不用空白方案覆盖', async () => {
    const previous = previousTrip();
    request.mockRejectedValue(new Error('连接失败')).mockResolvedValueOnce(completion({ ...intent, requirements: {} }));
    const result = await generateTrip(previous.draft, settings, signal(), () => {}, previous, chosenAction);
    expect(result.plan.budget).toEqual(previous.plan.budget);
    expect(result.plan.days).toEqual(previous.plan.days);
    expect(result.lastAdjustment?.status).toBe('unchanged');
  });
});
