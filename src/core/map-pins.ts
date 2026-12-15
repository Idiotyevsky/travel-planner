import type { Place } from './types';

/** Repeated visits remain separate route legs, but share one physical map marker. */
export function groupMapPins<T extends { key: string; name: string; place: Place; order?: number }>(markers: T[]): (T & { orders: number[] })[] {
  const grouped = new Map<string, T & { orders: number[] }>();
  for (const marker of markers) {
    const key = `${marker.place.id}:${marker.place.longitude}:${marker.place.latitude}:${marker.name}`, prior = grouped.get(key);
    if (prior) { if (marker.order !== undefined && !prior.orders.includes(marker.order)) prior.orders.push(marker.order); }
    else grouped.set(key, { ...marker, orders: marker.order === undefined ? [] : [marker.order] });
  }
  return [...grouped.values()];
}
