import { selectedHotel, hotelPropertyName } from './core/hotels';
import { planningWorkRemaining } from './core/planning-context';
import { runTravelAdvisorTurn, type AdvisorMessage, type AdvisorProgress, type AdvisorRunController } from './core/travel-advisor-agent';
import { applyPreferences, preferenceHints, recordPreferenceUse, observeStay } from './core/travel-preferences';
import { loadTravelerMemory } from './core/traveler-memory';
import { canUseLlm } from './core/providers';
import { localFoodResearch } from './core/local-food';
import { findDining, selectDining, saveDiningOptions } from './core/dining';
import { compareOneMeal } from './core/dining-agent';
import { plannedDirections } from './core/map-plan';
import { directionKey, fetchDirection } from './core/directions';
import { tripBookletHtml, type BookletOptions } from './core/export-booklet';
import AssistantBrowserBar from './components/AssistantBrowserBar';
import { footprintStats, loadFootprints } from './core/travel-footprints';
import { planningRunSummary, type PlanningRunSummary } from './core/planning-run-summary';
import SectionMasthead from './components/SectionMasthead';
import { routeLabel } from './core/trip-route';
import { auxiliaryTitle, executeAuxiliaryTask, newAuxiliaryRun } from './core/auxiliary-task';
import type { AuxiliaryTaskInput } from './core/auxiliary-task-schema';
import type { GeographyTaskInput } from './core/geography-task';
import { eligiblePlanningReuse, planningFingerprint, type ConfirmedPlanBase } from './core/planning-steps';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { reveal } from './components/motion';
import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, FileDown, FolderHeart, LoaderCircle, Plus, Search, Trash2, X } from 'lucide-react';
import type { PlannerStep } from './components/Planner';
import DetailDrawer from './components/DetailDrawer';
import { TripDraftCard } from './components/TripDraftList';
import TravelHome, { TravelBrand, TravelStartup, type RecentTravel } from './components/TravelHome';
import { approvePlanningProposal } from './core/adjustment-proposal';
import { assertLocalScheduleReview, buildLocalScheduleProposal } from './core/local-schedule';
import { assertTransportSelectionReview, buildTransportSelectionProposal } from './core/transport-schedule-solver';
import { assertTicketSelectionReview, buildTicketSelectionProposal } from './core/ticket-selection';
import { sameJson } from './core/scoped-trip-change';
import { budgetKnownAmount, emptyDraft, localDate, type AdjustmentRequest, type BookingSelection, type LocalScheduleEdit, type Progress, type ResearchEvent, type SavedTrip, type Settings, type Source, type TransportSelection, type TravelPlan, type TripDraft } from './core/types';
import { dateNumber } from './core/dates';
import { preparationBookings } from './components/JourneySections';
import { demoTrip } from './core/demo';
import { extractRequirements } from './core/agent';
import { draftErrors, estimatedTotal } from './core/validation';

const AdvisorDrawer = lazy(() => import('./components/AdvisorDrawer'));
const CounselingRoom = lazy(() => import('./components/CounselingRoom'));
const FootprintsView = lazy(() => import('./components/FootprintsView'));
const Planner = lazy(() => import('./components/Planner'));
const BookingWorkbench = lazy(() => import('./components/BookingWorkbench'));
const PlanView = lazy(() => import('./components/PlanView'));
const SettingsView = lazy(() => import('./components/SettingsView'));
const ResearchView = lazy(() => import('./components/ResearchView'));
const AdjustmentProposal = lazy(() => import('./components/AdjustmentProposal'));
const TripRecoveryDrawer = lazy(() => import('./components/TripRecoveryDrawer'));
const TripVersionHistory = lazy(() => import('./components/TripVersionHistory'));
const PlanningTasks = lazy(() => import('./components/PlanningTasks'));

const planTotal = (plan: TravelPlan) =>
  plan.budget.every(item => item.amount === null && budgetKnownAmount(item) === 0)
    ? '待查'
    : `${money(estimatedTotal(plan))}${plan.budget.some(item => item.amount === null) ? '（部分待查）' : ''}`;
import { applyScopedHotelAdoption } from './core/hotel-adoption';
import {
  applySearchedHotelsToTrip,
  applyUserHotelSelection,
  searchHotelsForTrip,
  verifySingleHotel,
  type HotelSearchProgress,
  type UserHotelSelectionInput,
  type WorkspaceHotelItem,
} from './core/hotel-workspace';
import type { MediaTarget } from './core/media';
import { applyRouteChange, type RouteChangeIntent } from './core/route-commit';
import type { LocateOptions } from './core/route-map';
import { tripMarkdown } from './core/export';
import { parseSavedTrip, savedTripSchema } from './core/storage';
import { readTripCatalog, type TripRecoveryIssue } from './core/trip-catalog';
import { encodeCompatibleTripBackup, encodeTripBackup } from './core/trip-backup';
import { TripBackupImports } from './core/trip-backup-import';
import { tripBackupBytes } from './core/trip-size';
import { applyTripObjectChange, commitScopedTripChange, deleteTrip, desktop, exportFile, getSettings, hasPlanningCommitReceipt, loadTrip, loadTripCatalog, requestForPlanning, revealTripUpgradeBackup, saveTrip, saveApiRun, loadPlanningProviderReceipts, loadPlanningRun, loadPlanningRunSummaries, savePlanningRun, loadTripProject } from './platform/bridge';
import { useTripProjects } from './platform/use-trip-projects';
import { ApiSession } from './core/api-session';
import type { ApiRun } from './core/api-usage';
import { recoverOverviewCopy } from './core/result-recovery';
import { checkpointRun, newPlanningRun, type PlanningRun, type RunPersistence } from './core/planning-run';
import { adjustmentCommitIssues, protectedScheduleConflicts, protectedScheduleMessage, retainApprovedTrip } from './core/adjustment-transaction';
import { TripCommits, setPackedItem } from './core/trip-commits';
import { commitPlanningSubmission, planningBase, planningTripId, prepareTripWrite, stagePlanningSubmission } from './core/planning-submission';
import { planningProviderReplay } from './core/planning-provider-responses';
import { executeHotelReviewTask, executePlanningTask, restorePlanningWork, stagePlanningResult } from './core/planning-task';
import { deletePlanningJob, enqueuePlanningJob, listPlanningJobs, listenPlanningJobs, listenPlanningProgress, listenWorkerError, readPlanningEvents, runningJob, stopPlanningJob, type PlanningJob } from './platform/planning-jobs';
import { editBookingLedger } from './core/booking-payments';
import { tripBudgetOverview } from './core/trip-budget';
import { money } from './components/format';
import type { TripObjectIntent } from './core/trip-object-change';
import type { TripScope } from './core/scoped-trip-change';
import { confirmedReplan, staleSpecMessage, type PlanningSpec, type TripProject } from './core/trip-project';

type Page = 'home' | 'counsel' | 'plan' | 'trips' | 'bookings' | 'settings' | 'detail' | 'tasks' | 'research';
const detailBackLabels: Partial<Record<Page, string>> = { home: '首页', tasks: '任务', bookings: '预订清单', plan: '返回规划' };
type AuxiliaryWaiter = { observed: boolean; progress?: (detail: string) => void; settle: (job: PlanningJob | undefined) => void };

function historyBudget(trip: SavedTrip) {
  if (!trip.draft.budgetHardLimit) return `预计 ${planTotal(trip.plan)}`;
  const budget = tripBudgetOverview(trip);
  if (!budget.hasKnownAmount) return '待查';
  return `${budget.unknownCosts ? '已知下限' : '预计'} ${money(budget.amount)}`;
}

function tripLifecycle(trip: SavedTrip, today: string) {
  const { startDate, endDate } = trip.draft;
  const dayMs = 86_400_000;
  if (startDate && endDate && startDate <= today && today <= endDate) {
    const dayNum = Math.max(1, Math.floor((dateNumber(today) - dateNumber(startDate)) / dayMs) + 1);
    return { phase: 'ongoing' as const, label: '进行中', detail: `第 ${dayNum} 天`, order: 0 };
  }
  if (startDate && startDate > today) {
    const daysUntil = Math.max(1, Math.round((dateNumber(startDate) - dateNumber(today)) / dayMs));
    const detail = daysUntil === 1 ? '明天出发' : daysUntil <= 60 ? `${daysUntil} 天后出发` : '';
    return { phase: 'upcoming' as const, label: '待出发', detail, order: 1 };
  }
  return { phase: 'past' as const, label: '已结束', detail: '', order: 2 };
}

function isStaleSpecError(error: unknown) {
  return error instanceof Error && (error.message === staleSpecMessage || 'code' in error && error.code === 'trip_spec_stale');
}

