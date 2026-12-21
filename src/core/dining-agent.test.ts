import * as harness from './agent-harness';
import { publicMenu } from './meal-evidence';
import type { Settings } from './types';
import { it, expect, vi } from 'vitest';
import { demoTrip } from './demo';
import { reserveDianpingLookup, assessDeals, planDianping, rankWithReviews } from './dining-agent';
import { diningKey, mealChoices, selectDining } from './dining';
import { parseSavedTrip } from './storage';
import { prepareTripWrite } from './planning-submission';
import { dayRouteStops } from './route-map';
import { ApiSession } from './api-session';
import type { Dining } from './types';

const date='2026-12-22';
const restaurant='影西湖·家烧本帮菜(西湖湖滨店)';
const special={price:183,title:'【经典杭帮】双人餐｜青柠油爆虾+东坡肉'};
const now=new Date().toISOString();
function sample(){
  const trip=demoTrip();
  const day=trip.plan.days[0];
  const index=day.items.findIndex(m=>m.category==='meal');
  const item=day.items[index];
  const data:Dining={checkedAt:now,anchor:'湖滨',location:item.location,options:['街角小店',restaurant].map((name,i)=>({
    place:{name,id:'s'+i,city:'杭州市',provider:'amap',coordinateSystem:'gcj02',address:'湖滨',longitude:120.15,latitude:30.25},
    rating:4.3,meters:160,price:108,cuisine:'中餐厅',hours:'10:00-22:00',hoursMatch:true,baseScore:80-i*3,
  }))};
  trip.dining={[diningKey(day.date,item)]:data};
  const session=new ApiSession('places','比较餐厅','balanced');
  session.availableServices=()=>0;
  return {trip,day,index,item,data,session};
}
it('checks party size, dining hours, meal type, dietary exclusions and the price per guest',()=>{
  const {trip,item}=sample();
  const deals=[special,{price:293,title:'【尊享盛宴】西湖醋鱼+东坡肉双人餐'},
    {price:155,title:'双人下午茶套餐｜梅家坞茶室'},{price:29.9,title:'【18周年庆】面包诱惑'},
    {price:19.8,title:'好大一杯柠檬茶'},{price:60,title:'双人套餐代金券'},{price:86,title:'周末双人套餐'},
    {price:96,title:'双人晚餐套餐'},{price:60,title:'四人套餐'}];
  expect(assessDeals(deals,trip.draft,item,date,108).deal).toMatchObject({...special,perPerson:91.5});
  expect(assessDeals(deals,{...trip.draft,diet:'虾过敏'},item,date,108).deal).toBeUndefined();
  const banquet=[{price:258,title:'中式258A 2-3人餐 清鲜家常宴'},{price:398,title:'中式398B 4-5人餐 湖山尊享宴'}];
  expect(assessDeals(banquet,trip.draft,item,date,105).deal).toBeUndefined();
  expect(assessDeals(banquet,{...trip.draft,travelers:3},item,date,105).deal?.perPerson).toBe(86);
  expect(assessDeals(banquet,{...trip.draft,travelers:4},item,date,105).deal?.perPerson).toBe(99.5);
});

it('promotes a comparable offer but keeps the budget based on per-person estimates',()=>{
  const {trip,day,item,index,data}=sample();
  const common={status:'matched' as const,checkedAt:now,rating:4.6,reviews:4500,price:108};
  const sorted=rankWithReviews(data,new Map([
    ['s0',{...common,label:'街角小店'}],['s1',{...common,label:restaurant,deals:[special]}],
  ]),trip.draft,item,day.date,110,new Set());
  expect(sorted.options[0].place.id).toBe('s1');
  trip.plan.budget=[{category:'餐饮',amount:600,note:'预留'}];
  const next=selectDining(trip,day.date,index,sorted,'s1',true).trip;
  expect(next.plan.days[0].items[index].cost).toBe(216);
  expect(next.plan.days[0].items[index].description).toContain('未计入预算');
});

