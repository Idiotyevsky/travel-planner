import { ApiSession, type ProviderReplay } from './api-session';
import { mergeApiRuns, type ApiRun } from './api-usage';
import { auxiliaryOperationKeySchema, auxiliaryTaskSchema, type AuxiliaryTaskInput } from './auxiliary-task-schema';
import { executeGeographyTask, newGeographyTaskState } from './geography-task';
import { hotelCandidates } from './hotels';
import { staySegmentKey } from './lodging';
import { fetchEntityMedia, hotelMediaTarget, mergeMediaSources, sightMediaTarget, type MediaTarget } from './media';
import { checkpointRun, newPlanningRun, type RunPersistence } from './planning-run';
import { prepareScopedTripChange, sameJson, type ScopedTripChange, type TripScope } from './scoped-trip-change';
import { serializedToolResult } from './tool-result';
import { canReplayTripCommand } from './trip-commits';
import type { ApiDispatch } from './provider-dispatch';
import { restoreProviderReceipts } from './provider-recovery';
import type { Operation, Progress, SavedTrip, Settings } from './types';
import { collectTripWeather } from './weather-task';
import { tripWeatherTargets } from './weather-evidence';

const responseBytes = 24_000_000;
const oneResponseBytes = 5_000_000;
type TripReader = (id: string) => Promise<SavedTrip | null>;
type ScopedWriter = (change: ScopedTripChange, revision: number) => Promise<SavedTrip>;

export function newAuxiliaryRun(trip: SavedTrip, input: AuxiliaryTaskInput) {
  const run = newPlanningRun(trip.draft, crypto.randomUUID(), trip);
  run.mode = 'auxiliary';
  run.auxiliary = auxiliaryTaskSchema.parse({ ...input, responses: {}, applied: [], ...(input.kind === 'map' && { state: newGeographyTaskState() }) });
  return run;
}

export function auxiliaryTitle(auxiliary: AuxiliaryTaskInput) {
  if (auxiliary.kind === 'media') return `补查图片 · ${auxiliary.target.title}`;
  if (auxiliary.kind === 'weather') return '补查出行天气';
  if (auxiliary.input.kind === 'prepareMap' && auxiliary.input.hotelChangeId) return '核对住宿接驳';
  return { routes: '更新路线', prepareMap: '补齐地图资料', hotelComparison: '补查住宿位置', places: '调查地点', transportSelection: '补查候选班次接驳' }[auxiliary.input.kind];
}

function responseJournal(runtime: RunPersistence): ProviderReplay {
  const { auxiliary } = runtime.run;
  if (!auxiliary) throw new Error('缺少补查任务内容。');
  const encode = new TextEncoder();
  const size = (value: unknown) => encode.encode(serializedToolResult(value)).length;
  let total = size(auxiliary.responses);
  const unavailable = () => new Error('本次补查回执超过本机任务保存上限，已保留调用记录和此前已保存的资料。');
  const keyOf = (digest: string, tool?: string) => tool ? `${tool}:${digest}` : digest;
  const remember = (digest: string, value: unknown, observedAt: string, _stage: string, _operation: Operation, tool?: string) => {
    const key = keyOf(digest, tool);
    const entry = { value, observedAt };
    const old = auxiliary.responses[key];
    const oldBytes = old ? size(old) : 0;
    const overhead = old ? 0 : key.length + 4;
    let bytes = Infinity;
    try { if (value !== undefined) bytes = size(entry); } catch { /* Keep a marker even when the response cannot be replayed. */ }
    const fits = bytes + overhead <= oneResponseBytes && total - oldBytes + overhead + bytes <= responseBytes;
    auxiliary.responses[key] = fits ? entry : { unavailable: true };
    total += overhead + (fits ? bytes : size({ unavailable: true })) - oldBytes;
    return fits;
  };
  restoreProviderReceipts(runtime, remember);
  return {
    read(digest, _stage, _operation, tool) {
      const saved = auxiliary.responses[keyOf(digest, tool)];
      if (!saved) return;
      if ('unavailable' in saved) throw unavailable();
      return { value: saved.value, observedAt: saved.observedAt };
    },
    write(digest, value, observedAt, stage, operation, tool) {
      if (!remember(digest, value, observedAt, stage, operation, tool)) throw unavailable();
    },
  };
}

export type ScopedTaskCommit = (operationKey: string, observed: SavedTrip, scope: TripScope, materialize: (latest: SavedTrip) => SavedTrip) => Promise<SavedTrip>;

const staleHead = (error: unknown) => !!(error && typeof error === 'object' && 'code' in error && error.code === 'trip_scope_stale');

async function sendScoped(write: ScopedWriter, command: ScopedTripChange, revision: number, signal: AbortSignal) {
  try { return await write(command, revision); }
  catch (error) {
    if (!canReplayTripCommand(error)) throw error;
    signal.throwIfAborted();
    return write(command, revision);
  }
}

