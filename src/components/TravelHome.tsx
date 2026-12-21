import { ArrowRight, Compass } from 'lucide-react';
import type { ReactNode } from 'react';
import './startup-splash.css';

export type RecentTravel = {
  title: string;
  detail: string;
  action: string;
  open: () => void;
};

export function TravelBrand() {
  return (
    <span className="med-brand-lockup">
      <svg className="med-brand-mark" width="24" height="24" viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="sw-nav-bg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1B476B" />
            <stop offset="100%" stopColor="#13324D" />
          </linearGradient>
          <clipPath id="sw-nav-arch">
            <path d="M21 48V29a11 11 0 0 1 22 0v19Z" />
          </clipPath>
        </defs>
        <rect width="64" height="64" rx="15" fill="url(#sw-nav-bg)" />
        <g clipPath="url(#sw-nav-arch)">
          <circle cx="32" cy="40" r="8.2" fill="#D97248" />
          <path d="M18 42.5c4.5-2.6 9.5-2.6 14 0s9.5 2.6 14 0V50H18Z" fill="#5E95B8" />
          <path d="M18 46.2c4.5-2.2 9.5-2.2 14 0s9.5 2.2 14 0V51H18Z" fill="#EFE5D4" />
        </g>
        <path d="M19.5 49.5V29a12.5 12.5 0 0 1 25 0v20.5Z" stroke="#FAF5EC" strokeWidth="3.6" />
      </svg>
      <span className="med-brand-words">
        <span className="med-brand-name">拾途</span>
        <span className="med-brand-sub">Soulway</span>
      </span>
    </span>
  );
}

export function TravelStartup({ exiting = false, children }: { exiting?: boolean; children?: ReactNode }) {
  return (
    <div className={`sw-splash ${exiting ? 'is-exiting' : ''}`} aria-hidden={exiting || undefined}>
      <span className="sw-splash-ambient" aria-hidden="true" />
      <div className="sw-splash-inner">
        <div className="sw-emblem-stage" aria-hidden="true">
          <svg className="sw-splash-emblem" viewBox="0 0 88 108" fill="none">
            <defs>
              <linearGradient id="sw-sp-bg" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#1D4D73" />
                <stop offset="100%" stopColor="#122F49" />
              </linearGradient>
              <radialGradient id="sw-sp-halo" cx="50%" cy="62%" r="42%">
                <stop offset="0%" stopColor="#E68A5C" stopOpacity="0.46" />
                <stop offset="100%" stopColor="#E68A5C" stopOpacity="0" />
              </radialGradient>
              <linearGradient id="sw-sp-sun" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#E78B62" />
                <stop offset="100%" stopColor="#CC6239" />
              </linearGradient>
              <clipPath id="sw-sp-arch-clip">
                <path d="M23 82V44a21 21 0 0 1 42 0v38Z" />
              </clipPath>
            </defs>

            <rect x="4" y="4" width="80" height="100" rx="22" fill="url(#sw-sp-bg)" />
            <rect x="4.5" y="4.5" width="79" height="99" rx="21.5" stroke="#FAF5EC" strokeOpacity="0.14" />

            <g clipPath="url(#sw-sp-arch-clip)">
              <circle className="sw-emblem-sun-glow" cx="44" cy="65" r="24" fill="url(#sw-sp-halo)" />
              <circle className="sw-emblem-sun" cx="44" cy="68" r="14.5" fill="url(#sw-sp-sun)" />
              <path
                className="sw-emblem-wave-back"
                d="M16 72c9-5.2 19-5.2 28 0s19 5.2 28 0V86H16Z"
                fill="#5D94B7"
              />
              <path
                className="sw-emblem-wave-front"
                d="M16 78.5c9-4.4 19-4.4 28 0s19 4.4 28 0V87H16Z"
                fill="#EFE5D4"
              />
            </g>

            <path
              className="sw-emblem-arch"
              d="M21 84V44a23 23 0 0 1 46 0v40Z"
              stroke="#FAF5EC"
              strokeWidth="4.5"
              strokeLinejoin="miter"
            />
          </svg>
        </div>

        <h1 className="sw-splash-title">拾途</h1>
        <span className="sw-splash-rule" aria-hidden="true" />
        <span className="sw-splash-en">SOULWAY</span>
        {children ? (
          <div className="sw-splash-extra">{children}</div>
        ) : (
          <p className="sw-splash-tagline" role="status">从一个念头，到一段好旅程</p>
        )}
      </div>
    </div>
  );
}

export default function TravelHome({ onStart, onExplore, onTrips, onTasks, recent, task, switching }: {
  onStart: () => void;
  onExplore: () => void;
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
          </div>
          {task && task.includes('进行中') && (
            <button className="med-live-task" onClick={onTasks}>
              <span>{task}</span>
              <ArrowRight size={14} aria-hidden />
            </button>
          )}
        </div>
        <div className="med-hero-visual">
          <img
            src="/illustrations/mediterranean-hero.jpg"
            alt="阳光下的地中海白色露台与蔚蓝海岸"
            decoding="async"
            fetchPriority="high"
          />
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
