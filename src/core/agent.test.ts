import { beforeEach, describe, expect, it, vi } from 'vitest';
import { missingRequiredPlaces, routePriorities } from './plan-consistency';
import { demoTrip } from './demo';
import { extractRequirements, generateTrip, resolveTripAdjustment, verifyBookingEvidence } from './agent';
import { planSchema, type Settings, type Source } from './types';
import { ResearchSession } from './research';
import { BudgetController } from './budget';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: false };
const completion = (content: unknown) => ({ choices: [{ finish_reason: 'stop', message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] });
beforeEach(() => { request.mockReset(); });

it('普通行程调整不能由模型移除饮食硬约束', async () => {
  const trip = demoTrip();
  trip.draft.dietRestrictions = { allergens: '花生' };
  request.mockResolvedValueOnce(completion({ operation: 'itinerary', instruction: '调整游览时间', requirements: { dietRestrictions: {} }, acceptance: ['稍晚出发'] }));
  await expect(resolveTripAdjustment(trip, '想晚一点出发', settings, new AbortController().signal)).rejects.toThrow('请先在旅行需求中确认修改');
  expect(trip.draft.dietRestrictions).toEqual({ allergens: '花生' });
});

it('普通行程调整不能由模型放宽已确认的行动需求', async () => {
  const trip = demoTrip();
  trip.draft.mobility = { stepFree: true, maxWalkingMeters: 300 };
  request.mockResolvedValueOnce(completion({ operation: 'itinerary', instruction: '调整游览时间', requirements: { mobility: { maxWalkingMeters: 700 } }, acceptance: ['稍晚出发'] }));
  await expect(resolveTripAdjustment(trip, '想晚一点出发', settings, new AbortController().signal)).rejects.toThrow('步行或无台阶通行');
  expect(trip.draft.mobility).toEqual({ stepFree: true, maxWalkingMeters: 300 });
});

describe('旅行 Agent 结果保留与实际工具调度', () => {
  it('交付前发现只在主题中提到的必去地点，会用一次有界修正落实到实际活动', async () => {
    const fixture = demoTrip(); fixture.draft.mustVisit = '灵隐寺'; fixture.plan.days[0].theme = '灵隐寺一日';
    request.mockResolvedValueOnce(completion(fixture.plan)).mockImplementationOnce(async (_, payload) => {
      expect(JSON.stringify(payload.messages)).toContain('必去地点尚未落实');
      const day = structuredClone(fixture.plan.days[1]); day.items.find(item => item.category === 'sight')!.location = '灵隐寺'; day.items.find(item => item.category === 'sight')!.title = '参观灵隐寺';
      return completion({ days: [day] });
    });
    const trip = await generateTrip(fixture.draft, settings, new AbortController().signal, () => {});
    expect(request).toHaveBeenCalledTimes(2);
    expect(trip.plan.days.some(day => day.items.some(item => item.category === 'sight' && item.location === '灵隐寺'))).toBe(true);
    expect(trip.checks.some(check => check.message.includes('必去地点尚未落实'))).toBe(false);
  });
  it('抵达日不可用时跨日补回两个必去，保留第一次修正的成果', async () => {
    const {draft,plan} = demoTrip();
    const must = ['成都杜甫草堂博物馆','四川博物院'];
    draft.mustVisit = must.join('、');
    draft.notes = ['有空想去（顺路优先，时间不足可省略）：熊猫基地','【已确认初稿】',
      draft.startDate+' 成都 '+must.join(' → '),'【/路线初稿】'].join('\n');
    expect(routePriorities(draft)).toMatchObject({optional:['熊猫基地'],preferredDays:[{must}]});
    request.mockResolvedValueOnce(completion(plan));
    for (const [index,name] of must.entries()) {
      const day = structuredClone(plan.days[index + 1]);
      const sight = day.items.find(i=>i.category==='sight')!;
      sight.location = name;
      sight.title = '参观'+name;
      request.mockResolvedValueOnce(completion({days:[day]}));
    }
    const trip = await generateTrip(draft,settings,new AbortController().signal,()=>{});
    expect(missingRequiredPlaces(trip.plan,draft)).toEqual([]);
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('不能用两个新必去换掉已安排的必去，即使错误总数下降', async () => {
    const {draft,plan} = demoTrip();
    draft.mustVisit = '甲公园、乙公园、丙公园';
    plan.days[0].items.find(i=>i.category==='sight')!.location = '甲公园';
    const revised = structuredClone(plan.days);
    revised[0].items.find(i=>i.category==='sight')!.location = '乙公园';
    revised[1].items.find(i=>i.category==='sight')!.location = '丙公园';
    request.mockResolvedValueOnce(completion(plan)).mockResolvedValueOnce(completion({days:revised}));
    const trip = await generateTrip(draft,settings,new AbortController().signal,()=>{});
    expect(missingRequiredPlaces(trip.plan,draft)).toEqual(['乙公园','丙公园']);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('主规划 Agent 也能按已观察地点查询附近服务，不能编造坐标', async () => {
    const session = new ResearchSession({ ...settings, hasAmapKey: true }, new AbortController().signal, () => {});
    const missing = await session.execute('find_nearby', { placeId: 'invented', keywords: '餐饮' }) as { failed?: boolean };
    expect(missing.failed).toBe(true); expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({ pois: [{ id: 'entrance', name: '测试景区入口', location: '113.15,40.1', cityname: '大同市' }] });
    await session.execute('find_places', { keywords: '测试景区入口', city: '大同' });
    request.mockResolvedValueOnce({ pois: [{ id: 'food', name: '测试服务区餐厅', location: '113.151,40.1' }] });
    const result = await session.execute('find_nearby', { placeId: 'entrance', keywords: '餐饮' }) as { sourceId?: string };
    expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual(['amap_nearby', { keywords: '餐饮', location: '113.15,40.1' }]);
    expect(result.sourceId).toBeDefined(); expect(session.sources.at(-1)?.places?.[0].name).toBe('测试服务区餐厅');
  });
  it('预算工具由程序计算单价乘数量，不使用模型自报的错误合计', async () => {
    const session = new ResearchSession(settings, new AbortController().signal, () => {}, new BudgetController(demoTrip().draft));
    const result = await session.execute('evaluate_budget', { category: 'tickets', label: '门票组合', items: [{ label: '大门票', unitPrice: 40, quantity: 2 }, { label: '专馆', unitPrice: 10, quantity: 4 }, { label: '公园', unitPrice: 2, quantity: 2 }], amount: 152, commit: true }) as { computedTotal: number; accepted: boolean };
    expect(result.computedTotal).toBe(124); expect(result.accepted).toBe(true); expect(request).not.toHaveBeenCalled();
  });
  it('自由填写保留未提及的字段', async () => {
    const { draft } = demoTrip(); request.mockResolvedValueOnce(completion({ destination: '成都' }));
    const result = await extractRequirements('改去成都', draft, settings, new AbortController().signal);
    expect(result.destination).toBe('成都'); expect(result.budget).toBe(draft.budget);
  });
  it('住宿每晚预期单独提取，后续未提及则保留，可明确清空，不改全程预算', async () => {
    const { draft } = demoTrip();
    request.mockResolvedValueOnce(completion({ hotelNightlyBudget: 300 }));
    const withBudget = await extractRequirements('酒店每间每晚控制在300元', draft, settings, new AbortController().signal);
    expect(withBudget.hotelNightlyBudget).toBe(300); expect(withBudget.budget).toBe(draft.budget);
    expect(withBudget.budgetType).toBe(draft.budgetType);
    expect(JSON.stringify(request.mock.calls[0][1])).toContain('不修改budget或budgetType');
    request.mockResolvedValueOnce(completion({ destination: '成都' }));
    const retained = await extractRequirements('改去成都', withBudget, settings, new AbortController().signal);
    expect(retained.hotelNightlyBudget).toBe(300);
    request.mockResolvedValueOnce(completion({ hotelNightlyBudget: null }));
    const cleared = await extractRequirements('取消单独的住宿预算，自动安排', retained, settings, new AbortController().signal);
    expect(cleared.hotelNightlyBudget).toBeNull(); expect(cleared.budget).toBe(draft.budget);
  });
  it('超过目标预算仍返回完整方案，差额作为提示', async () => {
    const { draft, plan } = demoTrip(); plan.budget[0].amount = 99999;
    request.mockResolvedValueOnce(completion(plan));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    expect(trip.plan.days).toHaveLength(3); expect(trip.plan.budget[0].amount).toBe(99999);
    expect(trip.checks.find(check => check.message.includes('高 ¥'))?.severity).toBe('warning');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('时间冲突也保留并明确指出，不再拒绝交付', async () => {
    const { draft, plan } = demoTrip(); plan.days[0].items[0].start = '08:00';
    request.mockResolvedValueOnce(completion(plan));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    expect(trip.plan.days).toHaveLength(3); expect(trip.checks.some(check => check.message.includes('早于'))).toBe(true);
  });
  it('模型格式失败时保留原始内容、未知预算与部分结果', async () => {
    const { draft } = demoTrip(); request.mockResolvedValue(completion('网页调查已经完成，但本次 JSON 整理中断'));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    expect(trip.status).toBe('research_only'); expect(trip.rawResponse).toContain('整理中断');
    expect(trip.plan.days).toHaveLength(3); expect(trip.plan.budget[0].amount).toBeNull();
  });
  it('方案少了行李或提示字段时保留已知预算和酒店，不把整份总览丢弃', async () => {
    const { draft, plan } = demoTrip();
    const { days, packing: _packing, tips: _tips, stay: _stay, ...metadata } = plan;
    request.mockResolvedValueOnce(completion(metadata)).mockResolvedValueOnce(completion({ days: days.slice(0, 2) })).mockResolvedValueOnce(completion({ days: days.slice(2) }));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    expect(trip.plan.budget.some(row => row.amount !== null)).toBe(true);
    expect(trip.plan.bookings.filter(booking => booking.category === 'hotel')).toHaveLength(3);
    expect(trip.plan.days[0].theme).toBe(plan.days[0].theme);
    expect(trip.plan.packing).toEqual([]);
  });
  it('总览只有一个待定房费单价为null时，仍将具体候选传给每日编排并完整保留', async () => {
    const { draft, plan } = demoTrip();
    const { days, ...metadata } = JSON.parse(JSON.stringify(plan));
    metadata.budget.push({ category: '待定接驳', amount: null, note: '实际报价未取得', items: [{ label: '已知段', unitPrice: 10, quantity: 1 }, { label: '未查明段', unitPrice: null, quantity: 1 }] });
    request.mockResolvedValueOnce(completion(metadata)).mockResolvedValueOnce(completion({ days: days.slice(0, 2) })).mockResolvedValueOnce(completion({ days: days.slice(2) }));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    expect(trip.plan.bookings).toHaveLength(plan.bookings.length);
    expect(trip.plan.bookings.some(booking => booking.category === 'transport')).toBe(true);
    expect(trip.plan.bookings.filter(booking => booking.category === 'hotel')).toHaveLength(3);
    expect(trip.plan.budget.find(row => row.category === '待定接驳')).toMatchObject({ amount: null, incomplete: true, unpricedItems: [{ label: '未查明段', quantity: 1 }] });
    expect(trip.checks.some(check => check.message.includes('方案总览待完善'))).toBe(false);
    expect(JSON.stringify(request.mock.calls[1][1])).toContain(metadata.bookings[0].title);
    expect(JSON.stringify(request.mock.calls[1][1])).toContain('unpricedItems');
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('分批编排每日行程，某批失败时保留其他日期', async () => {
    const { draft, plan } = demoTrip(); const { days, ...metadata } = plan;
    request.mockResolvedValueOnce(completion(metadata)).mockResolvedValueOnce(completion({ days: days.slice(0, 2) })).mockRejectedValueOnce(new Error('网络中断'));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    expect(trip.plan.days[0].theme).toBe(days[0].theme); expect(trip.plan.days[2].theme).toBe('当天行程待完善');
  });
  it('在每日编排请求前选定预算内酒店，最终房费和住宿使用同一候选', async () => {
    const { draft, plan } = demoTrip();
    const base = { priority: 'medium', category: 'hotel', strategy: '', when: '', channel: '', url: '', alternative: '' };
    const options = (price: number) => [{ name: '大床房', price, priceBasis: 'room_night', priceType: 'estimate' }];
    const { days, ...metadata } = planSchema.parse({ ...plan, bookings: [{ ...base, id: 'expensive', title: '昂贵酒店', options: options(3000) }, { ...base, id: 'affordable', title: '预算内酒店', options: options(150) }] });
    metadata.bookings[1].options[0].selected = true;
    request.mockResolvedValueOnce(completion(metadata)).mockResolvedValueOnce(completion({ days: days.slice(0, 2) })).mockResolvedValueOnce(completion({ days: days.slice(2) }));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    const dailyPrompt = JSON.stringify(request.mock.calls[1][1]);
    expect(dailyPrompt).toContain('预算内酒店'); expect(dailyPrompt).toContain('selected');
    expect(trip.plan.bookings.find(booking => booking.id === 'affordable')?.options[0].selected).toBe(true);
    expect(trip.plan.budget.find(row => /住宿|酒店/.test(row.category))?.amount).toBe(300);
    expect(trip.plan.days.flatMap(day => day.items).filter(item => item.category === 'hotel').every(item => item.location === '预算内酒店')).toBe(true);
  });
  it('餐饮接驳完整计入账本，超支反馈并保留提案，不由程序擅自降级住宿', async () => {
    const { draft, plan } = demoTrip(); draft.budget = 1000; draft.budgetType = 'total'; draft.travelers = 1; draft.roomCount = 1;
    const { days, ...metadata } = structuredClone(plan);
    metadata.stay.nights = 2;
    const base = metadata.bookings.find(booking => booking.category === 'hotel')!;
    metadata.bookings = [
      { ...structuredClone(base), id: 'preferred', title: '较贵的原选酒店', options: [{ ...base.options[0], name: '房间', price: 100, priceBasis: 'room_night', priceType: 'estimate', selected: true }] },
      { ...structuredClone(base), id: 'economy', title: '全程预算内酒店', options: [{ ...base.options[0], name: '房间', price: 50, priceBasis: 'room_night', priceType: 'estimate', selected: false }] },
    ];
    metadata.budget = [
      { category: '往返大交通', amount: 400, note: '参考价' },
      { category: '餐饮', amount: null, note: '三天餐费估算', unpricedItems: [{ label: '餐费100元/天估算', quantity: 3 }] },
      { category: '市内交通', amount: null, note: '全程按100元估算', unpricedItems: [{ label: '接驳100元估算', quantity: 1 }] },
    ];
    request.mockResolvedValueOnce(completion(metadata)).mockResolvedValueOnce(completion({ days: days.slice(0, 2) })).mockResolvedValueOnce(completion({ days: days.slice(2) }));
    const trip = await generateTrip(draft, settings, new AbortController().signal, () => {});
    expect(trip.plan.bookings.find(booking => booking.id === 'preferred')?.options[0].selected).toBe(true);
    expect(trip.plan.budgetStrategy?.allocations.find(item => item.category === 'food')?.selected).toBe(300);
    expect(trip.plan.budgetStrategy?.allocations.find(item => item.category === 'local')?.selected).toBe(100);
    expect(trip.plan.budget.reduce((sum, row) => sum + (row.amount || 0), 0)).toBe(1080);
    expect(trip.checks.some(check => check.message.includes('高 ¥80'))).toBe(true);
    const dailyPrompt = JSON.stringify(request.mock.calls[1][1]);
    expect(dailyPrompt).toContain('全程预算内酒店'); expect(dailyPrompt).toContain('quoteChecks');
  });
  it('重新规划时恢复模型遗漏的已预订项目', async () => {
    const previous = demoTrip(); previous.bookedIds = ['demo-train'];
    const next = structuredClone(previous.plan); next.bookings = next.bookings.filter(item => item.id !== 'demo-train');
    next.budget[2].amount = 700;
    request.mockResolvedValueOnce(completion({ operation: 'itinerary', instruction: '减少可选费用并保留已订交通', requirements: {}, acceptance: ['保留已订交通'] })).mockResolvedValueOnce(completion(next)).mockResolvedValueOnce(completion({ applied: true, issues: [] }));
    const trip = await generateTrip(previous.draft, settings, new AbortController().signal, () => {}, previous, '省钱');
    expect(trip.bookedIds).toEqual(['demo-train']); expect(trip.plan.bookings.some(item => item.id === 'demo-train')).toBe(true);
  });
  it('真正执行模型发出的 open_page，并把正文与页面链接回传模型', async () => {
    const { draft, plan } = demoTrip();
    request.mockImplementation(async (operation: string, payload: { messages?: { role: string }[]; query?: string } = {}) => {
      if (operation === 'search') return { provider: '测试搜索', results: [{ title: '景区官方票务', url: 'https://example.com/tickets', summary: '点击查看详情' }] };
      if (operation === 'read_page') return { title: '官方票务详情', url: 'https://example.com/tickets', content: '成人门票80元，需实名预约。退款条件请查看购买页。', links: [{ text: '立即预约', url: 'https://example.com/book' }], engine: '测试浏览器', blocked: false };
      if (payload.messages?.some(message => message.role === 'tool')) return completion('已读到成人门票80元及实名预约要求。');
      if (payload.messages?.some(message => message.role === 'user') && JSON.stringify(payload).includes('请实际调用网页工具')) return { choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'open-1', type: 'function', function: { name: 'open_page', arguments: '{"url":"https://example.com/tickets"}' } }] } }] };
      return completion(plan);
    });
    const trip = await generateTrip(draft, { ...settings, searchEnabled: true }, new AbortController().signal, () => {});
    expect(request.mock.calls.some(call => call[0] === 'read_page')).toBe(true);
    expect(trip.sources.some(source => source.state === 'read' && source.content?.includes('成人门票80元'))).toBe(true);
    expect(trip.research?.some(event => event.tool === 'open_page' && event.initiatedBy === 'agent' && event.status === 'success')).toBe(true);
  });
  it('搜索线索不标记为已读，受限网页也不冒充读取成功', async () => {
    const session = new ResearchSession({ ...settings, searchEnabled: true }, new AbortController().signal, () => {});
    request.mockResolvedValueOnce({ results: [{ title: '某酒店', url: 'https://hotels.ctrip.com/hotels/12345.html' }] });
    await session.execute('web_search', { query: '酒店', topic: 'hotel' });
    expect(session.sources[0].state).toBe('discovered');
    request.mockResolvedValueOnce({ title: '访问验证', content: '请完成人机验证', blocked: true, links: [] });
    await session.execute('open_page', { url: 'https://hotels.ctrip.com/hotels/12345.html' });
    expect(session.sources[0].state).toBe('blocked'); expect(session.events.at(-1)?.status).toBe('error');
  });
  it('模型没有自行打开网页时仍执行分类正文检查', async () => {
    const session = new ResearchSession({ ...settings, searchEnabled: true }, new AbortController().signal, () => {});
    request.mockResolvedValueOnce({ results: [{ title: '酒店详情', url: 'https://hotels.ctrip.com/hotels/12345.html' }] });
    await session.execute('web_search', { query: '酒店', topic: 'hotel' }, 'system');
    request.mockResolvedValueOnce({ title: '酒店详情', content: '这里是酒店实际详情正文与取消政策说明。', links: [] });
    await session.ensureReadCoverage(); expect(session.sources[0].state).toBe('read');
  });
  it('登录页即使有正文也标记受限，不能作为酒店依据', async () => {
    const session = new ResearchSession({ ...settings, searchEnabled: true }, new AbortController().signal, () => {});
    request.mockResolvedValueOnce({ title: '登录首页', url: 'https://example.com/login', content: '手机登录 扫码登录 注册账号 帮助中心'.repeat(20), blocked: false, links: [] });
    await session.execute('open_page', { url: 'https://example.com/login' });
    expect(session.sources[0].state).toBe('blocked'); expect(session.events[0].status).toBe('error');
  });
  it('预算价格只在已读正文包含原文时标注网页展示价', () => {
    const plan = planSchema.parse(demoTrip().plan);
    plan.bookings[0].options = [{ name: '成人票', detail: '', price: 80, priceText: '80元', priceType: 'page', selected: false, priceBasis: 'unknown', appliesTo: '', cancellation: '', conditions: '', url: 'https://example.com/tickets', sourceIds: ['S1'], evidence: '成人门票80元，需实名预约' }];
    const source: Source = { id: 'S1', title: '景区', url: 'https://example.com/tickets', queriedAt: new Date().toISOString(), kind: 'web', excerpt: '成人门票80元，需实名预约', state: 'discovered' };
    verifyBookingEvidence(plan, [source], new Set([source.url])); expect(plan.bookings[0].options[0].priceType).toBe('estimate');
    plan.bookings[0].options[0].priceType = 'page'; plan.bookings[0].options[0].evidence = '成人门票80元，需实名预约';
    source.state = 'read'; source.content = '票务公告：成人门票80元，需实名预约。';
    verifyBookingEvidence(plan, [source], new Set([source.url])); expect(plan.bookings[0].options[0].priceType).toBe('page');
  });
  it('取消后不发起模型或查询请求', async () => {
    const abort = new AbortController(); abort.abort();
    await expect(generateTrip(demoTrip().draft, settings, abort.signal, () => {})).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
  });
  it('从已读页面恢复准确价格原文，不能从未读摘要恢复', () => {
    const plan = planSchema.parse(demoTrip().plan);
    plan.bookings[0].options = [{ name: '高级大床房', detail: '', price: 296, priceText: '296元/晚', priceType: 'page', selected: false, priceBasis: 'unknown', appliesTo: '页面展示价', cancellation: '', conditions: '', url: '', sourceIds: ['S1'], evidence: '高级大床房价格为296元（模型改写）' }];
    const source: Source = { id: 'S1', title: '酒店', url: 'https://hotels.ctrip.com/hotels/12345.html', queriedAt: new Date().toISOString(), kind: 'web', state: 'read', content: '高级大床房\n提前7天享\n无早餐\n限时取消\n￥296\n立即预订', excerpt: '' };
    verifyBookingEvidence(plan, [source], new Set([source.url]));
    expect(plan.bookings[0].options[0].priceType).toBe('page');
    expect(plan.bookings[0].options[0].evidence).toContain('￥296');
    expect(plan.bookings[0].options[0].evidence).not.toContain('模型改写');
  });
  it('有效需求校验仍在付费调用前执行', async () => {
    const { draft } = demoTrip();
    await expect(generateTrip({ ...draft, destination: '' }, settings, new AbortController().signal, () => {})).rejects.toThrow('目的地'); expect(request).not.toHaveBeenCalled();
  });
});
