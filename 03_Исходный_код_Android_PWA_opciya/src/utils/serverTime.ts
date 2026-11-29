/**
 * Синхронизация часов клиента с сервером.
 *
 * Все сроки экспирации (expiresAt), TTL котировки коридора и дневные лимиты
 * считаются по серверному времени UTC. Часы телефона могут «уезжать» на
 * секунды и минуты, поэтому вместо Date.now() в бизнес-таймерах используем
 * serverNow() = Date.now() + измеренное смещение.
 */

let offsetMs = 0;
let samples = 0;

const SNAP_THRESHOLD_MS = 2_000; // резкий переход (смена часов/перезапуск) — сразу принимаем
const MAX_REASONABLE_MS = 24 * 60 * 60 * 1000;

/**
 * Зафиксировать серверное время.
 * @param serverUtc   serverTimeUtc / ts из ответа сервера (мс)
 * @param clientRecvMs локальное время получения (Date.now())
 * @param rttMs       измеренная задержка запроса туда-обратно (мс), по умолчанию 0
 */
export function noteServerTime(serverUtc: number, clientRecvMs = Date.now(), rttMs = 0) {
  if (!Number.isFinite(serverUtc) || serverUtc <= 0) return;
  // При односторонней задержке считаем, что серверное время «в середине» RTT
  const measured = serverUtc + rttMs / 2 - clientRecvMs;
  if (Math.abs(measured) > MAX_REASONABLE_MS) return;

  if (samples === 0 || Math.abs(measured - offsetMs) > SNAP_THRESHOLD_MS) {
    offsetMs = measured;
  } else {
    // Сглаживание, чтобы единичный «дрожащий» замер не дёргал таймеры
    offsetMs = offsetMs * 0.7 + measured * 0.3;
  }
  samples += 1;
}

/** Текущее серверное время (мс UTC) */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/** Текущее смещение часов клиента относительно сервера (мс) */
export function getServerTimeOffsetMs(): number {
  return offsetMs;
}

/** Сбросить измерения (например, при выходе/смене профиля) */
export function resetServerTime() {
  offsetMs = 0;
  samples = 0;
}
