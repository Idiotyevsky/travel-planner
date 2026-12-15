import { z } from 'zod';
import { request } from '../platform/bridge';
import { observedWeather, weatherCityCode } from './weather-evidence';

const location = z.object({
  status: z.literal('1'),
  geocodes: z
    .array(
      z.object({
        location: z.string().regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/),
        formatted_address: z.string().min(1),
      }),
    )
    .length(1),
});
const route = z.object({
  route: z.object({
    paths: z
      .array(
        z.object({
          distance: z.coerce.number().positive(),
          duration: z.coerce.number().positive(),
        }),
      )
      .nonempty(),
  }),
});

export async function lookupCity(city: string, origin: string, topic: '近期预报' | '驾车', signal: AbortSignal) {
  const locate = (name: string) => request('amap_geocode', { address: name, city: name }, signal);
  const destination = await locate(city);
  if (topic === '近期预报') {
    const code = weatherCityCode(destination, city);
    if (!code) throw Error('城市不明确');
    const result = await request('amap_weather', { city: code }, signal);
    const forecast = observedWeather(result, city, code, new Date().toISOString());
    if (!forecast) throw Error('预报不可用');
    return (
      '高德 · ' +
      city +
      '近期预报\n' +
      forecast.days
        .map(
          (day) =>
            day.date.slice(5) +
            '　' +
            day.day +
            ' / ' +
            day.night +
            '　' +
            day.dayTemp +
            '° / ' +
            day.nightTemp +
            '°',
        )
        .join('\n')
    );
  }
  const to = location.parse(destination).geocodes[0];
  const from = location.parse(await locate(origin)).geocodes[0];
  const value = await request('amap_route', { origin: from.location, destination: to.location }, signal);
  const path = route.parse(value).route.paths[0];
  const minutes = Math.ceil(path.duration / 60);
  return (
    '高德 · ' +
    from.formatted_address +
    ' → ' +
    to.formatted_address +
    '\n驾车约 ' +
    (path.distance / 1000).toFixed(1) +
    ' 公里，' +
    (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' : '') +
    (minutes % 60) +
    ' 分钟。仅供路线参考。'
  );
}
