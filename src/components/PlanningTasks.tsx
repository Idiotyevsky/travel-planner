import { ArrowRight, ListChecks } from 'lucide-react';
import type { PlanningRunSummary } from '../core/planning-run-summary';
import type { TripProject } from '../core/trip-project';
import { routeLabel } from '../core/trip-route';
import type { PlanningJob } from '../platform/planning-jobs';
import type { SavedTrip } from '../core/types';
import { runningJob } from '../platform/planning-jobs';
import { useState } from 'react';
import DetailDrawer from './DetailDrawer';

const auxiliaryNames = { map: '地图', media: '图片', weather: '天气' };
const jobLabels = { queued: '排队中', running: '进行中', done: '已完成', failed: '已中断', stopped: '已停止' };

export default function PlanningTasks({ summaries, jobs, projects, trips, activeId, activeTitle, onProgress, onOpenActiveJob, onOpenRun, onRemoveRun, onStop, onOpenTrip, onHome }: {
  summaries: PlanningRunSummary[];
  jobs: PlanningJob[];
  projects: TripProject[];
  trips: SavedTrip[];
  activeId?: string;
  activeTitle?: string;
  onProgress: () => void;
  onOpenActiveJob: (id: string) => void;
  onOpenRun: (summary: PlanningRunSummary) => void;
  onRemoveRun: (summary: PlanningRunSummary) => void;
  onStop: (id: string) => void;
  onOpenTrip: (trip: SavedTrip) => void;
  onHome: () => void;
}) {
  const [filter, setFilter] = useState<'all' | 'active' | 'followup' | 'done'>('all');
  const [confirmation, setConfirmation] = useState<{ id: string; title: string; run?: PlanningRunSummary }>();
  const ids = [...new Set([...summaries.map(run => run.id), ...jobs.map(job => job.id), ...(activeId ? [activeId] : [])])];
  const rows = ids.map(id => {
    const run = summaries.find(value => value.id === id);
    const job = jobs.find(value => value.id === id);
    const tripId = run?.tripId || job?.tripId;
    const trip = trips.find(value => value.id === tripId);
    const project = projects.find(value => value.id === tripId);
    const active = id === activeId || !!job && runningJob(job);
    const stale = run?.specVersion != null && project && run.specVersion !== project.confirmedSpecVersion;
    const staleReceipt = !!(stale && run?.hasSubmission && run.review === 'approved');
    const state = active ? job?.status === 'queued' ? '排队中' : '进行中'
      : stale ? staleReceipt ? '待确认保存' : '需求已更新'
      : run?.review === 'pending' ? '调整待确认'
      : run?.hasSubmission ? '待保存'
      : run?.rejected ? '未采用'
      : run?.auxiliary ? '可继续查询'
      : run ? '可继续规划' : job ? jobLabels[job.status] : '已中断';
    const action = active ? '查看进度'
      : stale ? staleReceipt ? '确认保存' : '查看旧结果'
      : run?.review === 'pending' ? '查看调整'
      : run?.hasSubmission ? '重新保存'
      : run?.rejected ? '查看详情'
      : run?.auxiliary ? '继续查询'
      : run ? '继续规划' : trip && job?.status === 'done' ? '查看行程' : undefined;
    const category = active ? 'active' : run || job?.status === 'failed' || job?.status === 'stopped' ? 'followup' : 'done';
    const destination = run ? routeLabel(run.draft) : undefined;
    const title = trip?.plan.title || destination || project?.draft.destination || (id === activeId ? activeTitle : '') || '旅行任务';
    const counts = run && [run.readyDayCount > 0 && `已生成 ${run.readyDayCount} 天行程`, run.readSourceCount > 0 && `已查 ${run.readSourceCount} 份资料`].filter(Boolean).join(' · ');
    const detail = job?.error || counts;
    return { id, run, job, trip, active, state, action, category, title, detail };
  }).sort((left, right) => Number(right.active) - Number(left.active) || (right.job?.updatedAt || 0) - (left.job?.updatedAt || 0));
  const visible = rows.filter(row => filter === 'all' || row.category === filter);
  return <section className="task-page">
    <header className="release-page-heading"><h1>任务</h1></header>
    {rows.length > 0 && <div className="release-filters" role="group" aria-label="筛选任务">
      {([['all', '全部'], ['active', '进行中'], ['followup', '待处理'], ['done', '已完成']] as const).map(([value, label]) =>
        <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
    </div>}
    {!visible.length && <div className="release-empty"><ListChecks aria-hidden size={28}/><h2>{rows.length ? '这里还没有任务' : '还没有任务'}</h2>
      {rows.length ? <button className="text-button" onClick={() => setFilter('all')}>查看全部</button>
        : <button className="secondary" onClick={onHome}>返回首页</button>}
    </div>}
    {visible.length > 0 && <ul className="release-task-list">
      {visible.map(({ id, run, job, trip, active, state, action, category, title, detail }) => <li key={id}>
        <div>
          <h2>{title}</h2>
          <p><span className={`release-task-state state-${category}`}>{state}</span>{run?.auxiliary && ` · ${auxiliaryNames[run.auxiliary]}`}</p>
          {detail && <p>{detail}</p>}
        </div>
        <div className="release-task-actions">
          {action && <button className="secondary" onClick={() => {
            if (id === activeId) onProgress();
            else if (job && runningJob(job)) onOpenActiveJob(id);
            else if (run) onOpenRun(run);
            else if (trip) onOpenTrip(trip);
          }}>{action}<ArrowRight size={15} aria-hidden/></button>}
          {job && runningJob(job) && id !== activeId && <button className="text-button" onClick={() => setConfirmation({ id, title })}>停止任务</button>}
          {run && !active && run.review !== 'pending' && <button className="text-button" onClick={() => setConfirmation({ id, title, run })}>移除记录</button>}
        </div>
      </li>)}
    </ul>}
    {confirmation && <DetailDrawer title={confirmation.run ? '移除这条记录？' : '停止任务？'} subtitle={confirmation.title} onClose={() => setConfirmation(undefined)}>
      <p>{confirmation.run ? '移除后将无法继续这次中断的任务，已保存的行程不受影响。' : '已保存的行程仍可查看。'}</p>
      <div className="drawer-actions">
        <button className="secondary" onClick={() => setConfirmation(undefined)}>取消</button>
        <button className="danger" onClick={() => {
          setConfirmation(undefined);
          if (confirmation.run) onRemoveRun(confirmation.run);
          else onStop(confirmation.id);
        }}>{confirmation.run ? '移除记录' : '停止任务'}</button>
      </div>
    </DetailDrawer>}
  </section>;
}
