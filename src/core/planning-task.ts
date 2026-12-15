import { generateTrip } from './agent';
import { needsProposalReview } from './adjustment-proposal';
import { adjustmentCommitIssues, protectedScheduleConflicts, protectedScheduleMessage, retainApprovedTrip } from './adjustment-transaction';
import type { ApiSession } from './api-session';
import { prepareTripMap } from './map-plan';
import { pendingDate, planningWorkRemaining, restoredPlanningDays, usableDay } from './planning-context';
import { checkpointRun, type PlanningRun, type RunPersistence } from './planning-run';
import { dateStepId, planningFingerprint, setPlanningStep } from './planning-steps';
import { stagePlanningSubmission } from './planning-submission';
import { mergeApiRuns } from './api-usage';
import { changedScheduleDates } from './schedule-solver';
import type { Progress, SavedTrip, Settings, TripDraft } from './types';
import { ResearchSession } from './research';
import { decideHotel } from './hotel-decision';
import { commitHotelReview } from './hotel-review';
import { collectTripWeather } from './weather-task';
import { generateTripRouteGuides } from './route-guide-agent';

export function restorePlanningWork(run: PlanningRun) {
  if (!run.result || run.resultPhase === 'mapping') return;
  const result = run.result;
  if (planningWorkRemaining(run).overview) {
    run.overviewStatus = 'failed';
    delete run.overview;
  } else if (!run.overview) {
    const { days: _days, ...overview } = run.result.plan;
    run.overview = overview;
  }
  const compatible = restoredPlanningDays(run);
  const parked = [...result.plan.days, ...run.days ?? []].filter(day => usableDay(day) && !!run.steps?.[dateStepId(day.date)]?.priorOutput);
  run.days = [...new Map([...parked, ...compatible].map(day => [day.date, day])).values()].sort((a, b) => a.date.localeCompare(b.date));
  const dateWarnings = result.checks.filter(check => check.severity === 'warning' && pendingDate(check.message)).map(check => check.message);
  if (dateWarnings.length) run.warnings = [...new Set([...run.warnings ?? [], ...dateWarnings])];
  delete run.plan;
  delete run.result;
  delete run.resultPhase;
  delete run.placeInvestigation;
  delete run.placeInvestigationSaved;
}

export function stagePlanningResult(run: PlanningRun, trip: SavedTrip, base: string | null) {
  stagePlanningSubmission(run, trip, base, needsProposalReview(run, trip) ? 'pending' : undefined);
}

type PlanningTask = {
  runtime: RunPersistence;
  requirements: TripDraft;
  settings: Settings;
  signal: AbortSignal;
  progress: (value: Progress) => void;
  session: ApiSession;
  base: string | null;
};

