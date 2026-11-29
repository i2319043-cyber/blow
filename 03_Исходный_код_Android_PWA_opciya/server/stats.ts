/**
 * Статистика сигналов — чистые функции без стора и фида (unit-тесты).
 * Формулы из ТЗ v1.0, п.5.3.
 */

/** Минимальный размер выборки, ниже которого доверительный интервал не считается. */
export const MIN_SAMPLE_FOR_STATS = 50;

/**
 * 95% доверительный интервал Wilson score (z = 1.96) для доли успехов.
 * Почему не нормальное приближение: при p → 0 или 1 и малых n классический
 * интервал выходит за [0; 1] и «схлопывается»; Wilson ведёт себя корректно.
 * Возвращает проценты с одним знаком.
 */
export function wilsonCI95(wins: number, n: number): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 0 };
  const z = 1.96;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return {
    low: Math.max(0, Math.round((center - half) * 1000) / 10),
    high: Math.min(100, Math.round((center + half) * 1000) / 10),
  };
}

/** Порог безубыточности в процентах: 100 / (1 + k). При k = 0.80 — 55.6 %. */
export function breakevenPct(payoutK: number): number {
  if (!(payoutK > 0)) return 100;
  return Math.round((1 / (1 + payoutK)) * 1000) / 10;
}

/** Матожидание на один прогноз в долях ставки: p·k − (1 − p). */
export function expectedValue(p: number, payoutK: number): number {
  return p * payoutK - (1 - p);
}