export default function App() {
  const [page, setPageState] = useState<Page>('home');
  const currentPage = useRef<Page>('home');
  const mainRef = useRef<HTMLElement>(null);
  const pageScroll = useRef<Partial<Record<Page, number>>>({});
  const detailOrigin = useRef<Page>('trips');
  const counselProject = useRef<string | undefined>(undefined);
  const settingsReturn = useRef<Page | undefined>(undefined);
  const [plannerStep, setPlannerStep] = useState<PlannerStep>(0);
  const [detailEntry, setDetailEntry] = useState('itinerary');
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [advisorDayIndex, setAdvisorDayIndex] = useState(0);
  const [advisorInitialPrompt, setAdvisorInitialPrompt] = useState<string | undefined>();
  const [advisorBusy, setAdvisorBusy] = useState(false);
  const [advisorProgress, setAdvisorProgress] = useState<AdvisorProgress | null>(null);
  const advisorControllerRef = useRef<AdvisorRunController | null>(null);
  const [advisorThreads, setAdvisorThreads] = useState<Record<string, AdvisorMessage[]>>({});
  const advisorUndoStack = useRef<Record<string, { tripId: string; summary: string; snapshot: SavedTrip }>>({});
  const [boot, setBoot] = useState<'loading' | 'ready' | 'error'>('loading');
  const [bootAttempt, setBootAttempt] = useState(0);
  const [slowBoot, setSlowBoot] = useState(false);
  const skipBoot = useRef(false);
  const [splashMinElapsed, setSplashMinElapsed] = useState(false);
  const [splashPhase, setSplashPhase] = useState<'playing' | 'exiting' | 'done'>('playing');

  useEffect(() => {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => setSplashMinElapsed(true), reduced ? 120 : 940);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (boot !== 'ready' || !splashMinElapsed || splashPhase !== 'playing') return;
    setSplashPhase('exiting');
    const timer = window.setTimeout(() => setSplashPhase('done'), 360);
    return () => window.clearTimeout(timer);
  }, [boot, splashMinElapsed, splashPhase]);
  function setPage(next: Page) {
    if (currentPage.current === next) return;
    pageScroll.current[currentPage.current] = window.scrollY;
    currentPage.current = next;
    setPageState(next);
  }
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (boot !== 'ready' || !main) return;
    // The room opens on its cover, not the scroll position of an earlier conversation.
    window.scrollTo(0, page === 'counsel' ? 0 : pageScroll.current[page] || 0);
    main.focus({ preventScroll: true });
    return reveal(main);
  }, [page, boot]);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const notify = (text: string, error = false) => setToast({ text, error });
  const projectEditor = useTripProjects(notify);
  const { draft, setDraft, projectId, currentProject, projects, refresh: refreshProjects } = projectEditor;
  const [settings, setSettings] = useState<Settings>({ model: 'deepseek-flash', searchEnabled: true, hasKey: false, hasAmapKey: false });
  const [trips, setTrips] = useState<SavedTrip[]>([]), [selected, setSelected] = useState<SavedTrip | null>(null);
  const [activeRunId, setActiveRunId] = useState<string>();
  function openTrip(trip: SavedTrip, tab = 'overview', origin: Page = currentPage.current) {
    if (origin !== 'detail') detailOrigin.current = origin;
    pageScroll.current.detail = 0;
    setDetailEntry(tab);
    setSelected(trip);
    setPage('detail');
  }
  const [tripRecovery, setTripRecovery] = useState<{ issues: TripRecoveryIssue[]; hasUpgradeBackup: boolean }>({ issues: [], hasUpgradeBackup: false });
  const [recoveryOpen, setRecoveryOpen] = useState(false), [recoveryHistory, setRecoveryHistory] = useState<string>();
  useEffect(() => { if (page === 'detail' && !selected) setPage('trips'); }, [page, selected]);
  const [busy, setBusy] = useState(false), [progress, setProgress] = useState<Progress>({ text: '' });
  const [runOutcome, setRunOutcome] = useState<'failed' | 'stopped' | 'done'>();
  const [isExtracting, setExtracting] = useState(false);
  const [events, setEvents] = useState<ResearchEvent[]>([]), [sources, setSources] = useState<Source[]>([]);
  const [runDraft, setRunDraft] = useState(draft);
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SavedTrip | null>(null);
  const [deleteDraftTarget, setDeleteDraftTarget] = useState<TripProject | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reviewVersion, setReviewVersion] = useState(0);
  const [extractedChanges, setExtractedChanges] = useState<string[]>([]);
  const controller = useRef<AbortController | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const backupImports = useRef<TripBackupImports | null>(null);
  const importBusy = useRef(false);
  const [importing, setImporting] = useState(false);
  const tripStore = useRef(trips), mediaControllers = useRef(new Set<AbortController>());
  const commits = useRef<TripCommits | null>(null);
  if (!commits.current) commits.current = new TripCommits(id => tripStore.current.find(trip => trip.id === id), saveTrip, trip => {
    tripStore.current = [trip, ...tripStore.current.filter(item => item.id !== trip.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    setTrips(tripStore.current);
    setSelected(current => current?.id === trip.id ? trip : current);
  });
  const auxiliaryRequests = useRef(new Map<string, Promise<string | undefined>>());
  const auxiliaryWaiters = useRef(new Map<string, AuxiliaryWaiter>());
  const hotelReviewJobs = useRef(new Set<string>());
  const usageWrites = useRef<Promise<void>>(Promise.resolve());
  const savingRuns = useRef(new Set<string>());
  const openingRuns = useRef(new Set<string>());
  const [pendingRuns, setPendingRuns] = useState<PlanningRunSummary[]>([]);
  const [proposal, setProposal] = useState<PlanningRun>();
  const [staleRun, setStaleRun] = useState<PlanningRun>();
  const [proposalBusy, setProposalBusy] = useState(false);
  const [proposalError, setProposalError] = useState('');
  const [missingProposalTripId, setMissingProposalTripId] = useState<string>();
  const [apiRun, setApiRun] = useState<ApiRun>();
  const [nativeJobs, setNativeJobs] = useState<PlanningJob[]>([]);
  const nativeJob = useRef<string | undefined>(undefined);
  const starting = useRef(false);
  function startApiSession(kind: ApiRun['kind'], title: string, tripId?: string, runtime?: RunPersistence, restored?: ApiRun) {
    return new ApiSession(kind, title, settings.apiPolicy, tripId, run => {
      setApiRun(current => !current || current.id === run.id || run.startedAt >= current.startedAt ? run : current);
      let write: Promise<void>;
      if (runtime) {
        runtime.run.apiRun = run;
        write = checkpointRun(runtime);
      } else {
        write = usageWrites.current = usageWrites.current.catch(() => {}).then(() => saveApiRun(run));
      }
      void write.catch(() => {
        setApiRun(current => current?.id === run.id ? { ...current, persistenceError: '用量记录暂未写入本机，当前显示仍保留。' } : current);
      });
      return write;
    }, restored, !desktop && runtime ? (operation, payload, signal, permit) => requestForPlanning(operation, payload, signal, permit, { planningRunId: runtime.run.id, dispatchOwner: runtime.run.dispatchOwner }) : undefined,
    runtime ? planningProviderReplay(runtime) : undefined, runtime?.hostAdmission);
  }

  async function beginPreviewExecution(runtime: RunPersistence, signal: AbortSignal) {
    signal.throwIfAborted();
    const token = crypto.randomUUID();
    runtime.run.dispatchOwner = token;
    runtime.run.status = 'running';
    runtime.hostAdmission = { kind: 'preview', token };
    await checkpointRun(runtime);
    runtime.hostReceipts = await loadPlanningProviderReceipts(runtime.run);
    signal.throwIfAborted();
  }

  async function persistRun(run: PlanningRun, expectedRevision: number | null) {
    await savePlanningRun(run, expectedRevision);
    updatePendingRun(run);
    setProposal(current => current?.id === run.id ? run.status !== 'discarded' && run.submission ? run : undefined : current);
  }
  function updatePendingRun(run: PlanningRun) {
    const summary = planningRunSummary(run);
    setPendingRuns(current => [...(summary ? [summary] : []), ...current.filter(value => value.id !== run.id)]);
  }
  useEffect(() => {
    if (desktop) return;
    loadPlanningRunSummaries().then(setPendingRuns).catch(() => notify('未完成任务读取失败，历史行程仍可使用', true));
  }, []);

  useEffect(() => {
    if (!desktop || boot !== 'ready' || splashPhase !== 'done') return;
    let disposed = false;
    let cursor: number | undefined;
    let initialSync = true;
    let observedJob: string | undefined;
    let readWarning = false;
    let reading = Promise.resolve();
    const refresh = () => {
      reading = reading.catch(() => {}).then(async () => {
        const changes = await readPlanningEvents(cursor);
        const jobs = await listPlanningJobs();
        if (disposed) return;
        setNativeJobs(jobs);
        const job = jobs.find(value => value.id === nativeJob.current);
        if (job) observedJob = job.id;
        const finished = job && !runningJob(job);
        const firstRun = initialSync;
        initialSync = false;
        // Boot already loaded the trip catalog; skip redundant full trip reload on the initial cursor sync.
        const readTrips = finished || (!firstRun && changes.resetRequired) || changes.events.some(event => event.kind === 'trip_committed' || event.kind === 'trip_deleted');
        const readRuns = finished || changes.resetRequired || changes.events.some(event => ['queued', 'claimed', 'stopped', 'finished', 'run_removed', 'checkpoint'].includes(event.kind));
        const historyAtStart = tripStore.current;
        const [history, runs] = await Promise.all([readTrips ? loadTripCatalog() : null, readRuns ? loadPlanningRunSummaries() : null]);
        if (disposed) return;
        if (history) {
          const { trips: readable, issues, hasUpgradeBackup } = readTripCatalog(history);
          setTripRecovery({ issues, hasUpgradeBackup });
          const prior = new Map(historyAtStart.map(trip => [trip.id, trip]));
          const byId = new Map(readable.map(trip => {
            const known = prior.get(trip.id);
            return [trip.id, known?.updatedAt === trip.updatedAt ? known : trip] as const;
          }));
          if (tripStore.current !== historyAtStart) {
            const current = new Set(tripStore.current.map(trip => trip.id));
            for (const trip of tripStore.current) if (prior.get(trip.id) !== trip && trip.updatedAt >= (byId.get(trip.id)?.updatedAt || '')) byId.set(trip.id, trip);
            for (const id of prior.keys()) if (!current.has(id)) byId.delete(id);
          }
          tripStore.current = [...byId.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
          setTrips(tripStore.current);
          setSelected(current => {
            if (!current) return current;
            const persisted = byId.get(current.id);
            if (!persisted && prior.has(current.id) && (issues.some(issue => issue.id === current.id) || changes.resetRequired || changes.events.some(event => event.kind === 'trip_deleted' && event.tripId === current.id))) return null;
            return persisted && persisted.updatedAt >= current.updatedAt ? persisted : current;
          });
        }
        if (runs) setPendingRuns(runs);
        for (const [id, waiter] of auxiliaryWaiters.current) {
          const auxiliaryJob = jobs.find(value => value.id === id);
          if (auxiliaryJob) waiter.observed = true;
          if (auxiliaryJob && !runningJob(auxiliaryJob) || !auxiliaryJob && (waiter.observed && changes.resetRequired || changes.events.some(event => event.kind === 'run_removed' && event.runId === id))) {
            auxiliaryWaiters.current.delete(id);
            waiter.settle(auxiliaryJob);
          }
        }
        cursor = changes.nextSeq;
        readWarning = false;
        if (changes.hasMore) queueMicrotask(refresh);
        if (nativeJob.current && !job && (changes.events.some(event => event.kind === 'run_removed' && event.runId === nativeJob.current) ||
          changes.resetRequired && observedJob === nativeJob.current && runs && !runs.some(run => run.id === nativeJob.current))) {
          nativeJob.current = undefined;
          if (!controller.current) setBusy(false);
          setRunOutcome('stopped');
          notify('关联行程已移除，后台任务已结束。');
        }
        if (!job || !finished || nativeJob.current !== job.id) return;
        nativeJob.current = undefined;
        if (!controller.current) setBusy(false);
        setRunOutcome(job.status === 'stopped' ? 'stopped' : job.status === 'done' ? 'done' : 'failed');
        const pending = runs?.find(run => run.id === job.id);
        if (job.status === 'done') {
          const trip = tripStore.current.find(value => value.id === job.tripId);
          const following = currentPage.current === 'research';
          if (trip && following) openTrip(trip, 'overview', 'tasks');
          if (job.error) notify(job.error);
          else if (pending?.review === 'pending') notify('调整草案已保存，可在任务记录查看差异。');
          else notify(pending ? '已有成果可查看，可继续整理未完成部分。' : '后台规划结果已保存。');
        } else if (job.status === 'stopped') notify('已停止后台任务，可继续使用已保存的资料。');
        else notify(job.error || '后台任务中断，可在任务记录继续整理。', true);
      });
      void reading.catch(() => {
        if (!disposed && !readWarning) { readWarning = true; notify('暂时无法同步本机任务状态，将自动重试。', true); }
      });
    };
    const events = listenPlanningJobs(refresh);
    const workerErrors = listenWorkerError(message => { if (!disposed) notify(message, true); });
    const progress = listenPlanningProgress(value => {
      if (disposed) return;
      const detail = value.progress.detail || value.progress.text;
      if (detail) auxiliaryWaiters.current.get(value.id)?.progress?.(detail);
      if (nativeJob.current !== value.id) return;
      const update = value.progress;
      if (update.usage) setApiRun(update.usage);
      if (update.text) setProgress(current => ({ ...update, phase: update.phase || current.phase, budget: update.budget || current.budget }));
      if (update.requirements) setRunDraft(update.requirements);
      if (update.sources) setSources(update.sources);
      if (update.event) setEvents(current => [...current.filter(event => event.id !== update.event!.id), update.event!].sort((a, b) => a.startedAt.localeCompare(b.startedAt)));
    });
    const poll = setInterval(refresh, 2500);
    refresh();
    return () => { disposed = true; clearInterval(poll); void events.then(unlisten => unlisten()).catch(() => {}); void workerErrors.then(unlisten => unlisten()).catch(() => {}); void progress.then(unlisten => unlisten()).catch(() => {}); };
  }, [boot, splashPhase]);

  useEffect(() => {
    let active = true;
    getSettings().then(config => { if (active) setSettings(config); }).catch(() => { if (active) notify('连接设置读取失败，请尝试重新启动应用', true); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => { if (active) setSlowBoot(true); }, 8000);
    void loadTripCatalog().then(history => {
      if (!active) return;
      const { trips: readable, issues, hasUpgradeBackup } = readTripCatalog(history);
      tripStore.current = readable; setTrips(readable);
      setTripRecovery({ issues, hasUpgradeBackup });
      setBoot('ready');
    }).catch(() => {
      if (!active) return;
      if (skipBoot.current) notify('无法读取旅行资料', true);
      else setBoot('error');
    }).finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); };
  }, [bootAttempt]);
  useEffect(() => {
    if (page === 'trips') void projectEditor.flush().catch(() => {}).then(refreshProjects).catch(() => notify('旅行草稿目录暂未读取，可稍后重试。', true));
  }, [page, projectEditor.flush, refreshProjects]);
  useEffect(() => { if (!toast || toast.error) return; const timer = setTimeout(() => setToast(null), 4500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => { mediaControllers.current.forEach(controller => controller.abort()); }, []);
  useEffect(() => {
    if (!(busy && isExtracting) && !deleteTarget && !deleteDraftTarget) return;
    const before = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]') || []);
    focusable()[0]?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (deleteTarget || deleteDraftTarget) && !deleting) { event.preventDefault(); setDeleteTarget(null); setDeleteDraftTarget(null); }
      if (event.key === 'Tab') {
        const elements = focusable(), first = elements[0], last = elements.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('keydown', keydown); before?.focus(); };
  }, [busy, isExtracting, deleteTarget, deleteDraftTarget, deleting]);

  function persist(trip: SavedTrip) {
    return commits.current!.save(prepareTripWrite(trip), null);
  }
  function changeTrip(trip: SavedTrip, change: (current: SavedTrip) => SavedTrip) {
    if (trip.kind === 'demo' && !tripStore.current.some(item => item.id === trip.id)) {
      const next = change(trip);
      setSelected(current => current?.id === trip.id ? change(current) : current);
      return Promise.resolve(next);
    }
    if (trip.kind === 'ai' && !tripStore.current.some(item => item.id === trip.id)) return Promise.reject(new Error('请先重试保存方案，再更新行程。'));
    return commits.current!.update(trip, current => prepareTripWrite(change(current)));
  }
  const submitPlanningResult = (runtime: RunPersistence) => commitPlanningSubmission(runtime, (...args) => commits.current!.save(...args));
  function showProposal(run: PlanningRun) {
    setProposal(run);
    setMissingProposalTripId(undefined);
    setProposalError('');
  }
  async function readLatestTrip(id: string) {
    const raw = await loadTrip(id);
    if (!raw) return undefined;
    return rememberTrip(parseSavedTrip(raw));
  }
  function rememberTrip(latest: SavedTrip) {
    const current = tripStore.current.find(value => value.id === latest.id);
    if (!current || latest.updatedAt > current.updatedAt) {
      tripStore.current = [latest, ...tripStore.current.filter(value => value.id !== latest.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      setTrips(tripStore.current);
      setSelected(selectedTrip => selectedTrip?.id === latest.id ? latest : selectedTrip);
    }
    return current && current.updatedAt >= latest.updatedAt ? current : latest;
  }
  async function readProposalTrip(run: PlanningRun) {
    const id = planningTripId(run);
    const latest = id && await readLatestTrip(id);
    if (latest) return latest;
    setMissingProposalTripId(run.id);
    throw new Error('原行程已删除，草案无法采用。');
  }
  async function hasNewerSpec(run: PlanningRun) {
    const id = planningTripId(run);
    if (!id || run.specVersion === undefined || (await loadTripProject(id))?.confirmedSpecVersion === run.specVersion) return false;
    const submission = run.submission;
    // The same write can have confirmed the new requirements and lost its reply.
    return !submission || submission.review === 'pending' || !(await hasPlanningCommitReceipt(run.id, submission.commandId));
  }
  async function specForSavedTrip(trip: SavedTrip): Promise<PlanningSpec | undefined> {
    const project = await loadTripProject(trip.id);
    if (!project?.confirmedSpecVersion) return;
    if (project.confirmedSpecVersion !== project.planSpecVersion) throw new Error('旅行需求已有更新。请打开需求页继续规划新版方案。');
    return { tripId: trip.id, specVersion: project.planSpecVersion };
  }
  async function prepareLocalAdjustment(tripId: string, edit: LocalScheduleEdit | BookingSelection) {
    const raw = await loadTrip(tripId);
    if (!raw) throw new Error('原行程已删除，请返回旅行列表。');
    const stored = savedTripSchema.parse(raw);
    const current = parseSavedTrip(raw);
    if (rememberTrip(current).updatedAt !== stored.updatedAt) throw new Error('行程已有更新，请从当前方案重新选择。');
    const spec = await specForSavedTrip(current);
    const run = newPlanningRun(current.draft, crypto.randomUUID(), current, undefined, spec);
    const now = Date.now();
    let result: SavedTrip;
    if ('activity' in edit) {
      run.localSchedule = edit;
      result = buildLocalScheduleProposal(current, edit, now, stored);
    } else if ('admission' in edit) {
      run.ticketSelection = edit;
      result = buildTicketSelectionProposal(current, edit, now, stored);
    } else {
      run.transportSelection = edit;
      result = buildTransportSelectionProposal(current, edit, now, stored);
    }
    run.status = 'interrupted';
    run.resultPhase = 'checked';
    stagePlanningSubmission(run, result, current.updatedAt, 'pending');
    if (run.localSchedule && (!sameJson(run.result?.plan.budget, stored.plan.budget) || !sameJson(run.result?.plan.bookings, stored.plan.bookings))) {
      throw new Error('当前行程的预订或费用仍需同步，请先从最新的行程版本核对。');
    }
    const runtime = { run, save: persistRun };
    try { await checkpointRun(runtime); }
    catch { await checkpointRun(runtime); }
    showProposal(run);
  }
  async function acceptProposal(opened: PlanningRun) {
    if (savingRuns.current.has(opened.id)) return;
    savingRuns.current.add(opened.id);
    setProposalBusy(true);
    setProposalError('');
    const run = structuredClone(opened);
    try {
      if (await hasNewerSpec(run)) { setProposal(undefined); setStaleRun(run); return; }
      const runtime = { run, save: persistRun };
      if (run.submission?.review === 'pending') {
        const latest = await readProposalTrip(run);
        approvePlanningProposal(run, latest);
        if (run.localSchedule && run.result) {
          const stored = await loadTrip(latest.id);
          if (!stored) throw new Error('原行程已删除，请返回旅行列表。');
          assertLocalScheduleReview(latest, run.result, run.localSchedule, savedTripSchema.parse(stored));
        }
        if (run.transportSelection && run.result) assertTransportSelectionReview(latest, run.result, run.transportSelection);
        if (run.ticketSelection && run.result) assertTicketSelectionReview(latest, run.result, run.ticketSelection);
        await checkpointRun(runtime);
      }
      const saved = await submitPlanningResult(runtime);
      openTrip(saved.trip); setProposal(undefined);
      notify(!saved.finalized ? '调整已经保存，任务记录待同步。可再次重试保存。' : '已采用调整，行程已保存。', !saved.finalized);
    } catch (error) {
      if (isStaleSpecError(error)) { setProposal(undefined); setStaleRun(run); return; }
      setProposalError(error instanceof Error ? error.message : '方案暂未保存，可再次重试。');
      const latest = await loadPlanningRun(run.id).catch(() => undefined);
      if (latest) { updatePendingRun(latest); setProposal(latest.submission ? latest : undefined); }
    } finally { savingRuns.current.delete(run.id); setProposalBusy(false); }
  }
  async function retryPlanningSave(run: PlanningRun, base?: string | null) {
    if (savingRuns.current.has(run.id)) return;
    savingRuns.current.add(run.id);
    try {
      const runtime = { run, save: persistRun };
      if (!run.submission) {
        if (!run.result || base === undefined) throw new Error('没有可继续保存的方案');
        stagePlanningResult(run, run.result, base);
        await checkpointRun(runtime);
      }
      if (run.submission?.review === 'pending') { showProposal(run); return; }
      const saved = await submitPlanningResult(runtime);
      openTrip(saved.trip);
      notify(!saved.finalized ? '行程已经保存，任务记录待同步。可再次重试保存。' : saved.unfinished ? '已有成果已保存，可继续补齐方案。' : '行程已保存。', !saved.finalized);
    } catch (error) {
      if (isStaleSpecError(error)) setStaleRun(run);
      else notify(error instanceof Error ? error.message : '方案暂未保存，可再次重试。', true);
    }
    finally { savingRuns.current.delete(run.id); }
  }
  function showDemo() {
    openTrip(demoTrip());
  }
  function requireConnection() {
    if (canUseLlm(settings, 'primary')) return true;
    settingsReturn.current = currentPage.current;
    setPage('settings');
    notify('连接模型后可生成行程。');
    return false;
  }
  function openNativePlanning(run: PlanningRun, status?: PlanningJob['status']) {
    nativeJob.current = run.id;
    setActiveRunId(run.id);
    setRunOutcome(undefined);
    setBusy(true);
    setExtracting(false);
    setRunDraft(run.adjustment?.draft || run.draft);
    setApiRun(run.apiRun);
    setSources(run.research?.sources || []);
    setEvents(run.research?.events || []);
    const text = status === 'queued' ? '排队中'
      : run.auxiliary ? auxiliaryTitle(run.auxiliary) : status === 'running' ? '规划进行中' : '正在准备';
    setProgress({ text, detail: '关闭窗口后可从托盘返回。' });
    setPage('research');
  }
  async function queueNativePlanning(run: PlanningRun, base: string | null) {
    run.status = 'running';
    openNativePlanning(run);
    try {
      await checkpointRun({ run, save: (value, revision) => enqueuePlanningJob(value, revision, base) });
      updatePendingRun(run);
    } catch (error) {
      // A transport failure can hide a successful enqueue receipt.
      const jobs = await listPlanningJobs().catch(() => []);
      if (jobs.some(job => job.id === run.id && runningJob(job))) { setNativeJobs(jobs); return; }
      if (nativeJob.current === run.id) { nativeJob.current = undefined; setBusy(false); setRunOutcome('failed'); }
      throw error;
    }
  }
  async function priorPlanningRun(run: PlanningRun) {
    if (run.reuseFromRunId) return loadPlanningRun(run.reuseFromRunId).catch(() => undefined);
    if (!run.specVersion || run.specVersion < 2 || run.previous || run.revision || run.mode) return;
    const summaries = await loadPlanningRunSummaries().catch(() => []);
    const summary = summaries.filter(value => value.tripId === run.tripId && value.specVersion && value.specVersion < run.specVersion! && value.reusable)
      .sort((a, b) => b.specVersion! - a.specVersion!)[0];
    const archived = summary && await loadPlanningRun(summary.id).catch(() => undefined);
    if (eligiblePlanningReuse(run, archived)) {
      run.reuseFromRunId = archived.id;
      return archived;
    }
  }
  async function extract() {
    if (busy || nativeJob.current) {
      if (!isExtracting) {
        setPage('research');
        notify('规划进行中，可先查看进度。');
      }
      return;
    }
    if (!requireConnection()) return;
    const active = new AbortController(); controller.current?.abort(); controller.current = active;
    const session = startApiSession('requirements', '整理旅行需求');
    setBusy(true); setExtracting(true); setProgress({ text: '正在整理旅行需求', detail: '识别地点、日期、预算与偏好' });
    try {
      const next = await extractRequirements(draft.description, draft, settings, active.signal, session);
      session.finish();
      active.signal.throwIfAborted();
      if (!projectEditor.applyExtractedDraft(projectId, draft, next)) { notify('旅行草稿已切换或更新，已保留当前输入。', true); return; }
      const labels: Partial<Record<keyof TripDraft, string>> = { origin: '出发地', destination: '目的地', waypoints: '途经地', startDate: '出发日期', endDate: '返回日期', startTime: '最早出发', endTime: '最晚到家', budget: '预算金额', budgetType: '预算口径', travelers: '人数', childAges: '儿童人数及年龄', roomCount: '房间数', roomAssignments: '每间住客', hotelNightlyBudget: '每间每晚预算', companions: '同行情况', interests: '兴趣', hotel: '住宿', transport: '交通', diet: '饮食', mustVisit: '必去', notes: '特别要求', pace: '节奏', includeTransport: '包含往返交通' };
      const display = (value: unknown) => Array.isArray(value) ? value.join('、') || '未指定' : value === true ? '是' : value === false ? '否' : value == null || value === '' ? '未指定' : ({ person: '每人', total: '合计', balanced: '均衡安排', relaxed: '轻松慢游', packed: '尽量多玩' }[String(value)] || String(value));
      setExtractedChanges((Object.keys(labels) as (keyof TripDraft)[]).filter(key => JSON.stringify(draft[key]) !== JSON.stringify(next[key])).map(key => `${labels[key]}：${display(draft[key])} → ${display(next[key])}`));
      setReviewVersion(value => value + 1); setPage('plan'); notify('已整理需求，请检查并补充后生成行程');
    } catch (error) { session.finish(active.signal.aborted ? 'cancelled' : 'failed'); if (!active.signal.aborted) notify(error instanceof Error ? error.message : '需求整理失败', true); }
    finally { if (controller.current === active) { setBusy(false); setExtracting(false); controller.current = null; } }
  }
  async function generate(previous?: SavedTrip, instruction?: string | AdjustmentRequest, resume?: PlanningRun) {
    if (starting.current) {
      if (busy && !isExtracting) setPage('research');
      return;
    }
    const tripId = resume?.tripId || previous?.id || projectId;
    const queued = desktop && tripId ? nativeJobs.find(job => job.tripId === tripId && runningJob(job)) : undefined;
    if (queued) {
      await openTaskProgress(queued.id);
      return;
    }
    starting.current = true;
    try { await generatePlan(previous, instruction, resume); }
    catch (error) { notify(error instanceof Error ? error.message : '规划暂未启动，可重试。', true); }
    finally { starting.current = false; }
  }
  async function generatePlan(previous?: SavedTrip, instruction?: string | AdjustmentRequest, resume?: PlanningRun) {
    if (resume && await hasNewerSpec(resume)) { setStaleRun(resume); return; }
    if (resume?.submission?.review === 'pending') { showProposal(resume); return; }
    if (resume?.submission && resume.result) { await retryPlanningSave(structuredClone(resume)); return; }
    if (resume?.mode === 'hotel_review' && resume.previous) { try { await reviewHotels(resume.previous, resume); } catch (error) { notify(error instanceof Error ? error.message : '酒店比较中断，已有成果可继续整理', true); } return; }
    if (resume) { previous = resume.previous; instruction = resume.input; }
    let requirements = resume?.adjustment?.draft || resume?.draft || previous?.draft || draft;
    const errors = draftErrors(requirements);
    if (errors.length) { notify(errors[0], true); return; }
    const fromEditor = !resume && !previous;
    let binding: PlanningSpec | undefined;
    let confirmed: ReturnType<typeof confirmedReplan> | undefined;
    let confirmedBase: ConfirmedPlanBase | undefined;
    if (fromEditor) {
      const project = await projectEditor.confirm();
      recordPreferenceUse(draft);
      if (!project.confirmedSpecVersion || project.hasDraftChanges) throw new Error('需求刚刚发生了变化，请确认后再开始规划。');
      requirements = project.draft;
      binding = { tripId: project.id, specVersion: project.confirmedSpecVersion };
      previous = project.planRevision === null ? undefined : await readLatestTrip(project.id);
      if (project.planRevision !== null && !previous) throw new Error('找不到此旅行已保存的方案，请重新打开后再试。');
      if (previous) {
        const current = await loadTripProject(project.id);
        if (!current || current.confirmedSpecVersion !== project.confirmedSpecVersion || current.planRevision !== project.planRevision || current.hasDraftChanges) {
          throw new Error('旅行需求或当前方案刚刚更新，请确认后再开始规划。');
        }
        if (project.planRevision !== null && project.planSpecVersion !== null && project.planSpecVersion < project.confirmedSpecVersion) {
          confirmedBase = { planRevision: project.planRevision, specVersion: project.planSpecVersion };
        }
        confirmed = confirmedReplan(requirements);
        instruction = confirmed.request;
      }
    } else if (!resume && previous) binding = await specForSavedTrip(previous);
    const run = resume ? structuredClone(resume) : newPlanningRun(requirements, crypto.randomUUID(), previous, instruction, binding);
    if (!resume && !previous) run.reviewV2={version:1,mode:settings.apiPolicy==='economy'?'local':'assisted',elapsed:0,expanded:0,decisions:[],attempts:[]};
    if (confirmed) run.adjustment = confirmed;
    if (confirmedBase) run.confirmedBase = confirmedBase;
    if (previous && run.confirmedBase) {
      const conflicts = protectedScheduleConflicts(previous, requirements);
      if (conflicts.length) { notify(protectedScheduleMessage(conflicts), true); return; }
    }
    const tripId = run.tripId = planningTripId(run) || crypto.randomUUID();
    let base: string | null;
    try { base = planningBase(run, tripStore.current.find(trip => trip.id === tripId)); }
    catch (error) { notify(error instanceof Error ? error.message : '行程版本校验失败', true); return; }
    const work = planningWorkRemaining(run);
    if (run.result && run.resultPhase !== 'mapping' && !work.overview && !work.dates.length) {
      if (previous) {
        const issues = adjustmentCommitIssues(previous, run.result);
        if (issues.length) run.result = retainApprovedTrip(previous, run.result, issues);
      }
      if (run.result.lastAdjustment?.disposition === 'rejected') {
        openTrip(run.result); return;
      }
      await retryPlanningSave(run, base);
      return;
    }
    if (run.resultPhase !== 'mapping' && !requireConnection()) return;
    const reuse = await priorPlanningRun(run);
    if (!run.savedResultUpdatedAt && base && run.result?.updatedAt === base) run.savedResultUpdatedAt = base;
    restorePlanningWork(run);
    if (desktop) {
      try { await queueNativePlanning(run, base); }
      catch (error) { notify(error instanceof Error ? error.message : '后台任务未能加入队列。', true); }
      return;
    }
    const active = new AbortController(); controller.current?.abort(); controller.current = active;
    const runtime: RunPersistence = { run, save: persistRun, reuse };
    setActiveRunId(run.id);
    setRunOutcome(undefined);
    setBusy(true); setExtracting(false); setEvents(run.research?.events || []); setSources(run.research?.sources || []); setRunDraft(requirements); setPage('research');
    setProgress({ text: '准备网页调查', phase: 'research' });
    try {
      await beginPreviewExecution(runtime, active.signal);
      const session = startApiSession(previous ? 'adjustment' : 'planning', routeLabel(requirements), tripId, runtime, run.apiRun);
      const { trip, rejected } = await executePlanningTask({ runtime, requirements, settings, signal: active.signal, session, base, progress: value => {
        if (controller.current !== active || active.signal.aborted) return;
        setProgress(current => ({ ...value, text: value.phase || !value.usage ? value.text : current.text, phase: value.phase || current.phase, budget: value.budget || current.budget }));
        if (value.requirements) setRunDraft(value.requirements);
        if (value.event) setEvents(current => [...current.filter(event => event.id !== value.event!.id), value.event!].sort((a, b) => a.startedAt.localeCompare(b.startedAt)));
        if (value.sources) setSources(value.sources);
      } });
      if (rejected) {
        setRunOutcome('done');
        if (currentPage.current === 'research') openTrip(trip, 'overview', 'tasks');
        notify('调整未通过核验，原行程和本次调查成果均已保留。', true);
        return;
      }
      if (run.submission?.review === 'pending') {
        setRunOutcome('done');
        const current = tripStore.current.find(value => value.id === trip.id);
        const following = currentPage.current === 'research';
        if (current && following) openTrip(current, 'overview', 'tasks');
        if (following) showProposal(run);
        else notify('调整草案已保存，可在任务记录查看差异。');
        return;
      }
      if (currentPage.current === 'research') openTrip(trip, 'overview', 'tasks');
      try {
        const saved = await submitPlanningResult(runtime);
        setRunOutcome('done');
        setSelected(current => current?.id === saved.trip.id ? saved.trip : current);
        if (!saved.finalized) notify('行程已经保存，任务记录待同步。可再次重试保存。', true);
        else if (saved.unfinished) notify('已有成果已保存，可继续补齐方案。', true);
        else if (trip.lastAdjustment?.status === 'unchanged') notify('本次调整未落实，方案中已列出原因', true);
        else if (trip.lastAdjustment?.status === 'partial') notify('方案已更新，部分调整需要留意。', true);
        else notify(previous ? '调整已保存' : '旅行方案已保存');
      } catch (error) {
        setRunOutcome('failed');
        if (isStaleSpecError(error)) {
          if (currentPage.current === 'research') { setStaleRun(run); setPage('tasks'); }
          else notify(staleSpecMessage, true);
        }
        else notify(`方案已生成，暂未保存：${error instanceof Error ? error.message : '本机保存失败'}。可重试保存或导出备份。`, true);
      }
    } catch (error) {
      if (!active.signal.aborted) {
        setRunOutcome('failed');
        notify(error instanceof Error ? error.message : '行程生成中断，已留存结果可查看。', true);
      }
    }
    finally { if (controller.current === active) { setBusy(false); controller.current = null; } }
  }
  async function loadCurrentTrip(id: string) {
    const current = await loadTrip(id);
    return current ? parseSavedTrip(current) : null;
  }
  function changeTripObject(trip: SavedTrip, intent: TripObjectIntent) {
    return commits.current!.updateObject(trip, intent, async change => parseSavedTrip((await applyTripObjectChange(change)).trip), loadCurrentTrip);
  }
  function changeScoped(trip: SavedTrip, scope: TripScope, materialize: (current: SavedTrip) => SavedTrip, ledgerIntent?: string) {
    if (trip.kind === 'demo' && !tripStore.current.some(current => current.id === trip.id)) return changeTrip(trip, materialize);
    return commits.current!.updateScoped(trip.id, scope, materialize, async change => parseSavedTrip((await commitScopedTripChange(change)).trip), loadCurrentTrip, ledgerIntent);
  }
  function changeRoute(observed: SavedTrip, intent: RouteChangeIntent) {
    return changeScoped(observed, { kind: 'geography' }, current => applyRouteChange(observed, current, intent));
  }
  async function toggleBooking(trip: SavedTrip, id: string) {
    try {
      if (trip.kind === 'demo' && !tripStore.current.some(value => value.id === trip.id)) {
        await changeTrip(trip, current => ({ ...current, bookedIds: current.bookedIds.includes(id) ? current.bookedIds.filter(value => value !== id) : [...current.bookedIds, id] }));
      } else await changeTripObject(trip, { kind: 'booking', objectId: id, checked: !trip.bookedIds.includes(id) });
    } catch (error) { notify(error instanceof Error ? error.message : '预订状态保存失败，请重试', true); }
  }
  async function savePacking(trip: SavedTrip, item: string, checked: boolean) {
    try {
      if (trip.kind === 'demo' && !tripStore.current.some(value => value.id === trip.id)) await changeTrip(trip, current => setPackedItem(current, item, checked));
      else await changeTripObject(trip, { kind: 'packing', objectId: item, checked });
    } catch (error) { notify(error instanceof Error ? error.message : '出行准备勾选保存失败，请重试', true); throw error; }
  }
  async function chooseHotel(trip: SavedTrip, id: string, index: number, segmentKey?: string) {
    try {
      const intent = { bookingId: id, optionIndex: index, segmentKey };
      const saved = await changeScoped(trip, { kind: 'hotel', ...intent }, current => applyScopedHotelAdoption(trip, current, intent));
      if (trip.kind !== 'demo') {
        const hotel = selectedHotel(saved, segmentKey);
        if (hotel) observeStay(trip.id, hotelPropertyName(hotel));
      }
      notify(saved.localChange?.pending.includes('map_connections') ? '住宿和预算已更新，路线待刷新。' : '房型和预算已更新。');
    } catch (error) { notify(error instanceof Error ? error.message : '酒店选择保存失败，请重试', true); }
  }
  async function saveUserHotel(trip: SavedTrip, input: UserHotelSelectionInput) {
    const saved = trip.kind === 'demo' && !tripStore.current.some(item => item.id === trip.id)
      ? await changeTrip(trip, current => applyUserHotelSelection(current, input))
      : await commits.current!.update(trip, current => savedTripSchema.parse(applyUserHotelSelection(current, input)));
    if (trip.kind !== 'demo') observeStay(trip.id, input.name);
    notify(input.nightlyPrice != null ? `已选定「${input.name}」并同步住宿预算` : `已选定「${input.name}」`);
    return saved;
  }
  async function searchTripHotels(
    trip: SavedTrip,
    segmentKey: string | undefined,
    signal: AbortSignal,
    onProgress: (progress: HotelSearchProgress) => void,
  ) {
    if (!settings.searchEnabled) {
      throw new Error('请先在「设置」中开启联网搜索后再搜酒店。');
    }
    const result = await searchHotelsForTrip(trip, {
      segmentKey,
      targetCount: 6,
      signal,
      onProgress,
    });
    if (signal.aborted) return;
    if (result.sources.length) {
      if (trip.kind === 'demo' && !tripStore.current.some(item => item.id === trip.id)) {
        await changeTrip(trip, current => applySearchedHotelsToTrip(current, result.sources));
      } else {
        await commits.current!.update(trip, current => savedTripSchema.parse(applySearchedHotelsToTrip(current, result.sources)));
      }
    }
    notify(
      result.pricedCount > 0
        ? `已召回 ${result.recalled} 家周边酒店，读取 ${result.verified} 家详情（${result.pricedCount} 家报价符合入住条件）`
        : `已召回 ${result.recalled} 家周边酒店，读取 ${result.verified} 家详情，尚无符合入住条件的报价`,
    );
  }
  async function verifyTripHotel(
    trip: SavedTrip,
    item: WorkspaceHotelItem,
    segmentKey: string | undefined,
    signal: AbortSignal,
  ) {
    const source = await verifySingleHotel(trip, item, { segmentKey, signal });
    if (signal.aborted) return;
    if (trip.kind === 'demo' && !tripStore.current.some(t => t.id === trip.id)) {
      await changeTrip(trip, current => applySearchedHotelsToTrip(current, [source]));
    } else {
      await commits.current!.update(trip, current => savedTripSchema.parse(applySearchedHotelsToTrip(current, [source])));
    }
  }
  async function recoverResult(trip: SavedTrip) {
    try {
      const copy = recoverOverviewCopy(trip);
      openTrip(await persist(copy));
      notify('已恢复预订与费用并另存副本，未调用 API；每日安排仍需检查');
    } catch (error) { notify(error instanceof Error ? error.message : '恢复未完成，原记录已保留', true); }
  }
  async function exportTrip(trip: SavedTrip, format: 'booklet' | 'markdown' | 'backup' | 'compatible' = 'booklet', bookletOptions?: BookletOptions) {
    const name = trip.plan.title.replace(/[<>:"/\\|?*]/g, '_');
    try {
      const file = format === 'booklet' ? `${name}-便携行旅折页.html` : format === 'compatible' ? `${name}-旧版兼容副本.json` : `${name}.${format === 'backup' ? 'json' : 'md'}`;
      const content = format === 'booklet' ? tripBookletHtml(trip, bookletOptions) : format === 'compatible' ? await encodeCompatibleTripBackup(trip) : format === 'backup' ? await encodeTripBackup(trip) : tripMarkdown(trip);
      const fileKind = format === 'booklet' ? 'html' : format === 'markdown' ? 'markdown' : 'json';
      if (await exportFile(file, content, fileKind)) notify(format === 'booklet' ? '便携行旅折页已导出，手机/浏览器离线可看，也可一键打印 PDF' : format === 'compatible' ? '旧版兼容副本已导出' : format === 'backup' ? '行程备份已导出' : 'Markdown 文档已导出');
    }
    catch (error) { notify(error instanceof Error ? error.message : '导出失败', true); }
  }
  async function sendAdvisorMessage(trip: SavedTrip, text: string) {
    if (advisorBusy) return;
    const userMsg: AdvisorMessage = { id: crypto.randomUUID(), role: 'user', content: text };
    const prior = advisorThreads[trip.id] || [];
    setAdvisorThreads(current => ({ ...current, [trip.id]: [...(current[trip.id] || []), userMsg] }));
    setAdvisorBusy(true);
    setAdvisorProgress({ phase: 'thinking', label: '正在阅读当前行程并构思建议…' });
    const active = new AbortController();
    mediaControllers.current.add(active);
    try {
      const latest = (await readLatestTrip(trip.id)) || trip;
      const result = await runTravelAdvisorTurn({
        trip: latest,
        activeDayIndex: advisorDayIndex,
        history: prior,
        userMessage: text,
        settings,
        signal: active.signal,
        onProgress: step => setAdvisorProgress(step),
        onController: controller => { advisorControllerRef.current = controller; },
      });
      if (result.kind === 'answer') {
        const replyMsg: AdvisorMessage = { id: crypto.randomUUID(), role: 'assistant', content: result.reply, followUps: result.followUps, toolTrace: result.toolTrace };
        setAdvisorThreads(current => ({ ...current, [trip.id]: [...(current[trip.id] || []), replyMsg] }));
      } else {
        const undoId = crypto.randomUUID();
        const saved = rememberTrip(await commits.current!.save(result.nextTrip, latest.updatedAt));
        advisorUndoStack.current[undoId] = { tripId: saved.id, summary: result.editSummary, snapshot: structuredClone(latest) };
        const replyMsg: AdvisorMessage = {
          id: crypto.randomUUID(),
          role: 'assistant',
          content: result.reply,
          editSummary: result.editSummary,
          touchedDates: result.touchedDates,
          undoId,
          followUps: result.followUps,
          toolTrace: result.toolTrace,
        };
        setAdvisorThreads(current => ({ ...current, [trip.id]: [...(current[trip.id] || []), replyMsg] }));
        notify(`已应用局部修改：${result.editSummary}（可在旅行顾问中一键撤回）`);
      }
    } catch (error) {
      if (active.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        setAdvisorThreads(current => ({ ...current, [trip.id]: [...(current[trip.id] || []), { id: crypto.randomUUID(), role: 'assistant', content: '已停止本次处理。' }] }));
      } else {
        const msg = error instanceof Error ? error.message : '旅行顾问暂时无法回复，请稍后重试。';
        setAdvisorThreads(current => ({ ...current, [trip.id]: [...(current[trip.id] || []), { id: crypto.randomUUID(), role: 'assistant', content: msg }] }));
        notify(msg, true);
      }
    } finally {
      mediaControllers.current.delete(active);
      advisorControllerRef.current = null;
      setAdvisorProgress(null);
      setAdvisorBusy(false);
    }
  }
  function steerAdvisor(trip: SavedTrip, text: string) {
    if (!advisorBusy || !advisorControllerRef.current) return;
    setAdvisorThreads(current => ({
      ...current,
      [trip.id]: [...(current[trip.id] || []), { id: crypto.randomUUID(), role: 'user', content: `（中途插话）${text}` }],
    }));
    advisorControllerRef.current.steer(text);
  }
  function abortAdvisor() {
    advisorControllerRef.current?.abort();
  }
  async function undoAdvisorEdit(undoId: string) {
    const entry = advisorUndoStack.current[undoId];
    if (!entry) { notify('该次修改的撤回快照已过期。', true); return; }
    try {
      const current = await readLatestTrip(entry.tripId);
      if (!current) throw new Error('找不到当前行程，无法撤回。');
      const restored: SavedTrip = {
        ...structuredClone(entry.snapshot),
        updatedAt: new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString(),
      };
      rememberTrip(await commits.current!.save(restored, current.updatedAt));
      delete advisorUndoStack.current[undoId];
      setAdvisorThreads(threads => ({
        ...threads,
        [entry.tripId]: (threads[entry.tripId] || []).map(item => item.undoId === undoId ? { ...item, undone: true } : item),
      }));
      notify(`已撤回修改：${entry.summary}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : '撤回未完成，请重试。', true);
    }
  }
  async function runAuxiliary(run: PlanningRun, base: SavedTrip, progress?: (detail: string) => void) {
    if (!run.auxiliary) throw new Error('补查任务记录不可读。');
    if (desktop) {
      if (auxiliaryWaiters.current.has(run.id)) throw new Error('本次补查仍在后台执行。');
      let settle!: AuxiliaryWaiter['settle'];
      const ended = new Promise<PlanningJob | undefined>(resolve => { settle = resolve; });
      auxiliaryWaiters.current.set(run.id, { observed: false, progress, settle });
      run.status = 'running';
      try { await checkpointRun({ run, save: (snapshot, expected) => enqueuePlanningJob(snapshot, expected, base.updatedAt) }); }
      catch (error) {
        const jobs = await listPlanningJobs().catch(() => []);
        if (!jobs.some(job => job.id === run.id && runningJob(job)) && !jobs.some(job => job.id === run.id && job.status === 'done')) {
          auxiliaryWaiters.current.delete(run.id);
          throw error;
        }
      }
      updatePendingRun(run);
      progress?.('补查已加入后台，可继续浏览行程。');
      const completed = await ended;
      if (completed?.status !== 'done') throw new Error(completed?.error || (completed?.status === 'stopped' ? '补查已停止，已有资料仍可查看。' : '关联行程已移除，补查已结束。'));
      await readLatestTrip(base.id);
      return completed.error;
    }
    const active = new AbortController(); mediaControllers.current.add(active);
    const runtime: RunPersistence = { run, save: persistRun };
    try {
      await beginPreviewExecution(runtime, active.signal);
      return await executeAuxiliaryTask({ runtime, settings, signal: active.signal,
        readTrip: async id => await readLatestTrip(id) || null,
        write: async change => rememberTrip(parseSavedTrip((await commitScopedTripChange(change)).trip)),
        dispatch: (operation, payload, signal, permit) => requestForPlanning(operation, payload, signal, permit, { planningRunId: run.id, dispatchOwner: run.dispatchOwner }), progress: value => {
          if (value.usage) setApiRun(value.usage);
          if (value.detail || value.text) progress?.(value.detail || value.text);
        } });
    } finally { mediaControllers.current.delete(active); }
  }
  function startAuxiliary(trip: SavedTrip, input: AuxiliaryTaskInput, progress?: (detail: string) => void) {
    const key = planningFingerprint({ trip: trip.id, input });
    const existing = auxiliaryRequests.current.get(key);
    if (existing) return existing;
    const task = (async () => {
      const current = await readLatestTrip(trip.id);
      if (!current) throw new Error('请先保存行程，再开始补查。');
      return runAuxiliary(newAuxiliaryRun(current, input), current, progress);
    })();
    auxiliaryRequests.current.set(key, task);
    void task.finally(() => { if (auxiliaryRequests.current.get(key) === task) auxiliaryRequests.current.delete(key); }).catch(() => {});
    return task;
  }
  async function refreshMedia(trip: SavedTrip, target: MediaTarget) {
    try {
      const message = await startAuxiliary(trip, { kind: 'media', target });
      const lookup = tripStore.current.find(value => value.id === trip.id)?.mediaLookups?.[target.key];
      notify(message || lookup?.message || '图片补查结果已保存。');
    } catch (error) { notify(error instanceof Error ? error.message : '图片补查未完成，可从任务记录继续。', true); }
  }
  async function refreshWeather(trip: SavedTrip) {
    try { notify(await startAuxiliary(trip, { kind: 'weather' }) || '天气补查已完成。'); }
    catch (error) { notify(error instanceof Error ? error.message : '天气补查未完成，可从任务记录继续。', true); }
  }
  async function reviewHotels(trip: SavedTrip, resume?: PlanningRun, segmentKey?: string) {
    if (hotelReviewJobs.current.has(trip.id) || nativeJobs.some(job => job.tripId === trip.id && runningJob(job))) throw new Error('这份行程已有后台任务，请等待本次结果。');
    const currentTrip = tripStore.current.find(item => item.id === trip.id);
    if (!currentTrip) throw new Error('请先保存行程，再进行酒店综合比较。');
    const snapshot = resume?.previous || currentTrip;
    const run = resume ? structuredClone(resume) : newPlanningRun(snapshot.draft, crypto.randomUUID(), snapshot, '仅完善酒店综合比较', await specForSavedTrip(snapshot));
    const base = planningBase(run, currentTrip);
    if (run.result) { await retryPlanningSave(run, base); return; }
    if (!canUseLlm(settings, 'primary')) throw new Error('请先在「设置」中配置模型连接，再让助手完成综合比较。');
    run.mode = 'hotel_review';
    run.hotelReviewSegment = segmentKey ?? run.hotelReviewSegment ?? run.hotelReview?.segmentKey;
    if (desktop) { await queueNativePlanning(run, base); return; }
    const active = new AbortController(); mediaControllers.current.add(active);
    const runtime: RunPersistence = { run, save: persistRun };
    hotelReviewJobs.current.add(snapshot.id);
    try {
      await beginPreviewExecution(runtime, active.signal);
      const session = startApiSession('adjustment', `酒店综合比较 · ${snapshot.plan.title}`, snapshot.id, runtime, run.apiRun);
      await executeHotelReviewTask({ runtime, settings, signal: active.signal, progress: () => {}, session, base });
      if (run.submission?.review === 'pending') { showProposal(run); return; }
      const saved = await submitPlanningResult(runtime);
      if (!saved.finalized) notify('酒店比较已经保存，任务记录待同步。可再次重试保存。', true);
      else notify(saved.trip.plan.hotelDecision?.status === 'recommended' ? '酒店综合比较已保存' : '酒店比较与具体缺口已保存');
    }
    finally { mediaControllers.current.delete(active); hotelReviewJobs.current.delete(snapshot.id); }
  }
  async function refreshPlaces(trip: SavedTrip, names: string[], options?: LocateOptions) {
    if (options?.selection) {
      await changeRoute(trip, { kind: 'selection', ...options.selection });
      return;
    }
    if (!settings.hasAmapKey && !options?.hotelChangeId) throw new Error('地点查询需要已保存的高德 Web 服务 Key；JS API 配置用于显示地图。可在“设置”查看两项状态。');
    const input: GeographyTaskInput = options?.hotelComparison ? { kind: 'hotelComparison', segmentKey: options.staySegmentKey }
      : options?.prepareMap ? { kind: 'prepareMap', hotelChangeId: options.hotelChangeId }
      : options?.routes ? { kind: 'routes', queries: options.routes, force: options.forceRoutes }
      : { kind: 'places', names, keyword: options?.keyword, force: options?.force, investigate: options?.investigate };
    const message = await startAuxiliary(trip, { kind: 'map', input }, options?.onProgress);
    if (message) options?.onProgress?.(message);
  }
  async function refreshCandidateTransport(trip: SavedTrip, selection: TransportSelection) {
    if (!settings.hasAmapKey) throw new Error('补查新站点与接驳需要高德 Web 服务 Key，请在“设置”中保存。');
    const message = await startAuxiliary(trip, { kind: 'map', input: { kind: 'transportSelection', selection } });
    notify(message || '已查到候选班次，可点击选用。');
  }
  async function importTrip(file?: File) {
    if (!file || importBusy.current) return;
    importBusy.current = true;
    setImporting(true);
    try {
      if (file.size > tripBackupBytes) throw new Error('行程备份超过 32 MB');
      backupImports.current ??= new TripBackupImports();
      const saved = await backupImports.current.import(await file.text(), (...args) => commits.current!.save(...args), readLatestTrip);
      openTrip(saved, 'overview', 'trips'); notify('行程备份已导入');
    } catch (error) { notify(error instanceof Error ? error.message : '行程备份格式不正确', true); }
    finally {
      if (importRef.current) importRef.current.value = '';
      importBusy.current = false;
      setImporting(false);
    }
  }
  async function remove() {
    if (!deleteTarget) return; setDeleting(true);
    try {
      await commits.current!.delete(deleteTarget.id, deleteTrip, () => {
        tripStore.current = tripStore.current.filter(item => item.id !== deleteTarget.id);
        setTrips(tripStore.current);
        setPendingRuns(current => current.filter(run => run.tripId !== deleteTarget.id));
      });
      if (selected?.id === deleteTarget.id) setSelected(null);
      projectEditor.forgetDeletedProject(deleteTarget.id);
      void refreshProjects().catch(() => {});
      setDeleteTarget(null); notify('已删除该行程');
    }
    catch { notify('删除失败，请重试', true); }
    finally { setDeleting(false); }
  }
  async function removeDraft() {
    if (!deleteDraftTarget) return;
    setDeleting(true);
    try {
      await projectEditor.removeProject(deleteDraftTarget);
      setPendingRuns(current => current.filter(run => run.tripId !== deleteDraftTarget.id));
      setDeleteDraftTarget(null);
      notify('已删除旅行草稿。');
    } catch (error) { notify(error instanceof Error ? error.message : '草稿未能删除，请重试。', true); }
    finally { setDeleting(false); }
  }
  async function openDraft(change: () => Promise<unknown>) {
    try {
      const next = await change() as TripProject | undefined;
      const id = next?.id || projectId;
      let stored: string | null = null;
      try { if (id) stored = localStorage.getItem(`shitu.planner-step.${id}`); } catch { /* Step history is optional. */ }
      pageScroll.current.plan = 0;
      setPlannerStep(stored === '2' ? 2 : stored === '1' ? 1 : 0);
      setReviewVersion(0);
      setExtractedChanges([]);
      setPage('plan');
    } catch (error) { notify(error instanceof Error ? error.message : '旅行草稿暂未打开，请重试。', true); }
  }
  function changePlannerStep(step: PlannerStep) {
    setPlannerStep(step);
    try { if (projectId) localStorage.setItem(`shitu.planner-step.${projectId}`, String(step)); } catch { /* The current step still works. */ }
  }
  async function discardPlanningRun(run: PlanningRun) {
    if (savingRuns.current.has(run.id)) return;
    savingRuns.current.add(run.id);
    const next = structuredClone(run);
    next.status = 'discarded';
    try {
      await checkpointRun({ run: next, save: persistRun });
      setProposal(current => current?.id === run.id ? undefined : current);
    }
    catch (error) {
      const message = error instanceof Error ? error.message : '任务状态未能保存';
      if (run.submission?.review === 'pending') setProposalError(message);
      notify(message, true);
    }
    finally { savingRuns.current.delete(run.id); }
  }
  async function recheckProposal(run: PlanningRun) {
    setProposalBusy(true);
    setProposalError('');
    try {
      const latest = await readProposalTrip(run);
      if (await hasNewerSpec(run)) {
        await openDraft(() => projectEditor.openSavedProject(latest.id, latest.draft));
        setProposal(undefined);
        return;
      }
      const localEdit = run.localSchedule ?? run.transportSelection ?? run.ticketSelection;
      if (localEdit) await prepareLocalAdjustment(latest.id, localEdit);
      else if (run.mode === 'hotel_review') await reviewHotels(latest, undefined, run.hotelReviewSegment ?? run.hotelReview?.segmentKey);
      else {
        setProposal(undefined);
        await generate(latest, run.input ?? run.adjustment?.request);
      }
      setProposal(current => current?.id === run.id ? undefined : current);
    } catch (error) { setProposalError(error instanceof Error ? error.message : '暂时无法基于当前行程重新试算。'); }
    finally { setProposalBusy(false); }
  }
  async function openPlanningRun(summary: PlanningRunSummary, discard = false) {
    if (!discard && busy && !isExtracting && activeRunId === summary.id) {
      setPage('research');
      return;
    }
    if (openingRuns.current.has(summary.id)) return;
    openingRuns.current.add(summary.id);
    try {
      const run = await loadPlanningRun(summary.id);
      if (!run) throw new Error('任务已完成或移除，请重新打开任务列表。');
      if (discard) await discardPlanningRun(run);
      else if (await hasNewerSpec(run)) setStaleRun(run);
      else if (nativeJobs.some(job => job.id === run.id && runningJob(job))) openNativePlanning(run, nativeJobs.find(job => job.id === run.id)?.status);
      else if (run.auxiliary && run.tripId) {
        const current = await readLatestTrip(run.tripId);
        if (!current) throw new Error('关联行程已移除，未继续补查。');
        const message = await runAuxiliary(run, current);
        notify(message || '补查结果已保存在行程。');
      }
      else if (run.submission?.review === 'pending') showProposal(run);
      else if (run.result?.lastAdjustment?.disposition === 'rejected') openTrip(run.result, 'overview', 'tasks');
      else void generate(undefined, undefined, run);
    } catch (error) { notify(error instanceof Error ? error.message : '任务读取失败', true); }
    finally { openingRuns.current.delete(summary.id); }
  }
  async function removeTaskRecord(id: string, run?: PlanningRunSummary) {
    try {
      if (desktop) {
        await deletePlanningJob(id);
        setPendingRuns(current => current.filter(item => item.id !== id));
        setNativeJobs(current => current.filter(item => item.id !== id));
        setProposal(current => (current?.id === id ? undefined : current));
        setStaleRun(current => (current?.id === id ? undefined : current));
      } else if (run) {
        await openPlanningRun(run, true);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : '任务记录删除失败', true);
    }
  }
  async function openTaskProgress(id: string) {
    if (id === activeRunId && busy && !isExtracting) { setPage('research'); return; }
    try {
      const run = await loadPlanningRun(id);
      const job = nativeJobs.find(job => job.id === id && runningJob(job));
      if (!run || !job) {
        notify('任务状态已更新。');
        setPage('tasks');
        return;
      }
      openNativePlanning(run, job.status);
    } catch {
      notify('无法读取任务进度。', true);
    }
  }
  function cancelPlanning() {
    const id = nativeJob.current;
    if (id) { void stopPlanningJob(id).catch(error => notify(error.message, true)); return; }
    controller.current?.abort(); controller.current = null; setBusy(false);
    setRunOutcome('stopped');
    notify('已停止规划');
  }
  const nav = [{ page: 'home', title: '首页' }, { page: 'counsel', title: '心旅室' }, { page: 'trips', title: '我的旅行' }, { page: 'tasks', title: '任务' }, { page: 'settings', title: '设置' }] as const;
  const activeNav = page === 'bookings' || page === 'detail' ? 'trips' : page === 'research' ? 'tasks' : page === 'plan' ? 'home' : page;
  const [tripsTab, setTripsTab] = useState<'plans' | 'footprints'>('plans');
  const [footprintCount, setFootprintCount] = useState(() => footprintStats(loadFootprints()).cityCount);
  const [travelFilter, setTravelFilter] = useState<'all' | 'drafts' | 'upcoming' | 'past'>('all');
  const [travelPage, setTravelPage] = useState(1);
  const TRIPS_PER_PAGE = 6;
  const today = localDate();
  const upcomingTripsCount = trips.filter(trip => trip.draft.endDate >= today).length;
  const pastTripsCount = trips.filter(trip => trip.draft.endDate < today).length;
  const filtered = trips
    .filter(trip => (travelFilter === 'all' || travelFilter === 'upcoming' && trip.draft.endDate >= today || travelFilter === 'past' && trip.draft.endDate < today) &&
      `${trip.plan.title}${routeLabel(trip.draft)}`.includes(search.trim()))
    .sort((a, b) => {
      const la = tripLifecycle(a, today), lb = tripLifecycle(b, today);
      if (la.order !== lb.order) return la.order - lb.order;
      if (la.phase === 'past') return b.draft.endDate.localeCompare(a.draft.endDate);
      return a.draft.startDate.localeCompare(b.draft.startDate);
    });
  const savedTripIds = new Set([...trips.map(trip => trip.id), ...tripRecovery.issues.map(issue => issue.id)]);
  const draftProjects = projects.filter(project => project.planRevision === null && !savedTripIds.has(project.id));
  const filteredDrafts = (travelFilter === 'all' || travelFilter === 'drafts')
    ? draftProjects
        .filter(project => `${project.draft.destination || '未命名旅行'}${routeLabel(project.draft)}`.includes(search.trim()))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    : [];
  const travelItems: Array<
    | { kind: 'trip'; id: string; trip: SavedTrip; life: ReturnType<typeof tripLifecycle> }
    | { kind: 'draft'; id: string; project: TripProject }
  > = [
    ...filtered
      .filter(trip => tripLifecycle(trip, today).phase !== 'past')
      .map(trip => ({ kind: 'trip' as const, id: trip.id, trip, life: tripLifecycle(trip, today) })),
    ...filteredDrafts.map(project => ({ kind: 'draft' as const, id: `draft:${project.id}`, project })),
    ...filtered
      .filter(trip => tripLifecycle(trip, today).phase === 'past')
      .map(trip => ({ kind: 'trip' as const, id: trip.id, trip, life: tripLifecycle(trip, today) })),
  ];
  const totalTravelPages = Math.max(1, Math.ceil(travelItems.length / TRIPS_PER_PAGE));
  const safeTravelPage = Math.min(travelPage, totalTravelPages);
  const pageStart = (safeTravelPage - 1) * TRIPS_PER_PAGE;
  const pagedTravelItems = travelItems.slice(pageStart, pageStart + TRIPS_PER_PAGE);
  const pageTokens: Array<number | 'ellipsis'> = (() => {
    if (totalTravelPages <= 7) return Array.from({ length: totalTravelPages }, (_, i) => i + 1);
    const out: Array<number | 'ellipsis'> = [1];
    const start = Math.max(2, safeTravelPage - 1);
    const end = Math.min(totalTravelPages - 1, safeTravelPage + 1);
    if (start > 2) out.push('ellipsis');
    for (let p = start; p <= end; p++) out.push(p);
    if (end < totalTravelPages - 1) out.push('ellipsis');
    out.push(totalTravelPages);
    return out;
  })();
  const jumpTravelPage = (next: number) => {
    const clamped = Math.max(1, Math.min(totalTravelPages, next));
    setTravelPage(clamped);
    if (window.scrollY > 120) window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  useEffect(() => { setTravelPage(1); }, [travelFilter, search]);
  useEffect(() => { if (travelPage > totalTravelPages) setTravelPage(totalTravelPages); }, [travelPage, totalTravelPages]);
  const travelCount = trips.length + draftProjects.length;
  const projectById = new Map(projects.map(project => [project.id, project]));
  const currentForProposal = proposal && missingProposalTripId !== proposal.id ? trips.find(trip => trip.id === planningTripId(proposal)) : undefined;
  const archivedDays = staleRun?.days || staleRun?.plan?.days || [];
  const viewingExample = selected?.kind === 'demo' && !savedTripIds.has(selected.id);
  const activePlanning = busy && !isExtracting;
  const activeTasks = new Set([...nativeJobs.filter(runningJob).map(job => job.id), ...(activePlanning && activeRunId ? [activeRunId] : [])]);
  const latestDraft = [...draftProjects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const latestTrip = trips.find(trip => trip.kind !== 'demo');
  const latest = latestDraft && (!latestTrip || latestDraft.updatedAt >= latestTrip.updatedAt) ? latestDraft : undefined;
  const startTrip = () => {
    const seed = applyPreferences(emptyDraft(), preferenceHints(loadTravelerMemory()));
    void openDraft(() => projectEditor.newProject(seed));
  };
  const recent: RecentTravel | undefined = latest ? {
    title: latest.draft.destination || '未命名旅行',
    detail: `草稿 · ${latest.draft.travelers} 人`,
    action: '继续规划',
    open: () => void openDraft(() => projectEditor.openProject(latest.id)),
  } : latestTrip ? {
    title: latestTrip.plan.title,
    detail: `${latestTrip.draft.startDate} 至 ${latestTrip.draft.endDate} · ${latestTrip.draft.travelers} 人`,
    action: '查看行程',
    open: () => openTrip(latestTrip),
  } : undefined;

  const splashOverlay = (boot !== 'ready' || splashPhase !== 'done') ? (
    <TravelStartup exiting={boot === 'ready' && splashPhase === 'exiting'}>
      {boot === 'error' ? <><p role="alert">无法读取旅行资料。</p><div className="travel-home-actions">
        <button className="primary" onClick={() => { skipBoot.current = false; setSlowBoot(false); setBoot('loading'); setBootAttempt(n => n + 1); }}>重试</button>
        <button className="secondary" onClick={() => { skipBoot.current = true; setBoot('ready'); }}>继续打开</button>
      </div></> : boot === 'loading' && slowBoot ? <button className="secondary" onClick={() => { skipBoot.current = true; setBoot('ready'); }}>先打开首页</button> : undefined}
    </TravelStartup>
  ) : null;

  return <>
    {splashOverlay}
    {boot === 'ready' && <div className={`release-app ${splashPhase === 'playing' ? 'is-splash-covered' : ''}`}>
    <header className="release-header">
      <div className="release-header-inner">
        <button className="release-brand" aria-label="拾途首页" onClick={() => setPage('home')}><TravelBrand/></button>
        <nav aria-label="主导航">
          {nav.map(item => <button key={item.page} aria-current={activeNav === item.page ? 'page' : undefined} onClick={() => {
            if (item.page === 'settings' && currentPage.current !== 'settings') settingsReturn.current = undefined;
            if (item.page === 'counsel') counselProject.current = page === 'plan' ? projectId : undefined;
            setPage(item.page);
          }}>{item.title}</button>)}
        </nav>
        {page !== 'home' && <button className="secondary release-new" disabled={projectEditor.switching} onClick={startTrip}><Plus size={16} aria-hidden/> 新建旅行</button>}
      </div>
    </header>
    <main ref={mainRef} tabIndex={-1} className={`release-main release-${page}`}>
      <Suspense fallback={<div className="page-loading-quiet" aria-busy="true" />}>
      {page === 'home' && <TravelHome
        onStart={startTrip}
        onExplore={() => { counselProject.current = undefined; setPage('counsel'); }}
        onTrips={() => setPage('trips')}
        onTasks={() => setPage('tasks')}
        recent={recent}
        task={activeTasks.size ? `${activeTasks.size} 项任务进行中` : pendingRuns.length ? `${pendingRuns.length} 项任务待处理` : undefined}
        switching={projectEditor.switching}/>}
      {page === 'counsel' && <CounselingRoom trips={trips} settings={settings} switching={projectEditor.switching}
        base={projectId && counselProject.current === projectId ? draft : undefined}
        onOpenSettings={() => { settingsReturn.current = 'counsel'; setPage('settings'); }}
        onApply={next => {
          if (projectId && counselProject.current === projectId) {
            setDraft(next);
            changePlannerStep(0);
            setExtractedChanges([]);
            setReviewVersion(0);
            pageScroll.current.plan = 0;
            setPage('plan');
          } else void openDraft(() => projectEditor.newProject(next));
        }}/>}
      {page === 'tasks' && <PlanningTasks
        summaries={pendingRuns}
        jobs={nativeJobs}
        projects={projects}
        trips={trips}
        activeId={activePlanning ? activeRunId : undefined}
        activeTitle={routeLabel(runDraft)}
        activeProgress={activePlanning ? progress : undefined}
        onProgress={() => setPage('research')}
        onOpenActiveJob={id => void openTaskProgress(id)}
        onOpenRun={run => void openPlanningRun(run)}
        onDeleteTask={(id, run) => void removeTaskRecord(id, run)}
        onDeleteTasks={async items => { for (const item of items) await removeTaskRecord(item.id, item.run); }}
        onStop={id => void stopPlanningJob(id).catch(error => notify(error.message, true))}
        onStopActive={cancelPlanning}
        onOpenTrip={trip => openTrip(trip)}
        onNewTrip={startTrip}
        onTrips={() => setPage('trips')}
      />}
      {page === 'plan' && <>
        {projectId && <div className="trip-draft-status"><span role="status">{projectEditor.saveStatus === 'saved' ? '草稿已保存' : projectEditor.saveStatus === 'saving' ? '正在保存' : projectEditor.saveStatus === 'unsaved' ? '草稿待保存' : projectEditor.saveError}</span>
          {currentProject?.confirmedSpecVersion && <span>已确认需求版本 {currentProject.confirmedSpecVersion}{currentProject.hasDraftChanges ? ' · 有新修改待确认' : ''}</span>}
          {currentProject?.planSpecVersion && currentProject.planSpecVersion !== currentProject.confirmedSpecVersion && <span>当前方案仍依据版本 {currentProject.planSpecVersion}</span>}
          {projectEditor.saveStatus === 'error' && <button className="text-button" onClick={() => void projectEditor.flush().catch(() => {})}>重试保存草稿</button>}
          {projectEditor.saveStatus === 'conflict' && <button className="text-button" onClick={() => void openDraft(projectEditor.saveCopy)}>将当前输入另存为草稿</button>}
        </div>}
        <div inert={projectEditor.switching} aria-busy={projectEditor.switching}>
          <Planner key={projectEditor.editorKey} step={plannerStep} onStep={changePlannerStep} draft={draft} onChange={setDraft} onExtract={extract}
            onOpenCounsel={() => { counselProject.current = projectId; setPage('counsel'); }}
            onGenerate={override => {
              if (!canUseLlm(settings, 'primary')) { requireConnection(); return; }
              if (override) {
                setDraft(override);
                setTimeout(() => void generate(), 60);
              } else {
                void generate();
              }
            }} onDemo={showDemo} connected={canUseLlm(settings, 'primary')} settings={settings} reviewVersion={reviewVersion} extractedChanges={extractedChanges}/>
        </div>
      </>}
      {page === 'research' && <ResearchView key={activeRunId} apiRun={apiRun} draft={runDraft} progress={progress} events={events} sources={sources} busy={activePlanning}
        outcome={runOutcome} runId={activeRunId} onCancel={cancelPlanning} onBack={() => setPage('tasks')} onHome={() => setPage('home')}
        readyDays={pendingRuns.find(run => run.id === activeRunId)?.readyDayCount ?? 0}/>}
      {page === 'settings' && <>{settingsReturn.current && <button className="text-button release-back" onClick={() => {
        const target = settingsReturn.current || 'home'; settingsReturn.current = undefined; setPage(target);
      }}><ArrowLeft size={16} aria-hidden/>{settingsReturn.current === 'plan' ? '返回规划' : '返回'}</button>}
        <SettingsView settings={settings} onSaved={setSettings} notify={notify}/></>}
      {page === 'detail' && selected && <PlanView
        initialTab={detailEntry} key={selected.id} trip={selected}
        saved={trips.some(trip => trip.id === selected.id && trip.updatedAt === selected.updatedAt)}
        backLabel={detailBackLabels[detailOrigin.current] || '我的旅行'}
        onBack={() => setPage(detailOrigin.current)}
        onEdit={() => void openDraft(() => projectEditor.openSavedProject(selected.id, selected.draft))}
        onToggle={id => toggleBooking(selected, id)}
        onPack={(item, checked) => savePacking(selected, item, checked)}
        onExport={(format, bookletOptions) => exportTrip(selected, format, bookletOptions)}
        onModify={instruction => {
          if (viewingExample) notify('示例仅供查看。');
          else void generate(selected, instruction);
        }}
        onLocalSchedule={edit => prepareLocalAdjustment(selected.id, edit)}
        onBookingSelection={edit => prepareLocalAdjustment(selected.id, edit)}
        onTransportEvidence={edit => refreshCandidateTransport(selected, edit)}
        onSelectHotel={(id, index, segmentKey) => chooseHotel(selected, id, index, segmentKey)}
        onMeal={viewingExample ? undefined : async (date,index,signal,choice)=>{
          if(!settings.hasAmapKey && !choice) throw Error('请在设置中配置高德地图服务。');
          const session=startApiSession('places',choice?'查询用餐路线':'查询附近餐厅',selected.id);
          try {
            if(!choice) {
              const research=localFoodResearch(selected.draft,settings,session,signal,()=>{});
              const candidates=await findDining(selected,date,index,session,signal,[],research);
              const found=await compareOneMeal(selected,date,index,candidates,signal,settings,session);
              signal.throwIfAborted();
              await changeTrip(selected,current=>saveDiningOptions(current,selected,date,index,found));
              session.finish();
              return;
            }
            let updated=false;
            const saved=await changeTrip(selected,current=>{
              if(current.updatedAt!==selected.updatedAt) throw Error('行程已更新，请重新选店。');
              const result=selectDining(current,date,index,choice.data,choice.id);
              updated=result.updated;
              return result.trip;
            });
            // The choice is durable even if navigation cancels the optional route lookup.
            const routes=plannedDirections(saved).filter(q=>q.from.id===choice.id || q.to.id===choice.id).slice(0,2);
            const directions: NonNullable<SavedTrip['directions']>={};
            try {
              if(settings.hasAmapKey) for(const query of routes) {
                signal.throwIfAborted();
                const result=await fetchDirection(query,signal,session,'dining');
                if(result.status==='ready') directions[directionKey(query)]=result;
              }
              if(Object.keys(directions).length) await changeTrip(saved,current=>{
                if(current.updatedAt!==saved.updatedAt) throw Error('行程已更新');
                return {...current,directions:{...current.directions,...directions}};
              });
              session.finish();
              notify(updated?'已选餐厅并更新餐费参考。':'已选餐厅。');
            } catch {
              session.finish(signal.aborted?'cancelled':'failed');
              notify('餐厅已保存。');
            }
          } catch(error){session.finish(signal.aborted?'cancelled':'failed');throw error;}
        }}
        onSaveHotel={viewingExample ? undefined : async input => { await saveUserHotel(selected, input); }}
        onSearchHotels={viewingExample ? undefined : (segmentKey, signal, onProgress) => searchTripHotels(selected, segmentKey, signal, onProgress)}
        onVerifyHotel={viewingExample ? undefined : (item, segmentKey, signal) => verifyTripHotel(selected, item, segmentKey, signal)}
        onReviewHotels={viewingExample ? undefined : segmentKey => reviewHotels(selected, undefined, segmentKey)}
        onRecover={viewingExample ? undefined : () => recoverResult(selected)}
        onRefreshMedia={viewingExample ? undefined : target => refreshMedia(selected, target)}
        onRefreshWeather={settings.hasAmapKey && !viewingExample ? () => refreshWeather(selected) : undefined}
        onLocate={viewingExample ? undefined : (names, options) => refreshPlaces(selected, names, options)}
        onOpenAdvisor={viewingExample ? undefined : (dayIndex, prompt) => {
          setAdvisorDayIndex(dayIndex);
          setAdvisorInitialPrompt(prompt);
          setAdvisorOpen(true);
        }}
        onError={message => notify(message, true)}/>}
      {page === 'detail' && selected && advisorOpen && !viewingExample && (
        <AdvisorDrawer
          trip={selected}
          activeDayIndex={advisorDayIndex}
          messages={advisorThreads[selected.id] || []}
          busy={advisorBusy}
          progress={advisorProgress}
          initialPrompt={advisorInitialPrompt}
          onSend={text => sendAdvisorMessage(selected, text)}
          onSteer={text => steerAdvisor(selected, text)}
          onAbort={abortAdvisor}
          onUndo={undoAdvisorEdit}
          onClose={() => setAdvisorOpen(false)}
        />
      )}
      {page === 'trips' && <>
        <SectionMasthead title={tripsTab === 'footprints' ? '我的足迹' : '我的旅行'}>
          {tripsTab === 'plans' && <>
            <button className="primary" onClick={startTrip}><Plus size={16}/>规划新旅行</button>
            {trips.length > 0 && <button className="secondary" onClick={() => setPage('bookings')}>预订清单</button>}
            <button className="secondary" disabled={importing} onClick={() => importRef.current?.click()}><FileDown size={15}/>{importing ? '正在导入…' : '导入备份'}</button>
          </>}
        </SectionMasthead>
        <div className="trips-subnav" role="tablist" aria-label="我的旅行视图">
          <button type="button" role="tab" aria-selected={tripsTab === 'plans'} className={tripsTab === 'plans' ? 'is-active' : ''} onClick={() => setTripsTab('plans')}>
            我的行程 {travelCount > 0 && <small>{travelCount}</small>}
          </button>
          <button type="button" role="tab" aria-selected={tripsTab === 'footprints'} className={tripsTab === 'footprints' ? 'is-active' : ''} onClick={() => { setFootprintCount(footprintStats(loadFootprints()).cityCount); setTripsTab('footprints'); }}>
            我的足迹 {footprintCount > 0 && <small>{footprintCount}</small>}
          </button>
        </div>
        {tripsTab === 'footprints' ? (
          <FootprintsView trips={trips} onNotify={msg => notify(msg)} onCountChange={setFootprintCount} />
        ) : <>
        {tripRecovery.issues.length > 0 && <section className="recovery-notice" aria-label="本机存档恢复">
          <div className="recovery-row"><span>{tripRecovery.issues.length} 条本机存档异常</span><button className="secondary" onClick={() => setRecoveryOpen(true)}>查看存档问题</button></div>
        </section>}
        {travelCount > 0 && <div className="med-library-bar">
          <div className="release-filters library-filters" role="group" aria-label="筛选旅行">{([
            ['all', '全部', travelCount],
            ['upcoming', '待出发', upcomingTripsCount],
            ['drafts', '草稿', draftProjects.length],
            ['past', '已结束', pastTripsCount],
          ] as const).map(([key, label, count]) =>
            <button key={key} aria-pressed={travelFilter === key} onClick={() => setTravelFilter(key)}>
              {label}{count > 0 && <small className="filter-count">{count}</small>}
            </button>)}</div>
          <div className="history-search"><Search size={15}/><input aria-label="搜索旅行" placeholder="搜索城市或旅行" value={search} onChange={event => setSearch(event.target.value)}/></div>
        </div>}
        {travelCount === 0 && !tripRecovery.issues.length && <div className="empty-state"><span><FolderHeart size={35}/></span><h2>还没有旅行</h2><div><button className="primary" onClick={startTrip}>开始规划 <ArrowRight size={16}/></button><button className="secondary" onClick={showDemo}>查看示例</button></div></div>}
        {travelCount > 0 && !travelItems.length && <div className="empty-state"><Search size={28}/><h2>没有匹配的旅行</h2><button className="text-button" onClick={() => { setSearch(''); setTravelFilter('all'); }}>清除筛选</button></div>}
        {pagedTravelItems.length > 0 && <div aria-label="我的旅行列表" className="trip-grid">{pagedTravelItems.map(entry => {
          if (entry.kind === 'draft') {
            return <TripDraftCard
              key={entry.id}
              project={entry.project}
              disabled={projectEditor.switching}
              onOpen={id => void openDraft(() => projectEditor.openProject(id))}
              onDelete={setDeleteDraftTarget}
            />;
          }
          const { trip, life } = entry;
          const project = projectById.get(trip.id);
          const revised = project && (project.hasDraftChanges || project.planSpecVersion !== project.confirmedSpecVersion);
          const prep = preparationBookings(trip);
          const prepTodo = prep.todo.length;
          const hasTrackableBookings = prep.todo.length + prep.done.length > 0;
          return <article className={`history-card is-${life.phase}`} key={trip.id} onClick={() => openTrip(trip)}>
            <div className="history-card-body">
              <div className="history-card-top">
                <span className={`trip-status-pill is-${life.phase}`}>
                  {life.phase === 'ongoing' && <i className="trip-status-dot" aria-hidden />}
                  {life.label}{life.detail ? ` · ${life.detail}` : ''}
                </span>
                <div className="history-card-top-right">
                  <span className="history-card-date">{trip.draft.startDate.slice(5).replace('-', '/')} – {trip.draft.endDate.slice(5).replace('-', '/')} · {trip.plan.days.length} 天</span>
                  <button className="icon-button" title="删除行程" aria-label={`删除 ${trip.plan.title}`} onClick={e => { e.stopPropagation(); setDeleteTarget(trip); }}><Trash2 size={14}/></button>
                </div>
              </div>
              <h3>{trip.plan.title}</h3>
              {trip.plan.summary && <p className="history-card-summary">{trip.plan.summary}</p>}
              <div className="history-card-actions">
                <span className="history-card-meta">{routeLabel(trip.draft)} · {trip.draft.travelers} 人 · {historyBudget(trip)}</span>
                {revised ? (
                  <button className="text-button" onClick={e => { e.stopPropagation(); void openDraft(() => projectEditor.openSavedProject(trip.id, trip.draft)); }}>修改需求</button>
                ) : life.phase !== 'past' && prepTodo > 0 ? (
                  <button type="button" className="trip-prep-pill is-todo" onClick={e => { e.stopPropagation(); openTrip(trip, 'packing'); }}>待预订 {prepTodo} 项</button>
                ) : life.phase !== 'past' && hasTrackableBookings ? (
                  <span className="trip-prep-pill is-ready"><Check size={12} aria-hidden /> 预订就绪</span>
                ) : (
                  <span className="history-card-cta">{life.phase === 'past' ? '回顾行程' : '查看行程'} <ArrowRight size={13} aria-hidden /></span>
                )}
              </div>
            </div>
          </article>;
        })}</div>}
        {totalTravelPages > 1 && (
          <nav className="trips-pagination-bar" aria-label="我的旅行分页">
            <span className="trips-page-summary">
              第 {pageStart + 1}–{Math.min(pageStart + TRIPS_PER_PAGE, travelItems.length)} 项 · 共 {travelItems.length} 段旅行
            </span>
            <div className="trips-page-controls">
              <button
                type="button"
                className="trips-page-btn"
                disabled={safeTravelPage <= 1}
                onClick={() => jumpTravelPage(safeTravelPage - 1)}
              >
                <ChevronLeft size={15} aria-hidden /> 上一页
              </button>
              <div className="trips-page-numbers">
                {pageTokens.map((token, idx) =>
                  token === 'ellipsis' ? (
                    <span key={`e-${idx}`} className="trips-page-ellipsis" aria-hidden="true">…</span>
                  ) : (
                    <button
                      type="button"
                      key={token}
                      className={`trips-page-num ${token === safeTravelPage ? 'is-active' : ''}`}
                      aria-current={token === safeTravelPage ? 'page' : undefined}
                      onClick={() => jumpTravelPage(token)}
                    >
                      {token}
                    </button>
                  )
                )}
              </div>
              <button
                type="button"
                className="trips-page-btn"
                disabled={safeTravelPage >= totalTravelPages}
                onClick={() => jumpTravelPage(safeTravelPage + 1)}
              >
                下一页 <ChevronRight size={15} aria-hidden />
              </button>
            </div>
          </nav>
        )}
        </>}
      </>}
      {page === 'bookings' && <><button className="text-button release-back" onClick={() => setPage('trips')}><ArrowLeft size={16} aria-hidden/> 我的旅行</button><BookingWorkbench trips={trips} currentId={selected?.id} onToggle={toggleBooking} onEditLedger={(trip, key, edit) => changeScoped(trip, { kind: 'ledger', key }, current => editBookingLedger(current, key, edit), JSON.stringify(edit))} onOpen={(trip, hotels) => openTrip(trip, hotels ? 'hotels' : 'bookings')} onNew={startTrip} onError={message => notify(message, true)}/></>}
      </Suspense>
    </main>
    <input className="hidden" ref={importRef} type="file" accept=".json,application/json" onChange={event => importTrip(event.target.files?.[0])}/>
    <Suspense fallback={null}>
    {recoveryOpen && <TripRecoveryDrawer issues={tripRecovery.issues} onClose={() => setRecoveryOpen(false)} onHistory={desktop ? id => { setRecoveryOpen(false); setRecoveryHistory(id); } : undefined} onRevealBackup={tripRecovery.hasUpgradeBackup ? () => void revealTripUpgradeBackup().catch(error => notify(error.message, true)) : undefined}/>}
    {recoveryHistory && <TripVersionHistory tripId={recoveryHistory} onClose={() => { setRecoveryHistory(undefined); setRecoveryOpen(true); }} onExport={snapshot => exportTrip(snapshot, 'backup')}/>}
    {proposal && <AdjustmentProposal run={proposal} current={currentForProposal} busy={proposalBusy} error={proposalError} onConfirm={() => void acceptProposal(proposal)} onDiscard={() => {
      setProposalBusy(true); void discardPlanningRun(proposal).finally(() => setProposalBusy(false));
    }} onRecheck={() => void recheckProposal(proposal)} onClose={() => { if (!proposalBusy) setProposal(undefined); }}/>}
    </Suspense>
    {staleRun && <DetailDrawer title="查看旧需求成果" subtitle={`${routeLabel(staleRun.draft)} · 需求版本 ${staleRun.specVersion}`} onClose={() => setStaleRun(undefined)}>
      <p>{staleSpecMessage}</p>
      {staleRun.result && <><h3>{staleRun.result.plan.title}</h3><p>{staleRun.result.plan.summary}</p><details><summary>查看完整方案与来源</summary><pre className="archived-plan-text">{tripMarkdown(staleRun.result)}</pre></details><button className="secondary" onClick={() => void exportTrip(staleRun.result!, 'backup')}>导出这份成果</button></>}
      {!staleRun.result && <>
        {staleRun.overview && <><h3>{staleRun.overview.title}</h3><p>{staleRun.overview.summary}</p></>}
        {archivedDays.map(day => <details key={day.date}><summary>{day.date} · {day.theme}</summary><ul>{day.items.map((item, index) => <li key={index}>{item.start}–{item.end} {item.title}</li>)}</ul></details>)}
        {(staleRun.research?.sources || []).filter(source => source.state === 'read').map(source => <details key={source.id}><summary>{source.title}</summary><p>{source.content || source.excerpt}</p></details>)}
      </>}
      {staleRun.tripId && <button className="text-button" onClick={() => { const id = staleRun.tripId!; setStaleRun(undefined); void openDraft(() => projectEditor.openProject(id)); }}>打开当前旅行需求</button>}
    </DetailDrawer>}
    {toast && <div className={`toast ${toast.error ? 'error' : ''}`} role={toast.error ? 'alert' : 'status'}>{toast.error ? <span className="toast-alert">!</span> : <Check size={18}/>}<span>{toast.text}</span><button aria-label="关闭提示" className="icon-button" onClick={() => setToast(null)}><X size={16}/></button></div>}
    <AssistantBrowserBar />
    {busy && isExtracting && <div className="modal-backdrop"><section className="progress-modal" role="dialog" aria-modal="true" aria-labelledby="progress-title"><LoaderCircle size={26} className="spin"/><h2 id="progress-title">{progress.text}</h2><p>{progress.detail || '正在读取输入。'}</p><div className="progress-track"><span/></div><span className="progress-note"><LoaderCircle size={13} className="spin"/> 请稍候，可随时停止</span><button className="secondary" onClick={() => { controller.current?.abort(); controller.current = null; setBusy(false); notify('已停止规划，当前草稿与原行程已保留'); }}>停止本次规划</button></section></div>}
    {deleteTarget && <div className="modal-backdrop"><section className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="delete-title"><Trash2 size={28}/><h2 id="delete-title">删除这段旅行？</h2><p>“{deleteTarget.plan.title}”及其预订记录将从本机移除。你可以先导出备份。</p><div><button className="secondary" disabled={deleting} onClick={() => setDeleteTarget(null)}>保留行程</button><button className="danger" disabled={deleting} onClick={remove}>{deleting ? '正在删除…' : '删除行程'}</button></div></section></div>}
    {deleteDraftTarget && <div className="modal-backdrop"><section className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="delete-draft-title"><Trash2 size={28}/><h2 id="delete-draft-title">删除旅行草稿？</h2><p>“{deleteDraftTarget.draft.destination || '未命名旅行'}”的草稿、需求版本和关联任务将从本机移除。</p><div><button className="secondary" disabled={deleting} onClick={() => setDeleteDraftTarget(null)}>保留草稿</button><button className="danger" disabled={deleting} onClick={removeDraft}>{deleting ? '正在删除…' : '删除草稿'}</button></div></section></div>}
  </div>}
  </>;
}
