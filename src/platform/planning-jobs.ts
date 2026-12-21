import { listen } from '@tauri-apps/api/event';
import type { PlanningRun } from '../core/planning-run';
import type { Progress } from '../core/types';
import { bridge, type PlanningLease } from './bridge';

export type PlanningJob = {
  id: string;
  tripId: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped';
  updatedAt: number;
  error?: string;
};
export const runningJob = (job: PlanningJob) => job.status === 'queued' || job.status === 'running';
export type ClaimedJob = { run: PlanningRun; generation: number; baseUpdatedAt: string | null };
export type PlanningEvent = {
  seq: number;
  kind: 'queued' | 'claimed' | 'stopped' | 'finished' | 'checkpoint' | 'trip_committed' | 'trip_deleted' | 'run_removed';
  runId: string | null;
  tripId: string | null;
  generation: number | null;
  revision: number | null;
  status: string | null;
  recordedAt: number;
};
type EventPage = { events: PlanningEvent[]; nextSeq: number; latestSeq: number; hasMore: boolean; resetRequired: boolean };
export const enqueuePlanningJob = (run: PlanningRun, expectedRevision: number | null, baseUpdatedAt: string | null) => bridge<void>('enqueue_planning_job', { run, expectedRevision, baseUpdatedAt });
export const claimPlanningJob = () => bridge<ClaimedJob | null>('claim_planning_job');
export const renewPlanningJob = (lease: PlanningLease) => bridge<void>('renew_planning_job', { lease });
export const finishPlanningJob = (lease: PlanningLease, status: 'done' | 'failed', error?: string) => bridge<void>('finish_planning_job', { lease, status, error });
export const stopPlanningJob = (id: string) => bridge<void>('stop_planning_job', { id });
export const deletePlanningJob = (id: string) => bridge<void>('delete_planning_job', { id });
export const listPlanningJobs = () => bridge<PlanningJob[]>('list_planning_jobs');
export const readPlanningEvents = (afterSeq?: number) => bridge<EventPage>('list_planning_events', { afterSeq, limit: 100 });
export const publishPlanningProgress = (lease: PlanningLease, progress: Progress) => bridge<void>('publish_planning_progress', { lease, progress });
export const reportWorkerError = (message: string) => bridge<void>('report_worker_error', { message });
export const listenPlanningJobs = (changed: () => void) => listen('planning-jobs-changed', changed);
export const listenPlanningProgress = (receive: (value: { id: string; progress: Progress }) => void) => listen<{ id: string; progress: Progress }>('planning-job-progress', event => receive(event.payload));
export const listenWorkerError = (receive: (message: string) => void) => listen<{ error: string }>('planning-worker-error', event => receive(event.payload.error));
