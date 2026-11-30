/**
 * Готовность к хостингу (v3.16): readiness, версия, вход руководителя.
 *
 * Отдельный файл, потому что сценарий другой: сервер поднимается с реальными
 * учётными данными руководителя (как на VPS), а проверяем ровно то, на что
 * смотрит хостинг и мониторинг: /ready, /version, /health.managerAuth и вход
 * по паролю+TOTP вместо демо-кода.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateTotp, generateTotpSecret, hashPassword } from '../../server/totp.js';
import { startQaServer, type QaServer } from './harness.js';

const PASSWORD = 'стенд-руководителя-2026';
const TOTP_SECRET = generateTotpSecret();

let server: QaServer;

beforeAll(async () => {
  server = await startQaServer({
    env: {
      MANAGER_LOGIN: 'boss',
      MANAGER_PASSWORD_HASH: hashPassword(PASSWORD),
      MANAGER_TOTP_SECRET: TOTP_SECRET,
      // Демо-код намеренно задан: при наличии учётных данных он не должен работать
      MANAGER_DEMO_CODE: 'QA-MANAGER',
      LOG_FORMAT: 'json',
      // В файле 6 входов руководителя: дефолтные 5/5 мин сработали бы как 429
      // (лимит проверяется отдельно в QA-14, здесь он не является предметом теста).
      RATE_LIMIT_MANAGER_AUTH_MAX: '50',
    },
  });
}, 60_000);

afterAll(async () => {
  await server?.stop();
});

async function managerLogin(body: Record<string, string>) {
  return fetch(`${server.base}/api/v1/auth/manager-session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('readiness и версия', () => {
  it('/api/v1/ready отвечает 200 и показывает состояние хранилища', async () => {
    const res = await fetch(`${server.base}/api/v1/ready`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ready).toBe(true);
    expect(body.checks.storage).toBe('ok');
    expect(body.version).toBeTruthy();
  });

  it('/api/v1/version отдаёт версию и коммит', async () => {
    const res = await fetch(`${server.base}/api/v1/version`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(body.node).toMatch(/^v\d+/);
  });

  it('/health сообщает реальный режим входа руководителя', async () => {
    const res = await fetch(`${server.base}/api/v1/health`);
    const body = await res.json();
    expect(body.managerAuth).toBe('credentials');
    expect(body.version).toBeTruthy();
    expect(typeof body.uptimeSec).toBe('number');
  });

  it('в ответах есть X-Request-Id (сквозная трассировка в логах)', async () => {
    const res = await fetch(`${server.base}/api/v1/health`);
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });
});

describe('вход руководителя по логину, паролю и TOTP', () => {
  it('верные данные дают токен MANAGER с mfa', async () => {
    const res = await managerLogin({
      login: 'boss',
      password: PASSWORD,
      totp: generateTotp(TOTP_SECRET, Date.now()),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.role).toBe('MANAGER');
    expect(body.sessionToken).toBeTruthy();
  });

  it('без кода — 401 MANAGER_TOTP_REQUIRED', async () => {
    const res = await managerLogin({ login: 'boss', password: PASSWORD });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('MANAGER_TOTP_REQUIRED');
  });

  it('неверный код — 401 MANAGER_TOTP_INVALID', async () => {
    const res = await managerLogin({ login: 'boss', password: PASSWORD, totp: '000000' });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('MANAGER_TOTP_INVALID');
  });

  it('неверный пароль — 401 без подсказок про TOTP', async () => {
    const res = await managerLogin({ login: 'boss', password: 'не тот пароль' });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('MANAGER_CODE_INVALID');
  });

  it('демо-код при заданных учётных данных не работает', async () => {
    const res = await managerLogin({ managerCode: 'QA-MANAGER' });
    expect(res.status).toBe(401);
  });

  it('токен открывает Manager API', async () => {
    const login = await managerLogin({
      login: 'boss',
      password: PASSWORD,
      totp: generateTotp(TOTP_SECRET, Date.now()),
    });
    const { sessionToken } = await login.json();
    const res = await fetch(`${server.base}/api/v1/manager/chats`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(res.status).toBe(200);
  });
});
