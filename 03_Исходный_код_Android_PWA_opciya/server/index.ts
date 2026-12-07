import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import {
  ChatAttachment,
  Direction,
  DURATION_OPTIONS,
  FeedMode,
  Forecast,
  SystemStatus,
} from '../src/types.js';
import { INSTRUMENTS, TICK_STALE_AFTER_MS, marketData } from './marketData.js';
import {
  canForecastExpireAt,
  describeSession,
  getMarketSession,
  nextMarketOpenMs,
} from './marketHours.js';
import { corridorEngine } from './corridorEngine.js';
import { isSettlementLate, resolveOutcome, settlementMaxDelayMs } from './settlement.js';
import { signalEngine } from './signalEngine.js';
import { store } from './store.js';
import { PUSH_TOPICS, PushService, readPushConfig, type SubscriptionInput } from './push.js';
import { FcmService, readFcmConfig, type FcmNotification } from './fcm.js';
import { rateLimit, rateLimitStats } from './rateLimit.js';
import { EventBus, type BusMessage } from './fanout.js';
import { metrics, metricsMiddleware } from './metrics.js';
import {
  headlineFor,
  overallStatus,
  renderStatusPage,
  type StatusCheck,
  type StatusModel,
} from './statusPage.js';
import { formatIssues, hasErrors, readConfig, validateConfig } from './config.js';
import { accessLog } from './accessLog.js';
import { readDemoManagerCode, readManagerCredentials, verifyManagerLogin } from './managerAuth.js';
import { hashPassword, verifyPassword } from './totp.js';
import {
  MAX_INVITES_PER_REQUEST,
  checkInvite,
  describeInviteReject,
  inviteStatus,
  normalizeInviteCode,
} from './invites.js';
import { sanitizeImage, securityHeaders } from './images.js';
import {
  authSessionSchema,
  chatMessageSchema,
  chatReadSchema,
  corridorQuoteSchema,
  createForecastSchema,
  forecastReflectionSchema,
  clientErrorSchema,
  deleteAccountSchema,
  invitesSchema,
  loginSchema,
  managerChatReplySchema,
  managerBalanceAdjustmentSchema,
  managerSessionSchema,
  registerSchema,
  refreshTokenSchema,
  fcmRegisterSchema,
  fcmUnregisterSchema,
  managerStatusSchema,
  pushSubscribeSchema,
  pushTestSchema,
  pushUnsubscribeSchema,
  resetBalanceSchema,
  systemModeSchema,
  validateBody,
} from './schemas.js';
import {
  SESSION_TTL_MS,
  configureSessionSecret,
  sessionKeyring,
  sessionSecretsFromEnv,
  issueSessionToken,
  safeEqual,
  tokenFromRequest,
  verifySessionToken,
} from './session.js';
import {
  countActive as countActiveRefreshTokens,
  issueRefreshToken,
  revokeAllForUser,
  revokeRefreshToken,
  rotateRefreshToken,
  type RefreshRole,
} from './refreshTokens.js';

const PORT = Number(process.env.API_PORT || 3001);
const ALLOWED_DURATIONS = new Set(DURATION_OPTIONS.map((d) => d.sec));

const CONFIG = readConfig();

/** true с момента SIGTERM/SIGINT: readiness сразу начинает отдавать 503. */
let serverShuttingDown = false;
const PRODUCTION_MODE = CONFIG.production;

/**
 * Web Push (v3.19). В проде ключи обязаны быть в env — иначе push выключен.
 * На стенде генерируем временную пару, чтобы функцию можно было проверить
 * с телефона; после рестарта такие подписки перестанут работать (в лог пишем).
 */
const PUSH_CONFIG = readPushConfig(process.env, { generateEphemeral: !CONFIG.production });
const pushService = new PushService({ config: PUSH_CONFIG, store });

/**
 * FCM — канал для установленного APK (v3.22). Web Push в WebView не работает,
 * поэтому уведомления в приложении доставляет Firebase. Конфигурация
 * необязательна: без сервисного аккаунта канал выключен, APK живёт как раньше.
 */
const FCM_CONFIG = readFcmConfig(process.env);
const fcmService = new FcmService({ config: FCM_CONFIG, store });

if (fcmService.enabled) {
  console.log(`[fcm] включён: проект ${FCM_CONFIG.projectId}`);
} else {
  console.warn(`[fcm] выключен: ${FCM_CONFIG.disabledReason}`);
}

if (!pushService.enabled) {
  console.warn(`[push] выключен: ${PUSH_CONFIG.disabledReason}`);
} else if (pushService.ephemeral) {
  console.warn(
    '[push] VAPID-ключи сгенерированы на старте (стенд) — подписки умрут при рестарте. ' +
      'Для постоянной работы задайте VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY (npm run push:vapid).',
  );
} else {
  console.log('[push] включён: VAPID-ключи из env');
}

const app = express();
// Production topology has one reverse proxy (Caddy). Trust exactly that hop;
// trusting every forwarded address lets clients spoof IP-based rate limits.
app.set('trust proxy', 1);
app.set('x-powered-by', false);
app.use(securityHeaders(PRODUCTION_MODE));
app.use(accessLog({ format: CONFIG.logFormat }));
/**
 * CORS: в проде — только свои домены и WebView мобильного приложения,
 * вне прода — любые источники (Vite-прокси, локальные стенды).
 * `origin: true` в cors() отражает запрошенный Origin, поэтому список
 * проверяется самим cors, а не нами вручную.
 */
app.use(
  cors(
    CONFIG.corsOrigins === '*'
      ? { origin: true }
      : { origin: CONFIG.corsOrigins, optionsSuccessStatus: 204 },
  ),
);
app.use(express.json({ limit: '8mb' }));

/**
 * В проде пользовательские маршруты без валидного токена не обслуживаются:
 * иначе запрос «без личности» молча уходил бы в демо-аккаунт (resolveUserId
 * умеет такой откат для стенда). Руководитель проходит отдельной проверкой.
 */
const USER_SCOPED_PREFIXES = ['/api/v1/account', '/api/v1/forecasts', '/api/v1/chat', '/api/v1/quotes', '/api/v1/signals'];
app.use((req, res, next) => {
  if (!CONFIG.production) {
    next();
    return;
  }
  const scoped = USER_SCOPED_PREFIXES.some((prefix) => req.path.startsWith(prefix));
  if (!scoped) {
    next();
    return;
  }
  const verified = verifySessionToken(tokenFromRequest(req));
  if (!verified.ok) {
    res.status(401).json({ error: 'AUTH_REQUIRED', message: 'Нужен вход: сессия не найдена или истекла.' });
    return;
  }
  if (verified.payload.role !== 'MANAGER') {
    const user = store.getUser(verified.payload.sub);
    if (!user || user.deletedAt) {
      res.status(403).json({ error: 'ACCOUNT_DELETED', message: 'Учётная запись удалена.' });
      return;
    }
    if (user.status === 'BLOCKED') {
      res.status(403).json({
        error: 'ACCOUNT_BLOCKED',
        message: user.blockReason || 'Учётная запись заблокирована руководителем.',
      });
      return;
    }
  }
  next();
});

// Лимиты частоты запросов: вход защищаем от подбора, действия — от флуда.
// Ключ лимитера — IP, а за операторским NAT (CGNAT) один IP делят сотни
// пользователей. Поэтому пороги переопределяются через env: на проде с 1000
// пользователей `RATE_LIMIT_AUTH_MAX` нужно поднимать, иначе часть людей будет
// получать 429 при обычном входе. Окна при этом остаются прежними.
const envLimit = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

const limitAuth = rateLimit({
  name: 'auth',
  limit: envLimit('RATE_LIMIT_AUTH_MAX', 10),
  windowMs: 5 * 60_000,
});
const limitManagerAuth = rateLimit({
  name: 'manager-auth',
  limit: envLimit('RATE_LIMIT_MANAGER_AUTH_MAX', 5),
  windowMs: 5 * 60_000,
});
const limitForecast = rateLimit({
  name: 'forecast',
  limit: envLimit('RATE_LIMIT_FORECAST_MAX', 60),
  windowMs: 60_000,
});
const limitQuote = rateLimit({
  name: 'corridor',
  limit: envLimit('RATE_LIMIT_CORRIDOR_MAX', 180),
  windowMs: 60_000,
});
const limitChat = rateLimit({
  name: 'chat',
  limit: envLimit('RATE_LIMIT_CHAT_MAX', 40),
  windowMs: 60_000,
});
const limitLogin = rateLimit({
  name: 'login',
  limit: envLimit('RATE_LIMIT_LOGIN_MAX', 20),
  windowMs: 5 * 60_000,
});
const limitErrors = rateLimit({
  name: 'client-errors',
  limit: envLimit('RATE_LIMIT_CLIENT_ERRORS_MAX', 30),
  windowMs: 60_000,
});
const limitExport = rateLimit({
  name: 'export',
  limit: envLimit('RATE_LIMIT_EXPORT_MAX', 10),
  windowMs: 60_000,
});
/** Push: подписка/отписка/тест. Отдельное окно — тест не должен съедать лимит чата. */
const limitPush = rateLimit({
  name: 'push',
  limit: envLimit('RATE_LIMIT_PUSH_MAX', 20),
  windowMs: 60_000,
});

/**
 * Личность пользователя: приоритет у подписанного сессионного токена.
 * Незащищённый заголовок `x-user-id` остаётся только как совместимый режим
 * для отладки/стенда и отключается переменной ALLOW_LEGACY_IDENTITY=0.
 */
const LEGACY_IDENTITY_ALLOWED = process.env.ALLOW_LEGACY_IDENTITY !== '0';
let legacyIdentityWarned = false;

function warnLegacyIdentity() {
  if (legacyIdentityWarned) return;
  legacyIdentityWarned = true;
  console.warn(
    '[auth] запрос без сессионного токена — используется незащищённый x-user-id ' +
      '(ALLOW_LEGACY_IDENTITY=0 отключает этот режим)',
  );
}

/** Пользователь без служебных полей (хеш пароля никогда не уходит клиенту). */
function sanitizeUser<T extends { passwordHash?: string | null }>(user: T): Omit<T, 'passwordHash'> {
  const { passwordHash: _hidden, ...rest } = user;
  return rest;
}

function resolveUserId(req: express.Request): string {
  const verified = verifySessionToken(tokenFromRequest(req));
  if (verified.ok && store.getUser(verified.payload.sub)) return verified.payload.sub;

  if (LEGACY_IDENTITY_ALLOWED) {
    const hdr = req.header('x-user-id');
    if (hdr && store.getUser(hdr)) {
      warnLegacyIdentity();
      return hdr;
    }
  }
  return store.getDefaultUser().id;
}

// Track WebSocket connections
interface ClientSocket {
  ws: WebSocket;
  userId: string;
  role: 'USER' | 'MANAGER';
}
const wsClients = new Set<ClientSocket>();

/**
 * Доставка в соединения ЭТОГО процесса (v3.26). Вызывается и напрямую шиной
 * для локальных событий, и при получении события из Redis от другого инстанса.
 */
function deliverToLocalSockets(message: BusMessage) {
  if (message.type === 'all') {
    const str = JSON.stringify(message.payload);
    for (const c of wsClients) {
      if (c.ws.readyState === WebSocket.OPEN) c.ws.send(str);
    }
    return;
  }
  const str = JSON.stringify(message.payload);
  for (const c of wsClients) {
    if (c.ws.readyState === WebSocket.OPEN && (c.userId === message.userId || c.role === 'MANAGER')) {
      c.ws.send(str);
    }
  }
}

