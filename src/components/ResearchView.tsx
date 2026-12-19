import { ApiUsagePanel } from './ApiUsage';
import { routeLabel } from '../core/trip-route';
import { verifiedRoomSamples } from '../core/hotel-room-offers';
import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Check, CheckCircle2, ChevronDown, CircleAlert, FileText, Globe2, LoaderCircle, Search, Send } from 'lucide-react';
import type { Progress, ResearchEvent, Source, TripDraft } from '../core/types';
import { loadPlanningRun, openExternal } from '../platform/bridge';
import { restoredPlanningDays } from '../core/planning-context';
import { enqueuePlanningSteering } from '../core/pi-runtime';
import DetailDrawer from './DetailDrawer';
import ResearchDesk from './ResearchDesk';
import BudgetAllocation from './BudgetAllocation';

const sourceState = (source: Source) => source.state === 'read' ? '已读取' : source.state === 'blocked' ? '受限' : '线索';
const domain = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };

export function SourcesExplorer({ sources, initialQuery='' }: { sources: Source[]; initialQuery?:string }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState('all'), [query,setQuery] = useState(initialQuery), [page,setPage] = useState(0);
  const [openError, setOpenError] = useState('');
  const matched = sources.filter(source => (filter === 'all' || (source.state || 'discovered') === filter) && `${source.title} ${source.url} ${source.excerpt}`.toLowerCase().includes(query.trim().toLowerCase()));
  const pages=Math.max(1,Math.ceil(matched.length/6)), current=Math.min(page,pages-1), visible=matched.slice(current*6,current*6+6);
  return <section className="source-explorer"><input className="source-search" aria-label="搜索资料" placeholder="搜索标题、网站或摘要" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/><div className="source-filter"><button className={filter === 'all' ? 'active' : ''} onClick={() => { setFilter('all'); setPage(0); } }>全部 {sources.length}</button><button className={filter === 'read' ? 'active' : ''} onClick={() => { setFilter('read'); setPage(0); } }>已读取 {sources.filter(source => source.state === 'read').length}</button><button className={filter === 'blocked' ? 'active' : ''} onClick={() => { setFilter('blocked'); setPage(0); } }>受限 {sources.filter(source => source.state === 'blocked').length}</button></div>{openError && <div className="inline-error" role="alert">{openError}</div>}{visible.length ? visible.map(source => <article key={source.id} className="source-document"><div className="document-top"><span className="source-id">{source.id}</span><span>{domain(source.url)}</span><span className={`document-state ${source.state || 'discovered'}`}>{sourceState(source)}</span></div><h3>{source.title}</h3><span className="source-kind">{{web:"网页",map:"地图资料",weather:"天气资料"}[source.kind]}</span><p className="document-excerpt">{source.excerpt || '此页尚未获取正文。'}</p><div className="document-actions"><span>{new Date(source.queriedAt).toLocaleString('zh-CN')} · {source.engine || '搜索结果'}</span><button onClick={() => openExternal(source.url).catch(() => setOpenError('无法打开页面，请检查默认浏览器。'))}>打开原网页 <ArrowUpRight size={14}/></button>{source.content && <button onClick={() => setExpanded(expanded === source.id ? null : source.id)}>{expanded === source.id ? '收起' : '查看正文'}<ChevronDown size={14}/></button>}</div>{expanded === source.id && <div className="document-body"><div><FileText size={14}/> 网页摘录 · {source.content?.length.toLocaleString()} 字</div><pre>{source.content}</pre></div>}</article>) : <div className="research-empty"><Globe2 size={28}/><p>{sources.length ? '该分类下暂无页面' : '查阅过的参考网页会显示在这里'}</p></div>}<div className="workbench-pagination"><span>共 {matched.length} 份 · 每页 6 份</span><div><button aria-label="上一页资料" disabled={!current} onClick={()=>setPage(current-1)}>←</button><span>{current+1} / {pages}</span><button aria-label="下一页资料" disabled={current+1===pages} onClick={()=>setPage(current+1)}>→</button></div></div></section>;
}

export function ResearchLog({ events }: { events: ResearchEvent[] }) {
  return <div className="research-log">{events.length ? events.map(event => <article className={`research-event ${event.status}`} key={event.id}><span className="event-icon">{event.status === 'running' ? <LoaderCircle size={17} className="spin"/> : event.status === 'success' ? <CheckCircle2 size={17}/> : <CircleAlert size={17}/>}</span><div><div className="event-heading"><strong>{event.title}</strong><span>{event.initiatedBy === 'agent' ? '助手查阅' : '联网查询'}</span><time>{new Date(event.startedAt).toLocaleTimeString('zh-CN', { hour12: false })}</time></div><p className="event-detail">{event.detail}</p>{event.result && <p className="event-result">{event.result}</p>}</div></article>) : <div className="research-empty"><Search size={24}/><p>正在准备查阅资料</p></div>}</div>;
}

