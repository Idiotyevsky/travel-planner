import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Compass, LoaderCircle, RefreshCw } from 'lucide-react';
import { getSettings, openExternal } from '../platform/bridge';
import { directionFresh, directionKey, directionReusable, savedDirection, type DirectionQuery } from '../core/directions';
import { dayRouteStops, journeyRouteStops, routeDirectionQuery, suggestedRouteMode } from '../core/route-map';
import type { RouteMode, SavedTrip, TravelPlan } from '../core/types';
import { PlaceMap } from './PlaceMap';
import RouteSchematic from './RouteSchematic';
import { buildDeterministicRouteGuide } from '../core/route-guide';
import { usePlaceLookup, type LocatePlaces } from './PlaceLookup';
import { isRoadReference, isScheduledTransport, linkedTransportOption, transportModeLabels } from '../core/transport-mode';

function useDirections(trip: SavedTrip, queries: DirectionQuery[], revision: number, onLocate?: LocatePlaces) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const latest = useRef({ trip, queries, onLocate }); latest.current = { trip, queries, onLocate };
  const attempted = useRef(new Set<string>()), running = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const run = useCallback(async (force = false) => {
    if (running.current || !latest.current.onLocate) return;
    const { trip, queries, onLocate } = latest.current;
    const pending = [...new Map(queries.map(query => [directionKey(query), query])).values()].filter(query => force || !directionReusable(savedDirection(trip.directions, query)) && !directionFresh(savedDirection(trip.directions, query)) && !attempted.current.has(directionKey(query)));
    if (!pending.length) return;
    pending.forEach(query => attempted.current.add(directionKey(query))); running.current = true; setBusy(true); setError('');
    try {
      const settings = await getSettings();
      if (!settings.hasAmapKey) throw new Error('请在设置中配置高德 Web 服务 Key 后刷新路线。');
      await onLocate([], { routes: pending, forceRoutes: force });
    } catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : '路线查询未完成'); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  }, []);
  useEffect(() => { if (revision > 0) void run(); }, [revision, run]);
  return { busy, error, run };
}

