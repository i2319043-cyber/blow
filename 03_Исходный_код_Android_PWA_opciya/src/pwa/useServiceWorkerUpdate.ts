import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Регистрация service worker и управление обновлением (Этап 5).
 *
 * Почему обновление не автоматическое: `skipWaiting()` посреди сессии
 * подменил бы ассеты под работающим React-деревом, а пользователь мог как раз
 * вводить ставку. Поэтому новый SW ждёт в `waiting`, приложение показывает
 * баннер «Доступна новая версия — Обновить», и только по кнопке мы шлём
 * SKIP_WAITING и перезагружаемся по событию `controllerchange`.
 *
 * В dev-режиме (Vite) ничего не делает: собранных `/assets/*` там нет,
 * а кэширование мешало бы горячей перезагрузке.
 */
export function useServiceWorkerUpdate() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const waitingRef = useRef<ServiceWorker | null>(null);
  const reloadingRef = useRef(false);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    let cleanup: (() => void) | undefined;

    const promote = (reg: ServiceWorkerRegistration) => {
      if (!reg.waiting) return;
      waitingRef.current = reg.waiting;
      // Первая установка (страницы ещё не контролировались SW) — это не «апдейт»
      if (navigator.serviceWorker.controller) setUpdateAvailable(true);
    };

    const onControllerChange = () => {
      // Перезагружаемся только если пользователь сам нажал «Обновить»:
      // иначе первый `clients.claim()` перезагружал бы страницу при каждом входе.
      if (reloadingRef.current) window.location.reload();
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        promote(reg);

        const onUpdateFound = () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              waitingRef.current = reg.waiting ?? installing;
              setUpdateAvailable(true);
            }
          });
        };
        reg.addEventListener('updatefound', onUpdateFound);

        // Возврат в приложение (в т.ч. из фона на Android) — момент проверить
        // обновление: пользователь не сидит в сети непрерывно.
        const onVisible = () => {
          if (document.visibilityState === 'visible') void reg.update().catch(() => {});
        };
        document.addEventListener('visibilitychange', onVisible);

        cleanup = () => {
          reg.removeEventListener('updatefound', onUpdateFound);
          document.removeEventListener('visibilitychange', onVisible);
        };
      })
      .catch(() => {
        /* SW не критичен для работы приложения */
      });

    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      cleanup?.();
    };
  }, []);

  const applyUpdate = useCallback(() => {
    const waiting = waitingRef.current;
    if (!waiting) {
      window.location.reload();
      return;
    }
    reloadingRef.current = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
    // Страховка: если controllerchange не придёт (старый браузер/edge case),
    // перезагружаемся сами — новая версия уже установлена.
    window.setTimeout(() => window.location.reload(), 2_500);
  }, []);

  const dismiss = useCallback(() => setDismissed(true), []);

  return { updateAvailable: updateAvailable && !dismissed, applyUpdate, dismiss };
}
