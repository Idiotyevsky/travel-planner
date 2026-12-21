import type { ApiSession } from './api-session';
import type { Progress, SavedTrip } from './types';
import { observedWeather, observedMeteo, weatherPoint, weatherLeadDays, meteoUrl, tripWeatherRows, weatherCityCode, weatherCityKey, weatherProviderUrl, type WeatherForecast } from './weather-evidence';

type WeatherService = Pick<ApiSession, 'request' | 'observationTime' | 'availableServices'>;

export async function queryWeather(city:string, session:WeatherService, signal:AbortSignal, dates?:string[], now=Date.now()) {
  const stage='weather';
  const results: {forecast:WeatherForecast; time:string}[]=[];
  const geo=await session.request('amap_geocode',{address:city,city},signal,{stage});
  const code=weatherCityCode(geo,city);
  signal.throwIfAborted();
  if (!code) return results;
  const point=weatherPoint(geo,city,code);
  const needsLong=!dates || dates.some(date=>weatherLeadDays(date,now)>3);
  const needsNear=!dates || dates.some(date=>weatherLeadDays(date,now)<=3);
  const channels: ('open_meteo'|'amap_weather')[] = needsLong && (!needsNear || session.availableServices()<2)
    ? ['open_meteo','amap_weather'] : ['amap_weather','open_meteo'];
  for (const channel of channels) {
    signal.throwIfAborted();
    if (session.availableServices()<1) break;
    if (channel==='open_meteo' && !point) continue;
    if (channel==='amap_weather' && !needsNear) continue;
    if (dates && dates.every(date=>results.some(r=>r.forecast.days.some(d=>d.date===date)))) break;
    const payload=channel==='open_meteo' ? point! : {city:code};
    try {
      const value=await session.request(channel,payload,signal,{stage});
      signal.throwIfAborted();
      const time=session.observationTime(channel,payload);
      if (!time) continue;
      const forecast=channel==='open_meteo' ? observedMeteo(value,city,code,point!,time) : observedWeather(value,city,code,time);
      if (forecast) results.push({forecast,time});
    } catch { signal.throwIfAborted(); }
  }
  return results;
}

/** The itinerary is final before these optional, metered queries are made. */
export async function collectTripWeather(trip: SavedTrip, session: Pick<ApiSession, 'request' | 'observationTime' | 'availableServices'>, signal: AbortSignal,
  checkpoint: (trip: SavedTrip) => Promise<void>, progress: (value: Progress) => void, now = Date.now()) {
  const rows = tripWeatherRows(trip, now).filter(row => row.status === 'missing' || row.status === 'expired');
  const cities = new Map(rows.map(row => [weatherCityKey(row.city), row.city]));
  let current = trip;
  for (const [key, city] of cities) {
    signal.throwIfAborted();
    if (current.sources.length >= 200 || session.availableServices() < 2) break;
    progress({text:'核对出行天气',detail:city,phase:'checking'});
    const dates=rows.filter(row=>weatherCityKey(row.city)===key).map(row=>row.date);
    let reports;
    try { reports=await queryWeather(city,session,signal,dates,now); }
    catch { signal.throwIfAborted(); continue; }
    for (const {forecast,time} of reports) {
      if (current.sources.length>=200) break;
      if (!dates.some(date=>forecast.days.some(d=>d.date===date))) continue;
      if (current.sources.some(s=>s.weatherForecast?.adcode===forecast.adcode && s.weatherForecast?.provider===forecast.provider && s.weatherForecast?.issuedAt===forecast.issuedAt)) continue;
      const source={
        id: `weather-${crypto.randomUUID()}`, title: `${city}出行预报`, url:forecast.provider?meteoUrl:weatherProviderUrl, queriedAt:time,
        kind:'weather' as const, state:'read' as const, engine:forecast.provider?'Open-Meteo':'高德 Web 服务', weatherForecast:forecast,
        excerpt:`覆盖日期 ${forecast.days.map(d=>d.date).join('、')}`, content:JSON.stringify(forecast),
      };
      current={...current,sources:[...current.sources,source]};
      await checkpoint(current);
    }
  }
  return current;
}
