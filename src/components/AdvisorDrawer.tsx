import { motionAllowed } from './motion';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Compass, LoaderCircle, RotateCcw, Send, Square, X } from 'lucide-react';
import type { SavedTrip } from '../core/types';
import type { AdvisorMessage, AdvisorProgress } from '../core/travel-advisor-agent';

const QUICK_PROMPTS = [
  '把这一天的节奏放轻松一点',
  '推荐今晚周边的地道风味和街巷走法',
  '帮我看看这一天路线顺不顺、有没有绕路',
  '如果下雨，这一天怎么换成室内备选？',
];

/** Render inline **bold** and `code` cleanly as safe React nodes (zero raw asterisks). */
function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /\*\*(.+?)\*\*|`([^`]+)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenRe.exec(text))) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    if (match[1] !== undefined) {
      nodes.push(<strong key={key++}>{match[1]}</strong>);
    } else if (match[2] !== undefined) {
      nodes.push(<code key={key++} className="advisor-inline-code">{match[2]}</code>);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

/** Editorial serif prose renderer for advisor replies: subheadings, bullet/numbered lists, paragraphs. */
function AdvisorProse({ text }: { text: string }) {
  const rawLines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let key = 0;
  let i = 0;

  while (i < rawLines.length) {
    const line = rawLines[i].trim();
    if (!line) {
      i++;
      continue;
    }

    // Markdown heading (`### Title`) or standalone bold heading (`**顺路吃法（17:30 出园后）**`)
    const mdHeading = /^#{1,4}\s+(.+)$/.exec(line);
    const boldHeading = /^\*\*([^*]{2,48})\*\*[：:]?$/.exec(line);
    if (mdHeading || boldHeading) {
      const title = (mdHeading?.[1] || boldHeading?.[1] || '').replace(/\*\*/g, '').trim();
      blocks.push(<h4 key={key++} className="advisor-prose-h">{title}</h4>);
      i++;
      continue;
    }

    // Bullet list (`- item`, `• item`, `* item`)
    if (/^(?:[-•*])\s+/.test(line)) {
      const items: string[] = [];
      while (i < rawLines.length) {
        const cur = rawLines[i].trim();
        const m = /^(?:[-•*])\s+(.+)$/.exec(cur);
        if (!m) break;
        items.push(m[1]);
        i++;
      }
      blocks.push(
        <ul key={key++} className="advisor-prose-ul">
          {items.map((item, idx) => <li key={idx}>{renderInline(item)}</li>)}
        </ul>,
      );
      continue;
    }

    // Numbered list (`1. item`, `1、item`)
    if (/^\d+[.、)]\s+/.test(line)) {
      const items: { num: string; body: string }[] = [];
      while (i < rawLines.length) {
        const cur = rawLines[i].trim();
        const m = /^(\d+)[.、)]\s+(.+)$/.exec(cur);
        if (!m) break;
        items.push({ num: m[1].padStart(2, '0'), body: m[2] });
        i++;
      }
      blocks.push(
        <ol key={key++} className="advisor-prose-ol">
          {items.map((item, idx) => (
            <li key={idx}>
              <span className="advisor-ol-num">{item.num}</span>
              <span>{renderInline(item.body)}</span>
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Regular paragraph (merge consecutive plain lines until blank line or list/heading)
    const paraLines: string[] = [line];
    i++;
    while (i < rawLines.length) {
      const next = rawLines[i].trim();
      if (!next || /^#{1,4}\s+/.test(next) || /^\*\*[^*]{2,48}\*\*[：:]?$/.test(next) || /^(?:[-•*]|\d+[.、)])\s+/.test(next)) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push(<p key={key++} className="advisor-prose-p">{renderInline(paraLines.join(''))}</p>);
  }

  return <div className="advisor-prose">{blocks}</div>;
}

function summarizeToolTrace(trace?: string[]): string | null {
  if (!trace?.length) return null;
  if (trace.includes('inspect_trip_details') && trace.includes('apply_scoped_itinerary_edit')) {
    return '已核对行程细节并完成局部改写';
  }
  if (trace.includes('inspect_trip_details')) return '已结合行程细节核对';
  if (trace.includes('apply_scoped_itinerary_edit')) return '已局部调整日程';
  return null;
}

export default function AdvisorDrawer({
  trip,
  activeDayIndex,
  messages,
  busy,
  progress,
  initialPrompt,
  onSend,
  onSteer,
  onAbort,
  onUndo,
  onClose,
}: {
  trip: SavedTrip;
  activeDayIndex: number;
  messages: AdvisorMessage[];
  busy: boolean;
  progress?: AdvisorProgress | null;
  initialPrompt?: string;
  onSend: (text: string) => Promise<void>;
  onSteer?: (text: string) => void;
  onAbort?: () => void;
  onUndo: (undoId: string) => Promise<void>;
  onClose: () => void;
}) {
  const [input, setInput] = useState(initialPrompt || '');
  const [undoing, setUndoing] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const activeDay = trip.plan.days[activeDayIndex];

  useEffect(() => {
    if (initialPrompt) setInput(initialPrompt);
  }, [initialPrompt]);

  useEffect(() => {
    const list = scrollRef.current;
    if (!list || !followEnd.current) return;
    list.scrollTo({ top: list.scrollHeight, behavior: motionAllowed() ? 'smooth' : 'instant' });
  }, [messages.length, busy, progress?.label]);

  const submit = async (text = input) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    followEnd.current = true;
    setInput('');
    if (busy) {
      onSteer?.(trimmed);
      return;
    }
    await onSend(trimmed);
  };

  const handleUndo = async (undoId: string) => {
    if (undoing) return;
    setUndoing(undoId);
    try { await onUndo(undoId); }
    finally { setUndoing(null); }
  };

  return (
    <div className="advisor-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="advisor-drawer" role="dialog" aria-label="常驻旅行顾问">
        <header className="advisor-head">
          <div>
            <h2>旅行顾问</h2>
            {activeDay && (
              <small>第 {activeDayIndex + 1} 天 · {activeDay.theme}</small>
            )}
          </div>
          <button type="button" className="icon-button" aria-label="关闭旅行顾问" onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        <div className="advisor-messages" ref={scrollRef} onScroll={event => {
          const list = event.currentTarget;
          followEnd.current = list.scrollHeight - list.scrollTop - list.clientHeight < 72;
        }}>
          {messages.length === 0 && (
            <div className="advisor-welcome">
              <p>可以咨询在地风味与雨天备选，或直接告诉我你想怎么改这一天，修改支持一键撤回。</p>
              <div className="advisor-quick-list">
                {QUICK_PROMPTS.map(prompt => (
                  <button key={prompt} type="button" className="advisor-quick-chip" onClick={() => void submit(prompt)}>
                    <span>{prompt}</span>
                    <ArrowRight size={13} aria-hidden />
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map(msg => {
            const traceLabel = msg.role === 'assistant' ? summarizeToolTrace(msg.toolTrace) : null;
            return (
              <div key={msg.id} className={`advisor-bubble role-${msg.role}`}>
                {msg.role === 'assistant' && (
                  <div className="advisor-card-kicker">
                    <span className="advisor-card-brand"><Compass size={12} aria-hidden /> 拾途顾问</span>
                    {traceLabel && <span className="advisor-trace-tag">{traceLabel}</span>}
                  </div>
                )}
                <div className="advisor-bubble-body">
                  {msg.role === 'assistant' ? <AdvisorProse text={msg.content} /> : msg.content}
                </div>
                {msg.editSummary && (
                  <div className={`advisor-edit-receipt ${msg.undone ? 'is-undone' : ''}`}>
                    <span>{msg.undone ? `已撤回：${msg.editSummary}` : `已应用修改：${msg.editSummary}`}</span>
                    {msg.undoId && !msg.undone && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={undoing === msg.undoId}
                        onClick={() => void handleUndo(msg.undoId!)}
                      >
                        <RotateCcw size={13} aria-hidden />
                        {undoing === msg.undoId ? '撤回中…' : '撤回'}
                      </button>
                    )}
                  </div>
                )}
                {msg.followUps && msg.followUps.length > 0 && (
                  <div className="advisor-followups">
                    {msg.followUps.map(follow => (
                      <button key={follow} type="button" onClick={() => void submit(follow)} disabled={busy}>
                        <span>{follow}</span>
                        <ArrowRight size={12} aria-hidden />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {busy && (
            <div className="advisor-bubble role-assistant is-loading">
              <LoaderCircle size={15} className="spin" aria-hidden />
              <span>{progress?.label || '正在结合当前行程思考并整理方案…'}</span>
              {onAbort && (
                <button type="button" className="advisor-stop-btn" onClick={onAbort} title="停止本次思考">
                  <Square size={10} aria-hidden /> 停止
                </button>
              )}
            </div>
          )}
        </div>

        <form
          className="advisor-input-bar"
          onSubmit={e => { e.preventDefault(); void submit(); }}
        >
          <textarea
            rows={2}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder={busy ? '思考中，可随时输入插话纠偏（如：保留拙政园）…' : '输入问题或修改想法，例如：把第 2 天上午改松一点…'}
            maxLength={1000}
          />
          <button
            type="submit"
            className="primary small"
            disabled={!input.trim() || (busy && !onSteer)}
            aria-label={busy ? '中途插话纠偏' : '发送给旅行顾问'}
            title={busy ? '中途插话纠偏' : '发送'}
          >
            <Send size={15} />
          </button>
        </form>
      </aside>
    </div>
  );
}
