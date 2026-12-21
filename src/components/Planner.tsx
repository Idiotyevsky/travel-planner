import { timeLabel } from '../core/route-load';
import './route-load.css';
import type {VerifyHandler,VerifyRequest} from '../core/xhs-research';
import {combineClues} from '../core/trip-research';
import {studyDepth} from '../core/note-strategy';
import { PreferenceStrip } from './TravelPreferences';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronRight, Compass, ListChecks, LoaderCircle, MapPin, Send, Sparkles, WandSparkles } from 'lucide-react';
import type { Settings, TripDraft } from '../core/types';
import {SkeletonStay} from './SkeletonStay';
import { generateTripSkeleton, reviseTripSkeleton, confirmedNotes, type TripSkeleton } from '../core/skeleton-planner';
import {
  applyDiscoveryToDraft, retainDiscoveryChoices,
  landmarkKey, discoveryCitiesForDraft,
  generateCityDiscovery,
  type CityDiscoveryBoardData,
} from '../core/city-discovery-agent';
import { canUseLlm } from '../core/providers';
import { draftErrors, hotelBudgetError, totalBudget, tripDates, timeMinutes } from '../core/validation';
import RouteFields from './RouteFields';
import TravelDatePicker from './TravelDatePicker';
import FixedCommitmentsEditor from './FixedCommitmentsEditor';
import CityDiscoveryBoard, { type DiscoverySelection } from './CityDiscoveryBoard';
import { fixedCommitmentErrors, fixedCommitmentSuggestions } from '../core/fixed-events';
import { chooseCompanions, chooseTravelers } from '../core/planner-input';
import { routeLabel } from '../core/trip-route';
import TravelPartyEditor from './TravelPartyEditor';
import RoomAssignmentsEditor from './RoomAssignmentsEditor';
import { resizeRoomAssignments } from '../core/travel-party';
import DietFields from './DietFields';
import MobilityFields from './MobilityFields';

