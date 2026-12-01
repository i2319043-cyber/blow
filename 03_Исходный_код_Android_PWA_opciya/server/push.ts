/**
 * Web Push (v3.19): доставка уведомлений на телефон, когда приложение закрыто.
 *
 * Зачем отдельный модуль: браузерный push — единственный способ сообщить
 * пользователю «руководитель ответил» или «аккаунт заблокирован», пока вкладка
 * не открыта. WS этого не умеет (соединения нет), локальные Notification тоже
 * (их создаёт открытая страница).
 *
 * Как работает:
 *  1. Клиент спрашивает публичный VAPID-ключ → `GET /push/config`;
 *  2. Подписывается через `PushManager.subscribe` и отдаёт endpoint+ключи на
 *     сервер → `POST /push/subscribe`;
 *  3. Сервер при событии (ответ руководителя, блокировка) отправляет POST на
 *     endpoint подписи, подписанный VAPID-ключом; push-сервис браузера
 *     разбудит service worker даже при закрытой вкладке;
 *  4. service worker показывает уведомление, тап открывает приложение.
 *
 * Безопасность:
 *  • endpoint подписи — это URL, на который сервер делает POST. Без проверки
 *    хоста пользователь мог бы заставить сервер стучаться во внутреннюю сеть
 *    (SSRF). Поэтому разрешены только известные push-хосты.
 *  • приватный VAPID-ключ живёт только в env сервера и никогда не отдаётся
 *    клиенту; в ответах API фигурирует лишь публичный ключ.
 *  • тексты уведомлений формирует только сервер, клиент их не подставляет —
 *    иначе push стал бы каналом спама от чужого имени.
 */
import webpush from 'web-push';

/** Темы подписки: пользователь может выключить часть уведомлений. */
export type PushTopic = 'chat' | 'security' | 'system';

export const PUSH_TOPICS: PushTopic[] = ['chat', 'security', 'system'];

/** Одна подпись устройства. Ключи — в base64url, как их отдаёт браузер. */
export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string;
  createdAt: number;
  /** Последняя успешная доставка (0 — ещё ни разу). */
  lastSuccessAt: number;
  /** Сколько подряд неудач; после PUSH_MAX_FAILURES подпись удаляется. */
  failCount: number;
  topics: Record<PushTopic, boolean>;
}

/** Что нужно хранилищу, чтобы сервис работал (реализует AppStore). */
export interface PushStore {
  listPushSubscriptions(userId?: string): PushSubscriptionRecord[];
  upsertPushSubscription(record: PushSubscriptionRecord): void;
  removePushSubscription(endpoint: string): boolean;
  patchPushSubscription(endpoint: string, patch: Partial<PushSubscriptionRecord>): void;
}

export interface PushNotification {
  title: string;
  body: string;
  /** Куда вести по тапу (относительный путь внутри приложения). */
  url?: string;
  tag?: string;
  kind: PushTopic | 'test';
}

export interface PushDeliveryResult {
  sent: number;
  failed: number;
  /** Подписи, удалённые как мёртвые (410/404) или после серии неудач. */
  removed: number;
  /** Причина, если отправка не выполнялась вовсе. */
  skipped?: 'DISABLED' | 'NO_SUBSCRIPTIONS' | 'TOPIC_OFF';
}

export type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: { TTL: number; urgency: string; vapid: { subject: string; publicKey: string; privateKey: string } },
) => Promise<{ statusCode: number }>;

/** Сколько подряд неудач терпим, прежде чем удалить подпись. */
export const PUSH_MAX_FAILURES = 5;
/** Сколько устройств может подключить один пользователь. */
export const PUSH_MAX_PER_USER = 5;
/** TTL по умолчанию: сутки. Если телефон сутки был офлайн — уведомление не актуально. */
export const PUSH_TTL_SECONDS = 24 * 60 * 60;

/**
 * Хосты, на которые разрешено отправлять push. Это адреса push-сервисов
 * браузеров; всё остальное — потенциальный SSRF, поэтому отклоняем.
 */
const DEFAULT_ALLOWED_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
  'notify.windows.com',
];

export interface PushConfig {
  enabled: boolean;
  publicKey: string;
  privateKey: string;
  subject: string;
  /** Ключи сгенерированы на старте и исчезнут при рестарте — только стенд. */
  ephemeral: boolean;
  /** Почему push выключен (для лога и /push/config). */
  disabledReason?: string;
  allowedHosts: string[];
}

