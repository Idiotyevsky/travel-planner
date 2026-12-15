import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingOptionSchema, type Place, type SavedTrip } from './types';
import { applyHotelPriceUpdate, applyHotelPolicyUpdate, hotelQuery, hotelQueryUrl, actualStayWindows, retainAdoptedHotelPrices } from './hotel-quotes';
import { hotelCandidates, selectHotelCandidate, hotelAdoptionProjection, needsHotelPriceCheck } from './hotels';
import { applyScopedHotelAdoption } from './hotel-adoption';
import { segmentLodgingLedger, staySegmentKey, assignSegmentHotel } from './lodging';
import { commitHotelReview } from './hotel-review';
import { collectHotelFacts, coreHotelDimensions, hotelDecisionInputKey, hotelHardConflicts } from './hotel-facts';
import { parseSavedTrip } from './storage';
import { includesAllTaxes } from './price-evidence';
import { checkPlan } from './validation';
import { checkRouteTimes, revalidateTrip } from './trip-validation';
import { dayRouteStops, routeDirectionQuery, placeLookupKey } from './route-map';
import { directionKey } from './directions';
import { writeFile } from 'node:fs/promises';
import type {HotelDecision} from './hotel-decision-schema';
const { request } = vi.hoisted(() => ({ request: vi.fn(() => { throw new Error('不得联网'); }) }));
vi.mock('../platform/bridge', () => ({ request }));

function fixture() {
  const trip = demoTrip(), dates = trip.plan.days.map(day => day.date);
  trip.draft.origin = '南京'; trip.draft.destination = '杭州'; trip.draft.travelers = 1; trip.draft.roomCount = 1; trip.draft.mustVisit = '';
  const booking = trip.plan.bookings.find(booking => booking.category === 'hotel')!;
  booking.id = 'hotel'; booking.city = '杭州'; booking.title = '杭州测试酒店'; booking.url = 'https://hotels.ctrip.com/hotels/123.html'; booking.sourceIds = [];
  booking.options = [bookingOptionSchema.parse({ name: '大床房', price: 90, priceBasis: 'room_night', priceType: 'estimate', selected: true, url: booking.url })];
  trip.plan.bookings = [booking]; trip.sources = []; trip.bookedIds = []; trip.plan.stay.nights = 2;
  trip.plan.stay.segments = dates.slice(0, 2).map((date, index) => ({ city: '杭州', checkIn: date, checkOut: dates[index + 1], bookingId: booking.id, optionIndex: 0 }));
  trip.plan.budget = [{ category: '住宿', amount: 180, note: '原估算' }];
  return trip;
}
function price(trip: SavedTrip, windowIndex: number, amount: number) {
  const window = actualStayWindows(trip)[windowIndex], query = hotelQuery(trip, 'hotel:0', window), id = `quote-${windowIndex}-${amount}`;
  const quote = `大床房 每晚¥${amount}`, taxQuote = '大床房 已含税费', cancellationQuote = '大床房 入住前一天18:00前免费取消';
  trip.sources.push({ id, kind: 'web', state: 'read', url: hotelQueryUrl(query), title: '杭州测试酒店', excerpt: quote, content: `${quote}\n${taxQuote}\n${cancellationQuote}`, queriedAt: new Date().toISOString(), hotelContext: { requested: query, observed: { ...query }, matched: true } });
  applyHotelPriceUpdate(trip, { key: 'hotel:0', sourceId: id, price: amount, basis: 'room_night', kind: 'trip_quote', quote, taxQuote, cancellationQuote });
}

it('酒店提案引用失效或候选不存在时拒绝提交，原行程与账本完全保留',()=>{
 const trip=fixture(),before=JSON.stringify(trip),segmentKey=staySegmentKey(trip.plan.stay.segments![0]);
 const decision:HotelDecision={version:1,segmentKey,inputKey:hotelDecisionInputKey(trip,segmentKey),decidedAt:new Date().toISOString(),status:'provisional',selectedKey:'missing:0',reason:'测试提交边界',facts:[],comparisons:[],commutes:[],gaps:[],requirements:[]};
 expect(()=>commitHotelReview(trip,decision,trip.sources,{},trip.updatedAt)).toThrow('候选');
 decision.selectedKey='hotel:0';decision.facts=[{id:'F1',candidateKey:'hotel:0',dimension:'quality',text:'安静',quote:'不存在的原文',sourceId:'missing',observedAt:new Date().toISOString(),scope:'property'}];
 expect(()=>commitHotelReview(trip,decision,trip.sources,{},trip.updatedAt)).toThrow('依据');
 expect(JSON.stringify(trip)).toBe(before);
});

