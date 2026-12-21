import { useEffect, useRef, useSyncExternalStore } from 'react';
import { sameJson } from '../core/scoped-trip-change';
import { editableTripDraftSchema, type TripProject } from '../core/trip-project';
import { emptyDraft, type TripDraft } from '../core/types';
import { sanitizeWellFormedValue, confirmTripProject, createTripProject, deleteTripProject, listTripProjects, loadTripProject, saveTripProjectDraft } from './bridge';

const legacyKey = 'shitu.draft.v1';
const recoveryPrefix = 'shitu.trip-project.';
const lastEditorKey = `${recoveryPrefix}last-editor`;
const debounceMs = 500;

const host = {
  create: createTripProject, save: saveTripProjectDraft, confirm: confirmTripProject,
  load: loadTripProject, list: listTripProjects, remove: deleteTripProject,
};
type Host = typeof host;
type SaveStatus = 'idle' | 'unsaved' | 'saving' | 'saved' | 'conflict' | 'error';
type Recovery = { id: string; key: string; base: number | null; draft: TripDraft };
type Editor = {
  id: string; draft: TripDraft; base: number | null; head?: TripProject;
  dirty: boolean; key: string; journal?: string; recovery?: { key: string; raw: string };
  legacy?: { raw: string; draft: TripDraft };
  status: SaveStatus; error?: string; write?: Promise<TripProject>; confirmation?: Promise<TripProject>;
};
type Snapshot = { draft: TripDraft; editorKey: number; projectId?: string; currentProject?: TripProject; projects: TripProject[]; saveStatus: SaveStatus; saveError?: string; switching: boolean };

