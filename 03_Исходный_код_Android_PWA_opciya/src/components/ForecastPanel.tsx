import React, { useEffect, useState } from 'react';
import {
  TrendingUp,
  TrendingDown,
  MoveHorizontal,
  RefreshCw,
  AlertCircle,
  Loader2,
  Clock,
  ShieldAlert,
} from 'lucide-react';
import {
  CorridorQuote,
  DEFAULT_PAYOUT_K,
  Direction,
  DURATION_OPTIONS,
  FORECAST_TAGS,
  ForecastTag,
  MarketTick,
} from '../types';
import { serverNow } from '../utils/serverTime';

interface ForecastPanelProps {
  symbol: string;
  decimals: number;
  payoutK: number;
  balance: number;
  latestTick: MarketTick | null;
  disabledReason: string | null;
  direction: Direction;
  onChangeDirection: (d: Direction) => void;
  durationSec: number;
  onChangeDuration: (sec: number) => void;
  corridorQuote: CorridorQuote | null;
  corridorLoading: boolean;
  onRefreshCorridor: () => void;
  submitting: boolean;
  onSubmitForecast: (stake: number, meta?: { tag?: ForecastTag | null; note?: string | null }) => void;
  requireConfirm: boolean;
  dailyRiskLimit: number | null;
  todayNetPoints: number;
}

