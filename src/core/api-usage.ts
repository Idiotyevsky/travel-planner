import { z } from 'zod';
import { callPrice, formatCost } from './api-pricing';
import { dispatchPolicySchema, hostAdmissionSchema } from './provider-dispatch';

export const apiPolicySchema = z.enum(['economy', 'balanced', 'thorough']);
export type ApiPolicy = z.infer<typeof apiPolicySchema>;
export const apiPolicies = {
  economy: { label: '节约', modelCalls: 14, serviceCalls: 30, pageChars: 3000, evidenceChars: 12000 },
  balanced: { label: '常规', modelCalls: 24, serviceCalls: 60, pageChars: 5000, evidenceChars: 24000 },
  thorough: { label: '深入', modelCalls: 36, serviceCalls: 100, pageChars: 8000, evidenceChars: 40000 },
} as const;
const count = z.number().int().nonnegative().nullable();
export const apiCallSchema = z.object({
  id: z.string(), operation: z.string(), stage: z.string(), model: z.string().optional(),
  status: z.enum(['running', 'success', 'error', 'cancelled', 'cached']),
  startedAt: z.string().datetime(), durationMs: z.number().nonnegative(), inputChars: z.number().nonnegative(),
  inputTokens: count, outputTokens: count, cacheHitTokens: count,
  pricingVersion: z.enum(['flash-cny-2026-10-25', 'deepseek-cny-2026-10-27']).optional(),
  dispatched: z.boolean().optional(),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  toolInvocationId: z.string().uuid().optional(),
  dispatchPolicy: dispatchPolicySchema.optional(),
  hostAdmission: hostAdmissionSchema.optional(),
  pricingAt: z.string().datetime().optional(),
  searchCharged: z.boolean().default(false),
  failure: z.object({ code: z.string(), error: z.string(), failed: z.literal(true), retryable: z.boolean(), retryAfter: z.number().optional(), retryAtMs: z.number().int().safe().nonnegative().optional(), outcome: z.enum(['not_completed', 'unknown']), affectedScope: z.string().optional() }).optional(),
});
export const apiRunSchema = z.object({
  id: z.string(), tripId: z.string().optional(), title: z.string().max(160), kind: z.enum(['requirements', 'planning', 'adjustment', 'places', 'routes', 'media', 'weather']),
  policy: apiPolicySchema, status: z.enum(['running', 'completed', 'limited', 'cancelled', 'failed', 'interrupted']),
  limits: z.object({ modelCalls: z.number().int().positive(), serviceCalls: z.number().int().positive() }).optional(),
  startedAt: z.string().datetime(), updatedAt: z.string().datetime(), finishedAt: z.string().datetime().optional(),
  limitReason: z.string().max(300).optional(), persistenceError: z.string().max(300).optional(),
  calls: z.array(apiCallSchema).max(1000),
});
export type ApiCall = z.infer<typeof apiCallSchema>;
export type ApiRun = z.infer<typeof apiRunSchema>;
export const holdsApiAllowance = (call: ApiCall) => call.status !== 'cached' && (call.status === 'running' || call.dispatched !== false);
export const isPricedFlash = (model?: string) => /^deepseek-(?:flash|v4(?:\.1)?-flash(?:-\w+)*)$/.test(model || '');

