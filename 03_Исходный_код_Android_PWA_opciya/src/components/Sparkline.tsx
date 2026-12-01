import React, { useId } from 'react';
import { sparklineGeometry } from '../utils/sparkline';

/**
 * Мини-график цены для строки инструмента (v3.32).
 *
 * Рисуется обычным SVG-путём (никакого canvas): десяток линий по 48 точек —
 * это дёшево, а обновление раз в пару секунд не мешает прокрутке.
 */
export const Sparkline: React.FC<{
  values: number[];
  width?: number;
  height?: number;
  /** Принудительный цвет: например, зелёный, если прогноз в плюсе. */
  tone?: 'up' | 'down' | 'flat';
  className?: string;
}> = ({ values, width = 56, height = 22, tone, className }) => {
  const id = useId().replace(/:/g, '');
  const geo = sparklineGeometry(values, width, height);
  if (!geo) {
    // Пока живых тиков мало — рисуем пустую дорожку: место под график видно,
    // но ничего не выдумано.
    return (
      <svg width={width} height={height} className={className} aria-hidden="true">
        <line
          x1={2}
          y1={height / 2}
          x2={width - 2}
          y2={height / 2}
          stroke="currentColor"
          strokeOpacity={0.18}
          strokeWidth={1}
          strokeDasharray="2 3"
        />
      </svg>
    );
  }

  const kind = tone ?? geo.trend;
  const stroke = kind === 'up' ? '#34D399' : kind === 'down' ? '#FB7185' : '#94A3B8';
  const fillId = `spark-${id}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={stroke} stopOpacity={0.32} />
          <stop offset="1" stopColor={stroke} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={geo.area} fill={`url(#${fillId})`} />
      <path
        d={geo.d}
        fill="none"
        stroke={stroke}
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={geo.lastX} cy={geo.lastY} r={1.7} fill={stroke} />
    </svg>
  );
};
