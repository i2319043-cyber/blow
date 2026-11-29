/**
 * Математика коридора (ТЗ v1.0, п.2.4) — чистые функции.
 *
 * Вынесено из `corridorEngine.ts`, чтобы формулы можно было проверять
 * unit-тестами без рыночного фида и без стора: на входе числа, на выходе числа.
 * Сам движок занимается состоянием (котировки, TTL, защитная пауза).
 */

/** EWMA с полураспадом 60 минут: λ = 2^(−1/60) ≈ 0.988514. */
export const LAMBDA_60M = Math.pow(2, -1 / 60);

/** Горизонт сглаживания при смешивании v_now и v_long, минуты. */
export const HALF_LIFE_H = 120;

/**
 * Суточная сезонность волатильности s(h) по UTC (ТЗ п.2.4, шаг 2).
 * Профиль нормирован так, что среднее s² ≈ 1: азиатская сессия спокойная,
 * открытие Лондона и перекрытие с Нью-Йорком — самые волатильные часы.
 */
const DIURNAL_PROFILE = [
  0.76, 0.74, 0.76, 0.79, 0.82, 0.86, // 00–05 UTC (Азия)
  0.94, 1.06, 1.18, 1.15, 1.08, 1.04, // 06–11 UTC (Лондон)
  1.16, 1.28, 1.32, 1.24, 1.12, 1.02, // 12–17 UTC (Лондон/Нью-Йорк)
  0.92, 0.86, 0.82, 0.80, 0.78, 0.76, // 18–23 UTC (поздний Нью-Йорк)
];

export function diurnalSeasonality(utcTimestampMs: number): number {
  const hour = new Date(utcTimestampMs).getUTCHours();
  return DIURNAL_PROFILE[hour] ?? 1;
}

export function floorTick(value: number, tickSize: number, decimals: number): number {
  const v = Math.floor(value / tickSize) * tickSize;
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

export function ceilTick(value: number, tickSize: number, decimals: number): number {
  const v = Math.ceil(value / tickSize) * tickSize;
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

export interface EwmaResult {
  /** Дисперсия на текущем баре (после всех наблюдений) */
  vEwma: number;
  /** Среднее квадратов десезонализированных доходностей (долгосрочная) */
  vLongRaw: number;
  /** Число наблюдений, попавших в оценку */
  samples: number;
  /** Средний |r_adj| в σ-единицах — индикатор «выбросов» для диагностики */
  maxAbsR: number;
}

/**
 * Десезонализированная EWMA-дисперсия с винзоризацией ±5σ (ТЗ п.2.4, шаг 2).
 *
 * @param returns пары {r, s}: лог-доходность бара и сезонный множитель часа
 * @param initialVar стартовая дисперсия (обычно baseVol1m²)
 */
export function ewmaVariance(
  returns: Array<{ r: number; s: number }>,
  initialVar: number,
  lambda: number = LAMBDA_60M,
): EwmaResult {
  let vEwma = initialVar;
  let sumSq = 0;
  let samples = 0;
  let maxAbsR = 0;

  for (const { r, s } of returns) {
    const rAdj = r / s;
    const sigmaPrev = Math.sqrt(Math.max(vEwma, 1e-12));
    const clipped = Math.max(-5 * sigmaPrev, Math.min(5 * sigmaPrev, rAdj));
    sumSq += clipped * clipped;
    vEwma = lambda * vEwma + (1 - lambda) * clipped * clipped;
    samples += 1;
    maxAbsR = Math.max(maxAbsR, Math.abs(rAdj));
  }

  return {
    vEwma,
    vLongRaw: samples > 0 ? sumSq / samples : initialVar,
    samples,
    maxAbsR,
  };
}

/**
 * Смешивание текущей и долгосрочной дисперсии на горизонте T (ТЗ п.2.4, шаг 3):
 * w = 2^(−T/H), var = w·v_now + (1−w)·v_long. Чем длиннее срок, тем ближе
 * оценка к долгосрочной — короткие сроки чувствительнее к текущему режиму.
 */
export function blendHorizonVariance(
  vNow: number,
  vLong: number,
  tMinutes: number,
  halfLifeH: number = HALF_LIFE_H,
): number {
  const w = Math.pow(2, -tMinutes / halfLifeH);
  return w * vNow + (1 - w) * vLong;
}

/**
 * Σ s² по будущим минутам горизонта (дробная минута учитывается пропорционально).
 * Минимум 0.1 не даёт коридору выродиться в ноль на «идеально спокойном» часе.
 */
export function seasonalSum(nowMs: number, tMinutes: number): number {
  let sum = 0;
  const wholeMins = Math.floor(tMinutes);
  const fracMin = tMinutes - wholeMins;
  for (let j = 1; j <= wholeMins; j += 1) {
    const s = diurnalSeasonality(nowMs + j * 60_000);
    sum += s * s;
  }
  if (fracMin > 0) {
    const s = diurnalSeasonality(nowMs + (wholeMins + 1) * 60_000);
    sum += fracMin * s * s;
  }
  return Math.max(sum, 0.1);
}

/** σ на горизонт T (в долях цены): sqrt(blendedVar · Σs²). */
export function sigmaForHorizon(
  vNow: number,
  vLong: number,
  tMinutes: number,
  nowMs: number,
  halfLifeH: number = HALF_LIFE_H,
): number {
  return Math.sqrt(blendHorizonVariance(vNow, vLong, tMinutes, halfLifeH) * seasonalSum(nowMs, tMinutes));
}

export interface CorridorBounds {
  lower: number;
  upper: number;
  halfWidthPrice: number;
}

/**
 * Границы коридора [L, U] = P₀·exp(∓h), h = q·σ_T, с выравниванием по шагу
 * цены (L — вниз, U — вверх, чтобы границы были «щедрее», а не уже).
 */
export function corridorBounds(params: {
  p0: number;
  sigmaT: number;
  q: number;
  tickSize: number;
  decimals: number;
}): CorridorBounds {
  const { p0, sigmaT, q, tickSize, decimals } = params;
  const h = q * sigmaT;
  const lower = floorTick(p0 * Math.exp(-h), tickSize, decimals);
  const upper = ceilTick(p0 * Math.exp(h), tickSize, decimals);
  return { lower, upper, halfWidthPrice: (upper - lower) / 2 };
}

/**
 * Минимальная полуширина коридора (ТЗ п.2.4, шаг 5): max(3·spread, 5·tick).
 * Если расчётная полуширина меньше — котировка честно недоступна, коридор
 * не «расширяется» искусственно.
 */
export function minHalfWidth(spread: number, tickSize: number): number {
  return Math.max(3 * spread, 5 * tickSize);
}