it('queries once per branch, persists reviewed alternatives and automatically assigns a verified store',async()=>{
  const {trip,item,day,index,session}=sample();
  const lookup=vi.fn(async (_city:string,name:string)=> name===restaurant?
    {status:'matched',label:restaurant,price:65,hours:'11:00-14:00,17:00-21:00',rating:4.8,reviews:4598,deals:[special]}:
    {status:'candidate',label:'其他分店',price:20,rating:5});
  const signal=new AbortController().signal;
  const result=await planDianping(trip,session,signal,()=>{},lookup);
  const saved=parseSavedTrip(JSON.parse(JSON.stringify(prepareTripWrite(result))));
  const current=saved.plan.days[0].items[index];
  const choice=mealChoices(saved,day.date,current)!;
  expect(current.location).toBe(restaurant);
  expect(choice.automatic).toBe(true);
  expect(choice.options[0].review?.rating).toBe(4.8);
  expect(choice.options[1].review).toBeUndefined();
  expect(dayRouteStops(saved,0).some(s=>s.place?.id==='s1')).toBe(true);
  expect(item.location).toBe('湖滨商圈');
  await planDianping(saved,session,signal,()=>{},lookup);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it('tries a verified alternative when the highest scoring branch is unverified',async()=>{
  const {trip,session,item,day,index,data}=sample();
  item.location=data.location='湖滨商圈';
  data.options[0].baseScore=150;
  const lookup=async (_city:string,name:string)=>name===restaurant
    ? {status:'matched',label:name,hours:'10:00-22:00',price:75}
    : {status:'listed',label:name,deals:[special]};
  const result=await planDianping(trip,session,new AbortController().signal,()=>{},lookup);
  const saved=result.dining![diningKey(day.date,item)];
  expect(saved.selectedId).toBe('s1');
  expect(saved.options[0].place.id).toBe('s1');
  expect(saved.options[1].deal).toBeUndefined();
  expect(result.plan.days[0].items[index].location).toBe(restaurant);
});

it('preserves existing arrangements on a login gate, protects reservations and propagates cancellation',async()=>{
  const {trip,session,item}=sample();
  const signal=new AbortController().signal;
  const gate=vi.fn(async()=>({status:'takeover'}));
  const fallback=await planDianping(trip,session,signal,()=>{},gate);
  expect(gate).toHaveBeenCalledTimes(1);
  expect(fallback.plan).toEqual(trip.plan);
  await expect(planDianping(trip,session,AbortSignal.abort(),()=>{},gate)).rejects.toThrow();
  item.title='已预订餐厅';
  await planDianping(trip,session,signal,()=>{},gate);
  expect(gate).toHaveBeenCalledTimes(1);
});

it('shares the automatic allowance across runs and counts failures as attempts',()=>{
  let value:string|null=null;
  const store={getItem:()=>value,setItem:(_k:string,v:string)=>{value=v;}};
  expect([0,100,200,1800000,1800001].map(t=>reserveDianpingLookup(store,t))).toEqual([true,true,false,true,false]);
});

it('ends all remaining checks after an access restriction and keeps the meal',async()=>{
  const {trip,session,item,day}=sample();
  const lookup=vi.fn(async()=>({status:'restricted'}));
  const result=await planDianping(trip,session,new AbortController().signal,()=>{},lookup);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(result.plan).toEqual(trip.plan);
  expect(result.dining![diningKey(day.date,item)].reviewNote).toContain('暂时无法访问');
});

it('uses complete map records without contacting Dianping and commits a compatible meal',async()=>{
  const {trip,session,index,data}=sample();
  data.anchorPlace={...data.options[0].place,id:'anchor',name:'湖滨'};
  data.options[0].tags=['东坡肉'];
  data.options[0].price=30;
  const lookup=vi.fn();
  const result=await planDianping(trip,session,new AbortController().signal,()=>{},lookup);
  expect(lookup).not.toHaveBeenCalled();
  expect(result.plan.days[0].items[index].location).toBe('街角小店');
});

it('lets Pi stop after a restriction and use an exact public branch without fabricating a deal',async()=>{
  const {trip,session,day,item,data}=sample();
  day.city='杭州';
  session.availableServices=()=>6;
  session.researchModels=()=>4;
  const lookup=vi.fn(async()=>({status:'restricted'}));
  const web={results:[{url:'https://example.org/branch',title:'杭州 '+restaurant,summary:'人均约68元，推荐菜：东坡肉、鱼丸。'}]};
  expect(publicMenu(web,data.options[1],'南京',trip.draft)).toBeUndefined();
  const search=vi.spyOn(session,'request').mockResolvedValue(web);
  const loop=vi.spyOn(harness,'runPiToolLoop').mockImplementation(async opts=>{
    const [check,submit]=opts.tools;
    for(const source of ['detail','detail','web']) await check.execute('t',{id:'s1',source});
    await submit.execute('s',{picks:[{id:'s1',reason:'湖滨附近的本帮菜，适合沿湖散步后用餐'}]});
    return {events:[],messages:[],rounds:3,calls:3,errorMessage:undefined};
  });
  try {
    const result=await planDianping(trip,session,new AbortController().signal,()=>{},lookup,
      {searchEnabled:true,hasKey:true,baseUrl:''} as Settings);
    const top=result.dining![diningKey(day.date,item)].options[0];
    expect(search).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(top.publicMenu?.dishes).toEqual(['东坡肉','鱼丸']);
    expect(top.review).toBeUndefined();
    expect(top.deal).toBeUndefined();
    expect(result.plan.budget).toEqual(trip.plan.budget);
  } finally {loop.mockRestore();}
});

it('matches standalone local shops by street/district tokens and full-width colons in publicMenu',()=>{
  const {trip,data}=sample();
  const solo={
    ...data.options[1],
    place:{...data.options[1].place,name:'好成财牛排馆',district:'鲤城区',address:'福建省泉州市鲤城区涂门街221号'},
  };
  const web={results:[{
    url:'https://example.org/quanzhou-food',
    title:'泉州老字号好成财牛排馆打卡攻略',
    summary:'位于涂门街的老牌闽南牛排馆，人均：55元，营业时间：10:30—21:30，招牌菜：牛排、咸饭、萝卜汤。',
  }]};
  const matched=publicMenu(web,solo,'泉州',trip.draft);
  expect(matched?.price).toBe(55);
  expect(matched?.hours).toBe('10:30—21:30');
  expect(matched?.dishes).toEqual(['牛排','咸饭','萝卜汤']);
  // Cross-city mismatch must still be rejected.
  expect(publicMenu(web,solo,'厦门',trip.draft)).toBeUndefined();
});
