/**
 * TOTP и пароль руководителя (v3.16).
 *
 * Векторы — из RFC 6238 (приложение B): секрет ASCII «12345678901234567890»
 * в base32. Проверяем и код целиком, и окно ±1 шаг: в реальной жизни часы
 * телефона и сервера редко идут секунда в секунду.
 */
import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  fingerprint,
  generateTotp,
  generateTotpSecret,
  hashPassword,
  totpUri,
  verifyPassword,
  verifyTotp,
} from '../../server/totp.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32("12345678901234567890")
const RFC_SECRET_ASCII = '12345678901234567890';

describe('base32', () => {
  it('кодирует и декодирует без потерь', () => {
    const bytes = Buffer.from('Opciya manager TOTP secret', 'utf-8');
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
  });

  it('декодирует секрет RFC 6238 в ASCII пароль', () => {
    expect(base32Decode(RFC_SECRET).toString('utf-8')).toBe(RFC_SECRET_ASCII);
  });

  it('отвергает посторонние символы', () => {
    expect(() => base32Decode('НЕ-BASE32!')).toThrow('BASE32_INVALID');
  });
});

describe('generateTotp по векторам RFC 6238', () => {
  const vectors: Array<[number, string]> = [
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
    [20_000_000_000, '353130'],
  ];

  for (const [seconds, expected] of vectors) {
    it(`T=${seconds} → ${expected}`, () => {
      expect(generateTotp(RFC_SECRET, seconds * 1000)).toBe(expected);
    });
  }

  it('код меняется каждые 30 секунд и повторяется внутри шага', () => {
    // Начало шага 30 с: 1 700 000 010 000 мс делится на 30 000 без остатка
    const at = 1_700_000_010_000;
    const inStep = generateTotp(RFC_SECRET, at);
    expect(generateTotp(RFC_SECRET, at + 29_000)).toBe(inStep);
    expect(generateTotp(RFC_SECRET, at + 31_000)).not.toBe(inStep);
  });
});

describe('verifyTotp', () => {
  const secret = generateTotpSecret();
  const now = 1_700_000_000_000;

  it('принимает текущий код', () => {
    expect(verifyTotp(secret, generateTotp(secret, now), now)).toBe(true);
  });

  it('принимает код соседнего шага (расхождение часов до 30 с)', () => {
    expect(verifyTotp(secret, generateTotp(secret, now - 30_000), now)).toBe(true);
    expect(verifyTotp(secret, generateTotp(secret, now + 30_000), now)).toBe(true);
  });

  it('не принимает код двух шагов назад и мусор', () => {
    expect(verifyTotp(secret, generateTotp(secret, now - 90_000), now)).toBe(false);
    expect(verifyTotp(secret, '12345', now)).toBe(false);
    expect(verifyTotp(secret, 'abcdef', now)).toBe(false);
  });

  it('секрет из 32 символов base32 и otpauth-ссылка', () => {
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = totpUri(secret, 'boss@opciya');
    expect(uri.startsWith('otpauth://totp/')).toBe(true);
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain('period=30');
  });
});

describe('пароль руководителя', () => {
  it('хеш проверяется, но не содержит пароля', () => {
    const hash = hashPassword('правильный-пароль-2026');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(hash).not.toContain('правильный');
    expect(verifyPassword('правильный-пароль-2026', hash)).toBe(true);
  });

  it('неверный пароль и битый хеш отвергаются', () => {
    const hash = hashPassword('правильный-пароль-2026');
    expect(verifyPassword('неверный-пароль', hash)).toBe(false);
    expect(verifyPassword('правильный-пароль-2026', 'md5$abc')).toBe(false);
    expect(verifyPassword('правильный-пароль-2026', 'scrypt$$')).toBe(false);
  });

  it('два хеша одного пароля различаются (соль)', () => {
    expect(hashPassword('same-password')).not.toBe(hashPassword('same-password'));
  });

  it('отпечаток короткий и не раскрывает секрет', () => {
    const secret = generateTotpSecret();
    const print = fingerprint(secret);
    expect(print).toHaveLength(12);
    expect(print).not.toContain(secret);
  });
});
