import { flexibleScheduleItems } from './route-timing';
import { solveTripSchedule } from './schedule-solver';
import { revalidateTrip } from './trip-validation';
import type { SavedTrip } from './types';
import { timeMinutes } from './validation';

import { inspect } from './plan-review';
import { planningFingerprint } from './planning-steps';
type Leg=ReturnType<typeof inspect>['legs'][number];
const clock=(min:number)=>String(Math.floor(min/60)).padStart(2,'0')+':'+String(min%60).padStart(2,'0');
const identity=(trip:SavedTrip)=>trip.checks.filter(c=>c.severity==='error').map(c=>c.code && c.scope ? c.code+'|'+c.scope : c.message);

// Compare both sides at the same instant. Removing an endpoint or losing evidence
// cannot count as eliminating a conflict.
export function safeImprovement(before:SavedTrip,after:SavedTrip,now:number){
  const old=inspect(before,now).legs, next=inspect(after,now).legs;
  const allowed=flexibleScheduleItems(before);
  if(before.plan.days.length!==after.plan.days.length || old.length!==next.length)return false;
  if(before.plan.days.some((day,i)=>{
    const updated=after.plan.days[i];
    return day.date!==updated.date || day.items.length!==updated.items.length || day.items.some((a,j)=>{
      const b=updated.items[j];
      if(a===b)return false;
      if(!allowed.has(a)||a.ticketAdmission)return true;
      return planningFingerprint({...a,start:b.start,end:b.end})!==planningFingerprint(b);
    });
  }))return false;
  let improved=false;
  for(const [i,leg] of old.entries()){
    const b=next[i];
    if(leg.key!==b.key || b.suspect && !leg.suspect)return false;
    if(leg.deficit===undefined){
      if((b.leg.window?.available??0)<(leg.leg.window?.available??0))return false;
    }else{
      if(b.deficit===undefined || b.deficit>leg.deficit)return false;
      if(b.deficit<leg.deficit)improved=true;
    }
  }
  if(!improved)return false;
  const existing=new Set(identity(revalidateTrip(structuredClone(before))));
  return !identity(revalidateTrip(structuredClone(after))).some(k=>!existing.has(k));
}

function shortenStroll(trip:SavedTrip, row:Leg){
  const {leg,deficit,date}=row;
  if(!deficit || deficit>60 || leg.mode!=='walking'|| !leg.window || row.suspect)return;
  const visit=leg.window.arrivals.find(a=>timeMinutes(a.start)===leg.window?.arrival);
  if(!visit || visit.category!=='sight'||visit.ticketAdmission||!flexibleScheduleItems(trip).has(visit))return;
  const duration=timeMinutes(visit.end)-timeMinutes(visit.start);
  if(duration-deficit<Math.max(30,duration/2))return;
  const days=trip.plan.days.map(d=>d.date!==date?d:{...d,items:d.items.map(a=>a===visit?{...a,start:clock(timeMinutes(a.start)+deficit)}:a)});
  return {...trip,plan:{...trip.plan,days}};
}

export function repairCandidate(trip:SavedTrip, now:number, expansionLimit=2500){
  const gaps=inspect(trip,now).legs.filter(l=>!l.suspect && l.deficit);
  if(!gaps.length)return {trip,expanded:0,action:'none'};
  const dates=[...new Set(gaps.map(l=>l.date))];
  const adjustableItems=flexibleScheduleItems(trip);
  for(const a of adjustableItems)if(a.ticketAdmission)adjustableItems.delete(a);
  const solved=solveTripSchedule(trip,{now,dates,adjustableItems,maxExpansionsPerDay:Math.floor(expansionLimit/trip.plan.days.length)});
  const expanded=solved.days.reduce((n,d)=>n+d.expanded,0);
  if(solved.trip!==trip && safeImprovement(trip,solved.trip,now))return {trip:solved.trip,expanded,action:'shift'};
  // An immovable earlier conflict must not prevent fixing an independent day.
  for (const gap of gaps) {
    const shorter=shortenStroll(trip,gap);
    if(shorter && safeImprovement(trip,shorter,now)) return {trip:shorter,expanded,action:'shorten'};
  }
  return {trip,expanded,action:'deferred'};
}