function normalizeKey(value: string | undefined): string {
  return (value || '').trim().replace(/^["']|["']$/g, '');
}

/**
 * Конфигурация из env.
 *
 * VAPID_SUBJECT обязателен по спецификации (mailto: или https:). Без него
 * Apple/FCM могут отклонять отправку, поэтому подставляем безопасный дефолт
 * и предупреждаем в логе.
 */
export function readPushConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { generateEphemeral?: boolean } = {},
): PushConfig {
  const publicKey = normalizeKey(env.VAPID_PUBLIC_KEY);
  const privateKey = normalizeKey(env.VAPID_PRIVATE_KEY);
  const subject = normalizeKey(env.VAPID_SUBJECT) || 'mailto:admin@opciya.invalid';
  const allowedHosts = (env.PUSH_ALLOWED_HOSTS || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  const hosts = allowedHosts.length > 0 ? allowedHosts : DEFAULT_ALLOWED_HOSTS;

  if (publicKey && privateKey) {
    return { enabled: true, publicKey, privateKey, subject, ephemeral: false, allowedHosts: hosts };
  }

  const disabledReason =
    publicKey || privateKey
      ? 'VAPID-ключи заданы не полностью: нужны оба, VAPID_PUBLIC_KEY и VAPID_PRIVATE_KEY.'
      : 'VAPID-ключи не заданы (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).';

  // Стенд/dev: генерируем временную пару, чтобы функцию можно было проверить
  // с телефона без настройки. В проде так делать нельзя — ключи обязаны быть
  // стабильными, иначе старые подписки станут невалидными.
  if (!publicKey && !privateKey && options.generateEphemeral) {
    const keys = webpush.generateVAPIDKeys();
    return {
      enabled: true,
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      subject,
      ephemeral: true,
      disabledReason,
      allowedHosts: hosts,
    };
  }

  return { enabled: false, publicKey: '', privateKey: '', subject, ephemeral: false, disabledReason, allowedHosts: hosts };
}

/** Проверка endpoint: https, известный хост, разумная длина. */
export function isAllowedPushEndpoint(endpoint: string, allowedHosts: string[]): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  return allowedHosts.some((allowed) => {
    const rule = allowed.toLowerCase();
    if (rule.includes('*')) {
      const suffix = rule.replace(/^\*\.?/, '');
      return host === suffix || host.endsWith(`.${suffix}`);
    }
    return host === rule || host.endsWith(`.${rule}`);
  });
}

/** base64url без выравнивания — так браузер отдаёт ключи. */
const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export function isPushKey(value: unknown, minLength: number, maxLength: number): value is string {
  return typeof value === 'string' && value.length >= minLength && value.length <= maxLength && BASE64URL.test(value);
}

/** Сообщение об ошибке подписки для 400-ответа. */
export interface SubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string;
  topics?: Partial<Record<PushTopic, boolean>>;
}

export class PushService {
  private readonly config: PushConfig;
  private readonly store: PushStore;
  private readonly sender: PushSender;