export function parseReportedUsage(raw: unknown) {
  const data = raw as { model?: unknown; usage?: Record<string, unknown> } | null;
  const integer = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const usage = data?.usage;
  const inputTokens = integer(usage?.prompt_tokens), outputTokens = integer(usage?.completion_tokens);
  const reportedHit = integer(usage?.prompt_cache_hit_tokens ?? (usage?.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens);
  const reportedMiss = integer(usage?.prompt_cache_miss_tokens);
  const cacheHitTokens = inputTokens === null ? null : reportedHit !== null && reportedHit <= inputTokens && (reportedMiss === null || reportedHit + reportedMiss === inputTokens) ? reportedHit : reportedHit === null && reportedMiss !== null && reportedMiss <= inputTokens ? inputTokens - reportedMiss : null;
  return { inputTokens, outputTokens, cacheHitTokens, model: typeof data?.model === 'string' ? data.model : undefined };
}

export function applyProviderAccounting(call: ApiCall, value: unknown, observedAt: number) {
  if (call.operation === 'chat') {
    const created = (value as { created?: unknown } | null)?.created;
    if (typeof created === 'number' && Number.isSafeInteger(created) && created > 0 && created * 1000 <= observedAt + 60000 && created * 1000 >= Date.parse(call.startedAt) - 60000) {
      call.pricingAt = new Date(created * 1000).toISOString();
    }
    const usage = parseReportedUsage(value);
    Object.assign(call, usage, { model: usage.model || call.model });
    if (isPricedFlash(call.model) || /^deepseek-v4-pro(?:-\w+)*$/.test(call.model || '')) call.pricingVersion = 'deepseek-cny-2026-10-27';
  }
  const data = value as { provider?: string; results?: unknown[] } | null;
  call.searchCharged = call.operation === 'search' && data?.provider === 'DeepSeek Search' && !!data.results?.length;
}

/** Calculate each recorded request with its applicable price and Beijing time band. */
export function usageTotals(runs: ApiRun[]) {
  const unique = new Map<string, ApiRun>();
  for (const run of runs) { const old = unique.get(run.id); if (!old || run.updatedAt >= old.updatedAt) unique.set(run.id, run); }
  const calls = [...unique.values()].flatMap(run => [...new Map(run.calls.map(call => [call.id, call])).values()]);
  const sent = calls.filter(call => call.status !== 'cached' && call.dispatched !== false);
  const models = sent.filter(call => call.operation === 'chat');
  let modelUnits = 0n, priced = 0;
  const pendingReasons: Record<string, number> = {};
  for (const call of models) {
    const price = callPrice(call);
    if (price.units === null) { pendingReasons[price.reason] = (pendingReasons[price.reason] || 0) + 1; continue; }
    modelUnits += price.units; priced++;
  }
  const searches = sent.filter(call => call.searchCharged).length;
  return {
    calls, stages: [...new Set(sent.map(call => call.stage))].map(stage => ({ stage, models: models.filter(call => call.stage === stage).length, tokens: models.filter(call => call.stage === stage).reduce((n,c) => n + (c.inputTokens ?? 0) + (c.outputTokens ?? 0), 0) })),
    unsent: calls.filter(call => call.dispatched === false && call.status !== 'cached').length,
    failed: sent.filter(call => call.status === 'error').length, running: sent.filter(call => call.status === 'running').length,
    cancelled: sent.filter(call => call.status === 'cancelled').length,
    reportedModels: models.filter(call => call.inputTokens !== null && call.outputTokens !== null).length,
    servicesByType: [...new Set(sent.filter(call => call.operation !== 'chat').map(call => call.operation))].map(operation => ({ operation, count: sent.filter(call => call.operation === operation).length })),
    modelCalls: models.length, services: sent.filter(call => call.operation !== 'chat').length,
    cached: calls.filter(call => call.status === 'cached').length,
    inputTokens: models.reduce((sum, call) => sum + (call.inputTokens ?? 0), 0), outputTokens: models.reduce((sum, call) => sum + (call.outputTokens ?? 0), 0),
    hitTokens: models.reduce((sum, call) => sum + (call.cacheHitTokens ?? 0), 0),
    unknownUsage: models.filter(call => call.inputTokens === null || call.outputTokens === null).length,
    unknownCache: models.filter(call => call.inputTokens !== null && call.cacheHitTokens === null).length,
    unpricedModels: models.length - priced, pricedModels: priced, modelCost: formatCost(modelUnits), pendingReasons,
    totalCost: formatCost(modelUnits + BigInt(searches) * 500000n),
    successfulSearches: searches, searchCost: formatCost(BigInt(searches) * 500000n),
  };
}

export function mergeApiRuns(current: ApiRun[] = [], incoming: ApiRun[] = []): ApiRun[] {
  const runs = new Map(current.map(run => [run.id, run]));
  incoming.forEach(run => { const old = runs.get(run.id); if (!old || run.updatedAt >= old.updatedAt) runs.set(run.id, run); });
  return [...runs.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt)).slice(-50);
}