export type PlannerStep = 0 | 1 | 2;
type Props = { step: PlannerStep; onStep: (value: PlannerStep) => void; draft: TripDraft; onChange: (draft: TripDraft) => void; onExtract: () => void; onGenerate: (overrideDraft?: TripDraft) => void; onDemo: () => void; connected: boolean; settings?: Settings; reviewVersion: number; extractedChanges?: string[]; onOpenCounsel?: () => void };
const steps = ['路线与日期', '同行与偏好', '确认行程'];
const interests = ['当地美食', '自然风光', '历史人文', '城市漫步', '摄影打卡', '亲子体验', '艺术展馆', '购物休闲'];
const paceLabels = { relaxed: '轻松慢游', balanced: '均衡安排', packed: '尽量多玩' };
function Choices({ values, selected, onSelect }: { values: string[]; selected: string | string[]; onSelect: (value: string) => void }) {
  return <div className="choices">{values.map(value => { const active = Array.isArray(selected) ? selected.includes(value) : selected === value; return <button type="button" key={value} className={`choice ${active ? 'selected' : ''}`} aria-pressed={active} onClick={() => onSelect(value)}>{value}{active && <Check size={15}/>}</button>; })}</div>;
}
type PendingVerification=VerifyRequest & {finish:(choice:'continue'|'skip')=>void};
function VerificationDialog({request,cancel}:{request:PendingVerification;cancel?:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [state,setState]=useState<'ready'|'opening'|'opened'|'error'>('ready');
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const open=async()=>{
    setState('opening');
    try{await request.show();setState('opened')}catch{setState('error')}
  };
  return <dialog ref={dialog} className="atlas-verify" aria-labelledby="xhs-verify-title"
    onCancel={e=>{e.preventDefault();request.finish('skip')}}>
    <small>调研暂停 · 已读 {request.readCount} 篇小红书笔记</small>
    <h3 id="xhs-verify-title">{request.repeated?'小红书仍需验证':'小红书需要登录或验证'}</h3>
    <p>请在小红书窗口手动完成验证，再回来点「继续」。</p>
    <p className="atlas-resume">继续后将{request.title}</p>
    {state==='error'&&<p role="alert">未能打开窗口，请再试一次或跳过。</p>}
    <div>
      <button type="button" className={state==='opened'?'secondary':'primary'} disabled={state==='opening'} onClick={()=>void open()}>
        {state==='opened'?'重新打开窗口':state==='opening'?'正在打开…':'去验证'}</button>
      <button type="button" className={state==='opened'?'primary':'secondary'} disabled={state==='opening'} onClick={()=>request.finish('continue')}>验证完成，继续</button>
    </div>
    <small>10 分钟后自动跳过小红书，保留已读资料。</small>
    <div><button type="button" className="text-button" onClick={()=>request.finish('skip')}>跳过小红书</button>
      {cancel&&<button type="button" className="text-button" onClick={cancel}>取消本轮调研</button>}</div>
  </dialog>;
}

export default function Planner({ step, onStep, draft, onChange, onExtract, onGenerate, onDemo, connected, settings, reviewVersion, extractedChanges = [], onOpenCounsel }: Props) {
  const [attempted, setAttempted] = useState(false), [editingCommitment, setEditingCommitment] = useState(false), root = useRef<HTMLDivElement>(null);
  const [reviewedSuggestions, setReviewedSuggestions] = useState('');
  const cities=discoveryCitiesForDraft(draft);
  const [boards,setBoards]=useState<Record<string,CityDiscoveryBoardData>>({});
  const [current,setCurrent]=useState('');
  const discovery=boards[current];
  const selections=useRef<Record<string,DiscoverySelection>>({});
  const discoveryAbort=useRef<AbortController|null>(null);
  useEffect(()=>()=>discoveryAbort.current?.abort(),[]);
  const setDiscovery=(update:(board:CityDiscoveryBoardData)=>CityDiscoveryBoardData)=>{
    setBoards(all=>all[current]?{...all,[current]:update(all[current])}:all);
  };
  const depth=studyDepth(settings?.apiPolicy);
  const skipStudy=useRef<AbortController|null>(null);
  const [investigating,setInvestigating]=useState('');
  const [activity,setActivity]=useState<string[]>([]);
  const logProgress=(msg:string)=>{
    setStudyProgress(msg);
    setActivity(rows=>[...rows.slice(-29),msg]);
  };
  const [verification,setVerification]=useState<PendingVerification>();
  const verifyXhs:VerifyHandler=request=>new Promise(resolve=>{
    if(request.signal.aborted){resolve('skip');return}
    let settled=false;
    const finish=(choice:'continue'|'skip')=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      request.signal.removeEventListener('abort',skip);
      setVerification(current=>current?.finish===finish?undefined:current);
      resolve(choice);
    };
    const skip=()=>finish('skip');
    const timer=setTimeout(skip,10*60*1000);
    request.signal.addEventListener('abort',skip,{once:true});
    setVerification({...request,finish});
  });
  const [studyProgress,setStudyProgress]=useState("");
  const [discoveryBusy, setDiscoveryBusy] = useState(false);
  const [discoveryMoreBusy, setDiscoveryMoreBusy] = useState(false);
  const [discoveryError, setDiscoveryError] = useState('');
  const [skeleton, setSkeleton] = useState<TripSkeleton | null>(null);
  const [acceptedPressure,setAcceptedPressure]=useState<TripSkeleton|null>(null);
  const needsDecision=!!skeleton?.review?.some(r=>r.load.issues.length) && acceptedPressure!==skeleton;
  const [stayChoices,setStayChoices]=useState<Record<string,string>>({});
  useEffect(()=>{
    setStayChoices({});
    if(skeleton)root.current?.querySelector('.skeleton-preview-card')?.scrollIntoView({block:'start'});
  },[skeleton]);
  const [skeletonBusy, setSkeletonBusy] = useState(false), [skeletonError, setSkeletonError] = useState('');
  const [skeletonFeedback, setSkeletonFeedback] = useState('');
  const discoveryPanel=useRef<HTMLElement>(null);
  const picking=step===2 && (!!discovery||discoveryBusy) && !skeleton;
  useEffect(()=>{
    if(picking)discoveryPanel.current?.scrollIntoView({block:'start'});
  },[picking]);
  const lastDestinationRef = useRef(cities.join('|'));
  useEffect(() => {
    const trimmed=cities.join('|');
    if (trimmed !== lastDestinationRef.current) {
      lastDestinationRef.current = trimmed;
      discoveryAbort.current?.abort();
      setDiscoveryBusy(false);setDiscoveryMoreBusy(false);
      discoveryAbort.current=new AbortController();
      const retained=Object.fromEntries(Object.entries(boards).filter(([city])=>cities.includes(city)));
      setBoards(retained);
      setCurrent(city=>retained[city] ? city : cities.find(c=>retained[c]) || '');
      for(const city of Object.keys(selections.current)){
        if(!retained[city])delete selections.current[city];
      }
      setDiscoveryError('');
      setSkeleton(null);
      setSkeletonError('');
    }
  }, [draft.destination,draft.waypoints]);
  const update = <K extends keyof TripDraft>(key: K, value: TripDraft[K]) => onChange({ ...draft, [key]: value });
  const dates = tripDates(draft), rooms = draft.roomCount ?? Math.ceil(draft.travelers / 2), nights = Math.max(0, dates.length - 1), total = totalBudget(draft);
  const lodging = draft.hotelNightlyBudget != null && !hotelBudgetError(draft) && Number.isInteger(rooms) && rooms > 0 ? Math.round(draft.hotelNightlyBudget * rooms * nights * 100) / 100 : null;
  const routeErrors = [!draft.origin.trim() && '填写出发地', !draft.destination.trim() && '填写目的地', draft.waypoints.some(w => !w.trim()) && '填写或删除空白途经地', !dates.length && '选择 1～14 天的出发与返回日期', (!Number.isFinite(timeMinutes(draft.startTime)) || !Number.isFinite(timeMinutes(draft.endTime)) || draft.startDate === draft.endDate && draft.startTime >= draft.endTime) && '检查出发与到家时间'].filter(Boolean) as string[];
  const suggestions = fixedCommitmentSuggestions(draft), suggestionKey = JSON.stringify(suggestions);
  const reviewSuggestions = suggestions.length > 0 && reviewedSuggestions !== suggestionKey;
  const errors = draftErrors(draft), fixedErrors = fixedCommitmentErrors(draft);
  const commitmentErrors = [...fixedErrors, ...(editingCommitment ? ['请确认或取消正在编辑的固定要求。'] : [])];
  const budgetErrors = errors.filter(e => !fixedErrors.includes(e) && !/出发地|目的地|途经地|日期|出发和返回时间|返回时间必须/.test(e));
  const focusSection = (id: string) => {
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLElement>(`#${id}`);
      if (el instanceof HTMLDetailsElement) el.open = true;
      el?.scrollIntoView({ block: 'center' });
      el?.querySelector<HTMLElement>('input:not(:disabled), select, button:not(:disabled)')?.focus({ preventScroll: true });
    });
  };
  const stopInvestigation=()=>{
    discoveryAbort.current?.abort();
    discoveryAbort.current=null;
    setDiscoveryBusy(false);setDiscoveryMoreBusy(false);setStudyProgress('');
  };
  const changeStep = (value: PlannerStep, section?: string) => {
    if(value!==2){stopInvestigation();setSkeleton(null)}
    onStep(value);
    if (section) focusSection(section);
    else requestAnimationFrame(() => {
      root.current?.scrollIntoView({ block: 'start' });
      root.current?.querySelector<HTMLElement>(`#planner-step-${value}`)?.focus({ preventScroll: true });
    });
  };
  const advance = (target: PlannerStep) => {
    if (target <= step) { changeStep(target); return; }
    if (routeErrors.length) {
      setAttempted(true);
      changeStep(0, 'planner-route');
    } else if (target === 2 && (errors.length || commitmentErrors.length || reviewSuggestions)) {
      setAttempted(true);
      changeStep(1, commitmentErrors.length || reviewSuggestions ? 'planner-commitments' : 'planner-budget');
    } else {
      setAttempted(false);
      changeStep(target);
    }
  };
  const start = (approvedSkeleton?: TripSkeleton) => {
    if (routeErrors.length || errors.length || commitmentErrors.length || reviewSuggestions) {
      setAttempted(true);
      if (routeErrors.length) changeStep(0, 'planner-route');
      else changeStep(1, commitmentErrors.length || reviewSuggestions ? 'planner-commitments' : 'planner-budget');
      return;
    }
    if (approvedSkeleton) {
      if(needsDecision)return;
      const mergedNotes=confirmedNotes(approvedSkeleton,draft,stayChoices);
      if(!mergedNotes){
        setSkeletonError('初稿无法完整写入。请检查日期和必去地点，精简描述，或返回后按已选景点直接生成。');
        return;
      }
      const nextDraft = { ...draft, notes: mergedNotes };
      onChange(nextDraft);
      onGenerate(nextDraft);
      return;
    }
    onGenerate();
  };
  const buildSkeleton = async (overrideDraft?: TripDraft) => {
    const targetDraft = overrideDraft || draft;
    if (routeErrors.length || errors.length || commitmentErrors.length || reviewSuggestions) {
      setAttempted(true);
      if (routeErrors.length) changeStep(0, 'planner-route');
      else changeStep(1, commitmentErrors.length || reviewSuggestions ? 'planner-commitments' : 'planner-budget');
      return;
    }
    if (!settings || !canUseLlm(settings, 'fast')) { onGenerate(overrideDraft); return; }
    setSkeletonBusy(true); setSkeletonError('');
    try {
      const next = await generateTripSkeleton(targetDraft, settings, new AbortController().signal);
      setSkeleton(next);
    } catch (error) {
      setSkeletonError(error instanceof Error ? error.message : '骨架生成失败，可直接生成完整行程。');
    } finally {
      setSkeletonBusy(false);
    }
  };
  const buildDiscovery = async (city=current||draft.destination.trim()) => {
    if (routeErrors.length || errors.length || commitmentErrors.length || reviewSuggestions) {
      setAttempted(true);
      if (routeErrors.length) changeStep(0, 'planner-route');
      else changeStep(1, commitmentErrors.length || reviewSuggestions ? 'planner-commitments' : 'planner-budget');
      return;
    }
    if (!settings || !canUseLlm(settings, 'fast')) { onGenerate(); return; }
    setStudyProgress("");setDiscoveryBusy(true); setDiscoveryError(''); setSkeleton(null);
    discoveryAbort.current?.abort();
    const ctl=new AbortController();
    discoveryAbort.current=ctl;
    const skip=new AbortController();
    skipStudy.current=skip;
    setActivity([]);setInvestigating(city);
    try {
      const board=await generateCityDiscovery(draft,settings,ctl.signal,city,msg=>{
        if(!ctl.signal.aborted)logProgress(msg);
      },depth,skip.signal,undefined,verifyXhs);
      if(ctl.signal.aborted)return;
      const selected=selections.current[city];
      setBoards(prev=>({...prev,[city]:retainDiscoveryChoices(board,prev[city],selected)}));
      setCurrent(city);
    } catch(error){
      if(!ctl.signal.aborted)setDiscoveryError(error instanceof Error ? error.message : '未能完成调研，请重试。');
    } finally {
      if(!ctl.signal.aborted)setDiscoveryBusy(false);
    }
  };
  const refineDiscovery=async (choice:DiscoverySelection,question:string)=>{
    if(!discovery||!settings||discoveryMoreBusy||discoveryBusy)return false;
    const ctl=new AbortController();
    discoveryAbort.current?.abort();
    discoveryAbort.current=ctl;
    const skip=new AbortController();
    skipStudy.current=skip;
    setDiscoveryMoreBusy(true);setDiscoveryError('');setSkeletonError('');
    setStudyProgress('正在整理已有资料');
    try{
      const next=await generateCityDiscovery(draft,settings,ctl.signal,current,
          msg=>{if(!ctl.signal.aborted)setStudyProgress(msg)},depth,skip.signal,{board:discovery,question,choices:choice},verifyXhs);
        ctl.signal.throwIfAborted();
        setDiscovery(prev=>retainDiscoveryChoices(next,prev,choice));
      return true;
    }catch(error){
      if(!ctl.signal.aborted)setDiscoveryError(error instanceof Error?error.message:'暂时无法完成，请稍后再试。');
      return false;
    }finally{
      if(!ctl.signal.aborted)setDiscoveryMoreBusy(false);
    }
  };
  const addCustomDiscoverySpot = (name: string,area?:string) => {
    setDiscovery(prev => {
      if (!prev) return prev;
      const existing=prev.spots.find(s=>landmarkKey(s.name,current)===landmarkKey(name,current));
      if(existing)return {...prev,spots:prev.spots.map(s=>s===existing?{...s,custom:true,reserve:false,defaultPick:'must' as const}:s)};
      return {
        ...prev,
        spots: [
          ...prev.spots,
          {
            id: `custom-${Date.now()}`,
            name: name.trim(),
            category: 'hidden',
            area:area||current,
            duration: '弹性安排',
            honestTake: '你手动加入的心仪去处，已自动标为「必去」并锁入后续规划。',
            defaultPick: 'must',
            custom: true,
          },
        ],
      };
    });
  };
  const allSelections=(selection:DiscoverySelection)=>{
    const entries=cities.map(city=>({city,pick:city===current?selection:selections.current[city]})).filter(e=>e.pick);
    if(entries.length<=1)return selection;
    return {
      travelResearch:combineClues(entries.map(e=>e.pick.travelResearch||[])),
      spotResearch:entries.flatMap(e=>e.pick.spotResearch||[]),
      mustNames:entries.flatMap(e=>e.pick.mustNames),
      maybeNames:entries.flatMap(e=>e.pick.maybeNames||[]),
      releasedNames:entries.flatMap(e=>e.pick.releasedNames),
      dropNames:entries.flatMap(e=>e.pick.dropNames).filter(n=>!entries.some(e=>e.pick.mustNames.includes(n))),
      cityNotes:entries.map(({city,pick})=>city+' · 必去 '+(pick.mustNames.join('、')||'不限')+' · 有空 '+(pick.maybeNames?.join('、')||'不限')+' · 避开 '+(pick.dropNames.join('、')||'无')),
      spotNotes:Object.fromEntries(entries.flatMap(e=>Object.entries(e.pick.spotNotes||{}).map(([n,v])=>[e.city+' · '+n,v]))),
    };
  };
  const handleDiscoverySkeleton = (selection: DiscoverySelection) => {
    const merged = applyDiscoveryToDraft(draft, allSelections(selection));
    onChange(merged);
    void buildSkeleton(merged);
  };
  const handleDiscoveryGenerate = (selection: DiscoverySelection) => {
    const merged = applyDiscoveryToDraft(draft, allSelections(selection));
    onChange(merged);
    onGenerate(merged);
  };
  const applySkeletonFeedback = async (feedback=skeletonFeedback) => {
    if (!skeleton || !feedback.trim() || !settings || !canUseLlm(settings, 'fast') || skeletonBusy) return;
    setSkeletonBusy(true); setSkeletonError('');
    try {
      const next = await reviseTripSkeleton(skeleton, draft, feedback.trim(), settings, new AbortController().signal);
      setSkeleton(next);
      setSkeletonFeedback('');
    } catch (error) {
      setSkeletonError(error instanceof Error ? error.message : '骨架微调未完成，原骨架已保留。');
    } finally {
      setSkeletonBusy(false);
    }
  };
  const formatMoney = (n: number) => `¥${n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}`;
  return <div className={picking?'planner-studio exploring':'planner-studio'} ref={root}>
    <header className="release-page-heading"><h1>规划旅行</h1><button className="text-button" onClick={onDemo}>查看示例</button></header>
    <PreferenceStrip draft={draft} update={onChange}/>
    <ol className="planner-steps" aria-label="规划步骤">
      {steps.map((label, index) => <li key={label}>
        <button id={`planner-step-${index}`} type="button" aria-current={index === step ? 'step' : undefined}
          onClick={() => advance(index as PlannerStep)}>{index < step ? <Check size={16} aria-hidden/> : <span>{index + 1}</span>}{label}</button>
      </li>)}
    </ol>
    <div className={picking?'studio-layout is-picking':'studio-layout'}><div className="studio-fields">
      <div hidden={step !== 0} className="planner-step-panel">
        <details className="planner-extract" open><summary>一句话描述想法（AI 自动填表）</summary>
          <label className="sr-only" htmlFor="description">旅行描述</label>
          <textarea id="description" value={draft.description} maxLength={5000} onChange={e => update('description', e.target.value)} placeholder="例如：两人从上海去苏州玩 2 天，12 月 26–27 日，预算 2500 元，必去拙政园和平江路，节奏轻松。" rows={2}/>
          <button className="secondary" onClick={onExtract} disabled={!draft.description.trim()}><WandSparkles size={16} aria-hidden/>{connected ? '提取需求' : '配置模型'}</button>
        </details>
        {reviewVersion > 0 && <details className="studio-changes" open><summary>{extractedChanges.length ? `已更新 ${extractedChanges.length} 项` : '没有新增信息'}</summary>{extractedChanges.length > 0 && <ul>{extractedChanges.map((change, index) => <li key={index}>{change}</li>)}</ul>}</details>}
      <section className="studio-paper route-paper" id="planner-route" aria-labelledby="route-title">
        <header className="route-paper-head">
          <h2 id="route-title">路线与日期</h2>
          {onOpenCounsel && (
            <button
              type="button"
              className="grill-trigger-btn"
              onClick={onOpenCounsel}
            >
              <Compass size={14} aria-hidden /> 还没想好去哪？去心旅室聊聊
            </button>
          )}
        </header>
        <RouteFields draft={draft} onChange={onChange}/>
        <TravelDatePicker startDate={draft.startDate} endDate={draft.endDate} onChange={(startDate,endDate)=>onChange({...draft,startDate,endDate})}/>
        <div className="studio-time"><label>最早出发<input aria-label="首日最早出发" type="time" value={draft.startTime} onChange={e => update('startTime',e.target.value)}/></label><span>→</span><label>最晚到家<input aria-label="末日最晚到家" type="time" value={draft.endTime} onChange={e => update('endTime',e.target.value)}/></label><span>{dates.length ? `${dates.length} 天 · 含往返时间` : '支持 1～14 天'}</span></div>
        {attempted && routeErrors.length > 0 && <p className="studio-error" role="alert">{routeErrors.join('；')}</p>}
      </section>
      </div>
      <div hidden={step !== 1} className="planner-step-panel"><section className="studio-paper budget-paper" id="planner-budget" aria-labelledby="budget-title"><header><h2 id="budget-title">同行与预算</h2></header><div className="form-grid"><label className="field"><span>同行人数（含自己）</span><input type="number" min={1} max={30} step={1} value={draft.travelers || ''} onChange={e => onChange(chooseTravelers(draft,Number(e.target.value)))}/></label><label className="field"><span>同行情况</span><select aria-label="同行情况" value={draft.companions} onChange={e => onChange(chooseCompanions(draft,e.target.value))}>{['独自旅行','两人同行','朋友结伴','亲子出游','带长辈','其他同行情况',...(!['独自旅行','两人同行','朋友结伴','亲子出游','带长辈','其他同行情况'].includes(draft.companions) ? [draft.companions] : [])].map(v => <option key={v}>{v}</option>)}</select></label></div><div className="studio-money"><label className="field"><span>旅行预算（元）</span><input type="number" min={1} max={10000000} value={draft.budget || ''} onChange={e => update('budget',Number(e.target.value))} /></label><div role="group" aria-label="预算计算方式"><button aria-pressed={draft.budgetType === 'total'} onClick={() => update('budgetType','total')}>合计</button><button aria-pressed={draft.budgetType === 'person'} onClick={() => update('budgetType','person')}>每人</button></div></div><label className="check-label"><input type="checkbox" checked={draft.includeTransport} onChange={e => update('includeTransport',e.target.checked)}/>包含往返车票 / 机票</label><label className="check-label"><input type="checkbox" checked={draft.budgetHardLimit === true} onChange={e => update('budgetHardLimit',e.target.checked)}/>严格不超预算</label>
      <TravelPartyEditor draft={draft} onChange={onChange}/>
      <div className="studio-lodging"><h3>住宿预算</h3><div className="form-grid"><label className="field"><span>每晚房间数</span><input type="number" min={1} max={30} step={1} value={rooms || ''} onChange={e => onChange(resizeRoomAssignments({ ...draft, roomCount: Number(e.target.value) }))}/></label><label className="field"><span>期望每晚价位（元/间）</span><input type="number" min={0.01} max={10000000} step="0.01" value={draft.hotelNightlyBudget ?? ''} onChange={e => update('hotelNightlyBudget',e.target.value === '' ? null : Number(e.target.value))} placeholder="选填，留空按总预算安排"/></label></div><RoomAssignmentsEditor draft={draft} rooms={rooms} onChange={onChange}/><label className="check-row"><input type="checkbox" checked={draft.hotelBudgetStrict || false} onChange={e=>update('hotelBudgetStrict',e.target.checked)}/>严格不超过此价位</label>{lodging !== null && nights > 0 && <p>约 {rooms} 间 × {nights} 晚，合 {formatMoney(lodging)}</p>}{lodging !== null && nights > 0 && total > 0 && <div className="studio-budget-strip"><div role="img" aria-label={`住宿占总预算约${Math.round(lodging/total*100)}%`}><i style={{width:`${Math.min(100,lodging/total*100)}%`}}/></div><span>{lodging > total ? '住宿预期已高于总预算' : `其余项目预留约 ${formatMoney(total-lodging)}`}</span></div>}</div>{attempted && budgetErrors.length > 0 && <p className="studio-error" role="alert">{budgetErrors.join('；')}</p>}</section>
      <section className="studio-preferences" aria-labelledby="preferences-title"><h2 id="preferences-title">旅行偏好</h2><details><summary><strong>游玩与交通</strong><span>{draft.interests.length ? draft.interests.join(' · ') : '兴趣不限'} · {paceLabels[draft.pace]}</span></summary><div><Choices values={interests} selected={draft.interests} onSelect={v => update('interests',draft.interests.includes(v) ? draft.interests.filter(i=>i!==v) : [...draft.interests,v])}/><div className="field-label space-top">旅行节奏</div><Choices values={Object.values(paceLabels)} selected={paceLabels[draft.pace]} onSelect={v => update('pace',(Object.keys(paceLabels) as (keyof typeof paceLabels)[]).find(k => paceLabels[k]===v)!)}/><label className="field space-top"><span>交通偏好</span><select value={draft.transport} onChange={e=>update('transport',e.target.value)}>{Array.from(new Set(['灵活选择','高铁优先','飞机优先','自驾','公共交通优先',draft.transport])).map(v=><option key={v}>{v}</option>)}</select></label><label className="field space-top"><span>必去的地方</span><input value={draft.mustVisit} maxLength={1000} onChange={e=>update('mustVisit',e.target.value)} placeholder="例如：云冈石窟、悬空寺"/></label></div></details>
      <details><summary><strong>住宿与饮食</strong><span>{draft.hotel}{draft.diet ? ` · ${draft.diet}` : draft.dietRestrictions ? ' · 有饮食禁忌' : ' · 饮食不限'}</span></summary><div><label className="field"><span>住宿偏好</span><select value={draft.hotel} onChange={e=>update('hotel',e.target.value)}>{Array.from(new Set(['灵活选择','经济型','舒适型','品质酒店','特色民宿',draft.hotel])).map(v=><option key={v}>{v}</option>)}</select></label><DietFields draft={draft} onChange={onChange}/></div></details>
      <details><summary><strong>步行与无障碍</strong><span>{[draft.mobility?.maxWalkingMeters ? `每段最多 ${draft.mobility.maxWalkingMeters} 米` : '', draft.mobility?.stepFree ? '无台阶通行' : ''].filter(Boolean).join(' · ') || '按需填写'}</span></summary><div><MobilityFields draft={draft} onChange={onChange}/></div></details>
      <details><summary><strong>特别要求与已订安排</strong><span>{draft.notes || '按需补充'}</span></summary><div><label className="field"><span>需要保留或避开的安排</span><textarea rows={3} maxLength={3000} value={draft.notes} onChange={e=>update('notes',e.target.value)} placeholder="例如：不爬山；第二晚已订某酒店，请保留。"/></label></div></details>
      <FixedCommitmentsEditor draft={draft} errors={commitmentErrors} showErrors={attempted} suggestions={suggestions} showSuggestionReview={reviewSuggestions} onKeepAsNotes={() => setReviewedSuggestions(suggestionKey)} onChange={items => update('fixedCommitments', items)} onEditingChange={setEditingCommitment}/></section>
      </div>
      <section hidden={step !== 2||picking} className="planner-confirm" aria-labelledby="planner-confirm-title">
        <h2 id="planner-confirm-title">确认行程</h2>
        <div className="trip-summary-row"><span>路线与日期</span><p>{routeLabel(draft)}<br/>{draft.startDate} 至 {draft.endDate} · {dates.length} 天<br/>{draft.startTime} 出发 · {draft.endTime} 前返回</p>
          <button className="text-button" onClick={() => changeStep(0)}>修改路线</button></div>
        <div className="trip-summary-row"><span>同行与预算</span><p>{draft.travelers} 人 · {draft.companions}<br/>总预算 {formatMoney(total)}{draft.budgetType === 'person' ? ` · 每人 ${formatMoney(draft.budget)}` : ''}{draft.budgetHardLimit ? ' · 上限' : ''}<br/>{draft.includeTransport ? '含往返交通' : '往返交通另计'}</p>
          <button className="text-button" onClick={() => changeStep(1)}>修改预算</button></div>
        <div className="trip-summary-row"><span>旅行偏好</span><p>{paceLabels[draft.pace]} · 交通：{draft.transport} · 住宿：{draft.hotel}
          {draft.interests.length > 0 && <><br/>{draft.interests.join('、')}</>}
          {draft.mustVisit && <><br/>必去 {draft.mustVisit}</>}
          {!!draft.fixedCommitments?.length && <><br/>{draft.fixedCommitments.length} 项固定安排</>}</p>
          <button className="text-button" onClick={() => changeStep(1)}>修改偏好</button></div>
        {!connected && <p className="compact-notice">连接模型后可生成行程。</p>}
        {discoveryError && <p className="studio-error" role="alert">{discoveryError}</p>}
        {skeletonError && <p className="studio-error" role="alert">{skeletonError}</p>}
        {skeleton && (
          <section className="skeleton-preview-card" aria-label="行程骨架预览">
            <header className="skeleton-preview-head">
              <span className="section-kicker"><Sparkles size={13} aria-hidden /> 路线初稿</span>
              <h3>{skeleton.title}</h3>
              <p>{skeleton.summary}</p>
            </header>
            <ol className="skeleton-day-list">
              {skeleton.days.map((day, idx) => (
                <li key={day.date}>
                  <div className="skeleton-day-title">
                    <span>第 {idx + 1} 天 · {day.date.slice(5)} · {day.city}</span>
                    <strong>{day.theme}</strong>
                  </div>
                  {skeleton.review?.[idx] ? <RouteDay review={skeleton.review[idx]}/> :
                    <p className="skeleton-day-anchors">{day.highlights.join(' → ')}</p>}
                  {day.flavorHint && <small className="skeleton-day-flavor">风味与漫步：{day.flavorHint}</small>}
                </li>
              ))}
            </ol>
            {!!skeleton.review?.some(r=>r.load.issues.length) && <div className="route-decision" role="status">
              <strong>{needsDecision?'部分安排偏紧，必去地点已保留':'已选择保留紧凑安排'}</strong>
              <p>可以让顾问跨天调整，或返回修改必去。保留全部时，正式规划仍会核对交通和开放时间。</p>
              <button className="secondary small" disabled={skeletonBusy} onClick={()=>void applySkeletonFeedback('处理逐日超时和休息不足，优先跨日重排必去，其他改为备选。不得删减必去或压缩时长。')}>重新分配</button>
              <button className="text-button" disabled={skeletonBusy} onClick={()=>discovery?setSkeleton(null):changeStep(1)}>调整必去</button>
              <button className="text-button" disabled={skeletonBusy} onClick={()=>setAcceptedPressure(needsDecision?skeleton:null)}>{needsDecision?'仍保留全部':'撤销保留'}</button>
            </div>}
            {nights>0&&settings&&cities.filter(city=>cities.length===1||skeleton.days.slice(0,-1).some(d=>d.city.includes(city.replace(/市$/,'')))).map(city=>
              <SkeletonStay key={city} city={city} board={boards[city]} draft={draft} settings={settings}
                skeleton={skeleton} disabled={skeletonBusy} single={cities.length===1} value={stayChoices[city]}
                select={name=>setStayChoices(prev=>({...prev,[city]:name}))}/>)}
            <div className="skeleton-budget-row">
              {skeleton.budgetSplit.map((row, idx) => (
                <span key={idx} className="skeleton-budget-chip">
                  {row.category} <strong>{formatMoney(row.estimate)}</strong>
                </span>
              ))}
            </div>
            <form className="skeleton-feedback-form" onSubmit={e => { e.preventDefault(); void applySkeletonFeedback(); }}>
              <input
                value={skeletonFeedback}
                onChange={e => setSkeletonFeedback(e.target.value)}
                placeholder="想先微调方向？例如：第二天节奏放轻松一点、换个离地铁更近的住宿片区…"
                disabled={skeletonBusy}
                maxLength={300}
              />
              <button type="submit" className="secondary small" disabled={skeletonBusy || !skeletonFeedback.trim()}>
                {skeletonBusy ? <LoaderCircle size={14} className="spin" /> : <Send size={14} />}微调初稿
              </button>
            </form>
          </section>
        )}
      </section>
      <section ref={discoveryPanel} aria-label="挑景点" className="discovery-panel" hidden={step!==2||!!skeleton||(!discovery&&!discoveryBusy)}>
        {verification&&<VerificationDialog request={verification} cancel={discoveryBusy||discoveryMoreBusy?stopInvestigation:undefined}/>}
        {discovery && !skeleton && !discoveryBusy && cities.length>1 && <nav className="atlas-switch" aria-label="按城市选择">{cities.map(city=><button key={city} type="button" disabled={discoveryBusy||discoveryMoreBusy} aria-pressed={current===city} onClick={()=>{setDiscoveryError('');if(boards[city])setCurrent(city);else void buildDiscovery(city)}}>{city}</button>)}</nav>}
        {discoveryBusy && <div className="atlas-wait">
          <Compass size={42} strokeWidth={1.2}/>
          <small>目的地调研 · {dates.length} 天</small>
          <h2>正在认识{investigating}</h2>
          <p role="status">{studyProgress||'准备旅行资料'}</p>
          {activity.length>1&&<details><summary>查看调研进度</summary>
            <ol>{activity.slice(0,-1).map((row,i)=><li key={i}>{row}</li>)}</ol></details>}
          <div><button type="button" className="secondary" disabled={skipStudy.current?.signal.aborted} onClick={()=>{
            skipStudy.current?.abort();setStudyProgress('正在用已有资料整理推荐');
          }}>用已有资料继续</button>
          <button type="button" className="text-button" onClick={stopInvestigation}>取消</button></div>
        </div>}
        {(discoveryError||skeletonError)&&<p className="studio-error" role="alert">{discoveryError||skeletonError}</p>}
        {Object.values(boards).map(board=><div className="discovery-city" key={board.city} hidden={!picking||discoveryBusy||current!==board.city}>
          <CityDiscoveryBoard data={board} draft={draft} settings={settings}
            onSelection={value=>{selections.current[board.city]=value}}
            loadingMore={discoveryMoreBusy}
            busyAction={skeletonBusy || discoveryBusy}
            onAddCustomSpot={addCustomDiscoverySpot}
            onRefine={refineDiscovery} onVerify={verifyXhs} progress={studyProgress} onCancel={stopInvestigation}
            onBack={()=>changeStep(1)}
            onRegenerate={() => void buildDiscovery()}
            onBuildSkeleton={handleDiscoverySkeleton}
            onGenerateFull={handleDiscoveryGenerate}
          />
        </div>)}
      </section>
      <footer className="planner-controls" hidden={picking}>
        {step > 0 && <button className="secondary" onClick={() => changeStep(step === 2 ? 1 : 0)}><ArrowLeft size={16} aria-hidden/>上一步</button>}
        {step < 2 ? <button className="primary" onClick={() => advance(step === 0 ? 1 : 2)}>下一步<ArrowRight size={16} aria-hidden/></button>
          : skeleton ? <>
              {discovery && <button className="secondary" disabled={skeletonBusy} onClick={() => setSkeleton(null)}><ListChecks size={15}/>返回挑景点</button>}
              <button className="secondary" disabled={skeletonBusy} onClick={() => void buildSkeleton()}>{skeletonBusy ? <LoaderCircle size={15} className="spin"/> : <Sparkles size={15}/>}换一版思路</button>
              <button className="primary" disabled={skeletonBusy||needsDecision} onClick={() => start(skeleton)}>确认初稿并生成完整行程<ArrowRight size={16} aria-hidden/></button>
            </>
          : discovery ? null
          : <>
              {connected && settings && canUseLlm(settings, 'fast') && (
                <button className="primary" disabled={discoveryBusy || skeletonBusy} onClick={() => void buildDiscovery()}>
                  {discoveryBusy ? <LoaderCircle size={15} className="spin"/> : <ListChecks size={15}/>}
                  {discoveryBusy ? '正在查找景点…' : '挑景点'}
                </button>
              )}
              {connected && settings && canUseLlm(settings, 'fast') && (
                <button className="secondary" disabled={discoveryBusy || skeletonBusy} onClick={() => void buildSkeleton()}>
                  {skeletonBusy ? <LoaderCircle size={15} className="spin"/> : <Sparkles size={15}/>}
                  {skeletonBusy ? '正在构思初稿…' : '先看路线初稿'}
                </button>
              )}
              <button className={connected && settings && canUseLlm(settings, 'fast') ? 'secondary' : 'primary'} disabled={discoveryBusy || skeletonBusy} onClick={() => start()}>{connected ? '直接生成完整行程' : '配置模型'}<ArrowRight size={16} aria-hidden/></button>
            </>}
      </footer>
    </div>
    <aside className="studio-preview" aria-label="旅行摘要">
      <h2>旅行摘要</h2>
      <button className="studio-preview-row" onClick={() => changeStep(0)}><MapPin size={16} aria-hidden/><span>{routeLabel(draft) || '待填路线'}<small>{dates.length ? `${draft.startDate} 至 ${draft.endDate} · ${dates.length} 天` : '待选日期'}</small></span><ChevronRight size={15} aria-hidden/></button>
      <button className="studio-preview-row" onClick={() => advance(1)}><span>{draft.travelers || '—'} 人<small>{total > 0 ? `总预算 ${formatMoney(total)}` : '预算待填'}</small></span><ChevronRight size={15} aria-hidden/></button>
    </aside></div>
  </div>;
}

function RouteDay({review}:{review:NonNullable<TripSkeleton['review']>[number]}){
  const {activities,load,suggest}=review;
  const active=activities.filter(a=>a.kind!=='备选');
  const options=activities.filter(a=>a.kind==='备选');
  return <div className="route-load">
    <p className={load.issues.length?'tight':''}>
      {load.total?'游览 '+timeLabel(load.visit)+' · 转场 '+timeLabel(load.transfer)+' / 可用 '+timeLabel(load.limit):'接驳与休息'}
      {load.uncertain?' · 交通待核':''}
    </p>
    {active.map((a,i)=><div className="route-stop" key={i}>
      <span>{a.period}</span><strong>{a.name}</strong>
      {a.kind==='游览' && <span>约 {timeLabel(a.minutes)}</span>}
    </div>)}
    {load.issues.length>0 && <p className="tight">{load.issues.join(' · ')}{suggest?'。可考虑把「'+suggest+'」改为想去。':''}</p>}
    {options.map((a,i)=><p key={i}>备选 · {a.name}（{timeLabel(a.minutes)}）{a.reason}</p>)}
  </div>;
}
