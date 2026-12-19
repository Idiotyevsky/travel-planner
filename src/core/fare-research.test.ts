import {expect,it,vi} from 'vitest';
import {emptyDraft,bookingOptionSchema,type Source} from './types';
import {includeFreeReservations} from './booking-price-validation';
import {reconcileBookingCosts} from './booking-ledger';
import {demoTrip} from './demo';
import {transportBudgetAction} from './trip-budget';
import {railChoices,railScheduleChecks,bindRailRows,fareContext,fillFareGaps,previewTransport,railRows,transportPage} from './fare-research';
import {exactTransportPriceEvidence} from './transport-service';

const day='2026-12-22';
const draft={...emptyDraft(),origin:'南京',destination:'杭州',startDate:day,endDate:'2026-12-23',transport:'高铁优先'};
const body='出发日期\n2026-12-22\n南京-杭州 单程 2026-12-22 (共144车次)\n10:00\n南京南\n1时35分\nG7625\n11:35\n杭州东\n92\n二等座8张\n一等座有票\n订\n二等座\n92\n预订\n一等座\n146\n预订';
const url='https://trains.ctrip.com/TrainBooking/Search.aspx?from=南京&to=杭州&day='+day;
const source:Source={id:'S1',title:'携程',url,content:transportPage(url,body),kind:'web',state:'read',queriedAt:new Date().toISOString(),excerpt:''};

it('初稿分别核对去返程，返程不可用时不复用去程资料', async () => {
  const execute = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('受限'));
  const rows = await previewTransport(draft, {sources:[source],execute}, new AbortController().signal);
  expect(execute).toHaveBeenCalledTimes(1); // The outbound card is already current.
  expect(rows[0].options[0]).toContain('G7625');
  expect(rows[1].options).toEqual([]);
  expect(await previewTransport({...draft,startTime:'11:30'}, {sources:[source],execute},new AbortController().signal))
    .toMatchObject([{options:[]},{options:[]}]);
});

it('抢票卡片可以估时，不进入可售报价；不重复查询已读页面', async () => {
  const execute = vi.fn();
  const saved = {...source,content:transportPage(url,body.replaceAll('预订','抢票'))};
  const rows = await previewTransport(draft,{sources:[saved],execute},new AbortController().signal);
  expect(rows[0].timingOnly[0]).toContain('11:35');
  expect(rows[0].options).toEqual([]);
  expect(fareContext(draft,[saved])).toEqual([]);
  expect(execute).toHaveBeenCalledTimes(1);
});

it('preserves a dated rail card through planning context and price checks',()=>{
  const quote=railRows(body,'南京','杭州',day)[0];
  expect(quote).toContain('G7625 南京南站 10:00 → 杭州东站 11:35 二等座 ¥92');
  expect(fareContext(draft,[source])).toEqual([{sourceId:'S1',text:quote}]);
  const option=bookingOptionSchema.parse({name:'G7625 二等座',price:92,priceType:'page',priceBasis:'person',sourceIds:['S1'],url,
    transportService:{mode:'rail',serviceId:'G7625',fareClass:'二等座',sourceId:'S1',quote,
    departure:{station:'南京南站',date:day,time:'10:00'},arrival:{station:'杭州东站',date:day,time:'11:35'}}});
  expect(exactTransportPriceEvidence(source,option,92)).toBe(quote);
  expect(exactTransportPriceEvidence(source,option,146)).toBeUndefined();
});
it('rejects calendar mismatches, unavailable seats and prices from adjacent cards',()=>{
  for(const input of [body.replace(day,'2026-12-17'),body.replace('8张','(抢)'),body.replace('预订','抢票'),
    body.replace('二等座\n92','11:58\n二等座\n92'),body.replace('8张','登录可查看余票/票价'),body.replace('南京-杭州','杭州-南京')]){
    expect(railRows(input,'南京','杭州',day)).toEqual([]);
  }
});
it('uses separate outbound and return dates and respects the service allowance',async()=>{
  const execute=vi.fn(async()=>({}));
  await fillFareGaps({execute,sources:[source]},draft,()=>1,1);
  expect(execute).toHaveBeenCalledTimes(1);
  const call=execute.mock.calls as unknown as [string,{url:string}][];
  const back=new URL(call[0][1].url);
  expect(back.searchParams.get('day')).toBe(draft.endDate);
  expect(back.searchParams.get('from')).toBe('杭州');
});
it('keeps flight floor prices separate from tax-inclusive fares',()=>{
  const route='https://flights.ctrip.com/online/list/oneway-nkg-ckg?depdate='+day;
  const page='日历\n¥190低\n单程：南京重庆12月22日周二\n中国国航\nCA4558 波音\n20:50\n禄口国际机场T1\n23:20\n江北国际机场T3\n¥230起';
  expect(transportPage(route,page)).toContain('起价不代表含税总价');
  expect(transportPage(route,page)).not.toContain('¥190');
  expect(transportPage(route,page.replace('周二','周三'))).toContain('不能作为报价');
});
it('opens a discovered ticket page and leaves self-driving trips free of rail requests',async()=>{
  const execute=vi.fn(async()=>({}));
  const ticket={...source,state:'discovered' as const,title:'灵隐寺门票',url:'https://example.org/guide',content:undefined};
  await fillFareGaps({execute,sources:[ticket]},{...draft,mustVisit:'灵隐寺',transport:'自驾'},()=>1,1);
  expect(execute).toHaveBeenCalledWith('open_page',{url:ticket.url},'system');
});