// A model can propose timing edits only. Array coordinates belong to the snapshot,
// never to a user-controlled lookup path. No arbitrary patch or object merge.
export type TimeEdit={day:number;item:number;start:string;end:string};
export function simulateTiming(trip:SavedTrip, edits:TimeEdit[], now:number){
  const days=trip.plan.days.slice();
  const seen=new Set<string>();
  const allowed=flexibleScheduleItems(trip);
  for(const {day,item,start,end} of edits){
    const old=trip.plan.days[day]?.items[item], key=day+'/'+item;
    if(!old||seen.has(key)||!allowed.has(old)||old.ticketAdmission)throw Error('编号无效、重复，或该活动时间受保护');
    seen.add(key);
    const duration=timeMinutes(old.end)-timeMinutes(old.start);
    const next=timeMinutes(end)-timeMinutes(start);
    if(!Number.isFinite(next)||next<Math.min(duration,Math.max(30,duration/2))||next<=0||
        Math.abs(timeMinutes(start)-timeMinutes(old.start))>60||Math.abs(timeMinutes(end)-timeMinutes(old.end))>60)
      throw Error('时段无效、移动超过一小时或游览时间过短');
    const items=days[day].items.slice();
    items[item]={...old,start,end};
    days[day]={...days[day],items};
  }
  for(const [i,day] of days.entries()){
    if(day===trip.plan.days[i])continue;
    if(day.items.some((a,j)=>j>0&&day.items[j-1].end>a.start)||
      (day.date===trip.draft.startDate&&day.items[0].start<trip.draft.startTime)||
      (day.date===trip.draft.endDate&&day.items.at(-1)!.end>trip.draft.endTime))
      throw Error('超出旅行边界或活动时间重叠');
  }
  const proposal={...trip,plan:{...trip.plan,days}};
  if(!safeImprovement(trip,proposal,now))throw Error('没有减少已知冲突，或影响了其他衔接');
  return proposal;
}

// Before dining is attached, make room for measured local transfers by
// trimming only the tail of a long, free visit or station exit buffer.
export function fitInitialTransfers(input:SavedTrip,now:number) {
  if(input.bookedIds.length || input.bookingPayments?.length || input.draft.fixedCommitments?.length ||
      input.plan.fixedEvents?.length || Object.keys(input.dining||{}).length) return input;
  let trip=input;
  for(const row of inspect(input,now).legs){
    if(!row.deficit || row.deficit>30 || row.suspect) continue;
    const legs=inspect(trip,now).legs;
    const active=legs.find(l=>l.key===row.key);
    if(!active?.deficit || active.suspect)continue;
    const day=trip.plan.days.find(d=>d.date===row.date)!;
    const index=day.items.findIndex(i=>active.leg.from.items.includes(i) &&
      i.category==='transport' && ['walking','transit','driving'].includes(i.transportMode||'') &&
      i.location.includes('→') && (active.leg.to.items.includes(i) || timeMinutes(i.start)===active.leg.window?.departure));
    if(index<=0)continue;
    const prior=day.items[index-1],ride=day.items[index];
    if(prior.end!==ride.start || [prior,ride].some(i=>i.bookingId || i.ticketAdmission || i.scheduleEdited ||
        i.costId || i.costIncludedAt || /预约|检票|安检|候车|固定|集合|取票|场次/.test(i.title)))continue;
    const floor=prior.category==='sight' && prior.cost===0 ? 75 :
      prior.category==='transport' && prior.transportMode==='walking' && /出站/.test(prior.title)?20:Infinity;
    const start=timeMinutes(ride.start)-active.deficit;
    if(start-timeMinutes(prior.start)<floor)continue;
    const candidate=structuredClone(trip);
    const items=candidate.plan.days.find(d=>d.date===row.date)!.items;
    items[index-1].end=items[index].start=clock(start);
    const updated=inspect(candidate,now).legs;
    if(updated.length!==legs.length || updated.some((u,i)=>u.key!==legs[i].key ||
      (u.deficit??0)>(legs[i].deficit??0) || u.suspect!==legs[i].suspect) ||
      updated.find(l=>l.key===row.key)?.deficit!==0)continue;
    const errors=new Set(identity(revalidateTrip(structuredClone(trip))));
    if(identity(revalidateTrip(structuredClone(candidate))).some(e=>!errors.has(e))) continue;
    trip=candidate;
  }
  return trip;
}
