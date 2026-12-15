import { z } from 'zod';
import type { ProviderReplay } from './api-session';
import { providerResponseSchema } from './provider-response-schema';
import { restoreProviderReceipts } from './provider-recovery';
import type { RunPersistence } from './planning-run';
import { serializedToolResult } from './tool-result';
import { utf8Length } from './trip-size';

const maxJournalBytes = 8_000_000;
const maxResponseBytes = 1_500_000;
const maxEntries = 160;

export const planningProviderResponsesSchema = z.record(z.string().regex(/^[a-f0-9]{64}:[^\n]{1,197}$/), providerResponseSchema)
  .refine(responses => Object.keys(responses).length <= maxEntries);

export function planningProviderReplay(runtime: RunPersistence): ProviderReplay {
  const { run } = runtime;
  const responses = run.providerResponses ?? {};
  const keyOf = (digest: string, stage: string, tool?: string) => `${digest}:${tool ? `${tool}:` : ''}${stage.slice(0, 160)}`;
  let bytes = utf8Length(JSON.stringify(responses));
  let count = Object.keys(responses).length;
  const write: ProviderReplay['write'] = (digest, value, observedAt, stage, _operation, tool) => {
    const key = keyOf(digest, stage, tool);
    const old = responses[key];
    if (!old && count >= maxEntries) return;
    const oldBytes = old ? utf8Length(JSON.stringify(old)) : 0;
    const overhead = old ? 0 : utf8Length(JSON.stringify(key)) + 2;
    const entry = { value, observedAt };
    let responseSize = Infinity;
    try { if (value !== undefined) responseSize = utf8Length(serializedToolResult(entry)); } catch { /* The recorded send is retained even for an invalid reply. */ }
    if (responseSize > maxResponseBytes || bytes - oldBytes + overhead + responseSize > maxJournalBytes) {
      responses[key] = { unavailable: true };
      responseSize = utf8Length(JSON.stringify(responses[key]));
    } else responses[key] = entry;
    bytes += overhead + responseSize - oldBytes;
    if (!old) count++;
    run.providerResponses = responses;
  };
  restoreProviderReceipts(runtime, write);
  // Only restore work from a previous execution. Fresh queries in the current
  // execution still contact the provider, and consumed durable replies stay on disk.
  const restored = new Map(Object.entries(responses));
  const savedCalls = new Set((run.apiRun?.calls || []).flatMap(call => {
    if (!call.requestDigest || !(call.status === 'success' && call.dispatched !== false || call.status === 'cached' && call.toolInvocationId)) return [];
    const key = keyOf(call.requestDigest, call.stage, call.toolInvocationId);
    return call.operation === 'chat' || call.stage === 'research' || restored.has(key) ? [key] : [];
  }));

  return {
    read(digest, stage, _operation, tool) {
      const key = keyOf(digest, stage, tool);
      if (!savedCalls.has(key)) return;
      const entry = restored.get(key);
      if (!entry || 'unavailable' in entry) throw Object.assign(new Error('已有这次请求的发送记录，回复无法从检查点恢复。可继续使用其他已保存资料。'), { code: 'interrupted' });
      if (!tool) savedCalls.delete(key);
      return { value: entry.value, observedAt: entry.observedAt };
    },
    write,
  };
}
