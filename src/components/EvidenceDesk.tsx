import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { SavedTrip } from '../core/types';
import { evidenceItems, type EvidenceItem } from '../core/evidence-items';
import {activeClues} from '../core/trip-research';
import {openStudyNote} from '../core/xhs-research';
import { loadApiRuns } from '../platform/bridge';
import type { ApiRun } from '../core/api-usage';
import { ApiUsagePanel } from './ApiUsage';
import { SourcesExplorer, ResearchLog } from './ResearchView';
import DetailDrawer from './DetailDrawer';

export default function EvidenceDesk({trip}:{trip:SavedTrip}) {
 const clues=activeClues(trip.draft);
 const [topic,setTopic]=useState('all'),[notice,setNotice]=useState('');
 const labels={route:'路线',stay:'住宿',food:'餐饮',ticket:'预约',alternative:'备选'};
 const [localRuns,setLocalRuns]=useState<ApiRun[]>([]),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false);
 const [mode,setMode]=useState('arrangements'),[category,setCategory]=useState('all'),[query,setQuery]=useState(''),[page,setPage]=useState(0),[selected,setSelected]=useState<EvidenceItem>();
 useEffect(()=>{let active=true;setLocalRuns([]);setLoadError('');setBusy(true);loadApiRuns().then(r=>{if(active)setLocalRuns(r.filter(x=>x.tripId===trip.id));}).catch(()=>{if(active)setLoadError('未能读取本机补充记录，目前仅显示行程内保存的用量。');}).finally(()=>{if(active)setBusy(false);});return()=>{active=false;};},[trip.id]);
 const refresh=async()=>{setBusy(true);setLoadError('');try{setLocalRuns((await loadApiRuns()).filter(r=>r.tripId===trip.id));}catch{setLoadError('未能读取本机补充记录，目前仅显示已取得的用量。');}finally{setBusy(false);}};
 const runMap=new Map<string,ApiRun>();for(const r of [...(trip.apiRuns||[]),...localRuns]){const old=runMap.get(r.id);if(!old||r.updatedAt>=old.updatedAt)runMap.set(r.id,r);}const runs=[...runMap.values()];
 const items=evidenceItems(trip), sources=new Map(trip.sources.map(s=>[s.id,s])), usedIds=new Set(items.flatMap(i=>i.sourceIds)), linked=items.filter(i=>i.sourceIds.some(id=>sources.has(id))).length;
 const filtered=items.filter(i=>(category==='all'||i.category===category)&&`${i.title} ${i.detail}`.toLowerCase().includes(query.trim().toLowerCase())), pages=Math.max(1,Math.ceil(filtered.length/8)), current=Math.min(page,pages-1);
 return <div className="evidence-desk"><header className="evidence-intro"><div><h2>参考网页与记录</h2><p>查看这趟旅行查阅过的网页与景点位置。</p></div></header><div className="evidence-tabs" role="group" aria-label="资料查看方式">{[['arrangements','按安排查看'],['pages','全部网页'],...(clues.length?[['community','小红书笔记']]:[]),...(import.meta.env.DEV?[[ 'usage','调用记录' ]]:[])].map(([value,label])=><button key={value} aria-pressed={mode===value} onClick={()=>setMode(value)}>{label}</button>)}</div>
 {mode==='community'?<>
   <div className="evidence-summary"><span>摘自 <b>{new Set(clues.map(c=>c.url)).size}</b> 篇笔记 · 游客经验仅供参考</span>
     <select aria-label="笔记主题" value={topic} onChange={e=>setTopic(e.target.value)}>
       <option value="all">全部主题</option>{Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
     </select>
   </div>
   {notice&&<p role="status">{notice}</p>}
   {clues.filter(c=>topic==='all'||c.topic===topic).map((c,i)=><article className="spot-note-reference" key={i}>
     <small>{[c.city,c.place,labels[c.topic],c.kind,c.stance==='中性'?'':c.stance].filter(Boolean).join(' · ')}</small>
     <p>{c.excerpt}</p>
     {c.topic==='ticket'&&c.place&&trip.research?.some(e=>e.tool==='web_search'&&e.status==='success'&&e.detail.includes(c.city)&&e.detail.includes(c.place)&&/预约|购票|场次/.test(e.detail))&&
       <small>已检索该地点的预约信息，具体场次以票务依据为准</small>}
     <button className="text-button" type="button" onClick={()=>{setNotice('');void openStudyNote(c.url).catch(()=>setNotice('暂时无法打开原帖，请检查小红书连接。'))}}>查看原帖 ↗</button>
   </article>)}
 </>:mode==='usage'?<><div className="evidence-usage-tools"><span>{busy?'正在刷新…':'本行程的模型与接口调用记录'}</span><button className="text-button" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={14}/>刷新</button></div>{loadError&&<p role="alert" className="inline-error">{loadError}</p>}<ApiUsagePanel runs={runs}/></>:mode==='pages'?<SourcesExplorer sources={trip.sources}/>:<>
 <div className="evidence-summary"><span><b>{linked}/{items.length}</b> 项安排有参考网页</span><span>已读并引用 <b>{trip.sources.filter(s=>s.state==='read'&&usedIds.has(s.id)).length}</b> 份资料</span></div><div className="evidence-controls"><input aria-label="搜索参考资料" placeholder="找酒店、景点或车次" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/><select aria-label="分类筛选" value={category} onChange={e=>{setCategory(e.target.value);setPage(0);}}><option value="all">全部安排</option><option value="hotel">住宿</option><option value="transport">交通</option><option value="ticket">门票</option><option value="itinerary">每日行程</option></select></div><div className="evidence-items">{filtered.slice(current*8,current*8+8).map(item=>{const read=item.sourceIds.filter(id=>sources.get(id)?.state==='read').length, missing=item.sourceIds.filter(id=>!sources.has(id)).length, available=item.sourceIds.length-missing;return <button key={item.id} onClick={()=>setSelected(item)}><span><strong>{item.title}</strong><small>{item.detail}</small></span><span className="evidence-state">{available ? `${available} 份网页 · ${read} 份已读`:'暂无参考网页'}</span><ChevronRight size={17}/></button>;})}{!filtered.length&&<p className="empty-small">没有匹配的安排。</p>}</div><div className="workbench-pagination"><span>共 {filtered.length} 项</span><div><button aria-label="上一页" disabled={!current} onClick={()=>setPage(current-1)}><ChevronLeft size={18}/></button><span>{current+1} / {pages}</span><button aria-label="下一页" disabled={current+1===pages} onClick={()=>setPage(current+1)}><ChevronRight size={18}/></button></div></div></>}
 {import.meta.env.DEV&&<details className="evidence-advanced"><summary>开发者诊断与查阅日志</summary>{trip.research?.length ? <ResearchLog events={trip.research}/> : <p>暂无查阅记录。</p>}{trip.rawResponse&&<details><summary>模型原始输出</summary><pre>{trip.rawResponse}</pre></details>}</details>}
 {selected&&<DetailDrawer title={selected.title} subtitle="参考网页" onClose={()=>setSelected(undefined)}><p>{selected.detail}</p>{selected.sourceIds.length ? <SourcesExplorer sources={trip.sources.filter(s=>selected.sourceIds.includes(s.id))}/> : <p className="empty-small">这项安排暂未关联参考网页。</p>}</DetailDrawer>}
 </div>;
}
