/**
 * Торговые часы инструментов (UTC) и защитное окно ролловера.
 *
 * По ТЗ v1.0 (раздел 2.5):
 *  - FX и металлы: воскресенье 22:00 UTC — пятница 22:00 UTC;
 *  - BTC/USD — 24/7;
 *  - защитное окно ролловера 21:55–22:05 UTC: коридор не выдаётся и прогнозы не открываются.
 *
 * В учебном демо-режиме (DEMO_SIM) окна игнорируются, чтобы тренажёр был доступен
 * в выходные — но в LIVE_FREE статус инструмента честно становится CLOSED.
 */

export const ROLLOVER_GUARD_START_MIN = 21 * 60 + 55; // 21:55 UTC
export const ROLLOVER_GUARD_END_MIN = 22 * 60 + 5; // 22:05 UTC

const SUNDAY_OPEN_MIN = 22 * 60; // воскресенье 22:00
const FRIDAY_CLOSE_MIN = 22 * 60; // пятница 22:00

export type MarketSession = 'OPEN' | 'CLOSED' | 'ROLLOVER';

function minutesOfDayUtc(tsMs: number): number {
  const d = new Date(tsMs);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** Минута от начала недели (Пн 00:00 = 0) */
function minutesOfWeekUtc(tsMs: number): number {
  const d = new Date(tsMs);
  const dow = (d.getUTCDay() + 6) % 7; // Пн=0 … Вс=6
  return dow * 24 * 60 + minutesOfDayUtc(tsMs);
}

export function isRolloverWindow(atMs: number): boolean {
  const m = minutesOfDayUtc(atMs);
  return m >= ROLLOVER_GUARD_START_MIN && m < ROLLOVER_GUARD_END_MIN;
}

/**
 * Сессия рынка для конкретного класса инструмента.
 * Криптовалюта торгуется круглосуточно; остальное — по окну FX.
 */
export function getMarketSession(assetClass: string, atMs: number): MarketSession {
  if (assetClass === 'CRYPTO') return 'OPEN';
  if (isRolloverWindow(atMs)) return 'ROLLOVER';

  const minWeek = minutesOfWeekUtc(atMs);
  // Неделя длится с Пн 00:00 (0) до Вс 24:00 (10080).
  // FX-неделя: Вс 22:00 … Пт 22:00 → [1440*6 + 0? ] пересчёт:
  const fridayClose = 4 * 1440 + FRIDAY_CLOSE_MIN; // 4 = пятница (Пн=0)
  const sundayOpen = 6 * 1440 + SUNDAY_OPEN_MIN; // 6 = воскресенье

  if (minWeek >= fridayClose && minWeek < sundayOpen) return 'CLOSED';
  return 'OPEN';
}

export function isMarketOpen(assetClass: string, atMs: number): boolean {
  return getMarketSession(assetClass, atMs) === 'OPEN';
}

/** Время следующего открытия рынка (мс) — для UI и валидации сроков прогноза */
export function nextMarketOpenMs(assetClass: string, atMs: number): number {
  if (isMarketOpen(assetClass, atMs)) return atMs;
  // Простой и надёжный поиск: шаг 1 минута, горизонт — 4 суток
  let t = Math.ceil(atMs / 60_000) * 60_000;
  const limit = 4 * 24 * 60;
  for (let i = 0; i < limit; i++) {
    if (isMarketOpen(assetClass, t)) return t;
    t += 60_000;
  }
  return t;
}

/**
 * Проверка «прогноз успеет закрыться в торговую сессию»: момент экспирации должен
 * попадать в открытый рынок и не попадать в окно ролловера.
 */
export function canForecastExpireAt(assetClass: string, expiresAtMs: number): boolean {
  if (assetClass === 'CRYPTO') return true;
  return isMarketOpen(assetClass, expiresAtMs);
}

/** Человекочитаемое описание сессии для UI */
export function describeSession(session: MarketSession): string {
  if (session === 'ROLLOVER') return 'Окно ролловера 21:55–22:05 UTC';
  if (session === 'CLOSED') return 'Рынок закрыт (выходные)';
  return 'Рынок открыт';
}
