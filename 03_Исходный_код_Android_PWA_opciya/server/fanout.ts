/**
 * Межпроцессная доставка событий (v3.26).
 *
 * Проблема, которую это решает: WebSocket-соединения живут в памяти конкретного
 * процесса. Пока инстанс один, `broadcastToUser` работает. Как только их два
 * (горизонтальное масштабирование или «синий/зелёный» деплой), пользователь,
 * подключённый к инстансу B, не получит сообщение чата, созданное на инстансе A —
 * а руководитель так и вообще будет думать, что ответ не дошёл.
 *
 * Решение — шина поверх Redis PUBLISH/SUBSCRIBE:
 *  • событие всегда доставляется локально (в соединения этого процесса);
 *  • и публикуется в канал, чтобы его забрали остальные инстансы;
 *  • принимающая сторона доставляет только локально и **никогда** не переопубликовывает
 *    (иначе получилась бы лавина);
 *  • сообщение своего же инстанса отбрасывается по `instanceId` — Redis вернёт
 *    публикацию и автору, а двойная доставка в WS выглядела бы как «сообщение
 *    пришло дважды».
 *
 * Без `REDIS_URL` шина работает в локальном режиме: поведение ровно как раньше,
 * ничего не ломается. Это осознанный fail-open, как и у rate limiter-а.
 */
import crypto from 'node:crypto';
import { getRedis, parseRedisUrl, RedisSubscriber } from './redis.js';

/** Сообщение шины. `type` — кому доставлять. */
export type BusMessage =
  | { type: 'user'; userId: string; payload: unknown }
  | { type: 'all'; payload: unknown };

/** Конверт: добавляет отправителя и версию формата. */
interface BusEnvelope {
  v: 1;
  from: string;
  msg: BusMessage;
}

/** Транспорт шины: умеет публиковать и подписываться. */
export interface BusTransport {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string, handler: (payload: string) => void): Promise<boolean>;
}

export const BUS_CHANNEL = 'opciya:bus';

/**
 * Шина событий. `deliver` — локальная доставка (обычно обход wsClients),
 * `transport` — Redis; без него остаётся только локальный режим.
 */
export class EventBus {
  private transport: BusTransport | null;
  private subscriber: RedisSubscriber | null = null;
  private started = false;
  private subscribed = false;
  private published = 0;
  private received = 0;
  private dropped = 0;
  /** Ошибки публикации логируем не чаще раза в минуту, иначе лог забивается. */
  private lastErrorAt = 0;

  constructor(
    private readonly options: {
      /** Идентификатор инстанса: по нему отбрасываются собственные сообщения. */
      instanceId?: string;
      /** Отдать сообщение соединениям этого процесса. */
      deliver: (message: BusMessage) => void;
      transport?: BusTransport | null;
      channel?: string;
      /** Диагностика ошибок (по умолчанию console.warn). */
      onError?: (error: unknown) => void;
    },
  ) {
    this.instanceId = options.instanceId ?? crypto.randomUUID();
    this.transport = options.transport ?? null;
    this.channel = options.channel ?? BUS_CHANNEL;
    this.deliverLocal = options.deliver;
    this.onError = options.onError ?? ((error) => console.warn('[bus]', error));
  }

  private readonly instanceId: string;
  private readonly channel: string;
  private readonly deliverLocal: (message: BusMessage) => void;
  private readonly onError: (error: unknown) => void;

  get id(): string {
    return this.instanceId;
  }

  /**
   * Идёт ли межпроцессная доставка: подписка оформлена и (если есть свой
   * RedisSubscriber) соединение живо. При обрыве связи возвращаем false —
   * health сразу показывает, что события снова только локальные.
   */
  get distributed(): boolean {
    if (!this.subscribed) return false;
    if (this.subscriber) return this.subscriber.isConnected;
    return true;
  }

  get stats() {
    return {
      mode: this.distributed ? ('redis' as const) : ('local' as const),
      instanceId: this.instanceId,
      published: this.published,
      received: this.received,
      dropped: this.dropped,
    };
  }

  /** Подписаться на канал. Без транспорта — no-op, возвращает false. */
  async start(): Promise<boolean> {
    if (this.started || !this.transport) return this.distributed;
    this.started = true;
    try {
      const subscribed = await this.transport.subscribe(this.channel, (payload) => this.onRemote(payload));
      this.subscribed = subscribed;
      if (!subscribed) console.warn('[bus] Redis недоступен: события только внутри инстанса');
      return subscribed;
    } catch (error) {
      this.onError(error);
      return false;
    }
  }

  /** Доставить конкретному пользователю (все его вкладки/устройства на всех инстансах). */
  publishUser(userId: string, payload: unknown) {
    this.publish({ type: 'user', userId, payload });
  }

  /** Доставить всем (лента сигналов, обновление рынка). */
  publishAll(payload: unknown) {
    this.publish({ type: 'all', payload });
  }

  private publish(message: BusMessage) {
    // Локально — всегда и сразу: не зависим от сети и задержки Redis
    this.deliverLocal(message);
    if (!this.transport) return;
    const envelope: BusEnvelope = { v: 1, from: this.instanceId, msg: message };
    this.published += 1;
    void this.transport.publish(this.channel, JSON.stringify(envelope)).catch((error) => {
      // Публикация в Redis — «best effort»: локальная доставка уже произошла.
      // Ошибку показываем редко: при лежащем Redis событий много.
      const now = Date.now();
      if (now - this.lastErrorAt > 60_000) {
        this.lastErrorAt = now;
        this.onError(error);
      }
    });
  }

  /** Сообщение из канала: чужое — доставляем, своё — отбрасываем. */
  onRemote(raw: string) {
    let envelope: BusEnvelope;
    try {
      envelope = JSON.parse(raw) as BusEnvelope;
    } catch {
      this.dropped += 1;
      return;
    }
    if (!envelope || envelope.v !== 1 || !envelope.msg || typeof envelope.from !== 'string') {
      this.dropped += 1;
      return;
    }
    if (envelope.from === this.instanceId) {
      // Redis вернул нашу же публикацию — второй раз в WS не отправляем
      this.dropped += 1;
      return;
    }
    const msg = envelope.msg;
    const valid =
      (msg.type === 'user' && typeof msg.userId === 'string' && 'payload' in msg) ||
      (msg.type === 'all' && 'payload' in msg);
    if (!valid) {
      this.dropped += 1;
      return;
    }
    this.received += 1;
    this.deliverLocal(msg);
  }

  close() {
    this.subscriber?.close();
    this.subscriber = null;
  }

  /** Подключить Redis-подписку к уже созданной шине (используется в index.ts). */
  attachRedis(redisUrl: string): boolean {
    const opts = parseRedisUrl(redisUrl);
    if (!opts) {
      console.warn('[bus] REDIS_URL не разобран, события останутся локальными');
      return false;
    }
    this.subscriber = new RedisSubscriber(opts, (_channel, payload) => this.onRemote(payload));
    this.transport = {
      publish: async (channel, message) => {
        const redis = getRedis();
        if (!redis) return 0;
        return redis.publish(channel, message);
      },
      subscribe: async (channel) => this.subscriber?.subscribe(channel) ?? false,
    };
    return true;
  }
}
