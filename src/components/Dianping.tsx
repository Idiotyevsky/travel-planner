import { useEffect, useState, useSyncExternalStore } from 'react';
import { autoDianping, observeDianping, setAutoDianping } from '../core/dining-agent';
import { LoaderCircle, LogIn, RefreshCw, Utensils } from 'lucide-react';
import { bridge, desktop } from '../platform/bridge';

const messages = {
  not_connected: '尚未连接大众点评，点击「打开大众点评并登录」完成一次登录即可。',
  unchecked: '已保留本机登录资料，点击「检查登录」可确认当前会话。',
  opened: '请在点评窗口登录，完成后关闭窗口或返回点「检查登录」。',
  signed_in: '大众点评已登录，查餐厅会自动读取口碑与人均。',
  signed_out: '当前未登录，请打开点评窗口登录。',
  unknown: '暂未识别到明确登录态，可打开点评窗口确认或直接试查门店。',
  loading: '页面仍在加载，请稍后重试。',
  restricted: '大众点评暂时无法访问，已暂停自动查询，请稍后再试。',
  takeover: '需要安全验证或登录，请打开点评窗口完成验证后再检查。',
  manual: '请在点评窗口搜索并打开对应分店，再点「继续读取」。',
  mismatch: '店名或分店不一致，请打开对应分店后继续。',
  city: '所在城市不匹配，请在点评窗口切换对应门店。',
  partial: '已找到门店，未读到评分、人均或推荐菜，可查看原页。',
  matched: '已读取门店',
  listed: '点评列表 · 同名门店',
  candidate: '可能是这家，请确认分店',
};
type Result = {
  status: keyof typeof messages;
  checkedAt?: string | null;
  stale?: boolean;
  label?: string;
  hours?: string;
  deals?: { title: string; price: number }[];
  highlights?: string[];
  reviews?: number;
  rating?: number;
  price?: number;
  dishes?: string[];
};
type Action = 'status' | 'open' | 'check' | 'search' | 'continue';

function useDianping(autoLoadStatus = false) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');

  async function run(action: Action, city?: string, name?: string) {
    setBusy(true);
    setError('');
    try {
      const value = await bridge<Result>('dianping_page', { action, city, name });
      if (value.status === 'restricted') setAutoDianping(false);
      setResult(value);
    } catch (e) {
      setError(e instanceof Error ? e.message : '大众点评暂时不可用');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!desktop || !autoLoadStatus) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void bridge<Result>('dianping_page', { action: 'status' })
      .then(value => { if (active) setResult(value); })
      .catch(() => {});
    void import('@tauri-apps/api/event')
      .then(api => api.listen('dianping-login-closed', () => { if (active) void run('check'); }))
      .then(stop => { if (active) unlisten = stop; else stop(); })
      .catch(() => {});
    return () => { active = false; unlisten?.(); };
  }, [autoLoadStatus]);

  const info =
    result &&
    [
      messages[result.status],
      result.label,
      result.reviews ? result.reviews + ' 条评价' : '',
      result.rating ? result.rating + ' 分' : '',
      result.price ? '人均约 ¥' + result.price : '',
      result.hours,
      result.deals?.map(d => d.title + ' ¥' + d.price).join('、'),
      result.dishes?.length ? '推荐菜 ' + result.dishes.join('、') : '',
      result.highlights?.length ? '点评标签 ' + result.highlights.join('、') : '',
    ]
      .filter(Boolean)
      .join(' · ');

  return {
    busy,
    run,
    result,
    status: result?.status,
    error,
    info,
    feedback: (
      <small role="status">
        {busy ? '正在检查大众点评登录状态…' : error || info}
        {!busy && !error && result?.checkedAt ? `（上次检查：${new Date(Number(result.checkedAt) * 1000).toLocaleString('zh-CN', { hour12: false })}）` : ''}
      </small>
    ),
  };
}

export function DianpingLookup({ city, name }: { city: string; name: string }) {
  const { busy, run, status, feedback } = useDianping(false);
  if (!desktop || !city || !name) return null;
  return (
    <section className="dianping-lookup">
      <button type="button" className="secondary" disabled={busy} onClick={() => void run('search', city, name)}>
        查大众点评
      </button>
      {status && status !== 'restricted' && (
        <button type="button" className="secondary" disabled={busy} onClick={() => void run('continue', city, name)}>
          继续读取
        </button>
      )}
      {feedback}
    </section>
  );
}

export function DianpingSettings() {
  const { busy, run, result, status, error, info } = useDianping(true);
  const enabled = useSyncExternalStore(observeDianping, autoDianping, () => false);
  const [city, setCity] = useState('杭州');
  const [name, setName] = useState('绿茶餐厅(杭州湖滨in77店)');

  const isConnected = desktop && status === 'signed_in' && !result?.stale && !busy;
  const badgeText = !desktop
    ? '桌面版可用'
    : busy
      ? '检查中…'
      : status === 'signed_in'
        ? result?.stale
          ? '上次已登录'
          : '已登录'
        : status === 'signed_out'
          ? '未登录'
          : status === 'takeover' || status === 'restricted'
            ? '需验证'
            : status === 'not_connected' || !status
              ? '尚未登录'
              : '待确认';

  const statusSummary = busy
    ? '正在检查大众点评登录状态…'
    : error || info || (desktop ? '登录一次后，查餐厅会自动参考口碑与人均。' : '请在 Windows 桌面端登录大众点评账号。');

  return (
    <section className="settings-card sw-platform-card">
      <div className="settings-section-title">
        <span><Utensils size={20} /></span>
        <div>
          <h2>大众点评</h2>
          <p>登录后可核对餐厅口碑、人均消费与招牌菜。</p>
        </div>
        <span className={'connection-badge ' + (isConnected ? 'connected' : '')} role="status">{badgeText}</span>
      </div>

      <div className="sw-platform-bar">
        <div className="sw-platform-status-copy">
          <p role="status">{statusSummary}</p>
          {!busy && !error && result?.checkedAt && (
            <small>上次检查：{new Date(Number(result.checkedAt) * 1000).toLocaleString('zh-CN', { hour12: false })}</small>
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
                setAutoDianping(e.target.checked);
              }}
            />
            <span>资料不足时自动查询大众点评（遇访问限制自动暂停）</span>
          </label>
          <details className="sw-platform-probe">
            <summary>试查一家餐厅</summary>
            <div className="sw-platform-probe-grid">
              <label className="field">
                <span>城市</span>
                <input value={city} maxLength={30} onChange={e => setCity(e.target.value)} />
              </label>
              <label className="field">
                <span>完整分店名</span>
                <input value={name} maxLength={100} onChange={e => setName(e.target.value)} />
              </label>
            </div>
            <DianpingLookup key={city + ':' + name} city={city.trim()} name={name.trim()} />
          </details>
        </div>
      )}
    </section>
  );
}