/** Execute one resumable planning task independently of the view that opened it. */
export async function executePlanningTask({ runtime, requirements, settings, signal, progress, session, base }: PlanningTask) {
  const { run } = runtime;
  const previous = run.previous;
  run.status = 'running';
  try {
    signal.throwIfAborted();
    if (previous && run.confirmedBase) {
      const conflicts = protectedScheduleConflicts(previous, run.adjustment?.draft || requirements);
      if (conflicts.length) {
        const reason = protectedScheduleMessage(conflicts);
        setPlanningStep(run, 'verify', { status: 'blocked', inputFingerprint: planningFingerprint({ draft: requirements, base: run.confirmedBase }), reason });
        throw new Error(reason);
      }
    }
    await checkpointRun(runtime);
    let trip = run.resultPhase === 'mapping' ? run.result : undefined;
    trip ??= await generateTrip(requirements, settings, signal, progress, previous, run.input, session, runtime);
    run.result = structuredClone(trip);
    const operation = trip.lastAdjustment?.operation;
    const itinerary = !run.mode && operation !== 'hotel_evidence' && operation !== 'booking_evidence';
    const needsMap = itinerary && trip.status !== 'research_only' && trip.lastAdjustment?.disposition !== 'rejected';
    const continuingVerification = run.resultPhase === 'mapping' ? run.steps?.verify?.inputFingerprint : undefined;
    const verificationInput = itinerary ? continuingVerification ?? planningFingerprint({
      rule: 'verify-trip-v1', specVersion: run.specVersion, draft: trip.draft, plan: trip.plan,
    }) : undefined;
    if (verificationInput) setPlanningStep(run, 'verify', { status: 'running', inputFingerprint: verificationInput });
    run.resultPhase = needsMap ? 'mapping' : 'checked';
    await checkpointRun(runtime);
    if (needsMap) {
      session.reserveForResult(0);
      const reportMap = (detail: string) => progress({ text: '保存地点与实际路线', detail, phase: 'checking' });
      reportMap('复用已确定地点，只补齐缺失资料。');
      trip = await prepareTripMap(trip, settings, signal, reportMap, session, async update => {
        run.result = structuredClone(update);
        if (run.placeInvestigation?.outcome) {
          run.placeInvestigationSaved = true;
          delete run.placeInvestigation;
        }
        await checkpointRun(runtime);
      }, { fitFlexibleVisits: !previous, compareInitialChoices: !previous && base === null, repairDates: previous ? changedScheduleDates(previous, trip) : undefined, adjustmentBase: previous,
        investigateAmbiguous: Boolean(run.placeInvestigation),
        placeInvestigationSaved: run.placeInvestigationSaved, places: { resume: run.placeInvestigation, checkpoint: async value => { run.placeInvestigation = value; await checkpointRun(runtime); } },
      });
      delete run.placeInvestigation;
      if (settings.hasAmapKey && settings.hasKey && Object.keys(trip.directions || {}).length > 0) {
        progress({ text: '读取高德路径并生成路线示意', detail: '提炼换乘线路、步行量与方位为直观动线图解', phase: 'checking' });
        trip = { ...trip, routeGuides: await generateTripRouteGuides(trip, settings, signal, session) };
        run.result = structuredClone(trip);
        await checkpointRun(runtime);
      }
    }
    if (previous && trip.lastAdjustment?.disposition !== 'rejected') {
      const issues = adjustmentCommitIssues(previous, trip);
      if (issues.length) trip = retainApprovedTrip(previous, trip, issues);
    }
    if (needsMap && settings.hasAmapKey && trip.lastAdjustment?.disposition !== 'rejected') {
      trip = await collectTripWeather(trip, session, signal, async updated => {
        run.result = structuredClone(updated);
        await checkpointRun(runtime);
      }, progress);
    }
    const remaining = planningWorkRemaining(run, trip);
    const rejected = trip.lastAdjustment?.disposition === 'rejected';
    if (verificationInput) {
      const failure = trip.checks.find(check => check.severity === 'error');
      const reasons = [remaining.overview ? '总览仍待生成' : '', remaining.dates.length ? `${remaining.dates.join('、')}日程仍待核对` : '',
        rejected ? '调整未通过提交检查' : '', failure?.message].filter(Boolean);
      setPlanningStep(run, 'verify', reasons.length ? {
        status: 'blocked', inputFingerprint: verificationInput, reason: reasons.join('；'),
      } : { status: 'passed', inputFingerprint: verificationInput, outputId: planningFingerprint({ plan: trip.plan, checks: trip.checks }) });
    }
    session.finish(remaining.overview || remaining.dates.length || rejected ? 'failed' : 'completed');
    trip.apiRuns = mergeApiRuns(trip.apiRuns, [session.snapshot()]);
    signal.throwIfAborted();

    run.status = 'interrupted';
    run.resultPhase = 'checked';
    if (rejected) run.result = structuredClone(trip);
    else stagePlanningResult(run, trip, base);
    await checkpointRun(runtime);
    return { trip, rejected };
  } catch (error) {
    session.finish(signal.aborted ? 'cancelled' : 'failed');
    run.status = 'interrupted';
    if (run.steps?.verify?.status === 'running') setPlanningStep(run, 'verify', {
      status: signal.aborted ? 'pending' : 'failed', inputFingerprint: run.steps.verify.inputFingerprint,
      reason: error instanceof Error && error.message ? error.message : '行程核对未完成',
    });
    await checkpointRun(runtime).catch(() => {});
    throw error;
  }
}

export async function executeHotelReviewTask({ runtime, settings, signal, progress, session, base }: Omit<PlanningTask, 'requirements'>) {
  const { run } = runtime;
  const snapshot = run.previous;
  if (!snapshot) throw new Error('酒店比较缺少原行程。');
  const research = new ResearchSession(settings, signal, progress, undefined, session);
  research.sources = structuredClone(snapshot.sources);
  research.sources.forEach(source => research.knownUrls.add(source.url));
  run.status = 'running';
  try {
    await checkpointRun(runtime);
    const reviewed = await decideHotel(snapshot, settings, signal, research, session, {
      segmentKey: run.hotelReviewSegment ?? run.hotelReview?.segmentKey,
      keepModels: 0,
      keepServices: 0,
      pauseOnRateLimit: true,
      resume: run.hotelReview,
      checkpoint: async value => { run.hotelReview = value; await checkpointRun(runtime); },
    });
    signal.throwIfAborted();
    const next = commitHotelReview(snapshot, reviewed.decision, research.sources, reviewed.geography, snapshot.updatedAt, reviewed.priceUpdates);
    session.finish();
    next.apiRuns = mergeApiRuns(next.apiRuns, [session.snapshot()]);
    next.research = [...(next.research || []), ...research.events];
    run.status = 'interrupted';
    stagePlanningResult(run, next, base);
    await checkpointRun(runtime);
  } catch (error) {
    if (!run.submission) {
      session.finish(signal.aborted ? 'cancelled' : 'failed');
      run.status = 'interrupted';
      await checkpointRun(runtime).catch(() => {});
    }
    throw error;
  }
}
