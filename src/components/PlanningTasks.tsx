import { useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  CloudSun,
  Compass,
  Image as ImageIcon,
  LoaderCircle,
  MapPin,
  Plus,
  SlidersHorizontal,
  Square,
  Trash2,
} from 'lucide-react';
import type { PlanningRunSummary } from '../core/planning-run-summary';
import type { TripProject } from '../core/trip-project';
import { routeLabel } from '../core/trip-route';
import type { PlanningJob } from '../platform/planning-jobs';
import { runningJob } from '../platform/planning-jobs';
import type { Progress, SavedTrip } from '../core/types';
import DetailDrawer from './DetailDrawer';
import SectionMasthead from './SectionMasthead';
import './planning-tasks.css';

const auxiliaryMeta = {
  map: { label: '地图路线', Icon: MapPin },
  media: { label: '景点图片', Icon: ImageIcon },
  weather: { label: '出行天气', Icon: CloudSun },
} as const;

const jobLabels: Record<PlanningJob['status'], string> = {
  queued: '排队中',
  running: '进行中',
  done: '已完成',
  failed: '已中断',
  stopped: '已停止',
};

function formatTaskTime(ms?: number) {
  if (!ms || !Number.isFinite(ms)) return '';
  const now = Date.now();
  const diff = now - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  const date = new Date(ms);
  const today = new Date(now);
  const hhmm = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (date.toDateString() === today.toDateString()) return `今天 ${hhmm}`;
  const yesterday = new Date(now - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hhmm}`;
  if (date.getFullYear() === today.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

type TaskRow = {
  id: string;
  run?: PlanningRunSummary;
  job?: PlanningJob;
  trip?: SavedTrip;
  active: boolean;
  isAux: boolean;
  kindLabel: string;
  KindIcon: typeof Compass;
  state: string;
  tone: 'live' | 'attention' | 'resume' | 'muted' | 'done';
  action?: string;
  category: 'active' | 'followup' | 'done';
  title: string;
  subtitle?: string;
  detail?: string;
  isError: boolean;
  updatedAt?: number;
  removable: boolean;
};

export default function PlanningTasks({
  summaries,
  jobs,
  projects,
  trips,
  activeId,
  activeTitle,
  activeProgress,
  onProgress,
  onOpenActiveJob,
  onOpenRun,
  onDeleteTask,
  onDeleteTasks,
  onStop,
  onStopActive,
  onOpenTrip,
  onNewTrip,
  onTrips,
}: {
  summaries: PlanningRunSummary[];
  jobs: PlanningJob[];
  projects: TripProject[];
  trips: SavedTrip[];
  activeId?: string;
  activeTitle?: string;
  activeProgress?: Progress;
  onProgress: () => void;
  onOpenActiveJob: (id: string) => void;
  onOpenRun: (summary: PlanningRunSummary) => void;
  onDeleteTask: (id: string, run?: PlanningRunSummary) => void;
  onDeleteTasks?: (items: { id: string; run?: PlanningRunSummary }[]) => Promise<void>;
  onStop: (id: string) => void;
  onStopActive?: () => void;
  onOpenTrip: (trip: SavedTrip) => void;
  onNewTrip: () => void;
  onTrips: () => void;
}) {
  const [filter, setFilter] = useState<'all' | 'active' | 'followup' | 'done'>('all');
  const [confirmation, setConfirmation] = useState<
    | { kind: 'stop'; id: string; title: string; isForeground: boolean }
    | { kind: 'delete'; id: string; title: string; run?: PlanningRunSummary }
    | { kind: 'clear'; items: { id: string; run?: PlanningRunSummary }[] }
  >();
  const [clearing, setClearing] = useState(false);

  const ids = [...new Set([...summaries.map(run => run.id), ...jobs.map(job => job.id), ...(activeId ? [activeId] : [])])];

  const allRows: TaskRow[] = ids
    .map((id): TaskRow => {
      const run = summaries.find(value => value.id === id);
      const job = jobs.find(value => value.id === id);
      const tripId = run?.tripId || job?.tripId;
      const trip = trips.find(value => value.id === tripId);
      const project = projects.find(value => value.id === tripId);
      const active = id === activeId || (!!job && runningJob(job));
      const isAux = Boolean(run?.auxiliary);
      const stale = run?.specVersion != null && project && run.specVersion !== project.confirmedSpecVersion;
      const staleReceipt = !!(stale && run?.hasSubmission && run.review === 'approved');

      const state = active
        ? job?.status === 'queued'
          ? '排队中'
          : '正在规划'
        : stale
          ? staleReceipt
            ? '等待保存'
            : '需求有变动'
          : run?.review === 'pending'
            ? '调整待确认'
            : run?.hasSubmission
              ? '等待保存'
              : run?.rejected
                ? '已保留原方案'
                : run?.auxiliary
                  ? '可继续补查'
                  : run
                    ? '可继续规划'
                    : job
                      ? jobLabels[job.status]
                      : '已中断';

      const tone: TaskRow['tone'] = active
        ? 'live'
        : run?.review === 'pending' || run?.hasSubmission || staleReceipt
          ? 'attention'
          : run && !run.rejected && !stale
            ? 'resume'
            : !run && job?.status === 'done'
              ? 'done'
              : 'muted';

      const action = active
        ? '进入实时现场'
        : stale
          ? staleReceipt
            ? '立即保存'
            : '查看旧成果'
          : run?.review === 'pending'
            ? '查看调整'
            : run?.hasSubmission
              ? '重新保存'
              : run?.rejected
                ? '查看详情'
                : run?.auxiliary
                  ? '继续补查'
                  : run
                    ? '继续规划'
                    : trip && job?.status === 'done'
                      ? '查看行程'
                      : undefined;

      const category: TaskRow['category'] = active
        ? 'active'
        : run || job?.status === 'failed' || job?.status === 'stopped'
          ? 'followup'
          : 'done';

      const destination = run ? routeLabel(run.draft) : undefined;
      const title =
        trip?.plan.title ||
        destination ||
        project?.draft.destination ||
        (id === activeId ? activeTitle : '') ||
        '旅行规划';

      const subtitle =
        trip && destination && trip.plan.title !== destination
          ? destination
          : trip
            ? `${trip.draft.startDate.slice(5).replace('-', '/')} – ${trip.draft.endDate.slice(5).replace('-', '/')} · ${trip.plan.days.length} 天`
            : undefined;

      const auxInfo = run?.auxiliary ? auxiliaryMeta[run.auxiliary] : undefined;
      const kindLabel = auxInfo
        ? auxInfo.label
        : run?.review === 'pending' || run?.rejected
          ? '行程调整'
          : '行程规划';
      const KindIcon = auxInfo
        ? auxInfo.Icon
        : run?.review === 'pending' || run?.rejected
          ? SlidersHorizontal
          : Compass;

      const counts =
        run &&
        [
          run.readyDayCount > 0 && `已生成 ${run.readyDayCount} 天行程`,
          run.readSourceCount > 0 && `已查 ${run.readSourceCount} 份资料`,
        ]
          .filter(Boolean)
          .join(' · ');

      const liveText =
        id === activeId && activeProgress
          ? [activeProgress.text, activeProgress.detail].filter(Boolean).join(' · ')
          : undefined;

      const detail = active ? liveText || counts || '正在后台准备资料与路线…' : job?.error || counts || undefined;
      const removable = !active;

      return {
        id,
        run,
        job,
        trip,
        active,
        isAux,
        kindLabel,
        KindIcon,
        state,
        tone,
        action,
        category,
        title,
        subtitle,
        detail,
        isError: Boolean(!active && job?.error),
        updatedAt: job?.updatedAt,
        removable,
      };
    })
    .sort((left, right) => {
      const rank = (r: TaskRow) =>
        r.active ? 0 : r.tone === 'attention' ? 1 : r.category === 'followup' ? 2 : 3;
      const diff = rank(left) - rank(right);
      if (diff !== 0) return diff;
      return (right.updatedAt || 0) - (left.updatedAt || 0);
    });

  // Main workspace focuses on real planning/adjustment tasks; idle background aux tasks fold quietly below.
  const primaryRows = allRows.filter(row => row.active || !row.isAux);
  const idleAuxRows = allRows.filter(row => !row.active && row.isAux);

  const activeCount = primaryRows.filter(r => r.category === 'active').length;
  const followupCount = primaryRows.filter(r => r.category === 'followup').length;
  const doneCount = primaryRows.filter(r => r.category === 'done').length;

  const visible = primaryRows.filter(row => filter === 'all' || row.category === filter);
  const liveRows = visible.filter(row => row.category === 'active');
  const followupRows = visible.filter(row => row.category === 'followup');
  const doneRows = visible.filter(row => row.category === 'done');

  const clearableItems = allRows
    .filter(row => row.removable)
    .map(row => ({ id: row.id, run: row.run }));

  const openRow = (row: TaskRow) => {
    if (row.id === activeId) onProgress();
    else if (row.job && runningJob(row.job)) onOpenActiveJob(row.id);
    else if (row.run) onOpenRun(row.run);
    else if (row.trip) onOpenTrip(row.trip);
  };

  return (
    <section className="tp-page" aria-label="规划任务">
      <SectionMasthead title="任务">
        {clearableItems.length > 0 && onDeleteTasks && (
          <button
            type="button"
            className="secondary"
            onClick={() => setConfirmation({ kind: 'clear', items: clearableItems })}
          >
            <Trash2 size={14} aria-hidden /> 清空记录 ({clearableItems.length})
          </button>
        )}
        <button type="button" className="primary" onClick={onNewTrip}>
          <Plus size={16} aria-hidden /> 规划新旅行
        </button>
      </SectionMasthead>

      {primaryRows.length > 0 && (
        <div className="tp-bar">
          <div className="release-filters" role="group" aria-label="筛选任务">
            {(
              [
                ['all', '全部', primaryRows.length],
                ['active', '进行中', activeCount],
                ['followup', '待处理', followupCount],
                ['done', '已完成', doneCount],
              ] as const
            ).map(([value, label, count]) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {label}
                {count > 0 && <small className="filter-count">{count}</small>}
              </button>
            ))}
          </div>
        </div>
      )}

      {!visible.length && (
        <div className="tp-empty">
          <span className="tp-empty-icon" aria-hidden>
            <Compass size={26} />
          </span>
          <h2>{primaryRows.length ? '当前分类下没有任务' : '暂时没有进行中的任务'}</h2>
          <p>
            {primaryRows.length
              ? '可以切换筛选查看其他状态的规划与调整记录。'
              : '当你发起新的行程规划、路线调整或酒店比价时，进度和可续跑记录都会汇总在这里。'}
          </p>
          <div className="tp-empty-actions">
            {primaryRows.length ? (
              <button type="button" className="secondary" onClick={() => setFilter('all')}>
                查看全部任务
              </button>
            ) : (
              <>
                <button type="button" className="primary" onClick={onNewTrip}>
                  开始规划新旅行 <ArrowRight size={15} aria-hidden />
                </button>
                <button type="button" className="secondary" onClick={onTrips}>
                  去我的旅行
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {liveRows.length > 0 && (
        <section className="tp-section" aria-label="正在进行的任务">
          {filter === 'all' && (
            <div className="tp-section-head">
              <h2>正在进行 · {liveRows.length}</h2>
            </div>
          )}
          <div className="tp-live-stack">
            {liveRows.map(row => {
              const Icon = row.KindIcon;
              const canStop =
                (row.id === activeId && Boolean(onStopActive)) ||
                (Boolean(row.job) && runningJob(row.job!) && row.id !== activeId);
              return (
                <article
                  key={row.id}
                  className="tp-live-card"
                  onClick={() => openRow(row)}
                >
                  <div className="tp-live-main">
                    <div className="tp-live-kicker">
                      <span className="tp-live-pill">
                        <i className="tp-live-dot" aria-hidden />
                        {row.state}
                      </span>
                      <span className="tp-kind-tag">
                        <Icon size={13} aria-hidden />
                        {row.kindLabel}
                      </span>
                    </div>
                    <h3>{row.title}</h3>
                    {row.detail && (
                      <p className="tp-live-progress">
                        <LoaderCircle size={13} className="spin" style={{ verticalAlign: '-2px', marginRight: 6 }} aria-hidden />
                        {row.detail}
                      </p>
                    )}
                  </div>
                  <div className="tp-live-actions" onClick={e => e.stopPropagation()}>
                    <button type="button" className="primary" onClick={() => openRow(row)}>
                      {row.action || '进入实时现场'} <ArrowRight size={15} aria-hidden />
                    </button>
                    {canStop && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          setConfirmation({
                            kind: 'stop',
                            id: row.id,
                            title: row.title,
                            isForeground: row.id === activeId,
                          })
                        }
                      >
                        <Square size={12} aria-hidden /> 停止
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {followupRows.length > 0 && (
        <section className="tp-section" aria-label="需要处理的任务">
          {filter === 'all' && (
            <div className="tp-section-head">
              <h2>需要处理 · {followupRows.length}</h2>
            </div>
          )}
          <div className="tp-followup-grid">
            {followupRows.map(row => {
              const Icon = row.KindIcon;
              const timeLabel = formatTaskTime(row.updatedAt);
              return (
                <article
                  key={row.id}
                  className={`tp-card ${row.tone === 'attention' ? 'is-attention' : ''}`}
                  onClick={() => row.action && openRow(row)}
                >
                  <div className="tp-card-top">
                    <div className="tp-card-badges">
                      <span className={`tp-status-pill is-${row.tone === 'attention' ? 'attention' : row.tone === 'resume' ? 'resume' : 'muted'}`}>
                        {row.state}
                      </span>
                      <span className="tp-kind-tag">
                        <Icon size={12} aria-hidden />
                        {row.kindLabel}
                      </span>
                    </div>
                    <div className="tp-card-top-right">
                      {timeLabel && <span className="tp-time">{timeLabel}</span>}
                      {row.removable && (
                        <button
                          type="button"
                          className="icon-button tp-delete-btn"
                          title="删除记录"
                          aria-label={`删除 ${row.title} 的记录`}
                          onClick={e => {
                            e.stopPropagation();
                            setConfirmation({ kind: 'delete', id: row.id, title: row.title, run: row.run });
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                  <h3>{row.title}</h3>
                  {row.detail && (
                    <p className={`tp-card-detail ${row.isError ? 'is-error' : ''}`}>{row.detail}</p>
                  )}
                  <div className="tp-card-foot">
                    <span className="tp-card-meta">{row.subtitle || '已留存进度，随时可继续'}</span>
                    {row.action && (
                      <span className="tp-card-cta">
                        {row.action} <ArrowRight size={13} aria-hidden />
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {doneRows.length > 0 && (
        <section className="tp-section" aria-label="近期完成">
          {filter === 'all' && (
            <div className="tp-section-head">
              <h2>近期完成 · {doneRows.length}</h2>
            </div>
          )}
          <div className="tp-archive-card">
            {doneRows.map(row => {
              const timeLabel = formatTaskTime(row.updatedAt);
              const clickable = Boolean(row.trip);
              return (
                <div
                  key={row.id}
                  className={`tp-archive-row ${clickable ? 'is-clickable' : ''}`}
                  onClick={() => clickable && openRow(row)}
                >
                  <div className="tp-archive-left">
                    <span className="tp-archive-icon" aria-hidden>
                      <Check size={14} />
                    </span>
                    <div className="tp-archive-text">
                      <strong>{row.title}</strong>
                      <span>{[row.kindLabel, row.subtitle || row.detail].filter(Boolean).join(' · ')}</span>
                    </div>
                  </div>
                  <div className="tp-archive-right">
                    {timeLabel && <span className="tp-time">{timeLabel}</span>}
                    {clickable && (
                      <span className="tp-card-cta">
                        查看行程 <ArrowRight size={13} aria-hidden />
                      </span>
                    )}
                    {row.removable && (
                      <button
                        type="button"
                        className="icon-button tp-delete-btn"
                        title="删除记录"
                        aria-label={`删除 ${row.title} 的任务记录`}
                        onClick={e => {
                          e.stopPropagation();
                          setConfirmation({ kind: 'delete', id: row.id, title: row.title, run: row.run });
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {idleAuxRows.length > 0 && filter !== 'active' && (
        <details className="tp-aux-fold">
          <summary>
            <span>后台辅助记录（地图、图片与天气补查）· {idleAuxRows.length} 条</span>
            <ChevronDown size={14} aria-hidden />
          </summary>
          {idleAuxRows.map(row => {
            const Icon = row.KindIcon;
            return (
              <div className="tp-aux-row" key={row.id}>
                <div className="tp-aux-row-main">
                  <Icon size={13} aria-hidden />
                  <strong>{row.title}</strong>
                  <span>· {row.kindLabel} · {row.state}</span>
                </div>
                <div className="tp-aux-row-actions">
                  {row.action && (
                    <button type="button" className="text-button" onClick={() => openRow(row)}>
                      {row.action}
                    </button>
                  )}
                  {row.removable && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setConfirmation({ kind: 'delete', id: row.id, title: row.title, run: row.run })}
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </details>
      )}

      {confirmation && (
        <DetailDrawer
          title={
            confirmation.kind === 'stop'
              ? '停止当前任务？'
              : confirmation.kind === 'clear'
                ? `清空 ${confirmation.items.length} 条任务记录？`
                : '删除这条任务记录？'
          }
          subtitle={confirmation.kind === 'clear' ? '已保存的行程不受影响' : confirmation.title}
          onClose={() => !clearing && setConfirmation(undefined)}
        >
          <p>
            {confirmation.kind === 'stop'
              ? '停止后可保留已生成的阶段进度，已保存的行程不受影响。'
              : confirmation.kind === 'clear'
                ? '将清除所有非运行中的任务记录，已保存的行程与草稿都会完整保留。'
                : '删除后该任务记录将从列表中移除，已保存的行程与草稿不受影响。'}
          </p>
          <div className="drawer-actions">
            <button type="button" className="secondary" disabled={clearing} onClick={() => setConfirmation(undefined)}>
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={clearing}
              onClick={async () => {
                if (confirmation.kind === 'clear' && onDeleteTasks) {
                  setClearing(true);
                  try {
                    await onDeleteTasks(confirmation.items);
                    setConfirmation(undefined);
                  } finally {
                    setClearing(false);
                  }
                  return;
                }
                const current = confirmation;
                setConfirmation(undefined);
                if (current.kind === 'delete') onDeleteTask(current.id, current.run);
                else if (current.kind === 'stop') {
                  if (current.isForeground && onStopActive) onStopActive();
                  else onStop(current.id);
                }
              }}
            >
              {clearing
                ? '正在清理…'
                : confirmation.kind === 'stop'
                  ? '停止任务'
                  : confirmation.kind === 'clear'
                    ? '全部清空'
                    : '删除记录'}
            </button>
          </div>
        </DetailDrawer>
      )}
    </section>
  );
}
