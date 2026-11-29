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
      const parsed = this.parseReply(this.buffer, 0);
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.next);
      const pending = this.queue.shift();
      if (!pending) continue;
      if (parsed.error) pending.reject(new Error(parsed.error));
      else pending.resolve(parsed.value);
    }
  }

  private parseReply(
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
        const item = this.parseReply(buf, cursor);
        if (!item) return null;
        if (item.error) return { value: null, error: item.error, next: item.next };
        items.push(item.value);
        cursor = item.next;
      }
      return { value: items, next: cursor };
    }
    return { value: null, error: `redis: неизвестный тип ответа ${type}`, next: afterLine };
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

  close() {
    this.ready = false;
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
