import { bookingFareConcerns, familyFareGap, familyFareNeedsReview, fareIssueText } from '../core/booking-fares';
import { bookingLocked } from '../core/booked-activities';
import type { SavedTrip, TravelPlan } from '../core/types';

const statusLabels = { current: '近期读取', expired: '超过报价复核期限', superseded: '同一页面已有更新' } as const;

export default function BookingFareDetails({ trip, booking, index, openSource }: {
  trip: SavedTrip; booking: TravelPlan['bookings'][number]; index: number; openSource: (url: string) => void;
}) {
  const option = booking.options[index];
  const concerns = bookingFareConcerns(trip, booking, index);
  const familyPending = option && !bookingLocked(trip, booking.id) && familyFareNeedsReview(trip.draft, booking, option, trip.sources);
  if (!concerns.length && !familyPending) return null;
  return <section className="drawer-section" aria-label="票价待核对">
    <h4>票价待核对</h4>
    {familyPending && <p>{familyFareGap}。原网页金额可供参考。</p>}
    {option?.price !== null && <p>方案中已采用的金额可供回看，当前票价待核对。</p>}
    {concerns.map(({ date, session, issue, basis, currency, entries, usageDates }, index) => <div key={index}>
      <p>{date} · {session} · {fareIssueText[issue]}</p>
      {!!usageDates?.length && <p>当前安排 {usageDates.join('、')}</p>}
      <ul>{entries.map(({ observation, status }) => <li key={`${observation.source.id}:${observation.quote}`}>
        <strong>{currency === 'CNY' ? `¥${observation.amount}` : `${observation.amount} ${currency}`}{basis === 'person' ? ' / 人' : ' / 份'}</strong> · {statusLabels[status]}
        <details><summary>查看这份报价原文</summary><blockquote>{observation.quote}</blockquote>
          <p>读取于 {new Date(observation.source.queriedAt).toLocaleString('zh-CN', { hour12: false })}</p>
          <button className="text-button" onClick={() => openSource(observation.source.url)}>{observation.source.title || '打开报价页面'}</button>
        </details>
      </li>)}</ul>
    </div>)}
  </section>;
}
