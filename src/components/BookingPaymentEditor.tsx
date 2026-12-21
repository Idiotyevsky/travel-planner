import { useState } from 'react';
import { ledgerEntryLabels, netBookingPayment, parseBookingPaymentInput, type BookingLedgerEdit } from '../core/booking-payments';
import type { BookingPayment } from '../core/types';
import { money } from './format';

type Mode = 'amount' | 'remove' | 'refund' | 'credit';
const ledgerMode = (mode: Mode | undefined) => mode === 'refund' || mode === 'credit' ? mode : undefined;

export default function BookingPaymentEditor({ record, forecastMinor, onEdit }: {
  record?: BookingPayment;
  forecastMinor?: number;
  onEdit: (edit: BookingLedgerEdit) => Promise<unknown>;
}) {
  const amountMinor = record?.amountMinor || null;
  const netMinor = record ? netBookingPayment(record) : 0;
  const [editing, setEditing] = useState<{ mode: Mode; id: string; expected: number | null; forecast: number | null }>();
  const [removeId, setRemoveId] = useState<string>(), [input, setInput] = useState(''), [basis, setBasis] = useState('');
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const entryKind = ledgerMode(editing?.mode), entryLabel = entryKind && ledgerEntryLabels[entryKind];
  const start = (mode: Mode) => {
    setEditing({ mode, id: crypto.randomUUID(), expected: amountMinor, forecast: forecastMinor ?? null });
    setInput(mode === 'amount' && amountMinor !== null ? (amountMinor / 100).toFixed(2) : '');
    setBasis(''); setError('');
  };
  const commit = async (edit: BookingLedgerEdit) => {
    if (saving) return;
    setSaving(true); setError('');
    try {
      await onEdit(edit);
      setEditing(undefined); setRemoveId(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '账目未保存，请重试。');
    } finally { setSaving(false); }
  };
  const save = () => {
    if (!editing) return;
    try {
      const value = editing.mode === 'remove' ? null : parseBookingPaymentInput(input);
      if (entryKind && value !== null) {
        if (!basis.trim()) throw new Error('请填写退款或冲减依据。');
        void commit({ action: 'record', id: editing.id, kind: entryKind, amountMinor: value, basis, expectedForecastMinor: editing.forecast });
      } else void commit({ action: 'payment', amountMinor: value, expectedAmountMinor: editing.expected });
    } catch (cause) { setError(cause instanceof Error ? cause.message : '请检查账目金额。'); }
  };
  return <section className="drawer-section payment-editor" aria-label="本机付款和退款账目">
    <h3>付款与退款</h3>
    <p>{amountMinor === null ? '未记录实付' : `已记实付 ${money(amountMinor / 100)}`}</p>
    {record?.entries?.some(entry => entry.kind === 'refund') && <p>扣除到账退款后实付 {money(netMinor / 100)}</p>}
    {!!record?.entries?.length && <ul className="payment-entries">{record.entries.map(entry => <li key={entry.id}>
      <strong>{ledgerEntryLabels[entry.kind]} {money(entry.amountMinor / 100)}</strong><p>{entry.basis}</p>
      {removeId === entry.id ? <div className="payment-editor-actions"><button type="button" className="secondary small" disabled={saving} onClick={() => void commit({ action: 'remove', id: entry.id })}>确认撤销{ledgerEntryLabels[entry.kind]}</button><button type="button" className="text-button" disabled={saving} onClick={() => setRemoveId(undefined)}>取消</button></div>
        : <button type="button" className="text-button" disabled={!!editing || !!removeId} onClick={() => { setError(''); setRemoveId(entry.id); }}>撤销{ledgerEntryLabels[entry.kind]} {money(entry.amountMinor / 100)}</button>}
    </li>)}</ul>}
    {!editing && !removeId && <div className="payment-editor-actions">
      <button type="button" className="secondary small" onClick={() => start('amount')}>{amountMinor === null ? '记录实付' : '更正实付金额'}</button>
      {netMinor > 0 && <button type="button" className="text-button" onClick={() => start('refund')}>记录到账退款</button>}
      {!!forecastMinor && (record?.creditBaseMinor === undefined || record.creditBaseMinor === forecastMinor) && <button type="button" className="text-button" onClick={() => start('credit')}>记录费用冲减</button>}
      {amountMinor !== null && netMinor === amountMinor && <button type="button" className="text-button" onClick={() => start('remove')}>撤销实付记录</button>}
    </div>}
    {editing && <form onSubmit={event => { event.preventDefault(); save(); }}>
      {editing.mode === 'remove' ? <p>确认撤销这笔本机实付记录？</p> : <>
        <label className="field"><span>{entryLabel ? `${entryLabel}金额（人民币）` : '累计实付（人民币）'}</span><input required inputMode="decimal" autoFocus value={input} maxLength={11} onChange={event => setInput(event.target.value)} /></label>
        {entryKind && <label className="field"><span>记录依据</span><input required value={basis} maxLength={500} onChange={event => setBasis(event.target.value)} placeholder={entryKind === 'refund' ? '例如商家退款通知' : '例如商家确认服务费减免'} /></label>}
        {entryKind === 'credit' && <p>这项费用的原金额为 {money((editing.forecast ?? 0) / 100)}。确认冲减后会减少应付金额。</p>}
        {editing.mode === 'amount' && <p>填写累计付款金额。退款到账后另记一笔，可退押金单列。</p>}
      </>}
      <div className="payment-editor-actions"><button className="primary small" disabled={saving}>{saving ? '正在保存…' : editing.mode === 'remove' ? '确认撤销' : `保存${entryLabel ?? '实付记录'}`}</button><button className="text-button" type="button" disabled={saving} onClick={() => { setEditing(undefined); setError(''); }}>取消</button></div>
    </form>}
    {error && <p className="payment-editor-error" role="alert">{error}</p>}
  </section>;
}
