import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TripProject } from '../core/trip-project';
import { emptyDraft, type TripDraft } from '../core/types';
import { placeExcerpt } from '../core/note-strategy';
import { sanitizeWellFormedValue } from './bridge';
import { TripProjectEditor } from './use-trip-projects';

const clock = '2026-12-01T05:00:00.000Z';
const draft = (destination: string) => ({ ...emptyDraft(), origin: '上海', destination, startDate: '2026-12-02', endDate: '2026-12-04', budget: 800 });
const storage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
};
function fixture() {
  const projects = new Map<string, TripProject>();
  const current = (id: string, revision: number) => {
    const head = projects.get(id);
    if (!head || head.revision !== revision) throw Object.assign(new Error('发生冲突'), { code: 'trip_project_conflict' });
    return head;
  };
  const persist = (project: TripProject) => { projects.set(project.id, project); return structuredClone(project); };
  const host = {
    create: vi.fn(async (id: string, initial: TripDraft) => projects.get(id) ?? persist({
      id, draft: initial, revision: 1, createdAt: clock, updatedAt: clock, confirmedSpecVersion: null,
      planRevision: null, planSpecVersion: null, hasDraftChanges: true,
    })),
    save: vi.fn(async (id: string, revision: number, changed: TripDraft) => {
      const head = current(id, revision);
      return persist({ ...head, revision: revision + 1, draft: changed, hasDraftChanges: true });
    }),
    confirm: vi.fn(async (id: string, revision: number) => {
      const head = current(id, revision);
      return persist({ ...head, revision: revision + 1, confirmedSpecVersion: 1 + (head.confirmedSpecVersion || 0), hasDraftChanges: false });
    }),
    load: vi.fn(async (id: string) => structuredClone(projects.get(id) ?? null)),
    list: vi.fn(async () => structuredClone([...projects.values()])),
    remove: vi.fn(async (id: string, revision: number) => { current(id, revision); projects.delete(id); }),
  };
  const editor = () => new TripProjectEditor(vi.fn(), host);
  return { host, projects, editor };
}
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('creates a draft on first edit and flushes the prior draft before switching to another', async () => {
  const { editor, projects } = fixture(), state = editor();
  const formKey = state.snapshot().editorKey;
  state.setDraft(draft('苏州'));
  expect(state.snapshot().editorKey).toBe(formKey);
  const first = state.snapshot().projectId!;
  expect(projects.size).toBe(0);
  await state.newProject(draft('广州'));
  const second = state.snapshot().projectId!;
  expect(second).not.toBe(first);
  expect(state.snapshot().editorKey).not.toBe(formKey);
  expect(projects.get(first)?.draft.destination).toBe('苏州');
  expect(projects.get(second)?.draft.destination).toBe('广州');
  await state.openProject(first);
  expect(state.snapshot().draft.destination).toBe('苏州');
  expect(state.applyExtractedDraft(second, draft('广州'), draft('南京'))).toBe(false);
});

