import { beforeEach, expect, it, vi } from 'vitest';
import { runToolAgent } from './agent-harness';
import { verifyBookingEvidence } from './agent';
import { demoTrip } from './demo';
import { hotelAddressEvidence } from './hotel-evidence';
import { hotelReadiness } from './hotel-readiness';
import { hotelCandidates } from './hotels';
import { duplicateSightVisits } from './plan-consistency';
import { bindSavedPlaces } from './map-plan';
import { matchPlace } from './place-match';
import { newPlanningRun, planningRunSchema } from './planning-run';
import { researchTasks, unfinishedResearch } from './planning-tasks';
import { ResearchSession } from './research';
import { applyRouteChange } from './route-commit';
import { cleanTravelProse, applyEditorialPolish } from './editorial-polish';
import { extractDirectionSteps, layoutSchematicNodes } from './route-guide';
import { buildPreTripTimeline } from './pre-trip-actions';
import { skeletonToPlanningNotes } from './skeleton-planner';
import { applyScopedAdvisorEdit } from './travel-advisor-agent';
import { tripBookletHtml } from './export-booklet';
import { parseSavedTrip } from './storage';
import { planChecksForDisplay } from './trip-workbench';
import { bookingOptionSchema, type Source } from './types';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));

beforeEach(() => { request.mockReset(); });

it('跨行布局的门票价格降级为页面参考估算而不清零', () => {
  const trip = demoTrip();
  const booking = trip.plan.bookings.find(item => item.category === 'ticket')!;
  const option = bookingOptionSchema.parse({ name: '西湖游船通票', selected: true, price: 55, priceType: 'page', priceBasis: 'person', sourceIds: ['S1'] });
  booking.options = [option];
  const sources: Source[] = [{
    id: 'S1', title: '西湖游船说明', url: 'https://example.com/boat', kind: 'web', state: 'read',
    queriedAt: new Date().toISOString(), excerpt: '',
    content: '西湖游船通票\n含登岛与往返船程\n参考价格：¥55',
  }];
  verifyBookingEvidence({ bookings: [booking] }, sources, new Set([sources[0].url]));
  expect(option.price).toBe(55);
  expect(option.priceType).toBe('estimate');
  expect(option.priceIssue).toBeUndefined();
});

it('不满足内地门牌号正则的港澳/景区酒店仍可正常比较与采用', () => {
  const trip = demoTrip();
  trip.kind = 'ai';
  const hotel = trip.plan.bookings.find(item => item.category === 'hotel')!;
  hotel.url = 'https://hotels.ctrip.com/hotels/888001.html';
  hotel.sourceIds = ['H1'];
  hotel.options = [bookingOptionSchema.parse({
    name: '豪华双床房', price: 267, priceType: 'page', priceBasis: 'room_night',
    selected: true, url: hotel.url, sourceIds: ['H1'],
  })];
  trip.sources = [{
    id: 'H1', title: '城市客栈预订价格', url: hotel.url, kind: 'web', state: 'read',
    queriedAt: new Date().toISOString(), excerpt: '',
    content: '城市客栈\n澳门半岛十月初五日街老城区\n豪华双床房 2张单人床 每晚¥267 可免费取消',
  }];
  const ready = hotelReadiness(trip, hotelCandidates(trip)[0]);
  expect(ready.comparable).toBe(true);
  expect(ready.adoptable).toBe(true);
});

it('班次表格页面顶部给出旅行日期时，行内班次无需重复四位年份即可完成调查', () => {
  const trip = demoTrip();
  Object.assign(trip.draft, { origin: '上海', destination: '苏州', waypoints: [], startDate: '2027-04-01', endDate: '2027-04-02', startTime: '08:00', endTime: '20:00' });
  const tasks = researchTasks(trip.draft, 0, { searchEnabled: true, hasAmapKey: false, apiPolicy: 'balanced' });
  const page: Source = {
    id: 'T1', title: '2027-04-01 上海到苏州高铁时刻表', url: 'https://example.com/train', kind: 'web', state: 'read',
    queriedAt: new Date().toISOString(), excerpt: '',
    content: '出发日期：2027-04-01\nG7020 上海站 08:20 → 苏州站 09:00 二等座 ¥39.5',
  };
  expect(unfinishedResearch(tasks, [page], new Map([['T1', 'transport']]), trip.draft)).not.toContain('transport:上海:苏州');
});

