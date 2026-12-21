import { request } from '../platform/bridge';
import type { Operation } from './types';
import { apiPolicies, applyProviderAccounting, holdsApiAllowance, type ApiCall, type ApiPolicy, type ApiRun } from './api-usage';
import { toolFailure } from './tool-result';
import { definitelyNotAdmitted, type ApiDispatch, type HostAdmission } from './provider-dispatch';
import { interruptedTool, type ToolExecution } from './tool-execution';
import { maxProviderTimeMs } from './provider-rate-limit';

export class ApiLimitError extends Error { constructor(message: string) { super(message); this.name = 'ApiLimitError'; } }
type RequestOptions = { stage?: string; essential?: boolean; fresh?: boolean; keepModels?: number; tool?: ToolExecution };
export type ProviderReplay = {
  read: (digest: string, stage: string, operation: Operation, toolInvocationId?: string) => { value: unknown; observedAt: string } | undefined;
  write: (digest: string, value: unknown, observedAt: string, stage: string, operation: Operation, toolInvocationId?: string) => void;
};
const cacheable = new Set<Operation>(['search', 'read_page', 'amap_poi', 'amap_nearby', 'amap_geocode', 'amap_weather', 'open_meteo', 'amap_route', 'amap_route_detail']);
const stable = (value: unknown): string => JSON.stringify(value, (_, child) => child && typeof child === 'object' && !Array.isArray(child) ? Object.fromEntries(Object.keys(child).sort().map(key => [key, child[key]])) : child);

