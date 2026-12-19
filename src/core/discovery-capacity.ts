import type {TripDraft} from './types';
import type {DiscoverySpot} from './city-discovery-agent';
import {tripDates} from './validation';

export function visitHours(duration:string){
  const text=duration.replace(/\s/g,'');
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
export function estimateCapacity(draft:TripDraft,pool:DiscoverySpot[],must:DiscoverySpot[],wish:DiscoverySpot[],cities=1){
  const dates=tripDates(draft);
  const daily={relaxed:6,balanced:8,packed:10}[draft.pace];
  let total=0;
  for(const [i,date] of dates.entries()){
    const events=draft.fixedCommitments?.filter(e=>e.date===date)||[];
    if(events.some(e=>e.kind==='no_sightseeing'))continue;
    const start=i===0?Math.max(9,clock(draft.startTime)+1):9;
    const end=i===dates.length-1?Math.min(9+daily,clock(draft.endTime)-1):9+daily;
    let free=0,last=start;
    // Subtract the union of overlapping events, clipped to the sightseeing window.
    for(const e of events.filter(e=>e.kind==='event').sort((a,b)=>a.startTime.localeCompare(b.startTime))){
      free+=Math.max(0,Math.min(end,clock(e.startTime))-last);
      last=Math.max(last,clock(e.endTime));
    }
    total+=free+Math.max(0,end-last);
  }
  const available=round(Math.max(0,total-2*(cities-1))/cities);
  const cost=(s:DiscoverySpot)=>visitHours(s.duration)+(s.category==='suburb'?1.5:.5);
  const sum=(spots:DiscoverySpot[])=>{
    const transfers=new Map<string,number>();
    let hours=0;
    for(const s of spots){
      hours+=visitHours(s.duration);
      const transfer=s.category==='suburb'?1.5:.5;
      if(s.cluster)transfers.set(s.cluster,Math.max(transfers.get(s.cluster)||0,transfer));
      else hours+=transfer;
    }
    return round(hours+[...transfers.values()].reduce((a,b)=>a+b,0));
  };
  const typical=pool.filter(s=>!s.reserve).map(cost).sort((a,b)=>a-b);
  const unit=Math.max(2,typical[Math.floor(typical.length/2)]||3);
  const max=Math.min(pool.length,Math.floor(available/unit));
  const min=Math.ceil(max*.7);
  return {available,min,max,required:sum(must),combined:sum([...must,...wish]),cities,days:dates.length};
}
export type CapacityEstimate=ReturnType<typeof estimateCapacity>;
