import { PreferenceStrip } from '../TravelPreferences';
import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { dateNumber } from '../../core/dates';
import { returnDate } from '../../core/counsel-intent';
import { chooseTravelers } from '../../core/planner-input';
import { draftSchema, type TripDraft } from '../../core/types';

export function Review({
  seed,
  days,
  apply,
  existing,
  busy,
}: {
  seed: TripDraft;
  days?: number;
  apply: (draft: TripDraft) => void;
  existing: boolean;
  busy: boolean;
}) {
  const [d, set] = useState(seed);
  const [length, setLength] = useState(days);
  const [count, setCount] = useState(String(seed.travelers));
  const update = (patch: Partial<TripDraft>) => set((prev) => ({ ...prev, ...patch }));
  const diff = (dateNumber(d.endDate) - dateNumber(d.startDate)) / 86400000;
  const problem = !d.destination.trim()
    ? '请填写目的地'
    : d.startDate && d.endDate && !(diff >= 0 && diff < 14)
      ? '行程需为 1 至 14 天'
      : !Number.isInteger(+count) || +count < 1 || +count > 30
        ? '同行人数需为 1 至 30 人'
        : !draftSchema.safeParse(d).success
          ? '请检查输入长度和金额'
          : '';
  return (
    <section className="cr-review">
      <span className="cr-eyebrow">旅行意向</span>
      <h1>那就去一趟{d.destination || '…'}吧。</h1>
      <p>{existing ? '沿用原草稿，确认后更新。' : '确认后新建草稿。'}没想好的内容，可以稍后补充。</p>
      {d.preferences?.length ? <PreferenceStrip draft={d} update={set}/> : null}
      <div className="cr-fields">
        <label>
          出发地
          <input maxLength={100} value={d.origin} onChange={(e) => update({ origin: e.target.value })} />
        </label>
        <label>
          目的地
          <input maxLength={160} value={d.destination} onChange={(e) => update({ destination: e.target.value })} />
        </label>
        <label>
          出发日期{length ? ' · ' + length + ' 天' : ''}
          <input
            type="date"
            value={d.startDate}
            onChange={(e) =>
              update({
                startDate: e.target.value,
                endDate: length ? returnDate(e.target.value, length) : d.endDate,
              })
            }
          />
        </label>
        <label>
          返回日期
          <input
            type="date"
            value={d.endDate}
            onChange={(e) => {
              setLength(undefined);
              update({ endDate: e.target.value });
            }}
          />
        </label>
        <label>
          同行人数
          <input type="number" min="1" max="30" value={count} onChange={(e) => setCount(e.target.value)} />
        </label>
        <label>
          旅行节奏
          <select value={d.pace} onChange={(e) => update({ pace: e.target.value as TripDraft['pace'] })}>
            <option value="relaxed">舒缓</option>
            <option value="balanced">适中</option>
            <option value="packed">紧凑</option>
          </select>
        </label>
        <label>
          预算（元）
          <input
            type="number"
            min="0"
            value={d.budget || ''}
            placeholder="待定"
            onChange={(e) => update({ budget: Number(e.target.value) })}
          />
        </label>
        <label>
          预算口径
          <select
            value={d.budgetType}
            onChange={(e) => update({ budgetType: e.target.value as TripDraft['budgetType'] })}
          >
            <option value="total">总预算</option>
            <option value="person">每人预算</option>
          </select>
        </label>
      </div>
      {!!d.interests.length && (
        <div className="cr-row">
          {d.interests.map((s, i) => (
            <button key={i} onClick={() => update({ interests: d.interests.filter((x) => x !== s) })}>
              {s} ×
            </button>
          ))}
        </div>
      )}
      <label>
        这次的想法
        <textarea
          rows={4}
          maxLength={3000}
          placeholder="比如，每天留一个自由的下午"
          value={d.notes}
          onChange={(e) => update({ notes: e.target.value })}
        />
      </label>
      {problem && <p role="alert">{problem}</p>}
      <button
        className="primary"
        disabled={busy || !!problem}
        onClick={() => apply(+count === d.travelers ? d : chooseTravelers(d, +count))}
      >
        确认并继续规划 <ArrowRight size={16} />
      </button>
    </section>
  );
}
