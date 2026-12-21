import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, Check, Globe2, Hand, Maximize2, Minimize2, Radio, ShieldAlert, Waves } from 'lucide-react';
import { bridge, desktop } from '../platform/bridge';
import type { Progress, ResearchEvent, Source } from '../core/types';

type Status = {label:string; host:string; manual:boolean; embedded:boolean; closed:boolean; external:boolean; attention?:boolean};
type Mode = 'embedded' | 'quiet' | 'external';

// Serialize layout changes, including unmounts, so a late resize cannot cover a dialog.
let pending = Promise.resolve();
function sync(args:Record<string,unknown>) {
  const result = pending.then(() => bridge<Status|null>('research_dock', args));
  pending = result.then(()=>{},()=>{});
  return result;
}

const hostOf = (url?:string) => { try { return new URL(url||'').hostname.replace(/^www\./,''); } catch { return url||''; } };
const tidy = (title?:string) => (title||'').replace(/[【\[][^】\]]*[】\]]/g,'').replace(/\s*[-–—_|｜]\s*(?:携程.*|大众点评.*|12306.*)$/,'').replace(/(?:预订价格|预订|价格|电话|地址)+$/,'').trim();

export function useResearchDock(runId:string|undefined,busy:boolean,obscured:boolean,controlled?:{mode:Mode;manual:string}) {
  const slot = useRef<HTMLDivElement>(null);
  const [mode,setMode] = useState<Mode>('embedded');
  const [status,setStatus] = useState<Status|null>(null);
  const [manual,setManual] = useState('');
  const [error,setError] = useState(false);
  const [holding,setHolding] = useState(false);
  const lastSeen = useRef(0);
  const hasStatus = useRef(false);
  const enabled = busy && desktop && !!runId;
  const activeMode = controlled?.mode ?? mode;
  const takeover = controlled?.manual ?? manual;
  useEffect(()=>{
    if (!enabled) {setStatus(null);setManual('');setError(false);setHolding(false);return;}
    const id=runId ?? '';
    return ()=>{void sync({runId:id,mode:'off'}).catch(()=>{});};
  },[enabled,runId]);
  useEffect(()=>{
    const el=slot.current;
    if (!enabled || !el) return;
    let disposed=false, timer=0, running=false, dirty=false;
    async function update(){
      if(disposed || !el) return;
      if(running){dirty=true;return;}
      running=true;
      clearTimeout(timer);
      const r=el.getBoundingClientRect(), d=window.devicePixelRatio;
      // Native web content sits above all HTML, so clip it to the part of the stage that is
      // actually visible below the app header instead of hiding it the moment it scrolls.
      const headerBottom=document.querySelector('.release-header')?.getBoundingClientRect().bottom ?? 0;
      const top=Math.max(r.top,headerBottom,0), bottom=Math.min(r.bottom,innerHeight), shown=bottom-top;
      const blocked=obscured || document.hidden || !!document.querySelector('dialog[open]');
      const visible=r.width>=280 && r.left>=0 && r.right<=innerWidth+1 && shown>=Math.max(120,Math.min(r.height*0.4,220));
      const view=blocked || activeMode==='quiet' || (activeMode==='embedded' && !visible) ? 'hidden' : activeMode;
      try{
        const next=await sync({runId:runId??'',mode:view,takeover:takeover||null,
          bounds:view==='embedded'?{x:Math.round(r.x*d),y:Math.round(top*d),width:Math.round(r.width*d),height:Math.round(shown*d)}:null});
        if(!disposed){
          setError(false);
          hasStatus.current=!!next;
          if(next) lastSeen.current=Date.now();
          // Between two pages there is a short gap. Hold a calm placeholder instead of flashing the idle cover.
          setHolding(!next && activeMode!=='quiet' && Date.now()-lastSeen.current<3200 && lastSeen.current>0);
          setStatus(old=>old?.label===next?.label && old?.manual===next?.manual && old?.embedded===next?.embedded && old?.external===next?.external && old?.attention===next?.attention ? old : next);
          if(next?.closed && activeMode==='external')setMode('embedded');
          if(manual && (next?.closed || manual!==next?.label)) setManual('');
        }
      }catch{
        if(!disposed){setStatus(null);setError(true);setManual('');setHolding(false);}
      }finally{
        running=false;
        if(!disposed)timer=window.setTimeout(update,dirty?0:hasStatus.current?350:180);
        dirty=false;
      }
    }
    const resize=new ResizeObserver(()=>void update());
    resize.observe(el);
    window.addEventListener('scroll',update,true);
    window.addEventListener('resize',update);
    document.addEventListener('visibilitychange',update);
    void update();
    return ()=>{disposed=true;clearTimeout(timer);resize.disconnect();window.removeEventListener('scroll',update,true);window.removeEventListener('resize',update);document.removeEventListener('visibilitychange',update);};
  },[enabled,runId,activeMode,takeover,obscured]);

  return {slot,mode,setMode,manual,setManual,enabled,status,error,holding};
}

