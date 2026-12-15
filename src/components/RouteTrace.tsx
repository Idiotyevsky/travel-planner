import type { Direction } from '../core/types';
import type { Marker } from './PlaceMap';

/** A measured view of previously observed geography without a street base. */
export function traceProjection(parts: Direction['parts'], coordinates: [number, number][]) {
  const mercator = ([lng, lat]: [number, number]) => [lng * Math.PI / 180, Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))] as const;
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const coordinate of [...parts.flatMap(part => part.path), ...coordinates]) { const [x, y] = mercator(coordinate); left = Math.min(left, x); right = Math.max(right, x); bottom = Math.min(bottom, y); top = Math.max(top, y); }
  const width = Math.max(1e-8, right - left), height = Math.max(1e-8, top - bottom);
  const scale = Math.min(680 / width, 230 / height), offsetX = (800 - width * scale) / 2, offsetY = (350 - height * scale) / 2;
  return (coordinate: [number, number]) => { const [x, y] = mercator(coordinate); return [offsetX + (x - left) * scale, 350 - offsetY - (y - bottom) * scale] as const; };
}
export default function RouteTrace({ parts, markers }: { parts: Direction['parts']; markers: Marker[] }) {
  const project = traceProjection(parts, markers.map(marker => [marker.place.longitude, marker.place.latitude]));
  const title = parts.length ? '真实轨迹预览' : '已保存地点';
  return <div className="route-trace">
    <div><strong>{title}</strong><span>无街道底图 · 依据已保存的高德坐标绘制</span></div>
    <svg viewBox="0 0 800 350" role="img" aria-label={`${title}，无街道底图`}>
      {parts.map((part, index) => <polyline key={index} points={part.path.map(point => project(point).map(number => number.toFixed(2)).join(',')).join(' ')} fill="none" stroke={part.kind === 'walking' ? '#509b88' : part.kind === 'transit' ? '#9164ba' : '#3778d6'} strokeWidth="4" strokeLinejoin="round" strokeLinecap="round"/>)}
      {markers.map(marker => {
        const [x, y] = project([marker.place.longitude, marker.place.latitude]);
        const order = marker.orders?.length ? marker.orders.join('、') : marker.order;
        return <g key={marker.key}><circle cx={x} cy={y} r="9" fill="#fff" stroke="#3778d6" strokeWidth="3"/><text x={x} y={y - 17} textAnchor="middle" fill="#4e6d93" fontSize="12">{order ? `${order}. ` : ''}{marker.name}</text></g>;
      })}
      <text x="770" y="30" textAnchor="end" fill="#7e94b0" fontSize="12">北 ↑</text>
    </svg>
  </div>;
}
