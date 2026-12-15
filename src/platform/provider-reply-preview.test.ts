import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { ViteDevServer } from 'vite';
import { expect, it, vi } from 'vitest';
import type { ApiRun } from '../core/api-usage';
import { demoTrip } from '../core/demo';
import { newPlanningRun } from '../core/planning-run';
import { previewBridge } from '../../server/preview-bridge';

type Middleware = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

function localBridge(directory: string) {
  const use = vi.fn<(mount: string, middleware: Middleware) => void>();
  const plugin = previewBridge({ directory });
  if (typeof plugin.configureServer !== 'function') throw new Error('缺少本机预览入口');
  plugin.configureServer({ config: { server: { port: 1420 } }, middlewares: { use } } as unknown as ViteDevServer);
  const middleware = use.mock.calls[0][1];
  return async (command: string, args: unknown) => {
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(args))]), {
      method: 'POST', url: `/${command}`, headers: { host: '127.0.0.1:1420', 'content-type': 'application/json' },
    });
    const response = { statusCode: 0, setHeader: vi.fn(), end: vi.fn<(body: string) => void>() };
    await middleware(request as unknown as IncomingMessage, response as unknown as ServerResponse);
    return { status: response.statusCode, data: JSON.parse(response.end.mock.calls[0][0]) };
  };
}

