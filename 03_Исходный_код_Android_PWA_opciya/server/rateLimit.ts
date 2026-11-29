/**
 * Простой in-memory rate limiter (Этап 4, защита API).
 *
 * Скользящее окно по ключу «маршрут + IP». Для одного инстанса этого достаточно;
 * при горизонтальном масштабировании лимитер надо выносить в Redis.
 *
 * Лимиты подобраны так, чтобы не мешать учебному сценарию: открытие прогноза,
 * чат и загрузка фото ограничены по частоте, вход — от подбора.
 */
import type express from 'express';

export interface RateLimitOptions {
  /** Имя лимита (попадает в лог и заголовки) */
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

function sweep(now: number) {
  // Чистим просроченные бакеты не чаще раза в минуту
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, b] of buckets) {
    if (b.resetAt <= now) buckets.delete(key);
  }
}

export function clientKey(req: express.Request): string {
  const fwd = req.header('x-forwarded-for');
  const ip = (fwd ? fwd.split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';
  return ip;
}

/**
 * Возвращает middleware. При превышении — 429 с Retry-After и понятным текстом
 * (никаких «тихих» отказов, клиент показывает сообщение как есть).
 */
export function rateLimit(opts: RateLimitOptions): express.RequestHandler {
  return (req, res, next) => {
    const now = Date.now();
    sweep(now);

    const key = `${opts.name}:${clientKey(req)}`;
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
      res.setHeader('X-RateLimit-Limit', String(opts.limit));
      res.setHeader('X-RateLimit-Remaining', String(opts.limit - 1));
      next();
      return;
    }

    bucket.count += 1;
    const remaining = Math.max(0, opts.limit - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(opts.limit));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (bucket.count > opts.limit) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Слишком много запросов. Повторите через ${retryAfterSec} с.`,
        retryAfterSec,
        limit: opts.name,
      });
      return;
    }

    next();
  };
}

/** Сброс состояния — нужен тестам и горячей перезагрузке конфигурации. */
export function resetRateLimits() {
  buckets.clear();
  lastSweep = 0;
}

/** Текущее число активных бакетов (диагностика). */
export function rateLimitStats(): { buckets: number } {
  return { buckets: buckets.size };
}
