import React, { useMemo, useState } from 'react';
import { CheckCircle2, RotateCcw, Save, X, XCircle } from 'lucide-react';
import type { Forecast } from '../types';

interface SettlementReviewProps {
  forecast: Forecast;
  decimals: number;
  onSave: (forecastId: string, reflection: string) => Promise<Forecast>;
  onClose: () => void;
}

const directionLabel: Record<Forecast['direction'], string> = {
  HIGHER: 'Выше',
  LOWER: 'Ниже',
  CORRIDOR: 'Коридор',
};

const statusLabel: Record<Forecast['status'], string> = {
  OPEN: 'Открыт',
  SETTLING: 'Рассчитывается',
  WON: 'Условие выполнено',
  LOST: 'Условие не выполнено',
  REFUNDED: 'Равенство цен — возврат',
  VOIDED: 'Котировки недоступны — возврат',
};

function formatPrice(value: number | null, decimals: number): string {
  return value === null || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('ru-RU', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function evaluationText(forecast: Forecast): string {
  if (forecast.status === 'REFUNDED') return 'Цена расчёта совпала с ценой входа, поэтому прогнозу не присвоен выигрыш или проигрыш.';
  if (forecast.status === 'VOIDED') return 'Сервер не получил надёжную котировку для расчёта; результат отменён и сумма прогноза возвращена.';
  if (forecast.status !== 'WON' && forecast.status !== 'LOST') return 'Результат пока не рассчитан.';
  if (forecast.pEnd === null) return 'Результат рассчитан по котировке на момент завершения срока.';

  if (forecast.direction === 'HIGHER') {
    return forecast.status === 'WON'
      ? 'Цена расчёта выше цены входа — условие «Выше» выполнено.'
      : 'Цена расчёта не выше цены входа — условие «Выше» не выполнено.';
  }
  if (forecast.direction === 'LOWER') {
    return forecast.status === 'WON'
      ? 'Цена расчёта ниже цены входа — условие «Ниже» выполнено.'
      : 'Цена расчёта не ниже цены входа — условие «Ниже» не выполнено.';
  }
  const inside = forecast.lowerBound !== null && forecast.upperBound !== null
    && forecast.pEnd >= forecast.lowerBound && forecast.pEnd <= forecast.upperBound;
  return inside
    ? 'Цена расчёта попала в заданный коридор.'
    : 'Цена расчёта оказалась за пределами заданного коридора.';
}

/** Итог расчёта и необязательная заметка участника после исхода прогноза. */
export const SettlementReview: React.FC<SettlementReviewProps> = ({ forecast, decimals, onSave, onClose }) => {
  const [reflection, setReflection] = useState(forecast.reflection ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Icon = forecast.status === 'WON' ? CheckCircle2 : forecast.status === 'LOST' ? XCircle : RotateCcw;
  const tone = forecast.status === 'WON'
    ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
    : forecast.status === 'LOST'
      ? 'text-rose-300 bg-rose-500/10 border-rose-500/30'
      : 'text-slate-200 bg-slate-500/10 border-slate-500/30';
  const deltaLabel = useMemo(() => `${forecast.netDelta > 0 ? '+' : ''}${forecast.netDelta.toLocaleString('ru-RU')} б.`, [forecast.netDelta]);
  const changed = reflection.trim() !== (forecast.reflection ?? '');

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const value = reflection.trim();
    if (!changed || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(forecast.id, value);
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Не удалось сохранить заметку. Попробуйте ещё раз.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="settlement-review-title"
        aria-describedby="settlement-review-explanation"
        className="max-h-[90vh] w-full max-w-[460px] overflow-y-auto rounded-t-3xl border border-slate-700 bg-[#0F172A] p-4 shadow-2xl sm:rounded-3xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${tone}`}>
              <Icon className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2 id="settlement-review-title" className="text-base font-extrabold text-white">
                Результат · {forecast.symbol}
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-400">
                {directionLabel[forecast.direction]} · {forecast.durationSec < 60 ? `${forecast.durationSec} с` : `${Math.round(forecast.durationSec / 60)} мин`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть разбор результата"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className={`rounded-2xl border p-3 ${tone}`}>
          <div className="text-sm font-extrabold">{statusLabel[forecast.status]}</div>
          <p id="settlement-review-explanation" className="mt-1 text-[11px] leading-relaxed text-slate-200">
            {evaluationText(forecast)}
          </p>
        </div>

        <dl className="mt-3 grid grid-cols-2 gap-2 rounded-2xl border border-slate-800 bg-[#131C31] p-3 text-[11px] tabular-nums">
          <div>
            <dt className="text-slate-500">Цена входа</dt>
            <dd className="mt-0.5 font-mono font-semibold text-slate-100">{formatPrice(forecast.p0, decimals)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Цена расчёта</dt>
            <dd className="mt-0.5 font-mono font-semibold text-slate-100">{formatPrice(forecast.pEnd, decimals)}</dd>
          </div>
          {forecast.direction === 'CORRIDOR' && (
            <div className="col-span-2">
              <dt className="text-slate-500">Границы коридора</dt>
              <dd className="mt-0.5 font-mono font-semibold text-slate-100">
                {formatPrice(forecast.lowerBound, decimals)} — {formatPrice(forecast.upperBound, decimals)}
              </dd>
            </div>
          )}
          <div className="col-span-2 flex items-center justify-between border-t border-slate-800 pt-2">
            <dt className="font-semibold text-slate-300">Изменение баланса</dt>
            <dd className={`font-extrabold ${forecast.netDelta > 0 ? 'text-emerald-300' : forecast.netDelta < 0 ? 'text-rose-300' : 'text-slate-200'}`}>
              {deltaLabel}
            </dd>
          </div>
        </dl>

        <form onSubmit={(event) => void save(event)} className="mt-3 space-y-2">
          <label htmlFor={`reflection-${forecast.id}`} className="block text-[11px] font-bold text-slate-200">
            Что вы заметили? <span className="font-normal text-slate-500">(необязательно)</span>
          </label>
          <textarea
            id={`reflection-${forecast.id}`}
            value={reflection}
            onChange={(event) => setReflection(event.target.value.slice(0, 240))}
            rows={3}
            maxLength={240}
            placeholder="Например: цена развернулась у уровня, который я отметил…"
            className="w-full resize-y rounded-xl border border-slate-700 bg-[#0B1120] px-3 py-2.5 text-[12px] leading-relaxed text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/25"
          />
          <div className="flex items-center justify-between gap-2 text-[9.5px] text-slate-500">
            <span>Заметка сохраняется в вашей истории и видна только вам.</span>
            <span className="shrink-0 tabular-nums">{reflection.length}/240</span>
          </div>
          {error && <p role="alert" className="text-[11px] text-rose-300">{error}</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="submit"
              disabled={!changed || saving}
              className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3 py-2 text-[11px] font-bold text-white transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              {saving ? 'Сохраняем…' : 'Сохранить заметку'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-10 rounded-xl border border-slate-700 px-3 py-2 text-[11px] font-semibold text-slate-300 transition hover:border-slate-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
            >
              Позже
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};
