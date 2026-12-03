import React, { useState } from 'react';
import { X, BookOpen, Calculator, TrendingUp, MoveHorizontal, Activity, CheckCircle2, Circle } from 'lucide-react';
import { DEFAULT_PAYOUT_K } from '../types';

interface EducationModalProps {
  open: boolean;
  onClose: () => void;
}

const CHECKLIST_KEY = 'opciya_checklist_v1';

const CHECKLIST_ITEMS: { id: string; title: string; hint: string }[] = [
  { id: 'ev', title: 'Понять порог безубыточности', hint: 'При k = 0,80 нужно ≥ 55,6 % верных прогнозов — иначе EV отрицательное.' },
  { id: 'limit', title: 'Задать дневной стоп-лимит', hint: 'Кабинет → «Дневной стоп-лимит». При достижении новые прогнозы блокируются до конца дня (UTC).' },
  { id: 'tag', title: 'Сделать 10 прогнозов с причиной входа', hint: 'Чипы SIGNAL / TREND / LEVEL / RANGE / TEST — так аналитика в Истории покажет, что реально работает.' },
  { id: 'review', title: 'Разобрать аналитику в Истории', hint: 'Разрезы по сроку, тегу и торговой сессии; ищите сегменты с точностью выше 55,6 %.' },
  { id: 'ledger', title: 'Сверить ledger', hint: 'Кабинет → журнал операций. Записи append-only: баланс всегда объясним.' },
  { id: 'protect', title: 'Защитить вход', hint: 'PIN-код, виброотклик и уведомления о расчётах — чтобы не пропустить экспирацию.' },
];

