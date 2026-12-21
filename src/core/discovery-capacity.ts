import {paceLimits} from './pace-limits';
import type {TripDraft} from './types';
import type {DiscoverySpot} from './city-discovery-agent';
import {tripDates} from './validation';

export function visitHours(duration:string){
  const text=duration.replace(/\s/g,'').replace(/个小时/g,'小时').replace(/半小时/g,'30分钟');
  if(/全天|一天|一日/.test(text))return 7;
  if(/半天|半日/.test(text))return 3.5;
  const parts=text.split(/[～~至到—–-]/);
  const hours=parts.map(part=>{
    const h=part.match(/(\d+(?:\.\d+)?)(?:小时|时|h)/i);
    const m=part.match(/(\d+)分/);
    if(h||m)return Number(h?.[1]||0)+Number(m?.[1]||0)/60+(/小时半/.test(part)?.5:0);
    const n=Number(part.match(/\d+(?:\.\d+)?/)?.[0]||0);
    return /分/.test(text)?n/60:n;
  });
  return Math.min(10,Math.max(...hours))||1.5;
}

const clock=(s:string)=>Number(s.split(':')[0])+Number(s.split(':')[1])/60;
const round=(n:number)=>Math.round(n*10)/10;
export type Preview = {direction:string;options:string[];timingOnly:string[]};
export function travelWindows(draft:TripDraft,legs:Preview[]) {
  let first=0,last=24;
  for(const leg of legs){
    const inbound=leg.direction==='返程';
    const slots=[...leg.options,...leg.timingOnly].flatMap(line=>{
      const times=line.match(/(?:[01]\d|2[0-3]):[0-5]\d/g);
      if(times?.length!==2 || /次日|翌日|跨日/.test(line))return [];
      const [a,b]=times.map(clock);
      if(b<=a || (inbound ? b+1>clock(draft.endTime) : a<clock(draft.startTime)+1))return [];
      return [inbound?a-1.5:b+1];
    });
    if(slots.length){
      if(inbound)last=Math.min(last,Math.max(...slots));
      else first=Math.max(first,Math.min(...slots));
    }
  }
  return {first,last};
}

const asMinutes=(n:number)=>Math.round(n*60);
export function dayBudgets(draft:TripDraft, legs:Preview[]=[]){
  const {first,last}=travelWindows(draft,legs);
  const dates=tripDates(draft);
  const profile=paceLimits[draft.pace];
  const intercity=!!draft.origin && draft.origin.trim()!==draft.destination.trim();
  return dates.map((date,index)=>{
    const outbound=index===0, inbound=index===dates.length-1;
    const uncertain=intercity && ((outbound && !first)||(inbound && last===24));
    // Unknown intercity legs get a provisional half day each, never a full sightseeing day.
    const start=Math.round(60*(outbound?Math.max(9,first,clock(draft.startTime)+1,
      uncertain && !first && !inbound ? 14 : 0):9));
    const end=Math.round(inbound?Math.min(profile.end,last*60,clock(draft.endTime)*60-60,
      uncertain && last===24 && !outbound ? 12*60 : 1440):profile.end);
    const events=draft.fixedCommitments?.filter(e=>e.date===date)||[];
    const windows:{from:number;to:number}[]=[];
    let cursor=start;
    if(!events.some(e=>e.kind==='no_sightseeing')){
      for(const e of events.filter(e=>e.kind==='event').sort((a,b)=>a.startTime.localeCompare(b.startTime))){
        const to=Math.min(end,Math.round(clock(e.startTime)*60));
        if(to>cursor)windows.push({from:cursor,to});
        cursor=Math.max(cursor,Math.round(clock(e.endTime)*60));
      }
      if(end>cursor)windows.push({from:cursor,to:end});
    }
    const free=windows.reduce((sum,w)=>sum+w.to-w.from,0);
    const noon=windows.reduce((sum,w)=>sum+Math.max(0,Math.min(840,w.to)-Math.max(720,w.from)),0);
    const spansNoon=start<=720 && end>=840;
    const lunch=Math.min(free,profile.lunch,spansNoon?profile.lunch:noon);
    const margin=Math.min(Math.max(0,free-lunch),free>=240?profile.margin:30);
    const usable=Math.max(0,Math.min(profile.usable,free-lunch-margin,uncertain?120:Infinity));
    const visit=Math.min(profile.visit,Math.max(0,usable-30));
    const eveningEnd=Math.min(inbound?Math.min(asMinutes(last),asMinutes(clock(draft.endTime)-1)):1380,
      ...events.filter(e=>e.kind==='event').filter(e=>asMinutes(clock(e.startTime))>=end).map(e=>asMinutes(clock(e.startTime))));
    return {date,windows,lunch,margin,usable,visit,uncertain,eveningEnd};
  });
}

