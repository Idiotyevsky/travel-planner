import { isDeepStrictEqual } from 'node:util';
import type { PlanningRun } from '../src/core/planning-run';
import { staleSpecMessage, type TripProject, type TripSpecVersion } from '../src/core/trip-project';
import { draftSchema, type TripDraft } from '../src/core/types';
import { draftErrors } from '../src/core/validation';

export type PreviewTripProject = Pick<TripProject, 'id' | 'revision' | 'createdAt' | 'updatedAt' | 'draft'> & {
  specs: TripSpecVersion[];
  planSpecs: { planRevision: number; specVersion: number }[];
};

export class TripProjectError extends Error {
  constructor(readonly code: 'trip_project_conflict' | 'trip_project_deleted' | 'trip_project_invalid' | 'trip_spec_stale' | 'trip_spec_invalid', message: string) { super(message); }
}

export function previewProjectView(project: PreviewTripProject, planRevision: number | null): TripProject {
  const { specs, planSpecs, ...record } = project;
  const confirmed = specs.at(-1);
  return {
    ...record, planRevision,
    confirmedSpecVersion: confirmed?.version ?? null,
    planSpecVersion: planRevision ? planSpecs.find(version => version.planRevision === planRevision)?.specVersion ?? null : null,
    hasDraftChanges: !confirmed || !sameRequirement(confirmed.draft, record.draft),
  };
}

export function sameRequirement(a: unknown, b: unknown) {
  const left = draftSchema.safeParse(a), right = draftSchema.safeParse(b);
  return left.success && right.success && isDeepStrictEqual(left.data, right.data);
}

function touch(project: PreviewTripProject) {
  project.updatedAt = new Date(Math.max(Date.now(), Date.parse(project.updatedAt) + 1)).toISOString();
  project.revision++;
}

export function createPreviewProject(id: string, draft: TripDraft, legacy?: Record<string, unknown>, planRevision?: number): PreviewTripProject {
  const now = new Date().toISOString();
  const prior = draftSchema.safeParse(legacy?.draft);
  const project: PreviewTripProject = { id, revision: 1, createdAt: now, updatedAt: now, draft: prior.success ? prior.data : draft, specs: [], planSpecs: [] };
  if (prior.success && planRevision && !draftErrors(prior.data).length) {
    const createdAt = typeof legacy?.updatedAt === 'string' && Number.isFinite(Date.parse(legacy.updatedAt)) ? new Date(legacy.updatedAt).toISOString() : now;
    project.specs.push({ tripId: id, version: 1, createdAt, draft: prior.data });
    previewBindPlan(project, planRevision, 1);
  }
  return project;
}

export function projectRevision(project: PreviewTripProject, expected: number) {
  if (project.revision !== expected) throw new TripProjectError('trip_project_conflict', '这份旅行草稿已在其他窗口更新。当前输入保留，请另存或打开最新草稿。');
}

export function editPreviewProject(project: PreviewTripProject, expected: number, draft: TripDraft) {
  if (isDeepStrictEqual(project.draft, draft) && (project.revision === expected || project.revision === expected + 1)) return false;
  projectRevision(project, expected);
  project.draft = draft;
  touch(project);
  return true;
}

export function confirmPreviewProject(project: PreviewTripProject, expected: number) {
  const confirmed = project.specs.at(-1);
  if (confirmed && sameRequirement(confirmed.draft, project.draft) && (project.revision === expected || project.revision === expected + 1)) return false;
  projectRevision(project, expected);
  const validated = draftSchema.safeParse(project.draft);
  const error = validated.success ? draftErrors(validated.data)[0] : '请先核对旅行日期、人数、房间数和预算。';
  if (!validated.success || error) throw new TripProjectError('trip_project_invalid', error || '旅行需求未通过确认。');
  touch(project);
  project.specs.push({ tripId: project.id, version: (confirmed?.version || 0) + 1, createdAt: project.updatedAt, draft: validated.data });
  return true;
}

export function assertPreviewRunSpec(project: PreviewTripProject | undefined, planRevision: number | null, tripId: string, run: PlanningRun, requireCurrent: boolean) {
  const current = project?.specs.at(-1);
  if (run.specVersion === undefined) {
    if (current && requireCurrent && !(run.previous?.id === tripId && previewProjectView(project!, planRevision).planSpecVersion === current.version && sameRequirement(run.draft, current.draft))) throw new TripProjectError('trip_spec_stale', staleSpecMessage);
    return;
  }
  const spec = project?.specs.find(value => value.version === run.specVersion);
  if (!spec || run.tripId !== tripId || !sameRequirement(run.draft, spec.draft)) throw new TripProjectError('trip_spec_invalid', '规划任务与已确认的旅行需求版本不一致。');
  if (requireCurrent && current?.version !== spec.version) throw new TripProjectError('trip_spec_stale', staleSpecMessage);
  const base = run.confirmedBase;
  if (!base) return;
  const original = project?.specs.find(value => value.version === base.specVersion);
  if (!original || original.version >= spec.version || run.previous?.id !== tripId || !sameRequirement(run.previous.draft, original.draft) ||
      !project?.planSpecs.some(value => value.planRevision === base.planRevision && value.specVersion === base.specVersion)) {
    throw new TripProjectError('trip_spec_invalid', '规划任务与其原方案版本不一致。');
  }
  if (requireCurrent && run.revision === 1 && planRevision !== base.planRevision) throw new TripProjectError('trip_spec_stale', '原方案已有更新，请从当前版本重新发起。');
}

export function previewPlanningSpec(project: PreviewTripProject | undefined, planRevision: number | null, tripId: string, run: PlanningRun) {
  assertPreviewRunSpec(project, planRevision, tripId, run, true);
  if (!project || run.specVersion === undefined) {
    if (project && (planRevision === null || !sameRequirement(run.draft, run.result?.draft))) throw new TripProjectError('trip_spec_stale', staleSpecMessage);
    return undefined;
  }
  if (sameRequirement(run.draft, run.result?.draft)) return run.specVersion;
  const proposed = run.result?.draft;
  if (!proposed || run.submission?.review !== 'approved' || !sameRequirement(run.adjustment?.draft, proposed) || draftErrors(proposed).length) {
    throw new TripProjectError('trip_spec_invalid', '方案的需求与已确认版本不一致，请核对调整草案。');
  }
  if (sameRequirement(project.draft, run.draft)) project.draft = proposed;
  touch(project);
  const version = run.specVersion + 1;
  project.specs.push({ tripId, version, createdAt: project.updatedAt, draft: proposed });
  return version;
}

export function previewBindPlan(project: PreviewTripProject | undefined, revision: number, explicit?: number) {
  if (!project) return;
  const previous = project.planSpecs.at(-1)?.specVersion;
  const specVersion = explicit ?? previous;
  if (specVersion !== undefined) project.planSpecs.push({ planRevision: revision, specVersion });
}
