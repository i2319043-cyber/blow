/**
 * FCM-уведомления в установленном APK (v3.22).
 *
 * В WebView нет Push API, поэтому Web Push (src/pwa/useWebPush.ts) в APK
 * недоступен. Здесь — второй канал: нативный плагин
 * `@capacitor/push-notifications` получает FCM-токен устройства, приложение
 * отправляет его на сервер (`POST /push/fcm/register`), а сервер шлёт
 * уведомления через FCM HTTP v1.
 *
 * Требования к сборке: `google-services.json` в `android/app/` (без него Gradle
 * не применит плагин, и FCM в APK просто не включится) и сервисный аккаунт
 * Firebase в env сервера (`FCM_SERVICE_ACCOUNT_JSON`).
 *
 * В браузере все функции — no-op: один и тот же бандл обслуживает и APK, и PWA.
 */
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { api } from '../api';

const TOKEN_KEY = 'opciya_fcm_token';
const ENABLED_KEY = 'opciya_fcm_enabled';

type PushPlugin = typeof import('@capacitor/push-notifications').PushNotifications;

export function isNativePushAvailable(): boolean {
  return Capacitor.isNativePlatform();
}

/** Плагин подгружаем лениво: в браузере его нативные вызовы не нужны вовсе. */
async function plugin(): Promise<PushPlugin | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const module = await import('@capacitor/push-notifications');
    return module.PushNotifications;
  } catch {
    return null;
  }
}

export function nativePushEnabledLocally(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) === '1' && Boolean(localStorage.getItem(TOKEN_KEY));
  } catch {
    return false;
  }
}

function storeToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(ENABLED_KEY, '1');
  } catch {
    /* приватный режим — обойдёмся без сохранения */
  }
}

function forgetToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(ENABLED_KEY);
  } catch {
    /* ignore */
  }
}

async function sendTokenToServer(token: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await api.pushFcmRegister({
      token,
      platform: 'android',
      deviceName: navigator.userAgent.slice(0, 100),
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Включение: разрешение → регистрация в FCM → токен → отправка на сервер.
 *
 * Токен приходит асинхронно через событие `registration`, поэтому ждём его с
 * таймаутом: плагин может молчать, если в проекте не настроен Firebase.
 */
export async function enableNativePush(timeoutMs = 15_000): Promise<{ ok: boolean; error?: string }> {
  const push = await plugin();
  if (!push) return { ok: false, error: 'Нативный push-плагин недоступен в этой сборке.' };

  try {
    const permission = await push.requestPermissions();
    if (permission.receive !== 'granted') {
      return { ok: false, error: 'Разрешение на уведомления не выдано — включите его в настройках Android.' };
    }

    const tokenPromise = new Promise<string>((resolve, reject) => {
      let registrationHandle: PluginListenerHandle | null = null;
      let errorHandle: PluginListenerHandle | null = null;
      const timer = setTimeout(() => {
        void registrationHandle?.remove();
        void errorHandle?.remove();
        reject(new Error('FCM не вернул токен. Проверьте google-services.json и сервисный аккаунт Firebase.'));
      }, timeoutMs);

      void push.addListener('registration', (token) => {
        clearTimeout(timer);
        void registrationHandle?.remove();
        void errorHandle?.remove();
        resolve(token.value);
      }).then((handle) => {
        registrationHandle = handle;
      });

      void push.addListener('registrationError', (error) => {
        clearTimeout(timer);
        void registrationHandle?.remove();
        void errorHandle?.remove();
        reject(new Error(error.error || 'Ошибка регистрации в FCM'));
      }).then((handle) => {
        errorHandle = handle;
      });
    });

    await push.register();
    const token = await tokenPromise;
    storeToken(token);

    const sent = await sendTokenToServer(token);
    if (!sent.ok) {
      // Токен есть, но сервер его не принял (например, FCM выключен на сервере)
      return { ok: false, error: sent.error };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** Выключение: снять токен на сервере и в FCM, забыть локально. */
export async function disableNativePush(): Promise<void> {
  let token: string | null = null;
  try {
    token = localStorage.getItem(TOKEN_KEY);
  } catch {
    token = null;
  }
  if (token) {
    await api.pushFcmUnregister(token).catch(() => undefined);
  }
  const push = await plugin();
  if (push) {
    await push.unregister().catch(() => undefined);
    await push.removeAllListeners().catch(() => undefined);
  }
  forgetToken();
}

/**
 * Перерегистрация при старте из фона: FCM иногда ротирует токен сам.
 * Вызывается из App после входа; ошибок не пробрасывает.
 */
export async function refreshNativePushToken(): Promise<void> {
  if (!isNativePushAvailable() || !nativePushEnabledLocally()) return;
  const push = await plugin();
  if (!push) return;
  try {
    const registration = await new Promise<string>((resolve, reject) => {
      let handle: PluginListenerHandle | null = null;
      const timer = setTimeout(() => {
        void handle?.remove();
        reject(new Error('timeout'));
      }, 10_000);
      void push
        .addListener('registration', (token) => {
          clearTimeout(timer);
          void handle?.remove();
          resolve(token.value);
        })
        .then((registered) => {
          handle = registered;
        });
    });
    await push.register();
    const token = await registration;
    storeToken(token);
    await sendTokenToServer(token);
  } catch {
    /* нет сети/нет FCM — попробуем в следующий запуск */
  }
}

/**
 * Обработка тапа по уведомлению: переходим по `url` из data.
 * Регистрируется один раз в App; возвращает функцию отписки.
 */
export async function listenNotificationTaps(): Promise<() => void> {
  const push = await plugin();
  if (!push) return () => undefined;
  const handle = await push.addListener('pushNotificationActionPerformed', (action) => {
    const url = action.notification?.data?.url;
    if (typeof url === 'string' && url.startsWith('/')) {
      window.location.assign(url);
    }
  });
  return () => void handle.remove();
}
