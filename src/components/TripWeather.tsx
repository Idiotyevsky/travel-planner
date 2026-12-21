import { useEffect, useState } from 'react';
import type { SavedTrip } from '../core/types';
import { splitWeatherNotes, tripWeatherRows, weatherPreparation, weatherPublishedAt, type TripWeatherRow } from '../core/weather-evidence';

function conciseRowText(row: TripWeatherRow) {
  if (row.status === 'forecast') {
    const d = row.day;
    const cond = row.provider || d.day === d.night ? d.day : `${d.day}转${d.night}`;
    const rain = d.rainChance !== undefined && d.rainChance >= 30 ? ` · 降水 ${d.rainChance}%` : '';
    const trend = row.trend ? ' · 远期趋势' : '';
    return `${cond} ${d.nightTemp}–${d.dayTemp}°C${rain}${trend}`;
  }
  return { past: '日期已过', far: '临近可查', unknown_city: '地点待定', missing: '暂无预报', expired: '预报待更新' }[row.status];
}

export default function TripWeather({ trip, onRefresh }: { trip: SavedTrip; onRefresh?: () => Promise<void> }) {
  const [refreshing, setRefreshing] = useState(false);
  const [now,setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 60_000);
    window.addEventListener('focus',update);
    return () => { window.clearInterval(timer); window.removeEventListener('focus',update); };
  },[trip]);
  const rows = tripWeatherRows(trip,now);
  const guidance = weatherPreparation(rows).filter(tip => !/仅供参考/.test(tip));
  const { general, archived } = splitWeatherNotes(trip.plan.tips);
  const canRefresh = !!onRefresh && rows.some(row => row.status === 'missing' || row.status === 'expired');

  async function refresh() {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try { await onRefresh(); } finally { setRefreshing(false); }
  }

  return <>
    {!!rows.length && <details open className="packing-tips trip-weather">
      <summary>出行天气</summary>
      <ul className="weather-days" aria-label="出行天气">{rows.map(row => <li key={`${row.date}:${row.city}`}>
        <div><strong>{row.date}{row.city && ` · ${row.city}`}</strong><span>{conciseRowText(row)}</span></div>
        {row.status === 'forecast' && <small>{weatherPublishedAt(row.issuedAt, row.provider)}</small>}
      </li>)}</ul>
      {!!guidance.length && <ul className="weather-guidance">{guidance.map(tip => <li key={tip}>{tip}</li>)}</ul>}
      {canRefresh && <button type="button" className="text-button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? '正在更新天气…' : '补查出行天气'}</button>}
    </details>}
    {!!general.length && <details className="packing-tips"><summary>查看出行提示</summary>{general.map((item, index) => <p key={index}>{item}</p>)}</details>}
    {!!archived.length && <details className="packing-tips"><summary>早期天气备注</summary>{archived.map((item, index) => <p key={index}>{item}</p>)}</details>}
  </>;
}
