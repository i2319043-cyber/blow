/**
 * Подписанные сессионные токены (Этап 1, усиление идентификации).
 *
 * Раньше личность клиента и роль руководителя определялись заголовками
 * `x-user-id` / `x-manager-role` / `x-manager-2fa`, которые клиент мог
 * подделать. Теперь сервер выдаёт HMAC-подписанный токен при создании сессии,
 * и все проверки идут по подписи, а не по доверию клиенту.
 *
 * Формат: base64url(payload) + '.' + hex(HMAC-SHA256(payload, secret)).
 * Секрет генерируется один раз и хранится в store.json (meta.sessionSecret),
 * поэтому выданные токены живут и после перезапуска сервера.
 *
 * NB: это учебный прототип. Секрет один на инсталляцию, токен не отзывается
 * по списку — для продакшна нужен полноценный JWT/JWE + rotation, но контракт
 * (Bearer-токен вместо заголовков-претензий) уже правильный.
 */
import crypto from 'node:crypto';

export type SessionRole = 'USER' | 'MANAGER';

export interface SessionPayload {
  /** Идентификатор пользователя */
  sub: string;
  /** Роль на момент выдачи */
  role: SessionRole;
  /** Время выдачи, мс */
  iat: number;
  /** Время истечения, мс */
  exp: number;
  /** Подтверждена ли вторая ступень (для MANAGER обязательна) */
  mfa?: boolean;
}

/**
 * Access-токен живёт 2 часа: с появлением refresh-ротации (refreshTokens.ts)
 * длинная сессия больше не нужна — клиент продлевает её без пароля.
 * env SESSION_TTL_MS позволяет стенду/тестам выставить своё значение.
 */
export const SESSION_TTL_MS =
  Number(process.env.SESSION_TTL_MS) > 0 ? Number(process.env.SESSION_TTL_MS) : 2 * 60 * 60 * 1000;

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str: string): Buffer {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function sign(payloadB64: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');
}

let cachedSecret: string | null = null;

/** Секрет берётся из env, иначе из стора (генерируется при первом обращении). */
export function configureSessionSecret(secret: string) {
  cachedSecret = secret;
}

function secret(): string {
  if (!cachedSecret) {
    // Запасной вариант, если configure() не вызван (тесты, скрипты)
    cachedSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
  }
  return cachedSecret;
}

export function issueSessionToken(
  sub: string,
  role: SessionRole,
  opts: { mfa?: boolean; ttlMs?: number } = {},
): { token: string; payload: SessionPayload } {
  const now = Date.now();
  const payload: SessionPayload = {
    sub,
    role,
    iat: now,
    exp: now + (opts.ttlMs ?? SESSION_TTL_MS),
    ...(opts.mfa ? { mfa: true } : {}),
  };
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf-8'));
  const token = `${body}.${sign(body, secret())}`;
  return { token, payload };
}

/** Сравнение строк за постоянное время (для кодов доступа). */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf-8');
  const bb = Buffer.from(b, 'utf-8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export type VerifyResult =
  | { ok: true; payload: SessionPayload }
  | { ok: false; reason: 'MALFORMED' | 'BAD_SIGNATURE' | 'EXPIRED' };

export function verifySessionToken(token: string | undefined | null): VerifyResult {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'MALFORMED' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'MALFORMED' };
  const [body, sig] = parts;

  const expected = sign(body, secret());
  const a = Buffer.from(sig, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'BAD_SIGNATURE' };
  }

  try {
    const payload = JSON.parse(fromB64url(body).toString('utf-8')) as SessionPayload;
    if (!payload || typeof payload.sub !== 'string' || typeof payload.exp !== 'number') {
      return { ok: false, reason: 'MALFORMED' };
    }
    if (payload.exp <= Date.now()) return { ok: false, reason: 'EXPIRED' };
    return { ok: true, payload };
  } catch {
    return { ok: false, reason: 'MALFORMED' };
  }
}

/**
 * Токен из запроса: `Authorization: Bearer …` или `x-session-token`.
 * Query-параметр `token` нужен WebSocket-соединению (заголовки там недоступны).
 */
export function tokenFromRequest(req: {
  header(name: string): string | undefined;
  query?: Record<string, unknown>;
}): string | undefined {
  const auth = req.header('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const hdr = req.header('x-session-token');
  if (hdr) return hdr.trim();
  const q = req.query?.token;
  if (typeof q === 'string' && q.trim()) return q.trim();
  return undefined;
}
