/**
 * Минимальный Redis-клиент на `node:net` (RESP2) — Этап 4.
 *
 * Зачем свой, а не `ioredis`: приложению нужны ровно четыре команды
 * (INCR / PEXPIRE / PTTL / DEL) для распределённого rate limiter-а. Тянуть
 * ради этого зависимость с пулом соединений и кластером не хочется, а
 * протокол RESP простой и стабильный.
 *
 * Поведение при недоступности Redis — осознанно «fail-open»: лимитер
 * продолжает работать на локальной памяти инстанса, а не роняет API.
 * Ошибка логируется один раз, дальше клиент пытается переподключиться
 * в фоне (не чаще раза в 5 секунд).
 *
 * Поддерживается только `redis://` (без TLS): учебный стенд.
 */
import net from 'node:net';

export interface RedisOptions {
  host: string;
  port: number;
  password?: string;
  db?: number;
  connectTimeoutMs?: number;
}

export function parseRedisUrl(raw: string): RedisOptions | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'redis:') return null;
    const db = url.pathname.replace(/^\//, '');
    return {
      host: url.hostname || '127.0.0.1',
      port: Number(url.port || 6379),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
      ...(db ? { db: Number(db) } : {}),
    };
  } catch {
    return null;
  }
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

  export function parseReply(
    buf: Buffer,
    offset: number,
  ): { value: unknown; next: number; error?: string } | null {
    if (offset >= buf.length) return null;
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd === -1) return null;
    const header = buf.subarray(offset, lineEnd).toString('utf-8');
    const type = header[0];
    const rest = header.slice(1);
    const afterLine = lineEnd + 2;

    if (type === '+') return { value: rest, next: afterLine };
    if (type === '-') return { value: null, error: rest, next: afterLine };
    if (type === ':') return { value: Number(rest), next: afterLine };
    if (type === '$') {
      const len = Number(rest);
      if (len === -1) return { value: null, next: afterLine };
      if (buf.length < afterLine + len + 2) return null;
      return {
        value: buf.subarray(afterLine, afterLine + len).toString('utf-8'),
        next: afterLine + len + 2,
      };
    }
    if (type === '*') {
      const count = Number(rest);
      if (count === -1) return { value: null, next: afterLine };
      const items: unknown[] = [];
      let cursor = afterLine;
      for (let i = 0; i < count; i += 1) {
        const item = parseReply(buf, cursor);
        if (!item) return null;
        if (item.error) return { value: null, error: item.error, next: item.next };
        items.push(item.value);
        cursor = item.next;
      }
      return { value: items, next: cursor };
    }
    return { value: null, error: `redis: неизвестный тип ответа ${type}`, next: afterLine };
  }

export class RedisClient {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private queue: Pending[] = [];
  private ready = false;
  private connecting: Promise<boolean> | null = null;
  private lastAttempt = 0;
  private readonly opts: RedisOptions;

  constructor(opts: RedisOptions) {
    this.opts = opts;
  }

  get isReady(): boolean {
    return this.ready;
  }

  /** Подключение с таймаутом; повторные вызовы переиспользуют попытку. */
  connect(): Promise<boolean> {
    if (this.ready) return Promise.resolve(true);
    if (this.connecting) return this.connecting;
    const now = Date.now();
    if (now - this.lastAttempt < 5000 && this.socket) return Promise.resolve(false);
    this.lastAttempt = now;

    this.connecting = new Promise<boolean>((resolve) => {
      const socket = net.createConnection({
        host: this.opts.host,
        port: this.opts.port,
        timeout: this.opts.connectTimeoutMs ?? 2000,
      });
      this.socket = socket;

      const fail = () => {
        this.ready = false;
        this.connecting = null;
        this.flushWithError(new Error('redis: соединение не установлено'));
        resolve(false);
      };

      socket.once('connect', () => {
        void (async () => {
          try {
            if (this.opts.password) await this.command(['AUTH', this.opts.password]);
            if (this.opts.db) await this.command(['SELECT', String(this.opts.db)]);
            this.ready = true;
            this.connecting = null;
            resolve(true);
          } catch {
            fail();
          }
        })();
      });
      socket.once('timeout', fail);
      socket.once('error', fail);
      socket.once('close', () => {
        this.ready = false;
        this.connecting = null;
        this.flushWithError(new Error('redis: соединение закрыто'));
      });
      socket.on('data', (chunk: Buffer) => this.onData(chunk));
    });
    return this.connecting;
  }