/**
 * Шина событий (v3.26): локальная доставка + публикация в Redis, чтобы
 * соединения на других инстансах тоже получили событие. Без REDIS_URL
 * работает ровно как раньше — только внутри процесса.
 */
const eventBus = new EventBus({ deliver: deliverToLocalSockets });

function broadcastAll(payload: unknown) {
  eventBus.publishAll(payload);
}

function broadcastToUser(userId: string, payload: unknown) {
  eventBus.publishUser(userId, payload);
}

/**
 * Уведомление пользователя по всем доступным каналам: Web Push (браузер) и
 * FCM (APK). Каналы независимы — падение одного не должно мешать другому,
 * поэтому ошибки только логируются. Вызов не ждём (`void`): ответ API не
 * должен зависеть от доступности Google.
 */
function notifyUser(userId: string, notification: FcmNotification) {
  void pushService
    .sendToUser(userId, {
      title: notification.title,
      body: notification.body,
      url: notification.url,
      tag: notification.tag,
      kind: notification.kind,
    })
    .catch((error) => console.warn('[push]', (error as Error).message));
  void fcmService
    .sendToUser(userId, notification)
    .catch((error) => console.warn('[fcm]', (error as Error).message));
}

function getSystemStatus(): SystemStatus {
  return {
    feedMode: marketData.feedMode,
    krakenConnected: marketData.krakenConnected,
    forceStale: marketData.forceStale,
    forceClosed: marketData.forceClosed,
    autoFallback: marketData.autoFallback,
    bootSeq: marketData.getBootSeq(),
    lastTickAgeMs: marketData.getMaxTickAgeMs(),
    tickStaleAfterMs: TICK_STALE_AFTER_MS,
    spikesFiltered: marketData.spikesFiltered,
    fxSession: getMarketSession('FX', Date.now()),
    nextFxOpenAt: nextMarketOpenMs('FX', Date.now()),
    serverTimeUtc: Date.now(),
    freeSourcesSummary: 'Kraken Public WS v2 · ECB Frankfurter · GoldAPI (0 ₽)',
  };
}

// ============================================================
// CLIENT API (/api/v1/*) — Приложение №1 («Опция»)
// ============================================================

/**
 * Версия приложения для проверки «что развёрнуто на хосте».
 * Не тянем package.json в рантайм: при сборке dist он не копируется.
 */
const APP_VERSION = process.env.APP_VERSION || '3.39.0';
const APP_COMMIT = process.env.APP_COMMIT || 'unknown';
const STARTED_AT = Date.now();

/**
 * Метрики (v3.29): счётчики запросов и длительностей.
 *
 * Ставится до маршрутов, чтобы учитывались все, включая 404. Сам `/metrics`,
 * `/status` и `/health` из счётчиков исключены внутри middleware — иначе
 * скрейп Prometheus засорял бы график запросов.
 */
app.use(metricsMiddleware());

/**
 * Доступ к служебным экранам.
 *
 * По умолчанию открыты, как и `/health`: в них нет ни секретов, ни имён
 * пользователей, а владельцу важно открыть их с телефона по одной ссылке.
 * Если закрыть всё же нужно — `STATUS_TOKEN` (страница) и `METRICS_TOKEN`
 * (метрики) в окружении; принимается `?token=` и `Authorization: Bearer`.
 */
function serviceAccessAllowed(req: express.Request, token: string | undefined): boolean {
  if (!token) return true;
  const fromHeader = req.header('authorization');
  const bearer = fromHeader?.toLowerCase().startsWith('bearer ') ? fromHeader.slice(7).trim() : undefined;
  const query = typeof req.query.token === 'string' ? req.query.token : undefined;
  const header = req.header('x-status-token') ?? undefined;
  return [bearer, query, header].some((candidate) => candidate && candidate === token);
}

/**
 * Сбор модели статуса: те же проверки, что в `scripts/selfcheck.mjs`, но
 * изнутри процесса — без TLS (его видит только клиент) и без прав доступа.
 */
async function collectStatus(): Promise<StatusModel> {
  const checks: StatusCheck[] = [];
  const add = (check: StatusCheck) => checks.push(check);

  const storageWritable = await store.pingStorage();
  const storage = store.storageInfo();
  add({
    id: 'storage',
    title: 'Хранилище',
    status: storageWritable ? 'ok' : 'fail',
    detail: `${storage.backend}${'target' in storage && storage.target ? ` · ${storage.target}` : ''} — ${
      storageWritable ? 'доступно на запись' : 'недоступно на запись'
    }`,
    hint: storageWritable ? undefined : 'Проверьте диск и права на каталог данных (или соединение с PostgreSQL).',
  });

  add({
    id: 'shutdown',
    title: 'Готовность принимать трафик',
    status: serverShuttingDown ? 'warn' : 'ok',
    detail: serverShuttingDown ? 'идёт остановка: /ready отвечает 503' : '/ready отвечает 200, инстанс принимает запросы',
  });

  const system = getSystemStatus();
  const tickAgeSec = Math.round((system.lastTickAgeMs || 0) / 1000);
  const staleAfterMs = system.tickStaleAfterMs ?? TICK_STALE_AFTER_MS;
  const staleAfterSec = Math.round(staleAfterMs / 1000);
  const stale = (system.lastTickAgeMs || 0) > staleAfterMs && !system.forceStale;
  add({
    id: 'feed',
    title: 'Котировки',
    status: stale ? 'warn' : 'ok',
    detail: `${system.feedMode}${system.krakenConnected ? ' · kraken подключён' : ' · kraken недоступен'}${
      system.forceStale ? ' · принудительно устаревшие (стенд)' : ''
    } · последний тик ${tickAgeSec} с назад (порог ${staleAfterSec} с)`,
    hint: stale
      ? 'В выходные FX и металлы закрыты с Пт 22:00 до Вс 22:00 UTC — это норма. В будни проверьте сеть и ключи источников.'
      : undefined,
  });

  const bus = eventBus.stats;
  add({
    id: 'bus',
    title: 'События между инстансами',
    status: 'ok',
    detail:
      bus.mode === 'redis'
        ? `redis · опубликовано ${bus.published}, принято ${bus.received}, отброшено ${bus.dropped}`
        : 'локальная шина (инстанс один) — так и должно быть',
  });

  const rate = rateLimitStats();
  add({
    id: 'ratelimit',
    title: 'Лимиты запросов',
    status: 'ok',
    detail: `${rate.backend === 'redis' ? 'общие для всех инстансов (redis)' : 'локальные (memory)'}, активных окон ${rate.buckets}`,
  });

  add({
    id: 'push',
    title: 'Уведомления',
    status: pushService.enabled ? (pushService.ephemeral ? 'warn' : 'ok') : 'warn',
    detail: [
      pushService.enabled
        ? pushService.ephemeral
          ? 'Web Push включён на временных VAPID-ключах'
          : 'Web Push включён'
        : 'Web Push выключен',
      fcmService.enabled ? `FCM включён (${fcmService.projectId})` : 'FCM выключен',
    ].join(' · '),
    hint: pushService.enabled && !pushService.ephemeral && fcmService.enabled
      ? undefined
      : 'VAPID-ключи: npm run push:vapid. FCM: сервисный аккаунт Firebase (см. deploy/MOBILE_DEPLOY.md).',
  });

  add({
    id: 'auth',
    title: 'Вход руководителя',
    status: CONFIG.managerAuth === 'credentials' ? 'ok' : 'warn',
    detail:
      CONFIG.managerAuth === 'credentials'
        ? 'логин + пароль + TOTP'
        : CONFIG.managerAuth === 'demo'
          ? 'демо-код (только для стенда)'
          : 'выключен',
    hint: CONFIG.managerAuth === 'credentials' ? undefined : 'Сгенерируйте доступ: npm run manager:credentials.',
  });

  const keyring = sessionKeyring();
  add({
    id: 'keys',
    title: 'Ключ подписи сессий',
    status: keyring.previousKids.length > 3 ? 'warn' : 'ok',
    detail: `текущий ${keyring.kid}, принимается предыдущих: ${keyring.previousKids.length}`,
    hint: keyring.previousKids.length > 3 ? 'Держите не больше трёх: старые пора отозвать.' : undefined,
  });

  // Журнал: сумма дельт должна совпадать с последним balance_after у каждого
  // пользователя. O(записей), но выполняется только при открытии страницы.
  const users = store.getUsers();
  let ledgerRows = 0;
  let ledgerMismatches = 0;
  let ledgerSum = 0;
  for (const user of users) {
    const entries = store.getLedger(user.id);
    if (entries.length === 0) continue;
    ledgerRows += entries.length;
    let sum = 0;
    for (const entry of entries) sum += entry.delta;
    ledgerSum += sum;
    const last = entries.reduce((a, b) => (a.id > b.id ? a : b));
    if (Math.abs(last.balanceAfter - Math.round(sum * 100) / 100) > 0.011) ledgerMismatches += 1;
  }
  add({
    id: 'ledger',
    title: 'Журнал операций',
    status: ledgerMismatches > 0 ? 'fail' : 'ok',
    detail: `${ledgerRows} записей, сумма ${Math.round(ledgerSum * 100) / 100} б.${
      ledgerMismatches > 0 ? `, расхождений: ${ledgerMismatches}` : ' · цепочка сходится'
    }`,
    hint: ledgerMismatches > 0 ? 'Не пишите в базу вручную. Сверьтесь с резервной копией: scripts/restore-drill.mjs.' : undefined,
  });

  const openForecasts = store.getOpenForecasts().length;
  add({
    id: 'data',
    title: 'Данные',
    status: 'ok',
    detail: `пользователей ${users.length}, открытых прогнозов ${openForecasts}, WebSocket-соединений ${wsClients.size}`,
  });

  const memory = process.memoryUsage();
  const heapMb = Math.round(memory.heapUsed / 1024 / 1024);
  add({
    id: 'memory',
    title: 'Память процесса',
    status: heapMb > 900 ? 'warn' : 'ok',
    detail: `heap ${heapMb} МБ, rss ${Math.round(memory.rss / 1024 / 1024)} МБ`,
    hint: heapMb > 900 ? 'Проверьте утечку: рост heap при стабильной нагрузке — повод к перезапуску и разбору.' : undefined,
  });

  const overall = overallStatus(checks);
  return {
    app: 'Опция',
    version: APP_VERSION,
    commit: APP_COMMIT,
    node: process.version,
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
    generatedAt: Date.now(),
    overall,
    checks,
    headline: headlineFor(checks, overall),
    // p95 по маршрутам за 5 минут: среднее в /metrics такое не показывает (v3.36)
    latency: metrics.latencySnapshot(),
  };
}

