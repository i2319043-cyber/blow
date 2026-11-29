/**
 * Виброотклик (Этап 3, Android-эргономика).
 *
 * Использует `navigator.vibrate` (Android/Chrome). На iOS API отсутствует —
 * вызовы тихо игнорируются, интерфейс не деградирует.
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

type VibratingNavigator = Navigator & { vibrate?: (pattern: number | number[]) => boolean };

/** Короткий тактильный отклик; молча выходит, если API или настройка недоступны. */
export function haptic(pattern: HapticPattern = 'tap'): void {
  if (!hapticsEnabled()) return;
  const nav = typeof navigator === 'undefined' ? null : (navigator as VibratingNavigator);
  if (!nav?.vibrate) return;
  try {
    nav.vibrate(PATTERNS[pattern]);
  } catch {
    // некоторые браузеры требуют user gesture — игнорируем
  }
}