  private flushWithError(err: Error) {
    const pending = this.queue;
    this.queue = [];
    for (const p of pending) p.reject(err);
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const parsed = parseReply(this.buffer, 0);
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.next);
      const pending = this.queue.shift();
      if (!pending) continue;
      if (parsed.error) pending.reject(new Error(parsed.error));
      else pending.resolve(parsed.value);
    }
  }

  /** Отправка команды; при отсутствии соединения — ошибка, а не зависание. */
  async command(args: string[]): Promise<unknown> {
    if (!this.ready) {
      const ok = await this.connect();
      if (!ok) throw new Error('redis: недоступен');
    }
    const socket = this.socket;
    if (!socket) throw new Error('redis: нет сокета');
    const payload = `*${args.length}\r\n${args
      .map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`)
      .join('')}`;
    return new Promise<unknown>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      socket.write(payload);
    });
  }

  async incr(key: string): Promise<number> {
    return Number(await this.command(['INCR', key]));
  }

  async pexpire(key: string, ms: number): Promise<number> {
    return Number(await this.command(['PEXPIRE', key, String(ms)]));
  }

  async pttl(key: string): Promise<number> {
    return Number(await this.command(['PTTL', key]));
  }

  async del(key: string): Promise<number> {
    return Number(await this.command(['DEL', key]));
  }

  async ping(): Promise<boolean> {
    try {
      const res = await this.command(['PING']);
      return res === 'PONG';
    } catch {
      return false;
    }
  }

  /** PUBLISH: отправить сообщение во все инстансы, подписанные на канал. */
  async publish(channel: string, message: string): Promise<number> {
    return Number(await this.command(['PUBLISH', channel, message]));
  }

  close() {
    this.ready = false;
    this.socket?.destroy();
    this.socket = null;
  }
}

/**
 * Подписка на канал (v3.26). Отдельный сокет обязателен: после SUBSCRIBE
 * соединение в RESP2 переходит в режим «только push-сообщения» и обычные
 * команды по нему не проходят — значит rate limiter и подписку нельзя делить.
 *
 * Поведение при обрыве: переподключение в фоне раз в 5 секунд, подписка
 * восстанавливается автоматически. Пока связи нет, шина работает локально
 * (сообщения своего инстанса доставляются как обычно).
 */
export class RedisSubscriber {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private channels = new Set<string>();
  private handler: (channel: string, payload: string) => void;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connected = false;
  private closed = false;

  constructor(
    private readonly opts: RedisOptions,
    handler: (channel: string, payload: string) => void,
  ) {
    this.handler = handler;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  /** Подключиться и подписаться. Возвращает true, если подписка активна. */
  subscribe(channel: string): Promise<boolean> {
    this.channels.add(channel);
    return this.ensureConnection();
  }

  private scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensureConnection();
    }, 5000);
    this.reconnectTimer.unref?.();
  }

  private ensureConnection(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    if (this.connected) return Promise.resolve(true);
    if (this.socket) return Promise.resolve(false);

    return new Promise<boolean>((resolve) => {
      const socket = net.createConnection({
        host: this.opts.host,
        port: this.opts.port,
        timeout: this.opts.connectTimeoutMs ?? 2000,
      });
      this.socket = socket;

      const fail = () => {
        this.connected = false;
        this.socket = null;
        socket.destroy();
        this.scheduleReconnect();
        resolve(false);
      };

      socket.once('connect', () => {
        void (async () => {
          try {
            if (this.opts.password) await this.send(['AUTH', this.opts.password]);
            if (this.opts.db) await this.send(['SELECT', String(this.opts.db)]);
            for (const channel of this.channels) await this.send(['SUBSCRIBE', channel]);
            this.connected = true;
            resolve(true);
          } catch {
            fail();
          }
        })();
      });
      socket.once('timeout', fail);
      socket.once('error', fail);
      socket.on('close', () => {
        const wasConnected = this.connected;
        this.connected = false;
        this.socket = null;
        if (!this.closed) this.scheduleReconnect();
        if (wasConnected) console.warn('[redis] подписка разорвана, переподключаюсь');
      });
      socket.on('data', (chunk: Buffer) => this.onData(chunk));
    });
  }

  /**
   * В режиме подписки ответы на AUTH/SELECT/SUBSCRIBE — обычные resp-ответы,
   * а сообщения канала приходят массивами `['message', channel, payload]`.
   * Всё, что не является сообщением, молча игнорируем: подтверждения подписки
   * нам не нужны.
   */
  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const parsed = parseReply(this.buffer, 0);
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.next);
      if (parsed.error) {
        console.warn('[redis] ошибка подписки:', parsed.error);
        continue;
      }
      const value = parsed.value;
      if (!Array.isArray(value) || value.length < 3) continue;
      const kind = String(value[0]);
      if (kind !== 'message' && kind !== 'pmessage') continue;
      this.handler(String(value[1]), String(value[2]));
    }
  }

  private send(args: string[]): Promise<unknown> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error('redis: нет сокета подписки'));
    const payload = `*${args.length}\r\n${args
      .map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`)
      .join('')}`;
    return new Promise((resolve) => {
      // Ответ на подтверждение не нужен, но ждать его нельзя — пишем и идём дальше
      socket.write(payload, () => resolve(true));
    });
  }

  close() {
    this.closed = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.destroy();
    this.socket = null;
  }
}

/** Синглтон по `REDIS_URL`: без переменной распределённый лимитер выключен. */
let shared: RedisClient | null | undefined;

export function getRedis(): RedisClient | null {
  if (shared !== undefined) return shared;
  const raw = process.env.REDIS_URL;
  if (!raw) {
    shared = null;
    return shared;
  }
  const opts = parseRedisUrl(raw);
  if (!opts) {
    console.warn('[redis] REDIS_URL не разобран, лимитер останется локальным');
    shared = null;
    return shared;
  }
  shared = new RedisClient(opts);
  return shared;
}

export function resetRedisForTests() {
  shared?.close();
  shared = undefined;
}
