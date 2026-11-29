/**
 * Формулы коридора (ТЗ v1.0, п.2.4) — unit-тесты чистых функций.
 * Проверяем не «код вернул то же самое», а математические свойства:
 * монотонность по волатильности и сроку, винзоризацию выбросов, границы
 * включительно, выравнивание по шагу цены.
 */
import { describe, expect, it } from 'vitest';
import {
  HALF_LIFE_H,
  LAMBDA_60M,
  blendHorizonVariance,
  ceilTick,
  corridorBounds,
  diurnalSeasonality,
  ewmaVariance,
  floorTick,
  minHalfWidth,
  seasonalSum,
  sigmaForHorizon,
} from '../../server/corridorMath.js';

describe('суточная сезонность (ТЗ п.2.4, шаг 2)', () => {
  it('отдаёт профиль по UTC-часу: ночь спокойнее перекрытия Лондон/Нью-Йорк', () => {
    const at = (hour: number) => Date.UTC(2026, 0, 5, hour, 0, 0);
    expect(diurnalSeasonality(at(2))).toBe(0.76);
    expect(diurnalSeasonality(at(13))).toBe(1.28);
    expect(diurnalSeasonality(at(13))).toBeGreaterThan(diurnalSeasonality(at(3)));
  });

  it('нормирован так, что среднее s² ≈ 1 (не сдвигает общий уровень волатильности)', () => {
    const values = Array.from({ length: 24 }, (_, h) => diurnalSeasonality(Date.UTC(2026, 0, 5, h)));
    const meanSq = values.reduce((acc, s) => acc + s * s, 0) / values.length;
    expect(meanSq).toBeGreaterThan(0.9);
    expect(meanSq).toBeLessThan(1.1);
  });
});

describe('EWMA-дисперсия с винзоризацией ±5σ', () => {
  it('один шаг: v₁ = λ·v₀ + (1−λ)·r² (λ = 2^(−1/60))', () => {
    expect(LAMBDA_60M).toBeCloseTo(0.988_514, 5);
    const init = 1e-6;
    const r = 1e-3;
    const { vEwma, samples } = ewmaVariance([{ r, s: 1 }], init);
    expect(samples).toBe(1);
    expect(vEwma).toBeCloseTo(LAMBDA_60M * init + (1 - LAMBDA_60M) * r * r, 12);
  });

  it('десезонализация: тот же доход в волатильный час даёт меньший вклад', () => {
    // σ₀ = 1e-2 — доходность ниже порога винзоризации, поэтому работает
    // именно десезонализация, а не клиппинг
    const calm = ewmaVariance([{ r: 1e-3, s: 0.76 }], 1e-4);
    const busy = ewmaVariance([{ r: 1e-3, s: 1.32 }], 1e-4);
    expect(calm.vEwma).toBeGreaterThan(busy.vEwma);
  });

  it('выброс винзоризуется до 5σ: r = 1.0 при σ₀ = 1e-3 даёт 25·v₀, а не 1.0', () => {
    const init = 1e-6; // σ₀ = 1e-3
    const { vEwma } = ewmaVariance([{ r: 1, s: 1 }], init);
    const expected = LAMBDA_60M * init + (1 - LAMBDA_60M) * 25 * init;
    expect(vEwma).toBeCloseTo(expected, 12);
    expect(vEwma).toBeLessThan(1e-4);
  });

  it('пустая выборка возвращает стартовую дисперсию (нет деления на ноль)', () => {
    const { vEwma, vLongRaw, samples } = ewmaVariance([], 4e-6);
    expect(samples).toBe(0);
    expect(vEwma).toBe(4e-6);
    expect(vLongRaw).toBe(4e-6);
  });
});

describe('смешивание на горизонте T (ТЗ п.2.4, шаг 3)', () => {
  const vNow = 1e-5;
  const vLong = 4e-5;

  it('при T → 0 оценка равна текущей дисперсии', () => {
    expect(blendHorizonVariance(vNow, vLong, 0)).toBeCloseTo(vNow, 15);
  });

  it('при T = половина полураспада веса 50/50', () => {
    expect(blendHorizonVariance(vNow, vLong, HALF_LIFE_H)).toBeCloseTo((vNow + vLong) / 2, 15);
  });

  it('на длинном сроке сходится к долгосрочной дисперсии', () => {
    expect(blendHorizonVariance(vNow, vLong, 10 * HALF_LIFE_H)).toBeCloseTo(vLong, 4);
  });

  it('σ_T растёт с горизонтом (sqrt времени)', () => {
    const now = Date.UTC(2026, 0, 5, 13, 0, 0);
    const s1 = sigmaForHorizon(vNow, vLong, 1, now);
    const s5 = sigmaForHorizon(vNow, vLong, 5, now);
    expect(s5).toBeGreaterThan(s1);
    // Рост не быстрее sqrt(5)·(переход к v_long лишь замедляет его)
    expect(s5 / s1).toBeLessThan(Math.sqrt(5) * 1.35);
  });

  it('сезонная сумма не вырождается в ноль даже при нулевом сроке', () => {
    expect(seasonalSum(Date.UTC(2026, 0, 5, 3), 0)).toBe(0.1);
  });
});

describe('границы коридора и шаг цены', () => {
  it('floor/ceil выравнивают в «щедрую» сторону', () => {
    expect(floorTick(1.23459, 0.00001, 5)).toBe(1.23459);
    expect(floorTick(1.234596, 0.00001, 5)).toBe(1.23459);
    expect(ceilTick(1.234591, 0.00001, 5)).toBe(1.2346);
  });

  it('L < P₀ < U и границы симметричны в логарифме', () => {
    const p0 = 1.085;
    const { lower, upper } = corridorBounds({ p0, sigmaT: 2e-4, q: 0.69, tickSize: 0.00001, decimals: 5 });
    expect(lower).toBeLessThan(p0);
    expect(upper).toBeGreaterThan(p0);
    expect(Math.log(p0 / lower)).toBeCloseTo(Math.log(upper / p0), 3);
  });

  it('шире σ → шире коридор; q больше → шире коридор', () => {
    const base = corridorBounds({ p0: 2000, sigmaT: 1e-3, q: 0.69, tickSize: 0.01, decimals: 2 });
    const wider = corridorBounds({ p0: 2000, sigmaT: 2e-3, q: 0.69, tickSize: 0.01, decimals: 2 });
    const higherQ = corridorBounds({ p0: 2000, sigmaT: 1e-3, q: 0.9, tickSize: 0.01, decimals: 2 });
    expect(wider.halfWidthPrice).toBeGreaterThan(base.halfWidthPrice);
    expect(higherQ.halfWidthPrice).toBeGreaterThan(base.halfWidthPrice);
  });

  it('минимальная полуширина: max(3·spread, 5·tick)', () => {
    expect(minHalfWidth(0.0002, 0.00001)).toBeCloseTo(0.0006, 10);
    expect(minHalfWidth(0.000001, 0.00001)).toBeCloseTo(0.00005, 10);
  });
});
