import { useState } from 'react';
import { FileDown } from 'lucide-react';
import type { TripRecoveryIssue } from '../core/trip-catalog';
import { exportFile, loadRawTripRecord } from '../platform/bridge';
import DetailDrawer from './DetailDrawer';

export default function TripRecoveryDrawer({ issues, onClose, onHistory, onRevealBackup }: {
  issues: TripRecoveryIssue[];
  onClose: () => void;
  onHistory?: (id: string) => void;
  onRevealBackup?: () => void;
}) {
  const [exporting, setExporting] = useState<string>();
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  async function exportRecord(issue: TripRecoveryIssue) {
    setExporting(issue.locator);
    setMessage(undefined);
    try {
      const record = await loadRawTripRecord(issue.locator);
      const identifier = issue.id?.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 48) || '无编号';
      if (await exportFile(`拾途-原始存档-${identifier}.json`, JSON.stringify(record, null, 2), true)) setMessage({ text: '原始记录副本已导出。' });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : '原始记录暂未导出。', error: true }); }
    finally { setExporting(undefined); }
  }

  return <DetailDrawer title="存档问题与恢复" onClose={onClose}>
    <p>可以导出原始记录备份，或查看历史保存版本。</p>
    {onRevealBackup && <p><button type="button" className="text-button" onClick={onRevealBackup}>在文件管理器中查看升级前备份</button></p>}
    {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    {issues.map(issue => <section className="drawer-section" key={issue.locator}>
      <h3>{issue.title || issue.id || '无编号的存档'}</h3>
      {issue.title && issue.id && <p>行程编号 {issue.id}</p>}
      {issue.updatedAt && <p>保存时间 {issue.updatedAt}</p>}
      <p>{issue.reason}</p>
      {issue.fields.length > 0 && <p>异常字段：{issue.fields.join('、')}</p>}
      <div className="drawer-actions">
        <button className="secondary" disabled={exporting !== undefined} onClick={() => void exportRecord(issue)}><FileDown size={15}/>{exporting === issue.locator ? '正在导出…' : '导出原始记录'}</button>
        {onHistory && issue.id && <button className="text-button" onClick={() => onHistory(issue.id!)}>查看保存版本</button>}
      </div>
    </section>)}
  </DetailDrawer>;
}
