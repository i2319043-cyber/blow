/**
 * Связка ключей подписи сессий (v3.23).
 *
 * Смена `SESSION_SECRET` не должна выкидывать пользователей: старый ключ
 * остаётся в `SESSION_SECRET_PREVIOUS` и проверяет уже выданные токены, пока
 * живёт их TTL. Тесты — на настоящих HMAC-токенах, без сети.
 */
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  configureSessionSecret,
  issueSessionToken,
  sessionKid,
  sessionKeyring,
  sessionSecretsFromEnv,
  verifySessionToken,
} from '../../server/session.js';

const OLD = 'old-secret-0123456789abcdef0123456789abcdef';
const NEW = 'new-secret-fedcba9876543210fedcba9876543210';

beforeEach(() => {
  configureSessionSecret(NEW);
});

describe('kid', () => {
  it('детерминирован, короткий и не раскрывает секрет', () => {
    expect(sessionKid(OLD)).toBe(sessionKid(OLD));
    expect(sessionKid(OLD)).not.toBe(sessionKid(NEW));
    expect(sessionKid(OLD)).toMatch(/^[0-9a-f]{8}$/);
    expect(sessionKid(OLD)).not.toContain(OLD.slice(0, 8));
  });

  it('попадает в payload и в health-связку', () => {
    const { token, payload } = issueSessionToken('usr-1', 'USER');
    expect(payload.kid).toBe(sessionKid(NEW));
    expect(token.split('.')).toHaveLength(2);
    expect(sessionKeyring()).toEqual({ kid: sessionKid(NEW), previousKids: [] });
  });
});

describe('ротация', () => {
  it('токен, подписанный старым ключом, принимается, пока он в previous', () => {
    configureSessionSecret(OLD);
    const { token } = issueSessionToken('usr-1', 'USER');

    // «Перезапуск» с новым секретом и старым в связке
    configureSessionSecret(NEW, [OLD]);
    const result = verifySessionToken(token);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.payload.sub).toBe('usr-1');
    expect(sessionKeyring()).toEqual({ kid: sessionKid(NEW), previousKids: [sessionKid(OLD)] });
  });

  it('без previous старый токен отвергается с UNKNOWN_KID', () => {
    configureSessionSecret(OLD);
    const { token } = issueSessionToken('usr-1', 'USER');
    configureSessionSecret(NEW);

    const result = verifySessionToken(token);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('UNKNOWN_KID');
  });

  it('новые токены подписываются текущим ключом, даже если есть previous', () => {
    configureSessionSecret(NEW, [OLD]);
    const { payload } = issueSessionToken('usr-2', 'USER');
    expect(payload.kid).toBe(sessionKid(NEW));
  });

  it('чужой kid не подбирается перебором связки', () => {
    configureSessionSecret(NEW, [OLD]);
    const forged = issueSessionToken('usr-1', 'MANAGER', { mfa: true });
    // Меняем kid на несуществующий, подпись остаётся от нового ключа
    const body = Buffer.from(
      JSON.stringify({ ...forged.payload, kid: 'deadbeef' }),
      'utf-8',
    ).toString('base64url');
    const result = verifySessionToken(`${body}.${forged.token.split('.')[1]}`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('UNKNOWN_KID');
  });

  it('подмена подписи даёт BAD_SIGNATURE, а не падение', () => {
    const { token } = issueSessionToken('usr-1', 'USER');
    const [body] = token.split('.');
    const result = verifySessionToken(`${body}.${'0'.repeat(64)}`);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('BAD_SIGNATURE');
  });
});

describe('совместимость и парсинг env', () => {
  it('токен без kid (выданный до v3.23) проверяется любым ключом связки', () => {
    // Собираем токен так, как его делал код до v3.23: payload без kid,
    // подпись — HMAC старого секрета.
    const payload = { sub: 'usr-legacy', role: 'USER', iat: Date.now(), exp: Date.now() + 60_000 };
    const body = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const sig = crypto.createHmac('sha256', OLD).update(body).digest('hex');

    configureSessionSecret(NEW, [OLD]);
    const result = verifySessionToken(`${body}.${sig}`);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.payload.sub).toBe('usr-legacy');
  });

  it('SESSION_SECRET_PREVIOUS разбирается через запятую и пробелы', () => {
    expect(sessionSecretsFromEnv(undefined)).toEqual([]);
    expect(sessionSecretsFromEnv('  ')).toEqual([]);
    expect(sessionSecretsFromEnv('a,b;c  d')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('дубли и пустые значения в связке отбрасываются', () => {
    configureSessionSecret(NEW, [NEW, '', '  ', OLD]);
    expect(sessionKeyring().previousKids).toEqual([sessionKid(OLD)]);
  });
});