async function completeScopedOperation(runtime: RunPersistence, key: string) {
  const { run } = runtime, task = run.auxiliary!, command = run.scopedSubmission;
  task.applied.push(key);
  delete run.scopedSubmission;
  delete run.scopedOperationKey;
  try { await checkpointRun(runtime); }
  catch (error) {
    task.applied.pop();
    if (command) { run.scopedSubmission = command; run.scopedOperationKey = key; }
    throw error;
  }
}

function scopedTaskCommit(runtime: RunPersistence, readTrip: TripReader, write: ScopedWriter, signal: AbortSignal): ScopedTaskCommit {
  const { run } = runtime;
  const auxiliary = run.auxiliary!;
  return async (rawKey, observed, scope, materialize) => {
    const key = auxiliaryOperationKeySchema.parse(rawKey);
    if (observed.id !== run.tripId || scope.kind !== (auxiliary.kind === 'map' ? 'geography' : auxiliary.kind)) throw new Error('补查结果与任务范围不一致。');
    const latest = async () => {
      const trip = await readTrip(observed.id);
      if (!trip) throw new Error('关联旅行已删除，补查结果未写入。');
      return trip;
    };
    if (auxiliary.applied.includes(key)) return latest();
    for (let attempt = 0; attempt < 4; attempt++) {
      signal.throwIfAborted();
      if (run.scopedSubmission && run.scopedOperationKey !== key) throw new Error('前一个补查结果仍待保存。已取得的外部回复保存在任务中。');
      let command = run.scopedSubmission;
      let trip: SavedTrip;
      if (!command) {
        trip = await latest();
        command = prepareScopedTripChange(trip, materialize(trip), scope, crypto.randomUUID());
        if (command.edits.length) {
          run.scopedSubmission = command;
          run.scopedOperationKey = key;
          try { await checkpointRun(runtime); }
          catch (error) { delete run.scopedSubmission; delete run.scopedOperationKey; throw error; }
        }
      }
      try {
        trip = command.edits.length ? await sendScoped(write, command, run.revision, signal) : await latest();
      } catch (error) {
        if (!staleHead(error) || attempt === 3) throw error;
        delete run.scopedSubmission;
        delete run.scopedOperationKey;
        continue;
      }
      await completeScopedOperation(runtime, key);
      return trip;
    }
    throw new Error('当前行程持续变化，补查结果仍保存在任务中。');
  };
}

function matchingMediaBindings(trip: SavedTrip, target: MediaTarget): string[] {
  const matches = (candidate: MediaTarget) => candidate.key === target.key && candidate.title === target.title && candidate.roomName === target.roomName &&
    candidate.url === target.url && sameJson([...candidate.sourceIds].sort(), [...target.sourceIds].sort());
  if (target.kind === 'hotel') {
    const options = [undefined, ...(trip.plan.stay.segments || []).map(staySegmentKey)].flatMap(key => hotelCandidates(trip, key));
    return [...new Set(options.filter(candidate => matches(hotelMediaTarget(candidate, trip))).map(candidate => JSON.stringify([candidate.booking.id, candidate.booking.city, candidate.optionIndex])))].sort();
  }
  return [...new Set(trip.plan.days.flatMap(day => day.items.filter(item => item.category === 'sight' && matches(sightMediaTarget(item)))
    .map(item => JSON.stringify([day.city || trip.draft.destination, item.location || item.title]))))].sort();
}

function mediaBasis(trip: SavedTrip, target: MediaTarget) {
  const bindings = matchingMediaBindings(trip, target);
  const evidence = trip.sources.filter(source => target.sourceIds.includes(source.id)).map(source => [source.id, source.url, source.state, source.hotelContext]);
  return { bindings, evidence };
}

type AuxiliaryExecution = {
  runtime: RunPersistence; settings: Settings; signal: AbortSignal; readTrip: TripReader; write: ScopedWriter;
  dispatch: ApiDispatch; progress?: (value: Progress) => void;
};

