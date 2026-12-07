import React, { useEffect, useMemo, useState } from 'react';
import {
  Download,
  TrendingUp,
  TrendingDown,
  MoveHorizontal,
  X,
  CheckCircle2,
  XCircle,
  RotateCcw,
  BarChart3,
  BookOpen,
  List,
  ShieldCheck,
} from 'lucide-react';
import { FORECAST_TAGS, Forecast, LedgerEntry } from '../types';
import { api, InstrumentWithTick } from '../api';
import { EmptyState } from '../brand/Illustration';
import { historyEmptyCopy } from '../utils/emptyStates';

interface HistoryViewProps {
  forecasts: Forecast[];
  summary: {
    total: number;
    wins: number;
    losses: number;
    refunds: number;
    winRatePct: number | null;
    breakevenPct: number;
    netPoints: number;
  };
  equityCurve: { ts: number; balance: number; opType: string }[];
  instruments: InstrumentWithTick[];
  ledgerCount: number;
  onForecastUpdated: (forecast: Forecast) => void;
}

type HistorySubTab = 'list' | 'analytics' | 'ledger';

const OP_LABELS: Record<string, string> = {
  INITIAL_GRANT: 'Стартовый баланс',
  DEBIT_STAKE: 'Открытие прогноза',
  CREDIT_PAYOUT: 'Выплата (верный)',
  REFUND_STAKE: 'Возврат баллов',
  REFUND_TIE: 'Возврат (равенство)',
  VOID_REFUND: 'Возврат (отмена)',
  BALANCE_RESET: 'Сброс баланса',
  MANAGER_CREDIT: 'Бонус от руководителя',
  MANAGER_DEBIT: 'Списание руководителем',
};

const FORECAST_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Открыт',
  SETTLING: 'Идёт расчёт',
  WON: 'Верный прогноз',
  LOST: 'Неверный прогноз',
  REFUNDED: 'Возврат (равенство цен)',
  VOIDED: 'Отмена (источник котировок недоступен)',
};

