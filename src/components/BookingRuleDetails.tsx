import { ArrowUpRight } from 'lucide-react';
import { bookingRuleLabels, bookingRuleObservationLabels, bookingRuleScope, bookingRuleStateLabels, type bookingRuleGroups } from '../core/booking-rule-evidence';
import type { TravelPlan } from '../core/types';
import { safeUrl } from '../core/validation';

export default function BookingRuleDetails({ booking, groups, openSource }: {
  booking: TravelPlan['bookings'][number];
  groups: ReturnType<typeof bookingRuleGroups>;
  openSource: (url: string) => void;
}) {
  if (!groups.length) return null;
  return <div aria-label="规则依据与核对状态" className="drawer-section booking-rule-details">
    {groups.map(group => <details key={JSON.stringify([group.kind, group.optionIndex, group.qualifiers])} open={group.state !== 'supported'}>
      <summary>{bookingRuleLabels[group.kind]} · {bookingRuleScope(booking, group)} · {bookingRuleStateLabels[group.state]}</summary>
      {group.entries.map(({ rule, source, state }) => {
        const url = safeUrl(source?.url || '');
        const observed = new Date(rule.checkedAt);
        return <div key={JSON.stringify([rule.sourceId, rule.quote])} className="booking-rule-entry">
          <span>{bookingRuleObservationLabels[state]}</span>
          <blockquote>{rule.quote}</blockquote>
          <small>{source?.title || `来源 ${rule.sourceId}`} · {Number.isFinite(observed.getTime()) ? observed.toLocaleString('zh-CN') : '时间待核对'}</small>
          {url && <button type="button" className="text-button" onClick={() => openSource(url)}>打开来源页面<ArrowUpRight size={14}/></button>}
        </div>;
      })}
    </details>)}
  </div>;
}
