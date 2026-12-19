import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { bookingOptionSchema, emptyDraft, type Source } from './types';
import { bindStaySamples, jointBrief, previewStay } from './joint-planning';
import { jointChecks } from './plan-consistency';

const draft={...emptyDraft(),destination:'示例市',origin:'甲城',startDate:'2026-12-29',endDate:'2026-12-31',travelers:2,roomCount:1};
const sources:Source[]=['1100','1100','1101','1102'].map((id,i)=>({
  id:'S'+i,kind:'web',state:'discovered',url:'https://hotels.ctrip.com/hotels/'+id+'.html#1',
  title:'示例酒店预订价格',excerpt:'',queriedAt:new Date().toISOString()
}));
const signal=new AbortController().signal;
const hotelRecallContext={city:draft.destination};
it('checks unique properties for the entire stay, stopping on access challenges',async()=>{
  const execute=vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({blocked:true});
  await previewStay(draft,{sources,execute,hotelRecallContext},()=>5,signal);
  expect(execute).toHaveBeenCalledTimes(2);
  expect(execute.mock.calls[0][1].hotelQuery).toMatchObject({propertyId:'1100',checkIn:draft.startDate,checkOut:draft.endDate,adults:2,rooms:1});
  expect(execute.mock.calls[1][1].hotelQuery.propertyId).toBe('1101');
});
it('never assumes a continuous stay across multiple cities or consumes reserved services',async()=>{
  const execute=vi.fn();
  const research={sources,execute,hotelRecallContext};
  await previewStay({...draft,waypoints:['乙城']},research,()=>4,signal);
  await previewStay(draft,research,()=>0,signal);
  expect(execute).not.toHaveBeenCalled();
});
it('uses the stay area when no property has been selected',()=>{
  const {plan}=demoTrip();
  plan.stay.area='西侧街区';
  plan.stay.segments=[{city:draft.destination,checkIn:draft.startDate,checkOut:draft.endDate}];
  expect(jointBrief(draft,[],plan)).toContain('西侧街区');
});
it('flags a long concentration of mandatory visits without making it a hard error',()=>{
  const {plan}=demoTrip();
  const names=['甲博物馆','乙公园','丙寺院','丁古镇'];
  const items=names.map((location,i)=>({...plan.days[0].items[0],category:'sight' as const,title:location,location,
    start:['09:00','11:00','14:00','18:00'][i],end:['10:00','12:00','16:00','19:00'][i]}));
  const req={...draft,mustVisit:names.join('、')};
  plan.days=[{...plan.days[0],items},{...plan.days[1],items:[]}];
  expect(jointChecks(plan,req)).toMatchObject([{severity:'warning',code:'day_visit_pressure'}]);
  plan.days[1].items.push(items.pop()!);
  expect(jointChecks(plan,req)).toEqual([]);
});

it('detects a missing midday break even when a tight route has no overlaps',()=>{
  const {plan}=demoTrip();
  const day=plan.days[0];
  day.items=[['09:00','11:30'],['11:30','13:00'],['13:00','16:00']].map(([start,end])=>({
    ...day.items[0],category:'sight',start,end
  }));
  expect(jointChecks(plan,draft).some(c=>c.code==='day_break_missing')).toBe(true);
  day.items[2].start='13:30';
  expect(jointChecks(plan,draft).some(c=>c.code==='day_break_missing')).toBe(false);
});

it('binds a mislinked hotel only to the exact cited room and stay',()=>{
  const {plan}=demoTrip();
  const option=bookingOptionSchema.parse({name:'观景大床房',price:null,priceType:'unknown',priceBasis:'room_night',selected:true,sourceIds:['S0'],url:sources[2].url});
  plan.bookings=[{...plan.bookings[0],category:'hotel',title:'示例酒店',options:[option]}];
  const party={adults:2,rooms:1,checkIn:draft.startDate,checkOut:draft.endDate};
  const source:Source={...sources[0],state:'read',content:'观景大床房\n1张1.8米大床\n房间详情\n房型摘要\n可住人数\n今日价格\n无早餐\n均\n¥170\n预订',
    hotelContext:{matched:true,requested:{propertyId:'1100',...party},observed:{...party,children:0}}};
  bindStaySamples(plan,draft,[{...source,title:'同名分店预订价格'}]);
  expect(option.price).toBeNull();
  bindStaySamples(plan,draft,[source]);
  expect(option).toMatchObject({price:170,url:source.url,priceType:'page'});
});

it('warns about a late first-night transfer without assuming service hours',()=>{
  const {plan}=demoTrip();
  const day=plan.days[0];
  const base=day.items[0];
  day.items=[{...base,category:'transport',title:'地铁接驳',start:'22:30',end:'23:30'},
    {...base,category:'hotel',title:'办理入住',start:'23:30',end:'23:59'}];
  expect(jointChecks(plan,draft).find(c=>c.code==='late_stay_arrival')?.message).toContain('末班车');
  day.items[1].title='退房';
  expect(jointChecks(plan,draft).some(c=>c.code==='late_stay_arrival')).toBe(false);
});