/** Страница статуса для человека: открывается с телефона, без консоли. */
app.get('/status', async (req, res) => {
  if (!serviceAccessAllowed(req, process.env.STATUS_TOKEN)) {
    res.status(401).type('text/html').send('<h1>401</h1><p>Нужен STATUS_TOKEN: добавьте ?token=… к адресу.</p>');
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(renderStatusPage(await collectStatus()));
});

/** То же в JSON: страница сама себя обновляет этим адресом, плюс удобно мониторингу. */
app.get('/status.json', async (req, res) => {
  if (!serviceAccessAllowed(req, process.env.STATUS_TOKEN)) {
    res.status(401).json({ error: 'STATUS_TOKEN_REQUIRED' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(await collectStatus());
});

/**
 * Метрики для Prometheus. Гейджи считаются в момент скрейпа: uptime, память,
 * число соединений, состояние шины и лимитов. Счётчики HTTP копятся middleware.
 */
app.get('/metrics', (req, res) => {
  if (!serviceAccessAllowed(req, process.env.METRICS_TOKEN)) {
    res.status(401).type('text/plain').send('# метрики закрыты: нужен METRICS_TOKEN\n');
    return;
  }
  const memory = process.memoryUsage();
  const bus = eventBus.stats;
  const rate = rateLimitStats();
  const system = getSystemStatus();
  res.setHeader('Cache-Control', 'no-store');
  res.type('text/plain; version=0.0.4; charset=utf-8').send(
    metrics.render([
      { name: 'opciya_up', help: '1 — процесс жив и отвечает', value: 1 },
      {
        name: 'opciya_build_info',
        help: 'Версия, сборка и версия Node (всегда 1)',
        value: 1,
        labels: { version: APP_VERSION, commit: APP_COMMIT, node: process.version },
      },
      { name: 'opciya_uptime_seconds', help: 'Время работы процесса, секунды', value: () => Math.round((Date.now() - STARTED_AT) / 1000) },
      { name: 'opciya_ws_clients', help: 'Открытых WebSocket-соединений', value: () => wsClients.size },
      { name: 'opciya_users_total', help: 'Пользователей в хранилище', value: () => store.getUsers().length },
      { name: 'opciya_forecasts_open', help: 'Открытых прогнозов', value: () => store.getOpenForecasts().length },
      { name: 'opciya_bus_published_total', help: 'Событий опубликовано в шину', value: () => bus.published },
      { name: 'opciya_bus_received_total', help: 'Событий получено из шины', value: () => bus.received },
      { name: 'opciya_bus_dropped_total', help: 'Событий отброшено (своё эхо и мусор)', value: () => bus.dropped },
      { name: 'opciya_bus_redis', help: '1 — шина на Redis, 0 — локальная', value: () => (bus.mode === 'redis' ? 1 : 0) },
      { name: 'opciya_rate_limit_redis', help: '1 — лимиты общие (Redis), 0 — локальные', value: () => (rate.backend === 'redis' ? 1 : 0) },
      { name: 'opciya_rate_limit_buckets', help: 'Активных окон лимитера', value: () => rate.buckets },
      { name: 'opciya_tick_age_seconds', help: 'Возраст последней котировки, секунды', value: () => Math.round((system.lastTickAgeMs || 0) / 1000) },
      {
        name: 'opciya_feed_stale',
        help: '1 — данные фида устарели, 0 — свежие',
        value: () => ((system.lastTickAgeMs || 0) > (system.tickStaleAfterMs ?? TICK_STALE_AFTER_MS) ? 1 : 0),
      },
      { name: 'opciya_process_heap_bytes', help: 'Использовано heap, байты', value: () => memory.heapUsed },
      { name: 'opciya_process_rss_bytes', help: 'RSS процесса, байты', value: () => memory.rss },
      { name: 'opciya_process_memory_external_bytes', help: 'Память вне heap (буферы), байты', value: () => memory.external },
    ]),
  );
});

app.get('/api/v1/health', (_req, res) => {
  res.json({
    ok: true,
    app: 'Опция',
    version: APP_VERSION,
    commit: APP_COMMIT,
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
    stage: 1,
    mode: 'educational_virtual_points',
    system: getSystemStatus(),
    storage: store.storageInfo(),
    auth: {
      accessTtlMinutes: Math.round(SESSION_TTL_MS / 60000),
      refreshRotation: true,
      activeRefreshTokens: countActiveRefreshTokens(store.getRefreshTokens()),
      /**
       * Связка ключей подписи (v3.23): kid текущего ключа и предыдущих, которые
       * ещё принимаются. Сами секреты наружу не отдаются никогда.
       */
      keys: sessionKeyring(),
    },
    /** Где считается лимит: redis (общий для инстансов) или memory (локальный). */
    rateLimit: rateLimitStats(),
    /** Как устроен вход руководителя: credentials (пароль+TOTP) | demo | disabled */
    managerAuth: CONFIG.managerAuth,
    /** Web Push: включён ли канал уведомлений и откуда взяты VAPID-ключи. */
    push: { enabled: pushService.enabled, ephemeral: pushService.ephemeral },
    /**
     * Шина событий (v3.26): redis — события доходят до соединений на других
     * инстансах, local — только внутри процесса.
     */
    bus: eventBus.stats,
    /** FCM: канал для APK. Включён только при наличии сервисного аккаунта. */
    fcm: { enabled: fcmService.enabled, projectId: fcmService.enabled ? fcmService.projectId : null },
    node: process.version,
  });
});

/**
 * Readiness-проверка для хостинга (Caddy/healthcheck/монитор).
 * Отличается от health: отвечает 503, когда инстанс не должен принимать
 * трафик — идёт остановка или каталог данных недоступен для записи.
 * Состояние фида намеренно не влияет: демо-режим и закрытый рынок — норма.
 */
app.get('/api/v1/ready', async (_req, res) => {
  const storage = store.storageInfo();
  // Для PostgreSQL «доступно» — это живой SELECT 1, для файловых бэкендов —
  // каталог данных на запись. Проверка асинхронная, поэтому обработчик async.
  const storageWritable = await store.pingStorage();

  const shuttingDown = serverShuttingDown;
  const ready = storageWritable && !shuttingDown;
  res.status(ready ? 200 : 503).json({
    ok: ready,
    ready,
    version: APP_VERSION,
    checks: {
      storage: storageWritable ? 'ok' : 'unavailable',
      storageBackend: storage.backend,
      shuttingDown,
    },
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
  });
});

app.get('/api/v1/version', (_req, res) => {
  res.json({ version: APP_VERSION, commit: APP_COMMIT, node: process.version });
});

/**
 * Клиентская телеметрия (v3.17): ошибки JS с устройств.
 *
 * Без аутентификации по той же причине, что и health: ошибка может случиться
 * до входа. Принимаем только текст ошибки и адрес экрана — без токенов,
 * баланса и содержимого чата. Лимит — 30 отчётов в минуту с IP.
 */
app.post('/api/v1/client-errors', limitErrors, validateBody(clientErrorSchema), (req, res) => {
  const body = req.body as { message: string; stack?: string; url?: string; ua?: string; ts?: number };
  console.warn(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'warn',
      msg: 'client-error',
      message: body.message.slice(0, 500),
      stack: body.stack?.slice(0, 1500),
      url: body.url?.slice(0, 300),
      ua: body.ua?.slice(0, 300),
      clientTs: body.ts,
    }),
  );
  res.status(202).json({ ok: true });
});

/**
 * Пара токенов для клиента: короткий access + одноразовый refresh.
 * Возвращаемая форма одинакова для входа, входа руководителя и обмена,
 * поэтому клиент разбирает ответ одним кодом.
 */
function issueAuthPair(
  userId: string,
  role: RefreshRole,
  mfa: boolean,
  accessTtlMs?: number,
): {
  sessionToken: string;
  sessionExpiresAt: number;
  refreshToken: string;
  refreshExpiresAt: number;
  role: RefreshRole;
} {
  const access = issueSessionToken(userId, role, { mfa, ...(accessTtlMs ? { ttlMs: accessTtlMs } : {}) });
  const issued = issueRefreshToken({ userId, role, mfa }, store.getRefreshTokens());
  store.saveRefreshTokens(issued.records);
  return {
    sessionToken: access.token,
    sessionExpiresAt: access.payload.exp,
    refreshToken: issued.token,
    refreshExpiresAt: issued.record.expiresAt,
    role,
  };
}

app.post('/api/v1/auth/session', limitAuth, validateBody(authSessionSchema), (req, res) => {
  const { displayName, contact, consent152Fz, acceptEduMode } = req.body as {
    displayName?: string;
    contact?: string;
    consent152Fz?: boolean;
    acceptEduMode?: boolean;
  };
  if (CONFIG.production && process.env.ALLOW_LEGACY_AUTH !== '1') {
    res.status(410).json({
      error: 'AUTH_DEPRECATED',
      message:
        'Вход по контакту отключён: зарегистрируйтесь по инвайту от руководителя или войдите по логину и паролю.',
    });
    return;
  }
  if (!consent152Fz || !acceptEduMode) {
    res.status(400).json({
      error: 'CONSENT_REQUIRED',
      message: 'Необходимо подтвердить согласие 152-ФЗ и понимание учебного режима (виртуальные баллы).',
    });
    return;
  }
  const user =
    contact && contact.trim()
      ? store.registerOrLogin(displayName || 'Участник', contact)
      : store.getDefaultUser();
  store.markUserSeen(user.id);

  const role: RefreshRole = user.role === 'MANAGER' ? 'MANAGER' : 'USER';
  const auth = issueAuthPair(user.id, role, role === 'MANAGER');
  res.json({
    user: sanitizeUser(user),
    balance: store.getBalance(user.id),
    lockedStake: store.getLockedStake(user.id),
    ...auth,
  });
});

/**
 * Регистрация по инвайту (v3.17).
 *
 * Инвайт подтверждает, что человек «из списка» (его выдал руководитель),
 * а логин и пароль пользователь выбирает сам. Код гасится в одном месте
 * с проверкой пригодности — повторно тот же инвайт не сработает.
 */
app.post('/api/v1/auth/register', limitAuth, validateBody(registerSchema), (req, res) => {
  const body = req.body as {
    inviteCode: string;
    login: string;
    password: string;
    displayName?: string;
    contact?: string;
  };
  const code = normalizeInviteCode(body.inviteCode);
  const invite = code ? store.findInvite(code) : null;
  const check = checkInvite(invite);
  if (!check.ok) {
    res.status(403).json({
      error: `INVITE_${check.reason ?? 'NOT_FOUND'}`,
      message: describeInviteReject(check.reason),
    });
    return;
  }

  const login = body.login.trim().toLowerCase();
  if (store.getUserByLogin(login)) {
    res.status(409).json({ error: 'LOGIN_TAKEN', message: 'Этот логин уже занят — выберите другой.' });
    return;
  }

  const user = store.createUserWithCredentials({
    login,
    passwordHash: hashPassword(body.password),
    displayName: body.displayName || login,
    contact: body.contact || `${login}@local`,
    inviteCode: code,
  });
  store.consumeInvite(code, user.id);
  const auth = issueAuthPair(user.id, 'USER', false);
  res.status(201).json({
    user: sanitizeUser(user),
    balance: store.getBalance(user.id),
    lockedStake: store.getLockedStake(user.id),
    ...auth,
  });
});

/** Вход по логину и паролю. Ответы не различают «нет такого» и «неверный пароль». */
app.post('/api/v1/auth/login', limitLogin, validateBody(loginSchema), (req, res) => {
  const { login, password } = req.body as { login: string; password: string };
  const user = store.getUserByLogin(login);
  if (user?.deletedAt) {
    res.status(403).json({ error: 'ACCOUNT_DELETED', message: 'Учётная запись удалена.' });
    return;
  }
  if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'Неверный логин или пароль.' });
    return;
  }
  if (user.status === 'BLOCKED') {
    res.status(403).json({
      error: 'ACCOUNT_BLOCKED',
      message: user.blockReason || 'Учётная запись заблокирована руководителем.',
    });
    return;
  }
  const role: RefreshRole = user.role === 'MANAGER' ? 'MANAGER' : 'USER';
  store.markUserSeen(user.id);
  const auth = issueAuthPair(user.id, role, role === 'MANAGER');
  res.json({
    user: sanitizeUser(user),
    balance: store.getBalance(user.id),
    lockedStake: store.getLockedStake(user.id),
    ...auth,
  });
});

