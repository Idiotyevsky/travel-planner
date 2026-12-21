import { planningWorkRemaining } from '../core/planning-context';
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import type { Operation, SavedTrip, Settings } from '../core/types';
import { apiRunSchema, type ApiRun } from '../core/api-usage';
import type { PlanningRun } from '../core/planning-run';
import type { PlanningCommitGuard } from '../core/trip-commits';
import type { TripObjectChange, TripObjectReceipt } from '../core/trip-object-change';
import type { ScopedTripChange } from '../core/scoped-trip-change';
import { tripProjectSchema, tripSpecVersionSchema } from '../core/trip-project';
import type { TripDraft } from '../core/types';
import type { TripCatalog } from '../core/trip-catalog';
import type { DispatchPermit } from '../core/provider-dispatch';
import { canRecoverHostReceipt, providerRecoverySchema } from '../core/provider-recovery';

export const desktop = isTauri();
export type PlanningLease = { runId: string; generation: number };
function bridgeError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === 'string') { try { return bridgeError(JSON.parse(value)); } catch { return new Error(value); } }
  const data = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.assign(new Error(typeof data.error === 'string' ? data.error : '请求未完成，请查看调用记录'),
    typeof data.status === 'number' ? { status: data.status, retryAfter: data.retryAfter, retryAtMs: data.retryAtMs } : {},
    typeof data.code === 'string' ? { code: data.code, retryable: data.retryable === true, scope: data.scope } : {},
    data.dispatchState === 'not_admitted' ? { dispatchState: data.dispatchState } : {});
}
/** Replace any lone UTF-16 surrogates (e.g. from `.slice()` cutting an emoji in half) so Rust `serde_json` never throws `unexpected end of hex escape`. */
export function sanitizeWellFormedString(value: string): string {
  const fn = (value as string & { toWellFormed?: () => string }).toWellFormed;
  if (typeof fn === 'function') return fn.call(value);
  return value.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

export function sanitizeWellFormedValue<T>(value: T): T {
  if (typeof value === 'string') return sanitizeWellFormedString(value) as T;
  if (Array.isArray(value)) return value.map(item => sanitizeWellFormedValue(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item !== undefined) out[key] = sanitizeWellFormedValue(item);
    }
    return out as T;
  }
  return value;
}

