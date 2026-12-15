import { useState } from 'react';
import { activityMoveDates, activityTimeLock } from '../core/local-schedule';
import type { LocalScheduleEdit, SavedTrip } from '../core/types';

export default function ActivityTimeEditor({ trip, date, activity, onReview }: {
  trip: SavedTrip;
  date: string;
  activity: LocalScheduleEdit['activity'];
  onReview: (edit: LocalScheduleEdit) => Promise<void>;
}) {
  const [start, setStart] = useState(activity.start), [end, setEnd] = useState(activity.end);
  const [targetDate, setTargetDate] = useState(date);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const day = trip.plan.days.find(day => day.date === date);
  if (!day || !day.items.includes(activity)) return null;
  if (activity.category === 'transport' || activity.category === 'hotel') return null;
  const lock = activityTimeLock(trip, day, activity);
  if (lock) return <p className="compact-notice">{lock}</p>;
  const alternatives = activityMoveDates(trip, day, activity);
  return <details className="drawer-section">
    <summary>调整时段</summary>
    <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setError('');
      setBusy(true);
      try { await onReview({ date, ...(targetDate !== date && { targetDate }), activity, start, end }); }
      catch (error) { setError(error instanceof Error ? error.message : '调整草案暂未生成。'); }
      finally { setBusy(false); }
    }}>
      {alternatives.length > 0 && <label className="field space-top"><span>安排日期</span><select value={targetDate} onChange={event => setTargetDate(event.currentTarget.value)}>
        <option value={date}>{date}（当天）</option>
        {alternatives.map(day => <option key={day.date} value={day.date}>{day.date} · {day.city}</option>)}
      </select></label>}
      <div className="form-grid space-top">
        <label className="field"><span>新开始时间</span><input type="time" required value={start} onChange={event => setStart(event.currentTarget.value)}/></label>
        <label className="field"><span>新结束时间</span><input type="time" required value={end} onChange={event => setEnd(event.currentTarget.value)}/></label>
      </div>
      {error && <p role="alert" className="compact-notice warning">{error}</p>}
      <button className="secondary full space-top" type="submit" disabled={busy || targetDate === date && start === activity.start && end === activity.end}>{busy ? '正在核对…' : '核对时段与接驳'}</button>
    </form>
  </details>;
}
