import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Compass, MapPin, Plus, X } from 'lucide-react';
import type { TripDraft } from '../core/types';
import { moveWaypoint } from '../core/trip-route';

export default function RouteFields({ draft, onChange }: { draft: TripDraft; onChange: (draft: TripDraft) => void }) {
  const waypoints = draft.waypoints || [], inputs = useRef<(HTMLInputElement | null)[]>([]), [focusIndex, setFocusIndex] = useState<number>();
  const change = (next: string[]) => onChange({ ...draft, waypoints: next });
  useEffect(() => { if (focusIndex !== undefined) { inputs.current[focusIndex]?.focus(); setFocusIndex(undefined); } }, [focusIndex]);
  return <div className="route-editor" aria-label="按顺序设置旅行路线">
    <div className="route-editor-row endpoint"><span className="route-point"><MapPin size={17}/></span><label className="field"><span>出发地</span><input value={draft.origin} onChange={event => onChange({ ...draft, origin: event.target.value })} placeholder="你所在的城市" maxLength={100}/></label></div>
    {waypoints.map((name, index) => <div className="route-editor-row waypoint" key={index}><span className="route-point">{index + 1}</span><label className="field"><span>途经地 {index + 1}</span><input ref={element => { inputs.current[index] = element; }} value={name} onChange={event => change(waypoints.map((value, current) => current === index ? event.target.value : value))} placeholder="途中想去的城市、地区或景点" maxLength={160}/></label><div className="waypoint-actions"><button type="button" className="icon-button" aria-label={`上移途经地 ${index + 1}`} disabled={index === 0} onClick={() => change(moveWaypoint(waypoints, index, -1))}><ArrowUp size={16}/></button><button type="button" className="icon-button" aria-label={`下移途经地 ${index + 1}`} disabled={index === waypoints.length - 1} onClick={() => change(moveWaypoint(waypoints, index, 1))}><ArrowDown size={16}/></button><button type="button" className="icon-button" aria-label={`删除途经地 ${index + 1}`} onClick={() => change(waypoints.filter((_, current) => current !== index))}><X size={16}/></button></div></div>)}
    <div className="route-editor-add"><button type="button" className="text-button" onClick={() => { change([...waypoints, '']); setFocusIndex(waypoints.length); }}><Plus size={16}/>添加途经地</button><span>{waypoints.length ? `已添加 ${waypoints.length} 个 · 可继续添加并调整顺序` : '可连续添加，按列表顺序规划'}</span></div>
    <div className="route-editor-row endpoint destination"><span className="route-point"><Compass size={17}/></span><label className="field"><span>目的地</span><input value={draft.destination} onChange={event => onChange({ ...draft, destination: event.target.value })} placeholder="最后到达的城市或地区" maxLength={160}/></label></div>
  </div>;
}