export async function executeAuxiliaryTask({ runtime, settings, signal, readTrip, write, dispatch, progress }: AuxiliaryExecution) {
  const { run } = runtime, task = run.auxiliary, observed = run.previous;
  if (!task || run.mode !== 'auxiliary' || !observed || observed.id !== run.tripId) throw new Error('补查任务缺少已保存行程和原始范围。');
  if (run.status === 'completed') return task.message;
  const kind: ApiRun['kind'] = task.kind !== 'map' ? task.kind : task.input.kind === 'routes' ? 'routes' : 'places';
  const finalOperation = task.kind === 'media' ? 'media:photos' : task.kind === 'weather' ? 'weather:forecasts' : 'finish:usage';
  const replay = responseJournal(runtime);
  const session = new ApiSession(kind, auxiliaryTitle(task), settings.apiPolicy, observed.id, usage => {
    run.apiRun = usage;
    progress?.({ text: '', usage });
    return checkpointRun(runtime);
  }, run.apiRun, dispatch, replay, runtime.hostAdmission);
  session.run.id = run.id;
  const commit = scopedTaskCommit(runtime, readTrip, write, signal);
  run.status = 'running';
  try {
    if (run.scopedSubmission) {
      signal.throwIfAborted();
      const pending = run.scopedSubmission, key = auxiliaryOperationKeySchema.parse(run.scopedOperationKey);
      try { await sendScoped(write, pending, run.revision, signal); }
      catch (error) {
        if (!staleHead(error)) throw error;
        delete run.scopedSubmission;
        delete run.scopedOperationKey;
      }
      if (run.scopedSubmission) await completeScopedOperation(runtime, key);
    }
    if (task.applied.includes(finalOperation)) {
      run.status = 'completed';
      await checkpointRun(runtime);
      return task.message;
    }
    await checkpointRun(runtime);
    progress?.({ text: auxiliaryTitle(task), phase: 'checking' });
    if (task.kind === 'map') {
      const hotelChangeId = task.input.kind === 'prepareMap' ? task.input.hotelChangeId : undefined;
      if (hotelChangeId) {
        const current = await readTrip(observed.id);
        if (observed.localChange?.id !== hotelChangeId || current?.localChange?.id !== hotelChangeId) throw new Error('住宿选择已经变化，请从当前行程重新核对接驳。');
      } else if (!settings.hasAmapKey && !task.state.placeInvestigation) throw new Error('请先配置高德 Web 服务 Key，再继续地点或路线补查。');
      const outcome = await executeGeographyTask({ input: task.input, state: task.state, observed, settings, signal, session,
        checkpoint: () => checkpointRun(runtime), commit, progress });
      task.message = outcome.message.slice(0, 1500);
      task.gaps = outcome.gaps?.slice(0, 100).map(gap => gap.slice(0, 1500));
      session.finish(task.gaps?.length ? 'failed' : 'completed');
      await session.flush();
      await commit('finish:usage', observed, { kind: 'geography' }, current => ({ ...current, apiRuns: mergeApiRuns(current.apiRuns, [session.snapshot()]) }));
    } else if (task.kind === 'weather') {
      if (!settings.hasAmapKey && !Object.keys(task.responses).length) throw new Error('请先配置高德 Web 服务 Key，再补查出行天气。');
      const target = tripWeatherTargets(observed);
      const applicable = (trip: SavedTrip | null): trip is SavedTrip => !!trip && sameJson(target, tripWeatherTargets(trip));
      const current = await readTrip(observed.id);
      if (!applicable(current)) throw new Error('出行城市或日期已变更，请从当前行程补查天气。');
      const next = await collectTripWeather(current, session, signal, async () => {}, value => progress?.(value));
      const sources = next.sources.slice(current.sources.length);
      task.message = sources.length ? `已补充 ${new Set(sources.map(s=>s.weatherForecast?.adcode)).size} 个城市的出行预报。` : '没有取得新的适用预报。已有资料可继续查看。';
      session.finish();
      await session.flush();
      await commit(finalOperation, observed, { kind: 'weather' }, latest => {
        if (!applicable(latest)) throw new Error('补查期间出行城市或日期已变更，请从当前行程重试。');
        const fresh = sources.filter(source => !latest.sources.some(prior => prior.weatherForecast && prior.queriedAt === source.queriedAt && sameJson(prior.weatherForecast, source.weatherForecast)));
        return { ...latest, sources: [...latest.sources, ...fresh.slice(0, 200 - latest.sources.length)], apiRuns: mergeApiRuns(latest.apiRuns, [session.snapshot()]) };
      });
    } else {
      const target = task.target, basis = mediaBasis(observed, target);
      const verify = (trip: SavedTrip | null): trip is SavedTrip => !!trip && basis.bindings.length > 0 && sameJson(basis, mediaBasis(trip, target));
      if (!verify(await readTrip(observed.id))) throw new Error('原景点或房型资料已变化，请从当前行程重新补查图片。');
      const result = await fetchEntityMedia(observed, target, signal, session);
      task.message = result.message.slice(0, 1500);
      session.finish();
      await session.flush();
      await commit('media:photos', observed, { kind: 'media', key: target.key }, current => {
        if (!verify(current)) throw new Error('补查期间景点或房型资料已变化，原行程保留。');
        const checkedAt = result.sources.reduce((time, source) => source.queriedAt > time ? source.queriedAt : time, session.run.startedAt);
        const previous = current.mediaLookups?.[target.key];
        const lookup = !previous || checkedAt >= previous.checkedAt ? { checkedAt, message: task.message! } : previous;
        return { ...current, sources: mergeMediaSources(current.sources, result.sources),
          mediaLookups: { ...current.mediaLookups, [target.key]: lookup }, apiRuns: mergeApiRuns(current.apiRuns, [session.snapshot()]) };
      });
    }
    run.status = 'completed';
    await checkpointRun(runtime);
    return task.message;
  } catch (error) {
    run.status = 'interrupted';
    // A staged write may have reached the host. Preserve its original payload and accounting for replay.
    if (!run.scopedSubmission) { session.finish(signal.aborted ? 'cancelled' : 'failed'); await session.flush().catch(() => {}); }
    throw error;
  }
}
