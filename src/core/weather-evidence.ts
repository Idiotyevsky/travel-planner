import { z } from 'zod';
import { dateNumber } from './dates';
import { contextCities } from './location-names';
import { usableDay } from './planning-context';
import type { SavedTrip, Source } from './types';
import { tripDates } from './validation';

const dayMs = 86_400_000;
const chinaOffset = 8 * 3_600_000;
const forecastFreshness = 12 * 3_600_000;
const maximumAhead = 3;
export const meteoUrl = 'https://open-meteo.com/';
export const extendedAhead = 15;
export const weatherProviderUrl = 'https://lbs.amap.com/api/webservice/guide/api-advanced/weatherinfo';
const adcode = z.string().regex(/^\d{6}$/);
const calendarDate = z.string().refine(date => Number.isFinite(dateNumber(date)));
const condition = z.string().trim().min(1).max(20).regex(/^[\p{Script=Han}0-9～到\/]+$/u).refine(value => !/未知|暂无|未报/.test(value));
const degrees = z.number().int().min(-90).max(65);
const dailyForecastSchema = z.object({ date: calendarDate, day: condition, night: condition, dayTemp: degrees, nightTemp: degrees, rainChance: z.number().int().min(0).max(100).optional() });

export const weatherForecastSchema = z.object({
  city: z.string().trim().min(2).max(100), adcode, issuedAt: z.string().datetime({ offset: true }), provider: z.literal('open_meteo').optional(), days: z.array(dailyForecastSchema).min(1).max(16),
}).refine(forecast => !!forecast.provider || forecast.days.length <= 4).refine(forecast => new Set(forecast.days.map(day => day.date)).size === forecast.days.length);
export type WeatherForecast = z.infer<typeof weatherForecastSchema>;

const providerDaily = z.object({ date: calendarDate, dayweather: condition, nightweather: condition, daytemp: z.string().regex(/^-?\d{1,2}$/), nighttemp: z.string().regex(/^-?\d{1,2}$/) });
const providerForecast = z.object({ status: z.literal('1'), forecasts: z.array(z.object({ city: z.string(), adcode, reporttime: z.string(), casts: z.array(z.unknown()).max(4) })).length(1) });
const geocode = z.object({ city: z.union([z.string(), z.array(z.never()).length(0)]), province: z.string(), adcode, location: z.unknown().optional(), level: z.string() });
const geocodes = z.object({ status: z.literal('1'), geocodes: z.array(geocode) });

export const weatherCityKey = (value: string) => value.trim().replace(/(?:市|特别行政区)$/, '');
const municipalities = new Set(['北京', '上海', '天津', '重庆']);

export function weatherCityCode(value: unknown, city: string) {
  const parsed = geocodes.safeParse(value);
  if (!parsed.success) return;
  const expected = weatherCityKey(city);
  const codes = new Set(parsed.data.geocodes.flatMap(match => {
    const municipality = municipalities.has(expected) && weatherCityKey(match.province) === expected;
    const cityMatch = typeof match.city === 'string' && weatherCityKey(match.city) === expected;
    return (match.level === '市' && (cityMatch || municipality) || match.level === '省' && municipality) ? [match.adcode] : [];
  }));
  return codes.size === 1 ? [...codes][0] : undefined;
}

export function weatherPoint(value: unknown, city: string, code: string) {
  const parsed = geocodes.safeParse(value);
  if (!parsed.success || weatherCityCode(value, city) !== code) return;
  const locations = new Set(parsed.data.geocodes.filter(g => g.adcode === code).map(g => g.location));
  const [point] = locations;
  if (locations.size !== 1 || typeof point !== 'string' || !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(point)) return;
  const [longitude, latitude] = point.split(',').map(v => Number(Number(v).toFixed(2)));
  if (longitude >= 73 && longitude <= 136 && latitude >= 3 && latitude <= 54) return {latitude, longitude};
}

const codes: Record<number,string> = {
  0:'晴',1:'晴间多云',2:'多云',3:'阴',45:'雾',48:'冻雾',51:'毛毛雨',53:'毛毛雨',55:'毛毛雨',
  56:'冻雨',57:'冻雨',61:'小雨',63:'中雨',65:'大雨',66:'冻雨',67:'冻雨',71:'小雪',73:'中雪',75:'大雪',
  77:'雪粒',80:'阵雨',81:'阵雨',82:'强阵雨',85:'阵雪',86:'强阵雪',95:'雷暴',96:'雷暴伴冰雹',99:'雷暴伴冰雹',
};
const measurements = z.array(z.unknown()).max(16);
const meteoResponse = z.object({
  latitude:z.number(), longitude:z.number(), utc_offset_seconds:z.literal(28800),
  daily_units:z.object({temperature_2m_max:z.literal('°C'), temperature_2m_min:z.literal('°C')}),
  daily:z.object({time:measurements, weather_code:measurements, temperature_2m_max:measurements, temperature_2m_min:measurements, precipitation_probability_max:measurements.optional()}),
});