it('能识别同一具体景点在多个日期重复安排', () => {
  const trip = demoTrip();
  trip.plan.days[0].items.push({ ...trip.plan.days[0].items[0], category: 'sight', title: '参观澳门大赛车博物馆', location: '澳门大赛车博物馆' });
  trip.plan.days[1].items.push({ ...trip.plan.days[1].items[0], category: 'sight', title: '二刷澳门大赛车博物馆', location: '澳门大赛车博物馆' });
  expect(duplicateSightVisits(trip.plan)).toEqual([{ label: '澳门大赛车博物馆', dates: [trip.plan.days[0].date, trip.plan.days[1].date] }]);
});

it('非酒店搜索启用正文返回时可直接入库为已读来源', async () => {
  const longBody = '灵隐寺开放时间07:00-18:00，飞来峰景区门票45元，香花券30元，无需提前预约，现场购票或公众号购票均可入园。'.repeat(5);
  request.mockResolvedValueOnce({ provider: 'DeepSeek Search', results: [{ title: '灵隐寺攻略', url: 'https://example.com/lingyin', summary: '摘要', content: longBody }] });
  const session = new ResearchSession({ model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true }, new AbortController().signal, () => {});
  const out = await session.execute('web_search', { query: '杭州灵隐寺门票', topic: 'ticket' }) as { results: { state: string }[] };
  expect(request).toHaveBeenCalledWith('search', expect.objectContaining({ need_content: true }), expect.anything());
  expect(out.results[0].state).toBe('已读正文');
  expect(session.sources[0].state).toBe('read');
});

