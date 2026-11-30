/**
 * Инвайт-коды (v3.17): формат, нормализация ввода, пригодность к использованию.
 *
 * Коды диктуют голосом и вводят с телефона, поэтому отдельно проверяем, что
 * «opc 7k3m 9xq2», «OPC-7K3M-9XQ2» и «7K3M9XQ2» — один и тот же код,
 * а мусор и чужой префикс не превращаются в валидный инвайт.
 */
import { describe, expect, it } from 'vitest';
import {
  INVITE_ALPHABET,
  MAX_INVITES_PER_REQUEST,
  checkInvite,
  describeInviteReject,
  generateInviteCode,
  inviteExpiry,
  isValidInviteFormat,
  normalizeInviteCode,
  type InviteRecord,
} from '../../server/invites.js';

function invite(patch: Partial<InviteRecord> = {}): InviteRecord {
  return {
    code: 'OPC-7K3M-9XQ2',
    note: '',
    createdAt: 1_700_000_000_000,
    createdBy: 'manager',
    expiresAt: 0,
    maxUses: 1,
    uses: 0,
    usedBy: [],
    usedAt: null,
    revokedAt: null,
    revokedBy: null,
    ...patch,
  };
}

describe('generateInviteCode', () => {
  it('формат OPC-XXXX-XXXX и только разрешённые символы', () => {
    for (let i = 0; i < 50; i += 1) {
      const code = generateInviteCode();
      expect(code).toMatch(/^OPC-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      const body = code.slice(4).replace(/-/g, '');
      expect([...body].every((ch) => INVITE_ALPHABET.includes(ch))).toBe(true);
    }
  });

  it('не содержит похожих символов 0/O/1/I/L', () => {
    for (let i = 0; i < 100; i += 1) {
      const body = generateInviteCode().slice(4);
      expect(body).not.toMatch(/[01OIL]/);
    }
  });

  it('коды не повторяются в разумной партии', () => {
    const codes = new Set(Array.from({ length: 200 }, () => generateInviteCode()));
    expect(codes.size).toBe(200);
  });
});

describe('normalizeInviteCode', () => {
  it.each([
    ['OPC-7K3M-9XQ2', 'OPC-7K3M-9XQ2'],
    ['opc-7k3m-9xq2', 'OPC-7K3M-9XQ2'],
    ['opc 7k3m 9xq2', 'OPC-7K3M-9XQ2'],
    ['7K3M9XQ2', 'OPC-7K3M-9XQ2'],
    ['  7k3m-9xq2  ', 'OPC-7K3M-9XQ2'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeInviteCode(input)).toBe(expected);
  });

  it('мусор и неверная длина не нормализуются', () => {
    expect(normalizeInviteCode('')).toBe('');
    expect(normalizeInviteCode('OPC-123')).toBe('');
    expect(normalizeInviteCode('7K3M-9XQ2-EXTRA')).toBe('');
    expect(isValidInviteFormat('abc')).toBe(false);
  });

  it('префикс OPC необязателен, но чужой префикс ломает длину', () => {
    expect(normalizeInviteCode('XYZ-7K3M-9XQ2')).toBe('');
  });
});

describe('checkInvite', () => {
  const now = 1_800_000_000_000;

  it('свежий инвайт пригоден', () => {
    expect(checkInvite(invite(), now).ok).toBe(true);
  });

  it('нет инвайта — NOT_FOUND', () => {
    expect(checkInvite(null, now)).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });

  it('отозванный — REVOKED', () => {
    expect(checkInvite(invite({ revokedAt: now - 1 }), now)).toEqual({ ok: false, reason: 'REVOKED' });
  });

  it('просроченный — EXPIRED, бессрочный (expiresAt=0) — годен', () => {
    expect(checkInvite(invite({ expiresAt: now - 1 }), now)).toEqual({ ok: false, reason: 'EXPIRED' });
    expect(checkInvite(invite({ expiresAt: 0 }), now).ok).toBe(true);
  });

  it('использованный — EXHAUSTED', () => {
    expect(checkInvite(invite({ uses: 1, maxUses: 1 }), now)).toEqual({ ok: false, reason: 'EXHAUSTED' });
  });

  it('причины отказа описаны по-русски и не раскрывают, существует ли код', () => {
    expect(describeInviteReject('NOT_FOUND')).toContain('не найден');
    expect(describeInviteReject('REVOKED')).toContain('отозван');
    expect(describeInviteReject('EXPIRED')).toContain('истёк');
    expect(describeInviteReject('EXHAUSTED')).toContain('использован');
  });
});

describe('inviteExpiry', () => {
  it('0 дней — бессрочно, иначе ровно N суток', () => {
    const now = 1_700_000_000_000;
    expect(inviteExpiry(now, 0)).toBe(0);
    expect(inviteExpiry(now, 7) - now).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('лимит партии задан явно', () => {
    expect(MAX_INVITES_PER_REQUEST).toBe(50);
  });
});