it.each(['大床房 不含税费', '大床房 未含服务费', '大床房 含税，服务费另收', '大床房 部分税费另计', '大床房 不包含税金'])('拒绝含税保证的否定或部分条件：%s', text => expect(includesAllTaxes(text)).toBe(false));

it('日期报价往返存档与导出视图保留各段100、200，原对象不被读取修改', () => {
  const trip = fixture(); price(trip, 0, 100); price(trip, 1, 200);
  const original = JSON.stringify(trip), reopened = parseSavedTrip(JSON.parse(original));
  expect(segmentLodgingLedger(reopened.plan, reopened.draft).amount).toBe(300);
  const prices = reopened.plan.stay.segments!.map(segment => hotelCandidates(reopened, staySegmentKey(segment))[0].option.price);
  expect(prices).toEqual([100, 200]); expect(JSON.stringify(trip)).toBe(original); expect(request).not.toHaveBeenCalled();
});

it('单个住宿段的酒店比较提交使用原房型身份，不把投影对象写成负索引', () => {
  const trip = fixture(); trip.plan.stay.segments = trip.plan.stay.segments!.slice(0,1); trip.plan.stay.nights=1;
  trip.kind = 'ai';
  const alternate = structuredClone(trip.plan.bookings[0]);
  Object.assign(alternate, { id: 'alternate', title: '杭州备选酒店', url: 'https://hotels.ctrip.com/hotels/124.html' });
  alternate.options[0].price = 110;
  alternate.options[0].selected = false;
  trip.plan.bookings.push(alternate);
  trip.sources = trip.plan.bookings.map(booking => {
    const id = `address-${booking.id}`;
    booking.sourceIds = [id];
    booking.options[0].sourceIds = [id];
    booking.options[0].url = booking.url;
    return { id, kind: 'web', state: 'read', url: booking.url, title: booking.title, excerpt: '', queriedAt: new Date().toISOString(),
      content: `${booking.title}\n酒店地址：杭州市西湖区公园路20号\n大床房 1张1.8米大床 可住2人 每晚${booking.options[0].price}元 预订` };
  });
  const segmentKey = staySegmentKey(trip.plan.stay.segments[0]);
  const facts = collectHotelFacts(trip, segmentKey);
  const comparisons: HotelDecision['comparisons'] = hotelCandidates(trip, segmentKey).map(candidate => ({
    key: candidate.key, fit: 'tradeoff', tradeoff: '比较已有房费和地址',
    factors: coreHotelDimensions.map(dimension => {
      const fact = facts.find(item => item.candidateKey === candidate.key && item.dimension === dimension);
      return { dimension, verdict: fact ? 'tradeoff' : 'unknown', factIds: fact ? [fact.id] : [], assessment: fact?.text || '需要补查' };
    }),
  }));
  const next = commitHotelReview(trip, {version:1,segmentKey,inputKey:hotelDecisionInputKey(trip,segmentKey),decidedAt:new Date().toISOString(),status:'provisional',selectedKey:'hotel:0',reason:'依据当前酒店与预算暂选，指定日期尚未核实',facts,comparisons,commutes:[],gaps:[],requirements:[]},trip.sources,{},trip.updatedAt);
  expect(next.plan.stay.segments![0].optionIndex).toBe(0); expect(next.plan.bookings[0].options[0].selected).toBe(true);
  const before=JSON.stringify(trip.plan);
  expect(()=>assignSegmentHotel(trip.plan,trip.plan.bookings[0],-1,segmentKey)).toThrow('房型引用无效'); expect(JSON.stringify(trip.plan)).toBe(before);
});

