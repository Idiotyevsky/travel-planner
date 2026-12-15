import { MemoryControl } from './TravelPreferences';
import { applyPreferences, preferenceHints, learnPreferences, changePreference } from '../core/travel-preferences';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, BookOpen, Plus, Trash2, X, LoaderCircle } from 'lucide-react';
import { COUNSELING_STYLES, getCounselingStyle, runCounselingTurn } from '../core/destination-advisor';
import {
  loadFootprints,
  recordRecentRecommendations,
  saveFootprints,
  setFootprintStatus,
  toggleWantFootprint,
  type FootprintsStore,
} from '../core/travel-footprints';
import { prepareIntent } from '../core/counsel-intent';
import { canUseLlm } from '../core/providers';
import {
  addMemoryTrait,
  createNewCounselSession,
  deleteCounselSession,
  hasProfileInfo,
  memoryMode,
  type MemoryChange,
  loadCounselSessions,
  loadTravelerMemory,
  profileSummaryLine,
  removeMemoryTrait,
  saveTravelerMemory,
  upsertCounselSession,
  proposalStripSchema,
  type CounselSession,
  type DestinationProposal,
} from '../core/traveler-memory';
import { emptyDraft, type Settings, type TripDraft } from '../core/types';
import { Gallery, Welcome, localIdeas, sceneName } from './counseling/Scenes';
import { Ideas } from './counseling/Ideas';
import { Review } from './counseling/Review';

type View = 'welcome' | 'chat' | 'gallery' | 'ideas' | 'review';
const savedKey = 'shitu:counsel-saved:v1';
function bookmarks() {
  try {
    return proposalStripSchema.array().parse(JSON.parse(localStorage.getItem(savedKey) || '[]'));
  } catch {
    return [];
  }
}

