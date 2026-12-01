import React, { useId } from 'react';
import {
  ILLUSTRATION_SIZE,
  IllustrationTone,
  IllustrationVariant,
  illustrationSvg,
} from './illustrations';

/**
 * Рисунок пустого состояния (v3.31).
 *
 * Разметка приходит из `illustrations.ts` строкой — это наши собственные
 * константы, пользовательских данных здесь нет, поэтому `dangerouslySetInnerHTML`
 * безопасен и позволяет держать один источник правды для экрана и для
 * предпросмотра в PNG.
 */
export const EmptyIllustration: React.FC<{
  variant: IllustrationVariant;
  tone?: IllustrationTone;
  size?: number;
  className?: string;
}> = ({ variant, tone = 'client', size = ILLUSTRATION_SIZE, className }) => {
  const id = useId().replace(/:/g, '');
  const html = illustrationSvg(variant, { id: `ill${id}`, tone });
  return (
    <span
      className={className}
      style={{ display: 'inline-block', width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

/**
 * Пустое состояние целиком: рисунок, заголовок, объяснение и, если есть,
 * действие. Действие обязательно должно вести к выходу из пустоты — «создайте
 * прогноз», «измените фильтр», — иначе это просто красивая заглушка.
 */
export const EmptyState: React.FC<{
  variant: IllustrationVariant;
  tone?: IllustrationTone;
  title: string;
  description?: string;
  hint?: string;
  action?: { label: string; onClick: () => void };
  size?: number;
  className?: string;
}> = ({ variant, tone = 'client', title, description, hint, action, size, className }) => (
  <div
    className={
      'rounded-2xl border border-slate-800 bg-[#131C31] px-4 py-6 text-center ' + (className ?? '')
    }
  >
    <EmptyIllustration variant={variant} tone={tone} size={size} className="mx-auto" />
    <p className="mt-1 text-[13px] font-bold text-slate-200">{title}</p>
    {description && (
      <p className="mt-1 text-[11.5px] leading-relaxed text-slate-400 max-w-[34ch] mx-auto">
        {description}
      </p>
    )}
    {hint && <p className="mt-1.5 text-[10.5px] text-slate-500 max-w-[34ch] mx-auto">{hint}</p>}
    {action && (
      <button
        type="button"
        onClick={action.onClick}
        className="mt-3 px-3.5 py-2 rounded-xl text-[11.5px] font-bold text-white bg-gradient-to-r from-sky-500 to-emerald-500 btn-sheen"
      >
        {action.label}
      </button>
    )}
  </div>
);