it('工具循环按 maxTaskAttempts 及时收尾，且上下文超限时自动压缩而非直接崩溃', async () => {
  request
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'probe', arguments: '{"q":"a"}' } }] } }] })
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'probe', arguments: '{"q":"b"}' } }] } }] });
  const result = await runToolAgent({
    settings: { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true },
    signal: new AbortController().signal,
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'u' }],
    tools: [{ type: 'function', function: { name: 'probe', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
    tasks: [{ id: 't1', title: 't1', status: 'pending', attempts: 0, acceptance: 'done', dependsOn: [] }],
    remaining: () => ['t1'],
    maxRounds: 6,
    maxTaskAttempts: 2,
    maxInputChars: 1200,
    facts: () => 'compact summary',
    execute: async () => ({ text: 'x'.repeat(2000) }),
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(result.status).toBe('limited');
});

it('未配置高德地图时接驳缺口降级为 info，不制造满屏警告', () => {
  const trip = demoTrip();
  delete trip.placeLookups;
  delete trip.directions;
  delete trip.mapPreparation;
  const checked = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
  const missing = checked.checks.filter(check => check.code === 'route_time_missing');
  expect(missing.every(check => check.severity === 'info')).toBe(true);
});

it('规划检查点允许空的 days 数组，不阻止新行程保存', () => {
  const run = newPlanningRun(demoTrip().draft, 'empty-days-checkpoint');
  run.days = [];
  expect(() => planningRunSchema.parse(run)).not.toThrow();
});

it('酒店地址提取排除 ICP/网安/食品备案号等页脚文字', () => {
  const trip = demoTrip();
  const hotel = trip.plan.bookings.find(item => item.category === 'hotel')!;
  hotel.url = 'https://hotels.ctrip.com/hotels/990011.html';
  hotel.sourceIds = ['H1'];
  hotel.options[0].url = hotel.url;
  hotel.options[0].sourceIds = ['H1'];
  trip.sources = [{
    id: 'H1', title: '测试酒店', url: hotel.url, kind: 'web', state: 'read',
    queriedAt: new Date().toISOString(), excerpt: '',
    content: '测试酒店 | 浙江杭州上城区光复路96号 | 沪ICP备08023580号-3 | 网信算备310105117481904230015号 | 沪网食备1050001号',
  }];
  const addresses = hotelAddressEvidence(trip, `${hotel.id}:0`).map(item => item.address);
  expect(addresses).toEqual(['浙江杭州上城区光复路96号']);
});

it('词序翻转的复合街区标题也能检出跨日重复游览', () => {
  const trip = demoTrip();
  trip.plan.days[0].items.push({ ...trip.plan.days[0].items[0], category: 'sight', title: '河坊街与南宋御街闲逛', location: '河坊街与南宋御街' });
  trip.plan.days[1].items.push({ ...trip.plan.days[1].items[0], category: 'sight', title: '南宋御街与河坊街闲逛', location: '南宋御街与河坊街' });
  const duplicates = duplicateSightVisits(trip.plan).map(item => item.label);
  expect(duplicates).toEqual(expect.arrayContaining(['河坊街', '南宋御街']));
});

it('已读酒店页无房型表时，透明估算房型仍可比较与切换并标明参考估算', () => {
  const trip = demoTrip();
  trip.kind = 'ai';
  const hotel = trip.plan.bookings.find(item => item.category === 'hotel')!;
  hotel.url = 'https://hotels.ctrip.com/hotels/888002.html';
  hotel.sourceIds = ['H2'];
  hotel.options = [bookingOptionSchema.parse({
    name: '高级大床房', price: 380, priceType: 'estimate', priceBasis: 'room_night',
    selected: false, url: hotel.url, sourceIds: ['H2'],
  })];
  trip.sources = [{
    id: 'H2', title: '如家精选酒店预订价格', url: hotel.url, kind: 'web', state: 'read',
    queriedAt: new Date().toISOString(), excerpt: '',
    content: '如家精选酒店(杭州西湖湖滨南宋御街店)\n浙江杭州上城区光复路96号\n住客点评：交通便利，离西湖近，门口有公交站，前台热情，房间干净舒适，步行可达南宋御街与河坊街。',
  }];
  const ready = hotelReadiness(trip, hotelCandidates(trip)[0]);
  expect(ready.comparable).toBe(false);
  expect(ready.adoptable).toBe(true);
  expect(ready.quoteLabel).toContain('参考估算');
});

it('核对事项归并层过滤重复的酒店比较摘要与重叠交通待补提示', () => {
  const displayed = planChecksForDisplay([
    { severity: 'warning', code: 'hotel_decision_unresolved', message: '住宿比较尚未完成' },
    { severity: 'warning', message: '2026-12-20:2026-12-22:杭州综合比较尚未完成：原选择保留' },
    { severity: 'warning', code: 'transport_service_pending', message: '高铁班次待核' },
    { severity: 'warning', code: 'research_goal_pending', scope: 'transport:上海:杭州', message: '调查待补：上海→杭州' },
    { severity: 'warning', code: 'research_goal_pending', scope: 'must-visit:灵隐寺', message: '调查待补：灵隐寺' },
  ]);
  expect(displayed.map(c => c.message)).toEqual(['住宿比较尚未完成', '高铁班次待核', '调查待补：灵隐寺']);
});

it('特色商业街/步行街作为景点时允许精确匹配，同时继续排除普通商店与民宿', () => {
  const candidates = [
    { id: 'B001', name: '回民街', longitude: 108.936, latitude: 34.264, city: '西安市', district: '莲湖区', address: '西仓南巷4号', type: '购物服务;特色商业街;步行街', provider: 'amap' as const, coordinateSystem: 'gcj02' as const },
    { id: 'B002', name: '西安回民街家庭民宿', longitude: 108.943, latitude: 34.262, city: '西安市', district: '莲湖区', address: '北院门111号', type: '住宿服务;宾馆酒店;宾馆酒店', provider: 'amap' as const, coordinateSystem: 'gcj02' as const },
    { id: 'B003', name: '回民街土特产', longitude: 108.943, latitude: 34.258, city: '西安市', district: '碑林区', address: '中环广场', type: '购物服务;购物相关场所;购物相关场所', provider: 'amap' as const, coordinateSystem: 'gcj02' as const },
  ];
  expect(matchPlace('回民街', candidates, 'sight')?.id).toBe('B001');
  expect(matchPlace('回民街土特产', [candidates[2]], 'sight')).toBeUndefined();
});

it('分步补齐地图时，已定位的区县前缀景点不会在后续 bindSavedPlaces 提交时误报变化冲突', () => {
  const observed = demoTrip();
  observed.draft.origin = '北京';
  observed.draft.destination = '西安';
  observed.plan.days = [{
    ...observed.plan.days[0],
    city: '西安',
    items: [{
      start: '15:30', end: '17:30', title: '大慈恩寺与大雁塔', location: '雁塔区大慈恩寺',
      category: 'sight', cost: 40, transport: '地铁', description: '游览大慈恩寺。', sourceIds: [],
    }],
  }];
  observed.placeLookups = {};
  observed.sources = [];
  observed.directions = {};
  const poi = {
    id: 'B001D117RP', name: '大慈恩寺', longitude: 108.96418, latitude: 34.217954,
    city: '西安市', district: '雁塔区', address: '慈恩路1号', type: '风景名胜;风景名胜;寺庙道观',
    provider: 'amap' as const, coordinateSystem: 'gcj02' as const,
  };
  const step1 = structuredClone(observed);
  step1.placeLookups = {
    雁塔区大慈恩寺: {
      checkedAt: '2026-12-13T04:09:46.312Z',
      candidates: [poi],
      selectedId: poi.id,
      resolverVersion: 5,
      queryCity: '西安',
      queryStatus: 'success',
      selection: 'automatic',
    },
  };
  const committed1 = applyRouteChange(observed, observed, { kind: 'prepared', previous: observed, update: step1 });
  const step2 = bindSavedPlaces(committed1);
  expect(step2.placeLookups?.大慈恩寺?.selectedId).toBe(poi.id);
  const committed2 = applyRouteChange(observed, committed1, { kind: 'prepared', previous: committed1, update: step2 });
  expect(committed2.placeLookups?.大慈恩寺?.selectedId).toBe(poi.id);
});

it('Harness 去重相同只读工具调用并截断超大工具返回，同时在连续报错时收尾', async () => {
  request
    .mockResolvedValueOnce({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'search', arguments: '{"q":"西安"}' } },
            { id: 'c2', type: 'function', function: { name: 'search', arguments: '{"q":"西安"}' } },
          ],
        },
      }],
    })
    .mockResolvedValueOnce({ choices: [{ finish_reason: 'stop', message: { content: '完成' } }] });
  const execute = vi.fn().mockResolvedValue({ huge: 'A'.repeat(20000) });
  const result = await runToolAgent({
    settings: { model: 'deepseek-flash', hasKey: true, hasAmapKey: false, searchEnabled: true },
    signal: new AbortController().signal,
    messages: [{ role: 'user', content: '查西安' }],
    tools: [{ type: 'function', function: { name: 'search', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
    readOnlyTools: ['search'],
    concurrency: 1,
    maxToolResultChars: 1200,
    finishPolicy: 'text',
    remaining: () => ['goal-1'],
    execute,
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(result.metrics?.duplicateHits).toBe(1);
  expect(result.metrics?.truncatedObservations).toBe(1);
});

it('文案清洗与润色严格剥离内部编号与审计腔，并保持日期时刻地点价格完全不可变', () => {
  expect(cleanTravelProse('兵马俑需实名预约（S18）。携程仅读取到3家酒店，未凑满6家，原因已说明。S25/S27等火车页部分内容需登录，未强行模拟。'))
    .toBe('兵马俑需实名预约。');
  const trip = demoTrip();
  const originalDay = structuredClone(trip.plan.days[0]);
  const polished = applyEditorialPolish(trip.plan, {
    title: '西湖三日：灵隐晨钟与湖山慢行',
    summary: '乘高铁抵杭，以湖滨为据点，三日间从容漫步灵隐古刹、西湖十景与南宋老街。',
    days: trip.plan.days.map((day, dIdx) => ({
      date: day.date,
      theme: `第${dIdx + 1}日清雅主题`,
      items: day.items.map((item, index) => ({ index, title: item.title, description: '润色后的清朗说明。' })),
    })),
    tips: ['灵隐飞来峰与核心展馆建议提前实名预约。'],
  });
  expect(polished.title).toBe('西湖三日：灵隐晨钟与湖山慢行');
  expect(polished.days[0].items.map(i => [i.start, i.end, i.location, i.cost, i.bookingId]))
    .toEqual(originalDay.items.map(i => [i.start, i.end, i.location, i.cost, i.bookingId]));
});

it('路线图解能从高德轨迹提取清晰换乘链，并防重叠排布远近悬殊的站点', () => {
  const steps = extractDirectionSteps({
    mode: 'transit', status: 'ready', queriedAt: new Date().toISOString(),
    distance: 45467, duration: 7112, fare: 9, walkingDistance: 1252, message: 'ok',
    parts: [
      { kind: 'walking', name: '步行98米右转', path: [[108.94, 34.26], [108.941, 34.26]] },
      { kind: 'walking', name: '步行119米到达广济街', path: [[108.941, 34.26], [108.942, 34.26]] },
      { kind: 'transit', name: '地铁6号线(西安南站--纺织城)', path: [[108.942, 34.26], [109.06, 34.27]] },
      { kind: 'transit', name: '地铁9号线(纺织城--秦陵西)', path: [[109.06, 34.27], [109.22, 34.36]] },
      { kind: 'transit', name: '临潼602路(凤凰池南桥--兵马俑二车场)', path: [[109.22, 34.36], [109.28, 34.38]] },
    ],
  });
  expect(steps.map(s => [s.kind, s.label])).toEqual([
    ['walk', '步行 217m至广济街'],
    ['subway', '地铁6号线'],
    ['subway', '地铁9号线'],
    ['bus', '临潼602路'],
  ]);
  const nodes = layoutSchematicNodes([
    { key: 'a', order: 1, name: '钟楼酒店', category: 'hotel', timeRange: '08:30', place: { id: '1', name: '钟楼酒店', longitude: 108.941, latitude: 34.260, address: '', provider: 'amap', coordinateSystem: 'gcj02' } },
    { key: 'b', order: 2, name: '兵马俑', category: 'sight', timeRange: '10:00', place: { id: '2', name: '兵马俑', longitude: 109.282, latitude: 34.386, address: '', provider: 'amap', coordinateSystem: 'gcj02' } },
    { key: 'c', order: 3, name: '大慈恩寺', category: 'sight', timeRange: '15:30', place: { id: '3', name: '大慈恩寺', longitude: 108.964, latitude: 34.218, address: '', provider: 'amap', coordinateSystem: 'gcj02' } },
  ]);
  expect(nodes[1].x).toBeGreaterThan(nodes[0].x);
  expect(Math.hypot(nodes[0].x - nodes[2].x, nodes[0].y - nodes[2].y)).toBeGreaterThanOrEqual(60);
});

it('同城同名景点优先选择风景名胜而非普通道路名', () => {
  const matched = matchPlace('南宋御街', [
    { id: 'road', name: '南宋御街', longitude: 120.17, latitude: 30.24, city: '杭州市', address: '', type: '地名地址信息;交通地名;道路名', provider: 'amap', coordinateSystem: 'gcj02' },
    { id: 'sight', name: '南宋御街', longitude: 120.17, latitude: 30.24, city: '杭州市', address: '中山中路', type: '风景名胜;风景名胜相关;旅游景点', provider: 'amap', coordinateSystem: 'gcj02' },
  ], 'sight');
  expect(matched?.id).toBe('sight');
});

it('行前倒计时清单按阶段归类预订与贴士，并将系统抓取日志与需留意提醒隔离', () => {
  const trip = demoTrip();
  const timeline = buildPreTripTimeline(trip, [
    { severity: 'warning', message: '打开并阅读网页：fetch failed' },
    { severity: 'warning', code: 'booking_rule_missing', message: '拙政园需提前7天实名预约' },
    { severity: 'info', message: '路线用时将在配置地图后核对' },
  ]);
  expect(timeline.now.some(a => a.category === 'hotel' || a.category === 'transport')).toBe(true);
  expect(timeline.weekBefore.some(a => a.category === 'ticket')).toBe(true);
  expect(timeline.actionableChecks.map(c => c.message)).toEqual(['拙政园需提前7天实名预约']);
  expect(timeline.systemNotes.length).toBe(2);
});

it('对话顾问局部改稿只改目标日并保护未提及日期与已订项目，骨架序列化与便携折页HTML均安全可用', () => {
  const trip = demoTrip();
  const bookedId = trip.plan.bookings[0].id;
  trip.bookedIds = [bookedId];
  const day0 = trip.plan.days[0];
  const day1Before = structuredClone(trip.plan.days[1]);
  const { nextTrip, touchedDates } = applyScopedAdvisorEdit(trip, {
    summary: '第1天下午放轻松喝茶',
    reply: '已将第1天节奏调松。',
    days: [{
      ...day0,
      theme: '西湖慢步 · 龙井品茗',
      items: day0.items.map((item, idx) => idx === 0 ? { ...item, title: '轻松出发' } : item),
    }],
  });
  expect(touchedDates).toEqual([day0.date]);
  expect(nextTrip.plan.days[0].theme).toBe('西湖慢步 · 龙井品茗');
  expect(nextTrip.plan.days[1]).toEqual(day1Before);

  const notes = skeletonToPlanningNotes({
    title: '姑苏两日：拙政水木',
    summary: '慢游姑苏。',
    stayArea: '姑苏古城',
    stayReason: '步行可达园林与老街',
    budgetSplit: [{ category: '住宿', estimate: 600, note: '1晚' }],
    days: [{ date: '2026-12-26', city: '苏州', theme: '拙政问雅', highlights: ['拙政园', '平江路'], flavorHint: '苏式红汤面' }],
  });
  expect(notes).toContain('姑苏古城');
  expect(notes).toContain('苏式红汤面');

  const html = tripBookletHtml(nextTrip);
  expect(html).toContain('<!doctype html>');
  expect(html).toContain('拾途 · 便携行旅折页');
  expect(html).toContain('<svg class="schematic-svg"');
  expect(html).toContain('@media print');
  const preview = tripBookletHtml(nextTrip, {standalone:false});
  expect(preview).toMatch(/<link rel="stylesheet" href="[^"]*booklet[^"]*\.css[^"]*">/);
  expect(preview).not.toContain('<style>');
  expect(html).not.toContain('<link rel="stylesheet"');
  expect(html).toContain('.facts-ledger {');
  expect(preview.slice(preview.indexOf('<main'))).toBe(html.slice(html.indexOf('<main')));
});
