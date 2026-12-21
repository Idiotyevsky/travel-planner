import {boardClues} from '../core/trip-research';
import {travelSignal} from '../core/note-strategy';
import {openStudyNote,type VerifyHandler} from '../core/xhs-research';
import {queryXiaohongshuPage} from '../core/xiaohongshu';
import {previewTransport} from '../core/fare-research';
import {ResearchSession} from '../core/research';
import {estimateCapacity} from '../core/discovery-capacity';
import {Capacity,SpotThumb} from './DiscoveryExtras';
import {visitGroups, discoveryCriteria, discoveryCitiesForDraft, SPOT_CATEGORY_ORDER, landmarkKey, searchAmapSpots, type AmapSpotSuggestion} from '../core/city-discovery-agent';
import type {TripDraft} from '../core/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  ExternalLink,
  LoaderCircle,
  MapPin,
  NotebookPen,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Star,
  ThumbsDown,
  ThumbsUp,
  Ticket,
  X,
} from 'lucide-react';
import {
  fetchSpotDetail,
  locateDiscoveryPlaces,
  SPOT_CATEGORY_LABELS,
  type CityDiscoveryBoardData,
  type DiscoverySpot,
  type SpotCategory,
  type SpotDetail,
  type SpotPickState,
  selectedResearch, type StayAreaOption,
} from '../core/city-discovery-agent';
import type { Place, Settings } from '../core/types';
import { isSpotVisitedInCity, loadFootprints, visitedSpotsForCity } from '../core/travel-footprints';
import { openExternal } from '../platform/bridge';
import { PlaceMap, type Marker } from './PlaceMap';

export type DiscoverySelection = {
  mustNames: string[];
  maybeNames:string[];
  releasedNames:string[];
  dropNames: string[];
  stayArea: StayAreaOption | null;
  explicitStay?:boolean;
  travelResearch?:TripDraft['travelResearch'];
  spotResearch?:TripDraft['spotResearch'];
  spotNotes?: Record<string, string>;
};