/** One user operation has one shared allowance, including every model/tool substep. */
export class ApiSession {
  readonly run: ApiRun;
  readonly limits: { modelCalls: number; serviceCalls: number; pageChars: number; evidenceChars: number; label: string };
  private reserved = 0;
  private reservedServices = 0;
  private cache = new Map<string, Promise<unknown>>();
  private observations = new Map<string, string>();
  private failures = new Map<string, number>();
  private accountFailure?: string;
  private onUpdate?: (run: ApiRun) => void | Promise<void>;
  private write: Promise<void> = Promise.resolve();
  constructor(kind: ApiRun['kind'], title: string, policy: ApiPolicy = 'balanced', tripId?: string, onUpdate?: (run: ApiRun) => void | Promise<void>, restored?: ApiRun, private dispatch: ApiDispatch = (operation, payload, signal) => request(operation, payload, signal), private replay?: ProviderReplay, private hostAdmission?: HostAdmission) {
    const now = new Date().toISOString(); this.limits = { ...apiPolicies[restored?.policy || policy], ...restored?.limits }; this.onUpdate = onUpdate;
    this.run = { id: crypto.randomUUID(), tripId, kind, title: title.slice(0, 160), policy, limits: { modelCalls: this.limits.modelCalls, serviceCalls: this.limits.serviceCalls }, status: 'running', startedAt: now, updatedAt: now, calls: [] };
    if (restored) {
      Object.assign(this.run, structuredClone(restored), { status: 'running' }); delete this.run.finishedAt;
      for (const call of this.run.calls) if (call.status === 'running') {
        const reservedOnly = !!call.requestDigest && call.dispatched === false;
        if (!reservedOnly && call.dispatched === false) delete call.dispatched;
        call.status = 'error';
        call.failure = { code: 'interrupted', failed: true, retryable: reservedOnly, error: reservedOnly ? '上次仅预留额度，尚未派发请求。' : '执行回执未保存，结果未知；不自动重发。', outcome: reservedOnly ? 'not_completed' : 'unknown', affectedScope: call.stage };
      }
    }
  }
  snapshot(): ApiRun { return structuredClone(this.run); }
  observationTime(operation: Operation, payload: unknown) { return this.observations.get(`${operation}:${stable(payload)}`); }
  reserveForResult(calls: number) { this.reserved = Math.min(Math.max(0, calls), this.limits.modelCalls); }
  reserveForMap(calls: number) { this.reservedServices = Math.min(Math.max(0, calls), this.limits.serviceCalls); }
  availableModels() { return this.accountFailure?0:Math.max(0, this.limits.modelCalls - this.run.calls.filter(call => call.operation === 'chat' && holdsApiAllowance(call)).length); }
  researchModels() { return Math.max(0, this.availableModels() - this.reserved); }
  availableServices(essential = false) { return Math.max(0, this.limits.serviceCalls - (essential ? 0 : this.reservedServices) - this.run.calls.filter(call => call.operation !== 'chat' && holdsApiAllowance(call)).length); }
  private emit() {
    this.run.updatedAt = new Date().toISOString();
    if (this.onUpdate) { try { this.write = Promise.resolve(this.onUpdate(this.snapshot())); } catch (error) { this.write = Promise.reject(error); } void this.write.catch(() => {}); }
  }
  async flush() { await this.write; }
  finish(status: 'completed' | 'cancelled' | 'failed' = 'completed') { this.run.status = status!=='cancelled'&&this.accountFailure?'failed':status !== 'cancelled' && this.run.limitReason ? 'limited' : status; this.run.finishedAt = new Date().toISOString(); this.emit(); }
  private limit(message: string): never {
    if (!this.run.limitReason?.includes(message)) this.run.limitReason = this.run.limitReason ? `${this.run.limitReason}\n${message}` : message;
    this.emit(); throw new ApiLimitError(message);
  }
  private checkRateAllowance(operation: Operation, digest: string) {
    let attempts = 0, retryAtMs = 0;
    for (const call of this.run.calls) {
      if (call.operation !== operation) continue;
      if (call.requestDigest === digest && call.status === 'success') attempts = 0;
      const failure = call.failure;
      if (failure?.code !== 'rate_limit' || failure.outcome !== 'not_completed') continue;
      const recorded = failure.retryAtMs ?? (failure.retryable ? Date.parse(call.startedAt) + call.durationMs + (failure.retryAfter ?? 400) : 0);
      if (Number.isFinite(recorded)) retryAtMs = Math.max(retryAtMs, recorded);
      if (failure.retryable && call.dispatched !== false && call.requestDigest === digest) attempts++;
    }
    if (attempts >= 2) throw new ApiLimitError('本次任务的同一请求已收到两次明确限流，已停止自动重试。');
    const retryAfter = retryAtMs - Date.now();
    if (retryAfter > 0) throw Object.assign(new Error('服务仍在限流等待期，请稍后继续。'), { status: 429, retryAtMs, retryAfter });
  }
  async request(operation: Operation, payload: unknown, signal: AbortSignal, options: RequestOptions = {}): Promise<unknown> {
    signal.throwIfAborted();
    const stage = options.stage || this.run.kind;
    const input = stable(payload), key = `${operation}:${input}`;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    const requestDigest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    signal.throwIfAborted();
    const toolInvocationId = options.tool?.id;
    const makeCall = (status: ApiCall['status']): ApiCall => ({ id: crypto.randomUUID(), operation, stage, status, model: operation === 'chat' && payload && typeof payload === 'object' ? String((payload as { model?: unknown }).model || '') : undefined, startedAt: new Date().toISOString(), durationMs: 0, dispatched: false, requestDigest, toolInvocationId, inputChars: input.length, inputTokens: null, outputTokens: null, cacheHitTokens: null, searchCharged: false });
    const canCache = cacheable.has(operation);
    const persisted = this.replay?.read(requestDigest, stage, operation, toolInvocationId);
    if (persisted) {
      // Re-running deterministic parsing after a restart uses the durable response.
      // The original call continues to carry the billable usage.
      this.observations.set(key, persisted.observedAt);
      if (canCache) this.cache.set(key, Promise.resolve(persisted.value));
      if (!this.run.calls.some(call => call.requestDigest === requestDigest && call.stage === stage && call.toolInvocationId === toolInvocationId && call.status === 'cached')) {
        this.run.calls.push(makeCall('cached')); this.emit(); await this.flush();
      }
      signal.throwIfAborted();
      return persisted.value;
    }
    if (options.tool?.recovery && !this.run.calls.some(call => call.requestDigest === requestDigest && call.stage === stage && call.operation === operation &&
      call.toolInvocationId === toolInvocationId && !!call.hostAdmission && call.failure?.outcome === 'not_completed' &&
      (call.dispatched === false || call.failure.code === 'rate_limit' && call.failure.retryable))) throw interruptedTool();
    if (this.accountFailure && (operation === 'chat' || operation === 'search')) throw new Error(this.accountFailure + '；本轮已停止后续模型和搜索请求，已有资料保留。处理账号问题后可继续任务。');
    if (this.run.calls.some(call => call.operation === operation && call.failure?.outcome === 'unknown' &&
        (call.failure.code === 'interrupted' && (call.requestDigest === requestDigest || call.stage === stage && (operation === 'chat' || !call.requestDigest)) ||
         this.replay && call.dispatched === true && call.requestDigest === requestDigest))) {
      throw new Error('上次请求可能已发出，回执未知，已停止自动重复调用。资料已保留；确认重新执行时请发起新操作。');
    }
    const cached = canCache && !options.fresh && this.cache.get(key);
    if (cached) {
      const value = await cached; signal.throwIfAborted();
      const observedAt = this.observations.get(key);
      if (toolInvocationId && observedAt) this.replay?.write(requestDigest, value, observedAt, stage, operation, toolInvocationId);
      this.run.calls.push(makeCall('cached')); this.emit();
      if (toolInvocationId && this.replay) await this.flush();
      return value;
    }
    this.checkRateAllowance(operation, requestDigest);
    if (this.run.status === 'completed') { this.run.status = 'running'; delete this.run.finishedAt; }
    const models = this.run.calls.filter(call => call.operation === 'chat' && holdsApiAllowance(call)).length;
    const services = this.run.calls.filter(call => call.operation !== 'chat' && holdsApiAllowance(call)).length;
    // Each allowance is independent. Exhausted research services must not block
    // model calls reserved for turning the collected evidence into a result.
    if (operation === 'chat' && models >= this.limits.modelCalls) this.limit(`本次操作的 ${this.limits.modelCalls} 次模型额度已用完，保留已取得的资料和方案。`);
    if (operation === 'chat' && options.keepModels && models >= this.limits.modelCalls - options.keepModels) throw new ApiLimitError('剩余模型额度用于每日行程与必要验收，综合比较停止新增请求，已有证据和暂选保留。');
    if (operation === 'chat' && !options.essential && models >= this.limits.modelCalls - this.reserved) throw new ApiLimitError('已使用可分配的模型额度，剩余额度用于整理方案。');
    if (operation !== 'chat' && services >= this.limits.serviceCalls) this.limit(`本次操作的 ${this.limits.serviceCalls} 次外部服务额度已用完，保留已取得的资料。`);
    if (operation !== 'chat' && !options.essential && services >= this.limits.serviceCalls - this.reservedServices) throw new ApiLimitError('剩余外部服务额度已预留给主要地点和实际路线，请基于已有网页整理方案。');
    if ((this.failures.get(key) || 0) >= 2) throw new ApiLimitError('完全相同的查询已连续失败两次，请更换条件或来源；已有资料已保留。');
    const reservation = operation === 'chat' ? 'reserved' : 'reservedServices';
    const call = makeCall('running'), started = Date.now();
    call.dispatchPolicy = { essential: !!options.essential, reservedModels: this.reserved, reservedServices: this.reservedServices, keepModels: Math.max(0, Math.min(options.keepModels || 0, this.limits.modelCalls)) };
    call.hostAdmission = this.hostAdmission;
    const usedReservation = !!options.essential && this[reservation] > 0;
    if (usedReservation) this[reservation]--;
    this.run.calls.push(call); this.emit();
    const pending = (async () => {
      let dispatched = false;
      try {
        // Persist dispatch intent before the external request, including on a resumed run.
        if (this.onUpdate) await this.flush();
        signal.throwIfAborted();
        // Native model requests cannot be recalled once sent. Collect their real usage
        // even if cancellation arrives, then prevent the cancelled result being adopted.
        call.dispatched = true; call.pricingAt = new Date().toISOString(); this.emit();
        if (this.onUpdate) await this.flush();
        signal.throwIfAborted();
        dispatched = true;
        const value = await this.dispatch(operation, payload, operation === 'chat' ? undefined : signal, { id: call.id, input });
        const receivedAt = Date.now();
        applyProviderAccounting(call, value, receivedAt);
        if (!signal.aborted) {
          const observedAt = new Date(receivedAt).toISOString();
          this.replay?.write(requestDigest, value, observedAt, stage, operation, toolInvocationId);
          this.observations.set(key, observedAt);
        }
        call.status = signal.aborted ? 'cancelled' : 'success'; this.failures.delete(key); return value;
      } catch (error) {
        if (definitelyNotAdmitted(error)) dispatched = false;
        call.dispatched = dispatched;
        call.status = signal.aborted ? 'cancelled' : 'error';
        call.failure = { ...toolFailure(error, options.stage), ...(!dispatched ? { outcome: 'not_completed' as const, retryable: false } : {}) };
        if (call.failure.code === 'rate_limit' && call.failure.retryable && call.failure.retryAtMs === undefined) {
          call.failure.retryAtMs = Math.min(maxProviderTimeMs, Date.now() + Math.ceil(call.failure.retryAfter ?? 400));
        }
        if (!dispatched && usedReservation) this[reservation]++;
        if (call.failure.code === 'account' && (operation === 'chat' || operation === 'search')) this.accountFailure = call.failure.error;
        if (dispatched) this.failures.set(key, (this.failures.get(key) || 0) + 1);
        this.cache.delete(key);
        throw error;
      }
      finally { call.durationMs = Date.now() - started; this.emit(); if (this.onUpdate) await this.flush(); }
    })();
    if (canCache) this.cache.set(key, pending);
    const value = await pending; signal.throwIfAborted(); return value;
  }
}
