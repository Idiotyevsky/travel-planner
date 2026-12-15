import type { ApiSession } from './api-session';
import type { Progress, SavedTrip } from './types';
import { observedWeather, tripWeatherRows, weatherCityCode, weatherCityKey, weatherProviderUrl } from './weather-evidence';

/** The itinerary is final before these optional, metered queries are made. */
export async function collectTripWeather(trip: SavedTrip, session: Pick<ApiSession, 'request' | 'observationTime' | 'availableServices'>, signal: AbortSignal,
  checkpoint: (trip: SavedTrip) => Promise<void>, progress: (value: Progress) => void, now = Date.now()) {
  const rows = tripWeatherRows(trip, now).filter(row => row.status === 'missing' || row.status === 'expired');
  const cities = new Map(rows.map(row => [weatherCityKey(row.city), row.city]));
  let current = trip;
  for (const [key, city] of cities) {
    signal.throwIfAborted();
    if (current.sources.length >= 200 || session.availableServices() < 2) break;
    const address = { address: city, city };
    const stage = 'weather';
    progress({ text: '核对出行天气', detail: city, phase: 'checking' });
    let observed: ReturnType<typeof observedWeather>;
    let time: string | undefined;
    try {
      const code = weatherCityCode(await session.request('amap_geocode', address, signal, { stage }), city);
      if (!code) continue;
      const payload = { city: code };
      const value = await session.request('amap_weather', payload, signal, { stage });
      time = session.observationTime('amap_weather', payload);
      if (time) observed = observedWeather(value, city, code, time);
    } catch {
      signal.throwIfAborted();
      continue;
    }
    if (!observed || !time) continue;
    const forecast = observed;
    if (!rows.some(row => weatherCityKey(row.city) === key && forecast.days.some(day => day.date === row.date))) continue;
    if (current.sources.some(source => source.queriedAt === time && source.weatherForecast?.adcode === forecast.adcode && source.weatherForecast?.issuedAt === forecast.issuedAt)) continue;
    const source = {
      id: `weather-${crypto.randomUUID()}`, title: `${observed.city}短期预报`, url: weatherProviderUrl, queriedAt: time,
      kind: 'weather' as const, state: 'read' as const, engine: '高德 Web 服务', weatherForecast: observed,
      excerpt: `覆盖日期 ${observed.days.map(day => day.date).join('、')}`,
      content: JSON.stringify(observed, null, 2),
    };
    current = { ...current, sources: [...current.sources, source] };
    await checkpoint(current);
  }
  return current;
}
