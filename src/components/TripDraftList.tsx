import { ArrowRight, Trash2 } from 'lucide-react';
import type { TripProject } from '../core/trip-project';
import { routeLabel } from '../core/trip-route';

type CardProps = {
  project: TripProject;
  onOpen: (id: string) => void;
  onDelete: (project: TripProject) => void;
  disabled?: boolean;
};

export function TripDraftCard({ project, onOpen, onDelete, disabled }: CardProps) {
  const { draft } = project;
  const route = routeLabel(draft);
  const title = draft.destination || '未命名旅行';
  const dates = [draft.startDate, draft.endDate]
    .filter(Boolean)
    .filter((date, index, values) => values.indexOf(date) === index)
    .map(d => d.slice(5).replace('-', '/'))
    .join(' – ');
  return (
    <article className="history-card is-draft" onClick={() => !disabled && onOpen(project.id)}>
      <div className="history-card-body">
        <div className="history-card-top">
          <span className="trip-status-pill is-draft">草稿</span>
          <div className="history-card-top-right">
            <span className="history-card-date">{dates || '日期待定'}</span>
            <button
              type="button"
              className="icon-button"
              title="删除旅行草稿"
              aria-label={`删除 ${title} 的草稿`}
              disabled={disabled}
              onClick={e => { e.stopPropagation(); onDelete(project); }}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
        <h3>{title}</h3>
        <p className="history-card-summary">{route || '路线待定'}{draft.travelers > 0 ? ` · ${draft.travelers} 人` : ''}</p>
        <div className="history-card-actions">
          <span className="history-card-meta">尚未生成完整行程</span>
          <span className="history-card-cta">继续规划 <ArrowRight size={13} aria-hidden /></span>
        </div>
      </div>
    </article>
  );
}

type Props = {
  projects: TripProject[];
  onOpen: (id: string) => void;
  onDelete: (project: TripProject) => void;
  disabled?: boolean;
};

export default function TripDraftList({ projects, onOpen, onDelete, disabled }: Props) {
  if (!projects.length) return null;
  return (
    <section aria-label="旅行草稿" className="trip-grid">
      {projects.map(project => (
        <TripDraftCard key={project.id} project={project} onOpen={onOpen} onDelete={onDelete} disabled={disabled} />
      ))}
    </section>
  );
}
