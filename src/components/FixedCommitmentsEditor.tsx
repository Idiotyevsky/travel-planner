import { useState } from 'react';
import { fixedCommitmentErrors, fixedCommitmentSuggestions } from '../core/fixed-events';
import { fixedCommitmentSchema, type FixedCommitment, type TripDraft } from '../core/types';

type Props = {
  draft: TripDraft;
  errors: string[];
  showErrors: boolean;
  suggestions: ReturnType<typeof fixedCommitmentSuggestions>;
  showSuggestionReview: boolean;
  onKeepAsNotes: () => void;
  onChange: (items: FixedCommitment[]) => void;
  onEditingChange: (editing: boolean) => void;
};

const label = (commitment: FixedCommitment) => commitment.kind === 'event'
  ? `${commitment.title} · ${commitment.date} ${commitment.startTime}–${commitment.endTime}`
  : `${commitment.date} · 当天不安排观光`;

export default function FixedCommitmentsEditor({ draft, errors, showErrors, suggestions, showSuggestionReview, onKeepAsNotes, onChange, onEditingChange }: Props) {
  const items = draft.fixedCommitments || [];
  const [editing, setEditing] = useState<FixedCommitment>();
  const [error, setError] = useState('');
  const openEditor = (value?: FixedCommitment) => {
    setEditing(value);
    setError('');
    onEditingChange(!!value);
  };
  const add = (kind: FixedCommitment['kind']) => {
    const id = crypto.randomUUID(), date = draft.startDate;
    openEditor(kind === 'event' ? { id, date, kind, title: '', city: '', location: '', startTime: '', endTime: '' } : { id, date, kind });
  };
  const confirm = () => {
    if (!editing) return;
    const parsed = fixedCommitmentSchema.safeParse(editing);
    if (!parsed.success) { setError(editing.kind === 'event' ? '请填写日期、活动名与完整时段。' : '请填写有效日期。'); return; }
    const item = parsed.data;
    const [issue] = fixedCommitmentErrors({ ...draft, fixedCommitments: [item] });
    if (issue) { setError(issue); return; }
    if (item.kind === 'no_sightseeing' && items.some(other => other.id !== item.id && other.kind === 'no_sightseeing' && other.date === item.date)) {
      setError('这一天已经设为不安排观光。');
      return;
    }
    onChange(items.some(other => other.id === item.id) ? items.map(other => other.id === item.id ? item : other) : [...items, item]);
    openEditor();
  };
  const canAdd = !editing && items.length < 30;

  return <details id="planner-commitments" className="studio-commitments">
    <summary><strong>固定事项与当天限制</strong><span>{items.length ? `${items.length} 项已确认` : '会议、预约等按指定日期和时段安排'}{suggestions.length > 0 && ` · ${suggestions.length} 项可从描述中确认`}</span></summary>
    <div>
      {items.length > 0 && <ul className="studio-commitment-list">{items.map(item => <li key={item.id}>
        <div><strong>{label(item)}</strong>{item.kind === 'event' && (item.city || item.location) && <small>{[item.city, item.location].filter(Boolean).join(' · ')}</small>}</div>
        <div className="studio-commitment-actions"><button className="text-button" type="button" aria-label={`编辑${label(item)}`} onClick={() => openEditor(item)} disabled={!!editing}>编辑</button><button className="text-button" type="button" aria-label={`移除${label(item)}`} onClick={() => onChange(items.filter(other => other.id !== item.id))} disabled={!!editing}>移除</button></div>
      </li>)}</ul>}
      {suggestions.length > 0 && <div className="studio-commitment-suggestions"><p>识别到已定安排，确认后为你锁定：</p><ul className="studio-commitment-list">{suggestions.map(({ commitment, source }) => <li key={commitment.id}>
        <div><strong>{label(commitment)}</strong><small>{source.slice(0, 160)}</small></div>
        <button className="text-button" type="button" onClick={() => openEditor({ ...commitment, id: crypto.randomUUID() })} disabled={!canAdd}>确认加入</button>
      </li>)}</ul>{showSuggestionReview && <button className="text-button" type="button" onClick={onKeepAsNotes} disabled={!!editing}>按普通备注处理</button>}</div>}
      {editing ? <fieldset className="studio-commitment-form"><legend>{editing.kind === 'event' ? '填写固定事项' : '设置当天不观光'}</legend>
        <label className="field"><span>日期</span><input type="date" min={draft.startDate || undefined} max={draft.endDate || undefined} value={editing.date} onChange={event => setEditing({ ...editing, date: event.target.value })}/></label>
        {editing.kind === 'event' && <><label className="field"><span>活动名称</span><input value={editing.title} maxLength={120} placeholder="例如 参加客户会议" onChange={event => setEditing({ ...editing, title: event.target.value })}/></label>
          <div className="form-grid"><label className="field"><span>开始时间</span><input type="time" value={editing.startTime} onChange={event => setEditing({ ...editing, startTime: event.target.value })}/></label><label className="field"><span>结束时间</span><input type="time" value={editing.endTime} onChange={event => setEditing({ ...editing, endTime: event.target.value })}/></label></div>
          <div className="form-grid"><label className="field"><span>所在城市（选填）</span><input value={editing.city} maxLength={100} onChange={event => setEditing({ ...editing, city: event.target.value })}/></label><label className="field"><span>具体地点（选填）</span><input value={editing.location} maxLength={160} placeholder="例如 浙江展览馆" onChange={event => setEditing({ ...editing, location: event.target.value })}/></label></div></>}
        <div className="studio-commitment-actions"><button className="secondary" type="button" onClick={confirm}>确认固定要求</button><button className="text-button" type="button" onClick={() => openEditor()}>取消编辑</button></div>
        {error && <p className="studio-error" role="alert">{error}</p>}
      </fieldset> : <div className="studio-commitment-actions"><button className="secondary" type="button" onClick={() => add('event')} disabled={!canAdd}>添加固定事项</button><button className="text-button" type="button" onClick={() => add('no_sightseeing')} disabled={!canAdd}>设置当天不观光</button></div>}
      {showErrors && errors.length > 0 && <ul className="studio-error" role="alert">{errors.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
    </div>
  </details>;
}
