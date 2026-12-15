import type { SavedTrip } from '../core/types';
import { netBookingPayment, paymentBudgetProjection } from '../core/booking-payments';
import { money } from './format';

export default function PaymentBudgetSummary({ trip }: { trip: SavedTrip }) {
  const cash = paymentBudgetProjection(trip);
  const amount = (minor: number) => money(minor / 100);
  const spending = cash.remainingMinor === null ? '账目待核对' : !cash.hasKnownForecast ? '待估算' : amount(cash.remainingMinor);
  const combination = trip.checks.find(check => check.code === 'external_plan_combination');
  return <><section aria-label="已付与预计支出" className="payment-budget">
    <dl>
      <div><dt>已记录实付</dt><dd>{cash.paidMinor ? amount(cash.paidMinor) : '未记录'}</dd></div>
      <div><dt>预计待支出{cash.hasMissingForecast ? ' · 已估部分' : ''}</dt><dd>{spending}</dd></div>
      <div><dt>可退押金 · 预计占用</dt><dd>{cash.estimatedDepositsMinor ? amount(cash.estimatedDepositsMinor) : '暂无金额记录'}</dd></div>
    </dl>
    {cash.refundMinor > 0 && <p>已到账退款 {amount(cash.refundMinor)} · 净实付 {amount(cash.netMinor)}</p>}
    {cash.appliedCreditMinor > 0 && <p>已计入预算的费用冲减 {amount(cash.appliedCreditMinor)}。</p>}
    {(cash.paidMinor > 0 || cash.appliedCreditMinor > 0) && cash.projectedKnownMinor !== null && <p>预算内净实付与{cash.hasMissingForecast ? '已估部分' : '预计待支出'}合计 {amount(cash.projectedKnownMinor)}。</p>}
    {cash.outsideMinor > 0 && <p>预算外交通净实付 {amount(cash.outsideMinor)}。</p>}
    {cash.contingencyMinor > 0 && <p>机动预留 {amount(cash.contingencyMinor)}。</p>}
    {cash.unrecordedBooked > 0 && <p>{cash.unrecordedBooked} 项已订项目尚未记录实付。</p>}
    {cash.unresolved.length > 0 && <details><summary>{cash.unresolved.length} 项净实付的预算归属待核对</summary><ul>{cash.unresolved.map(record => <li key={record.key}>{record.title} · {amount(netBookingPayment(record))}</li>)}</ul></details>}
    {cash.unappliedCredits.length > 0 && <details><summary>{cash.unappliedCredits.length} 项费用冲减待核对</summary><ul>{cash.unappliedCredits.map(record => <li key={record.key}>{record.title} · 原费用已变化或归属待核对</li>)}</ul></details>}
  </section>
    {combination && <section className="budget-quote-checks" aria-label="首版方案的组合取舍">
      <strong>首版方案的组合取舍</strong>
      <p>{combination.message}</p>
    </section>}
  </>;
}
