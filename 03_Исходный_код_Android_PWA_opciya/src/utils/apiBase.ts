/**
 * Адрес API для собранного приложения (v3.30).
 *
 * В браузере всё просто: фронт и API на одном домене, запросы относительные
 * (`/api/v1/...`), прокси Caddy/Vite разбирается сам. В APK иначе — там WebView
 * отдаёт бандл с источника `https://localhost`, и относительный запрос уходит
 * в никуда: данных нет, экран остаётся пустым.
 *
 * Поэтому адрес API подставляется на сборке: `VITE_API_BASE=https://домен`.
 * Функции вынесены сюда отдельно от `api.ts`, чтобы их можно было проверить
 * тестами без DOM и без запуска приложения.
 */

/** Базовый адрес API: `https://домен` без хвостового слэша, либо пусто. */
export type ApiBase = string;

/**
 * Разбор значения из окружения сборки.
 *
 * Строго только http/https: опечатка (`домен.ru`, `//домен.ru`) не должна
 * молча превращаться в «относительные запросы», которые в APK не работают —
 * лучше пустая база и предупреждение, чем тихо нерабочее приложение.
 */
export function readApiBase(raw: string | undefined | null): ApiBase {
  const value = (raw ?? '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${pathname}`;
  } catch {
    return '';
  }
}

/** Полный адрес запроса: абсолютные адреса не трогаем, относительные дополняем. */
export function apiUrl(base: ApiBase, path: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return path;
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * Адрес WebSocket.
 *
 * Без базы берём текущий хост (браузер, PWA). С базой — хост API и схему
 * `wss:` для https: WebView не разрешает `ws://` со страницы `https://`.
 */
export function wsUrl(
  base: ApiBase,
  locationLike: { protocol: string; host: string },
  params: { token?: string | null; userId?: string },
): string {
  const query = new URLSearchParams();
  if (params.token) query.set('token', params.token);
  else if (params.userId) query.set('userId', params.userId);
  const suffix = query.toString();

  if (base) {
    const url = new URL(base);
    const proto = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${url.host}/ws${suffix ? `?${suffix}` : ''}`;
  }
  const proto = locationLike.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${locationLike.host}/ws${suffix ? `?${suffix}` : ''}`;
}

/**
 * Предупреждение в консоль, если сборка идёт без адреса API: это законно для
 * PWA, но в APK означает пустой экран — пусть будет видно в отладке.
 */
export function warnMissingApiBase(raw: string | undefined | null, isNativeWrapper: boolean): void {
  if (readApiBase(raw) || !isNativeWrapper) return;
  console.warn(
    '[api] VITE_API_BASE не задан, а приложение запущено в оболочке: запросы пойдут ' +
      'на https://localhost и не найдут сервер. Пересоберите с VITE_API_BASE=https://<домен>.',
  );
}
