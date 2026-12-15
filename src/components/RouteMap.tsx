import { useMemo, useState } from 'react';
import { ArrowUpRight, BedDouble, ChevronRight, LoaderCircle, MapPin, RefreshCw } from 'lucide-react';
import { openExternal } from '../platform/bridge';
import { placeLookupKey } from '../core/route-map';
import { hotelMapNames } from '../core/map-targets';
import { comparisonPlaceNames } from '../core/map-plan';
import { placeStatus } from '../core/place-status';
import type { SavedTrip } from '../core/types';
import { PlaceMap } from './PlaceMap';
import { PlaceCandidates, usePlaceLookup, type LocatePlaces } from './PlaceLookup';
import { selectedTransportStations } from '../core/transport-timing';
export { PlaceMap } from './PlaceMap';
export type { LocatePlaces } from './PlaceLookup';
export { default } from './DayRoadMap';

export function HotelLocationComparison({ trip, segmentKey, onLocate, onHotel }: { trip: SavedTrip; segmentKey?: string; onLocate?: LocatePlaces; onHotel?: (name: string) => void }) {
  const [open, setOpen] = useState(false), [selected, setSelected] = useState<string>();
  const hotels = useMemo(() => hotelMapNames(trip, segmentKey), [trip, segmentKey]);
  const names = useMemo(() => comparisonPlaceNames(trip, segmentKey), [trip, segmentKey]);
  const stations = useMemo(() => new Map(selectedTransportStations(trip).map(stop => [stop.station, stop.place])), [trip]);
  const states = useMemo(() => new Map(names.map(name => [name, placeStatus(trip, name)])), [trip, names]);
  const { busy, error, locate } = usePlaceLookup(trip, names, onLocate, open);
  const markers = useMemo(() => names.flatMap((name, index) => { const place = stations.has(name) ? stations.get(name) : states.get(name)?.place; return place ? [{ key: placeLookupKey(name), name, place, order: index + 1, category: hotels.includes(name) ? 'hotel' : stations.has(name) ? 'transport' : 'sight' }] : []; }), [names, hotels, stations, states]);
  const located = hotels.filter(name => states.get(name)?.place).length;
  const notQueried = hotels.filter(name => states.get(name)?.kind === 'not_queried').length;
  const missing = names.some(name => !(stations.has(name) ? stations.get(name) : states.get(name)?.place));
  return <details className="hotel-location-comparison" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><MapPin size={16}/>在地图上比较酒店与行程地点<span>{located} / {hotels.length} 家酒店已定位</span></summary>
    {open && <div>
      <p className="hotel-map-coverage" role="status">{hotels.length} 家酒店 · 已定位 {located} 家{notQueried > 0 ? ` · 尚未查询 ${notQueried} 家` : ''}{hotels.length - located - notQueried > 0 ? ` · 待匹配或重试 ${hotels.length - located - notQueried} 家` : ''}</p>
      {error && <p className="map-inline-error" role="alert">{error}</p>}
      {missing && trip.hotelMapPreparation?.message && <p className="route-map-note">{trip.hotelMapPreparation.message}</p>}
      {markers.length ? <PlaceMap markers={markers} selected={selected} onSelect={setSelected}/> : <p>{busy ? '正在查找酒店与行程地点…' : '补齐位置后，可在同一张地图上比较酒店、景点与已核对的客运站点。'}</p>}
      <p className="map-comparison-legend"><BedDouble size={14}/>点击标记查看酒店、景点或客运站点。</p>
      {onLocate && missing && <button className="secondary small" disabled={busy} onClick={() => void locate({ hotelComparison: true, staySegmentKey: segmentKey, force: true })}>{busy ? <LoaderCircle size={14} className="spin"/> : <RefreshCw size={14}/>}补齐比较地点</button>}
      <div className="hotel-map-places">{names.map(name => {
        const key = placeLookupKey(name), state = states.get(name)!;
        return <div key={name} className={selected === key ? 'focused' : ''}>
          <div className="hotel-map-place-row"><button onClick={() => setSelected(key)}><MapPin size={14}/><span>{name}</span><small>{stations.has(name) && !stations.get(name) ? busy ? '查询中' : '站点位置待核' : busy && !state.place ? '查询中' : state.label}</small></button>{hotels.includes(name) && onHotel && <button className="text-button" onClick={() => onHotel(name)}>查看酒店<ChevronRight size={13}/></button>}</div>
          <details className="map-stop-evidence"><summary>位置与查询说明</summary><PlaceCandidates trip={trip} name={name} busy={busy} onSelect={options => void locate(options)}/></details>
        </div>;
      })}</div>
      <button className="text-button" onClick={() => void openExternal(`https://uri.amap.com/search?keyword=${encodeURIComponent(trip.draft.destination + ' 酒店')}`).catch(() => {})}>打开高德地图<ArrowUpRight size={13}/></button>
    </div>}
  </details>;
}
