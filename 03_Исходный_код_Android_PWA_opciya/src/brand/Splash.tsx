import React, { useEffect, useRef, useState } from 'react';
import { OptionMark, type BrandVariant } from './Logo';

/**
 * Full-screen branded splash (v3.40): luminous market chart, dimensional logo
 * stage and a short product line. Decorative only; the app remains usable as
 * soon as React has mounted underneath it.
 */

const shownThisSession = new Set<BrandVariant>();

interface SplashProps {
  variant?: BrandVariant;
  /** Минимальное время показа заставки до плавного завершения, мс. */
  minDuration?: number;
  onDone?: () => void;
}

export const Splash: React.FC<SplashProps> = ({ variant = 'client', minDuration = 2600, onDone }) => {
  const [visible, setVisible] = useState(() => !shownThisSession.has(variant));
  const [leaving, setLeaving] = useState(false);
  const onDoneRef = useRef(onDone);

  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    if (!visible) return;
    shownThisSession.add(variant);
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    // Keep the brand screen on display long enough to be noticed on a cold start.
    // Reduced-motion disables movement, not the splash dwell time.
    const hold = reduceMotion ? Math.min(minDuration, 2200) : minDuration;
    const fadeMs = 650;
    const fade = window.setTimeout(() => setLeaving(true), hold);
    const done = window.setTimeout(() => {
      setVisible(false);
      onDoneRef.current?.();
    }, hold + fadeMs);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(done);
    };
  }, [visible, minDuration, variant]);

  if (!visible) return null;

  const isManager = variant === 'manager';

  return (
    <div
      className={`splash-root splash-root-${variant} fixed inset-0 z-[200] overflow-hidden ${leaving ? 'splash-leave' : ''}`}
      aria-hidden={leaving}
      role="status"
      aria-live="polite"
      aria-label="Опция загружается"
    >
      <div className="splash-aurora splash-aurora-a" aria-hidden="true" />
      <div className="splash-aurora splash-aurora-b" aria-hidden="true" />
      <div className="splash-grid" aria-hidden="true" />

      <svg className="splash-market-art" viewBox="0 0 440 290" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={`splash-trend-${variant}`} x1="26" y1="231" x2="410" y2="55" gradientUnits="userSpaceOnUse">
            <stop stopColor={isManager ? '#818cf8' : '#38bdf8'} stopOpacity="0" />
            <stop offset=".48" stopColor={isManager ? '#a5b4fc' : '#38bdf8'} stopOpacity=".9" />
            <stop offset="1" stopColor={isManager ? '#fbbf24' : '#34d399'} stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`splash-fade-${variant}`} x1="220" y1="0" x2="220" y2="290" gradientUnits="userSpaceOnUse">
            <stop stopColor="#0b1120" stopOpacity="0" />
            <stop offset=".55" stopColor="#0b1120" stopOpacity=".25" />
            <stop offset="1" stopColor="#0b1120" stopOpacity=".9" />
          </linearGradient>
        </defs>
        <g className="splash-chart-grid" stroke="white" strokeOpacity=".12">
          <path d="M0 55.5h440M0 113.5h440M0 171.5h440M0 229.5h440" />
          <path d="M55.5 0v290M135.5 0v290M215.5 0v290M295.5 0v290M375.5 0v290" />
        </g>
        <g className="splash-candles" strokeLinecap="round">
          <path d="M30 192v34m38-70v48m38-28v45m38-90v60m38-45v61m38-92v60m38-50v72m38-99v60m38-73v49m38-64v43m38-87v57" stroke="#34d399" strokeOpacity=".62" strokeWidth="2" />
          <path d="M26 202h8v18h-8zm38-29h8v22h-8zm76-18h8v24h-8zm76-27h8v23h-8zm76-20h8v25h-8zm76-42h8v22h-8zm76-31h8v24h-8z" fill="#10b981" fillOpacity=".24" stroke="#34d399" strokeOpacity=".5" />
          <path d="M106 193h8v17h-8zm38-59h8v20h-8zm76 2h8v22h-8zm38 7h8v18h-8zm76-65h8v24h-8z" fill="#fb7185" fillOpacity=".2" stroke="#fb7185" strokeOpacity=".48" />
        </g>
        <path className="splash-trend-line" d="M8 222 44 196l34 13 36-49 36 22 34-45 34 22 36-55 36 20 36-35 36 14 36-55 36 12 36-39" stroke={`url(#splash-trend-${variant})`} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M0 0h440v290H0z" fill={`url(#splash-fade-${variant})`} />
      </svg>

      <main className="splash-content" aria-label="Опция — тренажёр прогнозов">
        <div className={`splash-kicker ${isManager ? 'splash-kicker-manager' : ''}`}>
          <span className="splash-kicker-dot" />
          {isManager ? 'АНАЛИТИКА · УПРАВЛЕНИЕ' : 'РЫНОК · АНАЛИТИКА · ПРОГНОЗЫ'}
        </div>

        <div className={`splash-mark-stage ${isManager ? 'splash-mark-stage-manager' : ''}`}>
          <div className="splash-stage-orbit splash-stage-orbit-a" />
          <div className="splash-stage-orbit splash-stage-orbit-b" />
          <div className="splash-stage-glow" />
          <div className="splash-mark">
            <OptionMark variant={variant} size={116} />
          </div>
          <span className="splash-stage-spark splash-stage-spark-a" />
          <span className="splash-stage-spark splash-stage-spark-b" />
        </div>

        <div className="splash-word">ОПЦИЯ</div>
        {isManager && <div className="splash-tag splash-tag-manager">кабинет руководителя</div>}
        <p className="splash-promise">
          {isManager ? 'Управляй. Анализируй. Развивай.' : 'Анализируй рынок. Тренируй стратегию.'}
        </p>

        <div className={`splash-feature-row ${isManager ? 'splash-feature-row-manager' : ''}`} aria-hidden="true">
          <span><i className="splash-feature-icon splash-feature-chart" />Котировки</span>
          <b />
          <span><i className="splash-feature-icon splash-feature-signal" />Сигналы</span>
          <b />
          <span><i className="splash-feature-icon splash-feature-target" />Стратегия</span>
        </div>

        <div className={`splash-bar ${isManager ? 'splash-bar-manager' : ''}`} aria-hidden="true">
          <span />
        </div>
      </main>
    </div>
  );
};
