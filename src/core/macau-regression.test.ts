import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, it, vi, beforeEach } from 'vitest';
import { compactAgentMessages, type AgentMessage } from './agent-harness';
import { evidenceContext } from './evidence-context';
import { generateTrip, fallbackPlan } from './agent';
import { demoTrip } from './demo';
import { missingPlanDays, schedulingOverview } from './planning-context';
import { checkPlan } from './validation';
import { revalidateTrip } from './trip-validation';
import { ResearchSession } from './research';
import { newPlanningRun, type PlanningRun } from './planning-run';
import type { SavedTrip, Settings } from './types';
const {request}=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('../platform/bridge',()=>({request}));
const settings:Settings={model:'deepseek-flash',hasKey:true,hasAmapKey:false,searchEnabled:false};
const response=(content:unknown)=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]});
beforeEach(()=>{request.mockReset();});

it('repeated compaction replaces memory and retains complete tool exchanges',()=>{
  let messages:AgentMessage[]=[{role:'system',content:'规则'},{role:'user',content:'会议和已购车票必须保留'}];
  for(let i=0;i<12;i++){
    messages.push({role:'assistant',tool_calls:[{id:String(i),type:'function',function:{name:'read',arguments:'{}'}}]},{role:'tool',tool_call_id:String(i),content:'长网页'.repeat(5000)});
    messages=compactAgentMessages(messages,'本轮事实'.repeat(3000));
    expect(messages.filter(m=>m.content?.startsWith('此前工具原文已压缩。'))).toHaveLength(1);
    expect(JSON.stringify(messages).length).toBeLessThanOrEqual(42000);
    for(const m of messages.filter(m=>m.role==='tool'))expect(messages.some(a=>a.tool_calls?.some(c=>c.id===m.tool_call_id))).toBe(true);
    expect(messages[1].content).toBe('会议和已购车票必须保留');
  }
});
it('all placeholders are research-only even when a complete hotel overview exists',()=>{
  const trip=demoTrip();trip.plan={...trip.plan,days:fallbackPlan(trip.draft,new ResearchSession(settings,new AbortController().signal,()=>{}),'失败').days};
  expect(missingPlanDays(trip.plan,trip.draft)).toHaveLength(trip.plan.days.length);
  expect(checkPlan(trip.plan,trip.draft).some(c=>c.code==='missing_daily_plan' && c.severity==='error')).toBe(true);
  expect(revalidateTrip(trip).status).toBe('research_only');
  expect(trip.plan.days.every(d=>d.items[0].location==='')).toBe(true);
});
it('failed two-day generation retries single dates and reuses successful days',async()=>{
  const trip=demoTrip(),run=newPlanningRun(trip.draft,'split');const {days,...overview}=trip.plan;run.overview=overview;
  let rejected=false;const batches:string[][]=[];
  request.mockImplementation(async(_op,payload)=>{
    const text=payload.messages.at(-1).content as string;
    const match=text.match(/只输出([\d、-]+)的每日行程JSON/);
    if(!match)return response({days});
    const batch=match[1].split('、');batches.push(batch);
    if(batch.length===2 && !rejected){rejected=true;throw new Error('返回格式异常');}
    return response({days:days.filter(d=>batch.includes(d.date))});
  });
  const result=await generateTrip(trip.draft,settings,new AbortController().signal,()=>{},undefined,undefined,undefined,{run,save:async()=>{}});
  expect(missingPlanDays(result.plan,trip.draft)).toEqual([]);
  expect(batches.filter(batch=>batch.length===1)).toHaveLength(3);
  expect(result.plan.days.map(d=>d.date)).toEqual(days.map(d=>d.date));
});
it('missing dates are retried without discarding a successful date',async()=>{
  const trip=demoTrip(),run=newPlanningRun(trip.draft,'missing-date');const {days,...overview}=trip.plan;run.overview=overview;
  const requested:string[][]=[];
  request.mockImplementation(async(_op,payload)=>{
    const dates=(payload.messages.at(-1).content as string).match(/只输出([\d、-]+)的每日行程JSON/)?.[1].split('、') || [];
    requested.push(dates);
    return response({days:days.filter(day=>day.date===dates[0])});
  });
  const result=await generateTrip(trip.draft,settings,new AbortController().signal,()=>{},undefined,undefined,undefined,{run,save:async()=>{}});
  expect(missingPlanDays(result.plan,trip.draft)).toEqual([]);
  expect(requested.filter(batch=>batch.length===1 && batch[0]===days[0].date)).toHaveLength(0);
  expect(requested.some(batch=>batch.length===1 && batch[0]===days[1].date)).toBe(true);
});
it('an exhausted generation preserves research but never reports completion',async()=>{
  const trip=demoTrip(),run=newPlanningRun(trip.draft,'all-fail');const {days: _days,...overview}=trip.plan;run.overview=overview;
  request.mockRejectedValue(new Error('离线模拟服务失败'));
  const result=await generateTrip(trip.draft,settings,new AbortController().signal,()=>{},undefined,undefined,undefined,{run,save:async()=>{}});
  expect(result.status).toBe('research_only');
  expect(result.apiRuns?.at(-1)?.status).not.toBe('completed');
  expect(result.plan.bookings.length).toBeGreaterThan(0);
});
it.skipIf(!existsSync('artifacts/macau-incident/run.json'))('replays the actual oversized Macau checkpoint locally without external calls',async()=>{
  const run=JSON.parse(readFileSync('artifacts/macau-incident/run.json','utf8')) as PlanningRun;
  const old=JSON.parse(readFileSync('artifacts/macau-incident/trip.json','utf8')) as SavedTrip;
  const compact=evidenceContext(old.sources,12000,['澳门']);
  expect(JSON.stringify(compact).length).toBeLessThanOrEqual(12000);
  expect(JSON.stringify(schedulingOverview(run.overview!,['2026-11-03','2026-11-04'])).length).toBeLessThan(22000);
  const sizes:number[]=[];
  request.mockImplementation(async(op,payload)=>{
    expect(op).toBe('chat');sizes.push(JSON.stringify(payload).length);
    const text=payload.messages.at(-1).content as string;
    const dates=text.match(/只输出([\d、-]+)的每日行程JSON/)?.[1].split('、') || [];
    expect(JSON.stringify(payload.messages)).toContain('银河国际会议中心');
    return response({days:dates.map(date=>({date,city:date<'2026-11-06'?'澳门':date<'2026-11-07'?'广州':'深圳',theme:'离线回放安排',items:[{start:'09:00',end:'18:00',title:'离线合成活动',category:'rest',description:'验证生成流程，非真实旅行建议',location:'离线测试区域',transport:'步行',cost:0,sourceIds:[],imageRefs:[]}]}))});
  });
  const result=await generateTrip(old.draft,settings,new AbortController().signal,()=>{},undefined,undefined,undefined,{run,save:async()=>{}});
  expect(missingPlanDays(result.plan,old.draft)).toEqual([]);
  expect(Math.max(...sizes)).toBeLessThan(120000);
  expect(sizes).toHaveLength(3);
  writeFileSync('artifacts/macau-incident/context-replay.json',JSON.stringify({kind:'offline-mocked-model',sourceCount:old.sources.length,evidenceChars:JSON.stringify(compact).length,requests:sizes,days:result.plan.days.length,networkCalls:0},null,2));
});

