import React, { useMemo, useState } from 'react';
import {
  Zap,
  TrendingUp,
  TrendingDown,
  MoveHorizontal,
  ArrowUpRight,
  Info,
  CheckCircle2,
  XCircle,
  Clock,
} from 'lucide-react';
import { Direction, MarketSignal } from '../types';
import { InstrumentWithTick } from '../api';
import { EmptyState } from '../brand/Illustration';
import { signalsEmptyCopy } from '../utils/emptyStates';

interface SignalsViewProps {
  signals: MarketSignal[];
  instruments: InstrumentWithTick[];
  onOpenOnChart: (symbol: string, durationSec: number, direction: Direction) => void;
}

export const SignalsView: React.FC<SignalsViewProps> = ({
  signals,
  instruments,
  onOpenOnChart,
}) => {
  const [symbolFilter, setSymbolFilter] = useState<string>('ALL');
  const [dirFilter, setDirFilter] = useState<string>('ALL');

  const filtered = useMemo(() => {
    return signals.filter((s) => {
      if (symbolFilter !== 'ALL' && s.symbol !== symbolFilter) return false;
      if (dirFilter !== 'ALL' && s.direction !== dirFilter) return false;
      return true;
    });
  }, [signals, symbolFilter, dirFilter]);

  const decimalsMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const i of instruments) m[i.symbol] = i.decimals;
    return m;
  }, [instruments]);

  return (
    <div className="p-3 space-y-3 pb-6">
      {/* Honest Disclaimer Banner (TZ Sec. 4 / 5.3) */}
      <div className="bg-blue-950/40 border border-blue-800/60 rounded-2xl p-3 flex items-start gap-2.5">
        <Info className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
        <div className="text-[11px] text-slate-300 leading-relaxed">
          <strong className="text-blue-200">Учебные алгоритмические сигналы (бесплатно)</strong> —
          рассчитываются сервером строго по закрытым свечам без перерисовки. Не гарантируют исход и
          не являются инвестиционной рекомендацией. Неудачные сигналы не удаляются.
        </div>
      </div>

      {/* Filters */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {['ALL', ...instruments.map((i) => i.symbol)].map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => setSymbolFilter(sym)}
              className={`flex min-h-7 items-center px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition cursor-pointer shrink-0 ${
                symbolFilter === sym
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#131C31] text-slate-400 border border-slate-800'
              }`}
            >
              {sym === 'ALL' ? 'Все пары' : sym}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {[
            { id: 'ALL', label: 'Все типы' },
            { id: 'HIGHER', label: '↑ Выше' },
            { id: 'LOWER', label: '↓ Ниже' },
            { id: 'CORRIDOR', label: '⇄ Коридор' },
          ].map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setDirFilter(d.id)}
              className={`min-h-7 py-1.5 rounded-xl text-[11px] font-semibold transition cursor-pointer ${
                dirFilter === d.id
                  ? 'bg-slate-700 text-white border border-slate-500'
                  : 'bg-[#131C31] text-slate-400 border border-slate-800'
              }`}
            >
              {d.label}
            </button>
          ))}
        </div>
      </div>

      {/* Signals List */}
      {filtered.length === 0 ? (
        <EmptyState
          variant="signals"
          {...signalsEmptyCopy({ total: signals.length, symbolFilter, dirFilter })}
          action={
            symbolFilter !== 'ALL' || dirFilter !== 'ALL'
              ? {
                  label: 'Сбросить фильтры',
                  onClick: () => {
                    setSymbolFilter('ALL');
                    setDirFilter('ALL');
                  },
                }
              : undefined
          }
        />
      ) : (
        <div className="space-y-2.5">
          {filtered.slice(0, 30).map((sig) => {
            const dec = decimalsMap[sig.symbol] ?? 5;
            const isPending = sig.outcome === 'PENDING';
            const durationMin = Math.round(sig.durationSec / 60);

            return (
              <article
                key={sig.id}
                className="bg-[#131C31] border border-slate-800 rounded-2xl p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                        sig.direction === 'HIGHER'
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : sig.direction === 'LOWER'
                            ? 'bg-rose-500/20 text-rose-400'
                            : 'bg-blue-500/20 text-blue-400'
                      }`}
                    >
                      {sig.direction === 'HIGHER' ? (
                        <TrendingUp className="w-4 h-4" />
                      ) : sig.direction === 'LOWER' ? (
                        <TrendingDown className="w-4 h-4" />
                      ) : (
                        <MoveHorizontal className="w-4 h-4" />
                      )}
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-bold text-white">{sig.symbol}</span>
                        <span className="text-[10.5px] font-bold px-1.5 py-0.5 rounded bg-slate-800 text-blue-300">
                          {durationMin} мин
                        </span>
                        <span className="text-[10px] text-slate-500">{sig.strategyVersion}</span>
                      </div>
                      <div className="text-[11px] text-slate-400">{sig.strategyName}</div>
                    </div>
                  </div>

                  {/* Outcome status pill */}
                  {isPending ? (
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      <Clock className="w-3 h-3" />
                      Активен
                    </span>
                  ) : sig.outcome === 'WON' ? (
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300">
                      <CheckCircle2 className="w-3 h-3" />
                      Сбылся
                    </span>
                  ) : sig.outcome === 'LOST' ? (
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300">
                      <XCircle className="w-3 h-3" />
                      Не сбылся
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-700 text-slate-300">
                      Ничья
                    </span>
                  )}
                </div>

                <p className="text-[11.5px] text-slate-300 leading-snug">{sig.reasonText}</p>

                <div className="flex items-center justify-between text-[10.5px] text-slate-400 font-mono tabular-nums bg-[#0B1120]/70 rounded-xl px-2.5 py-1.5">
                  <span>Цена: {sig.entryPrice.toFixed(dec)}</span>
                  {sig.pEnd !== null && <span>Итог: {sig.pEnd.toFixed(dec)}</span>}
                  <span>
                    {new Date(sig.publishedAt).toLocaleTimeString('ru-RU', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>

                {/* Honest Statistics Block (TZ Sec. 5.3: N >= 50 & Wilson CI) */}
                <div className="bg-[#0B1120] border border-slate-800/80 rounded-xl p-2 text-[10.5px] space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 flex items-center gap-1">
                      <Zap className="w-3 h-3 text-amber-400" />
                      Честная статистика ({sig.stats.periodLabel})
                    </span>
                    <span className="text-slate-500 tabular-nums">
                      Порог pₘᵢₙ: {sig.stats.breakevenPct}%
                    </span>
                  </div>

                  {sig.stats.enoughData && sig.stats.winRatePct !== null ? (
                    <div className="flex items-center justify-between tabular-nums">
                      <span className="font-bold text-white">
                        Верных: {sig.stats.winRatePct}% ({sig.stats.wins} из {sig.stats.total})
                      </span>
                      <span className="text-slate-400">
                        95% CI: [{sig.stats.wilsonLowPct}%; {sig.stats.wilsonHighPct}%]
                      </span>
                    </div>
                  ) : (
                    <div className="text-amber-300/90 tabular-nums">
                      Недостаточно данных ({sig.stats.total} из {sig.stats.minSampleRequired}{' '}
                      наблюдений для статистической оценки)
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onOpenOnChart(sig.symbol, sig.durationSec, sig.direction)}
                  className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-xs font-bold text-blue-300 transition cursor-pointer"
                >
                  Открыть на графике
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