  constructor(args: { config: PushConfig; store: PushStore; sender?: PushSender }) {
    this.config = args.config;
    this.store = args.store;
    this.sender = args.sender ?? defaultSender;
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  get ephemeral(): boolean {
    return this.config.ephemeral;
  }

  /** Публичная часть VAPID — её забирает клиент перед подпиской. */
  getPublicKey(): string {
    return this.config.publicKey;
  }

  /** Регистрация/обновление подписи. Возвращает запись или код ошибки. */
  subscribe(
    userId: string,
    input: SubscriptionInput,
    now = Date.now(),
  ): { ok: true; record: PushSubscriptionRecord } | { ok: false; error: 'PUSH_DISABLED' | 'INVALID_ENDPOINT' | 'INVALID_KEYS' | 'TOO_MANY_DEVICES' } {
    if (!this.config.enabled) return { ok: false, error: 'PUSH_DISABLED' };
    if (!isAllowedPushEndpoint(input.endpoint, this.config.allowedHosts)) {
      return { ok: false, error: 'INVALID_ENDPOINT' };
    }
    if (!isPushKey(input.keys?.p256dh, 80, 200) || !isPushKey(input.keys?.auth, 16, 64)) {
      return { ok: false, error: 'INVALID_KEYS' };
    }

    const existing = this.store.listPushSubscriptions().find((item) => item.endpoint === input.endpoint);
    const topics: Record<PushTopic, boolean> = {
      chat: input.topics?.chat ?? existing?.topics.chat ?? true,
      security: input.topics?.security ?? existing?.topics.security ?? true,
      system: input.topics?.system ?? existing?.topics.system ?? true,
    };

    if (!existing) {
      const mine = this.store.listPushSubscriptions(userId);
      if (mine.length >= PUSH_MAX_PER_USER) return { ok: false, error: 'TOO_MANY_DEVICES' };
    }

    const record: PushSubscriptionRecord = {
      id: existing?.id ?? `push-${userId.slice(-4)}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      // Подпись могла перейти к другому аккаунту на этом устройстве — владельца
      // переписываем: иначе прежний пользователь получал бы чужие уведомления.
      userId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      userAgent: (input.userAgent || '').slice(0, 200),
      createdAt: existing?.createdAt ?? now,
      lastSuccessAt: existing?.lastSuccessAt ?? 0,
      failCount: 0,
      topics,
    };
    this.store.upsertPushSubscription(record);
    return { ok: true, record };
  }

  unsubscribe(userId: string, endpoint: string): boolean {
    const mine = this.store.listPushSubscriptions(userId).some((item) => item.endpoint === endpoint);
    if (!mine) return false;
    return this.store.removePushSubscription(endpoint);
  }

  /** Список подписей без секретов: клиенту не нужны endpoint и ключи. */
  list(userId: string): Array<Omit<PushSubscriptionRecord, 'endpoint' | 'p256dh' | 'auth' | 'userId'>> {
    return this.store.listPushSubscriptions(userId).map(({ id, createdAt, lastSuccessAt, failCount, topics, userAgent }) => ({
      id,
      createdAt,
      lastSuccessAt,
      failCount,
      topics,
      userAgent,
    }));
  }

  /** Отправка уведомления на все устройства пользователя. */
  async sendToUser(userId: string, notification: PushNotification): Promise<PushDeliveryResult> {
    if (!this.config.enabled) return { sent: 0, failed: 0, removed: 0, skipped: 'DISABLED' };
    const topic: PushTopic = notification.kind === 'test' ? 'system' : notification.kind;
    const subscriptions = this.store
      .listPushSubscriptions(userId)
      .filter((item) => item.topics?.[topic] !== false);
    if (subscriptions.length === 0) return { sent: 0, failed: 0, removed: 0, skipped: 'NO_SUBSCRIPTIONS' };

    const payload = JSON.stringify({
      title: notification.title,
      body: notification.body,
      url: notification.url || '/',
      tag: notification.tag || `opciya-${notification.kind}`,
      kind: notification.kind,
      ts: Date.now(),
    });

    let sent = 0;
    let failed = 0;
    let removed = 0;

    // Последовательно, а не Promise.all: у одного пользователя обычно 1–2
    // устройства, а последовательная отправка не устраивает всплеск запросов
    // к push-сервису при рассылке по группе.
    for (const subscription of subscriptions) {
      try {
        const response = await this.sender(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          payload,
          {
            TTL: PUSH_TTL_SECONDS,
            urgency: notification.kind === 'security' ? 'high' : 'normal',
            vapid: {
              subject: this.config.subject,
              publicKey: this.config.publicKey,
              privateKey: this.config.privateKey,
            },
          },
        );
        if (response.statusCode >= 200 && response.statusCode < 300) {
          sent += 1;
          this.store.patchPushSubscription(subscription.endpoint, { lastSuccessAt: Date.now(), failCount: 0 });
        } else {
          failed += 1;
          this.handleFailure(subscription, response.statusCode) && (removed += 1);
        }
      } catch (error) {
        failed += 1;
        const statusCode = (error as { statusCode?: number }).statusCode ?? 0;
        if (this.handleFailure(subscription, statusCode)) removed += 1;
      }
    }

    return { sent, failed, removed };
  }

  /**
   * Учёт неудачи. 404/410 означают «подписи больше нет» (пользователь удалил
   * приложение, очистил данные) — такую запись хранить бессмысленно.
   * Остальные ошибки терпим до PUSH_MAX_FAILURES.
   */
  private handleFailure(subscription: PushSubscriptionRecord, statusCode: number): boolean {
    if (statusCode === 404 || statusCode === 410) {
      this.store.removePushSubscription(subscription.endpoint);
      return true;
    }
    const failCount = (subscription.failCount ?? 0) + 1;
    if (failCount >= PUSH_MAX_FAILURES) {
      this.store.removePushSubscription(subscription.endpoint);
      return true;
    }
    this.store.patchPushSubscription(subscription.endpoint, { failCount });
    return false;
  }
}

/** Отправка через `web-push`. Вынесена, чтобы в тестах подменялась без сети. */
const defaultSender: PushSender = async (subscription, payload, options) => {
  try {
    const result = await webpush.sendNotification(subscription, payload, {
      TTL: options.TTL,
      urgency: options.urgency as 'very-low' | 'low' | 'normal' | 'high',
      vapidDetails: options.vapid,
    });
    return { statusCode: result.statusCode };
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode ?? 0;
    // `web-push` бросает на 4xx/5xx; прокидываем код наверх для учёта неудач.
    throw Object.assign(new Error(`push ${statusCode || 'failed'}`), { statusCode });
  }
};