function loadChecklist(): string[] {
  try {
    const raw = localStorage.getItem(CHECKLIST_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

export const EducationModal: React.FC<EducationModalProps> = ({ open, onClose }) => {
  const [tab, setTab] = useState<'calc' | 'guide' | 'checklist'>('calc');
  const [done, setDone] = useState<string[]>(loadChecklist);
  const [accuracyPct, setAccuracyPct] = useState<number>(56);
  const [stake, setStake] = useState<number>(500);
  const [count, setCount] = useState<number>(100);

  if (!open) return null;

  const p = accuracyPct / 100;
  const k = DEFAULT_PAYOUT_K; // 0.80
  const evPerTradePct = Math.round((p * k - (1 - p)) * 1000) / 10;
  const expectedNet = Math.round(count * stake * (p * k - (1 - p)));
  const breakevenPct = Math.round((1 / (1 + k)) * 1000) / 10;
  // Approximate probability of 5 consecutive losses at least once in 100 trades
  const loss5StreakRisk = Math.min(99, Math.round((1 - Math.pow(1 - Math.pow(1 - p, 5), Math.max(1, count - 4))) * 100));

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="education-title"
        className="w-full max-w-[430px] max-h-[86vh] overflow-y-auto bg-[#0F172A] border border-slate-700 rounded-t-2xl sm:rounded-2xl p-4 space-y-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-slate-600 rounded-full mx-auto sm:hidden" />
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-blue-400" />
            <h2 id="education-title" className="text-sm font-bold text-white">Обучение и калькулятор EV</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть обучение"
            className="flex min-h-7 min-w-7 items-center justify-center p-1 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="grid grid-cols-3 gap-1 bg-[#131C31] p-1 rounded-xl border border-slate-800">
          <button
            type="button"
            onClick={() => setTab('calc')}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer ${
              tab === 'calc' ? 'bg-blue-600 text-white' : 'text-slate-400'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            Калькулятор EV
          </button>
          <button
            type="button"
            onClick={() => setTab('guide')}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer ${
              tab === 'guide' ? 'bg-blue-600 text-white' : 'text-slate-400'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Шпаргалка
          </button>
          <button
            type="button"
            onClick={() => setTab('checklist')}
            className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11.5px] font-bold cursor-pointer ${
              tab === 'checklist' ? 'bg-blue-600 text-white' : 'text-slate-400'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Чек-лист
          </button>
        </div>

        {tab === 'calc' ? (
          <div className="space-y-3">
            <div className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3 space-y-2.5">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-300 font-semibold">Доля верных прогнозов (p)</span>
                  <strong
                    className={`tabular-nums ${
                      accuracyPct >= breakevenPct ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {accuracyPct}%
                  </strong>
                </div>
                {/* Ползунок без подписи — «critical» в axe: диапазон не читается
                    скренридером иначе как «ползунок». (v3.37) */}
                <input
                  type="range"
                  aria-label="Доля верных прогнозов, проценты"
                  min={35}
                  max={75}
                  step={1}
                  value={accuracyPct}
                  onChange={(e) => setAccuracyPct(Number(e.target.value))}
                  className="w-full accent-blue-500 cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-slate-500 tabular-nums">
                  <span>35%</span>
                  <span className="text-amber-300 font-semibold">Порог pₘᵢₙ = {breakevenPct}%</span>
                  <span>75%</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="edu-stake" className="block text-[10px] text-slate-400 mb-1">
                    Сумма прогноза (б.)
                  </label>
                  <input
                    id="edu-stake"
                    type="number"
                    min={10}
                    max={10000}
                    step={50}
                    value={stake}
                    onChange={(e) => setStake(Math.max(10, Number(e.target.value) || 100))}
                    className="w-full bg-[#0B1120] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-bold text-white tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="edu-count" className="block text-[10px] text-slate-400 mb-1">
                    Кол-во прогнозов
                  </label>
                  <input
                    id="edu-count"
                    type="number"
                    min={10}
                    max={1000}
                    step={10}
                    value={count}
                    onChange={(e) => setCount(Math.max(10, Number(e.target.value) || 100))}
                    className="w-full bg-[#0B1120] border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-bold text-white tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 tabular-nums">
              <div className="bg-[#131C31] border border-slate-800 rounded-xl p-2.5">
                <div className="text-[10px] text-slate-400">Матожидание (на 1 сделку)</div>
                <div
                  className={`text-base font-black mt-0.5 ${
                    evPerTradePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {evPerTradePct > 0 ? '+' : ''}
                  {evPerTradePct}%
                </div>
                <div className="text-[9.5px] text-slate-500">EV = p×0,80 − (1−p)</div>
              </div>

              <div className="bg-[#131C31] border border-slate-800 rounded-xl p-2.5">
                <div className="text-[10px] text-slate-400">Ожидаемый итог ({count} шт.)</div>
                <div
                  className={`text-base font-black mt-0.5 ${
                    expectedNet >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {expectedNet > 0 ? '+' : ''}
                  {expectedNet.toLocaleString('ru-RU')} б.
                </div>
                <div className="text-[9.5px] text-slate-500">при k = 0,80</div>
              </div>
            </div>

            <div className="bg-amber-950/35 border border-amber-800/50 rounded-xl p-2.5 text-[11px] text-amber-200 leading-relaxed tabular-nums">
              <strong>Риск просадки:</strong> при точности {accuracyPct}% вероятность встретить
              серию из <strong>5 неверных прогнозов подряд</strong> за {count} попыток составляет ≈{' '}
              <strong>{loss5StreakRisk}%</strong>. Поэтому в тренажёре рекомендуется ставка 1–5% от
              баланса и учебный дневной стоп-лимит.
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 text-[11.5px] text-slate-300 leading-relaxed">
            <div className="bg-[#131C31] border border-slate-800 rounded-xl p-3 space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-white text-xs">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
                Выше и Ниже (P_end vs P₀)
              </div>
              <p className="text-slate-400">
                Сервер фиксирует цену входа P₀ по среднерыночной цене <code>mid</code> и проверяет
                первый валидный тик в момент экспирации. При точном равенстве <code>P_end == P₀</code>{' '}
                баллы полностью возвращаются.
              </p>
            </div>

            <div className="bg-[#131C31] border border-slate-800 rounded-xl p-3 space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-white text-xs">
                <MoveHorizontal className="w-3.5 h-3.5 text-blue-400" />
                Коридор [L; U] по формуле EWMA
              </div>
              <p className="text-slate-400">
                Ширина коридора адаптируется к текущей волатильности инструмента и сроку прогноза.
                Прогноз считается верным, если в момент завершения цена окажется внутри границ{' '}
                <code>L ≤ P_end ≤ U</code> (выход внутри срока не влияет на исход).
              </p>
            </div>

            <div className="bg-[#131C31] border border-slate-800 rounded-xl p-3 space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-white text-xs">
                <Activity className="w-3.5 h-3.5 text-violet-400" />
                Индикаторы и жесты на графике
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-slate-400">
                <li><strong>Двумя пальцами (Pinch):</strong> плавно меняет масштаб свечей на графике.</li>
                <li><strong>EMA 9 / 21:</strong> быстрая и медленная скользящие для оценки тренда.</li>
                <li><strong>RSI (14):</strong> выше 70 — зона перекупленности, ниже 30 — перепроданности.</li>
                <li><strong>Уровни и алерты 🔔:</strong> ставьте горизонтальные уровни и получайте звуковой сигнал при касании цены.</li>
              </ul>
            </div>
          </div>
        )}
        {tab === 'checklist' && (
          <div className="space-y-2.5">
            <div className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
                <span>Дисциплина новичка</span>
                <span className="tabular-nums text-emerald-400">
                  {done.length}/{CHECKLIST_ITEMS.length}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${(done.length / CHECKLIST_ITEMS.length) * 100}%` }}
                />
              </div>
              <p className="mt-2 text-[10.5px] text-slate-500 leading-relaxed">
                Отмечайте пункты по мере прохождения. Прогресс хранится только на устройстве.
              </p>
            </div>

            <div className="space-y-2">
              {CHECKLIST_ITEMS.map((item) => {
                const checked = done.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      const next = checked ? done.filter((id) => id !== item.id) : [...done, item.id];
                      setDone(next);
                      try {
                        localStorage.setItem(CHECKLIST_KEY, JSON.stringify(next));
                      } catch {
                        /* приватный режим — прогресс просто не сохранится */
                      }
                    }}
                    className={`w-full text-left flex items-start gap-2 rounded-xl border p-2.5 cursor-pointer transition ${
                      checked
                        ? 'bg-emerald-950/30 border-emerald-800/60'
                        : 'bg-[#131C31] border-slate-800'
                    }`}
                  >
                    {checked ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                    )}
                    <span className="min-w-0">
                      <span
                        className={`block text-[11.5px] font-bold ${
                          checked ? 'text-emerald-200 line-through decoration-emerald-600/60' : 'text-slate-200'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="block text-[10.5px] text-slate-400 leading-relaxed mt-0.5">
                        {item.hint}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
