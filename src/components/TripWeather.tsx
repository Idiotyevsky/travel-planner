import { useState } from 'react';
import type { SavedTrip } from '../core/types';
import { splitWeatherNotes, tripWeatherRows, weatherPreparation, weatherRowText, weatherPublishedAt } from '../core/weather-evidence';

export default function TripWeather({ trip, onRefresh }: { trip: SavedTrip; onRefresh?: () => Promise<void> }) {
  const [refreshing, setRefreshing] = useState(false);
  const rows = tripWeatherRows(trip);
  const guidance = weatherPreparation(rows);
  const { general, archived } = splitWeatherNotes(trip.plan.tips);
  const canRefresh = !!onRefresh && rows.some(row => row.status === 'missing' || row.status === 'expired');

  async function refresh() {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try { await onRefresh(); } finally { setRefreshing(false); }
  }

  return <>
    {!!rows.length && <details open className="packing-tips trip-weather">
      <summary>按出行日期查看天气</summary>
      <ul className="weather-days" aria-label="出行天气">{rows.map(row => <li key={`${row.date}:${row.city}`}>
        <div><strong>{row.date}{row.city && ` · ${row.city}`}</strong><span>{weatherRowText(row)}</span></div>
        {row.status === 'forecast' && <small>{weatherPublishedAt(row.issuedAt)}</small>}
      </li>)}</ul>
      {!!guidance.length && <ul className="weather-guidance">{guidance.map(tip => <li key={tip}>{tip}</li>)}</ul>}
      {canRefresh && <button type="button" className="text-button" disabled={refreshing} onClick={() => void refresh()}>{refreshing ? '正在更新天气…' : '补查出行天气'}</button>}
    </details>}
    {!!general.length && <details className="packing-tips"><summary>查看出行提示</summary>{general.map((item, index) => <p key={index}>{item}</p>)}</details>}
    {!!archived.length && <details className="packing-tips"><summary>查看原方案的天气备注</summary><p>早期规划记录，请以上方按日期核对的预报为准。</p>{archived.map((item, index) => <p key={index}>{item}</p>)}</details>}
  </>;
}
