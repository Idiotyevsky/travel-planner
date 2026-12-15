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
export const weatherProviderUrl = 'https://lbs.amap.com/api/webservice/guide/api-advanced/weatherinfo';
const adcode = z.string().regex(/^\d{6}$/);
const calendarDate = z.string().refine(date => Number.isFinite(dateNumber(date)));
const condition = z.string().trim().min(1).max(20).regex(/^[\p{Script=Han}0-9～到\/]+$/u).refine(value => !/未知|暂无|未报/.test(value));
const degrees = z.number().int().min(-90).max(65);
const dailyForecastSchema = z.object({ date: calendarDate, day: condition, night: condition, dayTemp: degrees, nightTemp: degrees });

export const weatherForecastSchema = z.object({
  city: z.string().trim().min(2).max(100), adcode, issuedAt: z.string().datetime({ offset: true }), days: z.array(dailyForecastSchema).min(1).max(4),
}).refine(forecast => new Set(forecast.days.map(day => day.date)).size === forecast.days.length);
export type WeatherForecast = z.infer<typeof weatherForecastSchema>;

const providerDaily = z.object({ date: calendarDate, dayweather: condition, nightweather: condition, daytemp: z.string().regex(/^-?\d{1,2}$/), nighttemp: z.string().regex(/^-?\d{1,2}$/) });
const providerForecast = z.object({ status: z.literal('1'), forecasts: z.array(z.object({ city: z.string(), adcode, reporttime: z.string(), casts: z.array(z.unknown()).max(4) })).length(1) });
const geocode = z.object({ city: z.union([z.string(), z.array(z.never()).length(0)]), province: z.string(), adcode, level: z.string() });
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
  { status: 'forecast'; day: WeatherForecast['days'][number]; issuedAt: string; sourceId: string }
  | { status: 'past' | 'far' | 'unknown_city' | 'missing' | 'expired' }
);

export function tripWeatherRows(trip: Pick<SavedTrip, 'sources' | 'draft' | 'plan'>, now = Date.now()): TripWeatherRow[] {
  return tripWeatherTargets(trip).map((target): TripWeatherRow => {
    const lead = weatherLeadDays(target.date, now);
    if (lead < 0) return { ...target, status: 'past' };
    if (!target.city) return { ...target, status: 'unknown_city' };
    if (lead > maximumAhead) return { ...target, status: 'far' };
    const candidates = trip.sources.flatMap((source: Source) => {
      const forecast = source.weatherForecast;
      if (source.kind !== 'weather' || source.state !== 'read' || !forecast || weatherCityKey(forecast.city) !== weatherCityKey(target.city)) return [];
      return [{ forecast, source, issue: Date.parse(forecast.issuedAt), observed: Date.parse(source.queriedAt) }];
    }).filter(({ issue, observed }) => Number.isFinite(issue) && issue <= observed && observed <= now)
      .sort((a, b) => b.issue - a.issue || b.observed - a.observed);
    const latest = candidates[0];
    if (!latest) return { ...target, status: 'missing' };
    const day = latest.forecast.days.find(day => day.date === target.date);
    if (!day) return { ...target, status: 'missing' };
    if (now - latest.issue >= forecastFreshness) return { ...target, status: 'expired' };
    return { ...target, status: 'forecast', day, issuedAt: latest.forecast.issuedAt, sourceId: latest.source.id };
  });
}

export function weatherRowText(row: TripWeatherRow) {
  if (row.status === 'forecast') return `白天 ${row.day.day} ${row.day.dayTemp}℃，夜间 ${row.day.night} ${row.day.nightTemp}℃`;
  return { past: '行程日期已过', far: '日期超出短期预报范围', unknown_city: '当天地点待确定', missing: '暂无适用预报', expired: '已存预报过时' }[row.status];
}

const publicationDisplay = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export const weatherPublishedAt = (iso: string) => `高德预报发布于 ${publicationDisplay.format(new Date(iso))}`;

export function weatherPreparation(rows: TripWeatherRow[]) {
  const forecast = rows.flatMap(row => row.status === 'forecast' ? [row.day] : []);
  const tips: string[] = [];
  if (forecast.some(day => /雨/.test(day.day + day.night))) tips.push('备雨具，为露天安排留出调整余地。');
  if (forecast.some(day => Math.min(day.dayTemp, day.nightTemp) <= 10 || Math.abs(day.dayTemp - day.nightTemp) >= 8)) tips.push('备一件可增减的外层，方便早晚出行。');
  if (forecast.some(day => day.dayTemp >= 32)) tips.push('带水和遮阳用品，给高温时段留出休息时间。');
  if (rows.some(row => row.status !== 'forecast' && row.status !== 'past')) tips.push('未有适用预报的日期可先准备好穿脱的衣物，临行再按当地天气增减。');
  return tips;
}

export function splitWeatherNotes(tips: string[]) {
  const actualWeather = /天气|气温|温度|摄氏|℃|°\s*C|降雨|降雪|晴转|阴转|雷阵雨|小雨|中雨|大雨|暴雨|雨夹雪|下雪|冷空气|风力/;
  return { general: tips.filter(tip => !actualWeather.test(tip)), archived: tips.filter(tip => actualWeather.test(tip)) };
}
