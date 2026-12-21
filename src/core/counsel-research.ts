import { z } from 'zod';
import { request } from '../platform/bridge';
import { queryWeather } from './weather-task';
import { weatherLeadDays, weatherRowText } from './weather-evidence';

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
  if (topic === '近期预报') {
    const reports=await queryWeather(city,{
      request:(operation,payload,signal)=>request(operation,payload,signal),
      observationTime:()=>new Date().toISOString(), availableServices:()=>3,
    },signal);
    const lines=new Map<string,string>();
    for(const {forecast} of reports) {
      for(const day of forecast.days) {
        const lead=weatherLeadDays(day.date,Date.now());
        if(lines.has(day.date) || lead<0) continue;
        const summary=weatherRowText({city,date:day.date,status:'forecast',day,sourceId:'',issuedAt:forecast.issuedAt,provider:forecast.provider,trend:lead>=7});
        lines.set(day.date,`${day.date} · ${summary} · ${forecast.provider?'Open-Meteo':'高德'}`);
      }
    }
    if(!lines.size) throw Error('预报不可用');
    return [city+' · 出行天气（仅限所列日期）', ...[...lines.values()].sort()].join('\n');
  }
  const destination = await locate(city);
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