/**
 * Выдача токена руководителя для Приложения №2 (Этап 2).
 * На стенде код задаётся переменной MANAGER_DEMO_CODE (по умолчанию DEMO-MANAGER);
 * в продакшне здесь должен быть реальный вход руководителя + TOTP.
 * Важно: токен даёт только доступ к /api/v1/manager/* и не позволяет менять
 * котировки, исходы, границы коридора или историю — таких эндпоинтов нет.
 */
app.post('/api/v1/auth/manager-session', limitManagerAuth, validateBody(managerSessionSchema), (req, res) => {
  const body = req.body as { managerCode?: string; login?: string; password?: string; totp?: string };
  const ttlMs = 2 * 60 * 60 * 1000; // 2 часа

  // Основной путь: логин + пароль (scrypt) + TOTP. Используется на VPS.
  const credentials = readManagerCredentials();
  if (credentials) {
    const result = verifyManagerLogin(
      { login: body.login ?? '', password: body.password ?? '', totp: body.totp },
      credentials,
    );
    if (result === 'totp_required') {
      res.status(401).json({
        error: 'MANAGER_TOTP_REQUIRED',
        message: 'Введите код из приложения-аутентификатора.',
      });
      return;
    }
    if (result === 'totp_invalid') {
      res.status(401).json({
        error: 'MANAGER_TOTP_INVALID',
        message: 'Неверный или просроченный код подтверждения.',
      });
      return;
    }
    if (result !== 'ok') {
      res.status(401).json({
        error: 'MANAGER_CODE_INVALID',
        message: 'Неверный логин или пароль руководителя.',
      });
      return;
    }
    const auth = issueAuthPair(`manager:${credentials.login}`, 'MANAGER', true, ttlMs);
    res.json({
      ...auth,
      role: 'MANAGER',
      note: credentials.totpSecret
        ? 'Вход руководителя: пароль + одноразовый код (TOTP).'
        : 'Вход руководителя: только пароль — включите MANAGER_TOTP_SECRET на проде.',
    });
    return;
  }

  // Стенд/пилот: демо-код. В проде этот путь выключен, если нет ALLOW_DEMO_MANAGER=1.
  const demoCode = readDemoManagerCode();
  if (!demoCode) {
    res.status(503).json({
      error: 'MANAGER_AUTH_DISABLED',
      message: 'Вход руководителя не настроен: задайте MANAGER_LOGIN и MANAGER_PASSWORD_HASH.',
    });
    return;
  }
  if (typeof body.managerCode !== 'string' || !safeEqual(body.managerCode, demoCode)) {
    res.status(401).json({
      error: 'MANAGER_CODE_INVALID',
      message: 'Неверный код доступа руководителя.',
    });
    return;
  }
  const auth = issueAuthPair('mgr-demo-001', 'MANAGER', true, ttlMs);
  res.json({
    ...auth,
    role: 'MANAGER',
    note: 'Демо-стенд: код берётся из MANAGER_DEMO_CODE, реальный вход руководителя не реализован.',
  });
});

/**
 * Обмен refresh-токена на новую пару (ротация). Одноразовый refresh при
 * повторном использовании отзывает всю семью — это признак кражи.
 */
app.post('/api/v1/auth/refresh', limitAuth, validateBody(refreshTokenSchema), (req, res) => {
  const { refreshToken } = req.body as { refreshToken: string };
  const result = rotateRefreshToken(refreshToken, store.getRefreshTokens());
  store.saveRefreshTokens(result.records);

  if (!result.ok) {
    const map: Record<typeof result.reason, { error: string; message: string }> = {
      INVALID: { error: 'REFRESH_INVALID', message: 'Refresh-токен неизвестен. Войдите заново.' },
      EXPIRED: { error: 'REFRESH_EXPIRED', message: 'Сессия истекла. Войдите заново.' },
      REVOKED: { error: 'REFRESH_REVOKED', message: 'Refresh-токен отозван. Войдите заново.' },
      REUSE_DETECTED: {
        error: 'REFRESH_REUSE_DETECTED',
        message: 'Повторное использование refresh-токена: все сессии этого устройства отозваны. Войдите заново.',
      },
    };
    const body = map[result.reason];
    res.status(401).json({
      ...body,
      reason: result.reason,
      sessionsRevoked: result.reason === 'REUSE_DETECTED',
    });
    return;
  }

  if (result.record.role === 'USER') store.markUserSeen(result.record.userId);
  const access = issueSessionToken(result.record.userId, result.record.role, {
    mfa: result.record.mfa,
  });
  res.json({
    sessionToken: access.token,
    sessionExpiresAt: access.payload.exp,
    refreshToken: result.token,
    refreshExpiresAt: result.record.expiresAt,
    role: result.record.role,
    rotated: true,
  });
});

/** Явный выход: отзывает конкретный refresh-токен (access доживает свой TTL). */
app.post('/api/v1/auth/logout', limitAuth, validateBody(refreshTokenSchema), (req, res) => {
  const { refreshToken } = req.body as { refreshToken: string };
  const { revoked, records } = revokeRefreshToken(refreshToken, store.getRefreshTokens());
  store.saveRefreshTokens(records);
  res.json({ revoked });
});

app.get('/api/v1/instruments', (_req, res) => {
  const items = INSTRUMENTS.map((inst) => ({
    ...inst,
    tick: marketData.getLatestTick(inst.symbol) || null,
  }));
  res.json({ instruments: items, system: getSystemStatus() });
});

app.get('/api/v1/providers', (_req, res) => {
  res.json({
    providers: marketData.providerStates(),
    feedMode: marketData.feedMode,
  });
});

app.get('/api/v1/market/:symbol/candles', (req, res) => {
  const symbol = decodeURIComponent(req.params.symbol);
  const tf = (req.query.tf as '5s' | '15s' | '1m' | '5m' | '15m' | '1h') || '1m';
  const candles = marketData.getCandles(symbol, tf);
  res.json({ symbol, tf, candles, tick: marketData.getLatestTick(symbol) || null });
});

app.post('/api/v1/quotes/corridor', limitQuote, validateBody(corridorQuoteSchema), (req, res) => {
  const { symbol, durationSec } = req.body as { symbol?: string; durationSec?: number };
  if (!symbol || !durationSec || !ALLOWED_DURATIONS.has(durationSec)) {
    res.status(400).json({ error: 'INVALID_PARAMS', message: 'Некорректный инструмент или срок.' });
    return;
  }
  const inst = marketData.getInstrument(symbol);
  const session = inst ? getMarketSession(inst.assetClass, Date.now()) : 'OPEN';
  if (inst && marketData.feedMode === 'LIVE_FREE' && session !== 'OPEN') {
    res.status(409).json({
      error: session === 'ROLLOVER' ? 'ROLLOVER_WINDOW' : 'MARKET_CLOSED',
      message:
        session === 'ROLLOVER'
          ? 'Окно ролловера 21:55–22:05 UTC — котировка коридора недоступна.'
          : 'Рынок закрыт на выходные — котировка коридора недоступна.',
      nextOpenAt: nextMarketOpenMs(inst.assetClass, Date.now()),
    });
    return;
  }
  const quote = corridorEngine.createQuote(symbol, durationSec);
  res.json({ quote });
});

// Обработчик async (v3.25): ответ уходит только после того, как ставка и прогноз
// записаны. Для SQLite это синхронная запись, для PG — дожидаемся транзакции,
// чтобы клиент не увидел «принято», а после падения процесса прогноза не было.
app.post('/api/v1/forecasts', limitForecast, validateBody(createForecastSchema), async (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'USER_NOT_FOUND' });
    return;
  }
  if (user.status === 'BLOCKED') {
    res.status(403).json({
      error: 'ACCOUNT_BLOCKED',
      message: `Аккаунт заблокирован руководителем: ${user.blockReason || 'причина не указана'}`,
    });
    return;
  }

  const { clientRequestId, symbol, direction, durationSec, stake, quoteId, tag, note } = req.body as {
    clientRequestId?: string;
    symbol?: string;
    direction?: Direction;
    durationSec?: number;
    stake?: number;
    quoteId?: string;
    tag?: Forecast['tag'];
    note?: string | null;
  };

  if (!clientRequestId || !symbol || !direction || !durationSec || typeof stake !== 'number') {
    res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'Заполните все параметры прогноза.' });
    return;
  }
  if (!ALLOWED_DURATIONS.has(durationSec)) {
    res.status(400).json({ error: 'INVALID_DURATION', message: 'Допустимы сроки от 30 с до 6 ч.' });
    return;
  }
  if (!['HIGHER', 'LOWER', 'CORRIDOR'].includes(direction)) {
    res.status(400).json({ error: 'INVALID_DIRECTION' });
    return;
  }
  if (stake < 10 || stake > 100_000 || !Number.isFinite(stake)) {
    res.status(400).json({ error: 'INVALID_STAKE', message: 'Сумма прогноза должна быть от 10 до 100 000 баллов.' });
    return;
  }

  // Idempotency check (anti double-click)
  const dup = store.findForecastByClientRequest(userId, clientRequestId);
  if (dup) {
    res.json({
      forecast: dup,
      balance: store.getBalance(userId),
      lockedStake: store.getLockedStake(userId),
      idempotentReplay: true,
    });
    return;
  }

  const inst = marketData.getInstrument(symbol);
  const tick = marketData.getLatestTick(symbol);
  if (!inst || !tick) {
    res.status(400).json({ error: 'INSTRUMENT_UNAVAILABLE', message: 'Нет данных по инструменту.' });
    return;
  }
  if (tick.status === 'CLOSED') {
    res.status(409).json({ error: 'MARKET_CLOSED', message: 'Рынок закрыт — прогнозы временно недоступны.' });
    return;
  }
  if (tick.status === 'STALE') {
    res.status(409).json({ error: 'FEED_STALE', message: 'Котировки задерживаются — прогноз отклонён.' });
    return;
  }

  // Торговые часы: вне сессии (LIVE_FREE) прогнозы не открываются
  const session = getMarketSession(inst.assetClass, Date.now());
  if (marketData.feedMode === 'LIVE_FREE' && session !== 'OPEN') {
    res.status(409).json({
      error: session === 'ROLLOVER' ? 'ROLLOVER_WINDOW' : 'MARKET_CLOSED',
      message: `Прогнозы недоступны: ${describeSession(session).toLowerCase()}.`,
      nextOpenAt: nextMarketOpenMs(inst.assetClass, Date.now()),
    });
    return;
  }
  // Срок прогноза не должен уходить за закрытие рынка (актуально для 2ч–6ч в пятницу)
  if (
    marketData.feedMode === 'LIVE_FREE' &&
    !canForecastExpireAt(inst.assetClass, Date.now() + durationSec * 1000)
  ) {
    res.status(409).json({
      error: 'MARKET_CLOSES_BEFORE_EXPIRY',
      message: 'Срок прогноза выходит за торговую сессию — выберите более короткий срок.',
      nextOpenAt: nextMarketOpenMs(inst.assetClass, Date.now()),
    });
    return;
  }

  let p0 = tick.mid;
  let lowerBound: number | null = null;
  let upperBound: number | null = null;
  let algoVersion: string | undefined;

  if (direction === 'CORRIDOR') {
    if (!quoteId) {
      res.status(400).json({ error: 'QUOTE_REQUIRED', message: 'Требуется подтверждённое предложение границ коридора.' });
      return;
    }
    const consumed = corridorEngine.consumeQuote(quoteId, symbol, durationSec);
    if (!consumed.ok) {
      res.status(409).json({ error: consumed.code, message: consumed.message });
      return;
    }
    p0 = consumed.quote.p0;
    lowerBound = consumed.quote.lower;
    upperBound = consumed.quote.upper;
    algoVersion = consumed.quote.algoVersion;

  }

  const roundedStake = Math.round(stake * 100) / 100;
  const currentBalance = store.getBalance(userId);
  if (currentBalance < roundedStake) {
    res.status(400).json({
      error: 'INSUFFICIENT_BALANCE',
      message: `Недостаточно виртуальных баллов (доступно ${currentBalance} б.). Сбросьте баланс в Кабинете.`,
    });
    return;
  }

  const now = Date.now();
  const forecast: Forecast = {
    id: uuidv4(),
    clientRequestId,
    userId,
    symbol,
    direction,
    stake: roundedStake,
    payoutK: inst.payoutK,
    durationSec,
    p0,
    lowerBound,
    upperBound,
    entryTickId: tick.tickId,
    openedAt: now,
    expiresAt: now + durationSec * 1000,
    pEnd: null,
    settlementTickId: null,
    settledAt: null,
    status: 'OPEN',
    payoutAmount: 0,
    netDelta: -roundedStake,
    feedMode: marketData.feedMode,
    algoVersion,
    tag: tag ?? null,
    note: note && note.trim() ? note.trim().slice(0, 140) : null,
  };

  store.appendLedger(
    userId,
    'DEBIT_STAKE',
    -roundedStake,
    forecast.id,
    `debit:${clientRequestId}`,
    `Прогноз ${symbol} (${direction}, ${durationSec}с)`,
  );
  store.addForecast(forecast);

  const balanceAfter = store.getBalance(userId);
  const lockedStake = store.getLockedStake(userId);

  broadcastToUser(userId, {
    ch: 'forecasts:self',
    event: 'FORECAST_OPENED',
    forecast,
    balanceAfter,
    lockedStake,
  });

  // Деньги: сначала фиксируем в базе, потом отвечаем
  await store.flush();
  res.status(201).json({ forecast, balance: balanceAfter, lockedStake });
});

