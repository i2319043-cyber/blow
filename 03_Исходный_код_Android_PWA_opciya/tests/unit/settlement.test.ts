/**
 * Правила расчёта прогноза (ТЗ v1.0, п.2.2, п.2.4) — unit-тесты.
 * Эти же функции использует серверный воркер расчёта, поэтому проверка
 * здесь защищает реальные исходы, а не тестовую копию логики.
 */
import { describe, expect, it } from 'vitest';
import {
  corridorSlippageTolerance,
  isSettlementLate,
  netDeltaFor,
  payoutForRefund,
  payoutForWin,
  quoteLockTtlMs,
  resolveOutcome,
  settlementMaxDelayMs,
} from '../../server/settlement.js';

describe('исход HIGHER / LOWER', () => {
  it('HIGHER: рост — выигрыш, падение — проигрыш', () => {
    expect(resolveOutcome('HIGHER', 1.085, 1.0851)).toBe('WON');
    expect(resolveOutcome('HIGHER', 1.085, 1.0849)).toBe('LOST');
  });

  it('LOWER: падение — выигрыш, рост — проигрыш', () => {
    expect(resolveOutcome('LOWER', 1.085, 1.0849)).toBe('WON');
    expect(resolveOutcome('LOWER', 1.085, 1.0851)).toBe('LOST');
  });

  it('точное равенство — возврат баллов (REFUNDED), а не проигрыш', () => {
    expect(resolveOutcome('HIGHER', 1.085, 1.085)).toBe('REFUNDED');
    expect(resolveOutcome('LOWER', 2000, 2000)).toBe('REFUNDED');
  });
});

describe('исход CORRIDOR: L ≤ P_end ≤ U включительно (ТЗ п.2.4)', () => {
  const L = 1.084;
  const U = 1.086;

  it('внутри — выигрыш', () => {
    expect(resolveOutcome('CORRIDOR', 1.085, 1.0845, L, U)).toBe('WON');
  });

  it('на самих границах — выигрыш (границы включены)', () => {
    expect(resolveOutcome('CORRIDOR', 1.085, L, L, U)).toBe('WON');
    expect(resolveOutcome('CORRIDOR', 1.085, U, L, U)).toBe('WON');
  });

  it('за границами — проигрыш', () => {
    expect(resolveOutcome('CORRIDOR', 1.085, 1.08399, L, U)).toBe('LOST');
    expect(resolveOutcome('CORRIDOR', 1.085, 1.08601, L, U)).toBe('LOST');
  });

  it('невалидные границы (нет, L ≥ U) — null: расчёт невозможен, прогноз аннулируется', () => {
    expect(resolveOutcome('CORRIDOR', 1.085, 1.085, null, U)).toBeNull();
    expect(resolveOutcome('CORRIDOR', 1.085, 1.085, L, null)).toBeNull();
    expect(resolveOutcome('CORRIDOR', 1.085, 1.085, 1.086, 1.084)).toBeNull();
  });
});

describe('max_settlement_delay (ТЗ п.2.2) и Quote Lock (ТЗ п.2.4)', () => {
  it('3 с для 30 с  5 мин, 5 с для 15 мин – 6 ч', () => {
    expect(settlementMaxDelayMs(30)).toBe(3_000);
    expect(settlementMaxDelayMs(300)).toBe(3_000);
    expect(settlementMaxDelayMs(900)).toBe(5_000);
    expect(settlementMaxDelayMs(21_600)).toBe(5_000);
  });

  it('TTL котировки: 1 с для 30 с, 3 с для остальных сроков', () => {
    expect(quoteLockTtlMs(30)).toBe(1_000);
    expect(quoteLockTtlMs(60)).toBe(3_000);
    expect(quoteLockTtlMs(900)).toBe(3_000);
  });

  it('допуск проскальзывания = 0.1·(U−L)/2', () => {
    expect(corridorSlippageTolerance(1.084, 1.086)).toBeCloseTo(0.0001, 12);
    expect(corridorSlippageTolerance(100, 101)).toBeCloseTo(0.05, 12);
  });
});

describe('опоздание расчёта (простой узла)', () => {
  const expiresAt = 1_000_000;

  it('тик через 1 с после экспирации — штатный расчёт, не опоздание', () => {
    expect(isSettlementLate(expiresAt + 1_000, expiresAt, 30)).toBe(false);
    expect(isSettlementLate(expiresAt + 3_000, expiresAt, 30)).toBe(false); // ровно предел
  });

  it('тик позже max_settlement_delay — опоздание (прогноз вернёт баллы)', () => {
    expect(isSettlementLate(expiresAt + 3_001, expiresAt, 30)).toBe(true);
    expect(isSettlementLate(expiresAt + 5_000, expiresAt, 900)).toBe(false);
    expect(isSettlementLate(expiresAt + 5_001, expiresAt, 900)).toBe(true);
  });

  it('сон сервера на минуту и больше — всегда опоздание для любого срока', () => {
    for (const duration of [30, 60, 300, 900, 3_600, 21_600]) {
      expect(isSettlementLate(expiresAt + 60_000, expiresAt, duration)).toBe(true);
    }
  });
});

describe('выплаты и netDelta', () => {
  it('при k = 0.80 выплата 1 800 на ставку 1 000', () => {
    expect(payoutForWin(1000, 0.8)).toBe(1800);
    expect(payoutForWin(555.55, 0.8)).toBeCloseTo(999.99, 2);
  });

  it('возврат равен ставке', () => {
    expect(payoutForRefund(1000)).toBe(1000);
    expect(payoutForRefund(1234.567)).toBe(1234.57);
  });

  it('netDelta: WON = +80 % ставки, LOST = −ставка, возвраты = 0', () => {
    expect(netDeltaFor('WON', 1000, 0.8)).toBe(800);
    expect(netDeltaFor('LOST', 1000, 0.8)).toBe(-1000);
    expect(netDeltaFor('REFUNDED', 1000, 0.8)).toBe(0);
    expect(netDeltaFor('VOIDED', 1000, 0.8)).toBe(0);
  });

  it('EV при p = 0.5 и k = 0.80 отрицательное (порог безубыточности 55,6 %)', () => {
    const ev = 0.5 * netDeltaFor('WON', 1000, 0.8) + 0.5 * netDeltaFor('LOST', 1000, 0.8);
    expect(ev).toBe(-100);
    expect(1 / (1 + 0.8)).toBeCloseTo(0.555_556, 6);
  });
});
