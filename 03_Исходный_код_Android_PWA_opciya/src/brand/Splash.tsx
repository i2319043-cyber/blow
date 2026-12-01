import React, { useEffect, useRef, useState } from 'react';
import { OptionMark, type BrandVariant } from './Logo';

/**
 * Заставка (v3.28).
 *
 * Зачем своя, если в `index.html` уже есть мгновенная статическая: та гаснет
 * сразу после монтирования React и нужна, чтобы не было белого мига. Эта —
 * видимая: короткое появление знака, название и строка «что это за приложение»,
 * чтобы холодный старт не выглядел как зависший экран.
 *
 * Правила, которые важнее красоты:
 *  • не дольше 1.6 с и не блокирует интерфейс — под ней уже отрисовано
 *    приложение, а сама заставка только гаснет;
 *  • `prefers-reduced-motion` — без анимаций, просто плавное исчезновение;
 *  • показывается один раз за сессию: при переключении вкладок и возврате
 *    из фона не мелькает.
 */

const shownThisSession = new Set<BrandVariant>();

interface SplashProps {
  variant?: BrandVariant;
  /** Сколько держать заставку на экране, мс. */
  minDuration?: number;
  onDone?: () => void;
}

export const Splash: React.FC<SplashProps> = ({ variant = 'client', minDuration = 1150, onDone }) => {
  const [visible, setVisible] = useState(() => !shownThisSession.has(variant));
  const [leaving, setLeaving] = useState(false);

  /**
   * `onDone` в приложении приходит стрелочной функцией из JSX, то есть новым
   * объектом на каждом рендере. Если держать её в зависимостях эффекта,
   * таймер заставки перезапускается на каждом тике котировок и заставка…
   * не уходит никогда (поймано скриншотами в v3.32: кадр с заставкой через
   * 30 секунд после старта). Поэтому колбэк живёт в ref, а эффект зависит
   * только от `visible` и `minDuration`.
   */
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    if (!visible) return;
    shownThisSession.add(variant);
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const hold = reduceMotion ? 400 : minDuration;
    const fade = window.setTimeout(() => setLeaving(true), hold);
    const done = window.setTimeout(() => {
      // Заставка убирает себя сама, даже если родитель забыл про onDone:
      // декоративный слой не имеет права держать приложение.
      setVisible(false);
      onDoneRef.current?.();
    }, hold + 480);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(done);
    };
  }, [visible, minDuration, variant]);

  if (!visible) return null;

  const isManager = variant === 'manager';

  return (
    <div
      className={`splash-root fixed inset-0 z-[200] flex flex-col items-center justify-center ${
        leaving ? 'splash-leave' : ''
      }`}
      aria-hidden={leaving}
      role="status"
      aria-live="polite"
    >
      {/* Свечение под знаком: одно большое и одно узкое, чтобы центр «дышал» */}
      <div className={`splash-halo ${isManager ? 'splash-halo-manager' : ''}`} />

      <div className="splash-mark relative">
        <OptionMark variant={variant} size={112} />
      </div>

      <div className="splash-word mt-5 text-[26px] font-black tracking-[0.42em] text-white pl-[0.42em]">ОПЦИЯ</div>

      <div className={`splash-tag mt-2 text-[11.5px] tracking-wide ${isManager ? 'text-indigo-200/80' : 'text-slate-400'}`}>
        {isManager ? 'кабинет руководителя' : 'учебный тренажёр прогнозов'}
      </div>

      <div className={`splash-bar mt-7 ${isManager ? 'splash-bar-manager' : ''}`}>
        <span />
      </div>

      <div className="splash-foot absolute bottom-[max(env(safe-area-inset-bottom),22px)] text-[10px] tracking-wide text-slate-500">
        виртуальные баллы · без реальных денег
      </div>
    </div>
  );
};
