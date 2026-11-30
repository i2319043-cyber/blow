/**
 * Логи доступа для реального хостинга.
 *
 * На VPS логи забирает journald/Docker-драйвер и увозит сборщик (Loki, Vector,
 * Better Stack). Для этого нужен машинный формат: одна JSON-строка на запрос,
 * без токенов и тел — только метод, путь, статус, время и request-id.
 *
 * request-id приходит от прокси (Caddy умеет выставлять X-Request-Id), иначе
 * генерируется здесь; он же уходит клиенту в ответе, поэтому по жалобе
 * пользователя можно найти его запрос в логах.
 */
import { randomUUID } from 'node:crypto';
import type express from 'express';
import type { LogFormat } from './config.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Идентификатор запроса для сквозной трассировки в логах */
    requestId?: string;
  }
}

const REQUEST_ID_HEADER = 'x-request-id';

/** Пути, которые не засоряют лог: health-проверки ходят каждые несколько секунд. */
const QUIET_PATHS = new Set(['/api/v1/health', '/api/v1/ready']);

function clientIp(req: express.Request): string {
  const forwarded = req.header('x-forwarded-for');
  const raw = forwarded ? forwarded.split(',')[0].trim() : req.socket.remoteAddress;
  return raw || 'unknown';
}

export interface AccessLogOptions {
  format: LogFormat;
  /** Журналировать и успешные health-проверки (по умолчанию только ошибки) */
  logQuiet?: boolean;
}

/**
 * Middleware: присваивает request-id и пишет строку по завершении ответа.
 * Ответы 5xx дополнительно помечаются уровнем error — по ним настраивается алерт.
 */
export function accessLog(options: AccessLogOptions): express.RequestHandler {
  return (req, res, next) => {
    const incoming = req.header(REQUEST_ID_HEADER);
    const requestId = incoming && incoming.length <= 64 ? incoming : randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const quiet = QUIET_PATHS.has(req.path) && res.statusCode < 400 && !options.logQuiet;
      if (quiet) return;

      const entry = {
        ts: new Date().toISOString(),
        level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
        msg: 'request',
        id: requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        ms: Math.round(durationMs * 10) / 10,
        ip: clientIp(req),
        ...(res.getHeader('x-ratelimit-remaining') !== undefined
          ? { rateRemaining: Number(res.getHeader('x-ratelimit-remaining')) }
          : {}),
      };

      if (options.format === 'json') {
        const line = JSON.stringify(entry);
        if (entry.level === 'error') console.error(line);
        else if (entry.level === 'warn') console.warn(line);
        else console.log(line);
        return;
      }

      const level = entry.level === 'info' ? 'log' : entry.level;
      console[level as 'log' | 'warn' | 'error'](
        `[${entry.method}] ${entry.path} → ${entry.status} за ${entry.ms} мс (${entry.ip}, id ${entry.id})`,
      );
    });

    next();
  };
}