it('新报价保存为观察，采用第二段时只变第二段，预览与实算一致', () => {
  const previous = fixture(), next = structuredClone(previous); price(next, 0, 100); price(next, 1, 200);
  retainAdoptedHotelPrices(previous, next);
  expect(segmentLodgingLedger(next.plan, next.draft).amount).toBe(180);
  const secondKey = staySegmentKey(next.plan.stay.segments![1]), candidate = hotelCandidates(next, secondKey)[0];
  expect(candidate.option.price).toBe(90); expect(candidate.option.observedPrice?.price).toBe(200);
  expect(hotelAdoptionProjection(next, candidate)?.total).toBe(290);
  const adopted = selectHotelCandidate(next, 'hotel', 0, next.updatedAt, secondKey);
  expect(segmentLodgingLedger(adopted.plan, adopted.draft).amount).toBe(290);
  expect(hotelCandidates(adopted, staySegmentKey(adopted.plan.stay.segments![0]))[0].option.price).toBe(90);
  expect(hotelCandidates(adopted, secondKey)[0].option.observedPrice).toBeUndefined();
});

it('采用第二段新报价不改第一段的旧版房型回退价', () => {
  const previous = fixture(), observed = structuredClone(previous);
  price(observed, 1, 200);
  retainAdoptedHotelPrices(previous, observed);
  const [first, second] = observed.plan.stay.segments!;
  const intent = { bookingId: 'hotel', optionIndex: 0, segmentKey: staySegmentKey(second) };
  expect(hotelCandidates(observed, staySegmentKey(first))[0].option.observedPrice).toBeUndefined();
  const latest = { ...observed, packedItems: ['身份证'] };
  const next = applyScopedHotelAdoption(observed, latest, intent);
  expect(next.packedItems).toEqual(['身份证']);
  expect(next.plan.bookings[0].options[0].price).toBe(90);
  expect(next.plan.bookings[0].options[0].stayPrices?.map(value => [value.checkIn, value.price])).toEqual([[second.checkIn, 200]]);
  expect(hotelCandidates(next, staySegmentKey(first))[0].option.price).toBe(90);
  expect(segmentLodgingLedger(next.plan, next.draft).amount).toBe(290);
});

it('严格住宿上限按正在比较的日期段判断', () => {
  const trip = fixture(), [first, second] = trip.plan.stay.segments!;
  trip.draft.hotelNightlyBudget = 100; trip.draft.hotelBudgetStrict = true;
  price(trip, 0, 90);
  price(trip, 1, 200);
  expect(hotelHardConflicts(trip, 'hotel:0', [], staySegmentKey(first))).toEqual([]);
  expect(hotelHardConflicts(trip, 'hotel:0', [], staySegmentKey(second))).toContain('房费未能满足明确的住宿硬上限');
});

it('采用最新预算上的目标房型，保留另一个住宿段、路线资料和实付记录', () => {
  const observed = fixture(), [first, second] = observed.plan.stay.segments!;
  const original = observed.plan.bookings[0];
  const hotel = (id: string, city: string, price: number, selected = false) => ({
    ...structuredClone(original), id, city, title: `${city}${id}酒店`, url: '',
    options: [bookingOptionSchema.parse({ name: '大床房', price, priceBasis: 'room_night', priceType: 'estimate', selected })],
  });
  first.city = '苏州'; first.bookingId = 'first';
  observed.plan.bookings.push(hotel('first', '苏州', 90, true), hotel('first-new', '苏州', 130), hotel('second-new', '杭州', 180));
  observed.plan.nightAssignments = [first, second].map(segment => ({ date: segment.checkIn, bookingId: segment.bookingId!, city: segment.city, kind: 'hotel', note: '' }));
  const existing = observed.plan.days[0].items.find(item => item.category === 'hotel')!;
  observed.plan.days[1].items.push({ ...existing, start: '19:00', end: '19:30', title: '退房', location: 'first酒店', bookingId: 'first' });
  const latest = selectHotelCandidate(observed, 'first-new', 0, observed.updatedAt, staySegmentKey(first));
  latest.packedItems = ['身份证'];
  latest.bookedIds = ['first-new'];
  latest.bookingPayments = [{ key: 'first-payment', bookingId: 'first-new', title: '已付首段', category: 'hotel', amountMinor: 13000, recordedAt: latest.updatedAt }];
  latest.plan.budget.push({ category: '餐饮', amount: 500, note: '其他窗口新确定的餐费' });
  latest.placeLookups = { '苏州首段': { checkedAt: latest.updatedAt, candidates: [] } };
  latest.directions = { '苏州首段': { mode: 'driving', status: 'ready', queriedAt: latest.updatedAt, duration: 360, distance: 500, message: '', parts: [] } };
  const result = applyScopedHotelAdoption(observed, latest, { bookingId: 'second-new', optionIndex: 0, segmentKey: staySegmentKey(second) });
  expect(result.plan.stay.segments?.map(segment => segment.bookingId)).toEqual(['first-new', 'second-new']);
  expect(result.plan.nightAssignments?.map(night => night.bookingId)).toEqual(['first-new', 'second-new']);
  expect(result.plan.days[0]).toEqual(latest.plan.days[0]);
  expect(result.plan.days[1].items.at(-1)).toEqual(latest.plan.days[1].items.at(-1));
  expect(result.plan.budget).toEqual(expect.arrayContaining([expect.objectContaining({ category: '餐饮', amount: 500 }), expect.objectContaining({ category: '住宿', amount: 310 })]));
  expect(result.plan.budgetStrategy?.allocations).toEqual(expect.arrayContaining([expect.objectContaining({ category: 'lodging', selected: 310 }), expect.objectContaining({ category: 'food', selected: 500 })]));
  expect(result).toMatchObject({ packedItems: latest.packedItems, bookedIds: latest.bookedIds, bookingPayments: latest.bookingPayments, placeLookups: latest.placeLookups, directions: latest.directions, routeNeedsReview: true });
});

