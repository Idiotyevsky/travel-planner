import {it,expect} from 'vitest';
import {demoTrip} from './demo';
import {reconcileBookingCosts} from './booking-ledger';
import {hotelCandidates,selectHotelCandidate} from './hotels';
import {hotelReadiness} from './hotel-readiness';
import {validateHotelEstimate} from './hotel-estimate';
import {applyHotelPriceUpdate,hotelQuery} from './hotel-quotes';
import {bookingOptionSchema} from './types';
import {collectHotelFacts,hotelHardConflicts} from './hotel-facts';
import {fixedEventChecks} from './fixed-events';
import {hasYuanPrice} from './price-evidence';
import {hotelRoomPassages} from './hotel-room-evidence';
import {parseJson} from './validation';
import {convertedPriceIssue,checkPriceCurrencies} from './price-currency';
import {hotelFactContext} from './hotel-fact-context';
import type {HotelFact} from './hotel-decision-schema';
import {parseSchedulePatch} from './overview-parser';
import {missingRequiredPlaces} from './plan-consistency';
import {hotelRoomPriceIssue} from './hotel-quotes';
import {hotelFactRef,expandHotelFactRef,modelHotelFacts} from './hotel-fact-refs';
import {parseToolArguments} from './tool-result';
import {factValidity} from './evidence-freshness';
import {hotelPriceSamples} from './hotel-price-samples';
import {hotelEstimateUpdate} from './hotel-estimate';
import {parseSavedTrip} from './storage';
function fixture(){
 const trip=demoTrip();trip.kind='ai';trip.draft.travelers=1;trip.draft.roomCount=1;
 const booking=trip.plan.bookings.find(b=>b.category==='hotel')!;booking.title='杭州安静酒店';booking.city='杭州';booking.url='https://hotels.ctrip.com/hotels/123.html';booking.sourceIds=['S1'];booking.options=[bookingOptionSchema.parse({name:'阳光大床房',price:180,priceType:'estimate',priceBasis:'room_night',selected:true,sourceIds:['S1'],url:booking.url})];
 trip.plan.bookings=[booking];trip.plan.stay.segments=[{city:'杭州',checkIn:trip.draft.startDate,checkOut:trip.draft.endDate,bookingId:booking.id,optionIndex:0}];
 trip.sources=[{id:'S1',title:booking.title,url:booking.url,kind:'web',state:'read',queriedAt:new Date().toISOString(),excerpt:'',content:'杭州安静酒店\n酒店地址：杭州西湖区公园路20号\n阳光大床房 1张1.8米大床 可住2人 每晚180元 预订\n双床房 每晚250元'}];return trip;
}
it('combined investigation histories over one hundred events remain recoverable without truncation',()=>{
 const t=fixture();
 t.research=Array.from({length:201},(_,index)=>({id:`event-${index}`,title:'酒店调查',tool:'open_page',status:'success' as const,detail:'已读公开资料',startedAt:new Date().toISOString(),initiatedBy:'system' as const}));
 expect(parseSavedTrip(JSON.parse(JSON.stringify(t))).research).toEqual(t.research);
});
it('same ticket uses one amount across candidate, budget and bound daily activity',()=>{
 const t=fixture(),b=t.plan.bookings[0];b.category='ticket';b.title='南越王博物院王墓展区门票';b.options[0]=bookingOptionSchema.parse({name:'王墓展区全票',price:null,selected:true,sourceIds:['S1']});t.sources[0].content=undefined;t.sources[0].state='discovered';t.sources[0].excerpt='王墓展区全票10元';
 t.plan.budget=[{category:'门票',amount:10,note:'',items:[{label:'南越王博物院王墓展区全票',unitPrice:10,quantity:1,basis:'S1公开资料全票10元'}]}];t.plan.days[0].items[0].bookingId=b.id;
 reconcileBookingCosts(t.plan,t.sources,t.draft);expect(b.options[0].price).toBe(10);expect(b.options[0].priceType).toBe('estimate');expect(t.plan.days[0].items[0].cost).toBe(10);expect(t.plan.budget[0].items![0].costId).toBe(b.options[0].costId);
});
it('a rejected mismatched price cannot be resurrected from the ledger',()=>{
 const t=fixture(),b=t.plan.bookings[0];b.category='ticket';b.options[0].price=null;b.options[0].appliesTo='候选金额与引用原文不符，错误金额未作为规划估算采用';t.plan.budget=[{category:'门票',amount:180,note:'',items:[{label:b.options[0].name,unitPrice:180,quantity:1}]}];reconcileBookingCosts(t.plan,t.sources,t.draft);expect(b.options[0].price).toBeNull();
 expect(t.plan.budget[0].amount).toBeNull();expect(t.plan.budget[0].unpricedItems).toHaveLength(1);
});
it('room matching ignores filter labels but accepts evidenced bed annotations',()=>{
 const content='含早餐大床房双床房免费取消立即确认大床房1张1.5米双人床房间详情今日价格¥333¥327预订高级大床房1张1.8米大床¥363预订';
 expect(hotelRoomPassages(content,'大床房（1.5米床）')).toEqual(['大床房1张1.5米双人床房间详情今日价格¥333¥327预订']);
 expect(hotelRoomPassages(content,'大床房（1.8米床）')).toEqual([]);
 expect(hotelRoomPassages(content,'不存在的大床房')).toEqual([]);
 expect(hotelRoomPriceIssue('大床房（1.5米床）',{...fixture().sources[0],content},'大床房1张1.5米双人床房间详情今日价格¥333¥327',327,'room_night')).toBeUndefined();
});

