import { ArrowRight, Check, CircleAlert } from 'lucide-react';
import { proposalBase, proposalImpact } from '../core/adjustment-proposal';
import { localScheduleConnections } from '../core/local-schedule';
import { flightDisplayClocks } from '../core/flight-clock';
import { flightTransferText } from '../core/flight-connection';
import { flightSegmentText, transportServiceLabel } from '../core/transport-service';
import { transportSelectionComparison } from '../core/transport-schedule-solver';
import { ticketSelectionComparison } from '../core/ticket-selection';
import type { PlanningRun } from '../core/planning-run';
import type { SavedTrip, TravelPlan } from '../core/types';
import DetailDrawer from './DetailDrawer';
import { money } from './format';

function price(value: ReturnType<typeof proposalImpact>['beforeBudget']) {
  return value.hasKnownAmount ? `${value.unknownCosts ? '已知小计 ' : ''}${money(value.amount)}` : '费用待估算';
}

function DaySlots({ day }: { day?: TravelPlan['days'][number] }) {
  if (!day) return <p>无这一天的安排</p>;
  return <ul>{day.items.map((item, index) => <li key={index}><time>{item.start}–{item.end}</time> · {item.title}{item.location && item.location !== item.title ? ` · ${item.location}` : ''}</li>)}</ul>;
}
function timingText(timing: ReturnType<typeof localScheduleConnections>[number]['after']) {
  if (!timing) return '无此段';
  if (timing.available === undefined) return '接驳时窗待核';
  return timing.required === undefined ? `预留 ${timing.available} 分钟，用时待核`
    : `用时约 ${timing.required} 分钟，预留 ${timing.available} 分钟，余量 ${timing.available - timing.required} 分钟`;
}