it('拒绝被改写的选中住宿段和报价原文，拒绝替换已付款房型', () => {
  const base = fixture(), observed = structuredClone(base);
  price(observed, 1, 200);
  retainAdoptedHotelPrices(base, observed);
  const second = observed.plan.stay.segments![1];
  const intent = { bookingId: 'hotel', optionIndex: 0, segmentKey: staySegmentKey(second) };
  const latest = structuredClone(observed);
  latest.sources[0].content = '原文已更新';
  expect(() => applyScopedHotelAdoption(observed, latest, intent)).toThrow(expect.objectContaining({ code: 'trip_object_conflict' }));
  latest.plan.stay.segments!.pop();
  expect(() => applyScopedHotelAdoption(observed, latest, intent)).toThrow(expect.objectContaining({ code: 'trip_object_conflict' }));
  observed.bookingPayments = [{ key: 'target-payment', bookingId: 'hotel', title: '已付订金', category: 'hotel', amountMinor: 1000, recordedAt: observed.updatedAt }];
  expect(() => applyScopedHotelAdoption(observed, observed, intent)).toThrow('已有实付记录');
  expect(segmentLodgingLedger(observed.plan, observed.draft).amount).toBe(180);
});

it('已读携程但未取得适用条件的候选仍需提供补查入口', () => {
  const trip = fixture(); trip.sources = [{ id: 'S1', title: '酒店介绍', url: trip.plan.bookings[0].url, kind: 'web', state: 'read', queriedAt: new Date().toISOString(), excerpt: '登录看低价', content: '酒店介绍，登录看低价' }];
  trip.plan.bookings[0].sourceIds = ['S1'];
  expect(needsHotelPriceCheck(hotelCandidates(trip, staySegmentKey(trip.plan.stay.segments![0]))[0], trip)).toBe(true);
});
it('补政策写回对应日期段，不能丢在只读候选视图或串到另一段', () => {
  const trip = fixture(); price(trip,0,100); price(trip,1,200);
  applyHotelPolicyUpdate(trip,{ key:'hotel:0',sourceId:'quote-0-100',quote:'大床房 入住前一天18:00前免费取消',scope:'room' });
  const first = hotelCandidates(trip,staySegmentKey(trip.plan.stay.segments![0]))[0], second = hotelCandidates(trip,staySegmentKey(trip.plan.stay.segments![1]))[0];
  expect(first.option.policyObservation?.dateBound).toBe(true); expect(first.option.policyObservation?.sourceId).toBe('quote-0-100');
  expect(second.option.policyObservation?.sourceId).not.toBe('quote-0-100'); expect(segmentLodgingLedger(trip.plan,trip.draft).amount).toBe(300);
});
it('只有第一段政策时，尚无报价的第二段不能继承日期保证', () => {
  const trip = fixture(); price(trip,0,100);
  applyHotelPolicyUpdate(trip,{key:'hotel:0',sourceId:'quote-0-100',quote:'大床房 入住前一天18:00前免费取消',scope:'room'});
  const second = hotelCandidates(trip,staySegmentKey(trip.plan.stay.segments![1]))[0];
  expect(second.option.policyObservation?.dateBound).not.toBe(true);
});