// Open-Meteo reports daily extremes and a representative condition, without a publication timestamp.
export function observedMeteo(value: unknown, city: string, code: string, point: {latitude:number;longitude:number}, observation:string): WeatherForecast | undefined {
  const result = meteoResponse.safeParse(value);
  if (!result.success || !Number.isFinite(Date.parse(observation))) return;
  const {daily,latitude,longitude} = result.data;
  if (Math.abs(latitude-point.latitude)>0.5 || Math.abs(longitude-point.longitude)>0.5) return;
  if ([daily.weather_code,daily.temperature_2m_max,daily.temperature_2m_min].some(series=>series.length!==daily.time.length)) return;
  const days = daily.time.flatMap((date,i)=>{
    const hi=daily.temperature_2m_max[i], lo=daily.temperature_2m_min[i], w=daily.weather_code[i], rain=daily.precipitation_probability_max?.[i];
    if (typeof date!=='string' || !calendarDate.safeParse(date).success || typeof hi!=='number' || typeof lo!=='number' || lo>hi || typeof w!=='number' || !codes[w]) return [];
    const lead=weatherLeadDays(date,Date.parse(observation));
    if (lead<0 || lead>extendedAhead) return [];
    const row=dailyForecastSchema.safeParse({date,day:codes[w],night:codes[w],dayTemp:Math.round(hi),nightTemp:Math.round(lo),
      ...(typeof rain==='number' && rain>=0 && rain<=100 && daily.precipitation_probability_max?.length===daily.time.length ? {rainChance:Math.round(rain)} : {})});
    return row.success ? [row.data] : [];
  });
  const forecast=weatherForecastSchema.safeParse({city,adcode:code,provider:'open_meteo',issuedAt:observation,days});
  return forecast.success ? forecast.data : undefined;
}

export function weatherLeadDays(date: string, now: number) {
  const today = Math.floor((now + chinaOffset) / dayMs) * dayMs;
  return (dateNumber(date) - today) / dayMs;
}

