/**
 * Чистые правила расчёта прогноза (ТЗ v1.0, п.2.2–2.5).
 *
 * Вынесены из `server/index.ts`, чтобы их можно было покрыть unit-тестами без
 * HTTP, таймеров и живого фида: исход зависит только от направления, цены входа
 * и цены на момент экспирации (для коридора — ещё от границ), а максимальная
 * задержка расчёта — только от срока.
 */

export type Direction = 'HIGHER' | 'LOWER' | 'CORRIDOR';
export type SettlementStatus = 'WON' | 'LOST' | 'REFUNDED' | 'VOIDED';

/**
 * Исход по ТЗ п.2.2:
 *  • HIGHER — верно, если P_end > P₀; LOWER — если P_end < P₀;
 *  • точное равенство P_end === P₀ — возврат баллов (REFUNDED), а не проигрыш;
 *  • CORRIDOR — верно при L ≤ P_end ≤ U (границы включены, ТЗ п.2.4).
 *
 * Возвращает `null`, если коридор задан некорректно (нет границ или L ≥ U) —
 * такой прогноз не может быть рассчитан и должен быть аннулирован выше.
 */
export function resolveOutcome(
  direction: Direction,
  p0: number,
  pEnd: number,
  lowerBound: number | null = null,
  upperBound: number | null = null,
): Exclude<SettlementStatus, 'VOIDED'> | null {
  if (direction === 'HIGHER') {
    if (pEnd > p0) return 'WON';
    if (pEnd === p0) return 'REFUNDED';
    return 'LOST';
  }
  if (direction === 'LOWER') {
    if (pEnd < p0) return 'WON';
    if (pEnd === p0) return 'REFUNDED';
    return 'LOST';
  }
  if (lowerBound === null || upperBound === null) return null;
  if (!(upperBound > lowerBound)) return null;
  return pEnd >= lowerBound && pEnd <= upperBound ? 'WON' : 'LOST';
}

/**
 * `max_settlement_delay` из ТЗ п.2.2: 3 с для сроков 30 с – 5 мин, 5 с для
 * 15 мин – 6 ч. Если валидного тика нет дольше — прогноз аннулируется (VOIDED)
 * с полным возвратом баллов.
 */
export function settlementMaxDelayMs(durationSec: number): number {
  return durationSec <= 300 ? 3_000 : 5_000;
}

/**
 * «Сервер спал»: первый валидный тик пришёл позже, чем `max_settlement_delay`
 * после экспирации (перезапуск, деплой, сон машины). Считать исход по цене
 * пробуждения нельзя — это не та цена, что была в момент экспирации, поэтому
 * прогноз аннулируется с возвратом. В штатной работе тик приходит за 1–5 с,
 * так что правило срабатывает только при реальном простое узла.
 */
export function isSettlementLate(
  firstTickTs: number,
  expiresAt: number,
  durationSec: number,
): boolean {
  return firstTickTs - expiresAt > settlementMaxDelayMs(durationSec);
}

/**
 * Выплата при верном прогнозе: ставка возвращается плюс прибыль по k
 * (например, k = 0.80 → 1 800 б. на ставку 1 000 б.). Округление до копеек
 * (сотых балла) — чтобы баланс не «плыл» на дробях float.
 */
export function payoutForWin(stake: number, payoutK: number): number {
  return Math.round(stake * (1 + payoutK) * 100) / 100;
}

/** Возврат при REFUNDED / VOIDED: ставка целиком, netDelta = 0. */
export function payoutForRefund(stake: number): number {
  return Math.round(stake * 100) / 100;
}

/**
 * Чистое изменение баланса по исходу. Единая точка правды для ledger
 * и для карточки прогноза в истории.
 */
export function netDeltaFor(
  status: SettlementStatus,
  stake: number,
  payoutK: number,
): number {
  if (status === 'WON') {
    return Math.round((payoutForWin(stake, payoutK) - stake) * 100) / 100;
  }
  if (status === 'LOST') return -Math.round(stake * 100) / 100;
  if (status === 'REFUNDED' || status === 'VOIDED') return 0;
  return 0;
}

/**
 * Допуск проскальзывания при подтверждении котировки коридора (ТЗ п.2.4):
 * цена не должна уйти от P₀ дальше, чем на 0.1 * (U − L) / 2.
 */
export function corridorSlippageTolerance(lower: number, upper: number): number {
  return 0.1 * ((upper - lower) / 2);
}

/** Предел задержки Quote Lock: 1 с для 30 с, 3 с для остальных сроков. */
export function quoteLockTtlMs(durationSec: number): number {
  return durationSec <= 30 ? 1_000 : 3_000;
}
