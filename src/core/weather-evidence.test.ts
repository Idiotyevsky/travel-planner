import { expect, it, vi } from 'vitest';
import { demoTrip } from './demo';
import { tripMarkdown } from './export';
import { parseSavedTrip } from './storage';
import { collectTripWeather } from './weather-task';
import { observedWeather, tripWeatherRows, weatherCityCode, weatherPreparation, weatherProviderUrl } from './weather-evidence';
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
      { date: '2027-04-06', city: '杭州', status: 'far' },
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