export const HistoryView: React.FC<HistoryViewProps> = ({
  forecasts,
  summary,
  equityCurve,
  instruments,
  ledgerCount,
  onForecastUpdated,
}) => {
  const [subTab, setSubTab] = useState<HistorySubTab>('list');
  const [symbolFilter, setSymbolFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [dirFilter, setDirFilter] = useState('ALL');
  const [selectedForecast, setSelectedForecast] = useState<Forecast | null>(null);
  const [reflectionDraft, setReflectionDraft] = useState('');
  const [reflectionSaving, setReflectionSaving] = useState(false);
  const [reflectionError, setReflectionError] = useState<string | null>(null);

  useEffect(() => {
    setReflectionDraft(selectedForecast?.reflection ?? '');
    setReflectionError(null);
  }, [selectedForecast?.id, selectedForecast?.reflection]);

  const saveReflection = async () => {
    if (!selectedForecast || reflectionSaving) return;
    setReflectionSaving(true);
    setReflectionError(null);
    try {
      const result = await api.saveForecastReflection(selectedForecast.id, reflectionDraft.trim());
      setSelectedForecast(result.forecast);
      onForecastUpdated(result.forecast);
    } catch (err) {
      setReflectionError((err as Error).message || 'Не удалось сохранить заметку.');
    } finally {
      setReflectionSaving(false);
    }
  };

  const [ledgerData, setLedgerData] = useState<{
    entries: LedgerEntry[];
    balance: number;
    reconciliationSum: number;
    integrityOk: boolean;
  } | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  useEffect(() => {
    if (subTab !== 'ledger') return;
    setLedgerLoading(true);
    api
      .getLedger()
      .then(setLedgerData)
      .catch(() => {})
      .finally(() => setLedgerLoading(false));
  }, [subTab, ledgerCount]);

  const decimalsMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const i of instruments) m[i.symbol] = i.decimals;
    return m;
  }, [instruments]);

  const filtered = useMemo(() => {
    return forecasts.filter((f) => {
      if (symbolFilter !== 'ALL' && f.symbol !== symbolFilter) return false;
      if (statusFilter !== 'ALL' && f.status !== statusFilter) return false;
      if (dirFilter !== 'ALL' && f.direction !== dirFilter) return false;
      return true;
    });
  }, [forecasts, symbolFilter, statusFilter, dirFilter]);

  // Analytics breakdown (by symbol, by direction, best win streak, max drawdown, realized EV)
  const analytics = useMemo(() => {
    const chrono = [...forecasts].reverse();
    let bestWinStreak = 0;
    let curWinStreak = 0;
    let totalStaked = 0;
    let totalNet = 0;

    for (const f of chrono) {
      totalStaked += f.stake;
      totalNet += f.netDelta;
      if (f.status === 'WON') {
        curWinStreak++;
        if (curWinStreak > bestWinStreak) bestWinStreak = curWinStreak;
      } else if (f.status === 'LOST') {
        curWinStreak = 0;
      }
    }

    let peak = equityCurve[0]?.balance ?? 10000;
    let maxDrawdown = 0;
    for (const pt of equityCurve) {
      if (pt.balance > peak) peak = pt.balance;
      const dd = peak - pt.balance;
      if (dd > maxDrawdown) maxDrawdown = dd;
    }

    const bySymbolMap = new Map<string, { symbol: string; total: number; wins: number; net: number }>();
    const byDirMap = new Map<string, { dir: string; total: number; wins: number; net: number }>();

    for (const f of forecasts) {
      const s = bySymbolMap.get(f.symbol) || { symbol: f.symbol, total: 0, wins: 0, net: 0 };
      s.total++;
      if (f.status === 'WON') s.wins++;
      s.net = Math.round((s.net + f.netDelta) * 100) / 100;
      bySymbolMap.set(f.symbol, s);

      const d = byDirMap.get(f.direction) || { dir: f.direction, total: 0, wins: 0, net: 0 };
      d.total++;
      if (f.status === 'WON') d.wins++;
      d.net = Math.round((d.net + f.netDelta) * 100) / 100;
      byDirMap.set(f.direction, d);
    }

    // Разрезы: срок экспирации, тег дневника, торговая сессия
    type Row = { key: string; label: string; total: number; wins: number; net: number };
    const bucket = (map: Map<string, Row>, key: string, label: string, f: Forecast) => {
      const row = map.get(key) || { key, label, total: 0, wins: 0, net: 0 };
      row.total += 1;
      if (f.status === 'WON') row.wins += 1;
      row.net = Math.round((row.net + f.netDelta) * 100) / 100;
      map.set(key, row);
    };

    const byDurationMap = new Map<string, Row>();
    const byTagMap = new Map<string, Row>();
    const bySessionMap = new Map<string, Row>();

    for (const f of forecasts) {
      const durLabel = f.durationSec < 3600 ? `${Math.round(f.durationSec / 60)} мин` : `${f.durationSec / 3600} ч`;
      bucket(byDurationMap, String(f.durationSec), f.durationSec < 60 ? `${f.durationSec} с` : durLabel, f);

      const tagLabel = FORECAST_TAGS.find((t) => t.code === f.tag)?.label;
      bucket(byTagMap, f.tag || 'NONE', tagLabel || 'Без тега', f);

      const hour = new Date(f.openedAt).getUTCHours();
      const session = hour < 7 ? 'Азия' : hour < 12 ? 'Лондон' : hour < 21 ? 'Нью-Йорк' : 'Поздняя';
      bucket(bySessionMap, session, session, f);
    }

    const sortRows = (m: Map<string, Row>) => [...m.values()].sort((a, b) => b.total - a.total);

    const roiPct = totalStaked > 0 ? Math.round((totalNet / totalStaked) * 1000) / 10 : null;

    return {
      bestWinStreak,
      maxDrawdown: Math.round(maxDrawdown * 100) / 100,
      roiPct,
      bySymbol: [...bySymbolMap.values()].sort((a, b) => b.total - a.total),
      byDir: ['HIGHER', 'CORRIDOR', 'LOWER'].map(
        (dir) => byDirMap.get(dir) || { dir, total: 0, wins: 0, net: 0 },
      ),
      byDuration: sortRows(byDurationMap),
      byTag: sortRows(byTagMap),
      bySession: sortRows(bySessionMap),
    };
  }, [forecasts, equityCurve]);

  const equitySvg = useMemo(() => {
    if (equityCurve.length < 2) return null;
    const vals = equityCurve.map((p) => p.balance);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const range = Math.max(max - min, 100);
    const w = 340;
    const h = 72;
    const pts = equityCurve
      .map((p, i) => {
        const x = (i / (equityCurve.length - 1)) * (w - 8) + 4;
        const y = h - 8 - ((p.balance - min) / range) * (h - 16);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const lastUp = vals[vals.length - 1] >= vals[0];
    return { pts, w, h, color: lastUp ? '#10B981' : '#EF4444', min, max };
  }, [equityCurve]);

  return (
    <div className="p-3 space-y-3 pb-6">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-3 gap-2">
        <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-2.5">
          <div className="text-[10px] text-slate-400">Всего прогнозов</div>
          <div className="text-base font-extrabold text-white tabular-nums mt-0.5">
            {summary.total}
          </div>
          <div className="text-[10px] text-slate-500 tabular-nums">
            +{summary.wins} / −{summary.losses}
          </div>
        </div>

        <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-2.5">
          <div className="text-[10px] text-slate-400">Доля верных</div>
          <div
            className={`text-base font-extrabold tabular-nums mt-0.5 ${
              summary.winRatePct === null
                ? 'text-slate-300'
                : summary.winRatePct >= summary.breakevenPct
                  ? 'text-emerald-400'
                  : 'text-amber-300'
            }`}
          >
            {summary.winRatePct !== null ? `${summary.winRatePct}%` : '—'}
          </div>
          <div className="text-[10px] text-slate-500 tabular-nums">
            Порог: {summary.breakevenPct}%
          </div>
        </div>

        <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-2.5">
          <div className="text-[10px] text-slate-400">Итог баллов</div>
          <div
            className={`text-base font-extrabold tabular-nums mt-0.5 ${
              summary.netPoints >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {summary.netPoints >= 0 ? '+' : ''}
            {summary.netPoints.toLocaleString('ru-RU')}
          </div>
          <div className="text-[10px] text-slate-500">Виртуальные б.</div>
        </div>
      </div>

      {/* Equity Curve */}
      {equitySvg && (
        <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-3">
          <div className="flex items-center justify-between mb-1.5 text-[11px]">
            <span className="font-bold text-slate-200">Кривая виртуального баланса</span>
            <span className="text-slate-400 tabular-nums font-mono text-[10px]">
              {equitySvg.min.toLocaleString('ru-RU')} – {equitySvg.max.toLocaleString('ru-RU')} б.
            </span>
          </div>
          <svg viewBox={`0 0 ${equitySvg.w} ${equitySvg.h}`} className="w-full h-18">
            <polyline
              fill="none"
              stroke={equitySvg.color}
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={equitySvg.pts}
            />
          </svg>
        </div>
      )}

      {/* Sub-tab Switcher: Сделки · Аналитика · Журнал (Ledger) */}
      <div className="grid grid-cols-3 gap-1 bg-[#131C31] p-1 rounded-xl border border-slate-800">
        {[
          { id: 'list' as const, label: 'Сделки', icon: List },
          { id: 'analytics' as const, label: 'Аналитика', icon: BarChart3 },
          { id: 'ledger' as const, label: 'Журнал', icon: BookOpen },
        ].map((tab) => {
          const Icon = tab.icon;
          const on = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                on ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* SUB-TAB 1: DEALS LIST */}
      {subTab === 'list' && (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {['ALL', 'WON', 'LOST', 'REFUNDED', 'VOIDED'].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition cursor-pointer shrink-0 ${
                    statusFilter === st
                      ? 'bg-blue-600 text-white'
                      : 'bg-[#131C31] text-slate-400 border border-slate-800'
                  }`}
                >
                  {st === 'ALL'
                    ? 'Все'
                    : st === 'WON'
                      ? 'Верные'
                      : st === 'LOST'
                        ? 'Неверные'
                        : st === 'REFUNDED'
                          ? 'Возврат'
                          : 'Отмена'}
                </button>
              ))}
            </div>

            <a
              href="/api/v1/forecasts/export.csv"
              download="opciya-history.csv"
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#131C31] hover:bg-[#1B2640] border border-slate-700 text-[11px] font-bold text-blue-300 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </a>
          </div>

          {/* Direction + Symbol Filters */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {[
              { id: 'ALL', label: 'Все типы' },
              { id: 'HIGHER', label: '↑ Выше' },
              { id: 'CORRIDOR', label: '⇄ Коридор' },
              { id: 'LOWER', label: '↓ Ниже' },
            ].map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDirFilter(d.id)}
                className={`flex min-h-7 items-center px-2 py-1 rounded-lg text-[10.5px] font-semibold transition cursor-pointer shrink-0 ${
                  dirFilter === d.id
                    ? 'bg-indigo-600/40 text-indigo-200 border border-indigo-500/60'
                    : 'bg-[#131C31] text-slate-400 border border-slate-800'
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {['ALL', ...instruments.map((i) => i.symbol)].map((sym) => (
              <button
                key={sym}
                type="button"
                onClick={() => setSymbolFilter(sym)}
                className={`flex min-h-7 items-center px-2 py-1 rounded-lg text-[10.5px] font-semibold transition cursor-pointer shrink-0 ${
                  symbolFilter === sym
                    ? 'bg-slate-700 text-white'
                    : 'bg-[#131C31] text-slate-400 border border-slate-800'
                }`}
              >
                {sym === 'ALL' ? 'Все инструменты' : sym}
              </button>
            ))}
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              variant="history"
              {...historyEmptyCopy({
                total: forecasts.length,
                symbolFilter,
                statusFilter,
                dirFilter,
              })}
              action={
                symbolFilter !== 'ALL' || statusFilter !== 'ALL' || dirFilter !== 'ALL'
                  ? {
                      label: 'Показать все прогнозы',
                      onClick: () => {
                        setSymbolFilter('ALL');
                        setStatusFilter('ALL');
                        setDirFilter('ALL');
                      },
                    }
                  : undefined
              }
            />
          ) : (
            <div className="space-y-2">
              {filtered.map((f) => {
                const dec = decimalsMap[f.symbol] ?? 5;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSelectedForecast(f)}
                    className="card-elevated w-full text-left bg-[#131C31] hover:brightness-110 border border-slate-800 rounded-2xl p-3 transition cursor-pointer active:scale-[0.99]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                            f.direction === 'HIGHER'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : f.direction === 'LOWER'
                                ? 'bg-rose-500/15 text-rose-400'
                                : 'bg-blue-500/15 text-blue-400'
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
                            <span className="text-[10px] text-slate-400">
                              {f.durationSec < 60 ? `${f.durationSec}с` : `${f.durationSec / 60}м`}
                            </span>
                            {f.tag && (
                              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                                {FORECAST_TAGS.find((t) => t.code === f.tag)?.label ?? f.tag}
                              </span>
                            )}
                          </div>
                          <div className="text-[10.5px] font-mono tabular-nums text-slate-400 truncate">
                            {f.p0.toFixed(dec)} → {f.pEnd !== null ? f.pEnd.toFixed(dec) : '—'}
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className={`text-xs font-extrabold tabular-nums ${
                            f.status === 'WON'
                              ? 'text-emerald-400'
                              : f.status === 'LOST'
                                ? 'text-rose-400'
                                : 'text-slate-300'
                          }`}
                        >
                          {f.netDelta > 0 ? '+' : ''}
                          {f.netDelta.toLocaleString('ru-RU')} б.
                        </div>
                        <div className="text-[10px] text-slate-500 tabular-nums">
                          {new Date(f.settledAt || f.openedAt).toLocaleTimeString('ru-RU', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* SUB-TAB 2: ANALYTICS BREAKDOWN */}
      {subTab === 'analytics' && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2 tabular-nums">
            <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-2.5">
              <div className="text-[10px] text-slate-400">Лучшая серия</div>
              <div className="text-base font-extrabold text-emerald-400 mt-0.5">
                {analytics.bestWinStreak}
              </div>
              <div className="text-[9.5px] text-slate-500">верных подряд</div>
            </div>
            <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-2.5">
              <div className="text-[10px] text-slate-400">Макс. просадка</div>
              <div className="text-base font-extrabold text-rose-400 mt-0.5">
                −{analytics.maxDrawdown.toLocaleString('ru-RU')}
              </div>
              <div className="text-[9.5px] text-slate-500">баллов от пика</div>
            </div>
            <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-2.5">
              <div className="text-[10px] text-slate-400">Факт. EV (ROI)</div>
              <div
                className={`text-base font-extrabold mt-0.5 ${
                  analytics.roiPct === null
                    ? 'text-slate-300'
                    : analytics.roiPct >= 0
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                }`}
              >
                {analytics.roiPct !== null ? `${analytics.roiPct > 0 ? '+' : ''}${analytics.roiPct}%` : '—'}
              </div>
              <div className="text-[9.5px] text-slate-500">при 50%: −10%</div>
            </div>
          </div>

          {/* Breakdown by Direction */}
          <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-3 space-y-2">
            <div className="text-xs font-bold text-white">Разбивка по типам прогноза</div>
            {analytics.byDir.map((row) => {
              const wr = row.total > 0 ? Math.round((row.wins / row.total) * 100) : 0;
              const label =
                row.dir === 'HIGHER' ? '↑ Выше' : row.dir === 'LOWER' ? '↓ Ниже' : '⇄ Коридор';
              return (
                <div key={row.dir} className="space-y-1 text-[11px] tabular-nums">
                  <div className="flex justify-between">
                    <span className="font-semibold text-slate-200">
                      {label} ({row.total})
                    </span>
                    <span className="text-slate-400">
                      {row.total > 0 ? `${wr}% верных` : 'нет сделок'} ·{' '}
                      <strong className={row.net >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {row.net > 0 ? '+' : ''}
                        {row.net} б.
                      </strong>
                    </span>
                  </div>
                  <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        wr >= 55.6 ? 'bg-emerald-500' : 'bg-blue-500'
                      }`}
                      style={{ width: `${wr}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Breakdown by Duration / Tag / Session (дневник прогнозов) */}
          {[
            { title: 'По срокам экспирации', rows: analytics.byDuration },
            { title: 'По тегам дневника', rows: analytics.byTag },
            { title: 'По торговым сессиям (UTC)', rows: analytics.bySession },
          ].map((block) => (
            <div key={block.title} className="bg-[#131C31] border border-slate-800 rounded-2xl p-3 space-y-1.5">
              <div className="text-xs font-bold text-white">{block.title}</div>
              {block.rows.length === 0 ? (
                <div className="text-[11px] text-slate-500">
                  Пока нет рассчитанных прогнозов — разрез появится после первой серии.
                </div>
              ) : (
                block.rows.map((row) => {
                  const wr = row.total > 0 ? Math.round((row.wins / row.total) * 100) : 0;
                  return (
                    <div key={row.key} className="flex justify-between text-[11px] tabular-nums">
                      <span className="text-slate-300">
                        {row.label} <span className="text-slate-500">({row.total})</span>
                      </span>
                      <span className="text-slate-400">
                        <span className={wr >= 56 ? 'text-emerald-400' : 'text-slate-300'}>{wr}%</span>
                        {' · '}
                        <strong className={row.net >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          {row.net > 0 ? '+' : ''}
                          {row.net} б.
                        </strong>
                      </span>
                    </div>
                  );
                })
              )}
              <div className="text-[9.5px] text-slate-500">
                Порог безубыточности при k = 0,8 — 55,6% верных. Меньше 50 сделок в разрезе — статистика
                ориентировочная.
              </div>
            </div>
          ))}

          {/* Breakdown by Instrument */}
          <div className="bg-[#131C31] border border-slate-800 rounded-2xl p-3 space-y-2">
            <div className="text-xs font-bold text-white">Разбивка по инструментам</div>
            {analytics.bySymbol.length === 0 ? (
              <div className="text-[11px] text-slate-500">
                Появится после завершения первого прогноза.
              </div>
            ) : (
              analytics.bySymbol.map((row) => {
                const wr = row.total > 0 ? Math.round((row.wins / row.total) * 100) : 0;
                return (
                  <div
                    key={row.symbol}
                    className="flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-2.5 py-2 text-[11px] tabular-nums"
                  >
                    <div>
                      <strong className="text-white">{row.symbol}</strong>
                      <span className="text-slate-400 ml-2">
                        {row.wins}/{row.total} ({wr}%)
                      </span>
                    </div>
                    <strong className={row.net >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {row.net > 0 ? '+' : ''}
                      {row.net} б.
                    </strong>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 3: APPEND-ONLY BALANCE LEDGER */}
      {subTab === 'ledger' && (
        <div className="space-y-2.5">
          {ledgerData && (
            <div className="flex items-center justify-between bg-emerald-950/35 border border-emerald-800/50 rounded-2xl px-3 py-2 text-[11px]">
              <span className="flex items-center gap-1.5 font-bold text-emerald-300">
                <ShieldCheck className="w-4 h-4" />
                Append-only журнал (сверка целостности)
              </span>
              <span className="font-mono tabular-nums font-bold text-emerald-200">
                {ledgerData.integrityOk ? 'OK' : 'ERR'} · {ledgerData.balance.toLocaleString('ru-RU')} б.
              </span>
            </div>
          )}

          {ledgerLoading ? (
            <div className="text-center py-6 text-xs text-slate-400">Загрузка журнала…</div>
          ) : (
            <div className="space-y-1.5">
              {(ledgerData?.entries || []).map((e) => (
                <div
                  key={e.id}
                  className="bg-[#131C31] border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[11px] tabular-nums"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-slate-200 truncate">
                      #{e.id} · {OP_LABELS[e.opType] || e.opType}
                    </div>
                    <div className="text-[10px] text-slate-400 truncate">{e.note}</div>
                    <div className="text-[9.5px] font-mono text-slate-500">
                      {new Date(e.createdAt).toLocaleString('ru-RU')}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`font-extrabold ${
                        e.delta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {e.delta > 0 ? '+' : ''}
                      {e.delta.toLocaleString('ru-RU')} б.
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      Баланс: {e.balanceAfter.toLocaleString('ru-RU')}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Settlement Detail Audit Modal */}
      {selectedForecast && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedForecast(null)}
        >
          <div
            className="w-full max-w-[430px] bg-[#0F172A] border border-slate-700 rounded-t-2xl sm:rounded-2xl p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {selectedForecast.status === 'WON' ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                ) : selectedForecast.status === 'LOST' ? (
                  <XCircle className="w-5 h-5 text-rose-400" />
                ) : (
                  <RotateCcw className="w-5 h-5 text-slate-300" />
                )}
                <h3 className="text-sm font-bold text-white">
                  Карточка расчёта · {selectedForecast.symbol}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedForecast(null)}
                aria-label="Закрыть подробности прогноза"
                className="flex min-h-7 min-w-7 items-center justify-center p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#131C31] rounded-xl p-3 space-y-1.5 text-xs tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-400">Статус:</span>
                <span className="font-bold text-white">
                  {FORECAST_STATUS_LABELS[selectedForecast.status] ?? selectedForecast.status}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Тип и сумма:</span>
                <span className="font-semibold text-slate-200">
                  {selectedForecast.direction} · {selectedForecast.stake} б. (k = {selectedForecast.payoutK})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Цена входа P₀:</span>
                <span className="font-mono text-white">
                  {selectedForecast.p0.toFixed(decimalsMap[selectedForecast.symbol] ?? 5)} (тик #
                  {selectedForecast.entryTickId})
                </span>
              </div>
              {selectedForecast.direction === 'CORRIDOR' && (
                <div className="flex justify-between">
                  <span className="text-slate-400">Границы [L; U]:</span>
                  <span className="font-mono text-blue-300">
                    [{selectedForecast.lowerBound?.toFixed(decimalsMap[selectedForecast.symbol] ?? 5)};{' '}
                    {selectedForecast.upperBound?.toFixed(decimalsMap[selectedForecast.symbol] ?? 5)}]
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-400">Цена расчёта P_end:</span>
                <span className="font-mono text-white">
                  {selectedForecast.pEnd?.toFixed(decimalsMap[selectedForecast.symbol] ?? 5)} (тик #
                  {selectedForecast.settlementTickId})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Открыт (UTC):</span>
                <span className="font-mono text-[11px] text-slate-300">
                  {new Date(selectedForecast.openedAt).toISOString()}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Экспирация (UTC):</span>
                <span className="font-mono text-[11px] text-slate-300">
                  {new Date(selectedForecast.expiresAt).toISOString()}
                </span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-slate-800">
                <span className="text-slate-300 font-semibold">Итог в журнале баллов:</span>
                <span
                  className={`font-extrabold ${
                    selectedForecast.netDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {selectedForecast.netDelta > 0 ? '+' : ''}
                  {selectedForecast.netDelta} б.
                </span>
              </div>
            </div>

            {selectedForecast.status !== 'OPEN' && selectedForecast.status !== 'SETTLING' && (
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveReflection();
                }}
              >
                <label htmlFor={`history-reflection-${selectedForecast.id}`} className="block text-[11px] font-bold text-slate-200">
                  Что вы заметили? <span className="font-normal text-slate-500">(необязательно)</span>
                </label>
                <textarea
                  id={`history-reflection-${selectedForecast.id}`}
                  value={reflectionDraft}
                  onChange={(event) => setReflectionDraft(event.target.value.slice(0, 240))}
                  rows={2}
                  maxLength={240}
                  placeholder="Короткая заметка для будущего разбора…"
                  className="w-full resize-y rounded-xl border border-slate-700 bg-[#0B1120] px-3 py-2 text-[11px] leading-relaxed text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/25"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[9.5px] text-slate-500">Заметка видна только вам · {reflectionDraft.length}/240</span>
                  <button
                    type="submit"
                    disabled={!selectedForecast || reflectionSaving || reflectionDraft.trim() === (selectedForecast.reflection ?? '')}
                    className="min-h-8 rounded-lg bg-sky-700 px-2.5 py-1.5 text-[10.5px] font-bold text-white hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {reflectionSaving ? 'Сохраняем…' : 'Сохранить'}
                  </button>
                </div>
                {reflectionError && <p role="alert" className="text-[10.5px] text-rose-300">{reflectionError}</p>}
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
