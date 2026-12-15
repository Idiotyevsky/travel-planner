import type { Source } from './types';
export type FactPurpose = 'price' | 'price_reference' | 'schedule' | 'rules' | 'coordinates' | 'weather';
// Historical samples may inform an explicitly labelled forecast for a week;
// they never satisfy the separate two-hour dated quote check.
const ttl: Record<FactPurpose, number> = { price: 2 * 3600000, price_reference: 7 * 86400000, schedule: 24 * 3600000, rules: 7 * 86400000, coordinates: 180 * 86400000, weather: 3600000 };
export function factValidity(source: Source, purpose: FactPurpose, now = Date.now()) {
  const observed = Date.parse(source.queriedAt), expires = observed + ttl[purpose];
  return { purpose, observedAt: source.queriedAt, expiresAt: Number.isFinite(expires) ? new Date(expires).toISOString() : null, fresh: Number.isFinite(observed) && observed <= now + 60000 && now < expires };
}
export function sourceTopic(source: Source): 'hotel' | 'ticket' | 'transport' | 'general' {
  let host = '', path = '';
  try { const url = new URL(source.url); host = url.hostname; path = url.pathname; } catch { /* Unknown URL still has a title. */ }
  if (/(?:trains?|rail|flights?)/i.test(host + path)) return 'transport';
  if (/(?:piao|ticket|huodong)/i.test(host + path)) return 'ticket';
  if (/(?:hotels?|hoteldetail)/i.test(host + path)) return 'hotel';
  const text = source.title;
  return /火车|高铁|航班|车票|长途客运|长途汽车|轮渡|客轮|rail|flight|ferry/i.test(text) ? 'transport' : /门票|景区|预约|ticket/i.test(text) ? 'ticket' : /酒店|宾馆|房型|hotel/i.test(text) ? 'hotel' : 'general';
}