function readStorage(key: string, session = false) {
  try { return (session ? sessionStorage : localStorage).getItem(key); }
  catch { return null; }
}
function writeStorage(key: string, value: string, session = false) {
  try { (session ? sessionStorage : localStorage).setItem(key, value); }
  catch { /* The host save remains authoritative when browser storage is unavailable. */ }
}
function forgetStorage(key: string, expected?: string, session = false) {
  try {
    const storage = session ? sessionStorage : localStorage;
    if (expected === undefined || storage.getItem(key) === expected) storage.removeItem(key);
  } catch { /* A surviving buffer can be compared against the next persisted receipt. */ }
}
function readJSON(raw: string) {
  try { return JSON.parse(raw); } catch { return undefined; }
}
async function legacyProjectId(raw: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${legacyKey}:${raw}`))).slice(0, 16);
  bytes[6] = bytes[6] & 0x0f | 0x50;
  bytes[8] = bytes[8] & 0x3f | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
const errorMessage = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const staleProject = (error: unknown) => !!error && typeof error === 'object' && 'code' in error &&
  ['trip_project_conflict', 'trip_project_deleted'].includes(String(error.code));

// Compare the exact representation that crosses IPC and comes back through the project schema.
function persistedDraft(input: TripDraft): TripDraft {
  const parsed = editableTripDraftSchema.safeParse(sanitizeWellFormedValue(input));
  if (!parsed.success) throw new Error('旅行草稿格式有误，请核对输入后重试。');
  return parsed.data;
}

class ProjectConflict extends Error {
  constructor() { super('这份旅行的需求已在其他窗口更新。本窗口的修改可另存为一份草稿。'); }
}

/** Isolate draft edits from async receipts and preserve a small recovery copy until SQLite acknowledges them. */
export class TripProjectEditor {
  private readonly client = readStorage(`${recoveryPrefix}editor`, true) || crypto.randomUUID();
  private readonly inventory = new Map<string, TripProject>();
  private readonly forgotten = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly blank = emptyDraft();
  private state: Snapshot = { draft: this.blank, editorKey: 0, projects: [], saveStatus: 'idle', switching: false };
  private active?: Editor;
  private timer?: ReturnType<typeof setTimeout>;
  private initial?: Promise<void>;
  private transition?: Promise<unknown>;
  private selection = 0;
  private editorKey = 0;
  private listRequest = 0;

  constructor(private notify: (message: string, error?: boolean) => void, private api: Host = host) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = () => this.state;

  private emit() {
    const active = this.active;
    this.state = { draft: active?.draft ?? this.blank, editorKey: this.editorKey, projectId: active?.id, currentProject: active?.head,
      projects: [...this.inventory.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      saveStatus: active?.status ?? 'idle', saveError: active?.error, switching: !!this.transition };
    this.listeners.forEach(listener => listener());
  }

  private remember(project: TripProject) {
    if (this.forgotten.has(project.id)) return;
    const previous = this.inventory.get(project.id);
    const newerPlan = (project.planRevision ?? -1) >= (previous?.planRevision ?? -1);
    if (!previous || previous.revision < project.revision || previous.revision === project.revision && newerPlan) this.inventory.set(project.id, project);
  }

  private createEditor(id: string, draft: TripDraft, head?: TripProject): Editor {
    return { id, draft, base: head?.revision ?? null, head, dirty: !head, key: `${recoveryPrefix}pending.${id}.${this.client}`,
      status: head ? 'saved' : 'unsaved' };
  }

  private saveRecovery(editor: Editor) {
    const recovery = { id: editor.id, key: editor.key, base: editor.base, draft: editor.draft };
    editor.journal = JSON.stringify(recovery);
    writeStorage(editor.key, editor.journal);
  }

  private forgetRecovery(editor: Editor) {
    if (editor.journal) forgetStorage(editor.key, editor.journal);
    if (editor.recovery) forgetStorage(editor.recovery.key, editor.recovery.raw);
    delete editor.journal;
    delete editor.recovery;
  }

  private select(editor?: Editor, keepForm = false) {
    const previous = this.active;
    this.selection++;
    if (!keepForm) this.editorKey++;
    this.active = editor;
    if (editor) {
      const pointer = JSON.stringify({ id: editor.id, key: editor.key });
      writeStorage(lastEditorKey, pointer, true);
      writeStorage(lastEditorKey, pointer);
      if (editor.dirty) {
        this.saveRecovery(editor);
        if (editor.status !== 'conflict') this.schedule(editor);
      }
    } else if (previous) {
      const pointer = JSON.stringify({ id: previous.id, key: previous.key });
      forgetStorage(lastEditorKey, pointer, true);
      forgetStorage(lastEditorKey, pointer);
    }
    this.emit();
  }

  private recover(id: string, head: TripProject | null, key?: string, knownMissing = true) {
    const editor = this.createEditor(id, head?.draft ?? this.blank, head ?? undefined);
    const journalKey = key?.startsWith(`${recoveryPrefix}pending.${id}.`) ? key : editor.key;
    const raw = readStorage(journalKey);
    const value = raw && readJSON(raw) as Recovery | undefined;
    const draft = editableTripDraftSchema.safeParse(sanitizeWellFormedValue(value && value.draft));
    if (!raw || !value || value.id !== id || value.key !== journalKey || (value.base !== null && !Number.isSafeInteger(value.base)) || !draft.success) return head ? editor : undefined;
    if (head && sameJson(draft.data, head.draft)) {
      forgetStorage(journalKey, raw);
      return editor;
    }
    editor.draft = draft.data;
    editor.base = value.base;
    editor.dirty = true;
    editor.recovery = journalKey !== editor.key ? { key: journalKey, raw } : undefined;
    if (head && value.base !== head.revision || !head && knownMissing && value.base !== null) {
      editor.status = 'conflict';
      editor.error = new ProjectConflict().message;
    } else editor.status = 'unsaved';
    return editor;
  }

  initialize = () => {
    writeStorage(`${recoveryPrefix}editor`, this.client, true);
    this.initial ??= this.bootstrap();
    return this.initial;
  };

  private async bootstrap() {
    const selected = this.selection;
    const own = readStorage(lastEditorKey, true), shared = readStorage(lastEditorKey);
    const marker = readJSON(own || shared || '') as { id?: string; key?: string } | undefined;
    if (marker?.id) {
      try {
        const head = await this.api.load(marker.id);
        if (head) this.remember(head);
        const editor = this.recover(marker.id, head, marker.key);
        if (editor && this.selection === selected) this.select(editor);
      } catch (error) {
        const editor = this.recover(marker.id, null, marker.key, false);
        if (editor && this.selection === selected) this.select(editor);
        this.notify(errorMessage(error, '上次打开的旅行暂未读取。'), true);
      }
    }
    const raw = readStorage(legacyKey);
    const parsed = raw && editableTripDraftSchema.safeParse(readJSON(raw));
    if (raw && parsed && parsed.success && !sameJson(parsed.data, this.blank)) {
      try {
        const id = await legacyProjectId(raw);
        const editor = this.active?.id === id ? this.active : this.createEditor(id, parsed.data);
        editor.legacy = { raw, draft: parsed.data };
        if (!this.active) this.select(editor);
        await this.flushEditor(editor);
        this.clearLegacy(editor);
      } catch (error) { this.notify(errorMessage(error, '旧草稿暂未迁移，原始内容仍在本机。'), true); }
    }
    await this.refresh().catch(error => this.notify(errorMessage(error, '旅行草稿目录暂未读取。'), true));
  }

  private clearLegacy(editor: Editor) {
    if (!editor.legacy || !editor.head) return;
    forgetStorage(legacyKey, editor.legacy.raw);
    delete editor.legacy;
  }

  private schedule(editor: Editor) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flushEditor(editor).catch(() => {}); }, debounceMs);
  }

  setDraft = (draft: TripDraft) => {
    if (sameJson(this.active?.draft ?? this.blank, draft)) return;
    if (!this.active) this.select(this.createEditor(crypto.randomUUID(), this.blank), true);
    const editor = this.active!;
    editor.draft = draft;
    editor.dirty = true;
    if (editor.status !== 'conflict') { editor.status = 'unsaved'; delete editor.error; this.schedule(editor); }
    this.saveRecovery(editor);
    this.emit();
  };

  applyExtractedDraft = (id: string | undefined, expected: TripDraft, draft: TripDraft) => {
    if (id !== this.active?.id || !sameJson(expected, this.state.draft)) return false;
    this.setDraft(draft);
    return true;
  };

  private async writeDraft(editor: Editor, draft: TripDraft, base = editor.base): Promise<TripProject> {
    try {
      if (base === null) return await this.api.create(editor.id, draft);
      return await this.api.save(editor.id, base, draft);
    } catch (error) {
      const head = await this.api.load(editor.id).catch(() => null);
      if (head) this.remember(head);
      if (head && sameJson(head.draft, draft)) return head;
      // A confirmation can advance the revision without touching the draft. Retry once
      // against that revision only if the original baseline is known and still identical.
      if (base !== null && base === editor.base && editor.head?.revision === base &&
          head && head.revision > base && sameJson(head.draft, editor.head.draft) &&
          error && typeof error === 'object' && 'code' in error && error.code === 'trip_project_conflict') {
        return this.writeDraft(editor, draft, head.revision);
      }
      if (head && head.revision !== base || staleProject(error)) throw new ProjectConflict();
      throw error;
    }
  }

  private flushEditor(editor: Editor): Promise<TripProject> {
    if (editor.write) return editor.write;
    if (editor.confirmation) return editor.confirmation.catch(() => null).then(() => this.flushEditor(editor));
    if (editor.status === 'conflict') return Promise.reject(new ProjectConflict());
    if (!editor.dirty && editor.head) return Promise.resolve(editor.head);
    editor.status = 'saving';
    const write = async () => {
      try {
        while (editor.dirty || !editor.head) {
          const importing = editor.base === null && editor.legacy;
          const input = importing ? importing.draft : editor.draft;
          const draft = persistedDraft(input);
          const head = await this.writeDraft(editor, draft);
          if (!sameJson(head.draft, draft)) {
            if (!importing) {
              if (editor.base === null) throw new ProjectConflict();
              throw new Error('保存结果与输入不一致，已保留本地修改，请重试。');
            }
            editor.head = head;
            this.remember(head);
            this.clearLegacy(editor);
            if (!sameJson(editor.draft, input)) throw new ProjectConflict();
            editor.draft = head.draft;
          }
          editor.head = head;
          if (editor.draft === input) editor.draft = head.draft;
          editor.base = head.revision;
          editor.dirty = !sameJson(editor.draft, head.draft);
          this.remember(head);
          this.clearLegacy(editor);
          if (editor.dirty) this.saveRecovery(editor);
        }
        editor.status = 'saved';
        delete editor.error;
        this.forgetRecovery(editor);
        return editor.head;
      } catch (error) {
        editor.status = error instanceof ProjectConflict ? 'conflict' : 'error';
        editor.error = errorMessage(error, '旅行草稿暂未保存。');
        throw error;
      }
    };
    editor.write = write().finally(() => { delete editor.write; this.emit(); });
    this.emit();
    return editor.write;
  }

  flush = () => {
    const editor = this.active;
    if (!editor) return Promise.resolve(undefined);
    clearTimeout(this.timer);
    return this.flushEditor(editor);
  };

  private switchProject(action: () => Promise<Editor>, keepLocal = false) {
    if (this.transition) return Promise.reject(new Error('正在切换旅行，请稍候。'));
    const previous = this.active;
    const task = (async () => {
      if (previous && !keepLocal) await this.flushEditor(previous);
      const target = await action();
      if (previous && !keepLocal) await this.flushEditor(previous);
      if (this.active !== previous) throw new Error('正在编辑的草稿已保留，请重新打开需要切换的旅行。');
      this.select(target);
      return target.head;
    })().finally(() => { this.transition = undefined; this.emit(); });
    this.transition = task;
    this.emit();
    return task;
  }

  newProject = (draft = this.blank) => this.switchProject(async () => {
    const editor = this.createEditor(crypto.randomUUID(), draft);
    await this.flushEditor(editor);
    return editor;
  });

  saveCopy = () => this.switchProject(async () => {
    const source = this.active;
    const editor = this.createEditor(crypto.randomUUID(), source?.draft ?? this.blank);
    await this.flushEditor(editor);
    while (source && !sameJson(persistedDraft(source.draft), editor.draft)) {
      editor.draft = source.draft;
      editor.dirty = true;
      await this.flushEditor(editor);
    }
    if (source) this.forgetRecovery(source);
    return editor;
  }, true);

  private open(id: string, fallback?: TripDraft) {
    if (this.active?.id === id && this.active.dirty) return this.flush();
    return this.switchProject(async () => {
      const head = await this.api.load(id) ?? (fallback ? await this.api.create(id, fallback) : null);
      if (head) this.remember(head);
      const editor = this.recover(id, head);
      if (!editor) throw new Error('这份旅行已删除或暂不可读取。');
      return editor;
    });
  }

  openProject = (id: string) => this.open(id);
  openSavedProject = (id: string, draft: TripDraft) => this.open(id, draft);

  private confirmEditor(editor: Editor, head: TripProject, draft: TripDraft) {
    if (editor.confirmation) return editor.confirmation;
    const request = this.api.confirm(editor.id, head.revision).catch(async error => {
      const latest = await this.api.load(editor.id).catch(() => null);
      if (latest) this.remember(latest);
      if (latest && latest.confirmedSpecVersion !== null && !latest.hasDraftChanges && sameJson(latest.draft, draft)) return latest;
      if (latest && latest.revision !== head.revision || staleProject(error)) {
        const conflict = new ProjectConflict();
        editor.status = 'conflict';
        editor.error = conflict.message;
        editor.dirty = true;
        this.saveRecovery(editor);
        throw conflict;
      }
      throw error;
    }).then(receipt => {
      this.remember(receipt);
      if (sameJson(draft, receipt.draft) && receipt.confirmedSpecVersion !== null && !receipt.hasDraftChanges) {
        editor.head = receipt;
        editor.base = receipt.revision;
        if (editor.dirty) this.saveRecovery(editor);
      }
      return receipt;
    }).finally(() => {
      delete editor.confirmation;
      this.emit();
    });
    editor.confirmation = request;
    return request;
  }

  confirm = async () => {
    const editor = this.active, draft = editor && persistedDraft(editor.draft);
    if (!editor || !draft || this.transition) throw new Error('请先打开要规划的旅行草稿。');
    clearTimeout(this.timer);
    const head = await this.flushEditor(editor);
    if (this.active !== editor || !sameJson(draft, persistedDraft(editor.draft))) throw new Error('需求在保存期间有修改，请核对后再开始规划。');
    const receipt = await this.confirmEditor(editor, head, draft);
    if (this.active !== editor || !sameJson(draft, persistedDraft(editor.draft)) || !sameJson(draft, receipt.draft) || receipt.confirmedSpecVersion === null || receipt.hasDraftChanges) {
      throw new Error('需求在确认期间有修改，请核对后再开始规划。');
    }
    return receipt;
  };

  forgetDeletedProject = (id: string) => {
    this.forgotten.add(id);
    this.inventory.delete(id);
    if (this.active?.id === id) {
      clearTimeout(this.timer);
      this.forgetRecovery(this.active);
      this.select();
    } else this.emit();
  };

  removeProject = async (project: TripProject) => {
    await this.api.remove(project.id, project.revision);
    this.forgetDeletedProject(project.id);
  };

  refresh = async () => {
    const request = ++this.listRequest;
    const previous = [...this.inventory];
    const head = await this.api.list();
    if (request !== this.listRequest) return;
    const snapshot = new Set(head.map(project => project.id));
    const current = this.active?.id;
    head.forEach(project => this.remember(project));
    previous.forEach(([id, project]) => {
      if (id !== current && !snapshot.has(id) && this.inventory.get(id) === project) this.inventory.delete(id);
    });
    const editor = this.active;
    if (editor && !editor.dirty && !editor.write && !editor.confirmation) {
      const persisted = this.inventory.get(editor.id);
      if (persisted && persisted !== editor.head) {
        editor.head = persisted;
        editor.base = persisted.revision;
        editor.draft = persisted.draft;
      }
    }
    this.emit();
  };
}

export function useTripProjects(onError: (message: string, error?: boolean) => void) {
  const notify = useRef(onError);
  notify.current = onError;
  const ref = useRef<TripProjectEditor | null>(null);
  if (!ref.current) ref.current = new TripProjectEditor((message, error) => notify.current(message, error));
  const editor = ref.current;
  const snapshot = useSyncExternalStore(editor.subscribe, editor.snapshot, editor.snapshot);
  useEffect(() => { void editor.initialize(); }, [editor]);
  return { ...snapshot, setDraft: editor.setDraft, applyExtractedDraft: editor.applyExtractedDraft, flush: editor.flush,
    newProject: editor.newProject, openProject: editor.openProject, openSavedProject: editor.openSavedProject,
    removeProject: editor.removeProject, forgetDeletedProject: editor.forgetDeletedProject,
    refresh: editor.refresh, confirm: editor.confirm, saveCopy: editor.saveCopy };
}
