/**
 * FCM для установленного APK (v3.22).
 *
 * Зачем: в WebView (Capacitor) Push API нет, поэтому Web Push в APK не работает —
 * об этом честно написано в Кабинете. Единственный способ доставлять уведомления
 * в установленное приложение — FCM: нативный плагин получает токен устройства,
 * приложение отправляет его нам, а сервер шлёт сообщение через FCM HTTP v1.
 *
 * Почему без google-auth-library: нужен ровно один запрос — JWT (RS256) →
 * OAuth2 access token → POST сообщения. Это ~60 строк на node:crypto, зато нет
 * зависимости на 10 МБ и её транзитивных пакетов. Токен кешируется до истечения.
 *
 * Конфигурация: сервисный аккаунт Firebase (JSON) в `FCM_SERVICE_ACCOUNT_JSON`
 * (строкой или base64) либо в файле `FCM_SERVICE_ACCOUNT_FILE`. Нет конфигурации —
 * FCM выключен, и APK собирается как раньше (без push), без падений.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

export interface FcmConfig {
  enabled: boolean;
  projectId: string;
  clientEmail: string;
  privateKey: string;
  /** `kid` сервисного аккаунта — попадает в заголовок JWT. */
  privateKeyId: string;
  tokenUri: string;
  disabledReason?: string;
}

export interface FcmTokenRecord {
  token: string;
  userId: string;
  platform: string;
  deviceName: string;
  createdAt: number;
  lastSuccessAt: number;
  failCount: number;
}

export interface FcmNotification {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  kind: 'chat' | 'security' | 'system' | 'test';
}

export interface FcmDeliveryResult {
  sent: number;
  failed: number;
  removed: number;
  skipped?: 'DISABLED' | 'NO_DEVICES';
}

export interface FcmStore {
  listFcmTokens(userId?: string): FcmTokenRecord[];
  upsertFcmToken(record: FcmTokenRecord): void;
  removeFcmToken(token: string): boolean;
  patchFcmToken(token: string, patch: Partial<FcmTokenRecord>): void;
  deleteFcmTokensForUser(userId: string): number;
}

/** Сколько подряд неудач терпим, прежде чем забыть токен. */
export const FCM_MAX_FAILURES = 5;
/** Сколько устройств может подключить один пользователь. */
export const FCM_MAX_PER_USER = 5;

interface ServiceAccount {
  type?: string;
  project_id?: string;
  private_key_id?: string;
  private_key?: string;
  client_email?: string;
  token_uri?: string;
}

function parseServiceAccount(raw: string): ServiceAccount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Допускаем и JSON, и base64 от JSON: в секретах GitHub многострочный JSON
  // неудобно хранить, base64 надёжнее.
  const candidates = [trimmed];
  if (!trimmed.startsWith('{')) {
    try {
      candidates.push(Buffer.from(trimmed, 'base64').toString('utf8'));
    } catch {
      /* не base64 — останется первый вариант */
    }
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as ServiceAccount;
      if (parsed.private_key && parsed.client_email) return parsed;
    } catch {
      /* пробуем следующий вариант */
    }
  }
  return null;
}

export function readFcmConfig(env: NodeJS.ProcessEnv = process.env): FcmConfig {
  const inline = env.FCM_SERVICE_ACCOUNT_JSON || '';
  const file = env.FCM_SERVICE_ACCOUNT_FILE || '';
  let raw = inline;
  let source = 'FCM_SERVICE_ACCOUNT_JSON';

  if (!raw && file && fs.existsSync(file)) {
    raw = fs.readFileSync(file, 'utf8');
    source = 'FCM_SERVICE_ACCOUNT_FILE';
  }

  const disabled = (reason: string): FcmConfig => ({
    enabled: false,
    projectId: '',
    clientEmail: '',
    privateKey: '',
    privateKeyId: '',
    tokenUri: 'https://oauth2.googleapis.com/token',
    disabledReason: reason,
  });

  if (!raw) return disabled('FCM не настроен: задайте FCM_SERVICE_ACCOUNT_JSON (сервисный аккаунт Firebase).');

  const account = parseServiceAccount(raw);
  if (!account) return disabled(`${source}: не удалось разобрать JSON сервисного аккаунта.`);
  if (!account.project_id) return disabled('В сервисном аккаунте нет project_id.');

  return {
    enabled: true,
    projectId: account.project_id,
    clientEmail: account.client_email!,
    // В JSON ключ хранится с \n — при копировании в env их иногда экранируют.
    privateKey: account.private_key!.replace(/\\n/g, '\n'),
    privateKeyId: account.private_key_id || '',
    tokenUri: account.token_uri || 'https://oauth2.googleapis.com/token',
  };
}

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