it('independent schedule corrections survive an invalid optional overnight field',()=>{
 const t=fixture(),result=parseSchedulePatch({days:t.plan.days,nightAssignments:[{date:t.draft.startDate,hotel:'不是合法逐夜记录'}]});
 expect(result.patch.days).toEqual(t.plan.days);expect(result.patch.nightAssignments).toBeUndefined();expect(result.warnings).toHaveLength(1);
 expect(()=>parseSchedulePatch({nightAssignments:[{}]})).toThrow('逐夜归属');
});

it('scenic-area designation does not hide a real sub-area visit or count a different one',()=>{
 const t=fixture();t.draft.mustVisit='西湖湖滨';t.plan.days=[{...t.plan.days[0],items:[{...t.plan.days[0].items[0],category:'sight',title:'湖滨公园游览',location:'杭州西湖风景名胜区-湖滨公园'}]}];
 expect(missingRequiredPlaces(t.plan,t.draft)).toEqual([]);t.plan.days[0].items[0].location='杭州西湖风景名胜区-断桥';expect(missingRequiredPlaces(t.plan,t.draft)).toEqual(['西湖湖滨']);
});
it('recovering a missing array bracket preserves plan sections without inventing bookings',()=>{
 const result=parseJson('{"title":"杭州","bookings":[{"title":"酒店","options":[]},"stay":{"nights":1},"packing":["雨伞"],"fixedEvents":[]}') as Record<string,unknown>;
 expect(result.bookings).toEqual([{title:'酒店',options:[]}]);expect(result.stay).toEqual({nights:1});expect(result.packing).toEqual(['雨伞']);expect(result.fixedEvents).toEqual([]);
});
it('foreign price conversion needs product evidence and rate evidence and preserves cents',()=>{
 const t=fixture(),o=t.plan.bookings[0].options[0];o.price=73.6;o.sourceIds=['S1'];t.sources[0].content='成人票澳门元80';t.sources.push({...t.sources[0],id:'FX',content:'参考汇率100澳门元=92人民币'});
 o.priceOrigin={amount:80,currency:'MOP',sourceId:'S1',quote:'成人票澳门元80',rateToCny:0.92,rateBase:100,rateSourceId:'FX',rateQuote:'100澳门元=92人民币',observedAt:new Date().toISOString()};
 expect(convertedPriceIssue(o,t.sources)).toBeUndefined();o.price=80;expect(convertedPriceIssue(o,t.sources)).toContain('金额');o.price=73.6;t.sources[0].content='另一个产品澳门元8';expect(convertedPriceIssue(o,t.sources)).toContain('原币');
});
it('an excluded foreign amount is an explicit delivery gap, while an unsupported amount remains an error',()=>{
 const t=fixture(),o=t.plan.bookings[0].options[0];
 o.priceOrigin={amount:80,currency:'MOP',sourceId:'S1',quote:'成人票澳门元80',rateToCny:0.9,rateBase:1,rateSourceId:'S1',rateQuote:'未查询汇率',observedAt:new Date().toISOString()};
 t.sources[0].content='成人票澳门元80';o.price=72;
 expect(checkPriceCurrencies(t.plan,t.sources)[0].severity).toBe('error');
 o.price=null;o.priceType='unknown';
 expect(checkPriceCurrencies(t.plan,t.sources)[0]).toMatchObject({severity:'warning',code:'currency_conversion_missing'});
 expect(checkPriceCurrencies(t.plan,t.sources)[0].message).toContain('未计入预算');
 expect(o.priceOrigin.amount).toBe(80);
});
it('real room with matching local price is usable; hypothetical room is not',()=>{
 const t=fixture();expect(hotelReadiness(t,hotelCandidates(t)[0]).adoptable).toBe(true);t.plan.bookings[0].options[0].name='标准客房（同店比价参考）';expect(hotelReadiness(t,hotelCandidates(t)[0]).adoptable).toBe(false);
 t.plan.bookings[0].options[0].selected=false;t.plan.stay.segments![0].bookingId=undefined;expect(()=>selectHotelCandidate(t,t.plan.bookings[0].id,0)).toThrow(/不能采用/);
});
it('another room price is not evidence for this room',()=>{
 const t=fixture();t.plan.bookings[0].options[0].price=250;expect(hotelReadiness(t,hotelCandidates(t)[0]).adoptable).toBe(false);
});
it('a search snippet is retained as a lead and cannot authorize a room selection',()=>{
 const t=fixture();t.sources[0].state='discovered';expect(hotelReadiness(t,hotelCandidates(t)[0]).adoptable).toBe(false);
});
it('strict nightly limit is enforced while a target remains a preference',()=>{
 const t=fixture();t.draft.hotelNightlyBudget=100;expect(hotelHardConflicts(t,hotelCandidates(t)[0].key,collectHotelFacts(t))).toEqual([]);t.draft.hotelBudgetStrict=true;expect(hotelHardConflicts(t,hotelCandidates(t)[0].key,collectHotelFacts(t)).join()).toContain('硬上限');
 expect(hotelReadiness(t,hotelCandidates(t)[0]).adoptable).toBe(false);
 t.plan.stay.segments![0].bookingId=undefined;t.plan.bookings[0].options[0].selected=false;
 expect(()=>selectHotelCandidate(t,t.plan.bookings[0].id,0)).toThrow('硬上限');
});

