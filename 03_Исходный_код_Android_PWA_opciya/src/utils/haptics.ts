/**
 * Виброотклик (Этап 3, Android-эргономика; Этап 5 — нативный движок).
 *
 * В APK (Capacitor) вибрация идёт через `@capacitor/haptics` — в WebView
 * `navigator.vibrate` часто отсутствует. В браузере/PWA остаётся
 * `navigator.vibrate`. На iOS обоих API нет — вызовы тихо игнорируются,
 * интерфейс не деградирует.
 * Настройка хранится в localStorage и переключается в Кабинете; по умолчанию включена.
 */
const STORAGE_KEY = 'opciya_haptics_enabled';

export type HapticPattern = 'tap' | 'open' | 'win' | 'lose' | 'alert' | 'error';

const PATTERNS: Record<HapticPattern, number | number[]> = {
  tap: 8,
  open: [12, 40, 18],
  win: [18, 60, 18],
  lose: 30,
  alert: [40, 80, 40],
  error: [50, 50, 50],
};

export function hapticsEnabled(): boolean {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === null ? true : stored === '1';
  } catch {
    return false;
  }
}

export function setHapticsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // приватный режим браузера — просто не сохраняем
  }
  if (enabled) haptic('tap');
}

import { isNative, nativeHaptic, type HapticKind } from './native';

type VibratingNavigator = Navigator & { vibrate?: (pattern: number | number[]) => boolean };

/** Соответствие паттернов приложения нативным типам хаптики. */
const NATIVE_MAP: Record<HapticPattern, HapticKind> = {
  tap: 'light',
  open: 'medium',
  win: 'success',
  lose: 'heavy',
  alert: 'warning',
  error: 'error',
};

/** Короткий тактильный отклик; молча выходит, если API или настройка недоступны. */
export function haptic(pattern: HapticPattern = 'tap'): void {
  if (!hapticsEnabled()) return;
  if (isNative()) {
    void nativeHaptic(NATIVE_MAP[pattern]);
    return;
  }
  const nav = typeof navigator === 'undefined' ? null : (navigator as VibratingNavigator);
  if (!nav?.vibrate) return;
  /*
   * Chrome пишет в консоль ошибку «Blocked call to navigator.vibrate because user
   * hasn't tapped», если вибрация вызвана без действия пользователя (v3.34).
   * Ошибка не ловится try/catch и портит отчёт аудита, поэтому вибрацию зовём
   * только после первого касания страницы.
   */
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } })
    .userActivation;
  if (activation && !activation.hasBeenActive) return;
  try {
    nav.vibrate(PATTERNS[pattern]);
  } catch {
    // некоторые браузеры требуют user gesture — игнорируем
  }
}