const stages = [
  { id: 'research', label: '查找资料' },
  { id: 'planning', label: '编排行程' },
  { id: 'checking', label: '整理并保存' },
] as const;

export default function ResearchView({ draft, progress, events, sources, busy, outcome, readyDays, runId, onCancel, onBack, onHome, apiRun }: {
  draft: TripDraft; progress: Progress; events: ResearchEvent[]; sources: Source[]; busy: boolean;
  outcome?: 'failed' | 'stopped' | 'done'; readyDays: number; runId?: string;
  onCancel: () => void; onBack: () => void; onHome: () => void; apiRun?: import('../core/api-usage').ApiRun;
}) {
  const quotedHotels = useMemo(() => new Set(verifiedRoomSamples(sources,draft).map(q => q.propertyId)).size, [sources,draft]);
  const railPages = sources.filter(s=>s.state==='read' && s.content?.startsWith('【携程车次表')).length;
  const flightPages = sources.filter(s=>s.state==='read' && s.content?.startsWith('【航班页面仅')).length;
  const blockedPages = sources.filter(source => source.state === 'blocked').length;
  const read = sources.filter(source => source.state === 'read').length;
  const [panel, setPanel] = useState<'sources' | 'process'>('sources');
  const [confirmStop, setConfirmStop] = useState(false);
  const [daySnapshot, setDaySnapshot] = useState<Awaited<ReturnType<typeof loadPlanningRun>>>();
  const [checkpointError, setCheckpointError] = useState('');
  const [readingDays, setReadingDays] = useState(false);
  const [steerInput, setSteerInput] = useState('');
  const [steeredNotes, setSteeredNotes] = useState<string[]>([]);
  const sourcePanel = useRef<HTMLDetailsElement>(null);

  const submitSteering = () => {
    const clean = steerInput.trim();
    if (!clean || !busy) return;
    enqueuePlanningSteering(clean);
    setSteeredNotes(prev => [...prev, clean]);
    setSteerInput('');
  };
  const active = Math.max(0, stages.findIndex(stage => stage.id === progress.phase));
  const title = busy ? progress.text || '正在准备' : outcome === 'stopped' ? '规划已停止' : outcome === 'done' ? '本次任务已完成' : '规划中断';
  const [selection,setSelection] = useState({title:'', revision:0});
  const showSources = (title='') => {
    setPanel('sources');
    setSelection(s=>({title,revision:s.revision+1}));
    if (!sourcePanel.current) return;
    sourcePanel.current.open = true;
    sourcePanel.current.querySelector('summary')?.focus();
    sourcePanel.current.scrollIntoView({block:'start'});
  };
  const showDays = async () => {
    if (!runId || readingDays) return;
    setReadingDays(true); setCheckpointError('');
    try {
      const checkpoint = await loadPlanningRun(runId);
      if (!checkpoint || !restoredPlanningDays(checkpoint).length) throw new Error('暂时无法查看已留存安排。');
      setDaySnapshot(checkpoint);
    } catch { setCheckpointError('暂时无法查看已留存安排。'); }
    finally { setReadingDays(false); }
  };
  return <div className="planning-progress rd-workspace">
    <header className="rd-topbar">
      <div className="rd-topbar-left">
        <button className="text-button release-back" onClick={onBack}><ArrowLeft size={15} aria-hidden/>任务</button>
        <div className="rd-heading">
          <h1>{routeLabel(draft)}</h1>
          <span>{draft.startDate} — {draft.endDate} · {draft.travelers} 人</span>
        </div>
      </div>
      <div className="rd-topbar-actions">
        <button className="secondary small" onClick={onHome}>返回首页</button>
        {busy && <button className="text-button stop-planning" onClick={() => setConfirmStop(true)}>停止规划</button>}
      </div>
    </header>
    <div className="rd-layout">
      <aside className="rd-rail">
        <div className="rd-task"><small>{busy?'规划中':'任务记录'}</small><h2 aria-live="polite">{title}</h2></div>
        <ol className="planning-stage-list" aria-label="规划步骤">
          {stages.map((stage, index) => {
            const state = outcome === 'done' || active > index ? 'done' : active === index ? busy ? 'active' : 'paused' : 'waiting';
            return <li key={stage.id} className={`planning-stage state-${state}`}>
              <span className="planning-stage-symbol" aria-hidden>{state === 'done' ? <Check size={14}/> : state === 'active' ? <LoaderCircle size={15} className="spin"/> : null}</span>
              <div><h2>{stage.label}</h2>{active === index && progress.detail && <p>{progress.detail}</p>}</div>
              <span>{state === 'done' ? '已完成' : state === 'active' ? '进行中' : state === 'paused' ? '未完成' : '待开始'}</span>
            </li>;
          })}
        </ol>
        <aside className="planning-results" aria-label="已完成部分">
          <h2>已完成</h2>
          {!read && !readyDays && <p>准备中…</p>}
          {readyDays > 0 && <button disabled={readingDays} onClick={() => void showDays()}>{readingDays ? '读取中…' : `已生成 ${readyDays} 天`} <ArrowUpRight size={15} aria-hidden/></button>}
          {read > 0 && <button onClick={()=>showSources()}>已查 {read} 份资料 <ArrowUpRight size={15} aria-hidden/></button>}
          {railPages > 0 && <p>已读取 {railPages} 份指定日期的列车票价</p>}
          {flightPages > 0 && <p>已读取航班起价，含税总价待核</p>}
          {quotedHotels > 0 && <p>已核对 {quotedHotels} 家酒店的入住条件与报价</p>}
          {blockedPages > 0 && <p>{blockedPages} 个网页访问受限</p>}
          {checkpointError && <p role="alert">{checkpointError}</p>}
        </aside>
        {busy && <section className="planning-steer-card rd-steer" aria-label="中途补充想法">
          <div className="planning-steer-head">
            <strong>中途补充想法</strong>
          </div>
          <form className="planning-steer-form" onSubmit={e => { e.preventDefault(); submitSteering(); }}>
            <input
              type="text"
              value={steerInput}
              onChange={e => setSteerInput(e.target.value)}
              placeholder="例如：住宿靠近地铁站，第二天上午轻松些…"
              maxLength={300}
            />
            <button type="submit" className="secondary small" disabled={!steerInput.trim()}>
              <Send size={13} aria-hidden /> 发送
            </button>
          </form>
          {steeredNotes.length > 0 && (
            <ul className="planning-steer-list">
              {steeredNotes.map((note, idx) => <li key={idx}><Check size={12} aria-hidden /> 已提交：「{note}」</li>)}
            </ul>
          )}
        </section>}
      </aside>
      <ResearchDesk runId={runId} busy={busy} obscured={confirmStop || !!daySnapshot} progress={progress}
        events={events} sources={sources} readyDays={readyDays} showSources={showSources} showDays={()=>void showDays()}/>
    </div>
    {(events.length > 0 || sources.length > 0) && <details ref={sourcePanel} className="planning-evidence">
      <summary>资料与过程</summary>
      <div className="release-filters" role="group" aria-label="查看规划资料">
        <button aria-pressed={panel === 'sources'} onClick={() => setPanel('sources')}>资料 {sources.length}</button>
        <button aria-pressed={panel === 'process'} onClick={() => setPanel('process')}>过程 {events.length}</button>
      </div>
      {panel === 'sources' ? <SourcesExplorer key={selection.revision} initialQuery={selection.title} sources={sources}/> : <ResearchLog events={events}/>}
    </details>}
    {(apiRun || progress.budget) && <details className="planning-evidence">
      <summary>调用与预算</summary>
      {apiRun && <ApiUsagePanel runs={[apiRun]} title="本次 API 用量"/>}
      {progress.budget && <BudgetAllocation strategy={progress.budget}/>}
    </details>}
    {confirmStop && busy && <DetailDrawer title="停止规划？" onClose={() => setConfirmStop(false)}>
      <p>已保存的内容仍可查看。</p>
      <div className="drawer-actions">
        <button className="secondary" onClick={() => setConfirmStop(false)}>继续规划</button>
        <button className="danger" onClick={() => { setConfirmStop(false); onCancel(); }}>停止规划</button>
      </div>
    </DetailDrawer>}
    {daySnapshot && <DetailDrawer title="已留存安排" onClose={() => setDaySnapshot(undefined)}>
      {restoredPlanningDays(daySnapshot).map(day => <details key={day.date}>
        <summary>{day.date} · {day.theme}</summary>
        <ul>{day.items.map((item, index) => <li key={index}>{item.start}–{item.end} · {item.title}</li>)}</ul>
      </details>)}
    </DetailDrawer>}
  </div>;
}
