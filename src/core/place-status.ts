import type { SavedTrip } from './types';
import { placeLookupKey, resolvePlace } from './route-map';
import { placeContext } from './place-context';

/** No lookup is not a failed lookup. The map and evidence panel share this state. */
export function placeStatus(trip: SavedTrip, name: string) {
  const context = placeContext(trip, name), lookup = trip.placeLookups?.[placeLookupKey(name)];
  const place = resolvePlace(name, trip.sources, trip.placeLookups, context.category, context.city);
  const decision = !place || lookup?.selectedId === place.id ? lookup?.decision : undefined;
  if (place) return { kind: 'located' as const, label: '已定位', place, decision, reason: decision?.reason || '复用已保存的高德坐标，无需重新查询。' };
  if (!lookup) return { kind: 'not_queried' as const, label: '尚未查询位置', place, decision, reason: '尚未为这个地点发起地图查询，已有酒店或景点资料仍保留。' };
  if (lookup.queryStatus === 'error') return { kind: 'failed' as const, label: '位置查询未完成', place, decision, reason: lookup.queryError || '上次查询未完成，已有资料已保留。' };
  if (!lookup.candidates.length) return { kind: 'empty' as const, label: '未找到匹配位置', place, decision, reason: decision?.reason || '地图查询没有返回匹配位置，可由助手继续补查名称或地址。' };
  return { kind: 'ambiguous' as const, label: '位置待匹配', place, decision, reason: decision?.reason || '已取得候选位置，需要结合酒店名称、所在城市和地址进一步匹配。' };
}
