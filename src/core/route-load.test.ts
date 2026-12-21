import { describe, expect, it } from 'vitest';
import { emptyDraft } from './types';
import { dayBudgets, estimateCapacity } from './discovery-capacity';
import { confirmedNotes, parseSkeleton } from './skeleton-planner';
import { jointChecks } from './plan-consistency';
import { demoTrip } from './demo';
import type { RouteActivity } from './route-load';
import type { DiscoverySpot } from './city-discovery-agent';

const draft={...emptyDraft(),origin:'南京',destination:'成都',startDate:'2026-12-29',endDate:'2027-01-01',pace:'relaxed' as const,mustVisit:'成都杜甫草堂博物馆、四川博物院'};
const legs=[
  {direction:'去程',route:'南京 → 成都',options:[],timingOnly:['G1442 11:46 → 23:41 仅供估时']},
  {direction:'返程',route:'成都 → 南京',options:['G705 10:23 → 18:29'],timingOnly:[]},
];
const activity=(name:string,period:RouteActivity['period'],minutes=90,kind:RouteActivity['kind']='游览'):RouteActivity=>
  ({name,period,minutes,kind,transfer:30,intensity:'中'});
const days=[
  [activity('夜抵成都办理入住','夜间',0,'接驳')],
  [activity('成都杜甫草堂博物馆','上午',130),activity('四川博物院','下午',120),activity('武侯祠博物馆','傍晚'),activity('锦里','傍晚'),activity('南郊公园','夜间',45)],
  [activity('文殊院','上午'),activity('东郊记忆','下午'),activity('春熙路跨年','夜间',60)],
  [activity('退房返程','上午',0,'接驳')],
];
const raw={title:'成都三日：草堂问诗',summary:'夜抵成都，漫游草堂与古寺，春熙路跨年。',stayArea:'春熙路',stayReason:'方便乘坐地铁',
  budgetSplit:[{category:'住宿',estimate:600,note:'三晚'}],
  days:days.map((activities,i)=>({date:['2026-12-29','2026-12-30','2026-12-31','2027-01-01'][i],city:'成都',theme:'成都慢游',activities}))};

describe('逐日时间预算',()=>{
  it('夜抵早返只保留两个游览日，既检查转场也检查游览',()=>{
    const budgets=dayBudgets(draft,legs);
    expect(budgets.map(b=>b.visit)).toEqual([0,270,270,0]);
    expect(budgets.map(b=>b.usable)).toEqual([0,360,360,0]);
    const spots=days[1].map(a=>({name:a.name,duration:'2小时',category:'classic'} as DiscoverySpot));
    const estimate=estimateCapacity(draft,spots,spots,[],1,legs);
    expect(estimate.max).toBe(4);
    expect(estimate.required).toBeGreaterThan(estimate.available);
    expect(estimate.mustFits).toBe(false);
  });
  it('单边无班次保守处理，不把两个零散空档拼成一次游览',()=>{
    const partial=dayBudgets(draft,legs.slice(0,1));
    expect(partial.at(-1)).toMatchObject({uncertain:true,usable:120});
    const spot={name:'郊外',duration:'5小时',category:'suburb'} as DiscoverySpot;
    const estimate=estimateCapacity(draft,[spot],[spot],[],1,legs);
    expect(estimate.required).toBeLessThan(estimate.available);
    expect(estimate.mustFits).toBe(false);
  });
  it('先要求重排，仍超时则分离非必去和跨年项目，保留时长交给正式规划',()=>{
    expect(()=>parseSkeleton(raw,draft,legs)).toThrow(/超出建议时长.*次日早返/);
    const result=parseSkeleton(raw,draft,legs,true);
    expect(result.title).toBe('成都4日：草堂问诗');
    expect(result.days[1].places).toEqual(['成都杜甫草堂博物馆','四川博物院']);
    expect(result.review?.[1].load).toMatchObject({visit:250,transfer:60,issues:[]});
    expect(result.days[2].places).toEqual(['文殊院','东郊记忆']);
    expect(result.summary).not.toContain('跨年');
    expect(confirmedNotes(result,draft)).toContain('130分钟，接驳30分钟');
    expect(confirmedNotes(result,draft)).toContain('备选（仅供替换');
  });
  it('必去超出容量时保留并提示，不得用备选或接驳顶替',()=>{
    const must={...draft,mustVisit:draft.mustVisit+'、武侯祠博物馆'};
    const result=parseSkeleton(raw,must,legs,true);
    expect(result.review?.[1].suggest).toBe('武侯祠博物馆');
    expect(result.days[1].places).toContain('武侯祠博物馆');
    const bad=structuredClone(raw);
    bad.days[1].activities[2].kind='备选';
    expect(()=>parseSkeleton(bad,must,legs,true)).toThrow(/必去地点/);
  });
  it('正式规划对只有两个完整游玩日的高强度安排提出复核',()=>{
    const plan=demoTrip().plan;
    const day=plan.days[0];
    day.items=days[1].slice(0,3).map((a,i)=>({...day.items[0],category:'sight',title:a.name,location:a.name,
      start:['09:00','13:00','16:00'][i],end:['11:30','15:00','18:00'][i]}));
    expect(jointChecks(plan,draft).some(c=>c.code==='day_visit_pressure'&&c.scope===day.date)).toBe(true);
  });
});
