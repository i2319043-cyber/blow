/**
 * Локальный PIN-код экрана (Android-first).
 *
 * Требования:
 *  - в localStorage не хранится открытый код — только хэш;
 *  - защита от подбора: счётчик неудачных попыток и таймаут-блокировка;
 *  - совместимость со старыми установками (плоский `opciya_pin` мигрирует в хэш).
 */

const PIN_HASH_KEY = 'opciya_pin_hash';
const LEGACY_PIN_KEY = 'opciya_pin';
const ATTEMPTS_KEY = 'opciya_pin_attempts';

export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 30_000;

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/**
 * SHA-256 через WebCrypto. В небезопасном контексте (http в локальной сети,
 * где crypto.subtle недоступен) используется детерминированный fallback —
 * он слабее, но всё равно не хранит сам код открытым текстом.
 */
export async function hashPin(pin: string): Promise<string> {
  const payload = `opciya-pin-v1:${pin}`;
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(payload));
    return `sha256:${toHex(new Uint8Array(digest))}`;
  }
  // FNV-1a x2 с разными смещениями — только как деградация без WebCrypto
  let h1 = 0x811c9dc5;
  let h2 = 0xc2b2ae35;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `fnv:${h1.toString(16)}${h2.toString(16)}`;
}

export function readPinHash(): string | null {
  try {
    return localStorage.getItem(PIN_HASH_KEY);
  } catch {
    return null;
  }
}

export function writePinHash(hash: string) {
  try {
    localStorage.setItem(PIN_HASH_KEY, hash);
  } catch {
    // приватный режим / переполнение — молча игнорируем
  }
}

export function clearPinHash() {
  try {
    localStorage.removeItem(PIN_HASH_KEY);
    localStorage.removeItem(LEGACY_PIN_KEY);
    localStorage.removeItem(ATTEMPTS_KEY);
  } catch {
    // ignore
  }
}

/** Переносит старый открытый PIN в хэш и удаляет его из localStorage */
export async function migrateLegacyPin(): Promise<string | null> {
  try {
    const legacy = localStorage.getItem(LEGACY_PIN_KEY);
    if (!legacy) return readPinHash();
    const hash = await hashPin(legacy);
    localStorage.setItem(PIN_HASH_KEY, hash);
    localStorage.removeItem(LEGACY_PIN_KEY);
    return hash;
  } catch {
    return readPinHash();
  }
}

export interface PinAttemptState {
  fails: number;
  lockedUntil: number;
}

export function readAttemptState(): PinAttemptState {
  try {
    const raw = localStorage.getItem(ATTEMPTS_KEY);
    if (!raw) return { fails: 0, lockedUntil: 0 };
    const parsed = JSON.parse(raw) as Partial<PinAttemptState>;
    return {
      fails: Number(parsed.fails) || 0,
      lockedUntil: Number(parsed.lockedUntil) || 0,
    };
  } catch {
    return { fails: 0, lockedUntil: 0 };
  }
}

export function writeAttemptState(state: PinAttemptState) {
  try {
    localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function resetAttemptState() {
  try {
    localStorage.removeItem(ATTEMPTS_KEY);
  } catch {
    // ignore
  }
}