export async function bridge<T>(command: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const safeArgs = sanitizeWellFormedValue(args);
  if (desktop) {
    let response: T;
    try { response = await invoke<T>(command, safeArgs); }
    catch (error) { throw bridgeError(error); }
    signal?.throwIfAborted();
    return response;
  }
  const response = await fetch(`/__bridge/${command}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(safeArgs), signal });
  const result = await response.json();
  if (!response.ok) throw bridgeError(result.error || '请求失败，请稍后再试');
  return result as T;
}
export const request = (operation: Operation, payload: unknown, signal?: AbortSignal) => bridge<unknown>('api_request', { operation, payload }, signal);
export const requestForPlanning = (operation: Operation, payload: unknown, signal: AbortSignal | undefined, permit: DispatchPermit, scope: { lease: PlanningLease } | { planningRunId: string; dispatchOwner?: string }) =>
  bridge<unknown>('api_request', { operation, payload, permit, ...scope }, signal);
export async function loadPlanningProviderReceipts(run: PlanningRun, lease?: PlanningLease) {
  if (!run.apiRun?.calls.some(canRecoverHostReceipt)) return [];
  const rows = await bridge<unknown[]>('load_planning_provider_receipts', lease ? { lease } : { id: run.id, dispatchOwner: run.dispatchOwner });
  return rows.flatMap(row => {
    const parsed = providerRecoverySchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}
export const getSettings = () => bridge<Settings>('get_settings');
export type MapCredentials = { amapJsKey: string; amapJsSecurity: string; clearAmapJs: boolean };
export type ExtraCredentials = {
  fastApiKey?: string;
  clearFastKey?: boolean;
  bochaKey?: string;
  clearBochaKey?: boolean;
  tavilyKey?: string;
  clearTavilyKey?: boolean;
};
export type EditableSettings = Pick<
  Settings,
  | 'model'
  | 'provider'
  | 'baseUrl'
  | 'providerModels'
  | 'fastEnabled'
  | 'fastProvider'
  | 'fastBaseUrl'
  | 'fastModel'
  | 'searchEnabled'
  | 'searchProvider'
  | 'apiPolicy'
  | 'editorialStyle'
  | 'editorialStyleNote'
>;
export const saveSettings = (
  settings: EditableSettings,
  apiKey: string,
  amapKey: string,
  clearKey = false,
  clearAmapKey = false,
  map?: MapCredentials,
  extra?: ExtraCredentials,
) => bridge<Settings>('save_settings', { settings, apiKey, amapKey, clearKey, clearAmapKey, ...map, ...extra });
export const saveApiRun = (run: ApiRun) => bridge<void>('save_api_run', { run });
export const savePlanningRun = (run: PlanningRun, expectedRevision: number | null, lease?: PlanningLease) => bridge<void>('save_planning_run', { run, expectedRevision, lease });
export const loadPlanningRunSummaries = async () => {
  const { planningRunSummarySchema } = await import('../core/planning-run-summary');
  return (await bridge<unknown[]>('load_planning_run_summaries')).flatMap(value => {
    const parsed = planningRunSummarySchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
};
export const loadPlanningRun = async (id: string): Promise<PlanningRun | undefined> => {
  const { planningRunSchema } = await import('../core/planning-run');
  const parsed = planningRunSchema.safeParse(await bridge<unknown>('load_planning_run', { id }));
  if (!parsed.success || parsed.data.status === 'discarded') return;
  const run = parsed.data as PlanningRun;
  if (run.status !== 'completed') return run;
  const remaining = planningWorkRemaining(run);
  return run.result && (remaining.overview || remaining.dates.length) ? { ...run, status: 'interrupted' } : undefined;
};
// Keep the bounded compatibility reader for older clients and diagnostics.
export const loadPlanningRuns = async () => {
  const { planningRunSchema } = await import('../core/planning-run');
  return (await bridge<unknown[]>('load_planning_runs')).flatMap(value => {
    const parsed = planningRunSchema.safeParse(value);
    if (!parsed.success || parsed.data.status === 'discarded') return [];
    const run = parsed.data as PlanningRun;
    if (run.status !== 'completed') return [run];
    const remaining = planningWorkRemaining(run);
    return run.result && (remaining.overview || remaining.dates.length) ? [{ ...run, status: 'interrupted' as const }] : [];
  });
};
export const loadApiRuns = async () => (await bridge<unknown[]>('load_api_runs')).flatMap(value => { const parsed = apiRunSchema.safeParse(value); return parsed.success ? [parsed.data] : []; });
export const loadTrips = () => bridge<SavedTrip[]>('load_trips');
export const loadTripCatalog = () => bridge<TripCatalog>('load_trip_catalog');
export const loadRawTripRecord = (locator: string) => bridge<unknown>('load_raw_trip_record', { locator });
export const revealTripUpgradeBackup = () => bridge<void>('reveal_trip_upgrade_backup');
export const loadTrip = (id: string) => bridge<unknown>('load_trip', { id });
export const hasPlanningCommitReceipt = (runId: string, commandId: string) => bridge<boolean>('has_planning_commit_receipt', { runId, commandId });
export const listTripProjects = async () => tripProjectSchema.array().parse(await bridge<unknown>('list_trip_projects'));
export const loadTripProject = async (id: string) => tripProjectSchema.nullable().parse(await bridge<unknown>('load_trip_project', { id }));
export const createTripProject = async (id: string, draft: TripDraft) => tripProjectSchema.parse(await bridge<unknown>('create_trip_project', { id, draft }));
export const saveTripProjectDraft = async (id: string, expectedRevision: number, draft: TripDraft) => tripProjectSchema.parse(await bridge<unknown>('save_trip_project_draft', { id, expectedRevision, draft }));
export const confirmTripProject = async (id: string, expectedRevision: number) => tripProjectSchema.parse(await bridge<unknown>('confirm_trip_project', { id, expectedRevision }));
export const deleteTripProject = (id: string, expectedRevision: number) => bridge<void>('delete_trip_project', { id, expectedRevision });
export const loadTripSpecVersion = async (id: string, version: number) => tripSpecVersionSchema.nullable().parse(await bridge<unknown>('load_trip_spec_version', { id, version }));
export const listTripSpecVersions = async (id: string) => tripSpecVersionSchema.array().parse(await bridge<unknown>('list_trip_spec_versions', { id }));
export const applyTripObjectChange = (change: TripObjectChange) => bridge<TripObjectReceipt>('apply_trip_object_change', { change });
export const commitScopedTripChange = (change: ScopedTripChange, lease?: PlanningLease, checkpointRevision?: number) => bridge<TripObjectReceipt>('commit_scoped_trip_change', { change, lease, checkpointRevision });
export type TripVersionSummary = { revision: number; kind: 'legacy_snapshot' | 'initial' | 'revision'; updatedAt: string; recordedAt: string; readable: boolean; specVersion?: number | null };
export const loadTripVersions = (id: string) => bridge<TripVersionSummary[]>('list_trip_versions', { id });
export const loadTripVersion = (id: string, revision: number) => bridge<unknown>('load_trip_version', { id, revision });
export async function saveTrip(trip: SavedTrip, expectedUpdatedAt: string | null = null, commandId?: string, planning?: PlanningCommitGuard, lease?: PlanningLease): Promise<SavedTrip> {
  const saved = await bridge<SavedTrip | null>('save_trip', { trip, expectedUpdatedAt, commandId, planning, lease });
  if (saved) return saved;
  const current = (await loadTrips()).find(item => item.id === trip.id);
  if (!current) throw new Error('行程已不在本机存档中，请重新打开后操作。');
  return current;
}
export const deleteTrip = (id: string, expectedUpdatedAt: string) => bridge<void>('delete_trip', { id, expectedUpdatedAt });
export async function openCtripHotel(url: string) {
  if (desktop) await bridge<void>('open_ctrip_hotel', { url });
  else window.open(url, '_blank', 'noopener,noreferrer');
}
export async function openExternal(url: string) {
  if (desktop && new URL(url).hostname === 'hotels.ctrip.com') { await openCtripHotel(url); return; }
  if (desktop) { const { openUrl } = await import('@tauri-apps/plugin-opener'); await openUrl(url); }
  else window.open(url, '_blank', 'noopener,noreferrer');
}
export async function exportFile(name: string, content: string, format: boolean | 'json' | 'markdown' | 'html' = false) {
  const mode = format === true ? 'json' : format === false ? 'markdown' : format;
  if (desktop) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const filter = mode === 'json'
      ? { name: '行程备份', extensions: ['json'] }
      : mode === 'html'
        ? { name: '便携行旅折页', extensions: ['html'] }
        : { name: 'Markdown 文档', extensions: ['md'] };
    const path = await save({ defaultPath: name, filters: [filter] });
    if (path) await bridge('export_file', { path, content });
    return Boolean(path);
  }
  const mime = mode === 'json' ? 'application/json' : mode === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export type AssistantSnapshotElement = {
  ref: number;
  tag: string;
  role?: string;
  inputType?: string;
  text: string;
  placeholder?: string;
  value?: string;
  disabled?: boolean;
};

export type AssistantPageSnapshot = {
  hotelSelection?: unknown;
  url: string;
  title: string;
  readyState: string;
  scrollY: number;
  scrollHeight: number;
  viewportHeight: number;
  needsTakeover: boolean;
  takeoverReason: string;
  elements: AssistantSnapshotElement[];
  text: string;
  images: Array<{ url: string; caption?: string; width?: number; height?: number }>;
  error?: string;
};

export type AssistantBrowserMode = 'background' | 'observe' | 'takeover' | 'close';

export async function assistantBrowserOpen(
  url: string,
  options?: { show?: boolean; hotelQuery?: { checkIn?: string; checkOut?: string; adults?: number; rooms?: number } },
): Promise<{
  url: string;
  title: string;
  visible: boolean;
  needsTakeover: boolean;
  takeoverReason: string;
  snapshot: AssistantPageSnapshot;
}> {
  if (!desktop) throw new Error('助手浏览器仅在桌面端应用中可用。');
  return bridge('assistant_browser_open', {
    url,
    show: options?.show ?? false,
    hotelQuery: options?.hotelQuery,
  });
}

export async function assistantBrowserSnapshot(): Promise<AssistantPageSnapshot> {
  if (!desktop) throw new Error('助手浏览器仅在桌面端应用中可用。');
  return bridge('assistant_browser_snapshot');
}

export async function assistantBrowserClick(refId: number): Promise<{ ok: boolean; blocked?: boolean; clickedText?: string; url?: string; error?: string }> {
  if (!desktop) throw new Error('助手浏览器仅在桌面端应用中可用。');
  return bridge('assistant_browser_click', { refId });
}

export async function assistantBrowserType(refId: number, text: string, pressEnter = false): Promise<{ ok: boolean; blocked?: boolean; url?: string; error?: string }> {
  if (!desktop) throw new Error('助手浏览器仅在桌面端应用中可用。');
  return bridge('assistant_browser_type', { refId, text, pressEnter });
}

export async function assistantBrowserScroll(direction: 'down' | 'up' | 'top' | 'bottom', amount = 620): Promise<{ ok: boolean; scrollY: number; scrollHeight: number; viewportHeight: number }> {
  if (!desktop) throw new Error('助手浏览器仅在桌面端应用中可用。');
  return bridge('assistant_browser_scroll', { direction, amount });
}

export async function assistantBrowserScreenshot(): Promise<{ supported: boolean; dataUrl?: string; reason?: string }> {
  if (!desktop) throw new Error('助手浏览器仅在桌面端应用中可用。');
  return bridge('assistant_browser_screenshot');
}

export async function assistantBrowserSetMode(mode: AssistantBrowserMode, title?: string): Promise<{ open: boolean; visible: boolean; mode: string }> {
  if (!desktop) return { open: false, visible: false, mode: 'closed' };
  return bridge('assistant_browser_set_mode', { mode, title });
}

type ChatFragment = {choices?:{finish_reason?:string;delta?:{content?:string;reasoning_content?:string;
  tool_calls?:{index:number;id?:string;function?:{name?:string;arguments?:string}}[]}}[];error?:unknown};

export function chatCollector(onText:(text:string)=>void) {
  let content='',reasoning='',finish='',failed=false;
  const calls:{id:string;type:'function';function:{name:string;arguments:string}}[]=[];
  return {
    push(part:ChatFragment) {
      if(part.error)failed=true;
      const first=part.choices?.[0], d=first?.delta;
      if(first?.finish_reason)finish=first.finish_reason;
      if(d?.content){content+=d.content;onText(content);}
      reasoning+=d?.reasoning_content||'';
      for(const chunk of d?.tool_calls||[]){
        if(!Number.isInteger(chunk.index)||chunk.index<0||chunk.index>32){failed=true;continue;}
        const call=calls[chunk.index]??={id:'',type:'function',function:{name:'',arguments:''}};
        if(chunk.id)call.id=chunk.id;
        call.function.name+=chunk.function?.name||'';
        call.function.arguments+=chunk.function?.arguments||'';
      }
    },
    result(){
      if(!finish||failed)throw Error('模型回复未完成');
      return {choices:[{finish_reason:finish,message:{role:'assistant',content,reasoning_content:reasoning||undefined,tool_calls:calls.length?calls:undefined}}]};
    },
  };
}
export async function streamCounselChat(payload:unknown,signal:AbortSignal,onText:(text:string)=>void){
  if(!desktop)return request('chat',payload,signal);
  signal.throwIfAborted();
  const collector=chatCollector(onText);
  const channel=new Channel<ChatFragment>();
  channel.onmessage=part=>{if(!signal.aborted)collector.push(part);};
  try {
    const raw=await invoke<{streamed?:boolean}>('api_request',{operation:'chat',payload:{...sanitizeWellFormedValue(payload as object),stream:true},chatEvents:channel});
    signal.throwIfAborted();
    return raw.streamed?collector.result():raw;
  } catch(e){signal.throwIfAborted();throw bridgeError(e);}
}
