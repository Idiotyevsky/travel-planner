import type { SavedTrip } from './types';
import { activityHasPlace, contextCities } from './location-names';

/** A visible city qualifier keeps every existing map consumer on the same identity. */
export function splitPlaceScope(name: string): { name: string; city?: string } {
  const split = name.match(/^([^·]{2,40}) · (.+)$/);
  return split ? { city: split[1], name: split[2] } : { name };
}
export function scopedPlaceName(trip: SavedTrip, name: string, city?: string): string {
  if (!city || city === '全国' || splitPlaceScope(name).city) return name;
  if (name.startsWith(city.replace(/市$/, ''))) return name;
  const cities = new Set(trip.plan.days.filter(day => day.items.some(item => activityHasPlace(item.location, item.title, name)))
    .flatMap(day => contextCities(day.city || '')));
  return cities.size > 1 ? `${city.replace(/市$/, '')} · ${name}` : name;
}
