import {
  assistantBrowserOpen,
  assistantBrowserScroll,
  assistantBrowserSetMode,
  assistantBrowserSnapshot,
  desktop,
  type AssistantPageSnapshot,
} from '../platform/bridge';

export type AssistantStepStatus = 'done' | 'active' | 'waiting' | 'error';

export type AssistantStep = {
  id: string;
  text: string;
  status: AssistantStepStatus;
};

export type AssistantRunMode = 'idle' | 'background' | 'observe' | 'paused' | 'takeover';

export type AssistantSessionSnapshot = {
  active: boolean;
  taskTitle: string;
  taskSubtitle: string;
  done: number;
  total: number;
  mode: AssistantRunMode;
  windowVisible: boolean;
  takeoverReason: string;
  currentUrl: string;
  steps: AssistantStep[];
};

const EMPTY_STATE: AssistantSessionSnapshot = {
  active: false,
  taskTitle: '',
  taskSubtitle: '',
  done: 0,
  total: 0,
  mode: 'idle',
  windowVisible: false,
  takeoverReason: '',
  currentUrl: '',
  steps: [],
};

const BLOCKED_URL_RE = /(?:^https?:\/\/(?:pay|cashier|payment|order|orders|my|myctrip|secure)\.|\/(?:pay|payment|cashier|checkout|submitorder|createorder|cancelorder|myorder|orderlist|orders\/|order\/|book\/|booking\/|account\/delete|logout|signout))/i;
const BLOCKED_CLICK_RE = /(?:支付|付款|下单|提交订单|确认支付|立即支付|去付款|微信支付|支付宝|取消订单|退订|删除订单|修改密码|注销账号|退出登录|place order|checkout|pay now)/i;

export function isBlockedAssistantUrl(url: string): boolean {
  return BLOCKED_URL_RE.test(url.trim());
}

export function isBlockedAssistantActionLabel(label: string): boolean {
  return BLOCKED_CLICK_RE.test(label.trim());
}

type Listener = () => void;

export class AssistantBrowserController {
  private state: AssistantSessionSnapshot = { ...EMPTY_STATE };
  private listeners = new Set<Listener>();
  private resumeResolvers: Array<(action: 'resume' | 'cancel') => void> = [];
  private activeAbort: AbortController | null = null;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): AssistantSessionSnapshot => this.state;

  private update(patch: Partial<AssistantSessionSnapshot>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  startSession(opts: {
    taskTitle: string;
    taskSubtitle: string;
    total: number;
    abortController?: AbortController;
  }) {
    if (this.state.active) throw new Error('已有调查正在进行，请先完成或停止当前调查。');
    this.activeAbort = opts.abortController ?? new AbortController();
    this.resumeResolvers = [];
    this.update({
      active: true,
      taskTitle: opts.taskTitle,
      taskSubtitle: opts.taskSubtitle,
      done: 0,
      total: opts.total,
      mode: desktop ? 'observe' : 'background',
      windowVisible: desktop,
      takeoverReason: '',
      currentUrl: '',
      steps: [],
    });
    return this.activeAbort.signal;
  }

  setProgress(done: number, total?: number, taskTitle?: string) {
    this.update({
      done,
      ...(total !== undefined ? { total } : {}),
      ...(taskTitle ? { taskTitle } : {}),
    });
  }

  setCurrentUrl(url: string) {
    this.update({ currentUrl: url });
  }

  setStep(id: string, text: string, status: AssistantStepStatus) {
    const existing = this.state.steps.findIndex((s) => s.id === id);
    const next = [...this.state.steps];
    if (existing >= 0) next[existing] = { id, text, status };
    else next.push({ id, text, status });
    this.update({ steps: next.slice(-5) });
  }

  /** Toggle live observation window while task continues running. */
  async toggleObserve() {
    if (!this.state.active) return;
    const nextVisible = !this.state.windowVisible;
    const nextMode: AssistantRunMode = nextVisible
      ? this.state.mode === 'takeover' || this.state.mode === 'paused'
        ? this.state.mode
        : 'observe'
      : this.state.mode === 'takeover' || this.state.mode === 'paused'
        ? this.state.mode
        : 'background';
    this.update({ windowVisible: nextVisible, mode: nextMode });
    if (desktop) {
      await assistantBrowserSetMode(nextVisible ? (nextMode === 'takeover' ? 'takeover' : 'observe') : 'background').catch(() => {});
    }
  }

  /** Pause automatic execution and bring browser window forward for manual human control. */
  async requestTakeover(reason = '已暂停自动操作，你可以在调查窗口中手动操作，完成后点击「继续调查」。') {
    if (!this.state.active) return;
    this.update({
      mode: 'takeover',
      windowVisible: true,
      takeoverReason: reason,
    });
    if (desktop) {
      await assistantBrowserSetMode('takeover').catch(() => {});
    }
  }

  /** Pause automatic execution without forcing the browser window open. */
  pause() {
    if (!this.state.active || this.state.mode === 'takeover') return;
    this.update({ mode: 'paused', takeoverReason: '已暂停调查，可随时继续或接管操作。' });
  }

  /** Resume execution after pause or human takeover. */
  async resume() {
    if (!this.state.active) return;
    const nextMode: AssistantRunMode = this.state.windowVisible ? 'observe' : 'background';
    this.update({ mode: nextMode, takeoverReason: '' });
    if (desktop) {
      await assistantBrowserSetMode(nextMode).catch(() => {});
    }
    const resolvers = this.resumeResolvers.splice(0);
    for (const resolve of resolvers) resolve('resume');
  }

  /** Cancel current investigation cleanly. */
  async stop() {
    this.activeAbort?.abort();
    const resolvers = this.resumeResolvers.splice(0);
    for (const resolve of resolvers) resolve('cancel');
    this.finishSession();
  }

  /** Called by domain tools before each browser step: waits if user paused or human takeover is active. */
  async waitIfPaused(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new DOMException('已取消调查', 'AbortError');
    if (this.state.mode !== 'paused' && this.state.mode !== 'takeover') return;

    const action = await new Promise<'resume' | 'cancel'>((resolve) => {
      const onAbort = () => resolve('cancel');
      signal?.addEventListener('abort', onAbort, { once: true });
      this.resumeResolvers.push((res) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(res);
      });
    });
    if (action === 'cancel' || signal?.aborted) {
      throw new DOMException('已取消调查', 'AbortError');
    }
  }

  finishSession(keepClosed = true, owner?: AbortSignal) {
    if (owner && this.activeAbort?.signal !== owner) return;
    this.activeAbort = null;
    for (const resolve of this.resumeResolvers.splice(0)) resolve('cancel');
    this.update({ ...EMPTY_STATE });
    if (desktop && keepClosed) {
      void assistantBrowserSetMode('close').catch(() => {});
    }
  }

  syncExternalVisibility(visible: boolean) {
    if (!this.state.active) return;
    this.update({
      windowVisible: visible,
      mode: !visible && this.state.mode === 'observe' ? 'background' : this.state.mode,
    });
  }
}