export default function DayRoadMap({ trip, dayIndex, onLocate, onSynthesizeRouteGuide, embedded = false, externalSelected, onSelectStop }: { trip: SavedTrip; dayIndex: number; onDayChange: (index: number) => void; onActivity: (item: TravelPlan['days'][number]['items'][number], date: string) => void; onLocate?: LocatePlaces; onSynthesizeRouteGuide?: (dayIndex: number) => Promise<void>; embedded?: boolean; externalSelected?: string; onSelectStop?: (key: string) => void }) {
  const [scope, setScope] = useState<'day' | 'journey'>('day'), [mode, setMode] = useState<RouteMode | 'auto'>('auto');
  const [mapView, setMapView] = useState<'schematic' | 'amap'>('schematic');
  const [hasAmapKey, setHasAmapKey] = useState<boolean | null>(null);
  const [synthesizing, setSynthesizing] = useState(false), [synthError, setSynthError] = useState('');
  const [selected, setSelected] = useState<string>();
  const activeSelected = externalSelected ?? selected;
  const [queryRevision, setQueryRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void getSettings().then(s => { if (active) setHasAmapKey(Boolean(s.hasAmapKey)); }).catch(() => { if (active) setHasAmapKey(false); });
    return () => { active = false; };
  }, []);
  const day = trip.plan.days[dayIndex];
  const stops = useMemo(() => scope === 'day' ? dayRouteStops(trip, dayIndex) : journeyRouteStops(trip), [trip, dayIndex, scope]);
  const names = useMemo(() => stops.map(stop => stop.name), [stops]);
  const locations = usePlaceLookup(trip, names, onLocate);
  const savedDayGuide = scope === 'day' && day ? trip.routeGuides?.[day.date] : undefined;
  const markers = useMemo(() => stops.flatMap((stop, index) => {
    if (!stop.place) return [];
    const label = savedDayGuide?.stops?.find(item => item.order === index + 1)?.label;
    return [{ key: `${stop.key}-${index}`, name: stop.name, ...(label ? { label } : {}), place: stop.place, category: stop.category, order: index + 1 }];
  }), [stops, savedDayGuide]);
  const legs = useMemo(() => stops.slice(1).map((to, index) => {
    const from = stops[index], id = `${scope}:${dayIndex}:${index}:${from.key}:${to.key}`;
    const planned = suggestedRouteMode(from, to, trip.draft.transport, trip);
    const override = mode === 'auto' ? undefined : mode;
    const travelMode = isScheduledTransport(planned) || isRoadReference(planned) ? planned : override || planned;
    const same = !!from.place && !!to.place && from.place.longitude === to.place.longitude && from.place.latitude === to.place.latitude;
    const query = !same ? routeDirectionQuery(trip, from, to, override) : undefined;
    const option = isScheduledTransport(planned) ? from.items.filter(item => to.items.includes(item)).map(item => linkedTransportOption(trip, item)).find(value => value?.transportService) : undefined;
    return { id, from, to, mode: travelMode, query, same, option, record: query ? savedDirection(trip.directions, query) : undefined };
  }), [stops, mode, scope, dayIndex, trip]);
  const queries = useMemo(() => legs.flatMap(leg => leg.query ? [leg.query] : []), [legs]);
  const directions = useDirections(trip, queries, queryRevision, onLocate);
  const records = legs.flatMap(leg => leg.record && leg.record.parts.length ? [leg.record] : []);
  const roadLegs = legs.filter(leg => !isScheduledTransport(leg.mode)), serviceCount = legs.length - roadLegs.length;
  const mapIncomplete = markers.length < stops.length || roadLegs.some(leg => !leg.same && !directionReusable(leg.record));
  const dayGuide = useMemo(() => {
    if (!day) return undefined;
    if (scope === 'journey') {
      const routeNames = stops.map(stop => stop.name).join(' → ');
      return {
        date: 'journey',
        headline: routeNames || '全程路线',
        paceSummary: `${stops.length} 处站点${serviceCount > 0 ? ` · ${serviceCount} 段城际交通` : ''}`,
        generatedAt: new Date().toISOString(),
        source: 'amap' as const,
        legs: legs.map(leg => ({
          from: leg.from.name,
          to: leg.to.name,
          mode: leg.mode,
          summary: isScheduledTransport(leg.mode) ? `${transportModeLabels[leg.mode]} · ${leg.from.name} → ${leg.to.name}` : `${leg.from.name} → ${leg.to.name}`,
        })),
      };
    }
    const saved = trip.routeGuides?.[day.date];
    const fallback = buildDeterministicRouteGuide(trip, dayIndex);
    if (!saved || saved.legs.length !== fallback.legs.length) return fallback;
    return {
      ...saved,
      stops: saved.stops?.length ? saved.stops : fallback.stops,
      legs: saved.legs.map((leg, idx) => ({ ...leg, steps: leg.steps?.length ? leg.steps : fallback.legs[idx]?.steps })),
    };
  }, [trip, day, dayIndex, scope, stops, legs, serviceCount]);
  const triggerSynthesize = async () => {
    if (!onSynthesizeRouteGuide || synthesizing || scope !== 'day') return;
    setSynthesizing(true); setSynthError('');
    try { await onSynthesizeRouteGuide(dayIndex); }
    catch (error) { setSynthError(error instanceof Error ? error.message : '图解更新失败，请稍后重试'); }
    finally { setSynthesizing(false); }
  };
  const focus = (key: string) => {
    setSelected(key);
    onSelectStop?.(key);
  };
  const refreshMap = () => {
    if (mapIncomplete) void locations.locate({ prepareMap: true });
    else if (queries.length) void directions.run(true);
  };
  if (!day) return <div className="empty-small">还没有当天安排。</div>;
  return <section className={`day-route-map med-pure-map-stage ${embedded ? 'is-embedded' : ''}`}>
    <div className="med-map-overlay-bar">
      <div className="med-seg" role="group" aria-label="地图视图">
        <button aria-pressed={mapView === 'schematic'} className={mapView === 'schematic' ? 'active' : ''} onClick={() => setMapView('schematic')}>路线图</button>
        <button aria-pressed={mapView === 'amap'} className={mapView === 'amap' ? 'active' : ''} onClick={() => setMapView('amap')}>实景</button>
      </div>
      {trip.plan.days.length > 1 && (
        <div className="med-seg" role="group" aria-label="路线范围">
          <button aria-pressed={scope === 'day'} className={scope === 'day' ? 'active' : ''} onClick={() => setScope('day')}>第{dayIndex + 1}天</button>
          <button aria-pressed={scope === 'journey'} className={scope === 'journey' ? 'active' : ''} onClick={() => setScope('journey')}>全程</button>
        </div>
      )}
      <div className="med-map-actions">
        {mapView === 'amap' && (
          <select className="med-mode-select" aria-label="交通方式" value={mode} onChange={event => { setMode(event.target.value as RouteMode | 'auto'); setQueryRevision(value => value + 1); }}>
            <option value="auto">按行程</option>
            <option value="transit">公交地铁</option>
            <option value="walking">步行</option>
            <option value="driving">驾车</option>
          </select>
        )}
        {hasAmapKey !== false && (mapIncomplete || queries.length > 0) && (
          <button className="med-float-icon" title="刷新路线" aria-label="刷新路线" disabled={locations.busy || directions.busy} onClick={refreshMap}>
            {locations.busy || directions.busy ? <LoaderCircle size={15} className="spin"/> : <RefreshCw size={15}/>}
          </button>
        )}
        <button className="med-float-icon" title="在高德地图打开" aria-label="在高德地图打开" onClick={() => void openExternal(`https://uri.amap.com/search?keyword=${encodeURIComponent(`${day.city || trip.draft.destination} ${day.theme}`)}`).catch(() => {})}>
          <ArrowUpRight size={15}/>
        </button>
      </div>
    </div>
    {(locations.error || directions.error || synthError) && <p className="map-inline-error" role="alert">{locations.error || directions.error || synthError}</p>}
    <div className="med-map-canvas-fill">
      {mapView === 'schematic' && stops.length > 0 && dayGuide ? (
        <RouteSchematic
          stops={stops}
          legs={legs}
          guide={dayGuide}
          selected={activeSelected}
          onSelect={focus}
          onSynthesize={scope === 'day' && onSynthesizeRouteGuide ? () => void triggerSynthesize() : undefined}
          synthesizing={synthesizing}
          canSynthesize={scope === 'day' && !!onSynthesizeRouteGuide && stops.length >= 2}
        />
      ) : markers.length ? <PlaceMap markers={markers} routes={records} selected={activeSelected} onSelect={focus}/> : <div className="med-map-empty"><Compass size={22}/><p>{locations.busy ? '正在查询坐标…' : hasAmapKey === false ? '在「设置」中配置高德密钥即可开启实景地图。' : '暂无地图坐标。'}</p></div>}
    </div>
  </section>;
}