it('显式每晚安排有缺项时不能依靠旧全程晚数蒙混通过', () => {
  const trip = fixture(); trip.plan.nightAssignments = [{ date: trip.plan.days[0].date, city: '杭州', kind: 'hotel', bookingId: 'hotel', note: '' }];
  expect(checkPlan(trip.plan, trip.draft).some(check => check.severity === 'error' && check.message.includes(trip.plan.days[1].date))).toBe(true);
});

it('未得到用户依据不能自行用住宿自理填夜晚', () => {
  const trip = fixture(); trip.plan.nightAssignments = trip.plan.days.slice(0,-1).map(day => ({ date: day.date, city: '杭州', kind: 'self_arranged', note: '自行安排' }));
  expect(checkPlan(trip.plan, trip.draft).some(check => check.message.includes('需求没有相应依据'))).toBe(true);
});

function routeFixture() {
  const trip = fixture(); trip.draft.destination = '杭州'; trip.plan.bookings = []; trip.plan.stay.segments = []; trip.plan.days = [trip.plan.days[0]];
  trip.draft.endDate = trip.draft.startDate;
  trip.plan.days[0].city = '杭州';
  trip.plan.days[0].items = ['甲景点','乙景点'].map((name,index) => ({ start: index ? '10:30' : '09:00', end: index ? '12:00' : '10:00', title: name+'游览', category: 'sight', description: '', location: name, transport: '驾车', cost: 0, sourceIds: [] }));
  trip.placeLookups = Object.fromEntries(['甲景点','乙景点'].map((name,index) => {
    const place: Place = { id:name, name, city:'杭州市', address:name+'路1号', longitude:120+index*.1,latitude:30,provider:'amap',coordinateSystem:'gcj02' };
    return [placeLookupKey(name), { checkedAt:new Date().toISOString(),candidates:[place],selectedId:name,selection:'manual' as const }];
  }));
  const stops = dayRouteStops(trip,0), query = routeDirectionQuery(trip,stops[0],stops[1])!;
  trip.directions = { [directionKey(query)]: { mode:'driving',status:'ready',queriedAt:new Date().toISOString(),duration:5400,distance:50000,message:'',parts:[{kind:'driving',name:'真实道路',path:[[120,30],[120.1,30]]}] } };
  return trip;
}
it('真实路程90分钟而日程30分钟，独立检查发现60分钟缺口', () => {
  const trip = routeFixture(); const checks = checkRouteTimes(trip);
  expect(checks.some(check => check.code === 'route_time_conflict' && check.message.includes('缺少60分钟'))).toBe(true);
  expect(revalidateTrip(trip).status).toBe('needs_review');
});
it('更新保存的真实耗时后移除旧冲突，全程不外发请求', () => {
  const trip = revalidateTrip(routeFixture()); Object.values(trip.directions!)[0].duration = 1200;
  expect(revalidateTrip(trip).checks.some(check => check.code === 'route_time_conflict')).toBe(false);
  expect(request).not.toHaveBeenCalled();
});
it('过期轨迹继续显示但旧耗时不冒充最新可行性保证', () => {
  const trip = routeFixture(); Object.values(trip.directions!)[0].queriedAt = '2020-01-01T00:00:00.000Z';
  expect(checkRouteTimes(trip).map(check=>check.code)).toEqual(['route_time_stale']);
  expect(Object.values(trip.directions!)[0].parts).toHaveLength(1);
});

it('离线界面夹具从已通过的分段报价与采用逻辑生成', async () => {
  if (process.env.SHITU_QA_UI !== '1') return;
  const previous = fixture(); price(previous,0,100); price(previous,1,200);
  previous.plan.title = '分段报价联动验收 · 合成资料'; previous.id = 'qa-repair-0326'; previous.plan.budget[0].amount = 300;
  const next = structuredClone(previous); price(next,1,220); retainAdoptedHotelPrices(previous,next);
  next.plan.summary = '本地合成资料：第一段100元，第二段200元；第二段新报价220元，采用后全程应从300变320。不会请求外部服务。';
  await writeFile('artifacts/repair-0326/ui-sample.json',JSON.stringify(next,null,2));
});
