/**
 * Нативная оболочка Android через Capacitor (Этап 5).
 *
 * В браузере и в PWA всё это — no-op: импорты плагинов безопасны, но вызовы
 * выполняются только при `Capacitor.isNativePlatform()`. Поэтому один и тот же
 * бандл работает и в вебе, и в APK, а логика приложения не раздваивается.
 *
 * Что закрываем:
 *  • StatusBar — цвет и стиль иконок под тёмную/светлую тему, без overlay
 *    (иначе шапка заезжает под строку состояния);
 *  • App.backButton — системная кнопка «Назад» не должна выкидывать из APK:
 *    сначала закрываем меню/модалки, потом возвращаемся на график,
 *    и лишь затем сворачиваем приложение;
 *  • Haptics — на WebView `navigator.vibrate` часто недоступен, поэтому
 *    виброотклик идёт через нативный движок.
 */
import { Capacitor } from '@capacitor/core';

export const isNative = (): boolean => Capacitor.isNativePlatform();

export type ThemeName = 'dark' | 'light';

/** Синхронизирует строку состояния Android с темой приложения. */
export async function syncStatusBar(theme: ThemeName): Promise<void> {
  if (!isNative()) return;
  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    // Style.Dark = светлые иконки (для тёмного фона), Style.Light = тёмные иконки
    await StatusBar.setStyle({ style: theme === 'light' ? Style.Light : Style.Dark });
    await StatusBar.setBackgroundColor({ color: theme === 'light' ? '#f8fafc' : '#0B1120' });
    await StatusBar.setOverlaysWebView({ overlay: false });
  } catch {
    /* плагин отсутствует (веб/старая сборка) — молча пропускаем */
  }
}

export type HapticKind = 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error';

/** Нативная вибрация; возвращает false, если платформа не поддерживает. */
export async function nativeHaptic(kind: HapticKind): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const { Haptics, ImpactStyle, NotificationType } = await import('@capacitor/haptics');
    if (kind === 'light' || kind === 'medium' || kind === 'heavy') {
      const style =
        kind === 'light' ? ImpactStyle.Light : kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Heavy;
      await Haptics.impact({ style });
      return true;
    }
    const type =
      kind === 'success'
        ? NotificationType.Success
        : kind === 'warning'
          ? NotificationType.Warning
          : NotificationType.Error;
    await Haptics.notification({ type });
    return true;
  } catch {
    return false;
  }
}

/**
 * Подписка на системную кнопку «Назад».
 * `handlers` вызываются по приоритету: сначала `onCloseOverlay` (меню, модалка),
 * затем `onGoBack` (возврат на главную вкладку), иначе — сворачивание APK.
 * Возвращает функцию отписки.
 */
export function bindAndroidBackButton(handlers: {
  onCloseOverlay: () => boolean;
  onGoBack: () => boolean;
}): () => void {
  if (!isNative()) return () => {};
  let remove: (() => void) | undefined;
  void import('@capacitor/app')
    .then(async ({ App }) => {
      const listener = await App.addListener('backButton', ({ canGoBack }) => {
        if (handlers.onCloseOverlay()) return;
        if (handlers.onGoBack()) return;
        if (!canGoBack) {
          void App.minimizeApp();
        } else {
          window.history.back();
        }
      });
      remove = () => void listener.remove();
    })
    .catch(() => {
      /* без плагина кнопка работает как обычно в WebView */
    });
  return () => remove?.();
}