export const ForecastPanel: React.FC<ForecastPanelProps> = ({
  symbol,
  decimals,
  payoutK = DEFAULT_PAYOUT_K,
  balance,
  latestTick,
  disabledReason,
  direction,
  onChangeDirection,
  durationSec,
  onChangeDuration,
  corridorQuote,
  corridorLoading,
  onRefreshCorridor,
  submitting,
  onSubmitForecast,
  requireConfirm,
  dailyRiskLimit,
  todayNetPoints,
}) => {
  const [stakeInput, setStakeInput] = useState<string>('500');
  // Quote Lock считаем по серверному времени (TTL 1.5–3 с, часы телефона не должны влиять)
  const [nowMs, setNowMs] = useState<number>(serverNow());
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);
  // Дневник прогнозов: причина входа и заметка — целиком необязательны
  const [tag, setTag] = useState<ForecastTag | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState('');

  // Tick every 150ms for smooth Quote Lock progress bar when CORRIDOR is selected
  useEffect(() => {
    if (direction !== 'CORRIDOR') return;
    setNowMs(serverNow());
    const t = setInterval(() => setNowMs(serverNow()), 150);
    return () => clearInterval(t);
  }, [direction]);

  const numericStake = Math.max(0, Number(stakeInput.replace(',', '.')) || 0);
  const potentialProfit = Math.round(numericStake * payoutK * 100) / 100;
  const potentialReturn = Math.round(numericStake * (1 + payoutK) * 100) / 100;
  const breakevenPct = Math.round((1 / (1 + payoutK)) * 1000) / 10;

  const corridorRemainingMs = corridorQuote?.available
    ? Math.max(0, corridorQuote.expiresAt - nowMs)
    : 0;
  const corridorProgress = corridorQuote?.available
    ? Math.max(0, Math.min(100, (corridorRemainingMs / corridorQuote.ttlMs) * 100))
    : 0;
  const corridorExpired = direction === 'CORRIDOR' && (!corridorQuote?.available || corridorRemainingMs <= 0);

  const insufficientBalance = numericStake > balance;
  const invalidStake = numericStake < 10;

  const riskLimitHit = dailyRiskLimit !== null && todayNetPoints <= -dailyRiskLimit;

  const canSubmit =
    !disabledReason &&
    !submitting &&
    !insufficientBalance &&
    !invalidStake &&
    !riskLimitHit &&
    (direction !== 'CORRIDOR' || (Boolean(corridorQuote?.available) && corridorRemainingMs > 0));

  const applyPct = (pct: number) => {
    const val = Math.max(10, Math.floor((balance * pct) / 10) * 10);
    setStakeInput(String(val));
  };

  const durationLabel = DURATION_OPTIONS.find((d) => d.sec === durationSec)?.label || `${durationSec}с`;

  const handlePrimaryClick = () => {
    if (!canSubmit) return;
    if (requireConfirm) {
      setConfirmOpen(true);
    } else {
      onSubmitForecast(numericStake, { tag, note: note.trim() || null });
    }
  };

  return (
    <section className="px-3 pt-2.5 pb-3 space-y-2.5 bg-[#0B1120]">
      {riskLimitHit && (
        <div className="flex items-start gap-2 bg-amber-950/60 border border-amber-700/60 rounded-2xl p-2.5 text-[11px] text-amber-200">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong className="text-amber-100">Достигнут учебный дневной стоп-лимит (−{dailyRiskLimit?.toLocaleString('ru-RU')} б.)</strong>.
            Итог за сегодня: {todayNetPoints.toLocaleString('ru-RU')} б. Новые прогнозы заблокированы до конца дня (UTC).
            Лимит можно изменить или отключить в Кабинете — но это уже решение вне дисциплины.
          </div>
        </div>
      )}
      {/* Row 1: Amount (Points) + Quick Presets */}
      <div className="bg-[#131C31] rounded-2xl p-2.5 border border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <div className="flex-1 min-w-0">
            {/* Подпись связана с полем через htmlFor: до v3.33 она стояла рядом,
                но для скринридера поле оставалось безымянным. */}
            <label
              htmlFor="stake-input"
              className="block text-[10px] uppercase tracking-wider font-semibold text-slate-400 mb-0.5"
            >
              Сумма прогноза (баллы)
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="stake-input"
                type="number"
                inputMode="numeric"
                min={10}
                max={100000}
                step={10}
                value={stakeInput}
                onChange={(e) => setStakeInput(e.target.value)}
                className="w-28 bg-[#0B1120] border border-slate-700 focus:border-blue-500 rounded-xl px-2.5 py-1.5 text-sm font-bold text-white tabular-nums focus:outline-none"
              />
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                {[
                  { label: '1%', fn: () => applyPct(0.01) },
                  { label: '5%', fn: () => applyPct(0.05) },
                  { label: '10%', fn: () => applyPct(0.1) },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={preset.fn}
                    className="px-2 py-1.5 rounded-lg bg-[#1B2640] hover:bg-slate-700 text-[11px] font-semibold text-blue-300 transition cursor-pointer shrink-0"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="text-right shrink-0">
            <div className="text-[10px] text-slate-400">Коэфф. k</div>
            <div className="text-sm font-bold text-emerald-400 tabular-nums">
              ×{(1 + payoutK).toFixed(2)}
            </div>
            <div className="text-[10px] text-slate-400 tabular-nums">+{potentialProfit} б.</div>
          </div>
        </div>
        {insufficientBalance && (
          <div className="mt-1.5 text-[11px] text-rose-400">
            Недостаточно баллов (доступно {balance.toLocaleString('ru-RU')} б.). Можно сбросить в
            Кабинете.
          </div>
        )}
      </div>

      {/* Row 2: 10 Expiration Durations (30с – 6ч) */}
      <div className="bg-[#131C31] rounded-2xl p-2.5 border border-slate-800">
        <div className="flex items-center justify-between mb-1.5">
          <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider font-semibold text-slate-400">
            <Clock className="w-3 h-3 text-blue-400" />
            Временной интервал (от 30 с до 6 ч)
          </span>
          <span className="text-[11px] font-bold text-blue-300">{durationLabel}</span>
        </div>
        <div className="grid grid-cols-5 gap-1.5">
          {DURATION_OPTIONS.map((d) => {
            const active = d.sec === durationSec;
            return (
              <button
                key={d.sec}
                type="button"
                onClick={() => onChangeDuration(d.sec)}
                className={`py-1.5 rounded-xl text-xs font-bold tabular-nums transition cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-900/50'
                    : 'bg-[#0B1120] text-slate-300 hover:bg-[#1B2640] border border-slate-800'
                }`}
              >
                {d.short}
              </button>
            );
          })}
        </div>
      </div>

      {/* Row 3: Direction Choice (Выше / Коридор / Ниже) */}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => onChangeDirection('HIGHER')}
          className={`flex flex-col items-center justify-center py-2.5 px-2 rounded-2xl border transition cursor-pointer active:scale-[0.98] ${
            direction === 'HIGHER'
              ? 'bg-emerald-600/25 border-emerald-400 text-emerald-300 shadow-md shadow-emerald-950/60'
              : 'bg-[#131C31] border-slate-800 text-slate-300 hover:border-emerald-700/70'
          }`}
        >
          <TrendingUp className="w-5 h-5 mb-0.5 text-emerald-400" />
          <span className="text-xs font-bold">Выше</span>
          <span className="text-[9.5px] text-slate-400 mt-0.5">P &gt; P₀</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeDirection('CORRIDOR')}
          className={`flex flex-col items-center justify-center py-2.5 px-2 rounded-2xl border transition cursor-pointer active:scale-[0.98] ${
            direction === 'CORRIDOR'
              ? 'bg-blue-600/25 border-blue-400 text-blue-200 shadow-md shadow-blue-950/60'
              : 'bg-[#131C31] border-slate-800 text-slate-300 hover:border-blue-700/70'
          }`}
        >
          <MoveHorizontal className="w-5 h-5 mb-0.5 text-blue-400" />
          <span className="text-xs font-bold">Коридор</span>
          <span className="text-[9.5px] text-slate-400 mt-0.5">L ≤ P ≤ U</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeDirection('LOWER')}
          className={`flex flex-col items-center justify-center py-2.5 px-2 rounded-2xl border transition cursor-pointer active:scale-[0.98] ${
            direction === 'LOWER'
              ? 'bg-rose-600/25 border-rose-400 text-rose-300 shadow-md shadow-rose-950/60'
              : 'bg-[#131C31] border-slate-800 text-slate-300 hover:border-rose-700/70'
          }`}
        >
          <TrendingDown className="w-5 h-5 mb-0.5 text-rose-400" />
          <span className="text-xs font-bold">Ниже</span>
          <span className="text-[9.5px] text-slate-400 mt-0.5">P &lt; P₀</span>
        </button>
      </div>

      {/* Corridor Bounds & Quote Lock Card (only when CORRIDOR selected) */}
      {direction === 'CORRIDOR' && (
        <div className="bg-blue-950/35 border border-blue-800/60 rounded-2xl p-2.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-blue-200">
              Границы коридора (EWMA · сервер)
            </span>
            <button
              type="button"
              onClick={onRefreshCorridor}
              disabled={corridorLoading}
              className="flex items-center gap-1 text-[10.5px] font-semibold text-blue-300 hover:text-white cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${corridorLoading ? 'animate-spin' : ''}`} />
              Обновить
            </button>
          </div>

          {corridorQuote?.available ? (
            <>
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="bg-[#0B1120]/90 rounded-xl py-1.5 px-2 border border-slate-800">
                  <div className="text-[9.5px] text-slate-400">Нижняя L</div>
                  <div className="text-xs font-mono font-bold text-blue-300 tabular-nums">
                    {corridorQuote.lower.toFixed(decimals)}
                  </div>
                </div>
                <div className="bg-[#0B1120]/90 rounded-xl py-1.5 px-2 border border-slate-800">
                  <div className="text-[9.5px] text-slate-400">Полуширина</div>
                  <div className="text-xs font-mono font-bold text-white tabular-nums">
                    ±{corridorQuote.halfWidthPips} п.
                  </div>
                </div>
                <div className="bg-[#0B1120]/90 rounded-xl py-1.5 px-2 border border-slate-800">
                  <div className="text-[9.5px] text-slate-400">Верхняя U</div>
                  <div className="text-xs font-mono font-bold text-blue-300 tabular-nums">
                    {corridorQuote.upper.toFixed(decimals)}
                  </div>
                </div>
              </div>

              {/* Quote Lock TTL Progress Bar */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>
                    σ_T = {corridorQuote.sigmaT.toFixed(4)}% · q = {corridorQuote.qVal} · {corridorQuote.algoVersion}
                  </span>
                  <span className={`tabular-nums font-semibold ${corridorRemainingMs < 700 ? 'text-amber-300' : 'text-blue-300'}`}>
                    {corridorRemainingMs > 0 ? `${(corridorRemainingMs / 1000).toFixed(1)} с` : 'Истекло'}
                  </span>
                </div>
                <div className="h-1 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      corridorRemainingMs < 700 ? 'bg-amber-400' : 'bg-blue-500'
                    }`}
                    style={{ width: `${corridorProgress}%` }}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="flex items-start gap-2 text-[11px] text-amber-200 bg-amber-950/50 border border-amber-800/60 rounded-xl p-2">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                {corridorQuote?.unavailableReason ||
                  'Загружаем серверный расчёт границ коридора…'}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Math Transparency Strip (TZ Sec. 2.3) */}
      <div className="flex items-center justify-between px-1 text-[10.5px] text-slate-400 tabular-nums">
        <span>
          Возможный возврат:{' '}
          <strong className="text-emerald-400">{potentialReturn.toLocaleString('ru-RU')} б.</strong>
        </span>
        <span>
          Безубыточность <strong className="text-amber-300">pₘᵢₙ = {breakevenPct}%</strong>
        </span>
      </div>

      {/* Дневник прогнозов: тег причины входа + заметка (необязательно) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between px-1">
          <span className="text-[10px] text-slate-500">Причина входа · необязательно</span>
          <button
            type="button"
            onClick={() => setNoteOpen((v) => !v)}
            className="flex min-h-7 items-center px-1 -mx-1 text-[10px] font-semibold text-blue-300 hover:text-blue-200 cursor-pointer"
          >
            {noteOpen ? 'Скрыть заметку' : note ? 'Заметка добавлена' : '+ заметка'}
          </button>
        </div>
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {FORECAST_TAGS.map((t) => (
            <button
              key={t.code}
              type="button"
              onClick={() => setTag(tag === t.code ? null : t.code)}
              className={`shrink-0 inline-flex min-h-7 items-center px-2.5 py-1 rounded-full text-[10.5px] font-semibold border transition cursor-pointer ${
                tag === t.code
                  ? 'bg-blue-600/30 border-blue-500 text-blue-200'
                  : 'bg-[#131C31] border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {noteOpen && (
          <input
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 140))}
            placeholder="Короткая заметка: почему вхожу"
            className="w-full bg-[#131C31] border border-slate-700 rounded-xl px-3 py-2 text-[11.5px] text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
        )}
      </div>

      {/* Main Android CTA Button */}
      <button
        type="button"
        disabled={!canSubmit}
        onClick={handlePrimaryClick}
        className={`w-full py-3.5 rounded-2xl text-sm font-extrabold tracking-wide transition flex items-center justify-center gap-2 shadow-lg cursor-pointer active:scale-[0.99] ${
          !canSubmit
            ? 'bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed shadow-none'
            : direction === 'HIGHER'
              // Оттенок 700, а не 600: белый текст на emerald-600 даёт 3.65:1,
              // на 700 — 5.9:1. Кнопка главная, экономить на читаемости нельзя.
              ? 'bg-emerald-700 hover:bg-emerald-600 text-white shadow-emerald-950/70'
              : direction === 'LOWER'
                ? 'bg-rose-700 hover:bg-rose-600 text-white shadow-rose-950/70'
                : 'bg-blue-700 hover:bg-blue-600 text-white shadow-blue-950/70'
        }`}
      >
        {submitting ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" />
            Фиксация на сервере…
          </>
        ) : riskLimitHit ? (
          'Дневной стоп-лимит · до завтра'
        ) : disabledReason ? (
          disabledReason
        ) : corridorExpired ? (
          'Обновление границ коридора…'
        ) : (
          <>
            Сделать прогноз ·{' '}
            {direction === 'HIGHER' ? 'Выше' : direction === 'LOWER' ? 'Ниже' : 'Коридор'} (
            {numericStake.toLocaleString('ru-RU')} б.)
          </>
        )}
      </button>

      {latestTick && (
        <div className="text-center text-[10px] text-slate-500 tabular-nums">
          Цена входа и расчёт определяются сервером · {symbol} · Тик #{latestTick.tickId}
        </div>
      )}

      {/* Optional Pocket-Tap Confirmation Sheet */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setConfirmOpen(false)}
        >
          <div
            className="w-full max-w-[420px] bg-[#0F172A] border border-slate-700 rounded-t-2xl sm:rounded-2xl p-4 space-y-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-600 rounded-full mx-auto sm:hidden" />
            <div>
              <h3 className="text-sm font-bold text-white">Подтверждение учебного прогноза</h3>
              <p className="text-[11px] text-slate-400">
                Защита от случайного нажатия (можно отключить в меню / Кабинете)
              </p>
            </div>
            <div className="bg-[#131C31] rounded-xl p-3 space-y-1.5 text-xs tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-400">Инструмент:</span>
                <strong className="text-white">{symbol}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Направление и срок:</span>
                <strong className="text-white">
                  {direction === 'HIGHER' ? '↑ Выше' : direction === 'LOWER' ? '↓ Ниже' : '⇄ Коридор'} · {durationLabel}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Ориентир цены:</span>
                <span className="font-mono text-slate-200">
                  {direction === 'CORRIDOR' && corridorQuote?.available
                    ? `[${corridorQuote.lower.toFixed(decimals)}; ${corridorQuote.upper.toFixed(decimals)}]`
                    : latestTick
                      ? latestTick.mid.toFixed(decimals)
                      : '—'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Сумма / Возврат:</span>
                <strong className="text-emerald-400">
                  {numericStake.toLocaleString('ru-RU')} б. → {potentialReturn.toLocaleString('ru-RU')} б.
                </strong>
              </div>
              <div className="flex justify-between text-[11px] pt-1 border-t border-slate-800">
                <span className="text-slate-400">Порог безубыточности:</span>
                <span className="text-amber-300 font-semibold">pₘᵢₙ = {breakevenPct}%</span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="py-2.5 rounded-xl bg-[#131C31] border border-slate-700 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => {
                  setConfirmOpen(false);
                  onSubmitForecast(numericStake, { tag, note: note.trim() || null });
                }}
                className="py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-extrabold text-white cursor-pointer"
              >
                Подтвердить
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
