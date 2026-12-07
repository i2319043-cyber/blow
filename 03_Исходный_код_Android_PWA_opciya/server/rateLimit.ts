/**
 * Rate limiter (Этап 4, защита API).
 *
 * Два бэкенда с одинаковым контрактом:
 *  • `redis` — если задан `REDIS_URL`. Счётчик INCR + PEXPIRE живёт в Redis,
 *    поэтому лимиты общие для всех инстансов приложения (горизонтальное
 *    масштабирование, рестарты не «обнуляют» окно);
 *  • `memory` — прежнее скользящее окно в Map. Дефолт для одного инстанса и
 *    аварийный режим: если Redis недоступен, лимитер не блокирует API, а
 *    откатывается на локальный счётчик (fail-open) и пишет предупреждение.
 *
 * Лимиты подобраны так, чтобы не мешать учебному сценарию: открытие прогноза,
 * чат и загрузка фото ограничены по частоте, вход — от подбора.
 */
import type express from 'express';
import { getRedis } from './redis.js';

export interface RateLimitOptions {
  /** Имя лимита (попадает в заголовки и ответ 429) */
  name: string;
  /** Разрешённое число запросов в окно */
  limit: number;
  /** Длина окна, мс */
  windowMs: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;
let redisWarned = false;

function sweep(now: number) {
  // Чистим просроченные бакеты не чаще раза в минуту
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, b] of buckets) {
    if (b.resetAt <= now) buckets.delete(key);
  }
}

export function clientKey(req: express.Request): string {
  // req.ip respects the explicitly configured one-hop proxy trust. Never parse
  // X-Forwarded-For here: direct client input must not choose its own bucket.
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/** Инкремент в Redis. Возвращает null, если Redis недоступен. */
async function hitRedis(
  key: string,
  windowMs: number,
): Promise<{ count: number; resetInMs: number } | null> {
  const redis = getRedis();
  if (!redis) return null;
  try {
    if (!redis.isReady) {
      const ok = await redis.connect();
      if (!ok) return null;
    }
    // Первое обращение к ключу окна сразу получает TTL, чтобы счётчик не
    // остался в Redis навсегда при падении между INCR и PEXPIRE.
    const count = await redis.incr(`rl:${key}`);
    if (count === 1) await redis.pexpire(`rl:${key}`, windowMs);
    const ttl = await redis.pttl(`rl:${key}`);
    return { count, resetInMs: ttl > 0 ? ttl : windowMs };
  } catch (err) {
    if (!redisWarned) {
      redisWarned = true;
      console.warn(
        `[rateLimit] Redis недоступен, лимитер работает локально: ${(err as Error).message}`,
      );
    }
    return null;
  }
}

function hitMemory(key: string, windowMs: number, now: number): { count: number; resetInMs: number } {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { count: 1, resetInMs: windowMs };
  }
  bucket.count += 1;
  return { count: bucket.count, resetInMs: bucket.resetAt - now };
}

function reject429(
  res: express.Response,
  opts: RateLimitOptions,
  resetInMs: number,
): void {
  const retryAfterSec = Math.max(1, Math.ceil(resetInMs / 1000));
  res.setHeader('Retry-After', String(retryAfterSec));
  res.status(429).json({
    error: 'RATE_LIMITED',
    message: `Слишком много запросов. Повторите через ${retryAfterSec} с.`,
    retryAfterSec,
    limit: opts.name,
  });
}

/**
 * Возвращает middleware. При превышении — 429 с Retry-After и понятным текстом
 * (никаких «тихих» отказов, клиент показывает сообщение как есть).
 */
export function rateLimit(opts: RateLimitOptions): express.RequestHandler {
  return async (req, res, next) => {
    const now = Date.now();
    sweep(now);

    const rawKey = `${opts.name}:${clientKey(req)}`;
    const fromRedis = await hitRedis(rawKey, opts.windowMs);
    const hit = fromRedis ?? hitMemory(rawKey, opts.windowMs, now);

    const remaining = Math.max(0, opts.limit - hit.count);
    res.setHeader('X-RateLimit-Limit', String(opts.limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Scope', fromRedis ? 'redis' : 'instance');

    if (hit.count > opts.limit) {
      reject429(res, opts, hit.resetInMs);
      return;
    }

    next();
  };
}

/** Сброс локального состояния — нужен тестам и горячей перезагрузке конфигурации. */
export function resetRateLimits() {
  buckets.clear();
  lastSweep = 0;
  redisWarned = false;
}

/** Диагностика: где считается лимит и сколько бакетов живёт локально. */
export function rateLimitStats(): {
  buckets: number;
  backend: 'redis' | 'memory';
  redisReady: boolean;
} {
  const redis = getRedis();
  return {
    buckets: buckets.size,
    backend: redis ? 'redis' : 'memory',
    redisReady: Boolean(redis?.isReady),
  };
}
