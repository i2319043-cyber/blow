import React from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';

/**
 * Общие мелочи Приложения №2 (v3.20).
 *
 * Вынесены отдельно, потому что панели (инвайты, пользователи, аудит) —
 * самостоятельные карточки: у каждой свой запрос, свои ошибки и своё состояние,
 * но оформление сообщений должно быть одинаковым.
 */

/** Копирование: clipboard API есть не везде (WebView, http), нужен запасной путь. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* падаем в запасной вариант */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function formatDate(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

export function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatPoints(value: number): string {
  return `${Math.round(value * 100) / 100} б.`;
}

export const Banner: React.FC<{ tone: 'ok' | 'err'; children: React.ReactNode }> = ({ tone, children }) => (
  <div
    className={`flex items-start gap-2 rounded-xl px-3 py-2 text-[11.5px] border ${
      tone === 'ok'
        ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
        : 'bg-rose-950/40 border-rose-800/60 text-rose-200'
    }`}
  >
    {tone === 'ok' ? (
      <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
    ) : (
      <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
    )}
    <span>{children}</span>
  </div>
);

export const Card: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <section className={`card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2.5 ${className}`}>
    {children}
  </section>
);

export const CardTitle: React.FC<{ icon: React.ReactNode; children: React.ReactNode; right?: React.ReactNode }> = ({
  icon,
  children,
  right,
}) => (
  <div className="flex items-center gap-1.5">
    {icon}
    <span className="text-xs font-bold text-slate-200">{children}</span>
    {right ? <span className="ml-auto">{right}</span> : null}
  </div>
);

export const Badge: React.FC<{ tone: 'ok' | 'warn' | 'err' | 'muted'; children: React.ReactNode }> = ({
  tone,
  children,
}) => {
  const styles: Record<typeof tone, string> = {
    ok: 'bg-emerald-500/15 text-emerald-300 border-emerald-700/60',
    warn: 'bg-amber-500/15 text-amber-300 border-amber-700/60',
    err: 'bg-rose-500/15 text-rose-300 border-rose-700/60',
    muted: 'bg-slate-500/15 text-slate-300 border-slate-600/60',
  };
  return <span className={`text-[9.5px] px-1.5 py-0.5 rounded border font-bold ${styles[tone]}`}>{children}</span>;
};
