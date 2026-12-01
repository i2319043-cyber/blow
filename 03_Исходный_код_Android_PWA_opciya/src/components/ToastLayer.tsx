import React from 'react';
import { CheckCircle2, AlertCircle, Info } from 'lucide-react';

export interface ToastItem {
  id: string;
  message: string;
  tone: 'info' | 'ok' | 'err';
}

export const ToastLayer: React.FC<{ toasts: ToastItem[] }> = ({ toasts }) => {
  if (toasts.length === 0) return null;
  return (
    // <aside> — landmark: тосты живут поверх приложения, вне <main>, и axe
    // справедливо считал их «контентом вне областей страницы». aria-live
    // заставляет скринридер зачитывать уведомление без перехода фокуса.
    <aside
      aria-label="Уведомления"
      aria-live="polite"
      className="fixed top-20 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-24px)] max-w-[400px] space-y-1.5 pointer-events-none"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`flex items-center gap-2 px-3 py-2.5 rounded-xl text-xs font-semibold shadow-xl border backdrop-blur-md ${
            t.tone === 'ok'
              ? 'bg-emerald-950/95 border-emerald-500/60 text-emerald-100'
              : t.tone === 'err'
                ? 'bg-rose-950/95 border-rose-500/60 text-rose-100'
                : 'bg-slate-900/95 border-blue-500/50 text-slate-100'
          }`}
        >
          {t.tone === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : t.tone === 'err' ? (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-blue-400 shrink-0" />
          )}
          <span className="leading-snug">{t.message}</span>
        </div>
      ))}
    </aside>
  );
};
