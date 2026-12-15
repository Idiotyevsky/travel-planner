import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ViteDevServer } from 'vite';
import { expect, it } from 'vitest';
import { previewBridge } from '../../server/preview-bridge';

function preview(directory: string) {
  let handle: ((request: IncomingMessage, response: ServerResponse) => Promise<void>) | undefined;
  const plugin = previewBridge({ directory, offline: true });
  if (typeof plugin.configureServer !== 'function') throw new Error('缺少预览桥接');
  plugin.configureServer({
    config: { server: { port: 1420 } },
    middlewares: { use: (_path: string, callback: typeof handle) => { handle = callback; } },
  } as unknown as ViteDevServer);
  if (!handle) throw new Error('缺少预览请求处理函数');
  const middleware = handle;
  return async (command: string, payload: Record<string, unknown>) => {
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), {
      method: 'POST', url: `/${command}`, headers: { host: '127.0.0.1:1420', 'content-type': 'application/json' },
    });
    let body: unknown;
    const response = { statusCode: 0, setHeader() {}, end(value: string) { body = JSON.parse(value); } };
    await middleware(request as unknown as IncomingMessage, response as unknown as ServerResponse);
    return { status: response.statusCode, body };
  };
}

it('预览重启后仍无重复写入，删除后移除回执和关联的旧版任务', async () => {
  const base = join(process.cwd(), '.local');
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'shitu-trip-storage-'));
  const file = join(directory, 'preview.json');
  try {
    const initialApi = preview(directory);
    const first = { id: 'trip', updatedAt: '2026-10-30T00:00:00.000Z', packedItems: [] };
    const edit = { ...first, updatedAt: '2026-10-30T00:00:01.000Z', packedItems: ['证件'] };
    const run = {
      id: 'plan', revision: 2, status: 'interrupted', result: first,
      submission: { commandId: 'create', baseUpdatedAt: null, review: 'pending' },
    };
    const seeded = { settings: { model: 'deepseek-flash', searchEnabled: true }, trips: [], planningRuns: [run] };
    const submission = { trip: first, commandId: 'create', planning: { runId: run.id, revision: run.revision } };
    await writeFile(file, JSON.stringify(seeded));
    expect(await initialApi('save_trip', { ...submission, planning: { ...submission.planning, revision: 1 } })).toMatchObject({ status: 400 });
    expect(await initialApi('save_trip', { ...submission, trip: edit })).toMatchObject({ status: 400 });
    expect(await initialApi('save_trip', submission)).toMatchObject({ status: 400 });
    run.submission.review = 'approved';
    run.status = 'discarded';
    await writeFile(file, JSON.stringify(seeded));
    expect(await initialApi('save_trip', submission)).toMatchObject({ status: 400 });
    run.status = 'interrupted';
    await writeFile(file, JSON.stringify(seeded));
    expect(await initialApi('save_trip', submission)).toEqual({ status: 200, body: first });
    await mkdir(`${file}.tmp`);
    try {
      expect(await initialApi('save_trip', { trip: edit, expectedUpdatedAt: first.updatedAt, commandId: 'edit' })).toMatchObject({ status: 400 });
      const previous = JSON.parse(await readFile(file, 'utf8'));
      expect(previous.trips).toEqual([first]);
      expect(previous.tripCommitReceipts.map((receipt: { commandId: string }) => receipt.commandId)).toEqual(['create']);
    } finally { await rmdir(`${file}.tmp`); }
    expect(await initialApi('save_trip', { trip: edit, expectedUpdatedAt: first.updatedAt, commandId: 'edit' })).toEqual({ status: 200, body: edit });
    const api = preview(directory);
    const reordered = { packedItems: first.packedItems, updatedAt: first.updatedAt, id: first.id };
    expect(await api('save_trip', { ...submission, trip: reordered, planning: { ...submission.planning, revision: 1 } })).toEqual({ status: 200, body: edit });
    expect(await api('save_trip', { trip: first, expectedUpdatedAt: 'different', commandId: 'create' })).toMatchObject({ status: 400 });

    const store = JSON.parse(await readFile(file, 'utf8'));
    store.planningRuns = [
      { id: 'new', tripId: first.id }, { id: 'previous', previous: { id: first.id } },
      { id: 'result', result: { id: first.id } }, { id: 'usage', apiRun: { tripId: first.id } },
      { id: 'unrelated', tripId: 'another' },
    ];
    await writeFile(file, JSON.stringify(store));
    expect(await api('delete_trip', { id: first.id, expectedUpdatedAt: first.updatedAt })).toMatchObject({ status: 400 });
    expect(await api('delete_trip', { id: first.id, expectedUpdatedAt: edit.updatedAt })).toMatchObject({ status: 200 });
    expect(await api('save_trip', { trip: first, commandId: 'create' })).toMatchObject({ status: 400 });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      trips: [], deletedTripIds: [first.id], tripCommitReceipts: [], planningRuns: [{ id: 'unrelated', tripId: 'another' }],
    });
  } finally {
    await rm(file, { force: true });
    await rm(`${file}.tmp`, { force: true });
    await rmdir(directory);
  }
});