export default function AdjustmentProposal({ run, current, busy, error, onConfirm, onDiscard, onRecheck, onClose }: {
  run: PlanningRun;
  current?: SavedTrip;
  busy: boolean;
  error?: string;
  onConfirm: () => void;
  onDiscard: () => void;
  onRecheck: () => void;
  onClose: () => void;
}) {
  const { result, previous, submission } = run;
  if (!result || !submission) return null;
  const approved = submission.review === 'approved';
  const status = approved ? undefined : proposalBase(run, current);
  const against = current || previous;
  const impact = against && proposalImpact(against, result);
  const oldTicket = run.ticketSelection && previous && ticketSelectionComparison(previous, run.ticketSelection.bookingId);
  const newTicket = run.ticketSelection && ticketSelectionComparison(result, run.ticketSelection.bookingId);
  const connectionDates = run.localSchedule ? [run.localSchedule.date, run.localSchedule.targetDate ?? run.localSchedule.date] :
    oldTicket && newTicket ? [oldTicket.date, newTicket.date] : [];
  const connections = previous ? localScheduleConnections(previous, result, connectionDates) : [];
  const local = !!(run.localSchedule || run.transportSelection || run.ticketSelection);
  const from = run.transportSelection && previous && transportSelectionComparison(previous, run.transportSelection.bookingId);
  const to = run.transportSelection && transportSelectionComparison(result, run.transportSelection.bookingId);
  const clocks = to && flightDisplayClocks(to.service);
  const previousChecks = new Set(local ? previous?.checks.map(check => check.message) : []);
  const issues = local ? [...new Set([...result.lastAdjustment?.issues || [],
    ...result.checks.filter(check => check.severity !== 'info' && !previousChecks.has(check.message)).map(check => check.message)])] : impact?.issues || [];
  const request = run.mode === 'hotel_review' ? result.plan.hotelDecision?.reason : result.lastAdjustment?.instruction || (typeof run.input === 'string' ? run.input : run.input?.instruction);
  const title = run.mode === 'hotel_review' ? '住宿比较建议' : result.lastAdjustment?.title || '行程调整';
  return <DetailDrawer title={approved ? '采用结果待确认' : '查看调整草案'} subtitle={title} onClose={onClose}>
    {request && <p>{request}</p>}
    {!current && previous && <p>以下对照使用草案生成时的行程版本。</p>}
    {status?.message && <p className={`compact-notice${status.state === 'conflict' ? ' warning' : ''}`} role="status"><CircleAlert size={16}/>{status.message}</p>}
    {error && <p className="compact-notice warning" role="alert"><CircleAlert size={16}/>{error}</p>}
    {impact && <>
      <section className="drawer-section" aria-label="费用差异"><h3>费用差异</h3>
        <div className="adjustment-result-cost"><span>当前方案 <b>{price(impact.beforeBudget)}</b></span><ArrowRight size={15}/><span>调整草案 <b>{price(impact.afterBudget)}</b></span></div>
        <p>已列金额差额 {money(impact.afterBudget.amount - impact.beforeBudget.amount)}{impact.afterBudget.unknownCosts ? ` · ${impact.afterBudget.unknownCosts} 项费用或归属待核` : ''}</p>
      </section>
      {impact.stayChanges.length > 0 && <section className="drawer-section" aria-label="住宿变化"><h3>住宿变化</h3>
        <dl className="drawer-facts">{impact.stayChanges.map(({ period, before, after }) => <div key={period}>
          <dt>{period}</dt><dd>{before?.name ? `${before.name} · ${money(before.price ?? null)}` : '未选房型'} → {after?.name ? `${after.name} · ${money(after.price ?? null)}` : '未选房型'}</dd>
        </div>)}</dl>
      </section>}
      <section className="drawer-section" aria-label="受影响日期"><h3>受影响日期</h3>
        {impact.days.length ? impact.days.map(day => <details key={day.date}>
          <summary>{day.date} · {day.before?.city || day.before?.theme || '新安排'}</summary>
          <h4>当前安排</h4><DaySlots day={day.before}/><h4>草案安排</h4><DaySlots day={day.after}/>
        </details>) : <p>日程时段与地点未变。</p>}
        {impact.routeChanged && !local && <p>受影响日期及住宿的接驳依据需要核对。</p>}
      </section>
      {from && to?.feeders && <section className="drawer-section" aria-label="班次与接驳"><h3>班次与接驳</h3>
        <dl className="drawer-facts">
          <div><dt>{to.service.mode === 'air' ? '起飞' : '发车'}</dt><dd>{transportServiceLabel(from.service)} {from.service.departure.time} → {transportServiceLabel(to.service)} {to.service.departure.time} · {from.service.departure.station === to.service.departure.station ? to.service.departure.station : `${from.service.departure.station} → ${to.service.departure.station}`}{clocks && ` · ${to.service.departure.date} ${clocks.departure}`}</dd></div>
          <div><dt>到达</dt><dd>{from.service.arrival.time} → {to.service.arrival.time} · {from.service.arrival.station === to.service.arrival.station ? to.service.arrival.station : `${from.service.arrival.station} → ${to.service.arrival.station}`}{clocks && ` · ${to.service.arrival.date} ${clocks.arrival}`}</dd></div>
          <div><dt>发车前接驳</dt><dd>用时约 {to.feeders.before} 分钟，余量 {from.before ?? '待核'} → {to.before} 分钟</dd></div>
          <div><dt>到站后接驳</dt><dd>用时约 {to.feeders.after} 分钟，余量 {from.after ?? '待核'} → {to.after} 分钟</dd></div>
          {to.flight && <>
            {to.flight.transfer && to.service.segments && <div><dt>联程与中转</dt><dd><ol>{to.service.segments.map(leg => <li key={leg.serviceId}>{flightSegmentText(leg)}</li>)}</ol>{flightTransferText(to.flight.transfer)}</dd></div>}
            <div><dt>建议到达航站楼</dt><dd>{to.flight.arrivalBy} 前</dd></div>
            <div><dt>机场柜台值机截止</dt><dd>{to.flight.checkInBy}</dd></div>
            <div><dt>登机截止</dt><dd>{to.flight.boardBy}</dd></div>
            {!!to.flight.exitMinutes && <div><dt>落地后出楼预留</dt><dd>{to.flight.exitMinutes} 分钟</dd></div>}
          </>}
          <div><dt>{result.draft.includeTransport ? '同行人票价' : '同行人票价 · 预算外'}</dt><dd>{money(from.amount)} → {money(to.amount)}</dd></div>
          {to.partyFare && <div><dt>成人与儿童票价</dt><dd>{to.partyFare.lines.map(line => `${line.label} ${money(line.unitPrice)} × ${line.quantity}`).join(' + ')}</dd></div>}
        </dl>
      </section>}
      {oldTicket && newTicket && <section className="drawer-section" aria-label="场次与票价"><h3>场次与票价</h3>
        <dl className="drawer-facts">
          <div><dt>游览安排</dt><dd>{oldTicket.date} {oldTicket.start}–{oldTicket.end} → {newTicket.date} {newTicket.start}–{newTicket.end}</dd></div>
          {newTicket.window && <div><dt>{newTicket.window.kind === 'entry' ? '允许入场' : '可使用时段'}</dt><dd>{newTicket.window.start}–{newTicket.window.end}</dd></div>}
          <div><dt>同行人票价</dt><dd>{oldTicket.option} {money(oldTicket.price)} → {newTicket.option} {money(newTicket.price)}</dd></div>
        </dl>
        <p>实际预约与余票请在购买页核对。</p>
      </section>}
      {connections.length > 0 && <section className="drawer-section" aria-label="接驳变化"><h3>接驳变化</h3>
        <dl className="drawer-facts">{connections.map(({ label, before, after }, index) => <div key={index}>
          <dt>{label}</dt><dd>{timingText(before)} → {timingText(after)}</dd>
        </div>)}</dl>
      </section>}
      {(impact.additions.length > 0 || impact.removals.length > 0 || (against?.bookedIds.length || 0) > 0) && <section className="drawer-section" aria-label="订购变化"><h3>订购变化</h3>
        {impact.removals.length > 0 && <p>原采用项 {impact.removals.join('、')}</p>}
        {impact.additions.length > 0 && <p>拟采用项 {impact.additions.join('、')}</p>}
        {!!against?.bookedIds.length && <p>{against.bookedIds.length} 项已订安排受保护。</p>}
      </section>}
      {issues.length > 0 && <details className="drawer-section"><summary>核对提示 · {issues.length} 项</summary><ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul></details>}
    </>}
    <div className="drawer-actions">
      <button className="primary full" disabled={busy || status?.state === 'conflict'} onClick={onConfirm}><Check size={16}/>{busy ? '正在更新本机记录…' : approved ? '重试保存' : status?.state === 'packing' ? '保留清单并采用' : '采用这份调整'}</button>
      {!approved && current && (status?.state === 'conflict' || local && error) && <button className="secondary full" disabled={busy} onClick={onRecheck}>从当前行程重新核对</button>}
      {!approved && <button className="text-button" disabled={busy} onClick={onDiscard}>放弃这份调整</button>}
    </div>
  </DetailDrawer>;
}
