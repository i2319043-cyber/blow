import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { PushSubscriptionInfo } from '../types';

/**
 * Web Push на клиенте (v3.19).
 *
 * Порядок, который требует браузер:
 *  1. разрешение `Notification.requestPermission()` — только из обработчика
 *     действия пользователя (иначе Chrome молча блокирует запрос);
 *  2. `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })` —
 *     без `userVisibleOnly` Chrome отказывает;
 *  3. отправка endpoint+ключей на сервер.
 *
 * Ограничения, о которых честно сообщаем в интерфейсе:
 *  • в dev-режиме Vite service worker не регистрируется (см.
 *    useServiceWorkerUpdate) — push проверяется на собранной версии;
 *  • внутри APK (Capacitor WebView) Push API недоступен: там нужен FCM-канал,
 *    которого у нас нет. Поэтому `supported` = false и UI это объясняет.
 */

/** base64url → Uint8Array: в таком виде браузер принимает VAPID-ключ. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = typeof atob === 'function' ? atob(base64) : '';
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Приложение запущено внутри APK (Capacitor), а не в браузере. */
export function isNativeShell(): boolean {
  return typeof window !== 'undefined' && Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.());
}

export function pushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativeShell()) return false;
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

export interface WebPushState {
  supported: boolean;
  /** Канал настроен на сервере (есть VAPID-ключи). */
  serverEnabled: boolean;
  /** Есть активная подпись этого браузера. */
  enabled: boolean;
  busy: boolean;
  error: string | null;
  devices: PushSubscriptionInfo[];
  /** Ключи эфемерные (стенд): после рестарта сервера подписку надо обновить. */
  ephemeral: boolean;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  sendTest: () => Promise<string>;
  refresh: () => Promise<void>;
}

export function useWebPush(): WebPushState {
  const supported = pushSupported();
  const [serverEnabled, setServerEnabled] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<PushSubscriptionInfo[]>([]);
  const [ephemeral, setEphemeral] = useState(false);
  const publicKeyRef = useRef<string>('');

  const refresh = useCallback(async () => {
    if (!supported) return;
    try {
      const [config, subs] = await Promise.all([api.pushConfig(), api.pushSubscriptions()]);
      publicKeyRef.current = config.publicKey;
      setServerEnabled(config.enabled);
      setEphemeral(config.ephemeral);
      setDevices(subs.subscriptions);
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      setEnabled(Boolean(subscription) && subs.subscriptions.length > 0);
      if (!config.enabled) setError(config.reason ?? 'Push не настроен на сервере.');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [supported]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enable = useCallback(async () => {
    if (!supported) {
      setError('Этот браузер не поддерживает push-уведомления.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const config = await api.pushConfig();
      if (!config.enabled || !config.publicKey) {
        setError(config.reason ?? 'Push не настроен на сервере — уведомления недоступны.');
        return;
      }
      publicKeyRef.current = config.publicKey;

      const permission =
        Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
      if (permission !== 'granted') {
        setError('Разрешение на уведомления не выдано. Включите его в настройках браузера для этого сайта.');
        return;
      }

      const registration =
        (await navigator.serviceWorker.getRegistration()) ??
        (await navigator.serviceWorker.register('/sw.js'));
      await navigator.serviceWorker.ready;

      const existing = await registration.pushManager.getSubscription();
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(config.publicKey) as BufferSource,
        }));

      const json = subscription.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
        setError('Браузер вернул неполную подписку — попробуйте ещё раз.');
        return;
      }
      await api.pushSubscribe({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        userAgent: navigator.userAgent.slice(0, 200),
      });
      setEnabled(true);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [refresh, supported]);

  const disable = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        // Сначала сервер, потом браузер: если сервер не ответил, локальная
        // подпись останется — иначе пользователь видел бы «выключено», а
        // уведомления продолжали приходить.
        await api.pushUnsubscribe(subscription.endpoint);
        await subscription.unsubscribe();
      }
      setEnabled(false);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const sendTest = useCallback(async (): Promise<string> => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.pushTest();
      const { delivery } = result;
      if (delivery.sent > 0) return `Отправлено на устройств: ${delivery.sent}`;
      if (delivery.skipped === 'NO_SUBSCRIPTIONS') return 'Нет подключённых устройств — включите уведомления.';
      if (delivery.skipped === 'DISABLED') return 'Push выключен на сервере.';
      return `Не доставлено (ошибок: ${delivery.failed}). Проверьте разрешение браузера.`;
    } catch (err) {
      setError((err as Error).message);
      return (err as Error).message;
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    supported,
    serverEnabled,
    enabled,
    busy,
    error,
    devices,
    ephemeral,
    enable,
    disable,
    sendTest,
    refresh,
  };
}