export default function CityDiscoveryBoard({
  data,draft,onSelection,
  settings,
  loadingMore,
  busyAction,
  onAddCustomSpot,
  onRefine,progress,onBack,onCancel,onVerify,
  onRegenerate,
  onBuildSkeleton,
  onGenerateFull,
}: {
  data: CityDiscoveryBoardData; draft:TripDraft; onSelection:(v:DiscoverySelection)=>void;
  settings?: Settings;
  loadingMore: boolean;
  busyAction: boolean;
  onAddCustomSpot: (name: string,area?:string) => void;
  onVerify?:VerifyHandler;
  onRefine:(choice:DiscoverySelection,question:string)=>Promise<boolean>;
  onBack:()=>void;onCancel:()=>void;progress:string;
  onRegenerate: () => void;
  onBuildSkeleton: (selection: DiscoverySelection) => void;
  onGenerateFull: (selection: DiscoverySelection) => void;
}) {
  const boardRef=useRef<HTMLElement>(null);
  const [noteMessage,setNoteMessage]=useState("");
  const [showChoices,setShowChoices]=useState(false);
  const [picks, setPicks] = useState<Record<string, SpotPickState>>({});
  const [categoryFilter, setCategoryFilter] = useState<'all' | SpotCategory>('all');
  const [customName, setCustomName] = useState('');
  const [located, setLocated] = useState<Record<string, Place>>({});
  const [locatingMap, setLocatingMap] = useState(false);
  const [focusedMapKey, setFocusedMapKey] = useState<string>();
  const [view,setView]=useState<'picks'|'all'|'area'|'map'>('picks');
  const showMap=view==='map';
  const [activeSpotId, setActiveSpotId] = useState<string | null>(null);
  const [detailCache, setDetailCache] = useState<Record<string, SpotDetail>>({});
  const [detailError,setDetailError]=useState('');
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [activePhotoIndex, setActivePhotoIndex] = useState(0);
  const [spotNotes, setSpotNotes] = useState<Record<string, string>>({});
  const visitedCitySpots = useMemo(() => visitedSpotsForCity(loadFootprints(), data.city).spots, [data.city]);
  const locateAbortRef = useRef<AbortController | null>(null);
  const skipDetailXhs=useRef(false);
  useEffect(()=>{skipDetailXhs.current=false},[data.recallSummary]);
  const detailAbortRef = useRef<AbortController | null>(null);

  const [query,setQuery]=useState('');
  const [hint,setHint]=useState('');
  const [wish,setWish]=useState<Record<string,boolean>>({});
  const [suggestions,setSuggestions]=useState<AmapSpotSuggestion[]>([]);
  useEffect(()=>{
    const ctl=new AbortController();
    setSuggestions([]);
    if(!settings?.hasAmapKey || customName.trim().length<2)return;
    const timer=setTimeout(()=>void searchAmapSpots(data.city,customName,ctl.signal).then(rows=>{if(!ctl.signal.aborted)setSuggestions(rows)}),300);
    return ()=>{clearTimeout(timer);ctl.abort()};
  },[settings?.hasAmapKey,data.city,customName]);
  const latest=data.dialogue?.at(-1);
  const withdrawn=new Set(data.withdrawn);
  const visible=data.spots.filter(s=>(view!=='picks'||!s.reserve||picks[s.id]==='must'||wish[s.id]) &&
    (s.name+s.area).includes(query.trim()));
  useEffect(() => {
    setLocated({});
    setDetailCache({});
  }, [data.city, data.headline, data.spots]);

  const activeSpot = useMemo(
    () => (activeSpotId ? data.spots.find(s => s.id === activeSpotId) || null : null),
    [activeSpotId, data.spots],
  );

  const loadSpotDossier = useCallback(
    (spot: DiscoverySpot, force = false) => {
      const cacheKey = `${data.city}:${spot.id}`;
      if (!force && detailCache[cacheKey]) return;
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      setDetailError('');setDetailLoadingId(spot.id);
      void fetchSpotDetail(data.city, spot, settings, controller.signal,{
        verify:onVerify?async request=>{
          const result=await onVerify(request);
          if(result==='skip'&&!request.signal.aborted)skipDetailXhs.current=true;
          return result;
        }:undefined,
        readCount:data.recallSummary?.xhsCount,
        skipXhs:skipDetailXhs.current||busyAction||loadingMore||data.recallSummary?.xhsNeedsLogin||data.recallSummary?.modelUnavailable,
        skipModel:data.recallSummary?.modelUnavailable,
      })
        .then(detail => {
          if (controller.signal.aborted) return;
          setDetailCache(prev => ({ ...prev, [cacheKey]: detail }));
        })
        .catch(()=>{if(!controller.signal.aborted)setDetailError(spot.id)})
        .finally(() => {
          if (detailAbortRef.current === controller) {
            setDetailLoadingId(null);
          }
        });
    },
    [data.city, data.recallSummary, busyAction, loadingMore, detailCache, settings,onVerify],
  );

  const openSpotDrawer = (spot: DiscoverySpot) => {
    if(busyAction||loadingMore)return;
    setActiveSpotId(spot.id);
    setActivePhotoIndex(0);
    if(!withdrawn.has(spot.name))loadSpotDossier(spot, false);
  };

  const closeSpotDrawer = () => {
    detailAbortRef.current?.abort();
    setDetailLoadingId(null);
    setActiveSpotId(null);
  };

  useEffect(() => {
    if (!activeSpotId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape'&&!document.querySelector('.atlas-verify[open]')) closeSpotDrawer();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSpotId]);

  useEffect(() => () => detailAbortRef.current?.abort(), []);
  useEffect(()=>{
    if(busyAction||loadingMore)closeSpotDrawer();
  },[busyAction,loadingMore]);

  // Quietly resolve Amap coordinates when Amap Web Key is configured.
  useEffect(() => {
    if (!showMap || !settings?.hasAmapKey || !data.city.trim()) return;
    locateAbortRef.current?.abort();
    const controller = new AbortController();
    locateAbortRef.current = controller;
    setLocatingMap(true);
    void locateDiscoveryPlaces(
      data.city,
      data.spots,
      [],
      settings,
      controller.signal,
      partial => setLocated(partial),
    )
      .then(all => {
        if (!controller.signal.aborted) setLocated(all);
      })
      .finally(() => {
        if (locateAbortRef.current === controller) setLocatingMap(false);
      });
    return () => controller.abort();
  }, [showMap,data.city, data.spots, settings]);

  const counts = useMemo(() => {
    let must = 0;
    let maybe = 0;
    let drop = 0;
    for (const spot of data.spots) {
      const state = picks[spot.id] || spot.defaultPick;
      if (state === 'must') must += 1;
      else if (state === 'drop') drop += 1;
      else maybe += 1;
    }
    return { must, maybe, drop };
  }, [data.spots, picks]);

  const selectedSpots=data.spots.filter(s=>(picks[s.id]||s.defaultPick)==='must'||((picks[s.id]||s.defaultPick)==='maybe'&&wish[s.id]));
  const [timing,setTiming]=useState<Awaited<ReturnType<typeof previewTransport>>>([]);
  useEffect(()=>{
    setTiming([]);
    if(!settings?.searchEnabled || !draft.origin || draft.origin===draft.destination)return;
    const ctl=new AbortController();
    const signal=AbortSignal.any([ctl.signal,AbortSignal.timeout(15000)]);
    void previewTransport(draft,new ResearchSession(settings,signal,()=>{}),signal)
      .then(rows=>{if(!signal.aborted)setTiming(rows);}).catch(()=>{ /* retain conservative windows */ });
    return ()=>ctl.abort();
  },[draft.origin,draft.destination,draft.startDate,draft.endDate,draft.startTime,draft.endTime,draft.transport,draft.travelers,settings?.searchEnabled]);
  const capacity=estimateCapacity(draft,data.spots.filter(s=>!withdrawn.has(s.name)&&picks[s.id]!=='drop'),
    selectedSpots.filter(s=>!wish[s.id]),selectedSpots.filter(s=>wish[s.id]),discoveryCitiesForDraft(draft).length||1,timing);
  const range=capacity.min===capacity.max?capacity.max:capacity.min+'–'+capacity.max;
  const groups=new Map<string,DiscoverySpot[]>();
  const clusterGroup=new Map<string,string>();
  for(const spot of visible){
    if(categoryFilter!=='all' && categoryFilter!==spot.category)continue;
    const name=withdrawn.has(spot.name)?'已撤回推荐':view==='area'?spot.area:spot.reserve?'其他高德地点':
      view==='picks'?spot.custom?'我添加的地点':spot.group==='special'?'初到'+data.city:spot.group?visitGroups[spot.group]:'其他去处'
      :SPOT_CATEGORY_LABELS[spot.category];
    let section=name;
    if(view==='picks'&&spot.cluster&&!spot.reserve&&!withdrawn.has(spot.name)){
      section=clusterGroup.get(spot.cluster)||name;
      clusterGroup.set(spot.cluster,section);
    }
    groups.set(section,[...groups.get(section)||[],spot]);
  }
  const groupOrder=['初到'+data.city,visitGroups.personal,visitGroups.nearby,visitGroups.culture,visitGroups.outing];
  const groupedAreas=[...groups.entries()];
  if(view==='picks'){
    const rank=(s:string)=>groupOrder.includes(s)?groupOrder.indexOf(s):groupOrder.length;
    groupedAreas.sort(([a],[b])=>rank(a)-rank(b));
  }
  function blocks(spots:DiscoverySpot[]){
    const grouped=new Map<string,DiscoverySpot[]>();
    for(const s of spots){
      const id=view==='picks'&&s.cluster?'cluster:'+s.cluster:s.id;
      if(!grouped.has(id))grouped.set(id,[]);
      grouped.get(id)!.push(s);
    }
    return [...grouped.values()];
  }
  const mapMarkers = useMemo<Marker[]>(() => {
    const list: Marker[] = [];
    let order = 1;
    for (const spot of visible) {
      if(categoryFilter!=='all'&&spot.category!==categoryFilter)continue;
      const state = picks[spot.id] || spot.defaultPick;
      if (state === 'drop') continue;
      const key = `spot:${spot.id}`;
      const place = located[key];
      if (!place) continue;
      list.push({
        key,
        name: spot.name,
        label: state === 'must' ? `★ ${spot.name}` : spot.name,
        place,
        category: 'sight',
        order: order++,
      });
    }
    return list;
  }, [data.spots, located, picks, categoryFilter, view, wish, query]);

  const currentSelection = (): DiscoverySelection => {
    const mustNames: string[] = [];
    const dropNames: string[] = [],maybeNames:string[]=[];
    const namedNotes: Record<string, string> = {};
    for (const spot of data.spots) {
      const state = picks[spot.id] || spot.defaultPick;
      if (state === 'must') mustNames.push(spot.name);
      else if (state === 'drop') dropNames.push(spot.name);
      else if(wish[spot.id])maybeNames.push(spot.name);
      const note = spotNotes[spot.id]?.trim();
      if (note && state !== 'drop') namedNotes[spot.name] = note;
    }
    const releasedNames=draft.mustVisit.split(/[、,，;；\n]/).map(n=>n.trim()).filter(name=>name&&
      data.spots.some(s=>landmarkKey(s.name,data.city)===landmarkKey(name,data.city)&&(picks[s.id]||s.defaultPick)!=='must'));
    return { mustNames, maybeNames, dropNames, releasedNames, travelResearch:boardClues(data,mustNames,maybeNames,dropNames), spotResearch:selectedResearch(data,mustNames,maybeNames), stayArea:null, spotNotes: namedNotes };
  };

  useEffect(()=>{onSelection(currentSelection())},[picks,wish,spotNotes,data,draft.mustVisit]);
  const toggleWish=(id:string)=>{
    setPicks(prev=>({...prev,[id]:'maybe'}));
    setWish(prev=>({...prev,[id]:!prev[id]}));
  };
  const toggleMust = (id: string, current: SpotPickState) => {
    setWish(prev=>({...prev,[id]:false}));
    setPicks(prev => ({
      ...prev,
      [id]: current === 'must' ? 'maybe' : 'must',
    }));
  };

  const toggleDrop = (id: string, current: SpotPickState) => {
    setWish(prev=>({...prev,[id]:false}));
    setPicks(prev => ({
      ...prev,
      [id]: current === 'drop' ? 'maybe' : 'drop',
    }));
  };

  const handleAddCustom = (choice?:AmapSpotSuggestion) => {
    const trimmed = choice?.name||customName.trim();
    if (!trimmed) return;
    const known=data.spots.find(s=>landmarkKey(s.name,data.city)===landmarkKey(trimmed,data.city));
    if(known){setPicks(p=>({...p,[known.id]:'must'}));setWish(p=>({...p,[known.id]:false}))}
    setCategoryFilter('all');setQuery('');setView('picks');
    onAddCustomSpot(trimmed,choice?.district);
    setCustomName('');
  };

  const locked=busyAction||loadingMore;
  const summary=data.recallSummary;
  const webPages=data.workspace?.pages.filter(p=>p.body)||[];
  const mustSpots = selectedSpots.filter(s => !wish[s.id]);
  const wishSpots = selectedSpots.filter(s => wish[s.id]);
  const overlaps=selectedSpots.filter(s=>s.alternativeTo&&selectedSpots.some(p=>p.id!==s.id&&s.alternativeTo!.includes(p.name)));
  async function refine(question:string){
    if(locked)return;
    detailAbortRef.current?.abort();
    if(await onRefine(currentSelection(),question)){
      setHint('');setView('picks');setQuery('');setCategoryFilter('all');
      setShowChoices(false);
      requestAnimationFrame(()=>boardRef.current?.querySelector('.explore-answer')?.scrollIntoView({block:'start'}));
    }
  }
  const navigate=<div className="explore-next">
    <button type="button" disabled={locked} className="primary" onClick={()=>onBuildSkeleton(currentSelection())}>
      {busyAction?<LoaderCircle size={16} className="spin"/>:<Sparkles size={15}/>}先看路线初稿</button>
    <button type="button" className="text-button" disabled={locked} onClick={()=>onGenerateFull(currentSelection())}>直接生成行程 <ArrowRight size={16}/></button>
  </div>;

  return (
    <section ref={boardRef} className="explorer" aria-label={data.city+'景点探索'}>
      <div className="explore-bar">
        <button type="button" className="text-button" disabled={busyAction} onClick={onBack}>
          <ArrowLeft size={15}/>修改旅行需求</button>
        <span>{data.city} · {draft.startDate.slice(5).replace('-','月')}日 — {draft.endDate.slice(5).replace('-','月')}日</span>
        <button type="button" className="text-button" disabled={locked} onClick={onRegenerate}>
          <RefreshCw size={14}/> 重新调研</button>
      </div>
      <header className="explore-title">
        <h2>{data.headline}</h2>
        {data.intro && !/初访名片|供挑选|非行程|子点已合并|同类重复|已剔除|筛选过程|合并景区|顾问未完成精选/.test(data.intro) && <p>{data.intro}</p>}
        <p className="pick-guide">{capacity.max?`本城建议选 ${range} 处`:'本城时间有限，优先选短时体验'}</p>
      </header>
      {data.criteria&&data.criteria!==discoveryCriteria(draft)&&<p role="status">旅行需求已变更。重新调研可更新推荐，已选地点会保留。</p>}
      {summary&&<div className="explore-sources">
        <details><summary>调研来源　高德 {summary.amapCount} 处 · 已读网页 {summary.pagesRead||0} 篇 · 小红书 {summary.xhsCount} 篇</summary>
          {import.meta.env.DEV && <small>网页搜索结果 {summary.webCount} 条 · 小红书检索 {summary.searches||0} 次</small>}
          {import.meta.env.DEV && summary.diagnostics&&<details><summary>查看精选过程</summary><small>{summary.diagnostics.join(' · ')}</small></details>}
          {webPages.map(page=><button key={page.url} type="button" onClick={()=>void openExternal(page.url)}>{page.title} ↗</button>)}
          {summary.reviewedNotes?.map(note=><button key={note.url} type="button" onClick={()=>void openStudyNote(note.url).catch(()=>openExternal(note.url))}>
            {note.title} · 正文{note.comments?'及 '+note.comments+' 条评论':''} ↗</button>)}
        </details>
        {summary.studyReason&&<span>{summary.studyReason}</span>}
        {summary.xhsUnavailable&&<span>本次未能继续读取小红书</span>}
        {summary.xhsNeedsLogin&&<button className="text-button" type="button" onClick={()=>void queryXiaohongshuPage('open').then(()=>setNoteMessage('登录后可追问补查或重新调研。')).catch(()=>setNoteMessage('暂时无法打开小红书。'))}>小红书需要登录或验证 ↗</button>}
        {noteMessage&&<span>{noteMessage}</span>}
      </div>}
      {latest&&<section className="explore-answer" aria-live="polite">
        <div>
          <strong>{latest.question}</strong>
          <p>{latest.answer}</p>
          {!!latest.removed?.length&&<span>撤回推荐 · {latest.removed.join('、')}</span>}
          {!!latest.added?.length&&<span>新增推荐 · {latest.added.join('、')}</span>}
          {data.dialogue&&data.dialogue.length>1&&<details><summary>之前的问答</summary>
            {data.dialogue.slice(0,-1).map((v,i)=><p key={i}><b>{v.question}</b><br/>{v.answer}</p>)}
          </details>}
        </div>
      </section>}
      <div className="explore-body">
        <button type="button" className="explore-summary" aria-expanded={showChoices} onClick={()=>{
          setShowChoices(!showChoices);boardRef.current?.querySelector('.explore-body')?.scrollIntoView({block:'start'});
        }}>
          <span aria-live="polite">必去 {counts.must} · 想去 {selectedSpots.length-counts.must}
            {!capacity.mustFits?' · 必去偏多':!capacity.allFit?' · 时间偏紧':''}</span>
          <span>{showChoices?'收起选择':'我的选择与下一步'} <ArrowRight size={14}/></span>
        </button>
        <div className="explore-list">
          <nav className="explore-tabs" aria-label="浏览方式">
            {([['picks',summary?.localOnly?'本地初筛':'为你推荐'],['all','全部地点'],['area','按片区'],['map','地图']] as const).map(([v,label])=>
              <button key={v} type="button" aria-pressed={view===v} onClick={()=>{setView(v);setQuery('');setCategoryFilter('all')}}>{label}</button>)}
          </nav>
          <div className="explore-filter">
            <input aria-label={view==='picks'?'搜索推荐地点':'搜索全部地点'} type="search" placeholder={view==='picks'?'搜索推荐地点或片区':'搜索全部地点或片区'} value={query} onChange={e=>setQuery(e.target.value)}/>
            <select aria-label="筛选类别" value={categoryFilter} onChange={e=>setCategoryFilter(e.target.value as SpotCategory|'all')}>
              <option value="all">全部类别</option>
              {SPOT_CATEGORY_ORDER.map(c=><option key={c} value={c}>{SPOT_CATEGORY_LABELS[c]}</option>)}
            </select>
          </div>
          {showMap&&<div className="explore-map">
            {!settings?.hasAmapKey?<p>在设置中连接高德后，可查看地点分布。</p>:<>
              {locatingMap&&<small role="status">正在定位 · 已找到 {mapMarkers.length} 处</small>}
              {mapMarkers.length?<div className="menu-map-shell"><PlaceMap markers={mapMarkers} selected={focusedMapKey} onSelect={key=>{
                setFocusedMapKey(key);
                const spot=data.spots.find(s=>'spot:'+s.id===key);
                if(spot)openSpotDrawer(spot);
              }}/></div>:!locatingMap&&<p>暂时没有可定位的地点。</p>}
            </>}
          </div>}
          {!groupedAreas.length&&<p>没有匹配的地点。{view==='picks'?
            <button type="button" className="text-button" onClick={()=>{setView('all');setCategoryFilter('all')}}>在全部地点中查找 →</button>:'试试其他关键词，或手动加入。'}</p>}
          {groupedAreas.map(([name,spots])=><section className="explore-group" key={name}>
            <h3>{name}<small>{spots.length} 处</small></h3>
            {blocks(spots).map(block=>{
              const cards=block.map(spot=>{
              const state=picks[spot.id]||spot.defaultPick;
              const feedback=travelSignal(spot.sources||[]);
              const mapKey='spot:'+spot.id;
              return <article key={spot.id} className={'explore-item '+(state==='drop'?'excluded':focusedMapKey===mapKey?'focused':'')}>
                <button type="button" className="explore-open" aria-label={'查看'+spot.name+'详情'} onClick={()=>openSpotDrawer(spot)}>
                  <SpotThumb spot={spot} city={settings?.hasAmapKey&&!spot.reserve?data.city:undefined}/>
                  <span className="explore-copy">
                    <strong>{spot.name}{isSpotVisitedInCity(spot.name,visitedCitySpots)&&<small>去过</small>}</strong>
                    <small>{spot.reserve?'高德候选 · ':''}{spot.cluster||spot.area} · {spot.duration}{spot.distanceHint?' · '+spot.distanceHint:''}</small>
                    <span>{spot.honestTake}</span>
                    {spot.fit&&spot.fit!==spot.honestTake&&<span className="explore-fit">{spot.fit}</span>}
                    {spot.alternativeTo&&<small>{spot.alternativeTo}</small>}
                    {feedback.label&&<em>{feedback.label}</em>}
                    {spotNotes[spot.id]?.trim()&&<small>已写小记</small>}
                  </span>
                </button>
                <div className="explore-actions">
                  <button type="button" disabled={locked} aria-label={'必去 '+spot.name} aria-pressed={state==='must'} onClick={()=>toggleMust(spot.id,state)}>必去</button>
                  <button type="button" disabled={locked} aria-label={'想去 '+spot.name} aria-pressed={!!wish[spot.id]&&state==='maybe'} onClick={()=>toggleWish(spot.id)}>想去</button>
                  <button type="button" disabled={locked} aria-label={'不去 '+spot.name} aria-pressed={state==='drop'} onClick={()=>toggleDrop(spot.id,state)}>不去</button>
                  {showMap&&located[mapKey]&&<button type="button" onClick={()=>{setFocusedMapKey(mapKey);boardRef.current?.querySelector('.explore-map')?.scrollIntoView({block:'center'})}}>定位</button>}
                  <button type="button" className="explore-read" onClick={()=>openSpotDrawer(spot)}><BookOpen size={14}/>详情</button>
                </div>
              </article>;
              });
              if(block.length===1)return cards;
              return <details className="explore-cluster" key={block[0].cluster} open>
                <summary><strong>{block[0].cluster}</strong> · {block.length} 处可一起逛
                  <small>{block.map(s=>s.name).join('、')}</small></summary>
                {cards}
              </details>;
            })}
          </section>)}
        </div>
        <aside className={'explore-side'+(showChoices?' is-open':'')} aria-label="我的选择">
          <div className="explore-side-head">
            <h3>我的选择</h3>
            <span className="explore-side-city">{data.city}</span>
          </div>
          {loadingMore&&<div className="explore-side-status" role="status">{progress}<button type="button" className="text-button" onClick={onCancel}>取消</button></div>}
          <Capacity draft={draft} board={data} capacity={capacity} settings={settings} locked={locked}
            choices={currentSelection()} onAdopt={(action,spots)=>{
              const next={...picks},wanted={...wish};
              for(const s of spots){next[s.id]='maybe';wanted[s.id]=action!=='remove'}
              setPicks(next);setWish(wanted);
            }}/>
          <div className="explore-side-content">
            {selectedSpots.length > 0 ? (
              <div className="explore-basket-groups">
                {mustSpots.length > 0 && (
                  <div className="explore-basket-group">
                    <span className="explore-basket-label is-must">必去 · {mustSpots.length}</span>
                    <div className="explore-chip-list">
                      {mustSpots.map(spot => (
                        <span className="explore-chip is-must" key={spot.id}>
                          <button type="button" className="explore-chip-name" onClick={() => openSpotDrawer(spot)}>{spot.name}</button>
                          <button type="button" className="explore-chip-del" disabled={locked} aria-label={'移除 '+spot.name} onClick={() => { setWish(p => ({ ...p, [spot.id]: false })); setPicks(p => ({ ...p, [spot.id]: 'maybe' })); }}><X size={12} /></button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {wishSpots.length > 0 && (
                  <div className="explore-basket-group">
                    <span className="explore-basket-label is-wish">想去 · {wishSpots.length}</span>
                    <div className="explore-chip-list">
                      {wishSpots.map(spot => (
                        <span className="explore-chip is-wish" key={spot.id}>
                          <button type="button" className="explore-chip-name" onClick={() => openSpotDrawer(spot)}>{spot.name}</button>
                          <button type="button" className="explore-chip-del" disabled={locked} aria-label={'移除 '+spot.name} onClick={() => { setWish(p => ({ ...p, [spot.id]: false })); setPicks(p => ({ ...p, [spot.id]: 'maybe' })); }}><X size={12} /></button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="explore-basket-empty">在左侧点选「必去」或「想去」即可加入。</p>
            )}
            {overlaps.length > 0 && (
              <div className="explore-side-notes">
                {overlaps.map(s => <small key={s.id}>{s.name} · {s.alternativeTo}</small>)}
              </div>
            )}
            {counts.drop > 0 && (
              <details className="explore-dropped">
                <summary>已排除 {counts.drop} 处</summary>
                <div className="explore-dropped-list">
                  {data.spots.filter(s => picks[s.id] === 'drop').map(s => (
                    <button type="button" className="text-button" disabled={locked} key={s.id} onClick={() => toggleDrop(s.id, 'drop')}>恢复 {s.name}</button>
                  ))}
                </div>
              </details>
            )}
            <form className="explore-add" onSubmit={e => { e.preventDefault(); handleAddCustom(); }}>
              <input aria-label="手动添加地点" placeholder="输入想去的地点，加入必去…" disabled={locked} value={customName} maxLength={60} onChange={e => setCustomName(e.target.value)} />
              <button aria-label="加入必去" type="submit" disabled={!customName.trim() || locked}><Plus size={16} /></button>
            </form>
            {!!suggestions.length && <div className="atlas-results">{suggestions.map(p => <button disabled={locked} key={p.id} type="button" onClick={() => handleAddCustom(p)}>{p.name} · {p.district} {p.address}</button>)}</div>}
            <details className="explore-ask-fold">
              <summary>问问旅行顾问</summary>
              <form className="explore-ask-form" onSubmit={e => { e.preventDefault(); if (hint.trim()) void refine(hint.trim()); }}>
                <textarea aria-label="追问旅行顾问" rows={2} maxLength={300} value={hint} onChange={e => setHint(e.target.value)} disabled={locked} placeholder="例如：想看海，有哪些地方值得专程去？" />
                <button type="submit" disabled={locked || !hint.trim()}>提问 <ArrowRight size={13} /></button>
              </form>
            </details>
          </div>
          {navigate}
        </aside>
      </div>
      {/* Right-Side Editorial Spot Detail Drawer */}
      {activeSpot && (() => {
        const cacheKey = `${data.city}:${activeSpot.id}`;
        const detail = detailCache[cacheKey];
        const loadingDetail = detailLoadingId === activeSpot.id && !detail;
        const activeState = picks[activeSpot.id] || activeSpot.defaultPick;
        const flatVisibleSpots = groupedAreas.flatMap(([, list]) => list);
        const currentIdx = flatVisibleSpots.findIndex(s => s.id === activeSpot.id);
        const prevSpot = currentIdx > 0 ? flatVisibleSpots[currentIdx - 1] : null;
        const nextSpot = currentIdx >= 0 && currentIdx < flatVisibleSpots.length - 1 ? flatVisibleSpots[currentIdx + 1] : null;
        const photos = detail?.photos || [];
        const heroPhoto = photos[activePhotoIndex] || photos[0];
        const xhsUrl = `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(`${data.city} ${activeSpot.name} 攻略 避坑`)}`;
        const amapUrl = `https://ditu.amap.com/search?query=${encodeURIComponent(`${data.city} ${activeSpot.name}`)}`;

        return (
          <div className="spot-drawer-backdrop" role="presentation" onClick={closeSpotDrawer}>
            <aside
              className="spot-drawer"
              role="dialog"
              aria-modal="true"
              aria-label={`${activeSpot.name} 图文手账`}
              onClick={e => e.stopPropagation()}
            >
              <header className="spot-drawer-head">
                <div className="spot-drawer-title-wrap">
                  <div className="spot-drawer-kicker">
                    <span>{withdrawn.has(activeSpot.name)?'已撤回推荐':activeSpot.reserve?'高德候选':SPOT_CATEGORY_LABELS[activeSpot.category]}</span>
                    <span>·</span>
                    <span>{activeSpot.area}</span>
                    <span>·</span>
                    <span>{activeSpot.duration}</span>
                    {detail?.rating && (
                      <span className="spot-drawer-rating">
                        <Star size={11} /> {detail.rating}
                      </span>
                    )}
                  </div>
                  <h4>{activeSpot.name}</h4>
                </div>
                <div className="spot-drawer-head-actions">
                  <button
                    type="button"
                    className="spot-drawer-icon-btn"
                    title="上一个景点"
                    aria-label="上一个景点"
                    disabled={!prevSpot}
                    onClick={() => prevSpot && openSpotDrawer(prevSpot)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    type="button"
                    className="spot-drawer-icon-btn"
                    title="下一个景点"
                    aria-label="下一个景点"
                    disabled={!nextSpot}
                    onClick={() => nextSpot && openSpotDrawer(nextSpot)}
                  >
                    <ChevronRight size={16} />
                  </button>
                  <button
                    type="button"
                    className="spot-drawer-icon-btn"
                    title="刷新图文与口碑"
                    aria-label="刷新图文与口碑"
                    disabled={withdrawn.has(activeSpot.name)||detailLoadingId === activeSpot.id}
                    onClick={() => loadSpotDossier(activeSpot, true)}
                  >
                    <RefreshCw size={14} className={detailLoadingId === activeSpot.id ? 'spin' : ''} />
                  </button>
                  <button
                    type="button"
                    className="spot-drawer-icon-btn"
                    title="关闭 (Esc)"
                    aria-label="关闭详情"
                    onClick={closeSpotDrawer}
                  >
                    <X size={16} />
                  </button>
                </div>
              </header>

              <div className="spot-drawer-body">
                {/* Photo Gallery or Calm Editorial Banner */}
                {loadingDetail ? (
                  <div className="spot-drawer-loading">
                    <LoaderCircle size={18} className="spin" />
                    <span>正在查看「{activeSpot.name}」的照片和攻略…</span>
                  </div>
                ) : heroPhoto ? (
                  <div className="spot-gallery">
                    <div className="spot-gallery-hero">
                      <img
                        src={heroPhoto.dataUrl || heroPhoto.url}
                        alt={heroPhoto.caption || activeSpot.name}
                        loading="lazy"
                      />
                      {heroPhoto.caption && <span className="spot-gallery-caption">{heroPhoto.caption}</span>}
                    </div>
                    {photos.length > 1 && (
                      <div className="spot-gallery-thumbs">
                        {photos.map((photo, idx) => (
                          <button
                            type="button"
                            key={photo.url}
                            className={`spot-gallery-thumb ${idx === activePhotoIndex ? 'is-active' : ''}`}
                            onClick={() => setActivePhotoIndex(idx)}
                            aria-label={`查看第 ${idx + 1} 张实景图`}
                          >
                            <img src={photo.dataUrl || photo.url} alt="" loading="lazy" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Editorial Story */}
                <section className="spot-drawer-section">
                  {detail?.tagline && heroPhoto && <p className="spot-drawer-tagline">{detail.tagline}</p>}
                  <p className="spot-drawer-story">{detail?.story || activeSpot.honestTake}</p>

                  {activeSpot.fit&&<p className="spot-drawer-story"><strong>为什么适合你</strong><br/>{activeSpot.fit}</p>}
                  {activeSpot.pitfallTip&&<p>{activeSpot.pitfallTip}</p>}
                  {activeSpot.webSources?.map(s=><div key={s.url} className="spot-note-reference">
                    <small>网页正文摘录</small><p>{s.excerpt}</p>
                    <button type="button" className="text-button" onClick={()=>void openExternal(s.url)}>{s.title} ↗</button>
                  </div>)}
                  {activeSpot.sources?.map(source=><div key={source.url+source.excerpt} className="spot-note-reference">
                    <small>小红书 · {source.kind}摘录 · {source.stance}</small>
                    <p>…{source.excerpt}…</p>
                    <button type="button" className="text-button" onClick={()=>void openStudyNote(source.url).catch(()=>openExternal(source.url))}>{source.title} ↗</button>
                  </div>)}
                  <dl className="spot-practical-list">
                    <div>
                      <dt><Clock size={12} /> 游览建议</dt>
                      <dd>{detail?.bestTime || `建议预留 ${activeSpot.duration}`}</dd>
                    </div>
                    {detail?.howToEnjoy&&<div>
                      <dt><Compass size={12} /> 怎么玩最顺</dt>
                      <dd>{detail.howToEnjoy}</dd>
                    </div>}
                    <div>
                      <dt><Ticket size={12} /> 消费与预约</dt>
                      <dd>{detail?.costHint || '待查'}</dd>
                    </div>
                    {detail?.address && (
                      <div>
                        <dt><MapPin size={12} /> 地址</dt>
                        <dd>{detail.address}</dd>
                      </div>
                    )}
                  </dl>
                </section>

                {detail&&activeSpot.sources?.some(s=>s.stance!=='中性')&&<section className="spot-drawer-section">
                  <h5 className="spot-drawer-subheading">已读笔记中的游客反馈</h5>
                  <div className="spot-digest-grid">
                    <div className="spot-digest-col is-praise">
                      <h6><ThumbsUp size={12} /> 推荐理由</h6>
                      <ul>
                        {(detail?.communityPraise || ['正在整理口碑…']).map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="spot-digest-col is-warn">
                      <h6><ThumbsDown size={12} /> 提醒与分歧</h6>
                      <ul>
                        {(detail.communityWarnings).map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </section>}

                {detailError===activeSpot.id&&<small>资料暂未返回，可稍后重试。</small>}
                {/* Real Web Notes / Community Posts */}
                {detail && detail.notes.length > 0 && (
                  <section className="spot-drawer-section">
                    <h5 className="spot-drawer-subheading">参考攻略与游记帖子</h5>
                    <div className="spot-web-notes">
                      {detail.notes.map(note => (
                        <button
                          type="button"
                          key={note.url}
                          className="spot-web-note-card"
                          onClick={() => void openExternal(note.url)}
                        >
                          <div className="spot-web-note-top">
                            <span className="spot-web-source">{note.source}</span>
                            <strong>{note.title}</strong>
                            <ExternalLink size={12} />
                          </div>
                          <p>{note.excerpt}</p>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {/* One-Click Real Community Links */}
                <section className="spot-drawer-section">
                  <div className="spot-external-links">
                    <button
                      type="button"
                      className="secondary small"
                      onClick={() => void openExternal(xhsUrl)}
                    >
                      去小红书看最新笔记与实拍 <ExternalLink size={12} />
                    </button>
                    <button
                      type="button"
                      className="secondary small"
                      onClick={() => void openExternal(amapUrl)}
                    >
                      去高德看位置与评论 <ExternalLink size={12} />
                    </button>
                  </div>
                </section>

                {/* Personal Note / Paste Xiaohongshu Inspiration */}
                <section className="spot-drawer-section">
                  <label className="spot-personal-note">
                    <span><NotebookPen size={12} /> 我的小记 · 排行程时参考</span>
                    <textarea
                      rows={2}
                      maxLength={240}
                      value={spotNotes[activeSpot.id] || ''}
                      onChange={e => setSpotNotes(prev => ({ ...prev, [activeSpot.id]: e.target.value }))}
                      placeholder="例如：想拍清晨荷花池机位，顺路吃附近的桂花糖粥…"
                    />
                  </label>
                </section>
              </div>

              <footer className="spot-drawer-footer">
                <button type="button" className="secondary" aria-pressed={!!wish[activeSpot.id]} onClick={()=>toggleWish(activeSpot.id)}>{wish[activeSpot.id]?'取消想去':'想去'}</button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => toggleDrop(activeSpot.id, activeState)}
                >
                  {activeState === 'drop' ? (
                    <><RotateCcw size={14} /> 恢复到候选</>
                  ) : (
                    <><X size={14} /> 划掉不安排</>
                  )}
                </button>
                <button
                  type="button"
                  className={activeState === 'must' ? 'secondary' : 'primary'}
                  onClick={() => toggleMust(activeSpot.id, activeState)}
                >
                  <Check size={14} />
                  {activeState === 'must' ? '已锁为必去（点此取消）' : '锁为必去'}
                </button>
              </footer>
            </aside>
          </div>
        );
      })()}
    </section>
  );
}