function publicationTime(report: string) {
  const parts = /^(\d{4}-\d{2}-\d{2}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/.exec(report);
  return parts && Number.isFinite(dateNumber(parts[1])) ? Date.parse(`${parts[1]}T${parts[2]}+08:00`) : NaN;
}

export function observedWeather(value: unknown, city: string, code: string, observation: string): WeatherForecast | undefined {
  const parsed = providerForecast.safeParse(value);
  if (!parsed.success) return;
  const [forecast] = parsed.data.forecasts;
  if (forecast.adcode !== code || weatherCityKey(forecast.city) !== weatherCityKey(city)) return;
  const issue = publicationTime(forecast.reporttime), observed = Date.parse(observation);
  if (!Number.isFinite(issue) || !Number.isFinite(observed) || issue > observed || observed - issue >= forecastFreshness) return;
  const days = forecast.casts.flatMap(raw => {
    const cast = providerDaily.safeParse(raw);
    if (!cast.success) return [];
    const { date, dayweather, nightweather, daytemp, nighttemp } = cast.data;
    const lead = weatherLeadDays(date, issue);
    if (lead < 0 || lead > maximumAhead) return [];
    return [{ date, day: dayweather, night: nightweather, dayTemp: Number(daytemp), nightTemp: Number(nighttemp) }];
  });
  const result = weatherForecastSchema.safeParse({ city: forecast.city, adcode: code, issuedAt: new Date(issue).toISOString(), days });
  return result.success ? result.data : undefined;
}

export function tripWeatherTargets({ draft, plan }: Pick<SavedTrip, 'draft' | 'plan'>) {
  const singleCity = new Set([...(draft.waypoints || []), draft.destination].map(weatherCityKey)).size === 1 ? draft.destination : '';
  const days = new Map(plan.days.filter(usableDay).map(day => [day.date, day]));
  return tripDates(draft).flatMap(date => {
    const city = days.get(date)?.city?.trim() || (days.has(date) ? singleCity : '');
    const places = new Map(contextCities(city).filter(name => !/待定|未知|待核/.test(name)).map(city => [weatherCityKey(city), city]));
    return places.size ? [...places.values()].map(city => ({ date, city })) : [{ date, city: '' }];
  });
}

export type TripWeatherRow = { date: string; city: string } & (
  { status: 'forecast'; day: WeatherForecast['days'][number]; issuedAt: string; sourceId: string; provider?: 'open_meteo'; trend?: boolean }
  | { status: 'past' | 'far' | 'unknown_city' | 'missing' | 'expired' }
);

export function tripWeatherRows(trip: Pick<SavedTrip, 'sources' | 'draft' | 'plan'>, now = Date.now()): TripWeatherRow[] {
  return tripWeatherTargets(trip).map((target): TripWeatherRow => {
    const lead = weatherLeadDays(target.date, now);
    if (lead < 0) return { ...target, status: 'past' };
    if (!target.city) return { ...target, status: 'unknown_city' };
    if (lead > extendedAhead) return { ...target, status: 'far' };
    const candidates = trip.sources.flatMap((source: Source) => {
      const forecast = source.weatherForecast;
      if (source.kind !== 'weather' || source.state !== 'read' || !forecast || weatherCityKey(forecast.city) !== weatherCityKey(target.city)) return [];
      if (!forecast.days.some(d => d.date===target.date)) return [];
      return [{ forecast, source, issue: Date.parse(forecast.issuedAt), observed: Date.parse(source.queriedAt) }];
    }).filter(({ issue, observed }) => Number.isFinite(issue) && issue <= observed && observed <= now)
      .sort((a,b) => Number(now-a.issue>=forecastFreshness)-Number(now-b.issue>=forecastFreshness)
        || Number(!!a.forecast.provider)-Number(!!b.forecast.provider) || b.issue-a.issue || b.observed-a.observed);
    const latest = candidates[0];
    if (!latest) return { ...target, status: 'missing' };
    const day = latest.forecast.days.find(day => day.date === target.date);
    if (!day) return { ...target, status: 'missing' };
    if (now - latest.issue >= forecastFreshness) return { ...target, status: 'expired' };
    return { ...target, status: 'forecast', day, issuedAt: latest.forecast.issuedAt, sourceId: latest.source.id, ...(latest.forecast.provider ? {provider:latest.forecast.provider, trend:weatherLeadDays(target.date,latest.issue)>=7} : {}) };
  });
}

export function weatherRowText(row: TripWeatherRow) {
  if (row.status==='forecast' && row.provider) {
    const d=row.day;
    return `${row.trend?'趋势参考 · ':''}${d.day} ${d.nightTemp}～${d.dayTemp}℃${d.rainChance===undefined?'':` · 最高降水概率 ${d.rainChance}%`}`;
  }
  if (row.status === 'forecast') return `白天 ${row.day.day} ${row.day.dayTemp}℃，夜间 ${row.day.night} ${row.day.nightTemp}℃`;
  return { past: '行程日期已过', far: `从 ${new Date(dateNumber(row.date)-extendedAhead*dayMs).toISOString().slice(0,10)} 起可补查`, unknown_city: '当天地点待确定', missing: '暂无适用预报', expired: '已存预报过时' }[row.status];
}

const publicationDisplay = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export const weatherPublishedAt = (iso: string, provider?:string) => `${provider ? 'Open-Meteo 查询于' : '高德预报发布于'} ${publicationDisplay.format(new Date(iso))}`;

export function weatherPreparation(rows: TripWeatherRow[]) {
  const forecast = rows.flatMap(row => row.status === 'forecast' ? [row.day] : []);
  const tips: string[] = [];
  if (rows.some(r=>r.status==='forecast' && r.trend)) tips.push('第 8 天起仅供参考，出发前请再核对天气。');
  if (forecast.some(day => (day.rainChance??0)>=50 || /雨|雷暴/.test(day.day + day.night))) tips.push('备雨具，为露天安排留出调整余地。');
  if (forecast.some(day => Math.min(day.dayTemp, day.nightTemp) <= 10 || Math.abs(day.dayTemp - day.nightTemp) >= 8)) tips.push('备一件可增减的外层，方便早晚出行。');
  if (forecast.some(day => day.dayTemp >= 32)) tips.push('带水和遮阳用品，给高温时段留出休息时间。');
  if (rows.some(row => row.status !== 'forecast' && row.status !== 'past')) tips.push('未有适用预报的日期可先准备好穿脱的衣物，临行再按当地天气增减。');
  return tips;
}

export function splitWeatherNotes(tips: string[]) {
  const actualWeather = /天气|气温|温度|摄氏|℃|°\s*C|降雨|降雪|晴转|阴转|雷阵雨|小雨|中雨|大雨|暴雨|雨夹雪|下雪|冷空气|风力/;
  return { general: tips.filter(tip => !actualWeather.test(tip)), archived: tips.filter(tip => actualWeather.test(tip)) };
}
