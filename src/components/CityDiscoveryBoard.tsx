import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BedDouble,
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
  type StayAreaOption,
} from '../core/city-discovery-agent';
import type { Place, Settings } from '../core/types';
import { isSpotVisitedInCity, loadFootprints, visitedSpotsForCity } from '../core/travel-footprints';
import { openExternal } from '../platform/bridge';
import { PlaceMap, type Marker } from './PlaceMap';

export type DiscoverySelection = {
  mustNames: string[];
  dropNames: string[];
  stayArea: StayAreaOption | null;
  spotNotes?: Record<string, string>;
};

export default function CityDiscoveryBoard({
  data,
  settings,
  loadingMore,
  busyAction,
  onAddCustomSpot,
  onLoadMore,
  onRegenerate,
  onBuildSkeleton,
  onGenerateFull,
}: {
  data: CityDiscoveryBoardData;
  settings?: Settings;
  loadingMore: boolean;
  busyAction: boolean;
  onAddCustomSpot: (name: string) => void;
  onLoadMore: () => void;
  onRegenerate: () => void;
  onBuildSkeleton: (selection: DiscoverySelection) => void;
  onGenerateFull: (selection: DiscoverySelection) => void;
}) {
  const [boardStep, setBoardStep] = useState<'spots' | 'stay'>('spots');
  const [picks, setPicks] = useState<Record<string, SpotPickState>>({});
  const [selectedStayId, setSelectedStayId] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | SpotCategory>('all');
  const [customName, setCustomName] = useState('');
  const [located, setLocated] = useState<Record<string, Place>>({});
  const [locatingMap, setLocatingMap] = useState(false);
  const [focusedMapKey, setFocusedMapKey] = useState<string>();
  const [showMap, setShowMap] = useState(false);
  const [activeSpotId, setActiveSpotId] = useState<string | null>(null);
  const [detailCache, setDetailCache] = useState<Record<string, SpotDetail>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [activePhotoIndex, setActivePhotoIndex] = useState(0);
  const [spotNotes, setSpotNotes] = useState<Record<string, string>>({});
  const visitedCitySpots = useMemo(() => visitedSpotsForCity(loadFootprints(), data.city).spots, [data.city]);
  const locateAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setPicks(prev => {
      const next = { ...prev };
      for (const spot of data.spots) {
        if (!next[spot.id]) {
          next[spot.id] = spot.custom ? 'must' : spot.defaultPick;
        }
      }
      return next;
    });
  }, [data.spots]);

  useEffect(() => {
    const rec = data.stayAreas.find(item => item.recommended) || data.stayAreas[0];
    setSelectedStayId(rec ? rec.id : '');
    setCategoryFilter('all');
    setBoardStep('spots');
    setLocated({});
    setActiveSpotId(null);
    setDetailCache({});
    setSpotNotes({});
  }, [data.city, data.headline, data.stayAreas]);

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
      setDetailLoadingId(spot.id);
      void fetchSpotDetail(data.city, spot, settings, controller.signal)
        .then(detail => {
          if (controller.signal.aborted) return;
          setDetailCache(prev => ({ ...prev, [cacheKey]: detail }));
        })
        .finally(() => {
          if (detailAbortRef.current === controller) {
            setDetailLoadingId(null);
          }
        });
    },
    [data.city, detailCache, settings],
  );

  const openSpotDrawer = (spot: DiscoverySpot) => {
    setActiveSpotId(spot.id);
    setActivePhotoIndex(0);
    loadSpotDossier(spot, false);
  };

  const closeSpotDrawer = () => {
    detailAbortRef.current?.abort();
    setDetailLoadingId(null);
    setActiveSpotId(null);
  };

  useEffect(() => {
    if (!activeSpotId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSpotDrawer();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSpotId]);

  useEffect(() => () => detailAbortRef.current?.abort(), []);

  // Quietly resolve Amap coordinates when Amap Web Key is configured.
  useEffect(() => {
    if (!settings?.hasAmapKey || !data.city.trim()) return;
    locateAbortRef.current?.abort();
    const controller = new AbortController();
    locateAbortRef.current = controller;
    setLocatingMap(true);
    void locateDiscoveryPlaces(
      data.city,
      data.spots,
      data.stayAreas,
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
  }, [data.city, data.spots, data.stayAreas, settings]);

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

  // Group filtered spots directly by geographic area so spatial clustering is effortless to scan.
  const groupedAreas = useMemo(() => {
    const map = new Map<string, typeof data.spots>();
    for (const spot of data.spots) {
      if (categoryFilter !== 'all' && spot.category !== categoryFilter) continue;
      const list = map.get(spot.area) || [];
      list.push(spot);
      map.set(spot.area, list);
    }
    return [...map.entries()];
  }, [data.spots, categoryFilter]);

  const mapMarkers = useMemo<Marker[]>(() => {
    const list: Marker[] = [];
    let order = 1;
    for (const area of data.stayAreas) {
      const key = `area:${area.id}`;
      const place = located[key];
      if (!place) continue;
      list.push({
        key,
        name: `住 · ${area.name}`,
        label: area.id === selectedStayId ? `住·${area.name}` : area.name,
        place,
        category: 'hotel',
      });
    }
    for (const spot of data.spots) {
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
  }, [data.spots, data.stayAreas, located, picks, selectedStayId]);

  const currentSelection = (): DiscoverySelection => {
    const mustNames: string[] = [];
    const dropNames: string[] = [];
    const namedNotes: Record<string, string> = {};
    for (const spot of data.spots) {
      const state = picks[spot.id] || spot.defaultPick;
      if (state === 'must') mustNames.push(spot.name);
      else if (state === 'drop') dropNames.push(spot.name);
      const note = spotNotes[spot.id]?.trim();
      if (note && state !== 'drop') namedNotes[spot.name] = note;
    }
    const stayArea = data.stayAreas.find(item => item.id === selectedStayId) || null;
    return { mustNames, dropNames, stayArea, spotNotes: namedNotes };
  };

  const toggleMust = (id: string, current: SpotPickState) => {
    setPicks(prev => ({
      ...prev,
      [id]: current === 'must' ? 'maybe' : 'must',
    }));
  };

  const toggleDrop = (id: string, current: SpotPickState) => {
    setPicks(prev => ({
      ...prev,
      [id]: current === 'drop' ? 'maybe' : 'drop',
    }));
  };

  const handleAddCustom = () => {
    const trimmed = customName.trim();
    if (!trimmed) return;
    onAddCustomSpot(trimmed);
    setCustomName('');
  };

  const selectedStay = data.stayAreas.find(item => item.id === selectedStayId) || null;

  return (
    <section className="menu-board" aria-label="城市点菜台与落脚片区决策">
      {/* Clean Header + 2-Step Tabs */}
      <header className="menu-board-head">
        <div>
          <h3>{data.headline}</h3>
          <p>{data.intro}</p>
        </div>
        <button
          type="button"
          className="text-button"
          disabled={busyAction || loadingMore}
          onClick={onRegenerate}
        >
          <RefreshCw size={13} /> 重出清单
        </button>
      </header>

      <div className="menu-step-bar" role="tablist" aria-label="点菜步骤">
        <button
          type="button"
          role="tab"
          aria-selected={boardStep === 'spots'}
          className={`menu-step-tab ${boardStep === 'spots' ? 'is-active' : ''}`}
          onClick={() => setBoardStep('spots')}
        >
          <span>1. 挑想去的地方</span>
          <small>已锁 {counts.must} 处必去{counts.drop > 0 ? ` · 划掉 ${counts.drop}` : ''}</small>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={boardStep === 'stay'}
          className={`menu-step-tab ${boardStep === 'stay' ? 'is-active' : ''}`}
          onClick={() => setBoardStep('stay')}
        >
          <span>2. 选落脚住宿片区</span>
          <small>{selectedStay ? selectedStay.name : '不限片区'}</small>
        </button>
      </div>

      {/* STEP 1: Clean Area-Grouped Editorial Menu */}
      {boardStep === 'spots' && (
        <div className="menu-spots-pane">
          <div className="menu-toolbar-top">
            <div className="menu-cat-filters" role="group" aria-label="按类别筛选">
              <button
                type="button"
                className={categoryFilter === 'all' ? 'is-active' : ''}
                onClick={() => setCategoryFilter('all')}
              >
                全部 ({data.spots.length})
              </button>
              {(['classic', 'hidden', 'food', 'stroll'] as SpotCategory[]).map(cat => {
                const count = data.spots.filter(s => s.category === cat).length;
                if (!count) return null;
                return (
                  <button
                    type="button"
                    key={cat}
                    className={categoryFilter === cat ? 'is-active' : ''}
                    onClick={() => setCategoryFilter(cat)}
                  >
                    {SPOT_CATEGORY_LABELS[cat]}
                  </button>
                );
              })}
            </div>

            {settings?.hasAmapKey && (
              <button
                type="button"
                className="text-button menu-map-toggle"
                onClick={() => setShowMap(v => !v)}
              >
                <MapPin size={13} />
                {locatingMap
                  ? `定位中 (${mapMarkers.length})`
                  : showMap
                    ? '收起分布图'
                    : `看高德分布图 (${mapMarkers.length})`}
              </button>
            )}
          </div>

          <p className="menu-legend-hint">
            左侧勾「必去」 · 点名称看图文与口碑 · 右侧「×」划掉
          </p>

          {showMap && settings?.hasAmapKey && mapMarkers.length > 0 && (
            <div className="menu-map-shell">
              <PlaceMap
                markers={mapMarkers}
                selected={focusedMapKey}
                onSelect={key => setFocusedMapKey(key)}
              />
            </div>
          )}

          {/* Area-Grouped Hairline Menu List */}
          <div className="menu-area-groups">
            {groupedAreas.map(([areaName, spots]) => (
              <div key={areaName} className="menu-area-group">
                <div className="menu-area-heading">
                  <h4><MapPin size={13} /> {areaName}</h4>
                  <small>{spots.length} 处</small>
                </div>

                <ul className="menu-spot-list">
                  {spots.map(spot => {
                    const state = picks[spot.id] || spot.defaultPick;
                    const mapKey = `spot:${spot.id}`;
                    const hasCoord = Boolean(located[mapKey]);
                    const hasNote = Boolean(spotNotes[spot.id]?.trim());
                    return (
                      <li
                        key={spot.id}
                        className={`menu-spot-row state-${state} ${focusedMapKey === mapKey ? 'is-focused' : ''} ${activeSpotId === spot.id ? 'is-drawer-active' : ''}`}
                      >
                        <button
                          type="button"
                          className={`menu-check-btn ${state === 'must' ? 'is-checked' : ''}`}
                          aria-pressed={state === 'must'}
                          aria-label={state === 'must' ? `取消必去 ${spot.name}` : `设为必去 ${spot.name}`}
                          onClick={() => toggleMust(spot.id, state)}
                        >
                          {state === 'must' && <Check size={13} />}
                        </button>

                        <div
                          className="menu-spot-main"
                          role="button"
                          tabIndex={0}
                          onClick={() => openSpotDrawer(spot)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openSpotDrawer(spot);
                            }
                          }}
                        >
                          <div className="menu-spot-line1">
                            <strong>{spot.name}</strong>
                            {isSpotVisitedInCity(spot.name, visitedCitySpots) && (
                              <span className="menu-visited-tag">去过</span>
                            )}
                            {state === 'must' && <em className="menu-must-tag">必去</em>}
                            <span className="menu-meta-muted">
                              {SPOT_CATEGORY_LABELS[spot.category]} · {spot.duration}
                            </span>
                            {hasNote && <span className="menu-note-pill">已记灵感</span>}
                            <span className="menu-detail-cue">
                              <BookOpen size={11} /> 图文详情
                            </span>
                            {hasCoord && showMap && (
                              <button
                                type="button"
                                className="menu-pin-link"
                                onClick={e => {
                                  e.stopPropagation();
                                  setFocusedMapKey(mapKey);
                                }}
                              >
                                定位
                              </button>
                            )}
                          </div>
                          <p className="menu-spot-take">{spot.honestTake}</p>
                          {spot.pitfallTip && state !== 'drop' && (
                            <p className="menu-spot-pitfall">
                              <AlertTriangle size={11} /> {spot.pitfallTip}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          className="menu-drop-btn"
                          title={state === 'drop' ? '恢复到候选' : '划掉（不排入行程）'}
                          aria-label={state === 'drop' ? `恢复 ${spot.name}` : `划掉 ${spot.name}`}
                          onClick={() => toggleDrop(spot.id, state)}
                        >
                          {state === 'drop' ? <RotateCcw size={13} /> : <X size={14} />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>

          <div className="menu-bottom-tools">
            <form
              className="menu-custom-add"
              onSubmit={e => {
                e.preventDefault();
                handleAddCustom();
              }}
            >
              <input
                type="text"
                value={customName}
                maxLength={60}
                onChange={e => setCustomName(e.target.value)}
                placeholder="手动补充心仪的店名或小众地点…"
              />
              <button type="submit" className="secondary small" disabled={!customName.trim()}>
                <Plus size={14} /> 加入必去
              </button>
            </form>

            <button
              type="button"
              className="text-button"
              disabled={loadingMore || busyAction}
              onClick={onLoadMore}
            >
              {loadingMore ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}
              {loadingMore ? '挖掘中…' : '补充一批小众去处'}
            </button>
          </div>
        </div>
      )}

      {/* STEP 2: Clean Stay Neighborhood Comparison */}
      {boardStep === 'stay' && (
        <div className="menu-stay-pane">
          <div className="menu-stay-intro">
            <p>
              <BedDouble size={15} /> 先选落脚片区，后续携程查酒店和每天起终点都会优先围绕这里展开。
            </p>
            <button
              type="button"
              className={`menu-stay-any ${selectedStayId === '' ? 'is-selected' : ''}`}
              onClick={() => setSelectedStayId('')}
            >
              不限片区（交给助手权衡）
            </button>
          </div>

          <div className="menu-stay-grid" role="radiogroup" aria-label="选择优先落脚的住宿片区">
            {data.stayAreas.map(area => {
              const active = selectedStayId === area.id;
              return (
                <button
                  type="button"
                  key={area.id}
                  role="radio"
                  aria-checked={active}
                  className={`menu-stay-card ${active ? 'is-selected' : ''}`}
                  onClick={() => setSelectedStayId(area.id)}
                >
                  <div className="menu-stay-top">
                    <strong>{area.name}</strong>
                    {area.recommended && <em>顺路首推</em>}
                    {active && <span className="menu-stay-check"><Check size={13} /> 已选</span>}
                  </div>
                  <p className="menu-stay-vibe">{area.vibe}</p>
                  <dl className="menu-stay-dl">
                    <div><dt>通勤</dt><dd>{area.commuteSummary}</dd></div>
                    <div><dt>价位</dt><dd>{area.priceBand}</dd></div>
                    <div><dt>适合</dt><dd>{area.bestFor}</dd></div>
                  </dl>
                  <p className="menu-stay-caveat">
                    <AlertTriangle size={12} /> 短板：{area.caveat}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Clean Unified Action Footer */}
      <footer className="menu-board-footer">
        {boardStep === 'spots' ? (
          <>
            <span className="menu-footer-summary">
              已锁 <strong>{counts.must}</strong> 处必去 · 住宿：{selectedStay ? selectedStay.name : '不限'}
            </span>
            <div className="menu-footer-cta">
              <button
                type="button"
                className="secondary"
                disabled={busyAction}
                onClick={() => setBoardStep('stay')}
              >
                下一步：选住宿片区 <ArrowRight size={14} />
              </button>
              <button
                type="button"
                className="primary"
                disabled={busyAction}
                onClick={() => onGenerateFull(currentSelection())}
              >
                直接按所选生成行程 <ArrowRight size={15} />
              </button>
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              className="secondary"
              disabled={busyAction}
              onClick={() => setBoardStep('spots')}
            >
              <ArrowLeft size={14} /> 返回调去处
            </button>
            <div className="menu-footer-cta">
              <button
                type="button"
                className="secondary"
                disabled={busyAction}
                onClick={() => onBuildSkeleton(currentSelection())}
              >
                {busyAction ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}
                先看每日骨架
              </button>
              <button
                type="button"
                className="primary"
                disabled={busyAction}
                onClick={() => onGenerateFull(currentSelection())}
              >
                按所选生成完整行程 <ArrowRight size={15} />
              </button>
            </div>
          </>
        )}
      </footer>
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
                    <span>{SPOT_CATEGORY_LABELS[activeSpot.category]}</span>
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
                    title="上一道"
                    aria-label="上一道"
                    disabled={!prevSpot}
                    onClick={() => prevSpot && openSpotDrawer(prevSpot)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    type="button"
                    className="spot-drawer-icon-btn"
                    title="下一道"
                    aria-label="下一道"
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
                    disabled={detailLoadingId === activeSpot.id}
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
                    <span>正在搜集「{activeSpot.name}」的实景图与全网真实口碑…</span>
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
                ) : (
                  <div className="spot-gallery-empty">
                    <p className="spot-gallery-empty-tagline">{detail?.tagline || activeSpot.honestTake}</p>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => void openExternal(xhsUrl)}
                    >
                      去小红书看最新实拍图 <ExternalLink size={12} />
                    </button>
                  </div>
                )}

                {/* Editorial Story */}
                <section className="spot-drawer-section">
                  {detail?.tagline && heroPhoto && <p className="spot-drawer-tagline">{detail.tagline}</p>}
                  <p className="spot-drawer-story">{detail?.story || activeSpot.honestTake}</p>

                  <dl className="spot-practical-list">
                    <div>
                      <dt><Clock size={12} /> 最佳时段</dt>
                      <dd>{detail?.bestTime || `建议预留 ${activeSpot.duration}`}</dd>
                    </div>
                    <div>
                      <dt><Compass size={12} /> 怎么玩最顺</dt>
                      <dd>{detail?.howToEnjoy || activeSpot.honestTake}</dd>
                    </div>
                    <div>
                      <dt><Ticket size={12} /> 消费与预约</dt>
                      <dd>{detail?.costHint || '以现场或官方预约公告为准'}</dd>
                    </div>
                    {detail?.address && (
                      <div>
                        <dt><MapPin size={12} /> 地址</dt>
                        <dd>{detail.address}</dd>
                      </div>
                    )}
                  </dl>
                </section>

                {/* Community Digest: Praise vs Pitfalls */}
                <section className="spot-drawer-section">
                  <h5 className="spot-drawer-subheading">全网真实口碑提炼</h5>
                  <div className="spot-digest-grid">
                    <div className="spot-digest-col is-praise">
                      <h6><ThumbsUp size={12} /> 大家都在夸</h6>
                      <ul>
                        {(detail?.communityPraise || [activeSpot.honestTake]).map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="spot-digest-col is-warn">
                      <h6><ThumbsDown size={12} /> 真实劝退 / 避坑</h6>
                      <ul>
                        {(detail?.communityWarnings || [activeSpot.pitfallTip || '节假日人流偏多，建议错峰。']).map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </section>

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
                    <span><NotebookPen size={12} /> 我的小记（可贴入小红书机位、招牌菜或想去的理由，排行程时会自动采纳）</span>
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
