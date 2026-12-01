/**
 * Сторожевой таймер потока котировок (v3.33).
 *
 * Сервер сам сообщает о проблемах флагами `forceStale` / `forceClosed`, но если
 * сеть пропала молча (Wi-Fi без интернета, спящий ноутбук, залипший прокси),
 * сообщение об этом прийти не может: канал и есть то, что сломалось. Тогда
 * приложение выглядело живым — цена минутной давности, активная кнопка прогноза,
 * — а первое, что видел пользователь, была ошибка отправки.
 *
 * Поэтому поток считается мёртвым по трём независимым признакам:
 *  • устройство без сети (`navigator.onLine`);
 *  • нет соединения с сервером (WebSocket закрыт);
 *  • соединение есть, но новых котировок нет дольше порога.
 *
 * Логика — чистая функция: её видно в тестах и не нужно поднимать браузер.
 */

/** Порог тишины. Сервер публикует тик минимум раз в секунду, штатный порог задержки — 2 с. */
export const FEED_SILENCE_MS = 5000;

export type FeedProblem = 'offline' | 'no-connection' | 'silent' | null;

export interface FeedStateInput {
  /** Устройство считает, что сеть есть. */
  deviceOnline: boolean;
  /** WebSocket с сервером открыт. */
  wsConnected: boolean;
  /** Время последней полученной котировки (мс). 0 — не было ни одной. */
  lastTickAt: number;
  /** Текущее время (мс). Передаётся явно — так функцию можно проверить. */
  now: number;
  thresholdMs?: number;
}

export interface FeedState {
  /** Причина, по которой данные нельзя считать живыми. */
  problem: FeedProblem;
  /** Молчание потока: соединение есть, данных нет. */
  silent: boolean;
  /** Сколько миллисекунд прошло с последней котировки. */
  ageMs: number;
  /** Короткий текст для баннера/подсказки. */
  reason: string | null;
}

export function feedState({
  deviceOnline,
  wsConnected,
  lastTickAt,
  now,
  thresholdMs = FEED_SILENCE_MS,
}: FeedStateInput): FeedState {
  const ageMs = lastTickAt > 0 ? Math.max(0, now - lastTickAt) : Number.POSITIVE_INFINITY;

  if (!deviceOnline) {
    return {
      problem: 'offline',
      silent: true,
      ageMs,
      reason: 'Устройство без сети',
    };
  }
  if (!wsConnected) {
    return {
      problem: 'no-connection',
      silent: false,
      ageMs,
      reason: 'Нет соединения с сервером',
    };
  }
  if (ageMs > thresholdMs) {
    return {
      problem: 'silent',
      silent: true,
      ageMs,
      reason: 'Котировки не поступают',
    };
  }
  return { problem: null, silent: false, ageMs, reason: null };
}
