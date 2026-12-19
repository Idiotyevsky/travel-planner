import { beforeEach, expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { demoTrip } from './demo';
import { bookingOptionSchema, type SavedTrip, type Settings } from './types';
import { ResearchSession } from './research';
import { combineContinuousStay } from './hotel-planning';
import { decideHotel, type HotelReviewCheckpoint } from './hotel-decision';
import { collectHotelFacts, coreHotelDimensions, hotelHardConflicts, validateHotelDecisionSnapshot, verifiedHotelQuote } from './hotel-facts';
import { BudgetController } from './budget';
import { hotelTotal } from './hotels';
import { parseSavedTrip, savedTripSchema } from './storage';
import { hotelDecisionInputKey } from './hotel-facts';
import { ApiSession } from './api-session';
import { planningRunSchema, newPlanningRun } from './planning-run';
import { generateTrip } from './agent';
import { commitHotelReview } from './hotel-review';
import { retainAdoptedHotelPrices } from './hotel-quotes';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../platform/bridge', () => ({ request }));
const settings: Settings = { model: 'deepseek-flash', hasKey: true, hasAmapKey: true, searchEnabled: true };
const call = (id: string, name: string, args: unknown) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const completion = (calls: unknown[], finish_reason = 'tool_calls') => ({ choices: [{ finish_reason, message: { content: null, tool_calls: calls } }] });
function fixture(): SavedTrip {
  const trip = demoTrip(); trip.kind = 'ai'; trip.draft.origin = '杭州'; trip.draft.destination = '杭州'; trip.draft.startDate = '2026-11-06'; trip.draft.endDate = '2026-11-07'; trip.draft.travelers = 2; trip.draft.roomCount = 1; trip.draft.budgetType = 'total'; trip.draft.budget = 2000; trip.draft.hotelNightlyBudget = 150; trip.draft.description = '两个人，希望干净安静，公共交通优先。';
  const base = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  const names = ['远街经济酒店', '公园安静酒店'];
  trip.plan.bookings = names.map((name, i) => ({ ...structuredClone(base), id: `hotel-${i}`, title: name, city: '杭州', url: `https://hotels.ctrip.com/hotels/${10001 + i}.html`, sourceIds: [`S${i + 1}`], options: [bookingOptionSchema.parse({ name: i ? '安静大床房' : '经济大床房', price: i ? 100 : 50, priceType: 'estimate', priceBasis: 'room_night', sourceIds: [`S${i + 1}`], url: `https://hotels.ctrip.com/hotels/${10001 + i}.html`, selected: i === 0 })] }));
  trip.plan.bookings.push({ ...base, id: 'ticket', title: '中心公园门票', city: '杭州', category: 'ticket', options: [] });
  trip.plan.stay.nights = 1;
  trip.plan.budget = [{ category: '住宿', amount: 50, note: '暂选' }, { category: '餐饮', amount: 200, note: '估算' }, { category: '市内交通', amount: 50, note: '估算' }, { category: '机动预留', amount: 160, note: '预留' }];
  trip.plan.days = trip.plan.days.slice(0, 2).map((day, i) => ({ ...day, date: `2026-11-0${6 + i}`, city: '杭州', items: [{ ...day.items[0], category: 'rest', title: '自由安排', location: '当地' }] }));
  trip.sources = names.map((name, i) => ({ id: `S${i + 1}`, title: name, url: `https://hotels.ctrip.com/hotels/${10001 + i}.html`, kind: 'web', state: 'read', excerpt: '', queriedAt: new Date().toISOString(), content: `${name}\n距中心公园${i ? '步行600米' : '公交5公里'} | 西湖区${i ? '公园路20号' : '远街10号'}\n${i ? '安静' : '经济'}大床房\n房费${i ? 100 : 50}元/晚\n1张1.8米大床\n2人入住\n${i ? '订单确认后30分钟内免费取消' : '不可取消'}\n14:00后入住，12:00前退房\n${i ? '点评：房间干净，隔音良好，服务热情' : '点评：隔音差，噪音大，卫生参差'}\n电梯、免费WiFi` }));
  trip.placeLookups = {}; trip.directions = {};
  return trip;
}
function proposal(trip: SavedTrip, selectedKey = 'hotel-1:0', status = 'provisional', includeCommutes = false) {
  const facts = collectHotelFacts(trip);
  return { selectedKey, status, reason: '选择公园安静酒店，虽然房费稍高，但房型匹配两人，卫生隔音评价较好，接驳更便利；参考价与取消条件仍需按实际日期核查。', comparisons: ['hotel-0:0', 'hotel-1:0'].map(key => ({ key, fit: key === 'hotel-1:0' ? 'suitable' : 'tradeoff', tradeoff: key === 'hotel-1:0' ? '多付50元，换取较短接驳与更好的隔音参考' : '便宜但有噪音风险、不可退', factors: coreHotelDimensions.map(dimension => ({ dimension, verdict: dimension === 'quality' && key === 'hotel-0:0' ? 'negative' : 'positive', factIds: [...facts.filter(fact => fact.candidateKey === key && fact.dimension === dimension).slice(0, 1).map(fact => fact.id), ...(dimension === 'location' && includeCommutes ? [`commute:${key}:anchor-0:transit`] : [])], assessment: `${dimension}依据对应原文作比较，页面陈述不等于入住保证` })) })), gaps: [] };
}
beforeEach(() => { request.mockReset(); });

it('requires a current room-specific path when the trip needs step-free travel', () => {
  const trip = fixture(), key = 'hotel-0:0';
  trip.draft.mobility = { stepFree: true };
  trip.sources[1].content += '\n从酒店入口至该房间全程无台阶。';
  expect(hotelHardConflicts(trip, key, collectHotelFacts(trip))).toContain('酒店入口至所选房型的无台阶通行条件待核对');
  trip.sources[0].content += '\n从酒店入口至该房间全程无台阶。';
  expect(hotelHardConflicts(trip, key, collectHotelFacts(trip))).toEqual([]);
  trip.sources[0].queriedAt = '2000-01-01T00:00:00Z';
  expect(hotelHardConflicts(trip, key, collectHotelFacts(trip))).toContain('酒店入口至所选房型的无台阶通行条件待核对');
});

it('J04 另一家详情跳转登录时，保留一家的可核对依据和原住宿账，不调用模型做选优', async () => {
  const trip = fixture(), signal = new AbortController().signal;
  trip.sources[1].state = 'discovered';
  delete trip.sources[1].content;
  const research = new ResearchSession({ ...settings, hasAmapKey: false }, signal, () => {});
  research.sources = structuredClone(trip.sources);
  request.mockImplementation(async operation => {
    expect(operation).toBe('read_page');
    return { title: '登录后查看酒店详情', url: 'https://passport.ctrip.com/login', content: '请先登录或完成验证。', blocked: true };
  });

  const result = await decideHotel(trip, { ...settings, hasAmapKey: false }, signal, research);
  expect(request.mock.calls.map(([operation]) => operation)).toEqual(['read_page']);
  expect(result.decision).toMatchObject({ status: 'insufficient', selectedKey: 'hotel-0:0', comparisons: [{ key: 'hotel-0:0' }] });
  expect(result.decision.reason).toContain('只有 1 家酒店');
  expect(result.decision.reason).toContain('另有 1 家酒店的详情页面访问受限');
  const blocked = research.sources.find(source => source.state === 'blocked');
  expect(blocked?.url).toContain('/hotels/10002.html');
  const saved = commitHotelReview(trip, result.decision, research.sources, result.geography, trip.updatedAt, result.priceUpdates);
  expect(saved.plan.hotelDecision?.status).toBe('insufficient');
  expect(saved.plan.budget).toEqual(trip.plan.budget);
  expect(saved.plan.stay).toEqual(trip.plan.stay);
  expect(saved.plan.bookings[0].options[0].price).toBe(50);
  expect(saved.sources.find(source => source.id === trip.sources[0].id)).toEqual(trip.sources[0]);
  saved.plan.hotelDecision!.status = 'recommended';
  validateHotelDecisionSnapshot(saved);
  expect(saved.plan.hotelDecision?.status).toBe('stale');
  expect(saved.plan.hotelDecision?.gaps.join('')).toContain('少于两家');
});

it('把缺少依据的候选写进比较表也不能从当前一家有效候选得出择优结果', async () => {
  const trip = fixture(), signal = new AbortController().signal;
  trip.sources[1].content = '公园安静酒店，页面仅有酒店名称，未展示具体房型或价格。';
  const research = new ResearchSession({ ...settings, hasAmapKey: false }, signal, () => {});
  research.sources = structuredClone(trip.sources);
  request.mockResolvedValue(completion([call('claimed-comparison', 'submit_hotel_decision', proposal(trip, 'hotel-1:0', 'recommended'))]));
  const result = await decideHotel(trip, { ...settings, hasAmapKey: false }, signal, research);
  expect(request.mock.calls.map(([operation]) => operation)).toEqual(['chat']);
  expect(result.decision).toMatchObject({ status: 'insufficient', selectedKey: 'hotel-0:0', comparisons: [{ key: 'hotel-0:0' }] });
  expect(result.decision.reason).not.toContain('选择公园安静酒店');
});

it('保留按住宿段采用的房型时，新费用字段只作为独立观察保留', () => {
  const before = fixture(), adopted = before.plan.bookings[0];
  adopted.options[0].selected = false;
  before.plan.stay.segments = [{ city: '杭州', checkIn: before.draft.startDate, checkOut: before.draft.endDate, bookingId: adopted.id, optionIndex: 0 }];
  const next = structuredClone(before);
  const current = next.plan.bookings[0].options[0];
  current.price = 900;
  current.priceScope = 'trip_quote';
  retainAdoptedHotelPrices(before, next);
  expect(next.plan.bookings[0].options[0].price).toBe(50);
  expect(next.plan.bookings[0].options[0].priceScope).toBeUndefined();
});

it('共享额度只剩一次时立即收尾，传递实际日期条件而不是宣称仍有三轮', async () => {
  const trip = fixture(), signal = new AbortController().signal;
  trip.sources[0].hotelContext = { requested:{propertyId:'10001',checkIn:'2026-11-06',checkOut:'2026-11-07',adults:2,rooms:1},observed:{displayedCheckIn:'11月6日',displayedCheckOut:'11月7日',adults:2,rooms:1},matched:false };
  const session = new ApiSession('planning','最后一次提交','balanced');
  Object.defineProperty(session,'limits',{value:{...session.limits,modelCalls:1}});
  const research = new ResearchSession({...settings,hasAmapKey:false},signal,()=>{},undefined,session); research.sources=trip.sources;
  request.mockImplementation(async (_operation,payload)=>{
    expect(payload.tools.map((tool:any)=>tool.function.name)).toEqual(['submit_hotel_decision']);
    expect(payload.tool_choice.function.name).toBe('submit_hotel_decision');
    expect(payload.messages[1].content).toContain('"modelRounds":1');
    expect(payload.messages[1].content).toContain('"matched":false');
    return completion([call('choose','submit_hotel_decision',proposal(trip))]);
  });
  const reviewed=await decideHotel(trip,{...settings,hasAmapKey:false},signal,research,session);
  expect(reviewed.decision.status).toBe('provisional'); expect(request).toHaveBeenCalledTimes(1);
});

it('新读到房型价格可通过工具写入候选并重算事实，失败比较保留已有费用和选择', async () => {
  const trip = fixture(), research = new ResearchSession({ ...settings, hasAmapKey: false }, new AbortController().signal, () => {}); research.sources = trip.sources;
  trip.plan.bookings[1].options[0].price = null; trip.plan.bookings[1].options[0].priceType = 'unknown';
  trip.sources[1].content += '\n安静大床房 每间每晚 ¥100';
  request.mockResolvedValueOnce(completion([call('price', 'record_hotel_price', { key: 'hotel-1:0', sourceId: 'S2', quote: '安静大床房 每间每晚 ¥100', price: 100, kind: 'estimate', basis: 'room_night', estimateReason: '采用同酒店同房型的当日网页参考价估算，指定日尚未核实', taxQuote: '', cancellationQuote: '' })])).mockRejectedValue(new Error('连接中断'));
  const reviewed = await decideHotel(trip, { ...settings, hasAmapKey: false }, new AbortController().signal, research);
  expect(reviewed.priceUpdates).toHaveLength(1); expect(reviewed.decision.facts.find(fact => fact.id === 'cost:hotel-1:0')?.text).toContain('100元');
  expect(reviewed.decision.status).toBe('insufficient');
  const next = commitHotelReview(trip, reviewed.decision, research.sources, reviewed.geography, trip.updatedAt, reviewed.priceUpdates);
  expect(next.plan.budget).toEqual(trip.plan.budget); expect(next.plan.bookings[0].options[0]).toEqual(trip.plan.bookings[0].options[0]);
  expect(next.plan.bookings[1].options[0].price).toBe(100); expect(next.plan.days).toEqual(trip.plan.days);
});

it('从每家实际详情读取地址、房型、质量与退改，不借用聚合记录里另一家酒店的原文', () => {
  const trip = fixture(), facts = collectHotelFacts(trip);
  expect(facts.some(fact => fact.candidateKey === 'hotel-1:0' && fact.text === '地址：西湖区公园路20号')).toBe(true);
  expect(facts.some(fact => fact.candidateKey === 'hotel-0:0' && fact.dimension === 'quality' && fact.quote.includes('隔音差'))).toBe(true);
  expect(facts.filter(fact => fact.candidateKey === 'hotel-1:0' && fact.scope !== 'calculation').every(fact => fact.sourceId === 'S2')).toBe(true);
  expect(verifiedHotelQuote(trip, 'hotel-1:0', 'S1', '隔音差，噪音大')).toBe(false);
});

it('读取真实网页结构中的完整地址，排除附近酒店和个人浏览记录', () => {
  const trip = fixture();
  trip.sources[0].content = '远街经济酒店\n经济大床房1张1.8米大床今日价格¥50预订豪华大床房不可取消\n附近的酒店\n别家精品酒店隔音好\n查看过的酒店\n私人行程酒店\n仍未找到合适的酒店？\n酒店地址：浙江杭州西湖区远街10号；涵盖酒店周边设施';
  const facts = collectHotelFacts(trip).filter(fact => fact.candidateKey === 'hotel-0:0');
  expect(facts.some(fact => fact.text === '地址：浙江杭州西湖区远街10号')).toBe(true);
  expect(facts.some(fact => /别家精品|私人行程/.test(fact.quote))).toBe(false);
  expect(facts.some(fact => fact.scope === 'room' && /不可取消/.test(fact.quote))).toBe(false);
  expect(verifiedHotelQuote(trip, 'hotel-0:0', 'S1', '私人行程酒店')).toBe(false);
});

it('新增地图事实不会让后续酒店原文引用变号', () => {
  const trip = fixture(), before = collectHotelFacts(trip);
  trip.sources.push({ id: 'map-first', title: '实际位置', url: 'https://www.amap.com/', excerpt: '', kind: 'map', state: 'read', queriedAt: new Date().toISOString(), places: [{ id: 'p1', name: '远街经济酒店', address: '远街10号', longitude: 120.1, latitude: 30.2, provider: 'amap', coordinateSystem: 'gcj02', city: '杭州市', type: '住宿服务' }] });
  const after = collectHotelFacts(trip);
  expect(after.length).toBeGreaterThan(before.length);
  for (const fact of before) expect(after.find(other => other.id === fact.id)).toEqual(fact);
});

it('区域景点可从实际结果采用接驳样本，但拒绝其他商户坐标', async () => {
  const trip = fixture(), checkedAt = new Date().toISOString();
  const park = { id: 'park', name: '中心公园-东园', address: '公园路', longitude: 120.13, latitude: 30.2, provider: 'amap' as const, coordinateSystem: 'gcj02' as const, city: '杭州市', type: '风景名胜;公园' };
  trip.placeLookups = { '中心公园': { checkedAt, candidates: [park, { ...park, id: 'shop', name: '中心公园餐馆', type: '餐饮服务' }], queryCity: '杭州', selection: 'automatic', decision: { kind: 'unresolved', reason: '区域景点有歧义', evidenceUrls: [] } } };
  const research = new ResearchSession(settings, new AbortController().signal, () => {}); research.sources = trip.sources;
  let round = 0;
  request.mockImplementation(async (operation) => {
    if (operation === 'amap_poi') return { pois: [{ id: 'hotel-place', name: '远街经济酒店', cityname: '杭州市', type: '住宿服务;宾馆酒店', address: '远街10号', location: '120.1,30.2' }] };
    if (operation === 'amap_route_detail') return { route: { paths: [{ duration: '900', distance: '1000', steps: [{ polyline: '120.1,30.2;120.13,30.2' }] }] } };
    round++;
    return round === 1 ? completion([call('wrong-anchor', 'choose_commute_anchor', { anchorKey: 'anchor-0', placeId: 'shop', reason: '不能把餐馆当作公园接驳点' }), call('right-anchor', 'choose_commute_anchor', { anchorKey: 'anchor-0', placeId: 'park', reason: '已返回的公园东园用作代表性单程样本' }), call('measure', 'measure_commute', { key: 'hotel-0:0', anchorKey: 'anchor-0', mode: 'walking' })]) : completion([call('submit', 'submit_hotel_decision', proposal(trip))]);
  });
  const result = await decideHotel(trip, settings, new AbortController().signal, research);
  expect(result.decision.status).toBe('provisional'); expect(result.decision.commutes[0]).toMatchObject({ duration: 900, status: 'ready', cost: 0 });
  expect(result.geography.placeLookups?.['中心公园'].selectedId).toBe('park');
  expect(result.geography.placeLookups?.['中心公园'].decision?.reason).toContain('不证明实际景区入口');
  expect(research.events.find(event => event.detail.includes('"shop"'))?.status).toBe('error');
});

it('实际执行接驳工具后Agent可以推荐较贵但更合适的酒店，结果保存且不会退化为最低房费', async () => {
  const trip = fixture(), research = new ResearchSession(settings, new AbortController().signal, () => {}); research.sources = structuredClone(trip.sources);
  let rounds = 0; let checkpoint: HotelReviewCheckpoint | undefined;
  request.mockImplementation(async (operation, payload) => {
    if (operation === 'amap_poi') return { pois: [{ id: payload.keywords, name: payload.keywords, cityname: '杭州市', type: payload.keywords.includes('酒店') ? '住宿服务;宾馆酒店' : '风景名胜;公园', location: payload.keywords === '远街经济酒店' ? '120.1,30.2' : payload.keywords === '公园安静酒店' ? '120.12,30.2' : '120.13,30.2' }] };
    if (operation === 'amap_route_detail') return { route: { transits: [{ duration: payload.origin.startsWith('120.100') ? '2400' : '600', distance: '3000', cost: '2', segments: [{ bus: { buslines: [{ name: '测试公交', polyline: `${payload.origin};${payload.destination}` }] } }] }] } };
    expect(operation).toBe('chat'); rounds++;
    const proposed = proposal(trip, 'hotel-1:0', 'recommended', true);
    for (const comparison of proposed.comparisons) comparison.factors.find(factor => factor.dimension === 'policy')!.factIds = collectHotelFacts(trip).filter(fact => fact.candidateKey === comparison.key && fact.dimension === 'policy' && fact.scope === 'room').map(fact => fact.id);
    return rounds === 1 ? completion([call('route-a', 'measure_commute', { key: 'hotel-0:0', anchorKey: 'anchor-0', mode: 'transit' }), call('route-b', 'measure_commute', { key: 'hotel-1:0', anchorKey: 'anchor-0', mode: 'transit' })]) : completion([call('choose', 'submit_hotel_decision', proposed)]);
  });
  const reviewed = await decideHotel(trip, settings, new AbortController().signal, research, undefined, { checkpoint: async value => { checkpoint = structuredClone(value); } });
  expect(reviewed.decision.status).toBe('recommended'); expect(reviewed.decision.selectedKey).toBe('hotel-1:0'); expect(reviewed.decision.commutes).toHaveLength(2);
  expect(reviewed.decision.commutes.map(commute => commute.duration)).toEqual([2400, 600]); expect(reviewed.decision.commutes.every(commute => commute.cost === 2)).toBe(true);
  trip.plan.hotelDecision = reviewed.decision; trip.sources = research.sources; Object.assign(trip, reviewed.geography);
  const budget = new BudgetController(trip.draft); budget.applyLodging(trip.plan, trip.plan.bookings[1], trip.plan.bookings[1].options[0]); budget.chooseLodging(trip.plan);
  expect(trip.plan.bookings[1].options[0].selected).toBe(true); expect(trip.plan.budget.find(row => row.category === '住宿')?.amount).toBe(100);
  expect(hotelDecisionInputKey(savedTripSchema.parse(JSON.parse(JSON.stringify(trip))))).toBe(reviewed.decision.inputKey);
  expect(parseSavedTrip(JSON.parse(JSON.stringify(trip))).plan.hotelDecision?.status).toBe('recommended');
  if (process.env.SHITU_HOTEL_UI_FIXTURE === '1') {
    trip.id = 'hotel-decision-0321-mock-ui-fixture'; trip.plan.title = '酒店综合比较界面验收（模拟资料）';
    trip.plan.summary = '仅用于验证界面、来源展开和保存恢复。酒店名称、点评与路线是合成测试资料，不是本次真实接口验收结果。';
    await writeFile('artifacts/hotel-decision-0321-mock-ui.json', JSON.stringify(trip, null, 2));
  }
  const run = newPlanningRun(trip.draft, 'hotel-review-test'); run.hotelReview = checkpoint;
  expect(planningRunSchema.parse(JSON.parse(JSON.stringify(run))).hotelReview?.result?.selectedKey).toBe('hotel-1:0');
  request.mockClear();
  await decideHotel(trip, settings, new AbortController().signal, research, undefined, { resume: checkpoint });
  expect(request).not.toHaveBeenCalled();
});

it('提交忽略已读非价格资料或借用另一家引用时被反馈，Agent能够修正后重新提交', async () => {
  const trip = fixture(), research = new ResearchSession(settings, new AbortController().signal, () => {}); research.sources = trip.sources;
  const bad = proposal(trip); bad.comparisons[1].factors.find(factor => factor.dimension === 'location')!.factIds = ['cost:hotel-0:0'];
  request.mockResolvedValueOnce(completion([call('bad', 'submit_hotel_decision', bad)])).mockImplementationOnce(async (_, payload) => {
    expect(JSON.stringify(payload.messages)).toContain('其他酒店或其他维度');
    expect(payload.tools.map((tool: any) => tool.function.name)).toEqual(['submit_hotel_decision']);
    expect(payload.tool_choice).toEqual({ type: 'function', function: { name: 'submit_hotel_decision' } });
    expect(payload.tools[0].function.parameters.properties.referenceCorrections).toBeDefined();
    return completion([call('correct', 'submit_hotel_decision', {referenceCorrections:[{key:'hotel-1:0',dimension:'location',factIds:proposal(trip).comparisons[1].factors.find(f=>f.dimension==='location')!.factIds}]})]);
  });
  const reviewed = await decideHotel(trip, settings, new AbortController().signal, research);
  expect(reviewed.decision.status).toBe('provisional'); expect(reviewed.decision.gaps.join(' ')).toContain('接驳');
  expect(reviewed.decision.comparisons[0]).toEqual(bad.comparisons[0]);
  expect(request).toHaveBeenCalledTimes(2);
});

it('收尾提交仍能写入有原文样本的估算，不能被只许提交的轮次卡住', async () => {
  const trip=fixture(),signal=new AbortController().signal,research=new ResearchSession(settings,signal,()=>{});research.sources=trip.sources;
  trip.plan.stay.segments=[{city:'杭州',checkIn:trip.draft.startDate,checkOut:trip.draft.endDate,bookingId:'hotel-0',optionIndex:0}];
  trip.plan.bookings[0].options[0].price=400;
  trip.checks.push({severity:'warning',code:'hotel_candidate_incomplete',scope:'hotel-0:0',message:'远街经济酒店仍是待完善的住宿提案：尚无有依据的住宿估算'});
  const proposed={...proposal(trip,'hotel-0:0'),estimates:[{key:'hotel-0:0',checkIn:trip.draft.startDate,checkOut:trip.draft.endDate,method:'same_property_reference',scope:'room',basis:'room_night',reason:'同店同房型页面参考，不保证指定日期售价',evidence:[{sourceId:'S1',quote:'经济大床房\n房费50元/晚\n1张1.8米大床',amount:50}]}]};
  request.mockResolvedValue(completion([call('finish','submit_hotel_decision',proposed)]));
  const reviewed=await decideHotel(trip,settings,signal,research);
  expect(reviewed.decision.status,JSON.stringify(reviewed.decision.gaps)).toBe('provisional');expect(reviewed.priceUpdates[0].estimate?.amount).toBe(50);
  const saved=commitHotelReview(trip,reviewed.decision,research.sources,reviewed.geography,trip.updatedAt,reviewed.priceUpdates);
  expect(saved.plan.bookings[0].options[0].price).toBe(50);expect(trip.plan.bookings[0].options[0].price).toBe(400);
  expect(saved.checks.some(check=>check.code==='hotel_candidate_incomplete')).toBe(false);
});

it('已有首晚资料仍按两晚完整区间请求核价', async () => {
  const trip = fixture(), signal = new AbortController().signal;
  trip.draft.endDate = '2026-11-08';
  trip.plan.stay.nights = 2;
  trip.plan.stay.segments = [{city:'杭州',checkIn:trip.draft.startDate,checkOut:trip.draft.endDate,bookingId:'hotel-0',optionIndex:0}];
  const firstNight = {adults:2,rooms:1,checkIn:'2026-11-06',checkOut:'2026-11-07'};
  trip.sources[0].hotelContext = {requested:{...firstNight,propertyId:'10001'},observed:firstNight,matched:true};
  const research = new ResearchSession(settings,signal,()=>{});
  research.sources = structuredClone(trip.sources);
  request.mockImplementation(async op => {
    if (op==='read_page') return {title:'暂不可用',content:'',blocked:true};
    return completion([]);
  });
  await decideHotel(trip,settings,signal,research);
  expect(request.mock.calls.filter(c=>c[0]==='read_page').map(c=>c[1].hotelQuery)).toContainEqual(
    expect.objectContaining({propertyId:'10001',checkIn:'2026-11-06',checkOut:'2026-11-08'}));
});

it('新规划按同城全程核价，不把两份单晚报价合为已选连住', () => {
 const {plan,draft}=fixture();
 draft.endDate='2026-11-08';
 plan.stay.nights=2;
 plan.stay.segments=[
  {city:'杭州',checkIn:'2026-11-06',checkOut:'2026-11-07',bookingId:'hotel-0',optionIndex:0},
  {city:'杭州市',checkIn:'2026-11-07',checkOut:'2026-11-08',bookingId:'hotel-1',optionIndex:0},
 ];
 plan.nightAssignments=plan.stay.segments.map(s=>({city:s.city,date:s.checkIn,kind:'hotel',bookingId:s.bookingId,note:''}));
 expect(combineContinuousStay(plan,{...draft,hotel:'第二晚住不同酒店'})).toBe(false);
 const mixed=structuredClone(plan);
 mixed.nightAssignments![1].kind='transport';
 expect(combineContinuousStay(mixed,draft)).toBe(false);
 expect(combineContinuousStay(plan,draft)).toBe(true);
 expect(plan.stay.segments).toEqual([{city:'杭州',checkIn:draft.startDate,checkOut:draft.endDate,selectionPending:true}]);
 expect(plan.nightAssignments.some(n=>n.bookingId)).toBe(false);
});
it('一个错误估算不丢弃同批其他酒店的有效价格回执',async()=>{
 const trip=fixture(),signal=new AbortController().signal,research=new ResearchSession(settings,signal,()=>{});research.sources=trip.sources;
 trip.plan.stay.segments=[{city:'杭州',checkIn:trip.draft.startDate,checkOut:trip.draft.endDate,bookingId:'hotel-0',optionIndex:0}];
 trip.plan.bookings[0].options[0].price=400;
 const base={checkIn:trip.draft.startDate,checkOut:trip.draft.endDate,method:'same_property_reference',scope:'room',basis:'room_night',reason:'同店同房型参考原文，仅用于规划估算'};
 const first={...proposal(trip,'hotel-0:0'),estimates:[
  {...base,key:'hotel-0:0',evidence:[{sourceId:'S1',quote:'经济大床房\n房费50元/晚\n1张1.8米大床',amount:50}]},
  {...base,key:'hotel-1:0',evidence:[{sourceId:'S2',quote:'不存在的房费',amount:80}]},
 ]};
 request.mockResolvedValueOnce(completion([call('first','submit_hotel_decision',first)])).mockResolvedValueOnce(completion([call('retry','submit_hotel_decision',proposal(trip,'hotel-0:0'))]));
 // Isolate estimate recovery from the separate automatic page refresh.
 const reviewed=await decideHotel(trip,settings,signal,research,undefined,{keepServices:12});
 expect(reviewed.priceUpdates).toHaveLength(1);expect(reviewed.priceUpdates[0].price).toBe(50);
 expect(reviewed.decision.status).toBe('provisional');
 expect(request.mock.calls[1][1].messages.some((m:{role:string;content?:string})=>m.role==='tool'&&m.content?.includes('已保留1项有效估算'))).toBe(true);
});

it('中断或截断时保留明确暂选与事实，不擅自切到最低价；关键变化使旧比较失效', async () => {
  const trip = fixture(); trip.plan.bookings[0].options[0].selected = false; trip.plan.bookings[1].options[0].selected = true;
  const research = new ResearchSession(settings, new AbortController().signal, () => {}); research.sources = trip.sources;
  request.mockResolvedValue(completion([call('truncated', 'submit_hotel_decision', proposal(trip))], 'length'));
  const reviewed = await decideHotel(trip, settings, new AbortController().signal, research);
  expect(reviewed.decision.status).toBe('insufficient'); expect(reviewed.decision.selectedKey).toBe('hotel-1:0'); expect(reviewed.decision.facts.length).toBeGreaterThan(5);
  trip.plan.hotelDecision = reviewed.decision; trip.draft.notes = '改为必须可以免费取消'; validateHotelDecisionSnapshot(trip);
  expect(trip.plan.hotelDecision.status).toBe('stale');
});

it('房型容量与床位口径有硬检查，床位按人数乘实际晚数计算，不能按整间低估', () => {
  const trip = fixture(); trip.draft.travelers = 3; trip.draft.roomCount = 1;
  expect(hotelHardConflicts(trip, 'hotel-1:0', collectHotelFacts(trip))).toContain('已读房型容量不足以容纳同行人数');
  const option = bookingOptionSchema.parse({ name: '女生四人间床位', price: 40, priceType: 'estimate', priceBasis: 'bed_night' });
  expect(hotelTotal(option, trip.draft, 2)).toBe(240);
  trip.plan.bookings[0].options[0] = { ...option, priceBasis: 'room_night' };
  trip.draft.notes = '不要合住床位';
  expect(hotelHardConflicts(trip, 'hotel-0:0', collectHotelFacts(trip)).join(' ')).toContain('不能按整间房计算');
  expect(hotelHardConflicts(trip, 'hotel-0:0', collectHotelFacts(trip)).join(' ')).toContain('独立房间');
});

it('接驳缺失不伪造分钟数或0元费用；模型预算为每日结果保留，比较不会挤占它', async () => {
  const trip = fixture(), session = new ApiSession('planning', '酒店比较保留额度', 'economy'); request.mockResolvedValue({});
  const signal = new AbortController().signal;
  for (let i = 0; i < 13; i++) await session.request('chat', { message: i }, signal, { essential: true });
  const research = new ResearchSession(settings, signal, () => {}); research.sources = trip.sources;
  request.mockClear();
  const reviewed = await decideHotel(trip, settings, signal, research, session, { keepModels: 1 });
  expect(request).not.toHaveBeenCalled(); expect(reviewed.decision.status).toBe('insufficient'); expect(reviewed.decision.commutes).toEqual([]);
  expect(reviewed.decision.gaps.join(' ')).toContain('每日行程');
});

it('完整规划先完成酒店综合比较再编排日期，已查非价格证据进入最终方案', async () => {
  const trip = fixture(); let dailyPrompt = '';
  request.mockImplementation(async (operation, payload) => {
    if (operation === 'search') return { results: trip.sources.map(source => ({ title: source.title, url: source.url, summary: '候选线索' })) };
    if (operation === 'read_page') { const source = trip.sources.find(source => source.url === payload.url)!; return { title: source.title, url: source.url, content: source.content, blocked: false, links: [] }; }
    expect(operation).toBe('chat');
    if (payload.tools?.some((tool: { function: { name: string } }) => tool.function.name === 'submit_hotel_decision')) return completion([call('choose-hotel', 'submit_hotel_decision', proposal(trip))]);
    if (payload.tools && !payload.messages.some((m:{role:string})=>m.role==='tool'))
      return completion([call('hotels','web_search',{topic:'hotel',query:'杭州 携程酒店'})]);
    if (payload.tools && !request.mock.calls.some(c=>c[0]==='read_page'))
      return completion(trip.sources.map((source,i)=>call('read'+i,'open_page',{url:source.url})));
    if (payload.tools) return { choices: [{ finish_reason: 'stop', message: { content: '已读两家酒店的实际正文，保留覆盖限制。' } }] };
    const last = payload.messages.at(-1).content as string;
    if (last.includes('只输出JSON方案总览')) { const { days: _days, ...metadata } = trip.plan; return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(metadata) } }] }; }
    dailyPrompt = last;
    return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ days: trip.plan.days.map(day => ({ ...day, items: [{ ...day.items[0], category: 'hotel', title: '入住', location: '原选酒店' }] })) }) } }] };
  });
  const generated = await generateTrip(trip.draft, { ...settings, hasAmapKey: false }, new AbortController().signal, () => {});
  expect(generated.plan.bookings.find(booking => booking.id === 'hotel-1')?.options[0].selected).toBe(true);
  expect(generated.plan.hotelDecision?.selectedKey).toBe('hotel-1:0'); expect(generated.plan.hotelDecision?.status).toBe('provisional');
  expect(dailyPrompt).toContain('hotelDecision'); expect(dailyPrompt).toContain('公园路20号'); expect(dailyPrompt).toContain('隔音');
  expect(generated.plan.days[0].items[0].location).toBe('公园安静酒店');
});

it('旧行程可局部提交酒店比较，其他费用、活动和已订状态保留；并发修改时拒绝覆盖', async () => {
  const trip = fixture(), research = new ResearchSession(settings, new AbortController().signal, () => {}); research.sources = trip.sources;
  request.mockResolvedValue(completion([call('choose', 'submit_hotel_decision', proposal(trip))]));
  const reviewed = await decideHotel(trip, settings, new AbortController().signal, research);
  const next = commitHotelReview(trip, reviewed.decision, research.sources, reviewed.geography, trip.updatedAt);
  expect(next.plan.bookings[1].options[0].selected).toBe(true); expect(next.plan.days).toEqual(trip.plan.days);
  expect(next.plan.budget.filter(row => row.category !== '住宿')).toEqual(trip.plan.budget.filter(row => row.category !== '住宿'));
  expect(next.bookedIds).toEqual(trip.bookedIds); expect(next.plan.hotelDecision?.status).toBe('provisional');
  expect(() => commitHotelReview({ ...trip, updatedAt: 'later-change' }, reviewed.decision, research.sources, reviewed.geography, trip.updatedAt)).toThrow('发生了变化');
});
