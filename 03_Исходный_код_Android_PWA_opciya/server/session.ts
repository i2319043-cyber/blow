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
 * Ротация ключа (v3.23). Раньше смена `SESSION_SECRET` мгновенно разлогинивала
 * всех: единственный секрет был и для подписи, и для проверки. Теперь у ключа
 * есть идентификатор (`kid` = первые 8 hex от SHA-256 секрета), он попадает в
 * payload, а сервер держит «связку»: текущий ключ подписывает, текущий и
 * предыдущие — проверяют. Порядок ротации без разлогина:
 *   1) SESSION_SECRET_PREVIOUS=<старый>, SESSION_SECRET=<новый> — перезапуск;
 *   2) через сутки (больше TTL access-токена) PREVIOUS можно убрать.
 * Токены, выданные до v3.23, поля `kid` не имеют — для них проверка идёт по
 * всем ключам связки, поэтому обновление сервера никого не выкидывает.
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
  /** Идентификатор ключа подписи (v3.23). Нет в токенах, выданных раньше. */
  kid?: string;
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
let cachedPrevious: string[] = [];

/**
 * Идентификатор ключа: первые 8 hex от SHA-256 секрета. Сам секрет в токене
 * не появляется, а по kid сервер находит нужный ключ среди связки.
 */
export function sessionKid(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex').slice(0, 8);
}

/**
 * Связка ключей: текущий (подписывает) и предыдущие (только проверяют).
 * Пустые значения и дубли отбрасываются — из env список может прийти грязным.
 */
export function configureSessionSecret(secret: string, previous: string[] = []) {
  cachedSecret = secret;
  cachedPrevious = previous
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item !== secret);
}

function secret(): string {
  if (!cachedSecret) {
    // Запасной вариант, если configure() не вызван (тесты, скрипты)
    cachedSecret = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
  }
  return cachedSecret;
}

/** Все ключи, которыми можно проверить подпись: текущий первым. */
function verificationSecrets(): string[] {
  return [secret(), ...cachedPrevious];
}

/**
 * Разбор `SESSION_SECRET_PREVIOUS`: список старых секретов через запятую или
 * точку с запятой (двоеточие нельзя — секреты hex, но всё же бывают base64).
 */
export function sessionSecretsFromEnv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;\s]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Что сейчас в связке — для /health (kid не секрет). */
export function sessionKeyring(): { kid: string; previousKids: string[] } {
  return { kid: sessionKid(secret()), previousKids: cachedPrevious.map(sessionKid) };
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
  const kid = sessionKid(secret());
  const signed: SessionPayload = { ...payload, kid };
  const body = b64url(Buffer.from(JSON.stringify(signed), 'utf-8'));
  const token = `${body}.${sign(body, secret())}`;
  return { token, payload: signed };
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
  | { ok: false; reason: 'MALFORMED' | 'BAD_SIGNATURE' | 'EXPIRED' | 'UNKNOWN_KID' };

function signatureMatches(body: string, sig: string, candidate: string): boolean {
  const expected = sign(body, candidate);
  const a = Buffer.from(sig, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifySessionToken(token: string | undefined | null): VerifyResult {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'MALFORMED' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'MALFORMED' };
  const [body, sig] = parts;

  let payload: SessionPayload;
  try {
    payload = JSON.parse(fromB64url(body).toString('utf-8')) as SessionPayload;
  } catch {
    return { ok: false, reason: 'MALFORMED' };
  }
  if (!payload || typeof payload.sub !== 'string' || typeof payload.exp !== 'number') {
    return { ok: false, reason: 'MALFORMED' };
  }

  // Токены до v3.23 не содержат kid — проверяем всеми ключами связки.
  // Если kid есть и такого ключа в связке нет, пробовать бессмысленно.
  const candidates = payload.kid
    ? verificationSecrets().filter((candidate) => sessionKid(candidate) === payload.kid)
    : verificationSecrets();
  if (candidates.length === 0) return { ok: false, reason: 'UNKNOWN_KID' };
  if (!candidates.some((candidate) => signatureMatches(body, sig, candidate))) {
    return { ok: false, reason: 'BAD_SIGNATURE' };
  }

  if (payload.exp <= Date.now()) return { ok: false, reason: 'EXPIRED' };
  return { ok: true, payload };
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