export default function CounselingRoom({
  settings,
  base,
  onApply,
  onOpenSettings,
  switching,
}: {
  settings: Settings;
  base?: TripDraft;
  onApply: (draft: TripDraft) => void;
  onOpenSettings: () => void;
  switching: boolean;
}) {
  const [view, show] = useState<View>('welcome');
  const [memory, setMemory] = useState(loadTravelerMemory);
  const [footprints, setFootprints] = useState<FootprintsStore>(loadFootprints);
  const [sessionRejected, setSessionRejected] = useState<string[]>([]);
  const [sessions, setSessions] = useState(loadCounselSessions);
  const [session, setSession] = useState(() => createNewCounselSession(memory.preferredStyle));
  const [temporary, setTemporary] = useState(false);
  const [direct, setDirect] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [galleryPage, setGalleryPage] = useState(0);
  const [picks, setPicks] = useState<number[]>([]);
  const [items, setItems] = useState<DestinationProposal[]>([]);
  const [selected, select] = useState<DestinationProposal>();
  const [saved, setSaved] = useState(bookmarks);
  const [trait, setTrait] = useState('');
  const enabled = !temporary && memoryMode(memory) !== 'off';
  const [offset, setOffset] = useState(0);
  const [removeId, remove] = useState('');
  const [forget, alsoForget] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const connected = canUseLlm(settings, 'fast');
  const style = getCounselingStyle(session.style);
  const home = !enabled ? '' : memory.profile.homeCity;
  const from = session.intent?.origin || base?.origin || home;
  useEffect(() => () => pending.current?.abort(), []);
  const returnToIdea = useRef<{ y: number; button: HTMLElement | null } | null>(null);
  const followChat = useRef(true);
  const [unread, setUnread] = useState(false);
  useLayoutEffect(() => {
    if (view === 'ideas' && returnToIdea.current) {
      const { y, button } = returnToIdea.current;
      returnToIdea.current = null;
      window.scrollTo(0, y);
      button?.focus({ preventScroll: true });
    } else {
      window.scrollTo(0, 0);
    }
    if (view === 'chat') followChat.current = true;
  }, [view]);
  useEffect(() => {
    if (view !== 'chat') return;
    const track = () => {
      followChat.current = document.documentElement.scrollHeight - window.innerHeight - window.scrollY < 96;
      if (followChat.current) setUnread(false);
    };
    window.addEventListener('scroll', track, { passive: true });
    return () => window.removeEventListener('scroll', track);
  }, [view]);
  useLayoutEffect(() => {
    if (view !== 'chat' || !session.messages.length) return;
    if (followChat.current) {
      end.current?.scrollIntoView({ block: 'nearest' });
      setUnread(false);
    } else if (session.messages.at(-1)?.role === 'assistant') setUnread(true);
  }, [session.messages, view]);

  // Personalize opening greeting when entering a fresh chat with a filled profile (React 19 StrictMode safe).
  useEffect(() => {
    if (
      view !== 'chat' ||
      !connected ||
      !enabled ||
      direct ||
      session.messages.length > 0 ||
      !hasProfileInfo(memory)
    ) {
      return;
    }
    void respond(session, false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, session.id, connected, temporary, direct]);

  function stop() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setError('');
  }
  function reset(next: CounselSession, mode: View, privateChat = false) {
    stop();
    returnToIdea.current = null;
    setUnread(false);
    setDirect(false);
    setInput('');
    setGalleryPage(0);
    setPicks([]);
    setItems([]);
    setOffset(0);
    setSessionRejected([]);
    setFootprints(loadFootprints());
    select(undefined);
    setTemporary(privateChat);
    setSession(next);
    show(mode);
    drawer.current?.close();
  }
  function start(mode: 'chat' | 'gallery' | 'discover', privateChat = false) {
    const fresh = createNewCounselSession(memory.preferredStyle);
    reset(fresh, mode === 'discover' ? 'chat' : mode, privateChat);
    if (mode === 'discover') {
      if (!connected) {
        const latestFp = loadFootprints();
        const picked = localIdeas([], 0, latestFp, []);
        setItems(picked);
        setFootprints(saveFootprints(recordRecentRecommendations(latestFp, picked.map((p) => p.city))));
        show('ideas');
      } else setDirect(true);
    }
  }
  function persist(next: CounselSession) {
    setSession(next);
    if (!temporary) setSessions((prev) => upsertCounselSession(prev, next));
  }
  async function respond(current: CounselSession, autoOpenIdeas = false) {
    if (!connected || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const latestFootprints = loadFootprints();
      const response = await runCounselingTurn({
        history: current.messages,
        existingInsights: current.insights,
        intent: current.intent,
        memory: !enabled
          ? {
              ...memory,
              traits: [],
              customCounselorNote: '',
              profile: { homeCity: '', identity: '', usualCompanion: '', bio: '' },
            }
          : memory,
        footprints: temporary ? undefined : latestFootprints,
        sessionRejected,
        style: current.style,
        settings,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const now = new Date().toISOString();
      const latest = loadTravelerMemory();
      const last = current.messages.at(-1);
      const learned = learnPreferences(
        latest,
        last?.role === 'user' ? last.content : '',
        response.longTermTraits,
        current.id,
        temporary || !enabled || memoryMode(latest) !== memoryMode(memory),
      );
      if (latest !== learned.memory) {
        const updated = saveTravelerMemory(learned.memory);
        const stored = loadTravelerMemory();
        if (learned.changes.some((c) => c.status === 'saved' && !stored.traits.some((t) => t.id === c.trait.id))) {
          learned.changes.forEach((c) => {
            c.status = 'pending';
          });
          setError('偏好未保存，请检查本地存储空间。');
        } else setMemory(updated);
      }
      const next: CounselSession = {
        ...current,
        updatedAt: now,
        title: response.sessionTitle || current.title,
        intent: response.intent ?? current.intent,
        insights: response.insights,
        gentlePrompts: response.gentlePrompts,
        messages: [
          ...current.messages,
          {
            role: 'assistant',
            id: crypto.randomUUID(),
            createdAt: now,
            content: response.reply,
            proposals: response.proposals,
            changes: learned.changes,
          },
        ],
      };
      persist(next);

      if (response.proposals?.length) {
        setItems(response.proposals);
        if (!temporary) {
          setFootprints(
            saveFootprints(
              recordRecentRecommendations(
                loadFootprints(),
                response.proposals.map((p) => p.city),
              ),
            ),
          );
        }
        if (autoOpenIdeas && followChat.current) show('ideas');
      }
    } catch {
      if (!controller.signal.aborted) setError('回复失败，请检查模型连接或重试。');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  function actOnMemory(change: MemoryChange, action: 'accept' | 'undo' | 'dismiss') {
    if (temporary || busy) return;
    setError('');
    if (action !== 'dismiss') {
      const next = changePreference(loadTravelerMemory(), change, action);
      if (!next) {
        setError('偏好已变更或已满，请在我的档案中调整。');
        return;
      }
      setMemory(saveTravelerMemory(next));
    }
    persist({
      ...session,
      messages: session.messages.map((m) => ({
        ...m,
        changes: m.changes?.map((c) =>
          c.trait.id === change.trait.id
            ? { ...c, status: action === 'accept' ? 'saved' : action === 'undo' ? 'undone' : 'dismissed' }
            : c,
        ),
      })),
    });
  }
  function memoryFeedback(changes?: MemoryChange[]) {
    if (!enabled) return null;
    return changes?.map((c) => {
      if (c.status === 'dismissed' || c.status === 'undone') return null;
      const saved = c.status === 'saved';
      if (saved && !memory.traits.some((t) => t.id === c.trait.id)) return null;
      if (!saved && memory.traits.some((t) => t.text === c.trait.text)) return null;
      return (
        <div key={c.trait.id} className="pref-feedback">
          <span>
            {saved ? (c.previous ? '已更新' : '已记住') : '要记住吗？'}「{c.trait.text}」
          </span>
          <button type="button" disabled={busy} onClick={() => actOnMemory(c, saved ? 'undo' : 'accept')}>
            {saved ? '撤销' : '记住'}
          </button>
          {!saved && (
            <button type="button" disabled={busy} onClick={() => actOnMemory(c, 'dismiss')}>
              忽略
            </button>
          )}
        </div>
      );
    });
  }
  function sendInput(recommend = direct) {
    const words = input.trim();
    send(recommend ? [words, '请直接推荐几个地方。'].filter(Boolean).join(' ') : words, false, recommend);
  }
  function send(text: string, keepInput = false, autoOpenIdeas = false) {
    if (!connected || pending.current || !text.trim()) return;
    const now = new Date().toISOString();
    const next: CounselSession = {
      ...session,
      updatedAt: now,
      gentlePrompts: [],
      title: session.messages.length ? session.title : '旅行对话 · ' + new Date().toLocaleDateString(),
      messages: [
        ...session.messages,
        { id: crypto.randomUUID(), createdAt: now, role: 'user', content: text.trim() },
      ],
    };
    followChat.current = true;
    persist(next);
    setDirect(false);
    if (!keepInput) setInput('');
    show('chat');
    void respond(next, autoOpenIdeas);
  }
  function toggle(item: DestinationProposal) {
    const res = toggleWantFootprint(loadFootprints(), item.city, item.region);
    setFootprints(saveFootprints(res.store));
    const next = res.active
      ? [item, ...saved.filter((s) => s.city !== item.city)]
      : saved.filter((s) => s.city !== item.city);
    try {
      localStorage.setItem(savedKey, JSON.stringify(next));
      setSaved(next);
    } catch {
      setError('收藏失败，请检查本地存储空间。');
    }
  }
  function markVisitedIdea(item: DestinationProposal) {
    const res = setFootprintStatus(loadFootprints(), item.city, 'visited', item.region);
    const updatedFp = saveFootprints(res.store);
    setFootprints(updatedFp);
    const nextRejected = [...new Set([...sessionRejected, item.city])];
    setSessionRejected(nextRejected);
    const remaining = items.filter((p) => p.city !== item.city);
    if (remaining.length > 0) {
      setItems(remaining);
    } else if (!connected) {
      const fresh = localIdeas(picks, offset + 1, updatedFp, nextRejected);
      setOffset(offset + 1);
      setItems(fresh);
    } else {
      send(`${item.city}我已经去过了，请帮我换一个还没去过的地方。`, true, true);
    }
  }
  function swapOneIdea(item: DestinationProposal) {
    const nextRejected = [...new Set([...sessionRejected, item.city])];
    setSessionRejected(nextRejected);
    if (!connected) {
      const nextOffset = offset + 1;
      const fresh = localIdeas(picks, nextOffset, loadFootprints(), nextRejected);
      setOffset(nextOffset);
      setItems(fresh);
      setFootprints(saveFootprints(recordRecentRecommendations(loadFootprints(), fresh.map((p) => p.city))));
    } else {
      send(`${item.city}先不考虑，请帮我换一个别的地方。`, true, true);
    }
  }
  function erase() {
    if (removeId === session.id) reset(createNewCounselSession(memory.preferredStyle), 'welcome');
    setSessions(deleteCounselSession(sessions, removeId));
    if (forget)
      setMemory(saveTravelerMemory({ ...memory, traits: memory.traits.filter((t) => t.sessionId !== removeId) }));
    remove('');
    alsoForget(false);
  }
  const back: View = view === 'review' ? 'ideas' : view === 'gallery' || view === 'ideas' ? 'chat' : 'welcome';
  const openArchive = () => {
    remove('');
    alsoForget(false);
    drawer.current?.showModal();
  };
  return (
    <div className="cr">
      <header className="cr-bar">
        {view !== 'welcome' && (
          <button
            onClick={() => {
              if (back === 'welcome') reset(createNewCounselSession(memory.preferredStyle), 'welcome');
              else {
                stop();
                show(back);
              }
            }}
          >
            <ArrowLeft />
            {back === 'welcome' ? '心旅室' : back === 'ideas' ? '返回推荐' : '继续聊聊'}
          </button>
        )}
        {temporary && <small>临时对话 · 不存档</small>}
        <div className="cr-row">
          {view !== 'welcome' && (
            <button onClick={() => start('chat', temporary)}>
              <Plus />
              新对话
            </button>
          )}
          <button onClick={openArchive}>
            <BookOpen />
            我的档案
          </button>
        </div>
      </header>
      {view === 'welcome' && !memory.mode && memory.remember !== false && (
        <details className="pref-strip">
          <summary>记住你的旅行偏好？ · 当前为每次询问</summary>
          <MemoryControl memory={memory} change={setMemory} />
        </details>
      )}
      {view === 'ideas' && memoryFeedback(session.messages.at(-1)?.changes)}
      {view === 'welcome' && (
        <Welcome recent={sessions[0]} resume={() => reset(sessions[0], 'chat')} start={(mode) => start(mode)} />
      )}
      {view === 'gallery' && (
        <Gallery
          page={galleryPage}
          setPage={setGalleryPage}
          picks={picks}
          setPicks={setPicks}
          skip={() => show('chat')}
          next={() => {
            if (connected)
              send('我向往' + picks.map(sceneName).join('、') + '。请推荐几个合适的地方。', true, true);
            else {
              const latestFp = loadFootprints();
              const picked = localIdeas(picks, 0, latestFp, sessionRejected);
              setItems(picked);
              setOffset(0);
              setFootprints(saveFootprints(recordRecentRecommendations(latestFp, picked.map((p) => p.city))));
              show('ideas');
            }
          }}
        />
      )}
      {(view === 'ideas' || view === 'review') && items.length > 0 && (
        <div hidden={view === 'review'}>
          <Ideas
            visible={view === 'ideas'}
            key={items.map((i) => i.city).join()}
            items={items}
            settings={settings}
            draft={{ ...prepareIntent(base || emptyDraft(), items[0], session.intent, home), origin: from }}
            choose={(p) => {
              returnToIdea.current = { y: window.scrollY, button: document.activeElement as HTMLElement | null };
              select(p);
              show('review');
            }}
            connected={connected}
            saved={saved}
            footprints={footprints}
            toggle={toggle}
            onMarkVisited={markVisitedIdea}
            onSwapOne={swapOneIdea}
            feedback={(s) => {
              if (connected) send(s, true, true);
              else {
                const nextOffset = offset + 3;
                const latestFp = loadFootprints();
                const picked = localIdeas(picks, nextOffset, latestFp, sessionRejected);
                setOffset(nextOffset);
                setItems(picked);
                setFootprints(saveFootprints(recordRecentRecommendations(latestFp, picked.map((p) => p.city))));
              }
            }}
            askAbout={(p) => {
              send(
                `我对「${p.city}」有点心动，能再多跟我聊聊它的真实体验、节奏和可能需要注意的地方吗？`,
                false,
                false,
              );
            }}
          />
        </div>
      )}
      {view === 'review' && selected && (
        <Review
          seed={prepareIntent(
            base ||
              (enabled
                ? applyPreferences(emptyDraft(), preferenceHints(memory))
                : { ...emptyDraft(), preferences: [] }),
            selected,
            session.intent,
            home,
          )}
          days={session.intent?.days}
          existing={!!base}
          busy={switching}
          apply={onApply}
        />
      )}
      {view === 'chat' && (
        <section className="counsel-room">
          <div className="counsel-canvas">
            <div className="counsel-stream" aria-live="polite">
              {!session.messages.length && (
                <div className="cr-opening">
                  <span className="cr-eyebrow">心旅室 · {style.name}</span>
                  <h1>{connected ? (direct ? '想找个怎样的地方？' : style.openingHint) : '先看看风景吧。'}</h1>
                  {!connected && (
                    <>
                      <p>连接模型后就能聊天。也可以直接浏览本地精选。</p>
                      <div className="cr-row">
                        <button className="primary" onClick={() => show('gallery')}>
                          浏览本地风景
                        </button>
                        <button onClick={onOpenSettings}>连接模型</button>
                      </div>
                    </>
                  )}
                </div>
              )}
              {session.messages.map((msg) => (
                <div key={msg.id} className={'counsel-turn role-' + msg.role}>
                  <div className={msg.role === 'user' ? 'counsel-user-letter' : 'cr-reply'}>{msg.content}</div>
                  {memoryFeedback(msg.changes)}
                  {!!msg.proposals?.length && (
                    <button
                      disabled={busy}
                      className="cr-chat-proposals"
                      onClick={() => {
                        setItems(msg.proposals!);
                        show('ideas');
                      }}
                    >
                      {msg.proposals.map((p) => p.city).join(' · ')} — 查看详细提案对比 →
                    </button>
                  )}
                </div>
              ))}
              {busy && (
                <div role="status" className="cr-row">
                  <LoaderCircle className="spin" size={16} />
                  正在想…<button onClick={stop}>停止</button>
                </div>
              )}
              {error && session.messages.at(-1)?.role !== 'user' && <p role="alert">{error}</p>}
              {!busy && session.messages.at(-1)?.role === 'user' && (
                <div className="cr-row">
                  {error || '对话已暂停'}
                  <button onClick={() => (connected ? void respond(session) : onOpenSettings())}>
                    {connected ? '重试' : '连接模型'}
                  </button>
                </div>
              )}
              <div ref={end} />
            </div>
            <footer className="counsel-composer">
              {unread && (
                <button
                  className="cr-latest"
                  onClick={() => {
                    followChat.current = true;
                    setUnread(false);
                    end.current?.scrollIntoView({ block: 'end' });
                  }}
                >
                  查看新回复 ↓
                </button>
              )}
              {!busy && !input && (
                <div className="cr-row">
                  {session.gentlePrompts.map((p) => (
                    <button key={p} onClick={() => send(p)}>
                      {p}
                    </button>
                  ))}
                </div>
              )}
              {connected && (
                <form
                  className="counsel-input-bar"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendInput();
                  }}
                >
                  <textarea
                    rows={2}
                    maxLength={800}
                    placeholder={direct ? '比如，南京出发，周末两天，想去看海。' : '想到什么，就说什么。'}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        sendInput();
                      }
                    }}
                  />
                  <button
                    className="primary small"
                    disabled={busy || (!direct && !input.trim())}
                    aria-label="发送"
                  >
                    <ArrowUp size={18} />
                  </button>
                </form>
              )}
              <div className="cr-row">
                <button disabled={busy} onClick={() => show('gallery')}>
                  看看风景
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    if (connected) sendInput(true);
                    else {
                      setItems(localIdeas(picks));
                      show('ideas');
                    }
                  }}
                >
                  直接推荐
                </button>
                <button onClick={openArchive}>偏好</button>
              </div>
              {connected && (
                <small>
                  {!enabled ? '仅将本次对话发送给所选模型。' : '对话、个人档案和启用的偏好会发送给所选模型。'}
                </small>
              )}
            </footer>
          </div>
        </section>
      )}
      {view !== 'chat' && error && <p role="alert">{error}</p>}
      {view === 'gallery' && connected && (
        <small>
          {!enabled
            ? '仅将选择和本次对话发送给所选模型。'
            : '查看推荐会将选择、对话、档案和已启用的偏好发送给所选模型。'}
        </small>
      )}
      <dialog
        ref={drawer}
        className="cr-dialog"
        aria-label="我的档案"
        onClick={(e) => {
          if (e.target === e.currentTarget) drawer.current?.close();
        }}
      >
        <aside className="counsel-drawer">
          <header className="counsel-drawer-head">
            <h2>我的档案</h2>
            <button aria-label="关闭档案" onClick={() => drawer.current?.close()}>
              <X />
            </button>
          </header>
          <div className="counsel-drawer-body">
            <section>
              <div className="cr-row">
                <strong>{profileSummaryLine(memory.profile) || '关于我'}</strong>
                <button onClick={onOpenSettings}>编辑档案</button>
              </div>
              <button className="cr-link" onClick={() => start('chat', true)}>
                开启临时对话 →
              </button>
              <p>不读取档案，不保存对话。主动收藏和确认的草稿仍会保存。</p>
            </section>
            <section>
              <h3>对话风格</h3>
              <div className="counsel-style-pills">
                {COUNSELING_STYLES.map((s) => (
                  <button
                    key={s.id}
                    disabled={busy}
                    aria-pressed={s.id === session.style}
                    className={s.id === session.style ? 'is-active' : ''}
                    onClick={() => {
                      const next = { ...session, style: s.id };
                      if (session.messages.length) persist(next);
                      else setSession(next);
                      if (!temporary) setMemory(saveTravelerMemory({ ...memory, preferredStyle: s.id }));
                    }}
                  >
                    <strong>{s.name}</strong>
                    <small>{s.tagline}</small>
                  </button>
                ))}
              </div>
              {!temporary && (
                <input
                  aria-label="对话方式"
                  placeholder="希望我怎样和你聊天？"
                  maxLength={160}
                  defaultValue={memory.customCounselorNote}
                  onBlur={(e) => setMemory(saveTravelerMemory({ ...memory, customCounselorNote: e.target.value }))}
                />
              )}
            </section>
            {!!session.insights.length && (
              <section>
                <h3>这次的想法</h3>
                {session.insights.map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
              </section>
            )}
            <section>
              <h3>我的旅行偏好</h3>
              <MemoryControl memory={memory} change={setMemory} />
              {memory.traits.map((t) => (
                <div className="cr-row" key={t.id}>
                  {t.text}
                  <button aria-label={'移除' + t.text} onClick={() => setMemory(removeMemoryTrait(memory, t.id))}>
                    <X />
                  </button>
                </div>
              ))}
              <form
                className="cr-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (memory.traits.length >= 30) {
                    setError('已保存 30 条偏好，请先整理旧记录。');
                    drawer.current?.close();
                    return;
                  }
                  setMemory(addMemoryTrait(memory, { text: trait, category: 'general' }));
                  setTrait('');
                }}
              >
                <input
                  maxLength={80}
                  value={trait}
                  onChange={(e) => setTrait(e.target.value)}
                  placeholder="添加旅行偏好"
                />
                <button disabled={trait.trim().length < 2}>添加</button>
              </form>
            </section>
            {!!saved.length && (
              <section>
                <h3>收藏的去处</h3>
                {saved.map((p) => (
                  <div className="cr-row" key={p.city}>
                    <button
                      onClick={() => {
                        stop();
                        setItems([p]);
                        show('ideas');
                        drawer.current?.close();
                      }}
                    >
                      {p.city} · {p.tagline}
                    </button>
                    <button aria-label={'取消收藏' + p.city} onClick={() => toggle(p)}>
                      <X />
                    </button>
                  </div>
                ))}
              </section>
            )}
            <section>
              <h3>历史对话</h3>
              {!sessions.length && <p>还没有保存的对话。</p>}
              {sessions.map((s) => (
                <div key={s.id}>
                  <div className="cr-row">
                    <button onClick={() => reset(s, 'chat')}>
                      {s.title} · {s.messages.length} 条
                    </button>
                    <button
                      aria-label={'删除' + s.title}
                      onClick={() => {
                        remove(s.id);
                        alsoForget(false);
                      }}
                    >
                      <Trash2 />
                    </button>
                  </div>
                  {removeId === s.id && (
                    <div>
                      {memory.traits.some((t) => t.sessionId === s.id) && (
                        <label>
                          <input type="checkbox" checked={forget} onChange={(e) => alsoForget(e.target.checked)} />{' '}
                          一并删除关联偏好
                        </label>
                      )}
                      <div className="cr-row">
                        <button onClick={erase}>确认删除</button>
                        <button onClick={() => remove('')}>取消</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </section>
          </div>
        </aside>
      </dialog>
    </div>
  );
}
