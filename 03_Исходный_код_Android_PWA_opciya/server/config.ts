/**
 * Конфигурация для реального хостинга: разбор env + проверки «до старта».
 *
 * Идея: приложение не должно подниматься в проде с дефолтным секретом,
 * демо-кодом руководителя или CORS «*». Ошибки конфигурации — единственное,
 * что дешевле поймать при запуске, чем через неделю в проде.
 *
 * Всё здесь — чистые функции от `env`, поэтому проверки покрыты юнит-тестами
 * (tests/unit/config.test.ts) и не требуют поднятого сервера.
 */

export type LogFormat = 'json' | 'pretty';
export type ManagerAuthMode = 'demo' | 'credentials' | 'disabled';

export interface AppConfig {
  /** Прод-режим: раздача dist, строгие проверки, демо-вход выключен */
  production: boolean;
  /** Источники для CORS: '*' или явный список */
  corsOrigins: string[] | '*';
  /** Формат логов: json для сборщика логов на VPS, pretty для терминала */
  logFormat: LogFormat;
  /** Как пускаем руководителя */
  managerAuth: ManagerAuthMode;
  /** Отдавать ли статику (dist) самим Node (обычно да на одноузловом хостинге) */
  serveStatic: boolean;
  /** Порт и адрес прослушивания */
  port: number;
  host: string;
}

export type ConfigIssueLevel = 'error' | 'warn';

export interface ConfigIssue {
  level: ConfigIssueLevel;
  key: string;
  message: string;
}

/** Источники, с которых приходит WebView мобильного приложения (Capacitor). */
export const CAPACITOR_ORIGINS = ['https://localhost', 'capacitor://localhost', 'http://localhost'];

const PLACEHOLDER_SECRETS = new Set([
  'change-me',
  'changeme',
  'secret',
  'qa-secret-0123456789abcdef',
  'замените-на-32-случайных-байта',
  'замените-на-32-случайных-байта!',
]);

export function isProductionEnv(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === 'production' || env.SERVE_STATIC === '1';
}

/** Есть ли реальные учётные данные руководителя (логин + хеш пароля). */
export function hasManagerCredentials(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.MANAGER_LOGIN && env.MANAGER_PASSWORD_HASH);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const production = isProductionEnv(env);
  const rawOrigins = (env.ALLOWED_ORIGINS || '').trim();
  let corsOrigins: string[] | '*' = '*';
  if (rawOrigins === '*') {
    corsOrigins = '*';
  } else if (rawOrigins) {
    // Свои домены + WebView мобильного приложения: APK обращается к API с
    // источника `https://localhost`, и без него в списке вход из приложения
    // упадёт на CORS, хотя сайт работает.
    const explicit = rawOrigins
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    corsOrigins = [...new Set([...explicit, ...CAPACITOR_ORIGINS])];
  } else if (production) {
    // Прод без явного списка: свой домен запросы делает same-origin (CORS не нужен),
    // а APK ходит с WebView-источников — их разрешаем по умолчанию.
    corsOrigins = CAPACITOR_ORIGINS;
  }

  const logFormat: LogFormat =
    (env.LOG_FORMAT || (production ? 'json' : 'pretty')).toLowerCase() === 'json' ? 'json' : 'pretty';

  const managerAuth: ManagerAuthMode = hasManagerCredentials(env)
    ? 'credentials'
    : production
      ? 'disabled'
      : 'demo';

  return {
    production,
    corsOrigins,
    logFormat,
    managerAuth,
    serveStatic: env.SERVE_STATIC === '1',
    port: Number(env.API_PORT) > 0 ? Number(env.API_PORT) : 3001,
    host: env.API_HOST || '127.0.0.1',
  };
}

/**
 * Проверки, которые не мешают работать, но о которых нужно знать.
 * Возвращает список; `error` означает «в проде стартовать нельзя».
 */