export type FetchLike = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body?: string;
}) => Promise<{ ok: boolean; status: number; json?: () => Promise<unknown>; text?: () => Promise<string> }>;

export class FcmService {
  private readonly config: FcmConfig;
  private readonly store: FcmStore;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  /** Базовый адрес API: подменяется в тестах, чтобы не ходить в Google. */
  private readonly apiBase: string;
  private cached: CachedToken | null = null;

  constructor(args: {
    config: FcmConfig;
    store: FcmStore;
    fetchImpl?: FetchLike;
    now?: () => number;
    apiBase?: string;
  }) {
    this.config = args.config;
    this.store = args.store;
    this.fetchImpl = args.fetchImpl ?? (fetch as unknown as FetchLike);
    this.now = args.now ?? Date.now;
    this.apiBase = args.apiBase ?? 'https://fcm.googleapis.com';
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  get projectId(): string {
    return this.config.projectId;
  }

  /** Регистрация токена устройства. Токен уникален: одно устройство — одна запись. */
  register(
    userId: string,
    input: { token: string; platform?: string; deviceName?: string },
    now = this.now(),
  ): { ok: true; record: FcmTokenRecord } | { ok: false; error: 'FCM_DISABLED' | 'INVALID_TOKEN' | 'TOO_MANY_DEVICES' } {
    if (!this.config.enabled) return { ok: false, error: 'FCM_DISABLED' };
    const token = (input.token || '').trim();
    // Токены FCM длинные (обычно 150+ символов) и без пробелов
    if (token.length < 80 || token.length > 4096 || /\s/.test(token)) {
      return { ok: false, error: 'INVALID_TOKEN' };
    }

    const existing = this.store.listFcmTokens().find((item) => item.token === token);
    if (!existing) {
      const mine = this.store.listFcmTokens(userId);
      if (mine.length >= FCM_MAX_PER_USER) return { ok: false, error: 'TOO_MANY_DEVICES' };
    }

    const record: FcmTokenRecord = {
      token,
      // Токен мог перейти другому пользователю на том же устройстве —
      // владельца переписываем, иначе человек получал бы чужие уведомления.
      userId,
      platform: (input.platform || 'android').slice(0, 32),
      deviceName: (input.deviceName || '').slice(0, 100),
      createdAt: existing?.createdAt ?? now,
      lastSuccessAt: existing?.lastSuccessAt ?? 0,
      failCount: 0,
    };
    this.store.upsertFcmToken(record);
    return { ok: true, record };
  }

  unregister(userId: string, token: string): boolean {
    const mine = this.store.listFcmTokens(userId).some((item) => item.token === token);
    if (!mine) return false;
    return this.store.removeFcmToken(token);
  }

  /** Метаданные без токенов — для интерфейса. */
  list(userId: string): Array<Omit<FcmTokenRecord, 'token' | 'userId'>> {
    return this.store.listFcmTokens(userId).map(({ platform, deviceName, createdAt, lastSuccessAt, failCount }) => ({
      platform,
      deviceName,
      createdAt,
      lastSuccessAt,
      failCount,
    }));
  }

  /** JWT для обмена на access token (RS256, как требует Google). */
  buildAssertion(nowSeconds: number): string {
    const header = { alg: 'RS256', typ: 'JWT', ...(this.config.privateKeyId ? { kid: this.config.privateKeyId } : {}) };
    const claims = {
      iss: this.config.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: this.config.tokenUri,
      iat: nowSeconds,
      // Google принимает максимум час; 55 минут — запас на расхождение часов
      exp: nowSeconds + 55 * 60,
    };
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode(header)}.${encode(claims)}`;
    const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(this.config.privateKey);
    return `${unsigned}.${signature.toString('base64url')}`;
  }

  private async accessToken(): Promise<string | null> {
    if (this.cached && this.cached.expiresAt > this.now() + 60_000) return this.cached.accessToken;

    const assertion = this.buildAssertion(Math.floor(this.now() / 1000));
    const res = await this.fetchImpl(this.config.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });
    if (!res.ok) return null;
    const data = (await res.json?.()) as { access_token?: string; expires_in?: number } | undefined;
    if (!data?.access_token) return null;
    this.cached = {
      accessToken: data.access_token,
      expiresAt: this.now() + (data.expires_in ? data.expires_in * 1000 : 3_600_000),
    };
    return this.cached.accessToken;
  }

  /** Тело сообщения FCM v1. Вынесено, чтобы проверять в юнит-тестах. */
  buildMessage(token: string, notification: FcmNotification): object {
    return {
      message: {
        token,
        notification: { title: notification.title, body: notification.body },
        data: {
          url: notification.url || '/',
          tag: notification.tag || `opciya-${notification.kind}`,
          kind: notification.kind,
        },
        android: {
          priority: notification.kind === 'security' ? 'high' : 'normal',
          notification: {
            channel_id: 'opciya_default',
            // Тап открывает MainActivity плагина — он же открывает приложение
            click_action: 'FCM_PLUGIN_ACTIVITY',
            ...(notification.tag ? { tag: notification.tag } : {}),
          },
        },
      },
    };
  }

  async sendToUser(userId: string, notification: FcmNotification): Promise<FcmDeliveryResult> {
    if (!this.config.enabled) return { sent: 0, failed: 0, removed: 0, skipped: 'DISABLED' };
    const tokens = this.store.listFcmTokens(userId);
    if (tokens.length === 0) return { sent: 0, failed: 0, removed: 0, skipped: 'NO_DEVICES' };

    let accessToken = await this.accessToken();
    if (!accessToken) {
      console.warn('[fcm] не удалось получить access token — проверьте сервисный аккаунт');
      return { sent: 0, failed: tokens.length, removed: 0 };
    }

    let sent = 0;
    let failed = 0;
    let removed = 0;

    for (const record of tokens) {
      const outcome = await this.sendOne(record.token, notification, accessToken, false);
      if (outcome === 'sent') {
        sent += 1;
        this.store.patchFcmToken(record.token, { lastSuccessAt: this.now(), failCount: 0 });
      } else if (outcome === 'unauthorized') {
        // Access token мог протухнуть раньше срока — обновляем один раз.
        this.cached = null;
        accessToken = (await this.accessToken()) ?? '';
        if (!accessToken) {
          failed += 1;
          continue;
        }
        const retry = await this.sendOne(record.token, notification, accessToken, true);
        if (retry === 'sent') {
          sent += 1;
          this.store.patchFcmToken(record.token, { lastSuccessAt: this.now(), failCount: 0 });
        } else {
          failed += 1;
          if (retry === 'gone') {
            this.store.removeFcmToken(record.token);
            removed += 1;
          } else if (this.handleTransientFailure(record)) {
            removed += 1;
          }
        }
      } else if (outcome === 'gone') {
        // FCM ответил 404: токен отозван (приложение удалено, данные очищены,
        // переустановка). Держать его бессмысленно — забываем сразу.
        failed += 1;
        this.store.removeFcmToken(record.token);
        removed += 1;
      } else {
        failed += 1;
        if (this.handleTransientFailure(record)) removed += 1;
      }
    }

    return { sent, failed, removed };
  }

  private async sendOne(
    token: string,
    notification: FcmNotification,
    accessToken: string,
    isRetry: boolean,
  ): Promise<'sent' | 'unauthorized' | 'gone' | 'failed'> {
    const url = `${this.apiBase}/v1/projects/${this.config.projectId}/messages:send`;
    try {
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(this.buildMessage(token, notification)),
      });
      if (res.ok) return 'sent';
      if (res.status === 401 && !isRetry) return 'unauthorized';
      // 404 + UNREGISTERED / INVALID_ARGUMENT означают «токен мёртв»
      if (res.status === 404) return 'gone';
      if (res.status === 400) {
        // Бывает и так: 400 с errorCode UNREGISTERED вместо 404.
        const body = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
        if (JSON.stringify(body ?? '').includes('UNREGISTERED')) return 'gone';
      }
      return 'failed';
    } catch {
      return 'failed';
    }
  }

  /** Временные отказы (5xx, сеть): терпим серию, потом забываем токен. */
  private handleTransientFailure(record: FcmTokenRecord): boolean {
    const failCount = (record.failCount ?? 0) + 1;
    if (failCount >= FCM_MAX_FAILURES) {
      this.store.removeFcmToken(record.token);
      return true;
    }
    this.store.patchFcmToken(record.token, { failCount });
    return false;
  }
}
