import {Landmark,Mountain,Footprints,Trees,Store} from 'lucide-react';
import {useEffect,useRef,useState} from 'react';
import {discoveryThumbnail,type DiscoverySpot} from '../core/city-discovery-agent';
import {request} from '../platform/bridge';
import type {TripDraft} from '../core/types';
import type {Settings} from '../core/types';
import {advisePicks,type CityDiscoveryBoardData} from '../core/city-discovery-agent';
import type {CapacityEstimate} from '../core/discovery-capacity';
import type {DiscoverySelection} from './CityDiscoveryBoard';
import './discovery-extras.css';

export function SpotThumb({spot,city}:{spot:DiscoverySpot;city?:string}){
  const ref=useRef<HTMLSpanElement>(null);
  const [src,setSrc]=useState('');
  useEffect(()=>{
    setSrc('');
    const el=ref.current;
    if(!el||(!spot.thumbnail&&!city))return;
    const controller=new AbortController();
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return;
      observer.disconnect();
      void (async()=>{
        const url=spot.thumbnail||await discoveryThumbnail(city!,spot.name,controller.signal);
        if(!url||!/^https?:\/\//.test(url)||controller.signal.aborted)return;
        return request('load_image',{url,sourceUrl:'https://ditu.amap.com/',observedAt:new Date().toISOString()},controller.signal)})().then(result=>{
        const data=(result as {dataUrl?:string})?.dataUrl;
        if(!controller.signal.aborted && data?.startsWith('data:image/'))setSrc(data);
      }).catch(()=>{});
    },{rootMargin:'120px'});
    observer.observe(el);
    return ()=>{controller.abort();observer.disconnect()};
  },[spot.thumbnail,spot.name,city]);
  const Icon={classic:Landmark,stroll:Footprints,hidden:Trees,food:Store,suburb:Mountain}[spot.category];
  return <span aria-hidden className="atlas-thumb" data-category={spot.category} ref={ref}>{src?<img alt="" src={src}/>:<Icon size={34} strokeWidth={1.2}/>}</span>
}
type Advice=Awaited<ReturnType<typeof advisePicks>>;
export function Capacity({capacity,board,draft,choices,settings,locked,onAdopt}:{
  capacity:CapacityEstimate;board:CityDiscoveryBoardData;draft:TripDraft;settings?:Settings;
  choices:DiscoverySelection;locked:boolean;onAdopt:(action:Advice['action'],spots:DiscoverySpot[])=>void;
}){
  const {available,required,combined}=capacity;
  const {mustNames,maybeNames,dropNames,spotNotes}=choices;
  const [proposal,setProposal]=useState<Advice>();
  const [error,setError]=useState('');
  const [pending,setPending]=useState<AbortController>();
  const task=useRef<AbortController|undefined>(undefined);
  const signature=JSON.stringify([mustNames,maybeNames,dropNames,spotNotes,capacity]);
  useEffect(()=>{
    setProposal(undefined);setPending(undefined);setError('');
    return ()=>task.current?.abort();
  },[board,signature,locked,draft]);
  async function ask(){
    if(!settings||pending)return;
    const ctl=new AbortController();
    task.current=ctl;setPending(ctl);setError('');
    try{
      const next=await advisePicks(board,{mustNames,maybeNames,dropNames,spotNotes},draft,capacity,settings,ctl.signal);
      if(!ctl.signal.aborted)setProposal(next);
    }catch(e){
      if(!ctl.signal.aborted)setError(e instanceof Error?e.message:'暂时无法建议');
    }finally{if(!ctl.signal.aborted)setPending(undefined)}
  }
  const label=!capacity.mustFits?'必去偏多':!capacity.allFit?'想去偏多':!available?'时间有限':combined>=available*.8?'时间较满':'时间充裕';
  const usedHours = maybeNames.length > 0 ? combined : required;
  return <div className="atlas-capacity" data-over={!capacity.allFit}>
    <div className="atlas-cap-top">
      <strong className="atlas-cap-status" aria-live="polite">{label}</strong>
      <span className="atlas-cap-hours">约 {usedHours} / {available} 小时</span>
    </div>
    <progress aria-label="预计游览用时占比" max={available||1} value={Math.min(combined,available)}/>
    <div className="atlas-cap-foot">
      <span>必去 {mustNames.length} · 想去 {maybeNames.length}</span>
      {settings && !proposal && <button className="atlas-cap-assist" type="button" disabled={locked} onClick={()=>{
        if(pending){pending.abort();setPending(undefined)}else void ask();
      }}>{pending?'分析中 · 取消':!capacity.allFit?'帮我取舍':combined?'帮我补选':'帮我选好'}</button>}
    </div>
    {proposal && <div className="pick-advice">
      {proposal.spots.length>0&&<strong>{{add:'加入想去',demote:'必去改为想去',remove:'移出想去'}[proposal.action]} · {proposal.spots.map(s=>s.name).join('、')}</strong>}
      <p>{proposal.reason}</p>
      <div className="pick-advice-actions">
        {!!proposal.spots.length&&<button type="button" className="secondary small" disabled={locked} onClick={()=>{onAdopt(proposal.action,proposal.spots);setProposal(undefined)}}>采用建议</button>}
        <button type="button" className="text-button" onClick={()=>setProposal(undefined)}>保留原选</button>
      </div>
    </div>}
    {error&&<small role="alert">{error}</small>}
  </div>
}
