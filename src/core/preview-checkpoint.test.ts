import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ViteDevServer } from 'vite';
import { expect, it, vi } from 'vitest';
import { previewBridge } from '../../server/preview-bridge';
import { CHECKPOINT_CONFLICT, newPlanningRun } from './planning-run';
import { emptyDraft } from './types';

vi.mock('node:fs/promises', async importOriginal => {
  const files = new Map<string, string>();
  return {
    ...await importOriginal<typeof import('node:fs/promises')>(),
    mkdir: async () => {},
    writeFile: async (file: string, content: string) => { files.set(file, content); },
    readFile: async (file: string) => {
      if (!files.has(file)) throw Object.assign(new Error('missing file'), { code: 'ENOENT' });
      return files.get(file);
    },
    rename: async (source: string, target: string) => {
      files.set(target, files.get(source)!);
      files.delete(source);
    },
  };
});

function isolatedPreview(directory: string) {
  let handle!: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  const server = {
    config: { server: { port: 1420 } },
    middlewares: { use: (_path: string, middleware: typeof handle) => { handle = middleware; } },
  } as unknown as ViteDevServer;
  const configure = previewBridge({ directory, offline: true }).configureServer;
  if (typeof configure !== 'function') throw new Error('Missing preview middleware');
  configure(server);

  return async (command: string, data = {}) => {
    const request = Object.assign(Readable.from([JSON.stringify(data)]), {
      method: 'POST', url: `/${command}`, headers: { host: '127.0.0.1:1420', 'content-type': 'application/json' },
    }) as unknown as IncomingMessage;
    let body: unknown;
    const response = { statusCode: 200, setHeader: () => {}, end: (text: string) => { body = JSON.parse(text); } };
    await handle(request, response as unknown as ServerResponse);
    return { status: response.statusCode, body };
  };
}

it('checks preview versions before writing either the checkpoint or its usage and blocks deleted trips', async () => {
  const post = isolatedPreview('synthetic-checkpoint-preview');

  const run = { ...newPlanningRun(emptyDraft(), 'preview-run'), tripId: 'preview-trip', revision: 1 };
  const trip = { id: 'preview-trip', updatedAt: run.updatedAt };
  expect((await post('save_trip', { trip, expectedUpdatedAt: null })).status).toBe(200);
  expect((await post('save_planning_run', { run, expectedRevision: null })).status).toBe(200);

  const apiRun = {
    id: 'preview-usage', tripId: trip.id, title: 'new result', kind: 'planning', policy: 'balanced', status: 'running',
    startedAt: '2026-10-25T12:00:00.000Z', updatedAt: '2026-10-25T12:01:00.000Z', calls: [],
  };
  const winner = { ...run, revision: 2, warnings: ['new result'], apiRun };
  const loser = { ...run, revision: 2, status: 'interrupted', apiRun: { ...apiRun, title: 'stale', updatedAt: '2026-10-25T12:02:00.000Z' } };
  expect((await post('save_planning_run', { run: winner, expectedRevision: 1 })).status).toBe(200);
  expect((await post('save_planning_run', { run: winner, expectedRevision: 1 })).status).toBe(200);
  expect(await post('save_planning_run', { run: loser, expectedRevision: 1 })).toEqual({ status: 400, body: { error: CHECKPOINT_CONFLICT } });
  expect((await post('save_planning_run', { run: { ...loser, revision: 3 }, expectedRevision: 1 })).status).toBe(400);
  expect((await post('load_planning_runs')).body).toMatchObject([{ revision: 2, warnings: ['new result'] }]);
  expect((await post('load_api_runs')).body).toEqual([apiRun]);

  expect((await post('delete_trip', { id: trip.id, expectedUpdatedAt: trip.updatedAt })).status).toBe(200);
  expect(await post('load_planning_runs')).toEqual({ status: 200, body: [] });
  expect(await post('save_planning_run', { run, expectedRevision: null })).toEqual({ status: 400, body: { error: CHECKPOINT_CONFLICT } });
});

it('preview object edits merge across windows and persisted replays never mask a same-target conflict', async () => {
  const directory = 'synthetic-scoped-changes-preview';
  let post = isolatedPreview(directory);
  const trip = {
    id: 'scoped-trip', updatedAt: '2099-01-01T00:00:00.000Z', bookedIds: [], packedItems: [],
    plan: { packing: ['护照', '水杯'], bookings: [{ id: 'ticket', category: 'ticket', title: '门票', options: [{ name: '成人票', selected: true }] }] },
  };
  expect((await post('save_trip', { trip, expectedUpdatedAt: null })).status).toBe(200);
  const change = (commandId: string, kind: string, objectId: string, checked = true, baseUpdatedAt = trip.updatedAt) =>
    ({ tripId: trip.id, commandId, kind, objectId, checked, baseUpdatedAt });
  const packing = change('packing', 'packing', '护照');
  const booking = change('booking', 'booking', 'ticket');
  expect((await post('apply_trip_object_change', { change: packing })).body).toMatchObject({ revision: 2, trip: { packedItems: ['护照'] } });
  const merged = await post('apply_trip_object_change', { change: booking });
  expect(merged.body).toMatchObject({ revision: 3, trip: { packedItems: ['护照'], bookedIds: ['ticket'], plan: trip.plan } });
  post = isolatedPreview(directory);
  expect(await post('apply_trip_object_change', { change: packing })).toEqual(merged);
  const latest = (merged.body as { trip: typeof trip }).trip;
  expect((await post('apply_trip_object_change', { change: change('same', 'packing', '护照', true, latest.updatedAt) })).body).toMatchObject({ revision: 3 });
  expect((await post('apply_trip_object_change', { change: change('undo', 'packing', '护照', false, latest.updatedAt) })).body).toMatchObject({ revision: 4 });
  expect(await post('apply_trip_object_change', { change: change('stale', 'packing', '护照') })).toMatchObject({ status: 409, body: { error: { code: 'trip_object_conflict', scope: { kind: 'packing', objectId: '护照' } } } });
  expect((await post('apply_trip_object_change', { change: { ...packing, objectId: '水杯' } })).status).toBe(400);
  expect((await post('load_trip', { id: trip.id })).body).toMatchObject({ packedItems: [], bookedIds: ['ticket'], plan: trip.plan });
});
