import { canChooseMeal, diningKey, mealChoices, type Meal } from './dining';
import type { Dining, SavedTrip } from './types';

import { describe, profile, type Profile } from './dining-profile';

type Option = Dining['options'][number];

export function diningContext(trip: SavedTrip, date: string, item: Meal) {
  const entries = trip.plan.days.flatMap(day=>day.items.filter(i=>i.category==='meal').map(i=>{
    const data=mealChoices(trip,day.date,i);
    const choice=data?.options.find(o=>o.place.id===data.selectedId) || data?.options[0];
    const info=choice ? describe(choice) : profile(i.title);
    return {key:diningKey(day.date,i), text:[day.date,i.start,data?.selectedId?'已选':choice?'暂荐':'计划',
      choice?.place.name || i.title,info.kind,info.cuisine,info.flavor].filter(Boolean).join(' ')};
  }));
  const index=entries.findIndex(e=>e.key===diningKey(date,item));
  return entries.slice(Math.max(0,index-6),index+7).filter(e=>e.key!==diningKey(date,item)).map(e=>e.text);
}

type Pick = Profile & { id?: string; date:string; slot:number; cost:number };
type Path = { picks: Pick[]; cost:number };

function choices(data: Dining, date:string, item:Meal, diet:string, locked:boolean): Pick[] {
  const top=data.options.find(o=>o.place.id===data.selectedId) || data.options[0];
  const first=describe(top);
  const preference=profile(diet);
  const requested=profile(item.title);
  const price=(o:Option)=>o.review?.price || o.price;
  const base=price(top);
  const slot=item.start<'10:00'?0:item.start<'15:00'?1:2;
  return (locked || data.selectedId ? [top] : data.options).flatMap((o,index)=>{
    const info=describe(o);
    const loss=Math.max(0,(top.baseScore??0)-(o.baseScore??top.baseScore??0));
    const amount=price(o);
    // Variety is a tie-breaker among comparable, already filtered choices.
    if (index && ((first.kind && !info.kind && !info.cuisine) ||
      (top.rating && (!o.rating || o.rating < top.rating-0.4)) || loss>18 || o.meters>top.meters+350 || (top.hoursMatch && !o.hoursMatch) ||
      (top.review?.status==='matched' && o.review?.status!=='matched') ||
      (base && (!amount || amount>base*1.25+5)) ||
      (first.kind && (first.kind===preference.kind || first.kind===requested.kind) && info.kind!==first.kind) ||
      (first.cuisine && (first.cuisine===preference.cuisine || first.cuisine===requested.cuisine) && info.cuisine!==first.cuisine))) return [];
    const cost=index*4+loss*0.45+Math.max(0,o.meters-top.meters)/100;
    return [{...info,id:o.place.id,date,slot,cost}];
  });
}

function repetition(history: Pick[], next:Pick) {
  let penalty=0;
  for (let n=1;n<=Math.min(6,history.length);n++) {
    const prior=history[history.length-n];
    if(next.id && next.id===prior.id) penalty+=100;
    const sameDay=next.date===prior.date;
    const weight=n===1 ? 1 : sameDay ? 0.75 : prior.slot===next.slot ? 0.5 : 0.15;
    if(next.kind && next.kind===prior.kind) penalty+=weight*(next.kind==='火锅'?28:18);
    if(next.flavor && next.flavor===prior.flavor) penalty+=weight*9;
    if(next.cuisine && next.cuisine===prior.cuisine) penalty+=weight*6;
  }
  return penalty;
}

// Compare bounded sequences, including later reservations. Only reorder the
// supplied meals. All other meals are fixed context, including manual choices.
export function balanceDining(trip:SavedTrip, incoming:Map<string,Dining>) {
  const result=new Map(incoming);
  const keys:string[]=[];
  let paths:Path[]=[{picks:[],cost:0}];
  const diet=[trip.draft.diet,...(trip.draft.preferences||[]).filter(p=>p.category==='food').map(p=>p.text)].join(' ');
  for(const day of trip.plan.days) for(const item of day.items) {
    if(item.category!=='meal') continue;
    const key=diningKey(day.date,item);
    const data=incoming.get(key) || mealChoices(trip,day.date,item);
    const locked=!incoming.has(key) || !canChooseMeal(item) || /已订|指定|必吃|预约/.test(item.title);
    const options=data ? choices(data,day.date,item,diet,locked) :
      [{...profile(item.title+' '+item.location),date:day.date,slot:item.start<'10:00'?0:item.start<'15:00'?1:2,cost:0}];
    keys.push(key);
    paths=paths.flatMap(path=>options.map(pick=>({
      picks:[...path.picks,pick], cost:path.cost+pick.cost+repetition(path.picks,pick),
    }))).sort((a,b)=>a.cost-b.cost).slice(0,24);
  }
  paths[0]?.picks.forEach((pick,index)=>{
    const key=keys[index], data=result.get(key);
    if(!data || data.selectedId || !pick.id || data.options[0].place.id===pick.id) return;
    const chosen=data.options.find(o=>o.place.id===pick.id);
    if(chosen) result.set(key,{...data,options:[chosen,...data.options.filter(o=>o!==chosen)]});
  });
  return result;
}