it('预览宿主保留未进入任务检查点的回复，重启后可按原调用读取且不能再次派发', async () => {
  const storage = resolve('.local');
  await mkdir(storage, { recursive: true });
  const directory = await mkdtemp(join(storage, 'shitu-preview-host-reply-'));
  const value = { model: 'deepseek-flash', usage: { prompt_tokens: 71, completion_tokens: 12 }, choices: [{ message: { content: '验收回复' } }] };
  const upstream = vi.fn(async (url: string) => {
    expect(url).toBe('https://api.deepseek.com/chat/completions');
    return Response.json(value);
  });
  vi.stubGlobal('fetch', upstream);
  try {
    const post = localBridge(directory);
    const settings = await post('save_settings', { apiKey: 'synthetic-fixture', settings: { model: 'deepseek-flash', searchEnabled: false } });
    expect(settings).toMatchObject({ status: 200, data: { hasKey: true } });
    const run = newPlanningRun(demoTrip().draft, 'host-reply-preview');
    const payload = { model: 'deepseek-flash' };
    const permit = { id: 'original', input: JSON.stringify(payload) };
    const digest = createHash('sha256').update(`chat:${permit.input}`).digest('hex');
    const now = run.updatedAt;
    run.revision = 1;
    run.apiRun = { id: 'usage', kind: 'planning', title: '验收', policy: 'economy', status: 'running', updatedAt: now, startedAt: now,
      calls: [{ id: permit.id, operation: 'chat', stage: 'planning', startedAt: now, durationMs: 0, inputChars: permit.input.length,
        inputTokens: null, outputTokens: null, cacheHitTokens: null, searchCharged: false, status: 'running', dispatched: true, requestDigest: digest,
        dispatchPolicy: { essential: true, reservedModels: 0, reservedServices: 0, keepModels: 0 } }] } satisfies ApiRun;
    expect(await post('save_planning_run', { run, expectedRevision: null })).toEqual({ status: 200, data: null });
    expect(await post('api_request', { planningRunId: run.id, operation: 'chat', payload, permit })).toEqual({ status: 200, data: value });

    const reopened = localBridge(directory);
    const checkpoint = await reopened('load_planning_run', { id: run.id });
    expect(checkpoint.data.apiRun.calls[0]).toMatchObject({ status: 'running', inputTokens: null });
    expect(checkpoint.data.providerResponses).toBeUndefined();
    expect(await reopened('load_planning_provider_receipts', { id: run.id })).toEqual({ status: 200, data: [
      { id: permit.id, operation: 'chat', stage: 'planning', digest, observedAtMs: expect.any(Number), value },
    ] });
    expect(await reopened('api_request', { planningRunId: run.id, operation: 'chat', payload, permit })).toMatchObject({ status: 409, data: { error: { code: 'interrupted' } } });
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

it('预览接管后能证明旧窗口的意图未获准，并拒绝迟到的旧窗口请求', async () => {
  const storage = resolve('.local');
  await mkdir(storage, { recursive: true });
  const directory = await mkdtemp(join(storage, 'shitu-preview-admission-'));
  const value = { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10 } };
  const upstream = vi.fn(async () => Response.json(value));
  vi.stubGlobal('fetch', upstream);
  try {
    const post = localBridge(directory);
    expect((await post('save_settings', { apiKey: 'synthetic-fixture', settings: { model: 'deepseek-flash', searchEnabled: false } })).status).toBe(200);
    const run = newPlanningRun(demoTrip().draft, 'preview-admission');
    const payload = { model: 'deepseek-flash' };
    const permit = { id: 'waiting', input: JSON.stringify(payload) };
    const digest = createHash('sha256').update(`chat:${permit.input}`).digest('hex');
    const oldToken = crypto.randomUUID(), newToken = crypto.randomUUID();
    const call = { id: permit.id, operation: 'chat', stage: 'planning', startedAt: run.updatedAt, durationMs: 0, inputChars: permit.input.length,
      inputTokens: null, outputTokens: null, cacheHitTokens: null, searchCharged: false, status: 'running', dispatched: true, requestDigest: digest,
      hostAdmission: { kind: 'preview', token: oldToken }, dispatchPolicy: { essential: true, reservedModels: 0, reservedServices: 0, keepModels: 0 } } as const;
    run.apiRun = { id: 'usage', kind: 'planning', title: '验收', policy: 'economy', status: 'running', startedAt: run.updatedAt, updatedAt: run.updatedAt,
      limits: { modelCalls: 1, serviceCalls: 1 }, calls: [call] };
    run.dispatchOwner = oldToken;
    run.revision = 1;
    expect((await post('save_planning_run', { run, expectedRevision: null })).status).toBe(200);
    expect((await post('load_planning_provider_receipts', { id: run.id, dispatchOwner: oldToken })).data).toEqual([]);

    run.dispatchOwner = newToken;
    run.revision = 2;
    expect((await post('save_planning_run', { run, expectedRevision: 1 })).status).toBe(200);
    expect((await post('load_planning_provider_receipts', { id: run.id, dispatchOwner: newToken })).data).toEqual([
      { kind: 'not_admitted', id: call.id, operation: 'chat', stage: 'planning', digest, owner: call.hostAdmission },
    ]);
    for (const dispatchOwner of [oldToken, newToken]) {
      const late = await post('api_request', { planningRunId: run.id, dispatchOwner, operation: 'chat', payload, permit });
      expect(late).toMatchObject({ status: 409, data: { error: { code: 'interrupted', dispatchState: 'not_admitted' } } });
    }
    expect(upstream).not.toHaveBeenCalled();

    run.apiRun.calls = [{ ...call, status: 'error', dispatched: false }, { ...call, id: 'new-execution', hostAdmission: { kind: 'preview', token: newToken } }];
    run.revision = 3;
    expect((await post('save_planning_run', { run, expectedRevision: 2 })).status).toBe(200);
    expect(await post('api_request', { planningRunId: run.id, dispatchOwner: newToken, operation: 'chat', payload, permit: { ...permit, id: 'new-execution' } })).toEqual({ status: 200, data: value });
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

it('预览重启后保留限流服务给出的 HTTP 日期，等待结束前拒绝新派发', async () => {
  const storage = resolve('.local');
  await mkdir(storage, { recursive: true });
  const directory = await mkdtemp(join(storage, 'shitu-preview-rate-limit-'));
  const now = new Date('2026-12-03T08:00:00Z');
  const deadline = new Date(+now + 12_000);
  const completed = { choices: [], usage: { prompt_tokens: 20, completion_tokens: 10 } };
  const upstream = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: { message: '合成限流' } }, { status: 429, headers: { 'Retry-After': deadline.toUTCString() } }))
    .mockResolvedValueOnce(Response.json(completed));
  vi.stubGlobal('fetch', upstream);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  try {
    const post = localBridge(directory);
    expect((await post('save_settings', { apiKey: 'synthetic-fixture', settings: { model: 'deepseek-flash', searchEnabled: false } })).status).toBe(200);
    const run = newPlanningRun(demoTrip().draft, 'preview-rate-limit');
    const payload = { model: 'deepseek-flash' };
    const permit = { id: 'first', input: JSON.stringify(payload) };
    const digest = createHash('sha256').update(`chat:${permit.input}`).digest('hex');
    const call = { id: permit.id, operation: 'chat', stage: 'planning', startedAt: run.updatedAt, durationMs: 0, inputChars: permit.input.length,
      inputTokens: null, outputTokens: null, cacheHitTokens: null, searchCharged: false, status: 'running', dispatched: true, requestDigest: digest,
      dispatchPolicy: { essential: true, reservedModels: 0, reservedServices: 0, keepModels: 0 } } as const;
    run.apiRun = { id: 'usage', kind: 'planning', title: '验收', policy: 'economy', status: 'running', startedAt: run.updatedAt, updatedAt: run.updatedAt,
      limits: { modelCalls: 2, serviceCalls: 1 }, calls: [call] };
    run.revision = 1;
    expect((await post('save_planning_run', { run, expectedRevision: null })).status).toBe(200);
    const args = { planningRunId: run.id, operation: 'chat', payload };
    expect((await post('api_request', { ...args, permit })).data.error).toMatchObject({ status: 429, retryAtMs: +deadline });

    const reopened = localBridge(directory);
    expect(await reopened('load_planning_provider_receipts', { id: run.id })).toEqual({ status: 200, data: [
      { kind: 'rate_limited', id: permit.id, operation: 'chat', stage: 'planning', digest, observedAtMs: +now,
        rejection: { status: 429, error: expect.any(String), retryAtMs: +deadline } },
    ] });
    expect((await reopened('save_settings', { apiKey: 'synthetic-fixture', settings: { model: 'deepseek-flash', searchEnabled: false } })).status).toBe(200);
    run.revision = 2;
    run.apiRun.calls.push({ ...call, id: 'second' });
    expect((await reopened('save_planning_run', { run, expectedRevision: 1 })).status).toBe(200);
    const retry = { ...args, permit: { ...permit, id: 'second' } };
    vi.setSystemTime(+deadline - 1);
    expect(await reopened('api_request', retry)).toMatchObject({ status: 429, data: { error: { dispatchState: 'not_admitted', retryAtMs: +deadline, retryAfter: 1 } } });
    expect(upstream).toHaveBeenCalledTimes(1);
    vi.setSystemTime(deadline);
    expect(await reopened('api_request', retry)).toEqual({ status: 200, data: completed });
    expect(upstream).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});
