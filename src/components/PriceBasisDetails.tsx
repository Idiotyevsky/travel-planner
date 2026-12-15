import { convertedPriceIssue } from '../core/price-currency';
import { yuanAmounts } from '../core/price-evidence';
import type { Source, TravelPlan } from '../core/types';
import { money } from './format';
import { hotelPartyLabel } from '../core/travel-party';

export default function PriceBasisDetails({ option, sources }: { option: TravelPlan['bookings'][number]['options'][number]; sources: Source[] }) {
  const estimate = option.priceIssue ? undefined : option.estimate;
  const origin = option.priceOrigin;
  const converted = origin && option.price !== null && !option.priceIssue && !convertedPriceIssue(option, sources, [option.name]);
  const safeOriginQuote = origin && (converted || !/汇率|匯率|折合|换算|換算|约合/.test(origin.quote) && !yuanAmounts(origin.quote).length);
  if (!estimate && !origin && !option.priceIssue) return null;
  return <details className="drawer-section"><summary>金额怎么算的</summary>
    {estimate && <>
      <p>{estimate.reason}</p>
      <p>采用样本中位数 {money(estimate.amount)}，样本范围 {money(estimate.low)}—{money(estimate.high)}。</p>
      <p>{estimate.checkIn}—{estimate.checkOut} · {hotelPartyLabel(estimate)} · {estimate.rooms} 间。实际价格以指定日期的报价为准。</p>
      {estimate.evidence.map((sample, index) => <blockquote key={index}>{sample.quote}（{sample.sourceId}）</blockquote>)}
    </>}
    {origin && <>
      <p>原币记录 {origin.amount} {origin.currency}。{converted ? `按汇率 ${origin.rateToCny} 折合 ${money(option.price)}，实际支付汇率可能变化。` : '换算仍待核对。'}</p>
      {origin.sourceId && safeOriginQuote && <blockquote>{origin.quote}（{origin.sourceId}）</blockquote>}
      {converted && <blockquote>{origin.rateQuote}（{origin.rateSourceId}）</blockquote>}
    </>}
    {option.priceIssue && <p>{option.priceIssue === 'currency_unverified' && option.price !== null ? '保留已订记录中的历史金额。' : option.appliesTo}</p>}
  </details>;
}