it('flattened photo counters do not hide evidenced rooms or invent occupancy',()=>{
 const rows=hotelRoomPassages('筛选舒适单人房舒适单人房51张1米单人床房间详情可住1人每晚¥90预订精品单人房¥95','舒适单人房');
 expect(rows).toHaveLength(1);expect(rows[0]).toContain('¥90');expect(rows[0]).not.toContain('¥95');
});

it('limited fact context keeps each hotel and surfaces risks beyond a long preamble',()=>{
 const base:HotelFact={id:'a',candidateKey:'h1:0',dimension:'quality',scope:'property',sourceId:'S1',observedAt:'2026-10-28T00:00:00.000Z',quote:'',text:''};
 const facts=Array.from({length:20},(_,i)=>({...base,id:`a${i}`,text:'干净'.repeat(200),quote:'干净'}));
 facts.push({...base,id:'risk',candidateKey:'h2:0',quote:'隔音差',text:'酒店环境介绍'.repeat(100)+'隔音差，夜里临街有噪音'});
 const context=hotelFactContext(facts,[],1800);
 expect(context.some(f=>f.candidateKey==='h1:0')).toBe(true);
 expect(context.find(f=>f.id==='risk')?.text).toContain('隔音差');
});

it('short fact references stay stable across added facts and never invent missing citations',()=>{
 const facts=collectHotelFacts(fixture()),first=facts[0],ref=hotelFactRef(first.id);
 expect(expandHotelFactRef(ref,[...facts].reverse())).toBe(first.id);
 expect((modelHotelFacts(first) as HotelFact).sourceId).toBe(first.sourceId);
 expect(hotelFactRef(first.id)).toBe(ref);expect(()=>expandHotelFactRef('Fmissing',facts)).toThrow('不存在');
});

