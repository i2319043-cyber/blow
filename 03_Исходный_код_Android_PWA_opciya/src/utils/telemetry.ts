/**
 * Клиентская телеметрия ошибок (v3.17).
 *
 * Зачем: при 1000 пользователях сбой JS на конкретном устройстве иначе
 * обнаруживается только по жалобе. Отправляем минимум: текст ошибки, стек,
 * путь экрана (без query — там бывают токены). Никаких балансов, чатов и
 * идентификаторов устройств.
 *
 * Правила:
 *  • одна и та же ошибка отправляется не чаще раза за сессию;
 *  • сетевые ошибки и AbortError игнорируются (это не баг приложения);
 *  • отправка не должна сама вызывать ошибки — всё в try/catch.
 */

import { apiUrl, readApiBase } from './apiBase';

/**
 * Адрес отчётов об ошибках. В APK относительный путь вёл бы на https://localhost,
 * то есть ошибки с телефонов терялись бы молча.
 */
const ENDPOINT = apiUrl(readApiBase(import.meta.env?.VITE_API_BASE), '/api/v1/client-errors');
const MAX_PER_SESSION = 20;

const seen = new Set<string>();
let sent = 0;

/** Путь экрана без query и hash: токены в логах не нужны. */
function safeLocation(): string {
  try {
    return `${window.location.origin}${window.location.pathname}`;
  } catch {
    return 'unknown';
  }
}

function isNoise(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes('failed to fetch') ||
    text.includes('networkerror') ||
    text.includes('load failed') ||
    text.includes('aborterror') ||
    text.includes('the operation was aborted') ||
    text.includes('resizeobserver') ||
    text === 'script error.'
  );
}

function report(kind: 'error' | 'rejection', message: string, stack?: string): void {
  if (!message || isNoise(message)) return;
  const key = `${kind}:${message}`;
  if (seen.has(key) || sent >= MAX_PER_SESSION) return;
  seen.add(key);
  sent += 1;

  const body = JSON.stringify({
    message: `${kind}: ${message}`.slice(0, 500),
    stack: stack?.slice(0, 4000),
    url: safeLocation(),
    ua: navigator.userAgent.slice(0, 300),
    ts: Date.now(),
  });

  try {
    if (navigator.sendBeacon) {
      // sendBeacon переживает уход со страницы; тип — text/plain, парсер всё равно JSON
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
      return;
    }
  } catch {
    // переходим к fetch
  }

  void fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {
    // телеметрия не должна влиять на работу приложения
  });
}

/** Подписка на глобальные ошибки. Вызывается один раз при старте приложения. */
export function installClientErrorReporting(): void {
  if (typeof window === 'undefined') return;

  window.addEventListener('error', (event) => {
    const error = event.error as Error | undefined;
    report('error', error?.message || event.message || 'unknown error', error?.stack);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as { message?: string; stack?: string } | string | undefined;
    if (typeof reason === 'string') {
      report('rejection', reason);
      return;
    }
    report('rejection', reason?.message || 'unhandled rejection', reason?.stack);
  });
}

/** Ручная отправка (например, из обработчика ошибки загрузки данных). */
export function reportClientError(message: string, stack?: string): void {
  report('error', message, stack);
}
