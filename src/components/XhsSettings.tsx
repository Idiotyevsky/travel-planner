import { useEffect, useState } from 'react';
import { BookOpen, LoaderCircle, LogIn, RefreshCw } from 'lucide-react';
import { desktop } from '../platform/bridge';
import { autoXiaohongshu, queryXiaohongshuPage, setAutoXiaohongshu } from '../core/xiaohongshu';

const STATUS_MESSAGES: Record<string, string> = {
  not_connected: '尚未连接小红书；不登录也可使用高德与全网攻略挑景点。',
  unchecked: '已保留本机登录资料，点击「检查登录」可确认当前会话。',
  read: '已读取笔记正文。',
  timeout: '检查超时，请稍后重试或打开小红书窗口确认。',
  blocked: '页面跳转受限或访问频繁，请稍后再试。',
  opened: '请在小红书窗口中完成登录，完成后关闭窗口或点击「检查登录」。',
  signed_in: '小红书已登录，挑景点时可顺利读取笔记与评论。',
  signed_out: '当前未登录，仍可使用高德与全网攻略挑景点。',
  takeover: '小红书需要完成验证或登录，请打开窗口处理后再检查。',
  empty: '当前关键词暂未读到公开笔记。',
  unknown: '暂未识别到明确登录态，可打开小红书窗口确认或直接试查笔记。',
  loading: '页面仍在加载，请稍后再试。',
};

export function XhsSettings() {
  const [enabled, setEnabled] = useState(autoXiaohongshu);
  const [status, setStatus] = useState<string>();
  const [stale, setStale] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('泉州 古城漫步');

  async function run(action: 'open' | 'check' | 'search') {
    setBusy(true);
    setMessage('');
    try {
      const r = await queryXiaohongshuPage(action, action === 'search' ? query.trim() : undefined);
      setStatus(r.status);
      setStale(Boolean(r.stale));
      if (r.checkedAt !== undefined) setCheckedAt(r.checkedAt ?? null);
      setMessage(
        r.status === 'discovered'
          ? `已读取 ${r.items?.length || 0} 条公开笔记。`
          : STATUS_MESSAGES[r.status] || '已完成检查。',
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '小红书暂时不可用');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void queryXiaohongshuPage('status')
      .then(r => {
        if (!active) return;
        setStatus(r.status);
        setStale(Boolean(r.stale));
        setCheckedAt(r.checkedAt ?? null);
        setMessage(STATUS_MESSAGES[r.status] || '');
      })
      .catch(() => {});
    void import('@tauri-apps/api/event')
      .then(api => api.listen('xhs-login-closed', () => { if (active) void run('check'); }))
      .then(stop => { if (active) unlisten = stop; else stop(); })
      .catch(() => {});
    return () => { active = false; unlisten?.(); };
  }, []);

  const isConnected = desktop && status === 'signed_in' && !stale && !busy;
  const badgeText = !desktop
    ? '桌面版可用'
    : busy
      ? '检查中…'
      : status === 'signed_in'
        ? stale
          ? '上次已登录'
          : '已登录'
        : status === 'signed_out'
          ? '未登录'
          : status === 'takeover' || status === 'blocked'
            ? '需验证'
            : status === 'not_connected' || !status
              ? '尚未登录'
              : '待确认';

  const statusSummary = busy
    ? '正在检查小红书登录状态…'
    : message || (desktop ? '不登录也可正常使用；登录后挑景点可更稳定地参考笔记。' : '请在 Windows 桌面端登录小红书账号。');

  return (
    <section className="settings-card sw-platform-card">
      <div className="settings-section-title">
        <span><BookOpen size={20} /></span>
        <div>
          <h2>小红书</h2>
          <p>挑景点时参考真实笔记与避坑经验，不登录也可正常使用。</p>
        </div>
        <span className={'connection-badge ' + (isConnected ? 'connected' : '')} role="status">{badgeText}</span>
      </div>

      <div className="sw-platform-bar">
        <div className="sw-platform-status-copy">
          <p role="status">{statusSummary}</p>
          {!busy && checkedAt && (
            <small>上次检查：{new Date(Number(checkedAt) * 1000).toLocaleString('zh-CN', { hour12: false })}</small>
          )}
        </div>
        <div className="sw-platform-actions">
          <button type="button" className="primary small" disabled={!desktop || busy} onClick={() => void run('open')}>
            <LogIn size={15} /> 打开并登录
          </button>
          <button type="button" className="secondary small" disabled={!desktop || busy} onClick={() => void run('check')}>
            {busy ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />} 检查登录
          </button>
        </div>
      </div>

      {desktop && (
        <div className="sw-platform-extras">
          <label className="sw-platform-toggle">
            <input
              type="checkbox"
              checked={enabled}
              onChange={e => {
                setEnabled(e.target.checked);
                setAutoXiaohongshu(e.target.checked);
              }}
            />
            <span>挑景点时参考小红书笔记</span>
          </label>
          <details className="sw-platform-probe">
            <summary>试查一个关键词</summary>
            <div className="sw-voice-note-row" style={{ marginTop: 0 }}>
              <label className="field">
                <span>关键词</span>
                <input aria-label="搜索笔记" maxLength={48} value={query} onChange={e => setQuery(e.target.value)} />
              </label>
              <button
                type="button"
                className="secondary small"
                disabled={busy || query.trim().length < 2}
                onClick={() => void run('search')}
              >
                搜索笔记
              </button>
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