it('tool argument punctuation can be recovered without changing quoted observations',()=>{
 const parsed=parseToolArguments('{"assessment":"页面显示"舒适单人房"，床宽1米", "amount":90}') as Record<string,unknown>;
 expect(parsed.amount).toBe(90);expect(parsed.assessment).toContain('舒适单人房');
 const nested=parseToolArguments('{"factors":[{"assessment":"38条点评26推荐；但"房间较小"6次、差评12条。","price":175},{"assessment":"隔音一般","price":232}]}') as {factors:Array<{assessment:string;price:number}>};
 expect(nested.factors[0].assessment).toBe('38条点评26推荐；但"房间较小"6次、差评12条。');expect(nested.factors.map(f=>f.price)).toEqual([175,232]);
});
it('a comparison estimate is calculated from distinct public samples and stays scoped',()=>{
 const t=fixture();t.sources.push({...t.sources[0],id:'S2',url:'https://hotels.ctrip.com/hotels/456.html',title:'杭州另家酒店',content:'杭州另家酒店 大床房 每晚220元'});
 const key=hotelCandidates(t)[0].key,estimate={amount:200,low:180,high:220,currency:'CNY',basis:'room_night',method:'comparable_properties',scope:'room',reason:'同城同档独立房间样本，实际日期价格可能变化',checkIn:t.draft.startDate,checkOut:t.draft.endDate,adults:1,rooms:1,checkedAt:new Date().toISOString(),evidence:[{sourceId:'S1',quote:'阳光大床房 1张1.8米大床 可住2人 每晚180元',amount:180},{sourceId:'S2',quote:'杭州另家酒店 大床房 每晚220元',amount:220}]};
 expect(validateHotelEstimate(t,key,estimate).amount).toBe(200);expect(()=>validateHotelEstimate(t,key,{...estimate,amount:100})).toThrow();expect(()=>validateHotelEstimate(t,key,{...estimate,adults:2})).toThrow();
 applyHotelPriceUpdate(t,{key,estimate,sourceId:'S1',quote:estimate.evidence[0].quote,price:200,kind:'estimate',basis:'room_night',estimateReason:estimate.reason,cancellationQuote:'',taxQuote:''});expect(hotelCandidates(t)[0].option.price).toBe(200);expect(hotelReadiness(t,hotelCandidates(t)[0]).adoptable).toBe(true);
 const old=new Date(Date.now()-8*86400000).toISOString();t.sources.forEach(s=>s.queriedAt=old);const historical={...estimate,checkedAt:old};
 expect(()=>validateHotelEstimate(t,key,historical)).toThrow();expect(validateHotelEstimate(t,key,historical,true).amount).toBe(200);
});
it('yesterday’s public room sample can support a forecast without becoming a current quote',()=>{
 const t=fixture(),key=hotelCandidates(t)[0].key;
 t.sources[0].queriedAt=new Date(Date.now()-86400000).toISOString();
 const estimate={amount:180,low:180,high:180,currency:'CNY',basis:'room_night',method:'same_property_reference',scope:'room',reason:'昨天读取的同房型公开参考价，用于估算而非本次日期报价',checkIn:t.draft.startDate,checkOut:t.draft.endDate,adults:1,rooms:1,checkedAt:new Date().toISOString(),evidence:[{sourceId:'S1',quote:'阳光大床房 1张1.8米大床 可住2人 每晚180元',amount:180}]};
 expect(validateHotelEstimate(t,key,estimate).amount).toBe(180);
 expect(factValidity(t.sources[0],'price').fresh).toBe(false);
 t.sources[0].queriedAt=new Date(Date.now()-8*86400000).toISOString();
 expect(()=>validateHotelEstimate(t,key,estimate)).toThrow('近7天');
 t.sources[0].queriedAt=new Date(Date.now()+86400000).toISOString();
 expect(()=>validateHotelEstimate(t,key,estimate)).toThrow();
});
it('a sample reference keeps the exact receipt and rejects invented or foreign prices',()=>{
 const t=fixture(),key=hotelCandidates(t)[0].key,samples=hotelPriceSamples(t);
 expect(samples.map(s=>[s.room,s.amount])).toEqual([['阳光大床房',180],['双床房',250]]);
 const input={key,checkIn:t.draft.startDate,checkOut:t.draft.endDate,method:'same_property_reference',scope:'room',basis:'room_night',reason:'同店同房型实际每晚参考样本，日期价格可能变化',sampleIds:[samples[0].id]};
 const update=hotelEstimateUpdate(t,input);
 expect(update.price).toBe(180);expect(update.quote).toBe(samples[0].quote);
 expect(()=>hotelEstimateUpdate(t,{...input,sampleIds:[samples[1].id]})).toThrow('其他房型');
 expect(hotelEstimateUpdate(t,{...input,scope:'property',sampleIds:[samples[1].id]}).price).toBe(250);
 expect(()=>hotelEstimateUpdate(t,{...input,sampleIds:['Pnotfound']})).toThrow();
 t.sources[0].content='阳光大床房 每晚澳门元180';expect(hotelPriceSamples(t)).toEqual([]);
 t.sources[0].content='阳光大床房 每晚180元押金500元';expect(hotelPriceSamples(t)).toEqual([]);
});
it('legacy grouped alternatives query their own property, not the parent hotel',()=>{
 const t=fixture();t.plan.bookings[0].options[0].url='https://hotels.ctrip.com/hotels/456.html';t.plan.bookings[0].options[0].sourceIds=[];expect(hotelQuery(t,hotelCandidates(t)[0].key,{...t.plan.stay.segments![0],nights:2}).propertyId).toBe('456');
});
it('fixed meetings are checked against original wording and daily coverage',()=>{
 const t=fixture();const date=t.draft.startDate;t.draft.notes=`${date}在杭州浙江展览馆开会，当天不安排观光`;t.plan.fixedEvents=[{date,title:'参加会议',city:'杭州',location:'浙江展览馆',sourceText:t.draft.notes,noSightseeing:true}];expect(fixedEventChecks(t.plan,t.draft).some(c=>c.code==='fixed_event_missing')).toBe(true);t.plan.fixedEvents[0].location='虚构会馆';expect(fixedEventChecks(t.plan,t.draft).some(c=>c.code==='fixed_event_evidence')).toBe(true);
});

it('a researched address annotation does not change the verified meeting identity',()=>{
 const t=fixture(),date=t.draft.startDate;t.draft.notes=`${date}在浙江展览馆开会，15:00到17:00，当天不安排观光`;
 t.plan.fixedEvents=[{date,title:'开会',city:'杭州',location:'浙江展览馆（补充地址不用于验证用户约束）',sourceText:t.draft.notes,noSightseeing:true}];
 t.plan.days=[{date,theme:'参会',items:[{...t.plan.days[0].items[0],category:'sight',title:'开会',location:'浙江展览馆',start:'15:00',end:'17:00'}]}];
 expect(fixedEventChecks(t.plan,t.draft)).toEqual([]);
 t.plan.fixedEvents[0].location='另一会馆（浙江展览馆附近）';expect(fixedEventChecks(t.plan,t.draft).some(c=>c.code==='fixed_event_evidence')).toBe(true);
});
it('foreign currency is never treated as the same numeric CNY amount',()=>{
 expect(hasYuanPrice('澳门元80元',80)).toBe(false);expect(hasYuanPrice('MOP 80元',80)).toBe(false);expect(hasYuanPrice('人民币80元',80)).toBe(true);
});