app.get('/api/v1/forecasts/active', (req, res) => {
  const userId = resolveUserId(req);
  res.json({
    forecasts: store.getOpenForecasts(userId),
    balance: store.getBalance(userId),
    lockedStake: store.getLockedStake(userId),
  });
});

app.get('/api/v1/forecasts/history', (req, res) => {
  const userId = resolveUserId(req);
  const symbol = req.query.symbol as string | undefined;
  const direction = req.query.direction as string | undefined;
  const status = req.query.status as string | undefined;

  let history = store.getUserForecastHistory(userId);
  if (symbol && symbol !== 'ALL') history = history.filter((f) => f.symbol === symbol);
  if (direction && direction !== 'ALL') history = history.filter((f) => f.direction === direction);
  if (status && status !== 'ALL') history = history.filter((f) => f.status === status);

  const allHistory = store.getUserForecastHistory(userId);
  const wins = allHistory.filter((f) => f.status === 'WON').length;
  const losses = allHistory.filter((f) => f.status === 'LOST').length;
  const decided = wins + losses;
  const winRatePct = decided > 0 ? Math.round((wins / decided) * 1000) / 10 : null;
  const netPoints = Math.round(allHistory.reduce((acc, f) => acc + f.netDelta, 0) * 100) / 100;

  // Build equity curve from ledger chronological entries
  const ledgerChrono = [...store.getLedger(userId)].reverse();
  const equityCurve = ledgerChrono.map((e) => ({ ts: e.createdAt, balance: e.balanceAfter, opType: e.opType }));

  res.json({
    forecasts: history,
    summary: {
      total: allHistory.length,
      wins,
      losses,
      refunds: allHistory.filter((f) => f.status === 'REFUNDED' || f.status === 'VOIDED').length,
      winRatePct,
      breakevenPct: 55.6,
      netPoints,
    },
    equityCurve,
  });
});

app.patch('/api/v1/forecasts/:id/reflection', limitForecast, validateBody(forecastReflectionSchema), async (req, res) => {
  const userId = resolveUserId(req);
  const { reflection } = req.body as { reflection: string };
  const result = store.saveForecastReflection(userId, String(req.params.id), reflection);
  if ('error' in result) {
    const status = result.error === 'NOT_FOUND' ? 404 : 409;
    res.status(status).json({
      error: result.error,
      message: result.error === 'NOT_FOUND'
        ? 'Прогноз не найден.'
        : 'Заметку можно добавить после расчёта прогноза.',
    });
    return;
  }
  await store.flush();
  res.json({ forecast: result.forecast });
});

/**
 * Экранирование CSV-ячейки: кавычки/переводы строк оборачиваются, а значения,
 * начинающиеся с =, +, -, @, TAB или CR, префиксуются апострофом — иначе Excel
 * и Google Sheets выполнят их как формулу (CSV injection).
 */
