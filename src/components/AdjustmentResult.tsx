import { ArrowRight, CheckCircle2, CircleAlert } from 'lucide-react';
import type { AdjustmentRecord, AdjustmentRequest } from '../core/types';
import { money } from './format';

export default function AdjustmentResult({ record, onRetry }: { record: AdjustmentRecord; onRetry: (request: AdjustmentRequest) => void }) {
  const applied = record.status === 'applied', Icon = applied ? CheckCircle2 : CircleAlert;
  const difference = Math.round((record.afterTotal - record.beforeTotal) * 100) / 100;
  const heading = record.disposition === 'rejected' ? '本次未采用新方案，原行程未变动' : record.operation === 'hotel_evidence' ? '酒店信息已更新' : applied ? '行程已更新' : record.status === 'unchanged' ? '暂未应用新改动' : '已部分更新';
  return <section className={`adjustment-result ${applied ? 'applied' : 'pending'}`} aria-label="本次调整结果">
    <div className="adjustment-result-heading"><Icon size={20}/><div><h2>{heading}</h2><p>{record.title}</p></div><span>{difference < 0 ? `减少 ${money(-difference)}` : difference > 0 ? `增加 ${money(difference)}` : '费用未变'}</span></div>
    <div className="adjustment-result-cost">预计总费用 <b>{money(record.beforeTotal)}</b><ArrowRight size={13}/><b>{money(record.afterTotal)}</b></div>
    <details open={!applied}><summary>本次变动</summary>{record.changes.length ? <ul>{record.changes.map((change, index) => <li key={index}>{change}</li>)}</ul> : <p>行程内容没有变化。</p>}{record.issues.length > 0 && <div className="adjustment-result-issues">{record.issues.map((issue, index) => <p key={index}>{issue}</p>)}</div>}</details>
    {!applied && <button className="text-button" onClick={() => onRetry({ operation: record.operation, bookingIds: record.bookingIds, title: record.title, instruction: `${record.instruction}\n上次未完成：${record.issues.join('；')}。请继续完成。` })}>重试这次调整<ArrowRight size={14}/></button>}
  </section>;
}
