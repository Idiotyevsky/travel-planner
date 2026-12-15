import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, LoaderCircle, MapPin, Maximize2, RefreshCw } from 'lucide-react';
import { amapError, loadAMap, type AMapInstance, type AMapSDK, type MapPin as Pin, type MapState } from '../core/amap';
import { getSettings } from '../platform/bridge';
import { mapCoordinates } from '../core/route-map';
import type { Direction, Place } from '../core/types';
import { createRoadOverlays } from '../core/directions';
import RouteTrace from './RouteTrace';
import { groupMapPins } from '../core/map-pins';

export type Marker = { key: string; name: string; label?: string; place: Place; category?: string; order?: number; orders?: number[] };
export function PlaceMap({ markers, routes = [], selected, onSelect, onState, startOnline = false }: { markers: Marker[]; routes?: Direction[]; selected?: string; onSelect?: (key: string) => void; onState?: (state: MapState) => void; startOnline?: boolean }) {
  const element = useRef<HTMLDivElement>(null), mapRef = useRef<AMapInstance | null>(null), sdkRef = useRef<AMapSDK | undefined>(undefined);
  const pointOverlays = useRef<unknown[]>([]), routeOverlays = useRef<unknown[]>([]);
  const callbacks = useRef({ onSelect, onState }); callbacks.current = { onSelect, onState };
  const [enabled, setEnabled] = useState(startOnline);
  useEffect(() => {
    if (enabled) return;
    let active = true;
    void getSettings().then(settings => {
      if (active && settings.hasAmapJsKey && settings.hasAmapJsSecurity) setEnabled(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [enabled]);
  const [state, setState] = useState<MapState>({ phase: 'loading', message: '正在连接高德地图…' }), [revision, setRevision] = useState(0);
  const pins = groupMapPins(markers);
  const signature = JSON.stringify(pins.map(({ place, ...marker }) => ({ ...marker, longitude: place.longitude, latitude: place.latitude })));
  const geometry = JSON.stringify(routes.flatMap(route => route.parts));
  useEffect(() => {
    if (!enabled || !element.current || !markers.length) return;
    let active = true, map: AMapInstance | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const report = (next: MapState) => { if (active) { setState(next); callbacks.current.onState?.(next); } };
    report({ phase: 'loading', message: '正在连接高德地图…' });
    void loadAMap().then(SDK => {
      if (!active || !element.current) return;
      const pins = JSON.parse(signature) as Pin[];
      map = new SDK.Map(element.current, { viewMode: '2D', mapStyle: 'amap://styles/whitesmoke', resizeEnable: true, zoom: 12, center: [pins[0].longitude, pins[0].latitude], scrollWheel: true, dragEnable: true, zoomEnable: true }); mapRef.current = map; sdkRef.current = SDK;
      pointOverlays.current = pins.map(pin => {
        const content = document.createElement('button'); content.type = 'button'; content.className = `amap-trip-pin ${pin.category === 'hotel' ? 'hotel' : ''}`;
        content.dataset.placeKey = pin.key; content.classList.toggle('is-selected', pin.key === selected);
        content.setAttribute('aria-label', `查看${pin.name}`); content.textContent = pin.orders?.length ? pin.orders.join('·') : String(pin.order ?? '●');
        const label = document.createElement('span'); label.textContent = pin.label || pin.name; content.appendChild(label);
        const marker = new SDK.Marker({ position: [pin.longitude, pin.latitude], anchor: 'center', content, title: pin.name });
        marker.on('click', () => callbacks.current.onSelect?.(pin.key)); return marker;
      });
      map.add(pointOverlays.current);
      map.on('complete', () => { clearTimeout(timer); report({ phase: 'ready', message: '高德地图已加载 · 可拖动和缩放，点击地点查看安排' }); });
      map.on('error', event => { clearTimeout(timer); report({ phase: 'error', message: amapError(event) }); });
      map.setFitView(pointOverlays.current, true, [60, 65, 65, 65], 15);
      timer = setTimeout(() => report({ phase: 'error', message: '地图尚未完成加载，请检查网络或 JS Key 的安全设置。下方路线查询结果仍可查看。' }), 18000);
    }).catch(error => report({ phase: 'error', message: amapError(error) }));
    return () => { active = false; clearTimeout(timer); map?.destroy(); if (mapRef.current === map) { mapRef.current = null; sdkRef.current = undefined; pointOverlays.current = []; routeOverlays.current = []; } };
  }, [enabled, signature, revision]);
  useEffect(() => {
    const map = mapRef.current, SDK = sdkRef.current;
    if (!map || !SDK || state.phase !== 'ready') return;
    map.remove(routeOverlays.current);
    // Every overlay comes from an observed service polyline. Never connect markers or separate missing subsegments.
    routeOverlays.current = createRoadOverlays(SDK, JSON.parse(geometry) as Direction['parts']);
    if (routeOverlays.current.length) map.add(routeOverlays.current);
    map.setFitView([...pointOverlays.current, ...routeOverlays.current], true, [60, 65, 65, 65], 15);
  }, [geometry, state.phase, signature]);
  useEffect(() => {
    element.current?.querySelectorAll<HTMLButtonElement>('.amap-trip-pin').forEach(button => button.classList.toggle('is-selected', button.dataset.placeKey === selected));
    const marker = markers.find(marker => marker.key === selected); if (marker) mapRef.current?.setZoomAndCenter(15, mapCoordinates(marker.place));
  }, [selected, state.phase]);
  if (!enabled) return <div className="place-map-shell offline-map">
    <RouteTrace parts={routes.flatMap(route => route.parts)} markers={pins}/>
    <div className="map-load-state"><MapPin size={15}/><span>正在查看已保存的位置和线路</span><button className="text-button" onClick={() => setEnabled(true)}>加载高德底图</button></div>
  </div>;
  return <div className="place-map-shell"><div className="place-map" ref={element} aria-label="高德交互地图"/>{state.phase === 'error' && routes.some(route => route.parts.length) && <RouteTrace parts={routes.flatMap(route => route.parts)} markers={pins}/>}<div className={`map-load-state ${state.phase}`} role="status">{state.phase === 'loading' ? <LoaderCircle size={15} className="spin"/> : state.phase === 'ready' ? <CheckCircle2 size={15}/> : <MapPin size={15}/>}<span>{state.message}</span>{state.phase === 'error' && <button className="text-button" onClick={() => setRevision(value => value + 1)}><RefreshCw size={14}/>重试地图</button>}</div>{state.phase === 'ready' && <button className="map-fit-button" onClick={() => mapRef.current?.setFitView([...pointOverlays.current, ...routeOverlays.current], false, [60, 65, 65, 65], 15)}><Maximize2 size={14}/>{routes.some(route => route.parts.length) ? '查看完整路线' : '查看全部位置'}</button>}</div>;
}
