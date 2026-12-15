import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronRight, LoaderCircle, MapPin, Search } from 'lucide-react';
import { openExternal } from '../platform/bridge';
import { placeLookupKey, type LocateOptions } from '../core/route-map';
import type { SavedTrip } from '../core/types';
import { placeStatus } from '../core/place-status';
export type LocatePlaces = (names: string[], options?: LocateOptions) => Promise<void>;

export function usePlaceLookup(trip: SavedTrip, names: string[], onLocate?: LocatePlaces, enabled = true) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [activity, setActivity] = useState('');
  const latest = useRef({ trip, names, onLocate, enabled }); latest.current = { trip, names, onLocate, enabled };
  const operation = useRef({ key: '', id: '' });
  const operationKey = `${trip.id}:${names.join('|')}`;
  if (operation.current.key !== operationKey) operation.current = { key: operationKey, id: crypto.randomUUID() };
  const mounted = useRef(true), running = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const locate = useCallback(async (options?: LocateOptions) => {
    if (running.current || !latest.current.onLocate || !latest.current.enabled) return;
    if (options?.force) operation.current.id = crypto.randomUUID();
    running.current = true; setBusy(true); setError(''); setActivity('正在查询地点资料');
    try { await latest.current.onLocate(options?.keyword ? [options.keyword.name] : latest.current.names, { ...options, usageOperationId: operation.current.id, onProgress: detail => { if (mounted.current) setActivity(detail); } }); }
    catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : '地点查询未完成，可重试或打开高德查看'); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  }, []);
  // Opening or switching a map is read-only. Queries require an explicit action;
  // a new plan prepares its location/route snapshot before it is published.
  return { busy, error, activity, locate };
}

export function PlaceCandidates({ trip, name, busy, onSelect }: { trip: SavedTrip; name: string; busy: boolean; onSelect: (options: LocateOptions) => void }) {
  const lookup = trip.placeLookups?.[placeLookupKey(name)];
  const state = placeStatus(trip, name), selected = state.place, decision = state.decision;
  const events = trip.research?.filter(event => event.title === '地点 Agent' && event.detail.startsWith(name + ' · ')) || [];
  const [query, setQuery] = useState(name);
  useEffect(() => setQuery(name), [name]);
  return <div className="place-resolution">
    <div className={`place-decision ${selected ? 'resolved' : state.kind === 'not_queried' ? 'not-queried' : ''}`}>
      <div className="place-decision-heading">{busy && !selected ? <LoaderCircle size={15} className="spin"/> : selected ? <CheckCircle2 size={15}/> : <Search size={15}/>}<strong>{selected ? `${lookup?.selection === 'manual' ? '你的选择' : decision?.kind === 'area' ? '采用区域参考点' : '已定位'} · ${selected.name}` : busy ? '正在查询位置' : state.label}</strong></div>
      <p>{busy && !selected ? '正在查询并匹配实际位置，完成后会保存结果。' : state.reason}</p>
      {selected && decision?.kind === 'area' && <small className="place-area-note">用于安排此区域的接驳与停留；不代表已选定餐厅或核实营业、价格。</small>}
      {!!decision?.evidenceUrls.length && <div className="place-evidence">{decision.evidenceUrls.slice(0, 3).map((url, index) => <button key={url} className="text-button" onClick={() => void openExternal(url).catch(() => {})}>查看{url.includes('amap.com') ? '地图' : '网页'}依据{decision.evidenceUrls.length > 1 ? ` ${index + 1}` : ''}</button>)}</div>}
      {!selected && !busy && <button className="text-button" onClick={() => onSelect({ force: true, investigate: state.kind === 'ambiguous' || state.kind === 'empty', keyword: { name, query: name } })}>{state.kind === 'not_queried' ? '查询位置' : state.kind === 'failed' ? '重试位置查询' : '让助手补查位置'}</button>}
    </div>
    {events.length > 0 && <details className="place-investigation"><summary>查看助手的调查过程 · {events.length} 步</summary><ol>{events.map(event => <li key={event.id}><strong>{({ search_places: '补查地点', search_nearby: '查询附近服务', search_web: '搜索网页', read_page: '阅读正文', choose_location: '提交地点选择', record_gap: '记录资料缺口' } as Record<string, string>)[event.tool] || event.tool}</strong><span>{event.detail.slice(name.length + 3)}</span><small>{event.status === 'error' ? '未通过，已反馈给 Agent 继续处理' : '已完成'}</small></li>)}</ol></details>}
    <details className="place-candidates"><summary>自行指定地点（可选）</summary><p>有熟悉或偏好的地点时，可以在这里指定或更换。</p>{lookup?.candidates.map(place => <button key={place.id} disabled={busy || lookup.selectedId === place.id} onClick={() => onSelect({ selection: { name, id: place.id } })}><MapPin size={14}/><span><strong>{place.name}{place.precision === 'city' ? ' · 城市参考点' : ''}</strong><small>{[place.city, place.district, place.address].filter(Boolean).join(' · ') || '来源：高德地点查询'}</small></span>{lookup.selectedId === place.id ? <CheckCircle2 size={15}/> : <ChevronRight size={15}/>}</button>)}<form className="place-keyword-search" onSubmit={event => { event.preventDefault(); if (query.trim().length >= 2) onSelect({ force: true, investigate: true, keyword: { name, query } }); }}><input aria-label={`更正${name}的查询关键词`} value={query} onChange={event => setQuery(event.target.value)} placeholder="填写你偏好的地点" maxLength={100}/><button type="submit" disabled={busy || query.trim().length < 2}>查询并研判</button></form></details>
  </div>;
}

