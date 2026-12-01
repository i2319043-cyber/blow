/* Service worker «Опции» (Этап 5).
 *
 * Стратегии:
 *  • навигация (HTML): network-first → кэш → офлайн-оболочка. Так после деплоя
 *    пользователь получает новую версию при следующем открытии, но при
 *    отсутствии сети приложение всё равно стартует;
 *  • ассеты сборки `/assets/*` (в имени файла есть хэш): cache-first, они
 *    неизменяемы, повторный запрос не нужен;
 *  • иконки/manifest: stale-while-revalidate (мгновенно из кэша, обновление в фоне);
 *  • `/api/*` и `/ws` — никогда не кэшируем: котировки и прогнозы должны быть живыми.
 *
 * Обновление версии: новый SW встаёт в waiting и НЕ активируется сам. Клиент
 * показывает баннер «Доступна новая версия», по кнопке присылает SKIP_WAITING,
 * после `controllerchange` перезагружается — так пользователь не теряет
 * введённую ставку посреди ввода.
 */

const SW_VERSION = 'opciya-pwa-v5';
const STATIC_CACHE = `${SW_VERSION}-static`;
const RUNTIME_CACHE = `${SW_VERSION}-runtime`;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png',
  '/icon-maskable.svg',
  '/icon-manager-192.png',
  '/icon-manager-512.png',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      // cache: 'reload' — не берём ответы из HTTP-кэша браузера при обновлении SW
      .then((cache) => Promise.all(SHELL_ASSETS.map((url) => cache.add(new Request(url, { cache: 'reload' })))))
      .catch(() => {
        /* часть ассетов может отсутствовать в dev — установка не должна падать */
      }),
  );
  // skipWaiting вызывается только по команде клиента (баннер «Обновить»)
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key !== STATIC_CACHE && key !== RUNTIME_CACHE).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'GET_VERSION') {
    event.source?.postMessage({ type: 'VERSION', version: SW_VERSION });
  }
});

async function networkFirstNavigation(request) {
  try {
    const fresh = await fetch(request);
    const cache = await caches.open(RUNTIME_CACHE);
    cache.put('/index.html', fresh.clone());
    return fresh;
  } catch {
    const cached = (await caches.match('/index.html')) || (await caches.match('/'));
    if (cached) return cached;
    return new Response('Офлайн: приложение не закэшировано', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const fresh = await fetch(request);
  if (fresh.ok) {
    const cache = await caches.open(STATIC_CACHE);
    cache.put(request, fresh.clone());
  }
  return fresh;
}

async function staleWhileRevalidate(request) {
  const cached = await caches.match(request);
  const network = fetch(request)
    .then((fresh) => {
      if (fresh.ok) {
        caches.open(STATIC_CACHE).then((cache) => cache.put(request, fresh.clone()));
      }
      return fresh;
    })
    .catch(() => cached);
  return cached || network;
}

/**
 * Web Push (v3.19).
 *
 * Показывать уведомление обязательно: если обработчик `push` не вызывает
 * `showNotification`, Chrome/Android покажет своё служебное «сайт обновлён в
 * фоне» и может отозвать разрешение.
 */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Опция';
  const body = typeof data.body === 'string' ? data.body : '';
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: typeof data.tag === 'string' && data.tag ? data.tag : 'opciya',
      data: { url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/' },
      // Тихо, если пользователь сам выключил звук уведомлений в системе.
      silent: false,
    }),
  );
});

/**
 * Тап по уведомлению: если приложение уже открыто — фокусируем существующую
 * вкладку и переходим по ссылке, иначе открываем новую. Иначе на Android
 * появлялся бы дубль вкладки при каждом уведомлении.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        if ('focus' in client) {
          if ('navigate' in client) {
            try {
              await client.navigate(target);
            } catch {
              /* навигация может быть запрещена — просто фокусируемся */
            }
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })(),
  );
});

/**
 * Браузер иногда ротирует подписку сам (pushsubscriptionchange). Пересоздать
 * её можно только зная публичный VAPID-ключ, а он приходит с сервера по
 * авторизованному запросу — из SW это сделать нельзя (нет сессии).
 * Поэтому просто уведомляем открытые вкладки: приложение на следующем
 * `visibilitychange` переподпишется через useWebPush().refresh().
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' });
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/ws')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request));
    return;
  }
  event.respondWith(staleWhileRevalidate(request));
});
