import { ArrowRight, Compass } from 'lucide-react';
import type { ReactNode } from 'react';

export type RecentTravel = {
  title: string;
  detail: string;
  action: string;
  open: () => void;
};

export function TravelBrand() {
  return (
    <span className="med-brand-lockup">
      <svg className="med-brand-mark" width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="7" r="3.2" fill="#D97248" />
        <path d="M2.5 13.5C5 11.6 7.5 11.6 10 13.5C12.5 15.4 15 15.4 17.5 13.5" stroke="#1C5D99" strokeWidth="1.9" strokeLinecap="round" />
        <path d="M4.5 16.8C6.6 15.3 8.6 15.3 10.6 16.8C12.4 18.1 14.2 18.1 15.8 16.8" stroke="#1C5D99" strokeWidth="1.4" strokeLinecap="round" opacity="0.55" />
      </svg>
      <span className="med-brand-name">拾途</span>
    </span>
  );
}

export function TravelStartup({ children }: { children?: ReactNode }) {
  return (
    <main className="travel-startup">
      <div className="med-startup-lockup">
        <h1>拾途</h1>
        {children || <p role="status">正在准备你的旅程</p>}
      </div>
    </main>
  );
}

export default function TravelHome({ onStart, onExplore, onExample, onTrips, onTasks, recent, task, switching }: {
  onStart: () => void;
  onExplore: () => void;
  onExample: () => void;
  onTrips: () => void;
  onTasks: () => void;
  recent?: RecentTravel;
  task?: string;
  switching: boolean;
}) {
  return (
    <div className="med-home">
      <section className="med-hero" aria-labelledby="travel-hero-title">
        <div className="med-hero-copy">
          <h1 id="travel-hero-title">下一站，<br />去哪里？</h1>
          <p className="med-hero-lead">
            把想去的地方、顺路动线与行前待办整理成一份清爽的行程，让出发更轻松。
          </p>
          <div className="med-hero-actions">
            <button className="primary" disabled={switching} onClick={onStart}>
              开始规划 <ArrowRight size={15} aria-hidden />
            </button>
            <button className="secondary" disabled={switching} onClick={onExplore}>
              <Compass size={15} aria-hidden /> 还没想好？先聊聊
            </button>
            <button className="text-button" onClick={onExample}>
              看个示例
            </button>
          </div>
          {task && task.includes('进行中') && (
            <button className="med-live-task" onClick={onTasks}>
              <span>{task}</span>
              <ArrowRight size={14} aria-hidden />
            </button>
          )}
        </div>
        <div className="med-hero-visual">
          <img src="/illustrations/mediterranean-hero.jpg" alt="阳光下的地中海白色露台与蔚蓝海岸" />
        </div>
      </section>

      {recent && (
        <section className="med-recent" aria-labelledby="recent-title">
          <div className="med-recent-head">
            <h2 id="recent-title">继续上次</h2>
            <button className="text-button" onClick={onTrips}>全部旅行 <ArrowRight size={13} aria-hidden /></button>
          </div>
          <div className="med-recent-row" role="button" tabIndex={0} onClick={recent.open} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); recent.open(); } }}>
            <div>
              <h3>{recent.title}</h3>
              <p>{recent.detail}</p>
            </div>
            <button className="secondary small" disabled={switching} onClick={e => { e.stopPropagation(); recent.open(); }}>
              {recent.action} <ArrowRight size={14} aria-hidden />
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
