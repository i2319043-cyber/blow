/**
 * Refresh-токены с ротацией и обнаружением повторного использования (Этап 4).
 *
 * Access-токен (session.ts) остаётся stateless HMAC-подписью и живёт недолго.
 * Refresh-токен — случайные 32 байта, которых нет в подписи: сервер хранит
 * только SHA-256 от него, поэтому утечка базы не даёт готовых токенов.
 *
 * Правила:
 *  • каждый refresh одноразовый: при обмене старый помечается `usedAt` и
 *    выдаётся новый из той же семьи (`familyId`);
 *  • если одноразовый токен пришёл повторно — это либо кража, либо повтор
 *    запроса: вся семья отзывается (`revokedAt`), клиент обязан войти заново;
 *  • токены живут 30 дней (пользователь) / 8 часов (руководитель, 2FA) — по
 *    ТЗ п.3 руководитель не остаётся в системе надолго;
 *  • на пользователя хранится не больше MAX_PER_USER активных записей.
 *
 * Модуль намеренно чистый: принимает массив записей и возвращает новый —
 * сохранение остаётся за store.
 */
import crypto from 'node:crypto';

export type RefreshRole = 'USER' | 'MANAGER';

export interface RefreshRecord {
  /** SHA-256 от токена (hex) — сам токен нигде не хранится. */
  id: string;
  userId: string;
  role: RefreshRole;
  /** Подтверждена ли вторая ступень на момент выдачи. */
  mfa: boolean;
  /** Идентификатор цепочки ротаций. */
  familyId: string;
  issuedAt: number;
  expiresAt: number;
  /** Когда токен был обменян на новую пару. */
  usedAt?: number;
  /** Когда токен (или вся семья) отозван. */
  revokedAt?: number;
}

export const REFRESH_TTL_MS: Record<RefreshRole, number> = {
  USER: 30 * 24 * 60 * 60 * 1000,
  MANAGER: 8 * 60 * 60 * 1000,
};

const MAX_PER_USER = 20;
const MAX_TOTAL = 2000;

export function hashRefreshToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf-8').digest('hex');
}

function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function prune(records: RefreshRecord[], now: number): RefreshRecord[] {
  const alive = records.filter((r) => r.expiresAt > now || r.usedAt || r.revokedAt);
  // Отзываем «хвосты» старых семей, чтобы база не росла бесконечно.
  const byUser = new Map<string, RefreshRecord[]>();
  for (const r of alive) {
    const list = byUser.get(r.userId) ?? [];
    list.push(r);
    byUser.set(r.userId, list);
  }
  const kept: RefreshRecord[] = [];
  for (const list of byUser.values()) {
    list.sort((a, b) => b.issuedAt - a.issuedAt);
    const active = list.filter((r) => !r.usedAt && !r.revokedAt && r.expiresAt > now);
    const rest = list.filter((r) => !active.includes(r));
    kept.push(...active.slice(0, MAX_PER_USER), ...rest.slice(0, MAX_PER_USER * 2));
  }
  kept.sort((a, b) => b.issuedAt - a.issuedAt);
  return kept.slice(0, MAX_TOTAL);
}

export interface IssuedRefresh {
  token: string;
  record: RefreshRecord;
  records: RefreshRecord[];
}

export function issueRefreshToken(
  params: { userId: string; role: RefreshRole; mfa: boolean; familyId?: string },
  records: RefreshRecord[],
  now = Date.now(),
): IssuedRefresh {
  const token = newToken();
  const record: RefreshRecord = {
    id: hashRefreshToken(token),
    userId: params.userId,
    role: params.role,
    mfa: params.mfa,
    familyId: params.familyId ?? crypto.randomBytes(9).toString('hex'),
    issuedAt: now,
    expiresAt: now + REFRESH_TTL_MS[params.role],
  };
  return { token, record, records: prune([record, ...records], now) };
}

export type RotateFailure = 'INVALID' | 'EXPIRED' | 'REUSE_DETECTED' | 'REVOKED';

export type RotateResult =
  | {
      ok: true;
      token: string;
      record: RefreshRecord;
      records: RefreshRecord[];
      /** Запись, которая была обменяна (для аудита). */
      previous: RefreshRecord;
    }
  | { ok: false; reason: RotateFailure; records: RefreshRecord[] };

export function rotateRefreshToken(
  token: string | undefined | null,
  records: RefreshRecord[],
  now = Date.now(),
): RotateResult {
  if (!token || typeof token !== 'string' || token.length < 20) {
    return { ok: false, reason: 'INVALID', records };
  }
  const id = hashRefreshToken(token);
  const found = records.find((r) => r.id === id);
  if (!found) return { ok: false, reason: 'INVALID', records };

  if (found.revokedAt) {
    return { ok: false, reason: 'REVOKED', records };
  }

  if (found.usedAt) {
    // Повторное использование одноразового токена — компрометация семьи.
    const revoked = records.map((r) =>
      r.familyId === found.familyId && !r.revokedAt ? { ...r, revokedAt: now } : r,
    );
    return { ok: false, reason: 'REUSE_DETECTED', records: revoked };
  }

  if (found.expiresAt <= now) {
    const expired = records.map((r) => (r.id === found.id ? { ...r, revokedAt: now } : r));
    return { ok: false, reason: 'EXPIRED', records: expired };
  }

  const spent = records.map((r) => (r.id === found.id ? { ...r, usedAt: now } : r));
  const issued = issueRefreshToken(
    { userId: found.userId, role: found.role, mfa: found.mfa, familyId: found.familyId },
    spent,
    now,
  );
  return {
    ok: true,
    token: issued.token,
    record: issued.record,
    records: issued.records,
    previous: found,
  };
}

export function revokeRefreshToken(
  token: string | undefined | null,
  records: RefreshRecord[],
  now = Date.now(),
): { revoked: boolean; records: RefreshRecord[] } {
  if (!token || typeof token !== 'string') return { revoked: false, records };
  const id = hashRefreshToken(token);
  let revoked = false;
  const next = records.map((r) => {
    if (r.id !== id || r.revokedAt) return r;
    revoked = true;
    return { ...r, revokedAt: now };
  });
  return { revoked, records: next };
}

/** Отзыв всех refresh-токенов пользователя (выход со всех устройств). */
export function revokeAllForUser(
  userId: string,
  records: RefreshRecord[],
  now = Date.now(),
): { revoked: number; records: RefreshRecord[] } {
  let revoked = 0;
  const next = records.map((r) => {
    if (r.userId !== userId || r.revokedAt) return r;
    revoked += 1;
    return { ...r, revokedAt: now };
  });
  return { revoked, records: next };
}

export function countActive(records: RefreshRecord[], now = Date.now()): number {
  return records.filter((r) => !r.revokedAt && !r.usedAt && r.expiresAt > now).length;
}
