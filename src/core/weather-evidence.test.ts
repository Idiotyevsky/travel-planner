import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { tripMarkdown } from './export';
import { parseSavedTrip } from './storage';
import { collectTripWeather } from './weather-task';
import { observedMeteo, weatherRowText, observedWeather, tripWeatherRows, weatherCityCode, weatherPreparation, weatherProviderUrl } from './weather-evidence';
import { applyScopedTripDocument, prepareScopedTripChange, type ScopedTripChange } from './scoped-trip-change';
import type { SavedTrip } from './types';

const time = '2027-04-01T02:00:00.000Z';
const casting = (date: string) => ({ date, dayweather: '小雨', nightweather: '阴', daytemp: '19', nighttemp: '9' });
const response = (city = '杭州市', code = '330100', dates = ['2027-04-01']) => ({ status: '1', forecasts: [{ city, adcode: code, reporttime: '2027-04-01 09:00:00', casts: dates.map(casting) }] });
const geocodes = (city: string, code: string) => ({ status: '1', geocodes: [{ city, province: '浙江省', adcode: code, level: '市' }] });

function sample() {
  const trip = demoTrip();
  Object.assign(trip.draft, { startDate: '2027-04-01', endDate: '2027-04-06', waypoints: ['苏州'] });
  Object.assign(trip.plan.days[0], { date: '2027-04-01', city: '杭州' });
  Object.assign(trip.plan.days[1], { date: '2027-04-02', city: '苏州/在途' });
  Object.assign(trip.plan.days[2], { date: '2027-04-06', city: '杭州' });
  return trip;
}

it('only accepts matched administrative scope, a current issue and genuine calendar dates', () => {
  expect(weatherCityCode(geocodes('杭州市', '330100'), '杭州')).toBe('330100');
  expect(weatherCityCode(geocodes('绍兴市', '330600'), '杭州')).toBeUndefined();
  expect(weatherCityCode({ status: '1', geocodes: [{ city: [], province: '上海市', adcode: '310000', level: '省' }] }, '上海')).toBe('310000');
  expect(observedWeather(response('苏州市', '330100'), '杭州', '330100', time)).toBeUndefined();
  expect(observedWeather(response('杭州市', '330102'), '杭州', '330100', time)).toBeUndefined();
  expect(observedWeather(response(), '杭州', '330100', '2027-03-31T01:00:00Z')).toBeUndefined();
  const dated = observedWeather(response('杭州市', '330100', ['2027-04-01', '2027-04-02', '2027-04-31', '2027-04-06']), '杭州', '330100', time);
  expect(dated?.days.map(day => day.date)).toEqual(['2027-04-01', '2027-04-02']);
});

it('uses a typed source only for the matching place and date, including after offline re-open and export', () => {
  vi.useFakeTimers();
  vi.setSystemTime(time);
  try {
    const trip = sample();
    trip.sources = [{ id: 'weather-hz', kind: 'weather', state: 'read', queriedAt: time, title: '杭州天气', url: weatherProviderUrl, excerpt: '', weatherForecast: observedWeather(response('杭州市', '330100', ['2027-04-01', '2027-04-02']), '杭州', '330100', time) }];
    trip.plan.tips = ['原先写的杭州天气为高温40℃。', '携带证件。'];
    const reopened = parseSavedTrip(JSON.parse(JSON.stringify(trip)));
    const rows = tripWeatherRows(reopened);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: '2027-04-01', city: '杭州', sourceId: 'weather-hz', status: 'forecast' }),
      { date: '2027-04-02', city: '苏州', status: 'missing' },
      { date: '2027-04-06', city: '杭州', status: 'missing' },
    ]));
    expect(weatherPreparation(rows)).toEqual(expect.arrayContaining([expect.stringContaining('雨具'), expect.stringContaining('外层')]));
    const text = tripMarkdown(reopened);
    expect(text).toContain('2027-04-01 · 杭州 · 白天 小雨 19℃');
    expect(text).toContain('2027-04-02 · 苏州 · 暂无适用预报');
    expect(text.slice(text.indexOf('## 出行天气'), text.indexOf('## 出行提示'))).not.toContain('40℃');
    expect(text).toContain('### 原方案的天气备注');
    expect(tripWeatherRows(reopened, Date.parse('2027-04-01T13:01:00Z'))[0].status).toBe('expired');
    const changed = structuredClone(reopened);
    changed.plan.days[0].city = '苏州';
    expect(tripWeatherRows(changed)[0]).toEqual({ date: '2027-04-01', city: '苏州', status: 'missing' });
  } finally { vi.useRealTimers(); }
});

