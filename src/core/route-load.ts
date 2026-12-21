import { z } from 'zod';
import { dayBudgets, spotMinutes, type Preview } from './discovery-capacity';
import { requiredPlaces } from './plan-consistency';
import type { TripDraft } from './types';

export const activitySchema=z.object({
  name:z.string().trim().min(1).max(60),
  period:z.enum(['上午','午间','下午','傍晚','夜间']),
  kind:z.enum(['游览','接驳','备选']),
  minutes:z.number().int().min(0).max(1440),
  transfer:z.number().int().min(0).max(360),
  intensity:z.enum(['轻','中','高']),
  reason:z.string().max(100).optional(),
});
export type RouteActivity=z.infer<typeof activitySchema>;
type Budget=ReturnType<typeof dayBudgets>[number];
type Day={date:string; activities:RouteActivity[]};
const key=(name:string)=>name.replace(/[\s·（）()]/g,'').replace(/风景名胜区|风景区|景区$/,'');
export const matchesVisit=(label:string,place:string)=>key(label).includes(key(place));
export const timeLabel=(n:number)=>n<60?n+' 分钟':Math.floor(n/60)+' 小时'+(n%60?' '+n%60+' 分钟':'');
export const routeLine=(a:RouteActivity)=>a.period+' · '+a.name+(a.kind==='游览'?'（'+a.minutes+'分钟，接驳'+a.transfer+'分钟）':'');

export function budgetBrief(draft:TripDraft,legs:Preview[]){
  return '逐日预算（分钟，windows 是从零点起算的空闲段，usable 已扣午餐和机动，含当地转场，visit 是纯游览上限，uncertain 表示交通待核）：'+JSON.stringify(dayBudgets(draft,legs))+
    '。每个地点单列，含顺路点；游览填实际停留与前往该处的转场分钟。接驳仅指长途交通、入住退房等，不夹带游览。午餐休息已预留，不用另列。不要凑数。先保必去，再跨日平衡，次选放不下用备选并说明替换理由。不能把必去改为备选，不压缩时长。早返前夜避免跨年、熬夜。';
}

export function normalizeActivity(a:RouteActivity,draft:TripDraft):RouteActivity {
  if(a.kind==='接驳')return {...a};
  const known=draft.spotResearch?.find(s=>matchesVisit(a.name,s.name));
  const venue=/博物[馆院]|美术馆|纪念馆|遗址/.test(a.name);
  const floor=known?spotMinutes({...known,category:known.suburb?'suburb':'classic'}).visit:0;
  return {...a,minutes:Math.max(a.minutes,floor,venue?120:30),
    transfer:Math.max(known?.suburb?90:15,a.transfer),intensity:venue?'高':a.intensity};
}

export function dayLoad(activities:RouteActivity[],budget:Budget,earlyReturn:boolean,pace:TripDraft['pace']){
  const visits=activities.filter(a=>a.kind==='游览');
  const visit=visits.reduce((n,a)=>n+a.minutes,0);
  const transfer=visits.reduce((n,a)=>n+a.transfer,0);
  const total=visit+transfer;
  const issues:string[]=[];
  const overflow=Math.max(visit-budget.visit,total-budget.usable);
  if(overflow>0)issues.push('超出建议时长 '+timeLabel(overflow));
  const heavy=visits.filter(a=>a.intensity==='高').length;
  if(heavy>=(pace==='packed'?4:3))issues.push('高强度游览过于集中');
  if(earlyReturn && visits.some(a=>a.period==='夜间'||/跨年|通宵|午夜/.test(a.name)))issues.push('次日早返，建议留出晚间休息');
  // Fit visits into uninterrupted intervals. A late stroll can replace daytime leisure on a full day.
  const windows=budget.windows.map(w=>({...w}));
  const starts={上午:0,午间:660,下午:720,傍晚:960,夜间:1080};
  const ends={上午:780,午间:900,下午:1140,傍晚:1260,夜间:1380};
  if(!budget.uncertain && !earlyReturn && windows.length===1 && windows[0].to>=1080 && budget.usable>=360)
    windows[0].to=Math.min(1380,budget.eveningEnd);
  let cursor=0;
  let mealDue=budget.lunch;
  for(const v of visits){
    // A midday gap must actually fit between the two visits, not just in the daily sum.
    if(mealDue && (starts[v.period]>=720 || cursor>=720)){
      cursor=Math.max(690,cursor)+mealDue;
      mealDue=0;
    }
    const slot=windows.find(w=>Math.max(cursor+v.transfer,w.from+v.transfer,starts[v.period])+v.minutes<=Math.min(w.to,ends[v.period]));
    if(!slot){
      if(!overflow)issues.push(v.name+' 与可用时段不匹配');
      break;
    }
    cursor=Math.max(cursor+v.transfer,slot.from+v.transfer,starts[v.period])+v.minutes;
  }
  return {visit,transfer,total,heavy,issues,limit:budget.usable,uncertain:budget.uncertain};
}

export function balanceRoute(days:Day[],draft:TripDraft,legs:Preview[],trim:boolean){
  const budgets=dayBudgets(draft,legs);
  const required=requiredPlaces(draft);
  let previousFull=false;
  return days.map((day,i)=>{
    const early=!!days[i+1] && ((budgets[i+1]?.eveningEnd??1440)<=660 ||
      (i===days.length-2 && !budgets[i+1]?.usable) ||
      days[i+1].activities.some(a=>a.period==='上午' && a.kind==='接驳' && /退房|返程|回程|归|离开|离城/.test(a.name)));
    const activities=day.activities.map(a=>normalizeActivity(a,draft));
    for(const activity of activities){
      const places=[...new Set([...required,...(draft.spotResearch??[]).map(s=>s.name)])]
        .filter(n=>matchesVisit(activity.name,n));
      if(places.some(n=>places.some(other=>!n.includes(other)&&!other.includes(n))) ||
          (activity.kind==='游览' && /→|、|顺路(?:逛|游)/.test(activity.name)))
        throw new Error(activity.name+' 包含多处游览，请拆开提交并分别估时。');
    }
    const evaluate=()=>{
      const load=dayLoad(activities,budgets[i],early,draft.pace);
      if(previousFull && load.visit>0 && load.visit>=budgets[i].visit && load.heavy>=2)
        load.issues.push('连续两天高强度游览，建议留出休息时间');
      return load;
    };
    let load=evaluate();
    if(trim){
      while(load.issues.length){
        const movable=activities.filter(a=>a.kind==='游览' && !required.some(n=>matchesVisit(a.name,n)));
        const item=movable.slice().reverse().find(a=>load.issues.some(s=>s.includes(a.name)) ||
          (early && (a.period==='夜间'||/跨年|通宵|午夜/.test(a.name)))) ?? movable.at(-1);
        if(!item)break;
        item.kind='备选';
        item.reason=load.issues.join('，')+'，可替换当天其他游览';
        load=evaluate();
      }
    }
    previousFull=load.visit>0 && load.visit>=budgets[i].visit && load.heavy>=2;
    const must=activities.filter(a=>a.kind==='游览' && required.some(n=>matchesVisit(a.name,n)));
    return {activities,load,suggest:load.issues.length?must.at(-1)?.name:undefined};
  });
}
