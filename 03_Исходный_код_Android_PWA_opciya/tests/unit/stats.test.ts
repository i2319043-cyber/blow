/**
 * Wilson 95% CI и порог безубыточности (ТЗ v1.0, п.5.3) — unit-тесты.
 * Формула Wilson проверяется независимой реализацией в тесте: если кто-то
 * «упростит» её до нормального приближения, тест это поймает.
 */
import { describe, expect, it } from 'vitest';
import { breakevenPct, expectedValue, wilsonCI95 } from '../../server/stats.js';

/** Независимая реализация Wilson score interval (в процентах). */
function wilsonReference(wins: number, n: number): { low: number; high: number } {
  const z = 1.96;
  const p = wins / n;
  const z2 = z * z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const spread = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return {
    low: Math.max(0, (centre - spread) * 100),
    high: Math.min(100, (centre + spread) * 100),
  };
}

describe('wilsonCI95', () => {
  it('совпадает с независимой формулой на нескольких выборках', () => {
    const cases: Array<[number, number]> = [[56, 100], [5, 10], [0, 50], [50, 50], [3, 50]];
    for (const [wins, n] of cases) {
      const got = wilsonCI95(wins, n);
      const ref = wilsonReference(wins, n);
      expect(got.low).toBeCloseTo(ref.low, 0);
      expect(got.high).toBeCloseTo(ref.high, 0);
    }
  });

  it('56 из 100: интервал ≈ 46.2–65.3 %, содержит порог 55,6 %', () => {
    const { low, high } = wilsonCI95(56, 100);
    expect(low).toBeCloseTo(46.2, 0);
    expect(high).toBeCloseTo(65.3, 0);
    expect(low).toBeLessThan(55.6);
    expect(high).toBeGreaterThan(55.6);
  });

  it('никогда не выходит за [0; 100] и не вырождается при p → 1', () => {
    const perfect = wilsonCI95(50, 50);
    expect(perfect.high).toBe(100);
    expect(perfect.low).toBeGreaterThan(90);
    const none = wilsonCI95(0, 50);
    expect(none.low).toBe(0);
    expect(none.high).toBeGreaterThan(0);
    expect(none.high).toBeLessThan(10);
  });

  it('при нуле наблюдений интервал пустой (нет деления на ноль)', () => {
    expect(wilsonCI95(0, 0)).toEqual({ low: 0, high: 0 });
  });

  it('ширина интервала падает с ростом n (больше данных — точнее оценка)', () => {
    const small = wilsonCI95(56, 100);
    const large = wilsonCI95(560, 1000);
    expect(large.high - large.low).toBeLessThan(small.high - small.low);
  });
});

describe('порог безубыточности и EV', () => {
  it('k = 0.80 → 55,6 %', () => {
    expect(breakevenPct(0.8)).toBe(55.6);
  });

  it('EV(0,5; 0,80) = −0,10 ставки, EV(0,56; 0,80) ≈ +0,008', () => {
    expect(expectedValue(0.5, 0.8)).toBeCloseTo(-0.1, 10);
    expect(expectedValue(0.56, 0.8)).toBeCloseTo(0.008, 10);
  });

  it('точный порог 1/(1+k) обнуляет EV, а округлённые 55,6 % дают крошечный плюс', () => {
    expect(expectedValue(1 / (1 + 0.8), 0.8)).toBeCloseTo(0, 12);
    // 55,6 % > 1/1,8 = 55,555…% — поэтому EV положительное, но почти ноль:
    // в интерфейсе порог округляется, и это не должно выглядеть как гарантия.
    expect(expectedValue(breakevenPct(0.8) / 100, 0.8)).toBeCloseTo(0.0008, 6);
  });
});
