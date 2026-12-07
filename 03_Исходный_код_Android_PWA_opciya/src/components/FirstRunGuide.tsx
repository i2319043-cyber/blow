import React from 'react';
import { ArrowRight, BarChart3, Check, X } from 'lucide-react';

interface FirstRunGuideProps {
  onDismiss: () => void;
  onOpenHistory: () => void;
}

const steps = [
  'Выберите инструмент в верхней панели и посмотрите на график.',
  'Укажите направление и срок, затем создайте прогноз.',
  'После расчёта откройте «Историю»: там будут итог и короткий разбор.',
];

/** Короткая необязательная подсказка после регистрации — не блокирует экран. */
export const FirstRunGuide: React.FC<FirstRunGuideProps> = ({ onDismiss, onOpenHistory }) => (
  <section
    aria-labelledby="first-run-title"
    className="mx-3 mt-3 rounded-2xl border border-sky-400/25 bg-gradient-to-br from-sky-950/65 to-[#131C31] p-3 shadow-lg shadow-sky-950/15"
  >
    <div className="flex items-start gap-2.5">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-400/10 text-sky-300">
        <BarChart3 className="h-4 w-4" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="first-run-title" className="text-sm font-extrabold text-white">
              Первый прогноз — три шага
            </h2>
            <p className="mt-0.5 text-[10.5px] leading-relaxed text-slate-400">
              Короткая подсказка; её можно закрыть в любой момент.
            </p>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Скрыть подсказку первого прогноза"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <ol className="mt-2.5 space-y-1.5">
          {steps.map((step, index) => (
            <li key={step} className="flex items-start gap-2 text-[11px] leading-relaxed text-slate-200">
              <span className="mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-sky-400/15 text-[9px] font-bold text-sky-200">
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onDismiss}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-sky-700 px-3 py-2 text-[11px] font-bold text-white transition hover:bg-sky-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            Начать с графика
          </button>
          <button
            type="button"
            onClick={onOpenHistory}
            className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-700 px-3 py-2 text-[11px] font-semibold text-slate-300 transition hover:border-slate-500 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
          >
            Открыть историю
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  </section>
);