function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  // Числа (включая отрицательные) — всегда как числа: апостроф сломал бы
  // числовой формат в Excel. Защита нужна только текстовым значениям.
  if (typeof value === 'number') return String(value);
  const raw = String(value);
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r;]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`;
  return guarded;
}

app.get('/api/v1/forecasts/export.csv', limitExport, (req, res) => {
  const userId = resolveUserId(req);
  const rows = store.getUserForecastHistory(userId);
  const header = [
    'ID',
    'Инструмент',
    'Тип',
    'Срок_сек',
    'Сумма_баллов',
    'Цена_входа',
    'Граница_L',
    'Граница_U',
    'Цена_расчета',
    'Тик_расчета',
    'Статус',
    'Итог_баллов',
    'Открыт_UTC',
    'Закрыт_UTC',
  ].join(',');

  const lines = rows.map((f) =>
    [
      f.id,
      f.symbol,
      f.direction,
      f.durationSec,
      f.stake,
      f.p0,
      f.lowerBound ?? '',
      f.upperBound ?? '',
      f.pEnd ?? '',
      f.settlementTickId ?? '',
      f.status,
      f.netDelta,
      new Date(f.openedAt).toISOString(),
      f.settledAt ? new Date(f.settledAt).toISOString() : '',
    ]
      .map(csvCell)
      .join(','),
  );

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="opciya-history.csv"');
  res.send('\uFEFF' + [header, ...lines].join('\n'));
});

app.get('/api/v1/signals', (req, res) => {
  const symbol = req.query.symbol as string | undefined;
  const direction = req.query.direction as string | undefined;
  let signals = store.getSignals();
  if (symbol && symbol !== 'ALL') signals = signals.filter((s) => s.symbol === symbol);
  if (direction && direction !== 'ALL') signals = signals.filter((s) => s.direction === direction);
  res.json({ signals: signals.slice(0, 60) });
});

app.get('/api/v1/account/me', (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  res.json({
    user: sanitizeUser(user),
    balance: store.getBalance(userId),
    lockedStake: store.getLockedStake(userId),
    ledgerCount: store.getLedger(userId).length,
    sessions: store.getSessions(userId),
    system: getSystemStatus(),
  });
});

/**
 * Полная выгрузка данных пользователя (152-ФЗ: право на доступ к своим данным).
 * Отдаём JSON-файлом: прогнозы, ledger, сессии, чат.
 */
app.get('/api/v1/account/export.json', (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  const payload = {
    exportedAt: new Date().toISOString(),
    app: 'Опция',
    mode: 'educational_virtual_points',
    user: sanitizeUser(user),
    balance: store.getBalance(userId),
    lockedStake: store.getLockedStake(userId),
    ledger: store.getLedger(userId),
    forecasts: [...store.getUserForecastHistory(userId), ...store.getOpenForecasts(userId)],
    sessions: store.getSessions(userId),
    chat: store.getChatMessages(userId),
    pushSubscriptions: pushService.list(userId),
    fcmDevices: fcmService.list(userId),
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="opciya-${userId}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});

/**
 * Удаление аккаунта пользователем (152-ФЗ: право на удаление).
 *
 * Ledger append-only не чистим — иначе ломается сверка и аудит. Персональные
 * данные заменяются обезличенными, вход закрывается, refresh-токены
 * отзываются. Требуется пароль и слово-подтверждение.
 */
app.post('/api/v1/account/delete', limitAuth, validateBody(deleteAccountSchema), (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  if (user.deletedAt) {
    res.status(409).json({ error: 'ALREADY_DELETED', message: 'Аккаунт уже удалён.' });
    return;
  }
  if (!user.passwordHash) {
    res.status(400).json({
      error: 'PASSWORD_NOT_SET',
      message: 'У этой учётной записи нет пароля (демо/legacy) — удаление недоступно, обратитесь к руководителю.',
    });
    return;
  }
  const { password } = req.body as { password: string };
  if (!verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ error: 'INVALID_PASSWORD', message: 'Пароль неверный.' });
    return;
  }
  store.deleteAccount(userId);
  const { revoked, records } = revokeAllForUser(userId, store.getRefreshTokens());
  store.saveRefreshTokens(records);
  res.json({
    deleted: true,
    revokedSessions: revoked,
    note: 'Персональные данные обезличены, вход закрыт. История прогнозов сохранена обезличенной.',
  });
});

app.get('/api/v1/account/ledger', (req, res) => {
  const userId = resolveUserId(req);
  const entries = store.getLedger(userId);
  const balance = store.getBalance(userId);
  const reconciliationSum = Math.round(entries.reduce((acc, e) => acc + e.delta, 0) * 100) / 100;
  res.json({
    entries,
    balance,
    reconciliationSum,
    integrityOk: balance === reconciliationSum,
  });
});

app.post('/api/v1/account/sessions/revoke-others', (req, res) => {
  const userId = resolveUserId(req);
  const result = store.revokeOtherSessions(userId);
  const refresh = revokeAllForUser(userId, store.getRefreshTokens());
  store.saveRefreshTokens(refresh.records);
  res.json({ ...result, revokedRefreshTokens: refresh.revoked });
});

app.post('/api/v1/account/reset-balance', (req, res) => {
  const userId = resolveUserId(req);
  try {
    const result = store.resetBalance(userId);
    broadcastToUser(userId, {
      ch: 'forecasts:self',
      event: 'BALANCE_UPDATED',
      balanceAfter: result.balance,
      lockedStake: store.getLockedStake(userId),
    });
    res.json({
      balance: result.balance,
      entry: result.entry,
      message: 'Виртуальный баланс сброшен до 10 000 б. История прогнозов сохранена.',
    });
  } catch (err) {
    const code = (err as Error).message;
    if (code === 'ACTIVE_FORECASTS_EXIST') {
      res.status(409).json({
        error: code,
        message: 'Дождитесь завершения активных прогнозов перед сбросом виртуального баланса.',
      });
      return;
    }
    res.status(500).json({ error: 'RESET_FAILED' });
  }
});

// Chat endpoints
app.get('/api/v1/chat/messages', (req, res) => {
  const userId = resolveUserId(req);
  res.json({ messages: store.getChatMessages(userId) });
});

app.post('/api/v1/chat/messages', limitChat, validateBody(chatMessageSchema), (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  const { bodyText, clientMsgId, attachment } = req.body as {
    bodyText?: string;
    clientMsgId?: string;
    attachment?: ChatAttachment | null;
  };
  if ((!bodyText || !bodyText.trim()) && !attachment) {
    res.status(400).json({ error: 'EMPTY_MESSAGE' });
    return;
  }
  // Вложение проверяет и очищает сервер: magic bytes + вырезание EXIF/XMP/IPTC.
  // Флаг exifStripped больше не принимается от клиента — он выставляется здесь.
  let safeAttachment: ChatAttachment | null = null;
  if (attachment) {
    const clean = sanitizeImage(attachment.dataUrl, attachment.mimeType, attachment.sizeBytes);
    if (!clean.ok) {
      res.status(400).json({ error: clean.code, message: clean.message });
      return;
    }
    safeAttachment = {
      id: attachment.id && attachment.id.trim() ? attachment.id.trim().slice(0, 64) : `att-${uuidv4()}`,
      mimeType: clean.mimeType,
      sizeBytes: clean.sizeBytes,
      dataUrl: clean.dataUrl,
      exifStripped: true,
    };
    if (clean.removedTags.length > 0) {
      console.log(
        `[chat] вложение очищено: убрано ${clean.removedTags.join(', ')} (${clean.removedBytes} байт)`,
      );
    }
  }

  const msg = store.addChatMessage(
    userId,
    userId,
    'USER',
    user.displayName,
    bodyText || '',
    clientMsgId || uuidv4(),
    safeAttachment,
  );
  broadcastToUser(userId, { ch: 'chat:thread', event: 'MESSAGE_NEW', message: msg });
  res.status(201).json({ message: msg });
});

app.post('/api/v1/chat/read', validateBody(chatReadSchema), (req, res) => {
  const userId = resolveUserId(req);
  const updated = store.markChatRead(userId, 'USER');
  if (updated > 0) {
    broadcastToUser(userId, { ch: 'chat:thread', event: 'MESSAGES_READ', readerRole: 'USER', threadUserId: userId });
  }
  res.json({ updated });
});

// Feed mode & QA state testing controls (for Stage 1 prototype verification)
app.post('/api/v1/system/mode', validateBody(systemModeSchema), (req, res) => {
  const { feedMode, mode, forceStale, forceClosed } = req.body as {
    feedMode?: FeedMode;
    mode?: FeedMode;
    forceStale?: boolean;
    forceClosed?: boolean;
  };
  // `mode` — исторический синоним `feedMode` (используется в инструкциях README)
  const nextMode = feedMode ?? mode;
  if (nextMode === 'LIVE_FREE' || nextMode === 'DEMO_SIM') {
    marketData.setFeedMode(nextMode);
  }
  if (typeof forceStale === 'boolean' || typeof forceClosed === 'boolean') {
    marketData.setQaOverrides({ forceStale, forceClosed });
  }
  const sys = getSystemStatus();
  broadcastAll({ ch: 'system:status', system: sys });
  res.json({ system: sys });
});

// ============================================================
// MANAGER API (/api/v1/manager/*) — Готовый контракт для Приложения №2 (Этап 2)
// NB: Эндпоинтов изменения котировок, исходов, границ и истории НЕ СУЩЕСТВУЕТ.
// ============================================================

/**
 * Доступ к кабинету руководителя.
 * Основной путь — подписанный токен с ролью MANAGER и подтверждённой 2FA.
 * Незащищённые заголовки принимаются только в legacy-режиме (стенд/отладка).
 */
function requireManagerAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const verified = verifySessionToken(tokenFromRequest(req));
  if (verified.ok) {
    if (verified.payload.role !== 'MANAGER' || !verified.payload.mfa) {
      res.status(403).json({
        error: 'MANAGER_2FA_REQUIRED',
        message: 'Доступ к /api/v1/manager/* требует роль MANAGER и подтверждённую 2FA (TOTP).',
      });
      return;
    }
    next();
    return;
  }

  const role = req.header('x-manager-role');
  const totpOk = req.header('x-manager-2fa');
  if (LEGACY_IDENTITY_ALLOWED && role === 'MANAGER' && totpOk === 'verified') {
    warnLegacyIdentity();
    next();
    return;
  }

  res.status(403).json({
    error: 'MANAGER_2FA_REQUIRED',
    message: 'Доступ к /api/v1/manager/* требует роль MANAGER и подтверждённую 2FA (TOTP).',
    tokenInvalidReason: verified.reason,
  });
}

/**
 * Web Push (v3.19): уведомления на телефон при закрытом приложении.
 *
 * Клиент получает публичный VAPID-ключ, подписывается через PushManager и
 * отдаёт endpoint+ключи сюда. Сервер хранит только эти данные — никаких
 * токенов устройства и персональных сведений.
 */
app.get('/api/v1/push/config', (_req, res) => {
  res.json({
    enabled: pushService.enabled,
    publicKey: pushService.enabled ? pushService.getPublicKey() : '',
    ephemeral: pushService.ephemeral,
    topics: PUSH_TOPICS,
    reason: pushService.enabled ? undefined : PUSH_CONFIG.disabledReason,
  });
});

app.get('/api/v1/push/subscriptions', (req, res) => {
  const userId = resolveUserId(req);
  // 152-ФЗ: отдаём только метаданные (когда подключено, какие темы включены),
  // без endpoint и ключей — они не нужны интерфейсу.
  res.json({
    enabled: pushService.enabled,
    subscriptions: pushService.list(userId),
    // FCM: устройства из APK. Токены наружу не отдаём — только метаданные.
    fcmEnabled: fcmService.enabled,
    fcmDevices: fcmService.list(userId),
  });
});

app.post('/api/v1/push/subscribe', limitPush, validateBody(pushSubscribeSchema), (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  if (user.deletedAt || user.status === 'BLOCKED') {
    res.status(403).json({ error: 'ACCOUNT_BLOCKED', message: 'Уведомления недоступны для заблокированного аккаунта.' });
    return;
  }
  const result = pushService.subscribe(userId, req.body as SubscriptionInput);
  if (!result.ok) {
    const status = result.error === 'PUSH_DISABLED' ? 503 : 400;
    res.status(status).json({ error: result.error });
    return;
  }
  res.status(201).json({
    subscription: pushService.list(userId).find((item) => item.id === result.record.id) ?? null,
  });
});

/**
 * Регистрация FCM-токена из APK (v3.22).
 *
 * Токен выдаёт нативный плагин @capacitor/push-notifications; приложение
 * отправляет его сюда после согласия пользователя. Токен — не секрет, но он
 * позволяет слать уведомления на устройство, поэтому принимаем только от
 * владельца сессии и не отдаём в списках.
 */
app.post('/api/v1/push/fcm/register', limitPush, validateBody(fcmRegisterSchema), (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  if (user.deletedAt || user.status === 'BLOCKED') {
    res.status(403).json({ error: 'ACCOUNT_BLOCKED', message: 'Уведомления недоступны для заблокированного аккаунта.' });
    return;
  }
  const body = req.body as { token: string; platform?: string; deviceName?: string };
  const result = fcmService.register(userId, body);
  if (!result.ok) {
    const status = result.error === 'FCM_DISABLED' ? 503 : 400;
    res.status(status).json({ error: result.error });
    return;
  }
  res.status(201).json({ devices: fcmService.list(userId).length, platform: result.record.platform });
});

app.post('/api/v1/push/fcm/unregister', limitPush, validateBody(fcmUnregisterSchema), (req, res) => {
  const userId = resolveUserId(req);
  const { token } = req.body as { token: string };
  res.json({ removed: fcmService.unregister(userId, token) });
});

app.post('/api/v1/push/unsubscribe', limitPush, validateBody(pushUnsubscribeSchema), (req, res) => {
  const userId = resolveUserId(req);
  const { endpoint } = req.body as { endpoint: string };
  const removed = pushService.unsubscribe(userId, endpoint);
  res.json({ removed });
});

/**
 * Тестовое уведомление: единственный способ проверить доставку на телефоне,
 * не дожидаясь реального события. Содержимое формирует сервер.
 */
app.post('/api/v1/push/test', limitPush, validateBody(pushTestSchema), async (req, res) => {
  const userId = resolveUserId(req);
  const user = store.getUser(userId);
  if (!user) {
    res.status(404).json({ error: 'NOT_FOUND' });
    return;
  }
  const payload = {
    title: 'Опция · проверка связи',
    body: 'Уведомления работают. Здесь появятся ответы руководителя и события аккаунта.',
    url: '/?tab=cabinet',
    tag: 'opciya-test',
    kind: 'test' as const,
  };
  const [result, fcmResult] = await Promise.all([
    pushService.sendToUser(userId, payload),
    fcmService.sendToUser(userId, payload),
  ]);
  res.json({
    delivery: result,
    devices: pushService.list(userId).length,
    fcmDelivery: fcmResult,
    fcmDevices: fcmService.list(userId).length,
  });
});

app.get('/api/v1/manager/users', requireManagerAuth, (_req, res) => {
  const users = store.getUsers().map((u) => {
    const history = store.getUserForecastHistory(u.id);
    const active = store.getOpenForecasts(u.id);
    const lastSeenAt = store.getSessions(u.id).reduce<number | null>(
      (latest, session) => Math.max(latest ?? 0, session.lastSeenAt),
      null,
    );
    return {
      ...sanitizeUser(u),
      balance: store.getBalance(u.id),
      lockedStake: store.getLockedStake(u.id),
      activeCount: active.length,
      historyCount: history.length,
      lastSeenAt,
    };
  });
  res.json({ users });
});

app.get('/api/v1/manager/users/:id/overview', requireManagerAuth, (req, res) => {
  const targetId = String(req.params.id);
  const user = store.getUser(targetId);
  if (!user) {
    res.status(404).json({ error: 'USER_NOT_FOUND' });
    return;
  }
  const ledger = store.getLedger(user.id);
  const ledgerSum = Math.round(ledger.reduce((a, e) => a + e.delta, 0) * 100) / 100;
  const history = store.getUserForecastHistory(user.id);
  const wins = history.filter((f) => f.status === 'WON').length;
  const decided = history.filter((f) => f.status === 'WON' || f.status === 'LOST').length;

  res.json({
    // sanitizeUser: даже руководителю незачем получать scrypt-хеш пароля —
    // интерфейсу нужны имя, логин, статус и причина блокировки.
    user: sanitizeUser(user),
    balance: store.getBalance(user.id),
    ledgerReconciliationSum: ledgerSum,
    ledgerIntegrityOk: store.getBalance(user.id) === ledgerSum,
    lockedStake: store.getLockedStake(user.id),
    activeForecasts: store.getOpenForecasts(user.id),
    // Личные заметки после расчёта прогноза не передаются руководителю.
    recentHistory: history.slice(0, 20).map(({ reflection: _reflection, reflectionAt: _reflectionAt, ...forecast }) => forecast),
    stats: {
      totalForecasts: history.length,
      winRatePct: decided > 0 ? Math.round((wins / decided) * 1000) / 10 : null,
      resetsCount: ledger.filter((e) => e.opType === 'BALANCE_RESET').length,
    },
    apiContractNote: 'Только чтение баланса/истории. Правка котировок и исходов технически невозможна.',
  });
});

app.get('/api/v1/manager/users/:id/ledger', requireManagerAuth, (req, res) => {
  res.json({ ledger: store.getLedger(String(req.params.id)) });
});

app.post('/api/v1/manager/users/:id/balance-adjustments', requireManagerAuth, validateBody(managerBalanceAdjustmentSchema), (req, res) => {
  const targetId = String(req.params.id);
  const user = store.getUser(targetId);
  if (!user) {
    res.status(404).json({ error: 'USER_NOT_FOUND' });
    return;
  }
  const { action, amount, reason, requestId } = req.body as {
    action: 'ADD' | 'REMOVE'; amount: number; reason: string; requestId: string;
  };
  const idempotencyKey = `manager-adjust:${requestId}`;
  const prior = store.getLedger(targetId).find((entry) => entry.idempotencyKey === idempotencyKey);
  if (prior) {
    res.json({ balance: store.getBalance(targetId), entry: prior });
    return;
  }
  const delta = action === 'ADD' ? amount : -amount;
  try {
    const entry = store.appendLedger(
      targetId,
      action === 'ADD' ? 'MANAGER_CREDIT' : 'MANAGER_DEBIT',
      delta,
      null,
      idempotencyKey,
      `${action === 'ADD' ? 'Начисление' : 'Списание'} руководителем: ${reason.trim()}`,
    );
    broadcastToUser(targetId, { ch: 'forecasts:self', event: 'BALANCE_ADJUSTED', balanceAfter: entry.balanceAfter });
    store.appendAudit(
      'mgr-001',
      'Руководитель проекта',
      'BALANCE_ADJUSTMENT',
      targetId,
      `${action === 'ADD' ? 'Начислено' : 'Списано'} ${amount} б. Причина: ${reason.trim()}`,
    );
    res.json({ balance: entry.balanceAfter, entry });
  } catch (error) {
    if ((error as Error).message === 'INSUFFICIENT_BALANCE') {
      res.status(409).json({ error: 'INSUFFICIENT_BALANCE', message: 'Нельзя списать больше доступного баланса.' });
      return;
    }
    throw error;
  }
});

app.patch('/api/v1/manager/users/:id/status', requireManagerAuth, validateBody(managerStatusSchema), (req, res) => {
  const targetId = String(req.params.id);
  const { status, reason } = req.body as { status?: 'ACTIVE' | 'BLOCKED'; reason?: string };
  if (!status || !['ACTIVE', 'BLOCKED'].includes(status)) {
    res.status(400).json({ error: 'INVALID_STATUS' });
    return;
  }
  if (!reason || reason.trim().length < 5) {
    res.status(400).json({ error: 'REASON_REQUIRED', message: 'Укажите причину (минимум 5 символов).' });
    return;
  }
  const updated = store.setUserStatus(targetId, status, reason.trim(), 'mgr-001', 'Руководитель проекта');
  if (!updated) {
    res.status(404).json({ error: 'USER_NOT_FOUND' });
    return;
  }
  broadcastToUser(updated.id, { ch: 'account:status', user: updated });
  if (status === 'BLOCKED') {
    notifyUser(updated.id, {
      title: 'Опция · доступ приостановлен',
      body: `Причина: ${reason.trim().slice(0, 120)}`,
      url: '/?tab=cabinet',
      tag: 'opciya-security',
      kind: 'security',
    });
  }
  res.json({ user: updated });
});

app.post('/api/v1/manager/chats/:userId/messages', requireManagerAuth, validateBody(managerChatReplySchema), (req, res) => {
  const targetUserId = String(req.params.userId);
  const { bodyText } = req.body as { bodyText?: string };
  if (!bodyText || !bodyText.trim()) {
    res.status(400).json({ error: 'EMPTY_MESSAGE' });
    return;
  }
  const msg = store.addChatMessage(
    targetUserId,
    'mgr-001',
    'MANAGER',
    'Руководитель проекта',
    bodyText,
    `mgr-${uuidv4()}`,
    null,
  );
  store.markChatRead(targetUserId, 'MANAGER');
  store.appendAudit('mgr-001', 'Руководитель проекта', 'CHAT_REPLY', targetUserId, 'Ответ в чате через Manager API');
  broadcastToUser(targetUserId, { ch: 'chat:thread', event: 'MESSAGE_NEW', message: msg });
  broadcastToUser(targetUserId, { ch: 'chat:thread', event: 'MESSAGES_READ', readerRole: 'MANAGER', threadUserId: targetUserId });
  // Push/FCM — для случая, когда приложение закрыто и WS-соединения нет.
  // Не ждём доставки: ответ руководителю не должен зависеть от push-сервиса.
  notifyUser(targetUserId, {
    title: 'Опция · руководитель ответил',
    body: bodyText.trim().slice(0, 140),
    url: '/?tab=chat',
    tag: 'opciya-chat',
    kind: 'chat',
  });
  res.status(201).json({ message: msg });
});

/**
 * GET /api/v1/manager/chats — список диалогов с непрочитанными счётчиками.
 * Маршрут присутствует в ТЗ, но раньше отсутствовал в коде; открытие диалога
 * по-прежнему помечает прочитанным (POST /api/v1/chat/read от клиента).
 */
/**
 * Инвайт-коды (Приложение №2): руководитель выдаёт доступ учебной группе.
 * Просмотр — кто, когда, сколько раз использован и кем.
 */
app.get('/api/v1/manager/invites', requireManagerAuth, (_req, res) => {
  const now = Date.now();
  // Статус считает сервер: у клиента нет гарантированно верных часов, а
  // «истёк/использован/отозван» — это одно поле, которое нельзя показать неверно.
  res.json({
    invites: store.listInvites().map((invite) => ({ ...invite, status: inviteStatus(invite, now) })),
    maxPerRequest: MAX_INVITES_PER_REQUEST,
    now,
  });
});

app.post('/api/v1/manager/invites', requireManagerAuth, limitExport, validateBody(invitesSchema), (req, res) => {
  const body = req.body as { count?: number; note?: string; days?: number };
  const count = body.count ?? 1;
  const created = store.createInvites({
    count,
    note: body.note ?? '',
    days: body.days ?? 0,
    createdBy: 'manager',
  });
  store.appendAudit(
    'mgr-001',
    'Руководитель проекта',
    'INVITE_CREATED',
    '',
    `Выдано инвайтов: ${count}${body.note ? `, комментарий: ${body.note}` : ''}`,
  );
  // Статус отдаём сразу: клиент показывает свежие коды тем же компонентом, что и список.
  res.status(201).json({ invites: created.map((invite) => ({ ...invite, status: inviteStatus(invite) })) });
});

/**
 * Отзыв инвайта (v3.19): код, который уже выдан, но ещё не использован,
 * руководитель может погасить — например, если письмо попало не тому.
 * Уже использованный инвайт отзыв не «отменяет»: аккаунт пользователя
 * остаётся, его при необходимости блокируют отдельным действием.
 */
app.post('/api/v1/manager/invites/:code/revoke', requireManagerAuth, (req, res) => {
  const code = normalizeInviteCode(String(req.params.code));
  const invite = code ? store.findInvite(code) : null;
  if (!invite) {
    res.status(404).json({ error: 'INVITE_NOT_FOUND' });
    return;
  }
  if (invite.revokedAt) {
    res.status(409).json({ error: 'ALREADY_REVOKED', message: 'Инвайт уже отозван.' });
    return;
  }
  const revoked = store.revokeInvite(code, 'mgr-001');
  if (!revoked) {
    res.status(409).json({ error: 'ALREADY_REVOKED', message: 'Инвайт уже отозван.' });
    return;
  }
  store.appendAudit('mgr-001', 'Руководитель проекта', 'INVITE_REVOKED', '', `Отозван инвайт ${code}`);
  res.json({ invite: { ...revoked, status: inviteStatus(revoked) } });
});

/**
 * Переписка с конкретным участником (v3.20.2, Приложение №2).
 *
 * GET отдаёт всю ветку, но НЕ помечает прочитанным: экран может обновляться в
 * фоне (после WS-события), и «прочитано» должно означать «руководитель открыл
 * диалог», а не «клиент дёрнул API». Для этого отдельный POST .../read.
 */
app.get('/api/v1/manager/chats/:userId/messages', requireManagerAuth, (req, res) => {
  const targetUserId = String(req.params.userId);
  if (!store.getUser(targetUserId)) {
    res.status(404).json({ error: 'USER_NOT_FOUND' });
    return;
  }
  res.json({ messages: store.getChatMessages(targetUserId) });
});

/** Отметка «прочитано» руководителем — и уведомление пользователю по WS. */
app.post('/api/v1/manager/chats/:userId/read', requireManagerAuth, (req, res) => {
  const targetUserId = String(req.params.userId);
  if (!store.getUser(targetUserId)) {
    res.status(404).json({ error: 'USER_NOT_FOUND' });
    return;
  }
  const updated = store.markChatRead(targetUserId, 'MANAGER');
  if (updated > 0) {
    broadcastToUser(targetUserId, {
      ch: 'chat:thread',
      event: 'MESSAGES_READ',
      readerRole: 'MANAGER',
      threadUserId: targetUserId,
    });
  }
  res.json({ updated });
});

app.get('/api/v1/manager/chats', requireManagerAuth, (_req, res) => {
  const threads = store.getChatThreads();
  res.json({
    threads,
    totalUnread: threads.reduce((sum, t) => sum + t.unreadForManager, 0),
  });
});

app.get('/api/v1/manager/audit-log', requireManagerAuth, (_req, res) => {
  res.json({ auditLog: store.getAuditLog() });
});

// ============================================================
// SERVER-AUTHORITATIVE FORECAST SETTLEMENT WORKER
// ============================================================

function runSettlementPass() {
  const now = Date.now();
  const openList = store.getOpenForecasts();
  for (const f of openList) {
    if (now < f.expiresAt) continue;

    const tick = marketData.getLatestTick(f.symbol);
    // ТЗ п.2.2: max_settlement_delay — 3 с для 30 с–5 мин, 5 с для 15 мин–6 ч.
    // При превышении прогноз аннулируется (VOIDED) с полным возвратом баллов.
    const maxDelayMs = settlementMaxDelayMs(f.durationSec);

    // If feed is forced STALE or CLOSED past maxDelayMs, void & refund cleanly (QA-08)
    if (!tick || tick.status !== 'ONLINE') {
      if (now - f.expiresAt > maxDelayMs) {
        const settled = store.settleForecast(f.id, 'VOIDED', tick?.mid ?? f.p0, tick?.tickId ?? f.entryTickId);
        if (settled) {
          broadcastToUser(f.userId, {
            ch: 'forecasts:self',
            event: 'FORECAST_SETTLED',
            forecast: settled.forecast,
            balanceAfter: settled.balanceAfter,
            lockedStake: store.getLockedStake(f.userId),
          });
        }
      }
      continue;
    }

    // Расчёт строго по первому тику, наступившему после экспирации,
    // иначе исход может считаться по цене, которая была ДО окончания срока
    if (tick.ts < f.expiresAt) continue;

    // Простой узла (перезапуск/деплой/сон): первый тик пришёл позже допустимой
    // задержки — это уже не цена экспирации, поэтому возврат баллов, а не исход.
    if (isSettlementLate(tick.ts, f.expiresAt, f.durationSec)) {
      const lateMs = tick.ts - f.expiresAt;
      const voided = store.settleForecast(
        f.id,
        'VOIDED',
        tick.mid,
        tick.tickId,
        `Расчёт отложен на ${Math.round(lateMs / 1000)} с (простой сервера) — возврат баллов`,
      );
      if (voided) {
        broadcastToUser(f.userId, {
          ch: 'forecasts:self',
          event: 'FORECAST_SETTLED',
          forecast: voided.forecast,
          balanceAfter: voided.balanceAfter,
          lockedStake: store.getLockedStake(f.userId),
        });
      }
      continue;
    }

    const pEnd = tick.mid;
    // Правила ТЗ п.2.2/2.4 живут в server/settlement.ts и покрыты unit-тестами.
    const outcome = resolveOutcome(f.direction, f.p0, pEnd, f.lowerBound, f.upperBound);
    if (!outcome) {
      // Некорректный коридор (нет границ / L ≥ U) — не угадываем, а аннулируем.
      const voided = store.settleForecast(f.id, 'VOIDED', pEnd, tick.tickId);
      if (voided) {
        broadcastToUser(f.userId, {
          ch: 'forecasts:self',
          event: 'FORECAST_SETTLED',
          forecast: voided.forecast,
          balanceAfter: voided.balanceAfter,
          lockedStake: store.getLockedStake(f.userId),
        });
      }
      continue;
    }

    const settled = store.settleForecast(f.id, outcome, pEnd, tick.tickId);
    if (settled) {
      broadcastToUser(f.userId, {
        ch: 'forecasts:self',
        event: 'FORECAST_SETTLED',
        forecast: settled.forecast,
        balanceAfter: settled.balanceAfter,
        lockedStake: store.getLockedStake(f.userId),
      });
    }
  }
}

// ============================================================
// PRODUCTION: раздача собранного dist/ + SPA-fallback
// В dev-режиме этим занимается Vite (проксирует /api и /ws).
// ============================================================

const DIST_DIR = path.resolve(process.cwd(), 'dist');
const isProduction = process.env.NODE_ENV === 'production' || process.env.SERVE_STATIC === '1';

if (isProduction && fs.existsSync(DIST_DIR)) {
  app.use(
    express.static(DIST_DIR, {
      index: false,
      maxAge: '1h',
      setHeaders: (res, filePath) => {
        // service worker и manifest не кэшируем — иначе обновления не доезжают
        if (/(sw\.js|boot\.js|manifest\.json|index\.html)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'no-cache');
        }
        // Ассеты Vite содержат хэш в имени, поэтому их можно кэшировать «навсегда»:
        // после деплоя меняется имя файла, а не содержимое старого.
        if (/[\\/]assets[\\/]/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  // SPA-fallback: всё, что не /api и не /ws, отдаём index.html
  app.get(/^\/(?!api\/|ws$).*/, (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
  console.log(`[opciya-api] production: раздаю статику из ${DIST_DIR}`);
} else if (isProduction) {
  console.warn(`[opciya-api] production-режим, но ${DIST_DIR} не найден — выполните npm run build`);
}

// ============================================================
// HTTP + WEBSOCKET SERVER BOOTSTRAP
// ============================================================

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/ws', 'http://127.0.0.1');

  // Подписанный токен в query (?token=): заголовки в WebSocket недоступны,
  // поэтому личность подтверждается подписью, а не параметром userId.
  const verified = verifySessionToken(url.searchParams.get('token'));
  let userId: string;
  let role: 'USER' | 'MANAGER';

  if (verified.ok) {
    if (verified.ok && store.getUser(verified.payload.sub)) {
      userId = verified.payload.sub;
    } else if (CONFIG.production && process.env.ALLOW_LEGACY_AUTH !== '1') {
      // В проде анонимный сокет не должен «становиться» демо-аккаунтом.
      ws.close(4401, 'AUTH_REQUIRED');
      return;
    } else {
      userId = store.getDefaultUser().id;
    }
    role = verified.payload.role === 'MANAGER' && verified.payload.mfa ? 'MANAGER' : 'USER';
  } else if (LEGACY_IDENTITY_ALLOWED) {
    userId = url.searchParams.get('userId') || store.getDefaultUser().id;
    role = url.searchParams.get('role') === 'MANAGER' ? 'MANAGER' : 'USER';
    warnLegacyIdentity();
  } else {
    userId = store.getDefaultUser().id;
    role = 'USER';
  }
  const client: ClientSocket = { ws, userId, role };
  wsClients.add(client);

  // Send immediate snapshot on connect
  ws.send(
    JSON.stringify({
      ch: 'system:snapshot',
      // Кто именно подключился (по подписи токена, а не по параметру URL)
      userId,
      role,
      system: getSystemStatus(),
      ticks: marketData.getAllTicks(),
      activeForecasts: store.getOpenForecasts(userId),
      balance: store.getBalance(userId),
      lockedStake: store.getLockedStake(userId),
    }),
  );

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as { op?: string };
      if (msg.op === 'ping') {
        ws.send(JSON.stringify({ op: 'pong', ts: Date.now() }));
      }
    } catch {
      // ignore
    }
  });

  ws.on('close', () => {
    wsClients.delete(client);
  });
});

/**
 * При смене источника котировок (ручной переключатель или авто-фолбэк) незавершённые
 * прогнозы, открытые на прежнем источнике, нельзя рассчитывать по «чужим» ценам —
 * они отменяются с полным возвратом баллов (VOIDED → REFUND_STAKE, netDelta = 0).
 */
function voidForecastsFromOtherFeedMode(nextMode: FeedMode, reason: string) {
  const stale = store.getOpenForecasts().filter((f) => f.feedMode !== nextMode);
  for (const f of stale) {
    const tick = marketData.getLatestTick(f.symbol);
    const settled = store.settleForecast(
      f.id,
      'VOIDED',
      tick?.mid ?? f.p0,
      tick?.tickId ?? f.entryTickId,
      reason,
    );
    if (!settled) continue;
    broadcastToUser(f.userId, {
      ch: 'forecasts:self',
      event: 'FORECAST_SETTLED',
      forecast: settled.forecast,
      balanceAfter: settled.balanceAfter,
      lockedStake: store.getLockedStake(f.userId),
    });
  }
  if (stale.length > 0) {
    console.warn(`[forecasts] Отменено с возвратом: ${stale.length} прогноз(ов) — ${reason}`);
  }
}

// Wire market & signal events to WS broadcast
marketData.on('tick', (tick) => {
  broadcastAll({ ch: 'quotes:tick', tick });
});

marketData.on('feedModeChanged', ({ prev, next, auto }: { prev: FeedMode; next: FeedMode; auto: boolean }) => {
  voidForecastsFromOtherFeedMode(
    next,
    auto
      ? `Авто-переход источника котировок ${prev} → ${next}: живой фид недоступен, возврат баллов`
      : `Смена источника котировок ${prev} → ${next}: возврат баллов`,
  );
});

marketData.on('systemStatus', () => {
  broadcastAll({ ch: 'system:status', system: getSystemStatus() });
});

signalEngine.on('signalNew', (signal) => {
  broadcastAll({ ch: 'signals:new', signal });
});

signalEngine.on('signalsUpdated', () => {
  broadcastAll({ ch: 'signals:updated' });
});

async function main() {
  // Проверки конфигурации — до первого сетевого байта: в проде с дефолтным
  // секретом, демо-кодом руководителя или legacy-идентификацией не стартуем.
  const configIssues = validateConfig();
  for (const line of formatIssues(configIssues)) {
    const stream = line.startsWith('[error]') ? console.error : console.warn;
    stream(`[config] ${line}`);
  }
  if (hasErrors(configIssues)) {
    console.error('[config] Старт остановлен: исправьте пункты с уровнем error (см. deploy/opciya.env.example).');
    process.exit(1);
  }
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      msg: 'boot',
      version: APP_VERSION,
      commit: APP_COMMIT,
      production: CONFIG.production,
      managerAuth: CONFIG.managerAuth,
      cors: CONFIG.corsOrigins === '*' ? '*' : CONFIG.corsOrigins,
      logFormat: CONFIG.logFormat,
      dataDir: process.env.DATA_DIR || null,
      storeBackend: process.env.STORE_BACKEND || 'sqlite',
    }),
  );

  // Шина событий (v3.26): подписка на канал Redis, чтобы чат и сигналы
  // доходили до пользователей, подключённых к другим инстансам.
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl && eventBus.attachRedis(redisUrl)) {
    const subscribed = await eventBus.start();
    console.log(
      subscribed
        ? `[bus] Redis-подписка активна (инстанс ${eventBus.id.slice(0, 8)}), события общие для всех инстансов`
        : '[bus] Redis недоступен — события только внутри инстанса',
    );
  } else {
    console.log('[bus] REDIS_URL не задан — события только внутри инстанса');
  }

  // PostgreSQL (v3.25): подтягиваем данные до старта сервера — принимать
  // запросы с пустым стором нельзя.
  if (store.requiresAsyncInit) {
    try {
      await store.initPostgres();
    } catch (err) {
      console.error('[store] PostgreSQL недоступен:', err instanceof Error ? err.message : err);
      process.exit(1);
    }
  }

  // Ротация ключа подписи (v3.23): SESSION_SECRET подписывает, SESSION_SECRET_PREVIOUS
  // (список через запятую) ещё проверяет — смена секрета не разлогинивает всех.
  configureSessionSecret(store.getSessionSecret(), sessionSecretsFromEnv(process.env.SESSION_SECRET_PREVIOUS));
  // Нумерация тиков продолжается во времени: номер запуска хранится в сторе.
  marketData.setBootSeq(store.getBootSeq());
  console.log(`[opciya-api] boot #${marketData.getBootSeq()} — нумерация тиков с ${marketData.getBootSeq() * 1_000_000 + 100_000}`);
  await marketData.start();
  signalEngine.start();
  setInterval(runSettlementPass, 250);

  const host = process.env.API_HOST || (isProduction ? '0.0.0.0' : '127.0.0.1');
  server.listen(PORT, host, () => {
    console.log(`[opciya-api] Listening on http://${host}:${PORT}${isProduction ? ' (dist + /api + /ws)' : ' (proxied via Vite /api and /ws)'}`);
  });

  // Аккуратное завершение: закрываем соединения и дописываем стор на диск,
  // чтобы не потерять последние 300 мс изменений (debounce записи).
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    serverShuttingDown = true;
    console.log(`[opciya-api] ${signal} — завершаю работу`);
    marketData.stop?.();
    try {
      signalEngine.stop?.();
    } catch {
      // не критично
    }
    for (const client of wsClients) {
      try {
        client.ws.close();
      } catch {
        // ignore
      }
    }
    server.close(() => {
      eventBus.close();
      // PG пишет асинхронно: сначала дожидаемся очереди, потом выходим,
      // иначе последняя транзакция (например, расчёт прогноза) потеряется.
      void store
        .flush()
        .catch((err) => console.error('[store] flush error:', err))
        .finally(() => {
          console.log('[opciya-api] остановлено, стор сохранён');
          process.exit(0);
        });
    });
    // Keep-alive соединения (браузеры, fetch-пулы) держат close() сколько угодно
    // долго: при деплое это «зависший» перезапуск. Рвём их сразу после отказа
    // принимать новые — стор к этому моменту уже дописан ниже.
    try {
      server.closeAllConnections?.();
    } catch {
      // старый Node — дождёмся страховочного таймаута
    }
    // Страховка: если соединения не закрылись за 5 с — выходим принудительно
    setTimeout(() => {
      void store
        .flush()
        .catch(() => undefined)
        .finally(() => process.exit(0));
    }, 5_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

void main();
