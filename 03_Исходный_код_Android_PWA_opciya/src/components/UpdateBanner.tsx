import React from 'react';
import { RefreshCw, X } from 'lucide-react';

interface UpdateBannerProps {
  open: boolean;
  onApply: () => void;
  onDismiss: () => void;
}

/**
 * Баннер «Доступна новая версия» (Этап 5).
 * Появляется, когда новый service worker встал в waiting. Намеренно не modal:
 * пользователь может продолжить работу и обновиться позже, поэтому баннер
 * живёт над нижним меню и не блокирует панель прогноза.
 */
export const UpdateBanner: React.FC<UpdateBannerProps> = ({ open, onApply, onDismiss }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-x-0 bottom-16 z-40 px-3 pointer-events-none">
      <div className="mx-auto max-w-[430px] pointer-events-auto flex items-center gap-2.5 rounded-2xl border border-blue-700/60 bg-[#0F172A]/95 backdrop-blur px-3 py-2.5 shadow-xl shadow-black/50">
        <RefreshCw className="w-4 h-4 text-blue-400 shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="text-[12px] font-bold text-white leading-tight">Доступна новая версия</div>
          <div className="text-[10.5px] text-slate-400 leading-tight">
            Обновление займёт пару секунд. Активные прогнозы не пострадают.
          </div>
        </div>
        <button
          type="button"
          onClick={onApply}
          className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-[11px] font-extrabold text-white cursor-pointer"
        >
          Обновить
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Скрыть предложение обновления"
          className="p-1 text-slate-500 hover:text-slate-200 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
