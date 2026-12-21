import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { apiPolicies, type ApiRun } from '../src/core/api-usage';
import { dispatchPolicySchema } from '../src/core/provider-dispatch';
import type { ProviderRateLimit } from '../src/core/provider-rate-limit';

const operations = new Set(['chat', 'search', 'read_page', 'amap_poi', 'amap_nearby', 'amap_geocode', 'amap_weather', 'open_meteo', 'amap_route', 'amap_route_detail']);
const permitSchema = z.object({ id: z.string().min(1).max(100), input: z.string() });
const invalid = () => new DispatchConflict('调用参数与已保存的派发意图不符。', 'invalid_input');
const unknown = () => new DispatchConflict('这次调用已有派发许可，回执可能仍在返回，请保留已有成果。', 'interrupted', false);

export class DispatchConflict extends Error {
  constructor(message: string, readonly code: string, readonly notAdmitted = true) { super(message); }
}

export class DispatchCooldown extends DispatchConflict {
  constructor(readonly retryAtMs: number) { super('服务仍在限流等待期，请稍后继续。', 'rate_limit'); }
}

export type DispatchRecord = {
  runId: string; id: string; operation: string; stage: string; digest: string; admittedAt: string;
  modelLimit: number; serviceLimit: number; receipt?: 'success' | 'rejected' | 'unknown';
  reply?: { observedAtMs: number; value?: unknown };
  rateLimit?: { observedAtMs: number; rejection: ProviderRateLimit };
};

export function providerReply(records: DispatchRecord[], auxiliary: boolean, observedAtMs: number, value: unknown): NonNullable<DispatchRecord['reply']> {
  const [single, total] = auxiliary ? [5_000_000, 24_000_000] : [1_500_000, 8_000_000];
  const size = (body: unknown) => body === undefined ? 0 : Buffer.byteLength(JSON.stringify(body));
  const bytes = size(value);
  const used = records.reduce((sum, record) => sum + size(record.reply?.value), 0);
  return bytes <= single && bytes + used <= total ? { observedAtMs, value } : { observedAtMs };
}

export function dispatchReceipt(error: unknown): 'rejected' | 'unknown' {
  return error && typeof error === 'object' && 'status' in error && [401, 402, 403, 429].some(status => status === error.status) ? 'rejected' : 'unknown';
}

export function assertUnusedDispatch(records: DispatchRecord[], permit: unknown) {
  const parsed = permitSchema.safeParse(permit);
  if (parsed.success && records.some(call => call.id === parsed.data.id)) throw unknown();
}

export function admitDispatch(records: DispatchRecord[], runId: string, usage: ApiRun | undefined, operation: string, payload: unknown, permit: unknown, owner?: string): DispatchRecord {
  const parsed = permitSchema.safeParse(permit);
  if (!parsed.success || !operations.has(operation) || Buffer.byteLength(parsed.data.input) > 2_000_000) throw invalid();
  const { id, input } = parsed.data;
  let normalized: unknown;
  try { normalized = JSON.parse(input); } catch { throw invalid(); }
  if (!isDeepStrictEqual(normalized, payload)) throw invalid();
  const calls = usage?.calls || [];
  const current = calls.find(call => call.id === id);
  const digest = createHash('sha256').update(`${operation}:${input}`).digest('hex');
  if (!usage || !current || new Set(calls.map(call => call.id)).size !== calls.length || current.status !== 'running' || current.dispatched !== true ||
      current.operation !== operation || current.requestDigest !== digest || !current.stage || Buffer.byteLength(current.stage) > 160) throw invalid();
  if (owner !== undefined && (current.hostAdmission?.kind !== 'preview' || current.hostAdmission.token !== owner)) {
    throw new DispatchConflict('派发意图属于上一次执行，请从当前任务重新核对。', 'interrupted');
  }
  const policy = dispatchPolicySchema.safeParse(current.dispatchPolicy);
  if (!policy.success) throw invalid();
  const { essential, reservedModels, reservedServices, keepModels } = policy.data;
  const model = operation === 'chat';
  const defaults = apiPolicies[usage.policy];
  let modelLimit = Math.min(defaults.modelCalls, usage.limits?.modelCalls ?? defaults.modelCalls);
  let serviceLimit = Math.min(defaults.serviceCalls, usage.limits?.serviceCalls ?? defaults.serviceCalls);
  let spent = 0;
  let retryAtMs = 0;
  let limited = 0;
  const seen = new Set<string>();
  for (const call of records) {
    seen.add(call.id);
    modelLimit = Math.min(modelLimit, call.modelLimit);
    serviceLimit = Math.min(serviceLimit, call.serviceLimit);
    if ((call.operation === 'chat') === model) spent++;
    if (call.operation !== operation) continue;
    if (call.rateLimit) retryAtMs = Math.max(retryAtMs, call.rateLimit.rejection.retryAtMs);
    if (call.digest !== digest) continue;
    if (call.receipt === 'success') limited = 0;
    else if (call.receipt === 'rejected') { if (call.rateLimit) limited++; }
    else throw unknown();
  }
  if (limited >= 2) throw new DispatchConflict('本次任务的同一请求已收到两次明确限流，已停止自动重试。', 'limit');
  if (retryAtMs > Date.now()) throw new DispatchCooldown(retryAtMs);
  for (const call of calls) {
    if (call.id === id || seen.has(call.id) || call.status === 'cached' || call.dispatched === false || call.status === 'running' && call.dispatchPolicy) continue;
    if ((call.operation === 'chat') === model) spent++;
    const known = call.status === 'success' || call.status === 'error' && call.failure?.outcome === 'not_completed';
    if (!known && call.operation === operation && call.requestDigest === digest) throw unknown();
  }
  const allowed = model ? modelLimit - Math.max(keepModels, essential ? 0 : reservedModels) : serviceLimit - (essential ? 0 : reservedServices);
  if (spent >= allowed) throw new DispatchConflict('本阶段的调用额度已用完，已保留取得的资料。', 'limit');
  return { runId, id, operation, stage: current.stage, digest, admittedAt: new Date().toISOString(), modelLimit, serviceLimit };
}
