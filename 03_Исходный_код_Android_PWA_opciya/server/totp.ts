/**
 * TOTP (RFC 6238) и хеширование пароля руководителя — без внешних зависимостей.
 *
 * Зачем: до v3.16 вход в Приложение №2 был демо-кодом из env, что на реальном
 * хостинге равно «пароль в конфиге, без второй ступени». Для прода нужен
 * нормальный вход: логин + пароль (scrypt) + одноразовый код из приложения-
 * аутентификатора (TOTP, как в Google Authenticator).
 *
 * Реализация намеренно минимальная и проверяемая тестами по векторам RFC 6238:
 * SHA-1, 30 секунд, 6 цифр, окно ±1 шаг (терпит расхождение часов до 30 с).
 */
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Декодирование base32 (RFC 4648, без padding) — формат секретов аутентификаторов. */
export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/g, '').replace(/[\s-]/g, '');
  if (!/^[A-Z2-7]*$/.test(clean)) throw new Error('BASE32_INVALID');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/** Кодирование base32 (нужно для генерации секрета и otpauth-ссылки). */
export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >>> bits) & 0x1f];
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f];
  return out;
}

/** Новый секрет TOTP: 20 случайных байт → 32 символа base32. */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export interface TotpOptions {
  /** Длина кода, по умолчанию 6 */
  digits?: number;
  /** Период шага в секундах, по умолчанию 30 */
  periodSec?: number;
}

/** Код TOTP для момента времени (мс). */
export function generateTotp(secretBase32: string, atMs: number, options: TotpOptions = {}): string {
  const digits = options.digits ?? 6;
  const periodSec = options.periodSec ?? 30;
  const counter = Math.floor(atMs / 1000 / periodSec);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac('sha1', base32Decode(secretBase32)).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/**
 * Проверка кода TOTP с окном ±`window` шагов (по умолчанию ±1).
 * Сравнение — постоянное по времени, чтобы не давать тайминг-подсказок.
 */
export function verifyTotp(
  secretBase32: string,
  code: string,
  atMs: number,
  options: TotpOptions & { window?: number } = {},
): boolean {
  const normalized = code.replace(/\s+/g, '');
  const digits = options.digits ?? 6;
  if (!new RegExp(`^\\d{${digits}}$`).test(normalized)) return false;
  const window = options.window ?? 1;
  const stepMs = (options.periodSec ?? 30) * 1000;
  let match = false;
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = generateTotp(secretBase32, atMs + offset * stepMs, options);
    if (candidate.length === normalized.length && timingSafeEqual(Buffer.from(candidate), Buffer.from(normalized))) {
      match = true;
    }
  }
  return match;
}

/** Ссылка для добавления секрета в аутентификатор (QR-код рисует устройство). */
export function totpUri(secretBase32: string, account: string, issuer = 'Opciya Manager'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Хеш пароля: `scrypt$<saltHex>$<hashHex>`.
 * Параметры scrypt — дефолтные Node (N=16384, r=8, p=1) — подходят для входа
 * раз в день на слабом VPS (≈50–100 мс на проверку).
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize('NFKC'), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** Постоянное по времени сравнение пароля с сохранённым хешем. */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (salt.length === 0 || expected.length === 0) return false;
  let actual: Buffer;
  try {
    actual = scryptSync(password.normalize('NFKC'), salt, expected.length);
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Короткий отпечаток секрета для логов: сам секрет в логи не попадает. */
export function fingerprint(secret: string): string {
  return createHash('sha256').update(secret).digest('hex').slice(0, 12);
}
