import React, { useId } from 'react';

/**
 * Знаки «Опции» (v3.28) — два разных характера для двух приложений.
 *
 *  • `client`  — кольцо опциона и восходящая линия: синий → изумрудный.
 *    Тот же смысл, что у иконки приложения: «прогноз на рост».
 *  • `manager` — щит с кольцом внутри и парой шевронов: индиго → золото.
 *    Видно с первого взгляда, что это не клиентское приложение.
 *
 * Градиенты в SVG требуют уникальных id: два одинаковых на странице ломают
 * отрисовку второго знака (браузер берёт первый), поэтому id строится на useId.
 */

export type BrandVariant = 'client' | 'manager';

interface MarkProps {
  variant?: BrandVariant;
  size?: number;
  className?: string;
  /** Только контур, без заливки фона — для тёмных шапок. */
  outlined?: boolean;
}

export const OptionMark: React.FC<MarkProps> = ({ variant = 'client', size = 40, className, outlined = false }) => {
  const id = useId().replace(/:/g, '');
  const ring = `ring-${id}`;
  const line = `line-${id}`;
  const plate = `plate-${id}`;

  const isManager = variant === 'manager';
  const stopA = isManager ? '#818CF8' : '#38BDF8';
  const stopB = isManager ? '#FBBF24' : '#34D399';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      role="img"
      aria-label={isManager ? 'Опция — кабинет руководителя' : 'Опция'}
    >
      <defs>
        <linearGradient id={ring} x1="8" y1="56" x2="56" y2="8" gradientUnits="userSpaceOnUse">
          <stop stopColor={stopA} />
          <stop offset="1" stopColor={stopB} />
        </linearGradient>
        <linearGradient id={line} x1="20" y1="44" x2="46" y2="22" gradientUnits="userSpaceOnUse">
          <stop stopColor={stopB} />
          <stop offset="1" stopColor={stopA} />
        </linearGradient>
        <radialGradient id={plate} cx="0" cy="0" r="1" gradientTransform="translate(32 10) rotate(90) scale(54)">
          <stop stopColor={isManager ? '#312E81' : '#0C4A6E'} />
          <stop offset="1" stopColor="#0B1120" />
        </radialGradient>
      </defs>

      {!outlined && (
        <g>
          {isManager ? (
            <path
              d="M32 5.5 53 12v18.2c0 12.6-8.4 22.1-21 28.3C19.4 52.3 11 42.8 11 30.2V12L32 5.5Z"
              fill={`url(#${plate})`}
              stroke={`url(#${ring})`}
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
          ) : (
            <rect x="4.5" y="4.5" width="55" height="55" rx="16" fill={`url(#${plate})`} stroke={`rgba(148,163,184,0.28)`} />
          )}
        </g>
      )}

      {/* Кольцо опциона: разрыв справа сверху — «сделка открыта» */}
      <circle
        cx="32"
        cy="32"
        r={isManager ? 14.5 : 16.5}
        stroke={`url(#${ring})`}
        strokeWidth={isManager ? 3 : 3.4}
        strokeLinecap="round"
        strokeDasharray={isManager ? '72 20' : '82 22'}
        transform="rotate(-36 32 32)"
      />

      {/* Восходящая линия прогноза внутри кольца */}
      <path
        d={isManager ? 'M24.5 36.5 30 30.5l3.4 3 6-6.6' : 'M22.5 38.5 28.5 31.5l3.6 3.2 8-9'}
        stroke={`url(#${line})`}
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {isManager ? (
        // Ключ руководителя: точка-уровень доступа
        <circle cx="32" cy="41.5" r="1.9" fill={stopB} />
      ) : (
        <circle cx="32" cy="24" r="1.9" fill={stopB} />
      )}
    </svg>
  );
};

/** Горизонтальный логотип: знак + название. */
export const BrandLockup: React.FC<{
  variant?: BrandVariant;
  size?: number;
  subtitle?: string | null;
  className?: string;
}> = ({ variant = 'client', size = 40, subtitle, className = '' }) => {
  const isManager = variant === 'manager';
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <OptionMark variant={variant} size={size} />
      <div className="leading-tight">
        <div className="flex items-baseline gap-1.5">
          <span className="text-[15px] font-black tracking-[0.14em] text-white">ОПЦИЯ</span>
          {isManager && (
            <span className="px-1.5 py-[1px] rounded-md bg-amber-400/15 border border-amber-400/30 text-[9px] font-bold tracking-wider text-amber-200">
              №2
            </span>
          )}
        </div>
        {subtitle !== null && (
          <div className={`text-[10px] ${isManager ? 'text-indigo-200/70' : 'text-slate-400'}`}>
            {subtitle ?? (isManager ? 'кабинет руководителя' : 'тренажёр прогнозов')}
          </div>
        )}
      </div>
    </div>
  );
};
