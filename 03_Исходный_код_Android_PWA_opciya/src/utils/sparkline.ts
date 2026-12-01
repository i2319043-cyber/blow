/**
 * Мини-графики для списка инструментов (v3.32).
 *
 * В списке из десяти пар цена и процент — это столбик цифр, который читается
 * медленно: чтобы понять «растёт или падает», приходится сравнивать два числа.
 * Спарклайн отвечает на этот вопрос формой, ещё до чтения цифр.
 *
 * Данные честные: сервер не отдаёт историю тиков по всем инструментам, поэтому
 * линия строится из живых тиков текущей сессии. Пока тиков мало — линии нет
 * (пустая рамка честнее, чем выдуманная кривая).
 *
 * Вся геометрия — чистые функции: их видно в тестах, а сам компонент остаётся
 * тонким и не тянет в тесты DOM.
 */

/** Сколько последних значений держим на инструмент. 48 точек ≈ минута живого потока. */
export const SAMPLE_LIMIT = 48;

export type TickSamples = Record<string, number[]>;

/**
 * Добавляет значение в историю инструмента.
 *
 *  • повтор того же значения не добавляется — иначе на спокойном рынке линия
 *    «застывает» в точке, а буфер забивается копиями;
 *  • хвост длиннее лимита отрезается: память не растёт с длиной сессии.
 */
export function pushSample(
  history: TickSamples,
  symbol: string,
  value: number,
  limit = SAMPLE_LIMIT,
): TickSamples {
  if (!Number.isFinite(value)) return history;
  const prev = history[symbol] ?? [];
  if (prev.length > 0 && prev[prev.length - 1] === value) return history;
  const next = [...prev, value];
  return { ...history, [symbol]: next.length > limit ? next.slice(next.length - limit) : next };
}

/**
 * Накопитель живых тиков.
 *
 * Первая версия обновляла состояние через `setTimeout(2000)` в эффекте — и
 * таймер сбрасывался на каждом тике, то есть при живом потоке состояние не
 * обновлялось никогда (спарклайны оставались пунктирной заглушкой). Поэтому
 * здесь нет таймеров: компонент сам спрашивает «есть ли новое» по своему
 * интервалу, а накопитель отвечает и сбрасывает флаг.
 */
export class TickSampler {
  private samples: TickSamples = {};
  private dirty = false;

  add(symbol: string, value: number, limit = SAMPLE_LIMIT): void {
    const next = pushSample(this.samples, symbol, value, limit);
    if (next === this.samples) return;
    this.samples = next;
    this.dirty = true;
  }

  /** Отдаёт снимок, только если что-то изменилось (иначе null — не будим React). */
  takeIfDirty(): TickSamples | null {
    if (!this.dirty) return null;
    this.dirty = false;
    return this.samples;
  }

  /** Текущее состояние без сброса флага — для тестов и отладки. */
  peek(): TickSamples {
    return this.samples;
  }
}

export interface SparklineGeometry {
  /** Готовый path для <path d>. */
  d: string;
  /** Заливка под линией. */
  area: string;
  /** Координаты последней точки — там рисуется маркер. */
  lastX: number;
  lastY: number;
  trend: 'up' | 'down' | 'flat';
}

/**
 * Строит path по значениям. `null` — если рисовать нечего (меньше двух точек):
 * одна точка даёт точку, а не линию, и на экране это выглядит как артефакт.
 */
export function sparklineGeometry(
  values: number[],
  width: number,
  height: number,
  pad = 2,
): SparklineGeometry | null {
  if (values.length < 2) return null;
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;

  // Плоский участок: держим линию по центру, а не прижимаем к краю.
  const yOf = (v: number) => (span === 0 ? pad + innerH / 2 : pad + innerH - ((v - min) / span) * innerH);
  const xOf = (i: number) => pad + (i / (values.length - 1)) * innerW;

  const points = values.map((v, i) => `${xOf(i).toFixed(2)},${yOf(v).toFixed(2)}`);
  const d = `M${points.join('L')}`;
  const baseY = pad + innerH;
  const area = `${d}L${xOf(values.length - 1).toFixed(2)},${baseY.toFixed(2)}L${xOf(0).toFixed(2)},${baseY.toFixed(2)}Z`;

  const first = values[0];
  const last = values[values.length - 1];
  // Порог 0.02 % от цены: дрожание в последнем знаке — ещё не тренд.
  const eps = Math.abs(first) * 0.0002;
  const trend = Math.abs(last - first) <= eps ? 'flat' : last > first ? 'up' : 'down';

  return {
    d,
    area,
    lastX: xOf(values.length - 1),
    lastY: yOf(last),
    trend,
  };
}
