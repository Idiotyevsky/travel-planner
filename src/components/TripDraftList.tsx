import { ArrowRight, CalendarDays, Trash2 } from 'lucide-react';
import type { TripProject } from '../core/trip-project';
import { routeLabel } from '../core/trip-route';

type Props = {
  projects: TripProject[];
  onOpen: (id: string) => void;
  onDelete: (project: TripProject) => void;
  disabled?: boolean;
};

export default function TripDraftList({ projects, onOpen, onDelete, disabled }: Props) {
  if (!projects.length) return null;
  return <section aria-label="旅行草稿" className="trip-grid">
    {projects.map(project => {
      const { draft } = project;
      const route = routeLabel(draft);
      const title = draft.destination || '未命名旅行';
      const dates = [draft.startDate, draft.endDate].filter(Boolean).filter((date, index, values) => values.indexOf(date) === index).join(' — ');
      return <article className="history-card" key={project.id}>
        <div className="history-card-body">
          <div className="history-card-top">
            <span><CalendarDays size={13} aria-hidden/>{dates || '日期待定'} · 草稿</span>
            <button type="button" className="icon-button" title="删除旅行草稿" aria-label={`删除 ${title} 的草稿`} disabled={disabled} onClick={() => onDelete(project)}><Trash2 size={15}/></button>
          </div>
          <h3>{title}</h3>
          <p>{route || '路线待定'}{draft.travelers > 0 ? ` · ${draft.travelers} 人` : ''}</p>
          <button type="button" className="text-button" disabled={disabled} onClick={() => onOpen(project.id)}>继续规划 <ArrowRight size={15} aria-hidden/></button>
        </div>
      </article>;
    })}
  </section>;
}