export default function ResearchDesk({runId,busy,obscured,progress,sources,events,readyDays,showSources,showDays}: {
  runId?:string; busy:boolean; obscured:boolean; progress:Progress; sources:Source[]; events:ResearchEvent[];
  readyDays:number; showSources:(title:string)=>void; showDays:()=>void;
}) {
  const {slot, mode, setMode, manual, setManual, enabled, status, error, holding} = useResearchDock(runId,busy,obscured);
  const latest=sources.filter(s=>s.state==='read').sort((a,b)=>b.queriedAt.localeCompare(a.queriedAt));
  const current=busy ? events.find(e=>e.status==='running') : undefined;
  const live=enabled && mode!=='quiet';
  const handled=useRef(new Set<string>());
  const [attentionLabel,setAttentionLabel] = useState('');
  const switchMode=(m:Mode)=>{setMode(m); if(m==='quiet'){setManual('');setAttentionLabel('');}};

  // A login wall or human check appears: invite the user in once, without waiting for a timeout.
  useEffect(()=>{
    if(!enabled || !status?.attention || manual || handled.current.has(status.label)) return;
    handled.current.add(status.label);
    setAttentionLabel(status.label);
    if(mode==='quiet') setMode('embedded');
    setManual(status.label);
  },[enabled,status?.attention,status?.label,manual,mode,setMode,setManual]);

  useEffect(()=>{
    if(!manual || (status && status.label!==attentionLabel)) setAttentionLabel('');
  },[manual,status?.label,attentionLabel]);

  // Say what the assistant is doing and what it just learned, in plain words.
  const reading=current?.tool==='open_page'?current:undefined;
  const readingSource=reading?.url?sources.find(s=>s.url===reading.url):undefined;
  const purpose=status?.host==='大众点评'?'查看大众点评口碑':reading?'阅读 · '+(tidy(readingSource?.title)||hostOf(reading.url||reading.detail)):current?.tool==='web_search'?'搜索 · '+current.detail:status?'查阅网页':'';
  const lastRead=[...events].reverse().find(e=>e.tool==='open_page' && e.status!=='running');
  const outcome=(()=>{
    if(!lastRead) return '';
    if(lastRead.status==='error' || /受限/.test(lastRead.result||'')) return '⚠ 上一页访问受限，已改查其他来源';
    const chars=/已读取\s*(\d+)\s*字/.exec(lastRead.result||'')?.[1];
    const title=tidy(sources.find(s=>s.url===lastRead.url)?.title) || hostOf(lastRead.url);
    return '✓ 已读取「'+(title.length>18?title.slice(0,18)+'…':title)+'」'+(chars?' · '+Number(chars).toLocaleString()+' 字':'');
  })();

  const subtitle=error?'内嵌显示暂不可用，可切换至独立窗口':status?.external?'正在独立窗口查阅':status&&!status.embedded&&live?'完整显示此区域后恢复网页':null;
  const showHold=live && !status && holding;
  const isAttention=!!manual && attentionLabel===manual;
  const paperEyebrow=subtitle || (mode==='quiet'?'静心等候':busy?'正在查阅':'调查手记');
  const paperTitle=mode==='quiet'&&busy ? '后台查阅资料中' : readyDays ? `已排好 ${readyDays} 天行程` : latest.length ? '最近查阅的参考页' : busy ? '即将翻开参考网页' : '本次调查记录';
  const captionText=isAttention
    ? '当前页面需要登录或验证 · 请直接在上方操作，完成后点「继续查阅」'
    : manual
      ? '已暂停本页读取 · 可直接浏览或操作，完成后点「继续查阅」'
      : (outcome || current?.title || progress.text || '等待任务更新');
  return <section className="rd-stage" aria-label="调查工作区">
    <header className="rd-toolbar">
      <div>
        <Globe2 size={16}/>
        <strong>{live && status ? (purpose||status.host) : !busy ? '调查记录' : mode==='quiet' ? '静心等候' : '调查现场'}</strong>
        {live && status && purpose && <em className="rd-host">{status.host}</em>}
      </div>
      {enabled && <div>
        <button aria-pressed={mode!=='quiet'} onClick={()=>switchMode('embedded')}><Radio size={15}/>实时</button>
        <button aria-pressed={mode==='quiet'} onClick={()=>switchMode('quiet')}><Waves size={15}/>静心</button>
        <button aria-label={mode==='external'?'嵌回页面':'独立窗口'} title={mode==='external'?'嵌回页面':'独立窗口'}
          onClick={()=>switchMode(mode==='external'?'embedded':'external')}>{mode==='external'?<Minimize2 size={15}/>:<Maximize2 size={15}/>}</button>
      </div>}
    </header>
    <div className="rd-viewport" ref={slot}>
      <div className="rd-landscape" aria-hidden="true"/>
      {showHold ? <div className="rd-hold" role="status"><span className="rd-hold-line" aria-hidden="true"/><p>正在翻开下一页…</p></div> :
      <div className="rd-paper">
        <span className="rd-caption">{paperEyebrow}</span>
        <h2>{paperTitle}</h2>
        {busy && mode==='quiet' ? <p>网页已在后台安静查阅，进度与摘录会实时同步在左侧。如需查看或协助登录，随时切回「实时」。</p> :
        (latest.length ? latest.slice(0,3).map(s=>
          <button key={s.id} onClick={()=>showSources(s.title)}><Check size={15}/><span>{tidy(s.title)||s.title}</span><ArrowUpRight size={14}/></button>)
          : <p>{current?.title || progress.text}{live&&!status&&!error?' · 打开网页后将在这里呈现':''}</p>)}
        {readyDays>0 && <button className="rd-days-btn" onClick={showDays}><BookOpen size={15}/><span>查看每日安排</span><ArrowUpRight size={14}/></button>}
      </div>}
    </div>
    <footer className={'rd-captionbar'+(isAttention?' is-attention':manual?' is-manual':'')}>
      <div>
        {isAttention ? <ShieldAlert size={15}/> : <span className={busy&&!manual?'rd-pulse':'rd-pulse is-paused'}/>}
        <span>{captionText}</span>
      </div>
      {live && status && (status.embedded||status.external||manual) && <button onClick={()=>{if(manual){setManual('');setAttentionLabel('');}else{setManual(status.label);}}}>
        {manual?<Check size={15}/>:<Hand size={15}/>}{manual?'继续查阅':'我来操作'}</button>}
    </footer>
  </section>;
}