it('collection persists successful city evidence, respects the shared allowance and only appends within weather scope', async () => {
  const trip = sample();
  trip.sources = [];
  let allowance = 2;
  const request = vi.fn(async (operation: string) => {
    allowance--;
    return operation === 'amap_geocode' ? geocodes('杭州市', '330100') : response();
  });
  const session = { request, observationTime: () => time, availableServices: () => allowance };
  const checkpoints: SavedTrip[] = [];
  const result = await collectTripWeather(trip, session, new AbortController().signal, async value => { checkpoints.push(value); }, () => {}, Date.parse(time));
  expect(request.mock.calls).toHaveLength(2);
  expect(checkpoints).toHaveLength(1);
  expect(result.plan).toEqual(trip.plan);
  const command = prepareScopedTripChange(trip, result, { kind: 'weather' }, 'weather-qa');
  expect(command.edits.map(edit => edit.path)).toEqual([['sources', 0]]);
  const stored = applyScopedTripDocument(trip as unknown as Record<string, unknown>, command);
  const invalid: ScopedTripChange = { ...command, edits: [{ path: ['plan', 'tips'], value: ['越界'] }] };
  expect(() => applyScopedTripDocument(stored, invalid)).toThrow(/超出/);
  expect(() => applyScopedTripDocument(stored, command)).toThrow(/超出/);
});


const point={latitude:30.27,longitude:120.15};
const located={status:'1',geocodes:[{...geocodes('杭州市','330100').geocodes[0],location:'120.15,30.27'}]};
const extended={
  ...point,utc_offset_seconds:28800,daily_units:{temperature_2m_max:'°C',temperature_2m_min:'°C'},
  daily:{
    time:Array.from({length:16},(_,i)=>`2027-04-${String(i+1).padStart(2,'0')}`),
    temperature_2m_min:Array(16).fill(7.9),temperature_2m_max:Array(16).fill(20.8),
    weather_code:Array(16).fill(2),precipitation_probability_max:Array(16).fill(57),
  },
};
const fakeSession=(fail='')=>({
  observationTime:()=>time,availableServices:()=>10,
  request:vi.fn(async(op:string)=>{
    if(op===fail)throw Error('offline');
    return op==='amap_geocode'?located:op==='amap_weather'?response():extended;
  }),
});
const collect=(trip:SavedTrip,session:ReturnType<typeof fakeSession>)=>collectTripWeather(trip,session,new AbortController().signal,async()=>{},()=>{},Date.parse(time));

it('merges dates across providers and keeps source identity through scoped persistence and reopen',async()=>{
  const trip=sample();
  trip.sources=[];
  const result=await collect(trip,fakeSession());
  expect(result.sources).toHaveLength(2);
  const change=prepareScopedTripChange(trip,result,{kind:'weather'},'weather-multi');
  const stored=applyScopedTripDocument(trip as unknown as Record<string, unknown>,change);
  const rows=tripWeatherRows(parseSavedTrip(JSON.parse(JSON.stringify(stored))), Date.parse(time));
  expect(weatherRowText(rows[0])).toContain('白天 小雨');
  expect(weatherRowText(rows[5])).toContain('多云 8～21℃ · 最高降水概率 57%');
  expect(rows[1].status).toBe('missing');
});

it('covers day 16 as trend, day 17 gives a concrete lookup date and skips unnecessary queries',async()=>{
  const trip=sample();
  trip.sources=[];
  Object.assign(trip.draft,{startDate:'2027-04-16',endDate:'2027-04-17'});
  trip.plan.days.slice(0,2).forEach((day,i)=>Object.assign(day,{city:'杭州',date:'2027-04-'+(16+i)}));
  const session=fakeSession();
  const rows=tripWeatherRows(await collect(trip,session),Date.parse(time));
  expect(session.request.mock.calls.map(([op])=>op)).toEqual(['amap_geocode','open_meteo']);
  expect(weatherRowText(rows[0])).toContain('趋势参考');
  expect(weatherRowText(rows[1])).toContain('2027-04-02');
});

it('keeps the usable provider if either forecast endpoint fails',async()=>{
  for(const failed of ['amap_weather','open_meteo']){
    const trip=sample();trip.sources=[];
    const rows=tripWeatherRows(await collect(trip,fakeSession(failed)),Date.parse(time));
    expect(rows[0].status).toBe('forecast');
    expect(rows[5].status).toBe(failed==='amap_weather'?'forecast':'missing');
  }
});

it('does not coerce absent temperatures to zero, invent a date, or accept a distant grid cell',()=>{
  const data=structuredClone(extended);
  data.daily.temperature_2m_max[1]=null;
  data.daily.time[15]='2027-04-17';
  expect(observedMeteo(data,'杭州','330100',point,time)?.days).toHaveLength(14);
  expect(observedMeteo(data,'杭州','330100',{...point,latitude:40},time)).toBeUndefined();
});
