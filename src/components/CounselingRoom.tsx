import { ChatText } from './counseling/ChatText';
import { MemoryControl } from './TravelPreferences';
import { applyPreferences, preferenceHints, learnPreferences, changePreference } from '../core/travel-preferences';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, BookOpen, Plus, Trash2, X, LoaderCircle } from 'lucide-react';
import { COUNSELING_STYLES, runCounselingTurn } from '../core/destination-advisor';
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
import { emptyDraft, type SavedTrip, type Settings, type TripDraft } from '../core/types';
import { Gallery, photo, sceneFor, localIdeas, sceneName } from './counseling/Scenes';
import { Ideas } from './counseling/Ideas';
import { Review } from './counseling/Review';

type View = 'chat' | 'gallery' | 'ideas' | 'review';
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
  trips=[],
  base,
  onApply,
  onOpenSettings,
  switching,
}: {
  settings: Settings;
  trips?:SavedTrip[];
  base?: TripDraft;
  onApply: (draft: TripDraft) => void;
  onOpenSettings: () => void;
  switching: boolean;
}) {
  const [view, show] = useState<View>('chat');
  const [memory, setMemory] = useState(loadTravelerMemory);
  const [footprints, setFootprints] = useState<FootprintsStore>(loadFootprints);
  const [sessionRejected, setSessionRejected] = useState<string[]>([]);
  const [sessions, setSessions] = useState(loadCounselSessions);
  const [session, setSession] = useState(() => createNewCounselSession(memory.preferredStyle));
  const [temporary, setTemporary] = useState(false);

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
  const [partial,stream]=useState('');
  const [status,report]=useState('');
  const [focus,inspect]=useState<DestinationProposal>();
  const [copied,markCopied]=useState('');
  const editor=useRef<HTMLTextAreaElement>(null);
  const archive=useRef<HTMLElement>(null);
  const [editing,edit]=useState(false);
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
  }, [session.messages, view,partial,busy]);

  function stop() {
    stream('');report('');
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setError('');
  }
  function reset(next: CounselSession, mode: View, privateChat = false) {
    stop();
    inspect(undefined);edit(false);
    returnToIdea.current = null;
    setUnread(false);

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
  function start(mode: 'chat' | 'gallery', privateChat = false) {
    reset(createNewCounselSession(memory.preferredStyle), mode, privateChat);
  }
  function persist(next: CounselSession) {
    setSession(next);
    if (!temporary) setSessions((prev) => upsertCounselSession(prev, next));
  }
  async function respond(current: CounselSession, regenerate = false) {
    if (!connected || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    stream('');report('正在想…');
    setBusy(true);
    setError('');
    try {
      const latestFootprints = loadFootprints();
      const response = await runCounselingTurn({
        history: current.messages,
        focus,
        allowLearning:enabled&&!regenerate,
        onText:text=>{if(!controller.signal.aborted)stream(text);},
        onStatus:text=>{if(!controller.signal.aborted){stream('');report(text);}},
        tripHistory:enabled?trips.filter(t=>t.kind==='ai').slice(0,40).map(t=>({
          title:t.plan.title,destination:t.draft.destination,date:t.draft.startDate,
        })):undefined,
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
        footprints: !enabled ? undefined : latestFootprints,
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
        regenerate || temporary || !enabled || memoryMode(latest) !== memoryMode(memory),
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

      }
    } catch {
      if (!controller.signal.aborted) setError('回复失败，请检查模型连接或重试。');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        stream('');report('');setBusy(false);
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
  function sendInput(recommend = false) {
    const words = input.trim();
    send(recommend ? [words, '请直接推荐几个地方。'].filter(Boolean).join(' ') : words);
  }
  function send(text: string, keepInput = false) {
    if (!connected || pending.current || !text.trim()) return;
    const now = new Date().toISOString();
    const history=editing?session.messages.slice(0,session.messages.map(m=>m.role).lastIndexOf('user')):session.messages;
    const next: CounselSession = {
      ...session,
      ...(editing?{intent:undefined,insights:[]}:{}),
      updatedAt: now,
      gentlePrompts: [],
      title: history.length ? session.title : text.trim().slice(0,26),
      messages: [
        ...history,
        { id: crypto.randomUUID(), createdAt: now, role: 'user', content: text.trim() },
      ],
    };
    followChat.current = true;
    persist(next);

    if (!keepInput) setInput('');
    show('chat');
    edit(false);
    void respond(next);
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
      send(`${item.city}我已经去过了，请帮我换一个还没去过的地方。`, true);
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
      send(`${item.city}先不考虑，请帮我换一个别的地方。`, true);
    }
  }
  function erase() {
    if (removeId === session.id) reset(createNewCounselSession(memory.preferredStyle), 'chat');
    setSessions(deleteCounselSession(sessions, removeId));
    if (forget)
      setMemory(saveTravelerMemory({ ...memory, traits: memory.traits.filter((t) => t.sessionId !== removeId) }));
    remove('');
    alsoForget(false);
  }
  const back: View = view === 'review' ? 'ideas' : 'chat';
  const openArchive = () => {
    remove('');
    alsoForget(false);
    drawer.current?.showModal();
    drawer.current?.querySelector('.counsel-drawer-body')?.scrollTo(0,0);
  };
  return (
    <div className="cr">
      <header className="cr-bar">
        {view==='chat' ? <button onClick={()=>{openArchive();archive.current?.scrollIntoView();}}>
          <BookOpen size={17}/> 历史对话
        </button> : <button onClick={()=>{stop();show(back);}}><ArrowLeft/>{back==='ideas'?'返回推荐':'继续聊聊'}</button>}
        {temporary && <button onClick={()=>start('chat')}>临时对话 · 退出</button>}
        <div className="cr-row">
          <button onClick={() => start('chat', temporary)}>
              <Plus />
              新对话
            </button>
          <button onClick={openArchive}>
            <BookOpen />
            我的档案
          </button>
        </div>
      </header>
      {view === 'chat' && !session.messages.length && !temporary && !memory.mode && memory.remember !== false && (
        <details className="pref-strip">
          <summary>记住你的旅行偏好？ · 当前为每次询问</summary>
          <MemoryControl memory={memory} change={setMemory} />
        </details>
      )}
      {view === 'ideas' && memoryFeedback(session.messages.at(-1)?.changes)}
      {view === 'gallery' && (
        <Gallery
          page={galleryPage}
          setPage={setGalleryPage}
          picks={picks}
          setPicks={setPicks}
          skip={() => show('chat')}
          next={() => {
            if (connected)
              send('我向往' + picks.map(sceneName).join('、') + '。', true);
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
              if (connected) send(s, true);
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
        <section className={'counsel-room cr-chat'+(focus?' cr-focused':'')+(session.messages.length?'':' cr-empty')}>
          <div className="counsel-canvas">
            <div className="counsel-stream" aria-live="polite">
              {!session.messages.length && (
                <div className="cr-opening">
                  <img className="cr-horizon" src={photo(15)} alt=""/>
                  <h1>最近，想聊点什么？</h1>
                  {connected && <p>聊聊生活，或者一起想想下一趟去哪。</p>}
                  {connected && !temporary && sessions[0] && <button className="cr-resume" onClick={()=>reset(sessions[0],'chat')}>继续上次 · {sessions[0].title} →</button>}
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
                  {msg.role==='user'?<div className="counsel-user-letter">{msg.content}</div>:<ChatText text={msg.content}/>}
                  {memoryFeedback(msg.changes)}
                  {!!msg.proposals?.length && <>
                    <div className="cr-places">{msg.proposals.map((p,i)=>
                      <button key={p.city+i} aria-pressed={p.city===focus?.city} onClick={()=>{setItems(msg.proposals!);inspect(p);}}>
                        <img src={photo(sceneFor(p))} alt=""/><strong>{p.city}</strong><span>{p.tagline}</span>
                      </button>)}</div>
                    <button className="cr-link" disabled={busy} onClick={()=>{setItems(msg.proposals!);show('ideas');}}>查看完整提案 →</button>
                  </>}
                  {!busy && <div className="cr-row cr-actions">
                    <button onClick={async()=>{try{await navigator.clipboard.writeText(msg.content);markCopied(msg.id);}catch{setError('复制失败，请选中文字复制。');}}}>{copied===msg.id?'已复制':'复制'}</button>
                    {msg.role==='user' && msg===session.messages[session.messages.map(m=>m.role).lastIndexOf('user')] && <button onClick={()=>{edit(true);setInput(msg.content);editor.current?.focus();}}>编辑</button>}
                    {msg.role==='assistant' && msg===session.messages.at(-1) && session.messages.at(-2)?.role==='user' &&
                      <button disabled={!connected||editing} onClick={()=>void respond({...session,messages:session.messages.slice(0,-1)},true)}>重新回答</button>}
                  </div>}
                </div>
              ))}
              {busy && partial && <ChatText text={partial}/>}
              {busy && (
                <div role="status" className="cr-row">
                  <LoaderCircle className="spin" size={16} />
                  {partial?'正在回复…':status}<button onClick={stop}>停止</button>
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
              {editing && <small>发送后将替换上一轮对话 <button onClick={()=>{edit(false);setInput('');}}>取消编辑</button></small>}
              {focus && <small>正在聊 · {focus.city} <button onClick={()=>inspect(undefined)}>结束</button></small>}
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
              {!busy && !input && !session.messages.length && (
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
                  <textarea ref={editor}
                    rows={2}
                    maxLength={12000}
                    placeholder={focus?'继续聊聊'+focus.city+'…':'想到什么，就说什么。'}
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
                    disabled={busy || !input.trim()}
                    aria-label="发送"
                  >
                    <ArrowUp size={18} />
                  </button>
                </form>
              )}
              <div className="cr-row">
                {!session.messages.length && connected && <button onClick={()=>{setInput('这个周末，我想');editor.current?.focus();}}>周末去哪</button>}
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
                  {!enabled ? '仅将本次对话发送给所选模型。' : '可参考档案、偏好和足迹，按需查阅旅行计划。'}
                </small>
              )}
            </footer>
          </div>
          {focus && <aside className="cr-place-panel" aria-label="目的地详情">
            <button aria-label="关闭详情" onClick={()=>inspect(undefined)}><X size={18}/></button>
            <img src={photo(sceneFor(focus))} alt="旅行意象"/>
            <small>{focus.region} · 意象配图</small><h2>{focus.city}</h2>
            <p>{focus.soulNote}</p>
            {[focus.highlights?.join(' · '),focus.seasonFit,focus.transitHint,focus.budgetHint,focus.daySketch].map((v,i)=>v&&<p key={i}>{v}</p>)}
            <p>留意 · {focus.honestCaveat}</p>
            <div className="cr-row"><button onClick={()=>toggle(focus)}>{saved.some(s=>s.city===focus.city)?'已收藏':'想去'}</button>
            <button disabled={busy} onClick={()=>{markVisitedIdea(focus);inspect(undefined);}}>去过</button>
            <button className="primary" disabled={busy} onClick={()=>{select(focus);show('review');}}>开始规划</button></div>
          </aside>}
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
            <section ref={archive}>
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
