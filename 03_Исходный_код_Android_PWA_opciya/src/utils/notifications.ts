/**
 * Системные уведомления PWA (Этап 3).
 *
 * Показываются только когда вкладка/приложение не на виду (иначе дублируют
 * тосты внутри интерфейса). Настройка хранится в localStorage, разрешение
 * запрашивается явно при включении в Кабинете.
 */
const STORAGE_KEY = 'opciya_notify_enabled';

export function notificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function notificationsEnabled(): boolean {
  if (!notificationsSupported()) return false;
  try {
    return localStorage.getItem(STORAGE_KEY) === '1' && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

/** Включает/выключает уведомления. Возвращает фактическое состояние. */
export async function setNotificationsEnabled(enabled: boolean): Promise<boolean> {
  if (!notificationsSupported()) return false;
  try {
    if (!enabled) {
      localStorage.setItem(STORAGE_KEY, '0');
      return false;
    }
    const permission =
      Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') {
      localStorage.setItem(STORAGE_KEY, '0');
      return false;
    }
    localStorage.setItem(STORAGE_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

/** Локальное уведомление (без push-сервера): исход прогноза, ответ руководителя. */
export function pushLocalNotification(title: string, body: string, tag?: string): void {
  if (!notificationsEnabled()) return;
  if (typeof document !== 'undefined' && !document.hidden) return; // на экране есть тост
  try {
    new Notification(title, {
      body,
      tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      silent: false,
    });
  } catch {
    // некоторые браузеры требуют service worker registration — молча пропускаем
  }
}
