import { z } from 'zod';

export const maxProviderTimeMs = 8_640_000_000_000_000;
export const providerRateLimitSchema = z.object({
  status: z.literal(429), error: z.string().min(1).max(1000), retryAtMs: z.number().int().nonnegative().max(maxProviderTimeMs),
});
export type ProviderRateLimit = z.infer<typeof providerRateLimitSchema>;

export function retryDelayMs(header: string | null, observedAtMs: number) {
  const value = header?.trim();
  if (!value) return 1000;
  if (/^\d+$/.test(value)) return Math.min(maxProviderTimeMs, Number(value) * 1000);
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - observedAtMs) : 1000;
}

export function rateLimitReceipt(error: unknown, observedAtMs: number): ProviderRateLimit | undefined {
  if (!error || typeof error !== 'object' || !('status' in error) || error.status !== 429) return;
  const data = error as { retryAfter?: unknown; retryAtMs?: unknown };
  const delay = typeof data.retryAfter === 'number' && Number.isFinite(data.retryAfter) ? Math.max(0, data.retryAfter) : 1000;
  const deadline = typeof data.retryAtMs === 'number' && Number.isSafeInteger(data.retryAtMs) && data.retryAtMs >= 0 ? data.retryAtMs : observedAtMs + delay;
  return { status: 429, error: error instanceof Error && error.message ? error.message.slice(0, 1000) : '服务暂时限流，请稍后重试。', retryAtMs: Math.min(maxProviderTimeMs, Math.ceil(deadline)) };
}