it('deduplicates autosave and keeps edits typed while a save response is in flight', async () => {
  const { editor, host } = fixture(), state = editor();
  const first = await state.newProject(draft('苏州'));
  const release = deferred(), started = deferred(), write = host.save.getMockImplementation()!;
  host.save.mockImplementationOnce(async (...args) => { started.release(); await release.promise; return write(...args); });
  state.setDraft(draft('广州'));
  await vi.advanceTimersByTimeAsync(499);
  expect(host.save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await started.promise;
  state.setDraft(draft('南京'));
  const saved = state.flush();
  release.release();
  expect((await saved)?.draft.destination).toBe('南京');
  expect(host.save.mock.calls).toEqual([[first!.id, 1, draft('广州')], [first!.id, 2, draft('南京')]]);
  expect(state.snapshot().saveStatus).toBe('saved');
});

it('retains a stale editor locally and saves it as a new project without overriding its original', async () => {
  const { editor, projects, host } = fixture(), state = editor();
  const first = await state.newProject(draft('苏州'));
  await host.save(first!.id, first!.revision, draft('北京'));
  state.setDraft(draft('广州'));
  await expect(state.flush()).rejects.toThrow('其他窗口');
  expect(state.snapshot()).toMatchObject({ draft: { destination: '广州' }, saveStatus: 'conflict' });
  await state.saveCopy();
  expect(projects.get(first!.id)?.draft.destination).toBe('北京');
  expect(state.snapshot().draft.destination).toBe('广州');
  expect(state.snapshot().projectId).not.toBe(first!.id);
});

it('rejects a generation request when the editor changes during confirmation and saves that change at the new revision', async () => {
  const { editor, host } = fixture(), state = editor();
  await state.newProject(draft('苏州'));
  const release = deferred(), started = deferred(), confirm = host.confirm.getMockImplementation()!;
  host.confirm.mockImplementationOnce(async (...args) => { started.release(); await release.promise; return confirm(...args); });
  const attempted = state.confirm();
  const expected = expect(attempted).rejects.toThrow('确认期间有修改');
  await started.promise;
  state.setDraft(draft('南京'));
  const write = state.flush();
  release.release();
  await expected;
  expect(await write).toMatchObject({ revision: 3, draft: { destination: '南京' }, hasDraftChanges: true });
  expect(await state.confirm()).toMatchObject({ confirmedSpecVersion: 2, draft: { destination: '南京' } });
});

it('restores a pending editor after reload and reconciles a lost acknowledgement', async () => {
  const { editor, host } = fixture(), state = editor();
  await state.initialize();
  const head = await state.newProject(draft('苏州'));
  state.setDraft({ ...draft('广州'), travelers: 0 });
  const reopened = editor();
  await reopened.initialize();
  expect(reopened.snapshot()).toMatchObject({ projectId: head!.id, draft: { destination: '广州', travelers: 0 } });
  const write = host.save.getMockImplementation()!;
  host.save.mockImplementationOnce(async (...args) => { await write(...args); throw new TypeError('回执连接中断'); });
  expect(await reopened.flush()).toMatchObject({ revision: 2, draft: { travelers: 0 } });
  expect(host.save).toHaveBeenCalledTimes(1);
});

it('keeps the legacy draft when creation fails and retries its same ID on restart', async () => {
  const { editor, host, projects } = fixture(), state = editor();
  const raw = JSON.stringify(draft('苏州'));
  localStorage.setItem('shitu.draft.v1', raw);
  host.create.mockRejectedValueOnce(new Error('写入失败'));
  await state.initialize();
  expect(localStorage.getItem('shitu.draft.v1')).toBe(raw);
  const reopened = editor();
  await reopened.initialize();
  expect(host.create.mock.calls).toHaveLength(2);
  expect(host.create.mock.calls[1][0]).toBe(host.create.mock.calls[0][0]);
  expect(projects.size).toBe(1);
  expect(localStorage.getItem('shitu.draft.v1')).toBeNull();
  expect(reopened.snapshot().draft.destination).toBe('苏州');
});

it('retains a project created during an earlier directory read', async () => {
  const { editor, host } = fixture(), state = editor();
  const release = deferred();
  host.list.mockImplementationOnce(async () => { await release.promise; return []; });
  const reading = state.refresh();
  const one = await state.newProject(draft('苏州'));
  const two = await state.newProject(draft('广州'));
  release.release();
  await reading;
  expect(new Set(state.snapshot().projects.map(project => project.id))).toEqual(new Set([one!.id, two!.id]));
});

it('keeps complete emoji in place quotes and drops only bisected boundaries', () => {
  const middle = '前'.repeat(21) + '四川博物院🎒' + '后'.repeat(37);
  expect(placeExcerpt('🌸' + middle + '🚆', '四川博物院')).toBe(middle);
});

const clippedDraft = (): TripDraft => ({
  ...draft('成都'),
  travelResearch: [{ city:'成都', place:'武侯祠', topic:'route', kind:'正文', stance:'提醒',
    excerpt:'\uDE00建议早点去🎒', url:'https://www.xiaohongshu.com/explore/0123456789abcdef' }],
});

it('confirms the same IPC-normalized draft after clipping a note and trimming an event', async () => {
  const { editor, host } = fixture(), state = editor();
  await state.newProject(draft('成都'));
  const save = host.save.getMockImplementation()!;
  host.save.mockImplementationOnce((id, rev, input) => save(id, rev, sanitizeWellFormedValue(input)));
  state.setDraft({ ...clippedDraft(), fixedCommitments: [{ kind:'event', id:'ev', date:'2026-12-03',
    title:' 讲座 ', city:'成都 ', location:' 展厅', startTime:'10:00', endTime:'11:00' }] });
  const receipt = await state.confirm();
  expect(receipt.draft.fixedCommitments?.[0]).toMatchObject({ title:'讲座', city:'成都', location:'展厅' });
  expect(receipt.draft.travelResearch?.[0].excerpt).toBe('\uFFFD建议早点去🎒');
  expect(state.snapshot().saveStatus).toBe('saved');
  expect(host.save).toHaveBeenCalledTimes(1);
});

it('reconciles a pending old journal with a normalized receipt after restart', async () => {
  const { editor, host } = fixture(), state = editor();
  const first = await state.newProject(draft('成都'));
  state.setDraft(clippedDraft());
  await host.save(first!.id, first!.revision, sanitizeWellFormedValue(clippedDraft()));
  const reopened = editor();
  await reopened.initialize();
  expect(reopened.snapshot().saveStatus).toBe('saved');
  expect(reopened.snapshot().draft.travelResearch?.[0].excerpt).toBe('\uFFFD建议早点去🎒');
  expect(host.save).toHaveBeenCalledTimes(1);
});

it('retries an unchanged baseline once after a different window only confirmed it', async () => {
  const { editor, host } = fixture(), state = editor();
  const first = await state.newProject(draft('成都'));
  await host.confirm(first!.id, first!.revision);
  state.setDraft(draft('重庆'));
  expect(await state.flush()).toMatchObject({ revision:3, draft:{destination:'重庆'} });
  expect(host.save.mock.calls.map(call => call[1])).toEqual([1,2]);
});
