import { planningWorkRemaining } from './planning-context';
import { version } from '../../package.json';
import { checkpointRun, type PlanningRun, type RunPersistence } from './planning-run';
import { parseSavedTrip, savedTripSchema } from './storage';
import { canReplayTripCommand, withWriteVersion, type PlanningCommitGuard } from './trip-commits';
import { revalidateTrip } from './trip-validation';
import { confirmedReuseNotice, planningFingerprint, reviewConfirmedDateReuse, setPlanningStep } from './planning-steps';
import { requiredTripSchemaVersion, type SavedTrip } from './types';

export function planningTripId(run: PlanningRun) {
  return run.tripId || run.previous?.id || run.result?.id || run.apiRun?.tripId;
}

export function planningBase(run: PlanningRun, stored?: SavedTrip) {
  // A legacy checkpoint has no recorded receipt. Only recognize a prior partial
  // commit when the saved result and current stored version actually match.
  const legacySavedVersion = run.result && stored?.updatedAt === run.result.updatedAt ? stored.updatedAt : undefined;
  const base = run.savedResultUpdatedAt ?? legacySavedVersion ?? run.previous?.updatedAt ?? null;
  if ((stored?.updatedAt ?? null) !== base) throw new Error('原行程已有修改或已删除，请从当前版本发起调整。已有调查成果仍可查看。');
  return base;
}

export function prepareTripWrite(trip: SavedTrip) {
  const checked = revalidateTrip({ ...structuredClone(trip), generatorVersion: version });
  return { ...checked, schemaVersion: Math.max(2, requiredTripSchemaVersion(checked), requiredTripSchemaVersion(trip), trip.schemaVersion || 1) };
}

export function stagePlanningSubmission(run: PlanningRun, trip: SavedTrip, baseUpdatedAt: string | null, review?: 'pending') {
  const local = !!(run.localSchedule || run.transportSelection || run.ticketSelection);
  const checked = prepareTripWrite(local ? parseSavedTrip(trip) : trip);
  // A local edit supplies its own bounded changes to the stored plan.
  const output = local ? { ...trip, checks: checked.checks, status: checked.status,
    schemaVersion: checked.schemaVersion, generatorVersion: checked.generatorVersion } : checked;
  const prepared = withWriteVersion(output, baseUpdatedAt);
  // Normalize before checkpointing so a restart sends the very same payload,
  // even when validation defaults or freshness change between attempts.
  run.result = savedTripSchema.parse(prepared);
  if (run.confirmedBase) {
    const result = run.result;
    const reuse = reviewConfirmedDateReuse(run, result.draft, result.plan, result.sources);
    const notice = confirmedReuseNotice(run, reuse.checked);
    result.checks = result.checks.filter(check => check.code !== 'published_planning_reuse');
    if (notice) result.checks.push(notice);
    result.checks.push(...reuse.pending.map(message => ({ severity: 'warning' as const, message })));
    if (reuse.pending.length) {
      if (result.status === 'complete') result.status = 'needs_review';
      const verify = run.steps?.verify;
      if (verify?.status === 'passed') setPlanningStep(run, 'verify', { status: 'blocked', inputFingerprint: verify.inputFingerprint, reason: reuse.pending.join('；') });
    }
  }
  run.submission = { commandId: crypto.randomUUID(), baseUpdatedAt, ...(review && { review }) };
  setPlanningStep(run, 'commit', { status: 'pending', inputFingerprint: commitFingerprint(run, run.submission, run.result), dependsOn: run.steps?.verify ? ['verify'] : [] });
}

function commitFingerprint(run: PlanningRun, submission: NonNullable<PlanningRun['submission']>, result: SavedTrip) {
  return planningFingerprint({ rule: 'commit-v1', specVersion: run.specVersion, validation: run.steps?.verify?.outputId,
    commandId: submission.commandId, baseUpdatedAt: submission.baseUpdatedAt, resultUpdatedAt: result.updatedAt });
}


type WriteSubmission = (trip: SavedTrip, base: string | null, commandId: string, planning: PlanningCommitGuard) => Promise<SavedTrip>;

export async function commitPlanningSubmission(runtime: RunPersistence, write: WriteSubmission) {
  const { run } = runtime;
  const { result, submission } = run;
  if (!result || !submission) throw new Error('没有可继续保存的方案');
  if (submission.review === 'pending') throw new Error('请先查看差异并确认采用。');
  const inputFingerprint = commitFingerprint(run, submission, result);
  const dependsOn = run.steps?.verify ? ['verify' as const] : [];
  if (run.steps?.commit?.status !== 'running' || run.steps.commit.inputFingerprint !== inputFingerprint) {
    const previous = run.steps;
    setPlanningStep(run, 'commit', { status: 'running', inputFingerprint, dependsOn });
    try { await checkpointRun(runtime); }
    catch (error) { run.steps = previous; throw error; }
  }
  let trip: SavedTrip;
  try {
    trip = await write(result, submission.baseUpdatedAt, submission.commandId, { runId: run.id, revision: run.revision });
  } catch (error) {
    // The host may already have committed. Keep the exact guard and command for replay.
    if (!canReplayTripCommand(error)) {
      setPlanningStep(run, 'commit', { status: 'failed', inputFingerprint, dependsOn, reason: error instanceof Error && error.message || '本机暂未保存方案' });
      await checkpointRun(runtime).catch(() => {});
    }
    throw error;
  }
  const committing = run.steps;
  setPlanningStep(run, 'commit', { status: 'passed', inputFingerprint, dependsOn, outputId: planningFingerprint({ commandId: submission.commandId, updatedAt: result.updatedAt }) });
  const { overview, dates } = planningWorkRemaining(run, result);
  const unfinished = overview || dates.length > 0;
  run.savedResultUpdatedAt = result.updatedAt;
  run.status = unfinished ? 'interrupted' : 'completed';
  delete run.submission;
  try { await checkpointRun(runtime); }
  catch {
    // The durable proposal can replay the receipt if finishing the checkpoint failed.
    run.submission = submission;
    run.status = 'interrupted';
    run.steps = committing;
    return { trip, unfinished, finalized: false };
  }
  return { trip, unfinished, finalized: true };
}
