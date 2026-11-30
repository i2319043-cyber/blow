/**
 * Вход руководителя (Приложение №2) на реальном хостинге.
 *
 * Проверяем главное свойство: пароль без TOTP не пускает, TOTP без пароля —
 * тоже, а демо-код в проде не работает без явного ALLOW_DEMO_MANAGER.
 */
import { describe, expect, it } from 'vitest';
import { readDemoManagerCode, readManagerCredentials, verifyManagerLogin } from '../../server/managerAuth.js';
import { generateTotp, generateTotpSecret, hashPassword } from '../../server/totp.js';

const PASSWORD = 'стенд-руководителя-2026';
const NOW = 1_700_000_000_000;

function creds(secret: string | null = null) {
  return { login: 'Boss', passwordHash: hashPassword(PASSWORD), totpSecret: secret };
}

describe('readManagerCredentials', () => {
  it('читает логин, хеш и секрет TOTP', () => {
    const parsed = readManagerCredentials({
      MANAGER_LOGIN: ' boss ',
      MANAGER_PASSWORD_HASH: ' scrypt$aa$bb ',
      MANAGER_TOTP_SECRET: ' GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ ',
    });
    expect(parsed).toEqual({
      login: 'boss',
      passwordHash: 'scrypt$aa$bb',
      totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    });
  });

  it('без логина или хеша возвращает null', () => {
    expect(readManagerCredentials({ MANAGER_LOGIN: 'boss' })).toBeNull();
    expect(readManagerCredentials({})).toBeNull();
  });
});

describe('readDemoManagerCode', () => {
  it('в разработке работает, в проде — только по явному разрешению', () => {
    expect(readDemoManagerCode({ MANAGER_DEMO_CODE: 'QA-MANAGER' })).toBe('QA-MANAGER');
    expect(readDemoManagerCode({ NODE_ENV: 'production' })).toBeNull();
    expect(readDemoManagerCode({ NODE_ENV: 'production', ALLOW_DEMO_MANAGER: '1' })).toBe('DEMO-MANAGER');
  });
});

describe('verifyManagerLogin', () => {
  it('логин без учёта регистра + пароль → ok', () => {
    expect(verifyManagerLogin({ login: 'boss', password: PASSWORD }, creds(), NOW)).toBe('ok');
  });

  it('неверный пароль или логин → invalid', () => {
    expect(verifyManagerLogin({ login: 'boss', password: 'не тот' }, creds(), NOW)).toBe('invalid');
    expect(verifyManagerLogin({ login: 'кто-то', password: PASSWORD }, creds(), NOW)).toBe('invalid');
  });

  it('с TOTP: без кода — totp_required, с неверным — totp_invalid', () => {
    const secret = generateTotpSecret();
    const credentials = creds(secret);
    expect(verifyManagerLogin({ login: 'boss', password: PASSWORD }, credentials, NOW)).toBe('totp_required');
    expect(
      verifyManagerLogin({ login: 'boss', password: PASSWORD, totp: '000000' }, credentials, NOW),
    ).toBe('totp_invalid');
  });

  it('с TOTP: верный код (в том числе прошлого шага) → ok', () => {
    const secret = generateTotpSecret();
    const credentials = creds(secret);
    expect(
      verifyManagerLogin(
        { login: 'boss', password: PASSWORD, totp: generateTotp(secret, NOW) },
        credentials,
        NOW,
      ),
    ).toBe('ok');
    expect(
      verifyManagerLogin(
        { login: 'boss', password: PASSWORD, totp: generateTotp(secret, NOW - 30_000) },
        credentials,
        NOW,
      ),
    ).toBe('ok');
  });

  it('неверный пароль не даёт подсказки про TOTP', () => {
    const secret = generateTotpSecret();
    expect(
      verifyManagerLogin({ login: 'boss', password: 'не тот', totp: '000000' }, creds(secret), NOW),
    ).toBe('invalid');
  });
});
