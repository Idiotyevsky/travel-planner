import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  Check,
  Maximize2, Minimize2, Eye,
  EyeOff,
  Hand,
  LoaderCircle,
  Pause,
  Play,
  ShieldAlert,
  X,
} from 'lucide-react';
import { assistantBrowser } from '../core/assistant-browser';
import { desktop } from '../platform/bridge';

import { useResearchDock } from './ResearchDesk';

export default function AssistantBrowserBar() {
  const state = useSyncExternalStore(assistantBrowser.subscribe, assistantBrowser.getSnapshot);

  useEffect(() => {
    if (!desktop) return;
    let dispose: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ visible: boolean }>('assistant-browser-visibility', (event) => {
          assistantBrowser.syncExternalVisibility(Boolean(event.payload?.visible));
        }),
      )
      .then((unlisten) => {
        dispose = unlisten;
      })
      .catch(() => {});
    return () => {
      dispose?.();
    };
  }, []);

  const [external,setExternal] = useState(false);
  const {slot,error} = useResearchDock('assistant-browser', state.active, false, {
    mode: !state.windowVisible ? 'quiet' : external ? 'external' : 'embedded',
    manual: state.mode === 'takeover' ? 'assistant-browser' : '',
  });
  useEffect(()=>{ if(!state.active) setExternal(false); },[state.active]);

  if (!state.active) return null;

  const isWaiting = state.mode === 'paused' || state.mode === 'takeover';

  return (
    <aside
      className={`ab-dock ${state.windowVisible && !external ? "ab-wide" : ""} ${isWaiting ? 'is-takeover' : ''}`}
      aria-label="拾途 · 调查助手"
      role="status"
    >
      <header className="ab-head">
        <div className="ab-head-title">
          <span className={`ab-dot ${isWaiting ? 'is-waiting' : 'is-running'}`} />
          <strong>拾途 · 调查助手</strong>
          {state.total > 0 && (
            <span className="ab-progress">
              {Math.min(state.done, state.total)} / {state.total}
            </span>
          )}
        </div>
        <button
          type="button"
          className="ab-icon-btn"
          title="停止调查"
          aria-label="停止调查"
          onClick={() => void assistantBrowser.stop()}
        >
          <X size={15} />
        </button>
      </header>

      <div className="ab-task">
        <div className="ab-task-name">{state.taskTitle}</div>
        {state.taskSubtitle && <div className="ab-task-sub">{state.taskSubtitle}</div>}
      </div>

      {state.takeoverReason && (
        <div className="ab-takeover-banner">
          <ShieldAlert size={15} />
          <span>{state.takeoverReason}</span>
        </div>
      )}

      {state.steps.length > 0 && (
        <ul className="ab-steps">
          {state.steps.slice(-3).map((step) => (
            <li key={step.id} className={`is-${step.status}`}>
              <span className="ab-step-icon" aria-hidden="true">
                {step.status === 'done' ? (
                  <Check size={12} />
                ) : step.status === 'active' ? (
                  <LoaderCircle size={12} className="spin" />
                ) : (
                  <Hand size={12} />
                )}
              </span>
              <span>{step.text}</span>
            </li>
          ))}
        </ul>
      )}

      <div ref={slot} className="ab-preview" hidden={!state.windowVisible || external}>
        {error ? '无法内嵌，可切换到独立窗口' : '正在加载携程页面…'}
      </div>
      <div className="ab-actions">
        {state.windowVisible && <button className="ab-btn-ghost" type="button"
          aria-label={external?'嵌回页面':'独立窗口'} title={external?'嵌回页面':'独立窗口'}
          onClick={()=>setExternal(!external)}>{external?<Minimize2 size={15}/>:<Maximize2 size={15}/>}</button>}
        {isWaiting ? (
          <button
            type="button"
            className="primary ab-btn"
            onClick={() => void assistantBrowser.resume()}
          >
            <Play size={13} /> 继续调查
          </button>
        ) : (
          <>
            <button
              type="button"
              className="secondary ab-btn"
              onClick={() => assistantBrowser.pause()}
            >
              <Pause size={13} /> 暂停
            </button>
            <button
              type="button"
              className="secondary ab-btn"
              onClick={() => void assistantBrowser.requestTakeover()}
            >
              <Hand size={13} /> 我来操作
            </button>
          </>
        )}

        <button
          type="button"
          className="text-button ab-btn-ghost"
          onClick={() => void assistantBrowser.toggleObserve()}
        >
          {state.windowVisible ? (
            <>
              <EyeOff size={13} /> 静心
            </>
          ) : (
            <>
              <Eye size={13} /> 实时
            </>
          )}
        </button>
      </div>
    </aside>
  );
}
