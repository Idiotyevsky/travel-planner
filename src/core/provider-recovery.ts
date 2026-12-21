import { z } from 'zod';
import type { ProviderReplay } from './api-session';
import { applyProviderAccounting, type ApiCall } from './api-usage';
import type { RunPersistence } from './planning-run';
import { hostAdmissionSchema } from './provider-dispatch';
import { providerRateLimitSchema } from './provider-rate-limit';
import { toolFailure } from './tool-result';

const providerIdentitySchema = z.object({
  id: z.string().min(1),
  operation: z.enum(['chat', 'search', 'read_page', 'amap_poi', 'amap_nearby', 'amap_geocode', 'amap_weather', 'open_meteo', 'amap_route', 'amap_route_detail']),
  stage: z.string().min(1).max(160),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
export const hostProviderReceiptSchema = providerIdentitySchema.extend({
  observedAtMs: z.number().int().nonnegative().max(8_640_000_000_000_000),
  value: z.unknown(),
});
export type HostProviderReceipt = z.infer<typeof hostProviderReceiptSchema>;
export const providerRecoverySchema = z.union([
  providerIdentitySchema.extend({ kind: z.literal('not_admitted'), owner: hostAdmissionSchema }),
  providerIdentitySchema.extend({ kind: z.literal('rate_limited'), observedAtMs: z.number().int().nonnegative().safe(), rejection: providerRateLimitSchema }),
  hostProviderReceiptSchema,
]);
export type ProviderRecovery = z.infer<typeof providerRecoverySchema>;

export function canRecoverHostReceipt(call: ApiCall) {
  return call.dispatched === true && (call.status === 'running' || call.status === 'cancelled' || call.status === 'error' && call.failure?.outcome === 'unknown');
}

/** Attach replies that were stored by the host before the execution context received them. */
export function restoreProviderReceipts({ run, hostReceipts }: RunPersistence, write: ProviderReplay['write']) {
  if (!hostReceipts?.length || !run.apiRun) return;
  const calls = new Map(run.apiRun.calls.map(call => [call.id, call]));
  for (const receipt of hostReceipts) {
    const call = calls.get(receipt.id);
    if (!call || !canRecoverHostReceipt(call) || call.operation !== receipt.operation || call.stage !== receipt.stage || call.requestDigest !== receipt.digest) continue;
    if ('kind' in receipt && receipt.kind === 'not_admitted') {
      const owner = call.hostAdmission;
      if (!owner || !(owner.kind === 'desktop' && receipt.owner.kind === 'desktop' && owner.generation === receipt.owner.generation ||
          owner.kind === 'preview' && receipt.owner.kind === 'preview' && owner.token === receipt.owner.token)) continue;
      call.dispatched = false;
      call.status = 'error';
      delete call.pricingAt;
      call.failure = { code: 'interrupted', error: '宿主确认上次尚未放行请求，额度已归还。', failed: true, retryable: false, outcome: 'not_completed', affectedScope: call.stage };
      continue;
    }
    if ('kind' in receipt && receipt.kind === 'rate_limited') {
      call.durationMs = Math.max(0, receipt.observedAtMs - Date.parse(call.startedAt));
      call.status = 'error';
      call.failure = toolFailure({ ...receipt.rejection, retryAfter: Math.max(0, receipt.rejection.retryAtMs - receipt.observedAtMs) }, call.stage);
      continue;
    }
    const observedAt = new Date(receipt.observedAtMs).toISOString();
    write(receipt.digest, receipt.value, observedAt, receipt.stage, receipt.operation, call.toolInvocationId);
    applyProviderAccounting(call, receipt.value, receipt.observedAtMs);
    call.status = 'success';
    call.durationMs = Math.max(0, receipt.observedAtMs - Date.parse(call.startedAt));
    delete call.failure;
  }
}
