import type { Check, SavedTrip, TravelPlan } from './types';
import { sessionGaps } from './fact-scope';
import { scheduleRouteLegs, scheduleLegEndpoints } from './route-timing';
import { timeMinutes, tripDates } from './validation';
import { planningFingerprint } from './planning-steps';

export function reviewLegs(trip:SavedTrip,now:number){
  return trip.plan.days.flatMap((day,index)=>scheduleRouteLegs(trip,index,now).map((leg,i)=>{
    const key=day.date+'|'+i+'|'+scheduleLegEndpoints(leg);
    const deficit=leg.status==='ready' && leg.window && leg.required!==undefined
      ? Math.max(0,leg.required-leg.window.available) : undefined;
    const suspect=leg.mode==='walking' && leg.status==='ready' && leg.window && leg.required!==undefined
      && leg.required>90 && leg.required>3*Math.max(0,leg.window.available);
    return {key,date:day.date,leg,deficit,suspect};
  }));
}

// Match only explicit day markers and a unique named sight. Avoid guesses from prose.
export function summaryMismatch(plan:TravelPlan){
  const markers=[...plan.summary.matchAll(/首日|第一天|第二天|第三天|次日|末日|最后一天|第(\d{1,2})天/g)];
  const names=new Map<string,Set<number>>();
  plan.days.forEach((day,i)=>day.items.forEach(a=>{
    if(a.category!=='sight')return;
    const name=a.location.trim().replace(/^[^市]{2,5}市/,'');
    if(name.length<3)return;
    const dates=names.get(name)??new Set<number>();
    dates.add(i);names.set(name,dates);
  }));
  for(const [i,m] of markers.entries()){
    const index=m[1]?Number(m[1])-1:/末日|最后一天/.test(m[0])?plan.days.length-1:/第二天|次日/.test(m[0])?1:m[0]==='第三天'?2:0;
    const clause=plan.summary.slice(m.index,markers[i+1]?.index).split(/[。；\n]/)[0];
    if(/改至|原定|调整|放弃|取消|不去|次日再/.test(clause))continue;
    for(const [name,dates] of names)if(dates.size===1&&!dates.has(index)&&clause.includes(name))return true;
  }
  return false;
}

export function displaySummary(plan:TravelPlan){
  return summaryMismatch(plan)?itinerarySummary(plan):plan.summary;
}

export function inspect(trip:SavedTrip,now:number){
  const legs=reviewLegs(trip,now);
  const findings:Check[]=[...sessionGaps(trip)];
  if(summaryMismatch(trip.plan))findings.push({code:'review_summary',severity:'warning',message:'原总览与逐日安排不一致，已按日程展示。'});
  const dates=tripDates(trip.draft);
  if(dates.length!==trip.plan.days.length || dates.some((date,i)=>trip.plan.days[i]?.date!==date))
    findings.push({code:'review_dates',severity:'error',message:'日期不全或顺序有误，请补齐日程。'});
  for(const {leg,key,date,suspect,deficit} of legs){
    const label=date+'「'+leg.from.name+' → '+leg.to.name+'」';
    if(suspect) findings.push({scope:key,code:'review_place',severity:'error',message:label+'步行耗时异常，请核对同名地点和出入口。'});
    else if(deficit===undefined) findings.push({scope:key,code:'review_route_pending',severity:'warning',message:label+'缺少有效路线或时间窗。'});
    else if(deficit>0) findings.push({scope:key,code:'review_gap',severity:'error',message:label+'还差 '+deficit+' 分钟。'});
  }
  return {legs,findings};
}

// No claims about transport dates, tickets or prices are copied from the early overview.
export function itinerarySummary(plan:TravelPlan){
  return plan.days.filter(day=>day.items.length).map(day=>{
    const sights=day.items.filter(a=>a.category==='sight');
    const first=day.items.find(a=>a.category==='transport'&&/出发|乘坐|高铁|航班/.test(a.title)&&a.start<=(sights[0]?.start??'23:59'))||sights[0]||day.items[0];
    const last=day.items.at(-1)!;
    const end=/返程|返家|回家/.test(last.title)?last:sights.at(-1);
    const label=(item:typeof first)=>(!item.ticketAdmission&&/木偶戏|观演|演出|音乐会|演唱会|话剧/.test(item.title)?'预留 ':'')+item.start+' '+item.title.slice(0,28);
    return day.date.slice(5).replace('-','月')+'日 '+label(first)+(end&&end!==first?'，'+label(end):'');
  }).join('；').slice(0,1500);
}

export function reviewHash(trip:SavedTrip){
  return planningFingerprint({dates:trip.plan.days.map(d=>[d.date,d.city,d.items.map(a=>[a.start,a.end,a.title,a.location])]),
    choices:trip.plan.bookings.map(b=>[b.id,b.options.findIndex(o=>o.selected)]), budget:trip.plan.budget});
}

export function reviewSuggestions(trip:SavedTrip){
  if(!trip.planReview||trip.planReview.fingerprint!==reviewHash(trip))return [];
  if(trip.planReview.proposals?.length){
    const gaps=inspect(trip,Date.now()).findings.filter(c=>c.code==='review_gap');
    return trip.planReview.proposals.flatMap(p=>gaps.some(g=>g.scope===p.issue)?[p.issue.slice(0,10)+' '+p.text]:[]);
  }
  if(!trip.planReview.suggestions?.length)return [];
  return trip.planReview.suggestions.flatMap(text=>{
    const date=text.slice(0,10);
    const place=text.match(/「(.+?)」/)?.[1];
    const minutes=Number(text.match(/(\d+) 分钟/)?.[1]);
    const conflict=trip.checks.some(c=>c.code==='route_time_conflict'&&c.message.includes(date)&&
      c.message.includes(place||'')&&c.message.includes('缺少'+minutes+'分钟'));
    if(!conflict||!place)return [];
    const earlier=text.includes('提前');
    const day=trip.plan.days.find(d=>d.date===date);
    const matches=day?.items.filter(a=>a.category==='sight'&&(a.title.includes(place)||a.location.includes(place)))||[];
    if(matches.length!==1)return [text];
    const visit=matches[0];
    const left=timeMinutes(visit.end)-timeMinutes(visit.start)-minutes;
    if(left>=20)return [text];
    const impact=left>0?'只剩 '+left+' 分钟游览':'将没有游览时间';
    return [text.split('，')[0]+'。如果'+(earlier?'到达':'结束')+'时间不变，'+impact+'，建议另选时段。'];
  });
}

export function reviewChanges(trip:SavedTrip){
  return trip.planReview?.fingerprint===reviewHash(trip)?trip.planReview.changes:[];
}

export const showReviewCheck=(c:Check)=>c.severity!=='info'||c.code==='route_time_missing';

export function reviewStatus(trip:SavedTrip){
  const errors=trip.checks.filter(c=>c.severity==='error');
  if(trip.status==='research_only'||tripDates(trip.draft).some(date=>!trip.plan.days.some(d=>d.date===date&&d.items.length)))return '日程待补齐';
  if(errors.length)return '有 '+errors.length+' 项冲突';
  if(trip.routeNeedsReview||trip.checks.some(showReviewCheck))return '有事项待核实';
  return '未发现已知冲突';
}