it('reconstructs a cited rail service and links its exact budget line only once',()=>{
  const plan=structuredClone(demoTrip().plan);
  const option=bookingOptionSchema.parse({name:'G7625 南京南站→杭州东站 二等座',price:92,priceType:'page',priceBasis:'person',
    evidence:railRows(body,'南京','杭州',day)[0],selected:true,url,sourceIds:['S1']});
  plan.bookings=[{...plan.bookings[0],id:'T1',title:'南京南→杭州东 G7625',category:'transport',options:[option]}];
  plan.budget=[{category:'往返大交通',amount:92,note:'',items:[{label:'南京南→杭州东 G7625 二等座',quantity:1,unitPrice:92,priceType:'reference',basis:'日期和车次已核对'}]}];
  bindRailRows(plan.bookings,[source],draft,['T1']);
  expect(option.transportService).toBeUndefined();
  bindRailRows(plan.bookings,[source],draft,[]);
  expect(option.transportService?.serviceId).toBe('G7625');
  for(let i=0;i<2;i++) expect(reconcileBookingCosts(plan,[source],draft,[])).toEqual([]);
  expect(plan.budget[0].items).toHaveLength(1);
  expect(plan.budget[0].items?.[0].costId).toBeTruthy();
});

it('adds a free reservation once without treating a concession as general admission',()=>{
  const plan=structuredClone(demoTrip().plan);
  plan.bookings=[];
  const item={...plan.days[0].items[0],category:'sight' as const,location:'示例景区',sourceIds:['S1'],bookingId:undefined,description:'须至少提前一天实名预约'};
  plan.days=[{...plan.days[0],date:day,items:[item]}];
  plan.budget=[{category:'景区与体验',amount:0,note:'',items:[{label:'示例景区预约',unitPrice:0,quantity:1,priceType:'reference',basis:'公告'}]}];
  const notice={...source,title:'示例景区开放公告',url:'https://example.gov.cn/notice',content:'自2026年1月1日起，示例景区将免票开放，游客可线上预约'};
  includeFreeReservations(plan,[{...notice,content:notice.content+'，仅限儿童'}],draft);
  expect(plan.bookings).toHaveLength(0);
  for(let i=0;i<2;i++) includeFreeReservations(plan,[notice],draft);
  expect(plan.bookings).toHaveLength(1);
  expect(plan.bookings[0].options[0].price).toBe(0);
  expect(item.bookingId).toBe(plan.bookings[0].id);
});

it('ranks dated offers before truncation and checks stock and station transfer margins',()=>{
  const card=body.slice(body.indexOf('10:00'));
  const raw=body+'\n'+card.replace('G7625','G7626').replaceAll('92','68')+
    '\n'+card.replace('G7625','G7627').replaceAll('92','30').replace('10:00','09:10').replace('11:35','10:45')+
    '\n'+card.replace('G7625','G7628').replaceAll('92','25').replace('8张','1张');
  const pages=[{...source,content:transportPage(url,raw)}];
  const request={...draft,travelers:2,startTime:'09:00'};
  const choices=railChoices(request,pages);
  expect(choices[0].offers.map(o=>o.amount)).toEqual([136,184,60]);
  expect(railChoices({...request,startTime:'10:01'},pages)[0].offers).toEqual([]);
  expect(railChoices(request,[{...source,content:source.content?.split('【页面正文】')[0]}])).toEqual([]);
});
it('flags a rail ride squeezed into an unobserved slot without blocking a real window',()=>{
  const {plan}=demoTrip();
  const item={...plan.days[0].items[0],category:'transport' as const,transportMode:'rail' as const,
    location:'南京南站→杭州东站',start:'10:00',end:'11:00',bookingId:undefined};
  plan.days=[{...plan.days[0],date:day,items:[item]}];
  expect(railScheduleChecks(plan,{...draft,startTime:'09:00'},[source])[0]?.code).toBe('rail_window_mismatch');
  item.end='11:35';
  expect(railScheduleChecks(plan,{...draft,startTime:'09:00'},[source])).toEqual([]);
});
it('prioritizes transport only when the included fare exceeds the whole party budget',()=>{
  const trip=demoTrip();
  trip.draft={...draft,budget:500,budgetType:'person',travelers:2,includeTransport:true};
  trip.plan.budget=[{category:'往返大交通',amount:1444,note:''},{category:'预算外交通',amount:999,note:''}];
  expect(transportBudgetAction(trip)?.tradeoff).toContain('¥444');
  trip.draft.travelers=3;
  expect(transportBudgetAction(trip)).toBeUndefined();
  trip.draft.includeTransport=false;
  trip.draft.travelers=1;
  expect(transportBudgetAction(trip)).toBeUndefined();
});
