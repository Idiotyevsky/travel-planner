import {useEffect,useRef,useState} from 'react';
import {AlertTriangle,BedDouble,Check} from 'lucide-react';
import {suggestStayAreas,type CityDiscoveryBoardData,type StayAreaOption} from '../core/city-discovery-agent';
import type {TripSkeleton} from '../core/skeleton-planner';
import type {Settings,TripDraft} from '../core/types';

export function SkeletonStay({city,board,draft,settings,skeleton,value,select,disabled,single}:{
  city:string;board?:CityDiscoveryBoardData;draft:TripDraft;settings:Settings;skeleton:TripSkeleton;
  value?:string;select:(name:string)=>void;disabled:boolean;single:boolean;
}){
  const [areas,setAreas]=useState<StayAreaOption[]>([]);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const task=useRef<AbortController|undefined>(undefined);
  useEffect(()=>{
    setAreas([]);setBusy(false);setError('');
    return ()=>task.current?.abort();
  },[skeleton,city]);
  async function compare(){
    if(busy){task.current?.abort();setBusy(false);return}
    const ctl=new AbortController();
    task.current=ctl;setBusy(true);setError('');
    const days=skeleton.days.filter(d=>single||d.city.includes(city.replace(/市$/,'')));
    const route=days.map(d=>d.places?.filter(p=>d.highlights.some(h=>h.includes(p))).length?
      d.places!.filter(p=>d.highlights.some(h=>h.includes(p))):d.highlights);
    const included=(name:string)=>days.some(d=>d.highlights.some(h=>h.includes(name)));
    const mustNames=draft.mustVisit.split(/[、,，;；\n]/).map(n=>n.trim()).filter(n=>n&&included(n));
    const maybeNames=board?.spots.map(s=>s.name).filter(n=>!mustNames.includes(n)&&included(n))||[];
    try{
      const result=await suggestStayAreas(board||{city,spots:[]},{mustNames,maybeNames,dropNames:[]},draft,settings,ctl.signal,route);
      if(!ctl.signal.aborted)setAreas(result.stayAreas);
    }catch(e){
      if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'暂时无法比较，可跳过。');
    }finally{if(!ctl.signal.aborted)setBusy(false)}
  }
  return <section className="explorer route-stay" aria-label={city+'住宿片区'}>
    <h4><BedDouble size={17}/> {city} · {value?'已选 '+value:'不限住宿片区'}</h4>
    {single&&<p>初稿建议住在{ skeleton.stayArea }。{skeleton.stayReason}</p>}
    <div className="route-stay-actions">
      {single&&value!==skeleton.stayArea&&<button type="button" className="secondary small" disabled={disabled} onClick={()=>select(skeleton.stayArea)}>采用初稿片区</button>}
      {!areas.length&&<button type="button" className="secondary small" disabled={disabled} onClick={()=>void compare()}>{busy?'正在比较 · 取消':'比较住宿片区'}</button>}
      {value&&<button type="button" className="text-button" disabled={disabled} onClick={()=>select('')}>不限片区</button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {!!areas.length&&(
          <div className="menu-stay-grid" role="radiogroup" aria-label="选择优先落脚的住宿片区">
            {areas.map(area => {
              const active = value === area.name;
              return (
                <button
                  type="button"
                  key={area.id}
                  disabled={disabled} role="radio"
                  aria-checked={active}
                  className={`menu-stay-card ${active ? 'is-selected' : ''}`}
                  onClick={() => select(area.name)}
                >
                  <div className="menu-stay-top">
                    <strong>{area.name}</strong>
                    {area.recommended && area.reason && <em>优先考虑</em>}
                    {active && <span className="menu-stay-check"><Check size={13} /> 已选</span>}
                  </div>
                  {area.reason&&<p className="explore-reason">{area.reason}</p>}
                  <p className="menu-stay-vibe">{area.vibe}</p>
                  <dl className="menu-stay-dl">
                    <div><dt>通勤</dt><dd>{area.commuteSummary}
                      {area.routes?.map(route=><small key={route}>{route}</small>)}
                    </dd></div>
                    <div><dt>适合</dt><dd>{area.bestFor}</dd></div>
                  </dl>
                  <p className="menu-stay-caveat">
                    <AlertTriangle size={12} /> 短板：{area.caveat}
                  </p>
                </button>
              );
            })}
          </div>
    )}
  </section>
}
