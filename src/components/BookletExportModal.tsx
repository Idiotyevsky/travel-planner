import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, Printer, X } from 'lucide-react';
import type { SavedTrip } from '../core/types';
import { tripBookletHtml, type BookletOptions } from '../core/export-booklet';

export default function BookletExportModal({
  trip,
  onDownloadHtml,
  onDownloadMarkdown,
  onClose,
}: {
  trip: SavedTrip;
  onDownloadHtml: (options: BookletOptions) => void;
  onDownloadMarkdown: () => void;
  onClose: () => void;
}) {
  const [includeMap, setIncludeMap] = useState(true);
  const [includePrep, setIncludePrep] = useState(true);
  const [includeBudget, setIncludeBudget] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const options = useMemo<BookletOptions>(
    () => ({ includeMap, includePrep, includeBudget, standalone: true }),
    [includeMap, includePrep, includeBudget],
  );
  const previewHtml = useMemo(
    () => tripBookletHtml(trip, { includeMap, includePrep, includeBudget, standalone: false }),
    [trip, includeMap, includePrep, includeBudget],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const printPreview = () => {
    const frameWindow = iframeRef.current?.contentWindow;
    if (frameWindow) {
      frameWindow.focus();
      frameWindow.print();
    }
  };

  return (
    <div
      className="booklet-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="booklet-modal-title"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="booklet-studio">
        <aside className="booklet-sidebar">
          <div className="booklet-sidebar-head">
            <h2 id="booklet-modal-title">导出行旅折页</h2>
            <button type="button" className="icon-button" aria-label="关闭导出预览" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
          <p className="booklet-sidebar-lead">
            实时预览新版排版。旧折页不会自动更新，重新下载即可保留新版。
          </p>

          <div className="booklet-options" role="group" aria-label="折页包含内容">
            <label className="booklet-toggle">
              <input type="checkbox" checked={includeMap} onChange={e => setIncludeMap(e.target.checked)} />
              <span>
                <strong>每日路线图</strong>
                <small>嵌入清爽的路线动线示意图</small>
              </span>
            </label>
            <label className="booklet-toggle">
              <input type="checkbox" checked={includePrep} onChange={e => setIncludePrep(e.target.checked)} />
              <span>
                <strong>行前与行李清单</strong>
                <small>预订倒计时与可勾选行李项</small>
              </span>
            </label>
            <label className="booklet-toggle">
              <input type="checkbox" checked={includeBudget} onChange={e => setIncludeBudget(e.target.checked)} />
              <span>
                <strong>费用预算明细</strong>
                <small>分类金额与消费参考表</small>
              </span>
            </label>
          </div>

          <div className="booklet-actions">
            <button type="button" className="primary full" onClick={printPreview}>
              <Printer size={15} aria-hidden /> 打印 / 另存为 PDF
            </button>
            <button type="button" className="secondary full" onClick={() => onDownloadHtml(options)}>
              <Download size={15} aria-hidden /> 保存离线折页 (.html)
            </button>
            <button type="button" className="text-button booklet-md-btn" onClick={onDownloadMarkdown}>
              <FileText size={14} aria-hidden /> 改为导出纯文本 Markdown
            </button>
          </div>
        </aside>

        <section className="booklet-preview-stage" aria-label="折页实时预览">
          <div className="booklet-paper-shell">
            <iframe
              ref={iframeRef}
              title="行旅折页实时预览"
              className="booklet-preview-iframe"
              sandbox="allow-same-origin allow-modals"
              srcDoc={previewHtml}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