export function spotMinutes(s:Pick<DiscoverySpot,'duration'|'category'|'name'>){
  const visit=Math.max(/博物[馆院]|美术馆|纪念馆|遗址/.test(s.name)?120:30,Math.ceil(visitHours(s.duration)*60));
  return {visit,transfer:s.category==='suburb'?90:30};
}

export function estimateCapacity(draft:TripDraft,pool:DiscoverySpot[],must:DiscoverySpot[],wish:DiscoverySpot[],cities=1,legs:Preview[]=[]){
  const days=dayBudgets(draft,legs);
  const available=round(Math.max(0,days.reduce((n,d)=>n+d.usable,0)-120*(cities-1))/60/cities);
  const sum=(spots:DiscoverySpot[])=>round(spots.reduce((n,s)=>{
    const {visit,transfer}=spotMinutes(s);
    return n+visit+transfer;
  },0)/60);
  const typical=pool.filter(s=>!s.reserve).map(spotMinutes).sort((a,b)=>a.visit+a.transfer-b.visit-b.transfer);
  const median=typical[Math.floor(typical.length/2)] || {visit:120,transfer:30};
  const unit=Math.max(90,median.visit);
  const slots=days.reduce((n,d)=>n+Math.min(Math.floor(d.usable/(unit+median.transfer)),Math.floor(d.visit/unit)),0);
  const max=Math.min(pool.length,Math.floor(slots/cities),Math.floor(available*60/(unit+median.transfer)));
  const min=Math.ceil(max*.7);
  const fits=(spots:DiscoverySpot[])=>fitsDayBudgets(spots,days,available);
  const {first,last}=travelWindows(draft,legs);
  return {available,min,max,hasTiming:first>0||last<24,required:sum(must),combined:sum([...must,...wish]),cities,days:days.length,
    daily:days, mustFits:fits(must), allFit:fits([...must,...wish])};
}
export type CapacityEstimate=ReturnType<typeof estimateCapacity>;

// Approximate packing, not routing. A single visit cannot straddle a fixed commitment or two dates.
export function fitsDayBudgets(spots:DiscoverySpot[],days:ReturnType<typeof dayBudgets>,available:number){
  const bins=days.map(d=>({...d,free:d.windows.map(w=>w.to-w.from)}));
  for(const {visit,transfer} of spots.map(spotMinutes).sort((a,b)=>b.visit+b.transfer-a.visit-a.transfer)){
    const day=bins.filter(d=>d.visit>=visit && d.usable>=visit+transfer && d.free.some(x=>x>=visit+transfer))
      .sort((a,b)=>a.usable-b.usable)[0];
    if(!day)return false;
    day.free.sort((a,b)=>a-b);
    day.free[day.free.findIndex(x=>x>=visit+transfer)]-=visit+transfer;
    day.usable-=visit+transfer;
    day.visit-=visit;
  }
  return spots.reduce((n,s)=>{const m=spotMinutes(s);return n+m.visit+m.transfer;},0)<=available*60+0.01;
};