export function validateConfig(env: NodeJS.ProcessEnv = process.env): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const production = isProductionEnv(env);
  const secret = env.SESSION_SECRET || '';

  if (!secret) {
    issues.push({
      level: production ? 'error' : 'warn',
      key: 'SESSION_SECRET',
      message: 'SESSION_SECRET не задан — токены будут подписаны случайным секретом и умрут при рестарте.',
    });
  } else if (secret.length < 32) {
    issues.push({
      level: production ? 'error' : 'warn',
      key: 'SESSION_SECRET',
      message: `SESSION_SECRET короче 32 символов (${secret.length}). Сгенерируйте: openssl rand -hex 32.`,
    });
  } else if (PLACEHOLDER_SECRETS.has(secret.toLowerCase()) || /замените|change[-_ ]?me/i.test(secret)) {
    issues.push({
      level: production ? 'error' : 'warn',
      key: 'SESSION_SECRET',
      message: 'SESSION_SECRET выглядит как заготовка из примера — замените его.',
    });
  }

  // Связка ключей подписи (v3.23): предыдущие секреты проверяем, но не подписываем.
  const previousRaw = (env.SESSION_SECRET_PREVIOUS || '').trim();
  if (previousRaw) {
    const previous = previousRaw
      .split(/[,;\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    const short = previous.filter((item) => item.length < 32);
    if (short.length > 0) {
      issues.push({
        level: 'warn',
        key: 'SESSION_SECRET_PREVIOUS',
        message: `В SESSION_SECRET_PREVIOUS ${short.length} ключ(а) короче 32 символов — токены с ними не пройдут проверку.`,
      });
    }
    if (previous.length > 3) {
      issues.push({
        level: 'warn',
        key: 'SESSION_SECRET_PREVIOUS',
        message: `В SESSION_SECRET_PREVIOUS ${previous.length} ключей — держите не больше трёх: старые пора отозвать.`,
      });
    }
    if (previous.includes(secret)) {
      issues.push({
        level: 'warn',
        key: 'SESSION_SECRET_PREVIOUS',
        message: 'SESSION_SECRET_PREVIOUS совпадает с текущим SESSION_SECRET — ротации не было.',
      });
    }
  }

  const hasCreds = hasManagerCredentials(env);
  if (production && !hasCreds) {
    const allowDemo = env.ALLOW_DEMO_MANAGER === '1';
    issues.push({
      level: allowDemo ? 'warn' : 'error',
      key: 'MANAGER_LOGIN',
      message: allowDemo
        ? 'Демо-вход руководителя разрешён явно (ALLOW_DEMO_MANAGER=1) — только для пилота, не для эксплуатации.'
        : 'В проде нужны MANAGER_LOGIN + MANAGER_PASSWORD_HASH (node server/tools/managerCredentials.ts) либо явный ALLOW_DEMO_MANAGER=1 для пилота.',
    });
  }
  if (!production && !hasCreds && !env.MANAGER_DEMO_CODE) {
    issues.push({
      level: 'warn',
      key: 'MANAGER_DEMO_CODE',
      message: 'MANAGER_DEMO_CODE не задан — вход руководителя будет по дефолтному DEMO-MANAGER.',
    });
  }
  if (hasCreds && env.MANAGER_PASSWORD_HASH && !/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/i.test(env.MANAGER_PASSWORD_HASH)) {
    issues.push({
      level: 'error',
      key: 'MANAGER_PASSWORD_HASH',
      message: 'MANAGER_PASSWORD_HASH должен быть в формате scrypt$<saltHex>$<hashHex> — сгенерируйте его утилитой.',
    });
  }
  if (production && env.MANAGER_TOTP_SECRET && env.MANAGER_TOTP_SECRET.length < 16) {
    issues.push({
      level: 'error',
      key: 'MANAGER_TOTP_SECRET',
      message: 'MANAGER_TOTP_SECRET слишком короткий — нужен base32-секрет от аутентификатора (32 символа).',
    });
  }
  // Хранилище (v3.25): postgres включается только вместе с DATABASE_URL,
  // иначе сервер не стартует — это уже проверяет AppStore, здесь предупреждаем.
  const backend = env.STORE_BACKEND || 'sqlite';
  if (!['sqlite', 'json', 'postgres'].includes(backend)) {
    issues.push({
      level: production ? 'error' : 'warn',
      key: 'STORE_BACKEND',
      message: `Неизвестный STORE_BACKEND=${backend}: допустимы sqlite, json, postgres.`,
    });
  }
  if (backend === 'postgres' && !env.DATABASE_URL) {
    issues.push({
      level: production ? 'error' : 'warn',
      key: 'DATABASE_URL',
      message: 'STORE_BACKEND=postgres требует DATABASE_URL (postgres://user:пароль@host:5432/opciya).',
    });
  }
  if (production && backend === 'postgres' && !/sslmode=/.test(env.DATABASE_URL || '')) {
    issues.push({
      level: 'warn',
      key: 'DATABASE_URL',
      message: 'DATABASE_URL без sslmode: для базы на другом узле добавьте sslmode=require.',
    });
  }

  if (production && env.ALLOWED_ORIGINS === '*') {
    issues.push({
      level: 'warn',
      key: 'ALLOWED_ORIGINS',
      message: 'CORS открыт для любых источников — на проде перечислите домены через запятую.',
    });
  }
  if (production && env.ALLOW_LEGACY_AUTH === '1') {
    issues.push({
      level: 'warn',
      key: 'ALLOW_LEGACY_AUTH',
      message: 'Вход по контакту (/auth/session) включён в проде: любой, кто знает чужой контакт, войдёт в аккаунт. Только для пилота.',
    });
  }
  if (production && env.ALLOW_LEGACY_IDENTITY === '1') {
    issues.push({
      level: 'error',
      key: 'ALLOW_LEGACY_IDENTITY',
      message: 'ALLOW_LEGACY_IDENTITY=1 позволяет подделывать личность заголовками — на проде запрещено.',
    });
  }
  if (production && (env.STORE_BACKEND || 'sqlite') === 'json') {
    issues.push({
      level: 'warn',
      key: 'STORE_BACKEND',
      message: 'STORE_BACKEND=json переписывает весь файл — для 1000 пользователей используйте sqlite.',
    });
  }
  const debounce = Number(env.STORE_SAVE_DEBOUNCE_MS);
  if (production && Number.isFinite(debounce) && debounce > 0 && debounce < 500) {
    issues.push({
      level: 'warn',
      key: 'STORE_SAVE_DEBOUNCE_MS',
      message: `STORE_SAVE_DEBOUNCE_MS=${debounce} — слишком часто для снапшот-записи, рекомендуется 1500–2000.`,
    });
  }
  if (production && !env.DATA_DIR) {
    issues.push({
      level: 'warn',
      key: 'DATA_DIR',
      message: 'DATA_DIR не задан — данные лягут рядом с кодом и потеряются при пересборке релиза.',
    });
  }
  // Web Push (v3.19): ключи либо оба, либо ни одного. Один ключ без пары —
  // гарантированно нерабочая конфигурация, её лучше поймать при старте.
  const vapidPublic = (env.VAPID_PUBLIC_KEY || '').trim();
  const vapidPrivate = (env.VAPID_PRIVATE_KEY || '').trim();
  if (Boolean(vapidPublic) !== Boolean(vapidPrivate)) {
    issues.push({
      level: production ? 'error' : 'warn',
      key: 'VAPID_PUBLIC_KEY',
      message: 'Задан только один VAPID-ключ. Нужны оба: VAPID_PUBLIC_KEY и VAPID_PRIVATE_KEY (npm run push:vapid).',
    });
  } else if (!vapidPublic && production) {
    issues.push({
      level: 'warn',
      key: 'VAPID_PUBLIC_KEY',
      message: 'Web Push выключен: без VAPID-ключей уведомления на телефон не отправляются (npm run push:vapid).',
    });
  }
  if (production && (env.VAPID_SUBJECT || '').trim() === '') {
    issues.push({
      level: 'warn',
      key: 'VAPID_SUBJECT',
      message: 'VAPID_SUBJECT не задан — подставлен mailto:admin@opciya.invalid. Укажите реальный mailto: или https:-адрес.',
    });
  }
  if (production && !env.SESSION_SECRET) {
    // уже добавлено выше, без дубля
  }
  return issues;
}

export function hasErrors(issues: ConfigIssue[]): boolean {
  return issues.some((issue) => issue.level === 'error');
}

/** Человекочитаемый вывод проблем: по строке на пункт. */
export function formatIssues(issues: ConfigIssue[]): string[] {
  return issues.map((issue) => `[${issue.level}] ${issue.key}: ${issue.message}`);
}
