import {expect,it} from 'vitest';
import {separateOpeningWait,admissionChecks,alignTickets,venueInfo} from './admission';
import {demoTrip} from './demo';
import {bookingOptionSchema, type Source} from './types';
import {reconcileBookingCosts} from './booking-ledger';
import {tripBudgetOverview} from './trip-budget';

function fixture(){
  const trip=demoTrip();
  const source:Source={id:'V1',title:'示例博物馆参观指南',url:'https://example.org/ticket',kind:'web',state:'read',
    content:'开放时间：09:00-18:00（17:00停止入馆）\n全价票50元/人次，半价票25元/人次。\n每周一闭馆，节假日除外。\n需提前实名预约。',excerpt:'',queriedAt:new Date().toISOString()};
  trip.sources=[source];
  trip.draft.travelers=2;
  const option=bookingOptionSchema.parse({name:'全价成人门票',price:null,priceType:'unknown',priceBasis:'person',selected:false,sourceIds:['V1']});
  trip.plan.bookings=[{...trip.plan.bookings[0],id:'gate',category:'ticket',title:'示例博物馆门票',sourceIds:['V1'], options:[option]}];
  const day=trip.plan.days[0];
  day.date='2026-12-28';
  day.items=[{...day.items[0],category:'sight',title:'参观示例博物馆',location:'示例博物馆',bookingId:'gate',optionIndex:0,start:'17:10',end:'18:00'}];
  trip.plan.days=[day];
  trip.plan.budget=[];
  return {trip,source,option};
}

it('uses a regular adult price once across the actual visit, booking and ledger',()=>{
  const {trip,option}=fixture();
  trip.plan.budget=[{category:'门票',amount:100,note:'',items:[{label:'示例博物馆全价票',quantity:2,unitPrice:50}]}];
  for(let i=0;i<2;i++){
    alignTickets(trip.plan,trip.draft,trip.sources);
    reconcileBookingCosts(trip.plan,trip.sources,trip.draft);
  }
  expect(option).toMatchObject({selected:true,price:50,priceType:'estimate'});
  expect(trip.plan.budget[0].items).toHaveLength(1);
  expect(trip.plan.days[0].items[0].cost).toBe(100);
  expect(tripBudgetOverview(trip).amount).toBe(100);
});
it('keeps unknown admission pending, does not promote concessions, conflicts or unread snippets',()=>{
  const {trip,source}=fixture();
  expect(venueInfo('示例博物馆',[source,{...source,content:'全价票60元/人'}]).conflicting).toBe(true);
  expect(venueInfo('示例博物馆',[{...source,state:'discovered'}]).fare).toBeUndefined();
  source.content='学生半价票25元，儿童免费开放。';
  alignTickets(trip.plan,trip.draft,trip.sources);
  for(let i=0;i<2;i++)reconcileBookingCosts(trip.plan,trip.sources,trip.draft);
  expect(trip.plan.budget[0].amount).toBeNull();
  expect(tripBudgetOverview(trip).unknownCosts).toBe(1);
});
it('flags weekly closing and last entry independently without claiming exact availability',()=>{
  const {trip}=fixture();
  expect(admissionChecks(trip.plan,trip.sources)[0].message).toContain('闭馆');
  trip.plan.days[0].date='2026-12-29';
  expect(admissionChecks(trip.plan,trip.sources)[0].message).toContain('停止入场');
  trip.plan.days[0].items[0].start='16:00';
  expect(admissionChecks(trip.plan,trip.sources)).toEqual([]);
});


it('replaces a single unpriced ticket line after research and updates the visit date',()=>{
  const {trip}=fixture();
  const booking=trip.plan.bookings[0];
  booking.when='12月29日上午参观';
  booking.strategy='12月18日放票';
  trip.plan.budget=[{category:'门票',amount:null,note:'',incomplete:true,
    unpricedItems:[{label:'示例博物馆全价票',quantity:2}]}];
  alignTickets(trip.plan,trip.draft,trip.sources);
  reconcileBookingCosts(trip.plan,trip.sources,trip.draft);
  expect(booking.when).toContain('2026-12-28');
  expect(booking.strategy).toBe('12月18日放票');
  expect(tripBudgetOverview(trip)).toMatchObject({amount:100,unknownCosts:0});
});
it('distinguishes free public entry from an exemption for a specific group',()=>{
  const {trip,source,option}=fixture();
  option.name='免费预约';
  source.content='对现役军人免费开放。';
  alignTickets(trip.plan,trip.draft,trip.sources);
  expect(option.price).toBeNull();
  source.content='常设展免费开放，需实名预约。';
  alignTickets(trip.plan,trip.draft,trip.sources);
  expect(option.price).toBe(0);
});

it('identifies a standalone ticket page and a short civic title without trusting an unrelated mention',()=>{
  const {source}=fixture();
  const common={...source,title:'导览-票务信息',content:source.content+'\n成都示例博物馆官网'};
  const civic={...source,title:'成都示例_市人民政府',url:'https://www.example.gov.cn/a'};
  for(const page of [common,civic]) expect(venueInfo('成都示例博物馆',[page]).fare?.amount).toBe(50);
  expect(venueInfo('成都示例博物馆',[{...common,content:source.content+'\n附近还有成都示例博物馆'}]).fare).toBeUndefined();
});

it('separates a short pre-opening wait only when the visit still has enough time',()=>{
  const {trip,source}=fixture();
  source.content='开放时间：09:00-18:00';
  const day=trip.plan.days[0];
  const item=day.items[0];
  item.start='08:30';
  item.end='10:00';
  separateOpeningWait(trip.plan,trip.draft,trip.sources);
  expect(day.items).toHaveLength(1);
  item.end='10:30';
  for(let i=0;i<2;i++)separateOpeningWait(trip.plan,trip.draft,trip.sources);
  expect(day.items.map(i=>[i.category,i.start,i.end])).toEqual([['rest','08:30','09:00'],['sight','09:00','10:30']]);
});

it('separates public admission from festival announcements and replaces only exact standard fares',()=>{
  const {trip,option,source}=fixture();
  const announcement={...source,id:'Festival',content:'新春大庙会参观公告\n全价票40元/人次。'};
  source.title='示例博物馆-优惠政策';
  source.content='参观须知\n'.repeat(40)+'示例博物馆购票须知\n全票50元/人·次、半票25元/人·次。';
  option.name='示例博物馆全价门票';
  option.priceIssue='product_mismatch';
  option.sourceIds=['Festival'];
  trip.sources.push(announcement);
  alignTickets(trip.plan,trip.draft,trip.sources);
  expect(option).toMatchObject({price:50,priceType:'estimate'});
  expect(option.sourceIds).toContain('V1');
  expect(option.priceIssue).toBeUndefined();
  option.name='示例博物馆夜场全价门票';
  option.price=null;
  option.priceIssue='product_mismatch';
  alignTickets(trip.plan,trip.draft,trip.sources);
  expect(option.price).toBeNull();
});
