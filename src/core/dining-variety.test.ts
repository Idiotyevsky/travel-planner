import { expect, it } from 'vitest';
import { demoTrip } from './demo';
import { diningKey } from './dining';
import { balanceDining, diningContext } from './dining-variety';
import { shortlist } from './dining-profile';
import { planDianping } from './dining-agent';
import { ApiSession } from './api-session';
import type { Dining } from './types';

type Option=Dining['options'][number];
function option(name:string, overrides:Partial<Option>={}):Option {
  return {place:{id:name,name,city:'杭州市',provider:'amap',coordinateSystem:'gcj02',address:'湖滨',longitude:120.15,latitude:30.25},
    price:35,rating:4.5,meters:120,hours:'08:00-22:00',hoursMatch:true,cuisine:'中餐厅',baseScore:80,...overrides};
}

function sample(a:Option[],b:Option[]) {
  const trip=demoTrip();
  trip.draft.diet='';
  trip.draft.preferences=[];
  const day=trip.plan.days[0];
  trip.plan.days=[day];
  const meal=day.items.find(i=>i.category==='meal')!;
  day.items=[{...meal,title:'午餐',start:'12:00',end:'13:00',location:'湖滨商圈'},
    {...meal,title:'晚餐',start:'18:00',end:'19:00',location:'湖滨商圈'}];
  const [lunch,dinner]=day.items.map(i=>diningKey(day.date,i));
  const data=(options:Option[]):Dining=>({anchor:'湖滨',location:'湖滨商圈',checkedAt:new Date().toISOString(),options});
  const meals=new Map([[lunch,data(a)],[dinner,data(b)]]);
  trip.dining=Object.fromEntries(meals);
  return {trip,day,lunch,dinner,meals};
}

it('plans around later confirmed meals and keeps the original options and input intact',()=>{
  const {trip,day,lunch,dinner,meals}=sample([option('甲火锅'),option('乙蒸菜')],[option('丙火锅'),option('丁米饭')]);
  meals.get(dinner)!.selectedId='丙火锅';
  const result=balanceDining(trip,meals);
  expect(result.get(lunch)?.options.map(o=>o.place.id)).toEqual(['乙蒸菜','甲火锅']);
  expect(result.get(dinner)?.selectedId).toBe('丙火锅');
  expect(meals.get(lunch)?.options[0].place.id).toBe('甲火锅');
  expect(diningContext(trip,day.date,day.items[0]).join()).toContain('已选 丙火锅');
});

it('balances noodles across shops even without a model or review service',async()=>{
  const {trip,dinner}=sample([option('甲排骨面')],[option('乙肥肠粉'),option('丙钵钵鸡')]);
  const result=await planDianping(trip,new ApiSession('places','口味','balanced'),new AbortController().signal,()=>{});
  expect(result.dining?.[dinner].options[0].place.id).toBe('丙钵钵鸡');
});

it('does not trade explicit taste, verified hours, price, quality or distance for variety',()=>{
  for(const change of [{price:99},{hoursMatch:false},{meters:1200},{baseScore:32},{rating:3.5},{}]){
    const {trip,dinner,meals}=sample([option('甲火锅')],[option('乙火锅'),option('丙粥铺',change)]);
    if(!Object.keys(change).length) trip.draft.diet='想吃火锅';
    expect(balanceDining(trip,meals).get(dinner)?.options[0].place.id).toBe('乙火锅');
  }
});

it('balances repeated flavors and cuisines and leaves unknown menus alone',()=>{
  for(const [a,b,c] of [['甲麻辣烤鱼','乙红油抄手','丙清汤面馆'],['甲湘菜','乙湘菜','丙粤菜']]){
    const {trip,dinner,meals}=sample([option(a)],[option(b),option(c)]);
    expect(balanceDining(trip,meals).get(dinner)?.options[0].place.id).toBe(c);
  }
  const {trip,dinner,meals}=sample([option('甲餐厅')],[option('乙餐厅'),option('丙餐厅')]);
  expect(balanceDining(trip,meals).get(dinner)?.options[0].place.id).toBe('乙餐厅');
});

it('keeps a comparable alternative from outside the original top three',()=>{
  const stores=['甲牛肉面','乙米粉','丙面馆','丁烧烤'].map(n=>option(n));
  expect(shortlist(stores).map(o=>o.place.id)).toEqual(['甲牛肉面','乙米粉','丁烧烤']);
  expect(stores[2].place.id).toBe('丙面馆');
});

it('considers the next day and leaves a fixed reservation untouched',()=>{
  const {trip,day,lunch}=sample([option('甲火锅'),option('乙小炒')],[option('丙火锅')]);
  const dinner=day.items.pop()!;
  trip.plan.days.push({...day,date:'2031-05-10',items:[{...dinner,title:'已订火锅晚餐'}]});
  const input=new Map([[lunch,trip.dining![lunch]]]);
  expect(balanceDining(trip,input).get(lunch)?.options[0].place.id).toBe('乙小炒');
});

it('does not promote an unverified option over a verified branch for variety',()=>{
  const {trip,dinner,meals}=sample([option('甲面馆')],[option('乙面馆',{review:{
    status:'matched',checkedAt:new Date().toISOString(),label:'乙面馆'
  }}),option('丙烧烤')]);
  expect(balanceDining(trip,meals).get(dinner)?.options[0].place.id).toBe('乙面馆');
});
