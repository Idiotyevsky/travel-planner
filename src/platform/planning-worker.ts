import { ApiSession } from '../core/api-session';
import { executeAuxiliaryTask } from '../core/auxiliary-task';
import { adjustmentCommitIssues, retainApprovedTrip } from '../core/adjustment-transaction';
import { planningWorkRemaining } from '../core/planning-context';
import { checkpointRun, planningRunSchema, type PlanningRun, type RunPersistence } from '../core/planning-run';
import { commitPlanningSubmission } from '../core/planning-submission';
import { planningProviderReplay } from '../core/planning-provider-responses';
import { executeHotelReviewTask, executePlanningTask, restorePlanningWork, stagePlanningResult } from '../core/planning-task';
import { routeLabel } from '../core/trip-route';
import { parseSavedTrip } from '../core/storage';
import type { Progress } from '../core/types';
import { commitScopedTripChange, getSettings, loadPlanningProviderReceipts, loadPlanningRun, loadTrip, requestForPlanning, savePlanningRun, saveTrip } from './bridge';
import { claimPlanningJob, finishPlanningJob, listenPlanningJobs, publishPlanningProgress, renewPlanningJob, reportWorkerError, type ClaimedJob } from './planning-jobs';

async function performJob(job: ClaimedJob) {
  const lease = { runId: job.run.id, generation: job.generation };
  const active = new AbortController();
  const heartbeat = setInterval(() => void renewPlanningJob(lease).catch(() => active.abort()), 2000);
  try {
    const run = planningRunSchema.parse(job.run) as PlanningRun;
    if (run.status === 'completed' && !run.submission) { await finishPlanningJob(lease, 'done'); return; }
    const runtime: RunPersistence = { run, save: (value, revision) => savePlanningRun(value, revision, lease), hostAdmission: { kind: 'desktop', generation: lease.generation } };
    const report = (value: Progress) => {
      const sources = value.sources?.slice(-60).map(({ id, title, url, excerpt, queriedAt, kind, state }) => ({ id, title, url, excerpt, queriedAt, kind, state }));
      if (!active.signal.aborted) void publishPlanningProgress(lease, { ...value, sources }).catch(() => {});
    };
    if (run.auxiliary) {
      runtime.hostReceipts = await loadPlanningProviderReceipts(run, lease);
      const message = await executeAuxiliaryTask({ runtime, settings: await getSettings(), signal: active.signal, progress: report,
        readTrip: async id => { const raw = await loadTrip(id); return raw ? parseSavedTrip(raw) : null; },
        write: async (change, revision) => parseSavedTrip((await commitScopedTripChange(change, lease, revision)).trip),
        dispatch: (operation, payload, signal, permit) => requestForPlanning(operation, payload, signal, permit, { lease }) });
      await finishPlanningJob(lease, 'done', message);
      return;
    }
    if (run.reuseFromRunId) runtime.reuse = await loadPlanningRun(run.reuseFromRunId).catch(() => undefined);
    if (!run.submission) {
      const existing = planningWorkRemaining(run);
      if (run.result && run.resultPhase !== 'mapping' && !existing.overview && !existing.dates.length) {
        const issues = run.previous ? adjustmentCommitIssues(run.previous, run.result) : [];
        if (issues.length) run.result = retainApprovedTrip(run.previous!, run.result, issues);
        if (run.result.lastAdjustment?.disposition !== 'rejected') stagePlanningResult(run, run.result, job.baseUpdatedAt);
        await checkpointRun(runtime);
      } else {
        runtime.hostReceipts = await loadPlanningProviderReceipts(run, lease);
        const settings = await getSettings();
        if (!settings.hasKey && run.resultPhase !== 'mapping') throw new Error('请先连接 DeepSeek，再继续规划。');
        const requirements = run.adjustment?.draft || run.draft;
        restorePlanningWork(run);
        const title = run.mode === 'hotel_review' ? `酒店综合比较 · ${run.previous?.plan.title || routeLabel(requirements)}` : routeLabel(requirements);
        const session = new ApiSession(run.previous ? 'adjustment' : 'planning', title, settings.apiPolicy, run.tripId, usage => {
          run.apiRun = usage;
          if (!active.signal.aborted) void publishPlanningProgress(lease, { text: '', usage }).catch(() => {});
          return checkpointRun(runtime);
        }, run.apiRun, (operation, payload, signal, permit) => requestForPlanning(operation, payload, signal, permit, { lease }), planningProviderReplay(runtime), runtime.hostAdmission);
        const task = { runtime, settings, signal: active.signal, session, base: job.baseUpdatedAt, progress: report };
        if (run.mode === 'hotel_review') await executeHotelReviewTask(task);
        else await executePlanningTask({ ...task, requirements });
      }
    }
    active.signal.throwIfAborted();
    if (run.result?.lastAdjustment?.disposition === 'rejected') {
      await finishPlanningJob(lease, 'failed', '调整未通过核验。请从任务记录查看未采用的方案和依据。');
      return;
    }
    if (run.submission && run.submission.review !== 'pending') {
      const result = await commitPlanningSubmission(runtime, (...args) => saveTrip(...args, lease));
      if (!result.finalized) throw new Error('行程已经保存，任务记录待同步。');
    }
    await finishPlanningJob(lease, 'done');
  } catch (error) {
    await finishPlanningJob(lease, 'failed', error instanceof Error ? error.message : '规划中断，可继续整理。').catch(() => {});
  } finally {
    clearInterval(heartbeat);
    active.abort();
  }
}

export async function runPlanningWorker() {
  const work = async () => {
    let wake: (() => void) | undefined;
    const unlisten = await listenPlanningJobs(() => wake?.()).catch(() => undefined);
    let failures = 0;
    let reported = false;
    try {
      for (;;) {
        let job: ClaimedJob | null = null;
        try {
          job = await claimPlanningJob();
          failures = 0;
          reported = false;
        } catch (error) {
          failures++;
          if (failures >= 3 && !reported) {
            reported = true;
            const message = error instanceof Error ? error.message : '后台规划执行器暂时无法认领任务，请重试或重启应用。';
            void reportWorkerError(`后台任务轮询连续失败：${message}`).catch(() => {});
          }
        }
        if (job) {
          await performJob(job);
          continue;
        }
        const delay = failures ? Math.min(5000, 1000 * failures) : 2500;
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => { wake = undefined; resolve(); }, delay);
          wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
        });
      }
    } finally {
      unlisten?.();
    }
  };
  // Holding a Web Lock keeps the hidden WebView2 renderer available for timers.
  if (navigator.locks) await navigator.locks.request(`shitu-desktop-planning-${crypto.randomUUID()}`, work);
  else await work();
}
