import { transportModeLabels } from '../core/transport-mode';
import { flightDepartureTimes, flightProcedures } from '../core/flight-procedures';
import { flightDisplayClocks } from '../core/flight-clock';
import { flightTransferText } from '../core/flight-connection';
import { transportServiceLabel, transportTimetable } from '../core/transport-service';
import type { Source, TravelPlan } from '../core/types';

export default function TransportServiceDetails({ option, sources, openSource }: {
  option: TravelPlan['bookings'][number]['options'][number]; sources: Source[]; openSource: (url: string) => void;
}) {
  const timetable = transportTimetable(sources, option);
  if (!option.transportService) return null;
  if (!timetable) return <p>班次时刻待查。</p>;
  const { service, source, fresh, conflicted } = timetable;
  const { departure, arrival } = service;
  const clocks = flightDisplayClocks(service);
  const procedures = service.mode === 'air' && !conflicted && flightProcedures(sources, option, service);
  const windows = procedures && !('gap' in procedures) ? flightDepartureTimes(service, procedures) : undefined;
  return <div className="drawer-section">
    <h4>{service.segments ? '联程航班' : transportModeLabels[service.mode]} · {transportServiceLabel(service)}</h4>
    <dl className="drawer-facts">
      <div><dt>出发</dt><dd>{departure.date} {departure.time}{clocks && `（${clocks.departure}）`} · {departure.station}</dd></div>
      <div><dt>到达</dt><dd>{arrival.date} {arrival.time}{clocks && `（${clocks.arrival}）`} · {arrival.station}</dd></div>
      {clocks && <div><dt>{service.segments ? '全程用时（含中转）' : '计划飞行用时'}</dt><dd>{clocks.duration} 分钟</dd></div>}
      {!service.segments && <div><dt>运营方</dt><dd>{service.operator || '—'}</dd></div>}
      <div><dt>票种</dt><dd>{service.fareClass}</dd></div>
      {windows && <><div><dt>建议到达航站楼</dt><dd>{windows.arrivalBy} 前</dd></div><div><dt>机场柜台值机截止</dt><dd>{windows.checkInBy}</dd></div><div><dt>登机截止</dt><dd>{windows.boardBy}</dd></div></>}
    </dl>
    {service.segments && <section aria-label="联程分段">
      <ol>{service.segments.map(leg => <li key={leg.serviceId}><strong>{leg.serviceId} · {leg.operator}</strong>
        <p>{leg.departure.date} {leg.departure.time} {leg.departure.station} → {leg.arrival.date} {leg.arrival.time} {leg.arrival.station}（两端当地时间）</p>
      </li>)}</ol>
      {procedures && !('gap' in procedures) && procedures.transfer && <p>{flightTransferText(procedures.transfer)}</p>}
    </section>}
    {!fresh && <p>{conflicted ? '时区信息有差异，请留意当地时间。' : '出发前建议再看一眼最新时刻。'}</p>}
    {procedures && ('gap' in procedures ? <p>{procedures.gap}。</p> : <details><summary>{service.segments ? '查看值机、登机与中转依据' : '查看值机与登机依据'}</summary>
      {procedures.evidence.map(({ source, quote }) => <div key={`${source.id}:${quote}`}><blockquote>{quote}</blockquote><button className="text-button" onClick={() => openSource(source.url)}>{source.title || '查看规则来源'}</button></div>)}
    </details>)}
    <details><summary>班次来源</summary><blockquote>{service.quote}</blockquote><p>读取于 {new Date(source.queriedAt).toLocaleString('zh-CN', { hour12: false })}</p><button className="text-button" onClick={() => openSource(source.url)}>{source.title || '查看班次来源'}</button></details>
  </div>;
}