export const assistantBrowser = new AssistantBrowserController();

/**
 * Domain helper (Stage 03): Open a Ctrip hotel page in the Assistant Browser with exact check-in/out dates,
 * trigger seamless human takeover if login/verification appears, scroll to hydrate dynamic room cards,
 * and return the full readable snapshot for structured room/price extraction.
 */
export async function readCtripHotelViaAssistant(
  url: string,
  hotelQuery: { checkIn?: string; checkOut?: string; adults?: number; rooms?: number },
  signal?: AbortSignal,
  label?: string,
): Promise<AssistantPageSnapshot> {
  if (isBlockedAssistantUrl(url)) {
    throw new Error('出于安全边界，调查助手禁止访问订单或支付页面。');
  }

  await assistantBrowser.waitIfPaused(signal);
  const tag = label ? `「${label}」` : '酒店详情';
  assistantBrowser.setStep('open', `打开携程${tag}（${hotelQuery.checkIn || ''} – ${hotelQuery.checkOut || ''}）`, 'active');
  assistantBrowser.setCurrentUrl(url);

  let verifying = false;
  while (true) {
    await assistantBrowser.waitIfPaused(signal);
    const opened = await assistantBrowserOpen(url, {
      show: false,
      hotelQuery,
    });
    await assistantBrowser.waitIfPaused(signal);
    let snapshot = opened.snapshot;
    if (!opened.needsTakeover && !snapshot.needsTakeover) {
      assistantBrowser.setStep('open', '已打开酒店详情', 'done');
      assistantBrowser.setStep('rooms', '正在读取房型与报价', 'active');
      await assistantBrowser.waitIfPaused(signal);
      await assistantBrowserScroll('down', 680).catch(() => {});
      await assistantBrowser.waitIfPaused(signal);
      snapshot = await assistantBrowserSnapshot();
      await assistantBrowser.waitIfPaused(signal);
      if (!snapshot.needsTakeover) {
        if (!snapshot.text?.trim() || snapshot.error) throw new Error('未能读取酒店详情');
        if (verifying) assistantBrowser.setStep('verify', '已重新读取酒店页面', 'done');
        assistantBrowser.setStep('rooms', '已读取酒店页面，正在核对报价', 'done');
        return snapshot;
      }
    }

    if (!assistantBrowser.getSnapshot().active) throw new DOMException('已取消调查', 'AbortError');
    const reason = verifying ? '页面仍需验证，请完成后继续，或停止本次调查。'
      : snapshot.takeoverReason || opened.takeoverReason || '请在调查窗口完成登录或验证。';
    assistantBrowser.setStep('verify', reason, 'waiting');
    await assistantBrowser.requestTakeover(reason);
    await assistantBrowser.waitIfPaused(signal);
    verifying = true;
    assistantBrowser.setStep('verify', '正在重新检查登录和验证状态', 'active');
  }
}
