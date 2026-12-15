import type { SavedTrip, TravelPlan, TripDraft } from './types';
import { activityHasPlace, contextCities } from './location-names';
import { splitPlaceScope } from './place-identity';
import { confirmedActivities } from './fixed-events';

type RouteDraft = Pick<TripDraft, 'origin' | 'destination'> & { waypoints?: string[] };
export const routeStops = (draft: RouteDraft): string[] => [draft.origin, ...(draft.waypoints || []), draft.destination].map(name => name.trim()).filter(Boolean);
export const routeLabel = (draft: RouteDraft): string => routeStops(draft).join(' → ');
export const visitRegions = (draft: RouteDraft): string[] => [...new Set([...(draft.waypoints || []), draft.destination].map(name => name.trim()).filter(Boolean))];
export function routeLegs(draft: RouteDraft) { const stops = routeStops(draft); return stops.slice(1).map((to, index) => ({ from: stops[index], to })); }
export type TransportResearchLeg = { id: string; from: string; to: string; boundary?: 'departure' | 'return' };
export function transportResearchLegs(draft: RouteDraft): TransportResearchLeg[] {
  const legs = routeLegs({ origin: draft.origin, waypoints: [...(draft.waypoints || []), draft.destination], destination: draft.origin })
    .filter(({ from, to }) => from.replace(/市$/, '') !== to.replace(/市$/, ''));
  const counts = new Map<string, number>();
  return legs.map(({ from, to }, index) => {
    const key = `transport:${from.replace(/市$/, '')}:${to.replace(/市$/, '')}`;
    const occurrence = (counts.get(key) ?? 0) + 1;
    counts.set(key, occurrence);
    return { from, to, id: occurrence === 1 ? key : `${key}:${occurrence}`,
      boundary: index === 0 ? 'departure' : index === legs.length - 1 ? 'return' : undefined };
  });
}
export function routeInstruction(draft: RouteDraft & Pick<TripDraft, 'fixedCommitments'>): string {
  const local = new Set(routeStops(draft).map(city=>city.replace(/市$/,''))).size === 1;
  const fixed = draft.fixedCommitments?.length ? `\n用户已确认的固定要求：${JSON.stringify(draft.fixedCommitments)}。event 必须作为实际活动写入对应日期，保留原活动名称、地点、开始和结束时间。会议、会面等非观光活动用 rest，接驳和候场单列。no_sightseeing 当天不编排观光。安排周边住宿和交通时先满足这些固定要求，不能用摘要或备注代替。` : '';
  return `用户填写的完整路线（有序）：${JSON.stringify(routeStops(draft))}。origin是出发地，waypoints为必须依次经过的途经地，destination是最后到达的目的地。途经地数量不设固定上限，不得截断、当作可选灵感、擅自排序或只规划最后一站。按该顺序安排各站和跨站交通，共享整趟预算与日期；末日到家条件仍须遵守。${local?'本次出发地与所有目的地相同，按市内旅行安排；除非用户另有明确要求，不生成跨城车票、机场或返程候车。':''}每天的city填写实际所在城市，跨城日写主要游览或住宿城市；各酒店booking.city填写酒店所在城市。日期、预算不足以完成全部路线时保留完整需求与可完成部分，明确列出未落实的站点和取舍，不默默删站，也不编造已核实的资料。${fixed}`;
}

export function moveWaypoint(waypoints: string[], index: number, direction: -1 | 1): string[] {
  const next = [...waypoints], target = index + direction;
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target], next[index]]; return next;
}

/** Resolve a query city from actual itinerary context before falling back to the final destination. */
export function locationCity(trip: SavedTrip, name: string, preferredCity?: string): string {
  const scope = splitPlaceScope(name); if (scope.city) return scope.city;
  const direct = trip.plan.bookings.find(booking => booking.city && (booking.title === name || name.length >= 3 && booking.options.some(option => option.name.includes(name))))?.city;
  if (direct && contextCities(direct).length === 1) return contextCities(direct)[0];
  const regions = routeStops(trip.draft), mentioned = [...new Set(regions.filter(region => {
    const city = region.replace(/市$/, '');
    return name === region || name.startsWith(city) && !/^(?:路|街|大道)/.test(name.slice(city.length));
  }))];
  if (mentioned.length === 1) return mentioned[0];
  const contextual = [...new Set(trip.plan.days.filter(day => day.city && day.items.some(item => activityHasPlace(item.location, item.title, name) || name.length >= 3 && item.location.includes(name))).flatMap(day => contextCities(day.city!)))];
  if (contextual.length === 1) return contextual[0];
  if (preferredCity && contextCities(preferredCity).length === 1) return contextCities(preferredCity)[0];
  const place = (value: string) => value.replace(/[（(][^）)]*[）)]$/, '').trim();
  const fixedCities = [...new Set(confirmedActivities(trip.draft).filter(event => event.city && place(event.location) === place(name)).map(event => event.city))];
  if (fixedCities.length === 1) return fixedCities[0];
  return contextual.length > 1 || visitRegions(trip.draft).length > 1 ? '全国' : trip.draft.destination;
}

/** Coverage is a review hint; unclear place names never cause the whole plan to be rejected. */
export function unconfirmedRoute(plan: TravelPlan, draft: TripDraft): string[] {
  if (!draft.waypoints?.length) return [];
  const required = [...draft.waypoints, draft.destination].map(name => name.trim()).filter(Boolean);
  let cursor = 0;
  const hasRouteName = (text: string) => required.some(name => text.includes(name.replace(/市$/, '')));
  const events = plan.days.flatMap(day => {
    // Prefer one factual location string per activity: duplicating a leg in title and location could prove a false reverse visit.
    const items = day.items.map(item => hasRouteName(item.location) ? item.location : item.title);
    return items.some(hasRouteName) ? items : [day.city || '', ...items];
  });
  for (const event of events) {
    let from = 0;
    while (cursor < required.length) {
      const city = required[cursor].replace(/市$/, ''), index = event.indexOf(city, from);
      if (index < 0) break;
      from = index + city.length; cursor++;
    }
  }
  return required.slice(cursor);
}
