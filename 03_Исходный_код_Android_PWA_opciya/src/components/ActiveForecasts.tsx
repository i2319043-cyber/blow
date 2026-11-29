import React, { useEffect, useState } from 'react';
import { Timer, TrendingUp, TrendingDown, MoveHorizontal } from 'lucide-react';
import { Forecast, MarketTick } from '../types';
import { InstrumentWithTick } from '../api';
import { serverNow } from '../utils/serverTime';

interface ActiveForecastsProps {
  forecasts: Forecast[];
  instruments: InstrumentWithTick[];
  ticksMap: Record<string, MarketTick>;
  onSelectSymbol: (symbol: string) => void;
}

function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const ActiveForecasts: React.FC<ActiveForecastsProps> = ({
  forecasts,
  instruments,
  ticksMap,
  onSelectSymbol,
}) => {
  // Таймер идёт по СЕРВЕРНОМУ времени: часы телефона могут отставать/спешить
  const [now, setNow] = useState(serverNow());

  useEffect(() => {
    if (forecasts.length === 0) return;
    setNow(serverNow());
    const t = setInterval(() => setNow(serverNow()), 250);
    return () => clearInterval(t);
  }, [forecasts.length]);

  if (forecasts.length === 0) return null;

  return (
    <section className="px-3 py-2 bg-[#0F172A] border-b border-slate-800/80">
      <div className="flex items-center justify-between mb-1.5">
        <span className="flex items-center gap-1.5 text-[11px] font-bold text-blue-300 uppercase tracking-wider">
          <Timer className="w-3.5 h-3.5" />
          Активные прогнозы ({forecasts.length})
        </span>
        <span className="text-[10px] text-slate-400">Расчёт на сервере</span>
      </div>

      <div className="space-y-1.5">
        {forecasts.map((f) => {
          const inst = instruments.find((i) => i.symbol === f.symbol);
          const decimals = inst?.decimals ?? 5;
          const pipSize = inst?.pipSize ?? 0.0001;
          const curPrice = ticksMap[f.symbol]?.mid ?? f.p0;
          const remaining = f.expiresAt - now;
          const totalDuration = f.durationSec * 1000;
          const pct = Math.max(0, Math.min(100, (remaining / totalDuration) * 100));

          let inMoney = false;
          let isTie = false;
          if (f.direction === 'HIGHER') {
            inMoney = curPrice > f.p0;
            isTie = curPrice === f.p0;
          } else if (f.direction === 'LOWER') {
            inMoney = curPrice < f.p0;
            isTie = curPrice === f.p0;
          } else if (f.lowerBound !== null && f.upperBound !== null) {
            inMoney = curPrice >= f.lowerBound && curPrice <= f.upperBound;
          }

          const diffPips = ((curPrice - f.p0) / pipSize).toFixed(1);

          return (
            <button
              key={f.id}
              type="button"
              onClick={() => onSelectSymbol(f.symbol)}
              className="w-full text-left bg-[#131C31] hover:bg-[#1B2640] border border-slate-700/70 rounded-xl p-2.5 transition cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                      f.direction === 'HIGHER'
                        ? 'bg-emerald-500/20 text-emerald-400'
                        : f.direction === 'LOWER'
                          ? 'bg-rose-500/20 text-rose-400'
                          : 'bg-blue-500/20 text-blue-400'
                    }`}
                  >
                    {f.direction === 'HIGHER' ? (
                      <TrendingUp className="w-4 h-4" />
                    ) : f.direction === 'LOWER' ? (
                      <TrendingDown className="w-4 h-4" />
                    ) : (
                      <MoveHorizontal className="w-4 h-4" />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-white">{f.symbol}</span>
                      <span className="text-[10.5px] font-semibold text-slate-300 tabular-nums">
                        {f.stake} б.
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono tabular-nums truncate">
                      {f.direction === 'CORRIDOR' && f.lowerBound !== null && f.upperBound !== null
                        ? `[${f.lowerBound.toFixed(decimals)} ; ${f.upperBound.toFixed(decimals)}]`
                        : `Вход ${f.p0.toFixed(decimals)} → ${curPrice.toFixed(decimals)} (${Number(diffPips) >= 0 ? '+' : ''}${diffPips} п.)`}
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="text-xs font-mono font-bold text-white tabular-nums">
                    {remaining > 0 ? formatCountdown(remaining) : 'Расчёт…'}
                  </div>
                  <span
                    className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                      isTie
                        ? 'bg-slate-700 text-slate-200'
                        : inMoney
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {isTie ? 'Ничья' : inMoney ? 'В зоне' : 'Вне зоны'}
                  </span>
                </div>
              </div>

              <div className="mt-2 h-1 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    inMoney ? 'bg-emerald-500' : 'bg-blue-500'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
