/**
 * Учётные записи по инвайту (v3.17).
 *
 * Главный сценарий: руководитель выдаёт инвайт → пользователь регистрируется
 * с логином и паролем → входит с другого «устройства» → скачивает данные →
 * удаляет аккаунт. Плюс проверки, что инвайт одноразовый и что вход по
 * контакту (старый способ, с подменой личности) в проде закрыт.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, generateTotp, generateTotpSecret } from '../../server/totp.js';
import { makeApi, startQaServer, type QaServer } from './harness.js';

const PASSWORD = 'баллы-и-прогнозы-2026';

let server: QaServer;
let call: ReturnType<typeof makeApi>;

beforeAll(async () => {
  // В файле много входов и регистраций: дефолтные лимиты (10/5 мин на auth,
  // 5/5 мин на manager-auth) рассчитаны на живого пользователя, не на тесты.
  server = await startQaServer({
    env: {
      RATE_LIMIT_AUTH_MAX: '200',
      RATE_LIMIT_MANAGER_AUTH_MAX: '200',
      RATE_LIMIT_EXPORT_MAX: '200',
    },
  });
  call = makeApi(server.base);
}, 60_000);

afterAll(async () => {
  await server?.stop();
});

async function managerToken(): Promise<string> {
  const res = await fetch(`${server.base}/api/v1/auth/manager-session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ managerCode: 'QA-MANAGER' }),
  });
  expect(res.status).toBe(200);
  return (await res.json()).sessionToken as string;
}

async function issueInvite(token: string, count = 1): Promise<string[]> {
  const res = await fetch(`${server.base}/api/v1/manager/invites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ count, note: 'учебная группа QA', days: 7 }),
  });
  expect(res.status).toBe(201);
  const body = await res.json();
  return body.invites.map((i: { code: string }) => i.code);
}

function registerBody(code: string, login: string, password = PASSWORD) {
  return {
    inviteCode: code,
    login,
    password,
    displayName: 'Тестовый участник',
    consent152Fz: true,
    acceptEduMode: true,
  };
}

describe('инвайты и регистрация', () => {
  it('руководитель выдаёт инвайты, они видны в списке', async () => {
    const token = await managerToken();
    const codes = await issueInvite(token, 3);
    expect(codes).toHaveLength(3);
    const list = await fetch(`${server.base}/api/v1/manager/invites`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await list.json();
    for (const code of codes) {
      expect(body.invites.some((i: { code: string }) => i.code === code)).toBe(true);
    }
  });

  it('без токена руководителя инвайты не выдаются', async () => {
    const res = await fetch(`${server.base}/api/v1/manager/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count: 1 }),
    });
    expect(res.status).toBe(403);
  });

  it('мусорный инвайт не пускает', async () => {
    const res = await call('/api/v1/auth/register', { body: registerBody('OPC-ZZZZ-ZZZZ', 'nobody') });
    expect(res.status).toBe(403);
    expect(res.data.error).toMatch(/^INVITE_/);
  });

  it('инвайт можно ввести в свободной форме (без дефисов)', async () => {
    const token = await managerToken();
    const [code] = await issueInvite(token);
    const loose = code.replace(/-/g, '').toLowerCase();
    const res = await call('/api/v1/auth/register', { body: registerBody(loose, 'looseuser') });
    expect(res.status).toBe(201);
  });

  it('повторное использование того же инвайта отклоняется', async () => {
    const token = await managerToken();
    const [code] = await issueInvite(token);
    expect((await call('/api/v1/auth/register', { body: registerBody(code, 'firstuser') })).status).toBe(201);
    const second = await call('/api/v1/auth/register', { body: registerBody(code, 'seconduser') });
    expect(second.status).toBe(403);
    expect(second.data.error).toBe('INVITE_EXHAUSTED');
  });

  it('занятый логин отклоняется', async () => {
    const token = await managerToken();
    const [a, b] = await issueInvite(token, 2);
    expect((await call('/api/v1/auth/register', { body: registerBody(a, 'duplogin') })).status).toBe(201);
    const res = await call('/api/v1/auth/register', { body: registerBody(b, 'duplogin') });
    expect(res.status).toBe(409);
    expect(res.data.error).toBe('LOGIN_TAKEN');
  });

  it('слабый пароль и отсутствие согласия не принимаются', async () => {
    const token = await managerToken();
    const [code] = await issueInvite(token);
    const weak = await call('/api/v1/auth/register', { body: {
      ...registerBody(code, 'weakuser'),
      password: '123',
    } });
    expect(weak.status).toBe(400);
    const noConsent = await call('/api/v1/auth/register', { body: {
      ...registerBody(code, 'noconsent'),
      consent152Fz: false,
    } });
    expect(noConsent.status).toBe(400);
  });

  it('новый участник получает баланс для первого прогноза, а успешный вход обновляет отметку активности', async () => {
    const token = await managerToken();
    const [code] = await issueInvite(token);
    const loginName = `first-run-${Date.now()}`;
    const registered = await call<{
      user: { id: string };
      balance: number;
      sessionToken: string;
    }>('/api/v1/auth/register', { body: registerBody(code, loginName) });
    expect(registered.status).toBe(201);
    expect(registered.data.balance).toBe(10_000);

    const listBefore = await call<{ users: Array<{ id: string; lastSeenAt: number | null }> }>(
      '/api/v1/manager/users',
      { token },
    );
    const before = listBefore.data.users.find((item) => item.id === registered.data.user.id)?.lastSeenAt;
    expect(before).toEqual(expect.any(Number));

    await new Promise((resolve) => setTimeout(resolve, 5));
    const login = await call<{ balance: number }>('/api/v1/auth/login', {
      body: { login: loginName, password: PASSWORD },
    });
    expect(login.status).toBe(200);
    expect(login.data.balance).toBe(10_000);

    const listAfter = await call<{ users: Array<{ id: string; lastSeenAt: number | null }> }>(
      '/api/v1/manager/users',
      { token },
    );
    const after = listAfter.data.users.find((item) => item.id === registered.data.user.id)?.lastSeenAt;
    expect(after).toBeGreaterThan(before!);

    const ledger = await call<{ entries: Array<{ opType: string; delta: number }> }>('/api/v1/account/ledger', {
      token: registered.data.sessionToken,
    });
    expect(ledger.status).toBe(200);
    expect(ledger.data.entries).toContainEqual(expect.objectContaining({ opType: 'INITIAL_GRANT', delta: 10_000 }));
  });

  it('в ответе регистрации нет хеша пароля', async () => {
    const token = await managerToken();
    const [code] = await issueInvite(token);
    const res = await call('/api/v1/auth/register', { body: registerBody(code, 'hashcheck') });
    const body = res.data;
    expect(body.user.passwordHash).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('scrypt$');
  });
});

describe('вход, выгрузка и удаление', () => {
  it('вход по логину и паролю возвращает токены; неверный пароль — 401', async () => {
    const token = await managerToken();
    const [code] = await issueInvite(token);
    await call('/api/v1/auth/register', { body: registerBody(code, 'loginuser') });

    const ok = await call('/api/v1/auth/login', { body: { login: 'LoginUser', password: PASSWORD } });
    expect(ok.status).toBe(200);
    expect(ok.data.sessionToken).toBeTruthy();
    expect(ok.data.refreshToken).toBeTruthy();

    const bad = await call('/api/v1/auth/login', { body: { login: 'loginuser', password: 'неверный-пароль' } });
    expect(bad.status).toBe(401);
    expect(bad.data.error).toBe('INVALID_CREDENTIALS');

    const unknown = await call('/api/v1/auth/login', { body: { login: 'неттакого', password: PASSWORD } });
    expect(unknown.status).toBe(401);
  });

  it('заблокированный пользователь не входит (причина в ответе)', async () => {
    const mgr = await managerToken();
    const [code] = await issueInvite(mgr);
    const reg = await call('/api/v1/auth/register', { body: registerBody(code, 'blockeduser') });
    const { user } = reg.data;

    const block = await fetch(`${server.base}/api/v1/manager/users/${user.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mgr}` },
      body: JSON.stringify({ status: 'BLOCKED', reason: 'Проверка блокировки' }),
    });
    expect(block.status).toBe(200);

    const res = await call('/api/v1/auth/login', { body: { login: 'blockeduser', password: PASSWORD } });
    expect(res.status).toBe(403);
    expect(res.data.error).toBe('ACCOUNT_BLOCKED');
    expect(res.data.message).toContain('Проверка блокировки');
  });

  it('выгрузка данных содержит прогнозы, ledger и сессии', async () => {
    const mgr = await managerToken();
    const [code] = await issueInvite(mgr);
    const reg = await call('/api/v1/auth/register', { body: registerBody(code, 'exportuser') });
    const { sessionToken } = reg.data;

    const res = await fetch(`${server.base}/api/v1/account/export.json`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    const dump = await res.json();
    expect(dump.user.login).toBe('exportuser');
    expect(Array.isArray(dump.forecasts)).toBe(true);
    expect(Array.isArray(dump.ledger)).toBe(true);
    expect(Array.isArray(dump.sessions)).toBe(true);
    expect(dump.user.passwordHash).toBeUndefined();
  });

  it('удаление требует пароль и слово-подтверждение', async () => {
    const mgr = await managerToken();
    const [code] = await issueInvite(mgr);
    const reg = await call('/api/v1/auth/register', { body: registerBody(code, 'deleteuser') });
    const { sessionToken, refreshToken } = reg.data;
    const auth = { Authorization: `Bearer ${sessionToken}` };

    const wrongWord = await fetch(`${server.base}/api/v1/account/delete`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD, confirm: 'удалить' }),
    });
    expect(wrongWord.status).toBe(400);

    const wrongPass = await fetch(`${server.base}/api/v1/account/delete`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'не тот', confirm: 'УДАЛИТЬ' }),
    });
    expect(wrongPass.status).toBe(401);

    const okDelete = await fetch(`${server.base}/api/v1/account/delete`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD, confirm: 'УДАЛИТЬ' }),
    });
    expect(okDelete.status).toBe(200);
    expect((await okDelete.json()).deleted).toBe(true);

    // После удаления вход закрыт, а старый refresh отозван.
    // Логин обезличивается, поэтому ответ — обычный 401: по нему нельзя
    // узнать, существовал ли такой логин раньше (приватность важнее подсказки).
    const login = await call('/api/v1/auth/login', { body: { login: 'deleteuser', password: PASSWORD } });
    expect(login.status).toBe(401);
    expect(login.data.error).toBe('INVALID_CREDENTIALS');

    const refresh = await call('/api/v1/auth/refresh', { body: { refreshToken } });
    expect(refresh.status).toBeGreaterThanOrEqual(400);
  });

  it('клиентская телеметрия принимает отчёт без авторизации', async () => {
    const res = await call('/api/v1/client-errors', { body: {
      message: 'error: тестовый сбой рендера',
      stack: 'at App.tsx:1',
      url: 'https://opciya.example.com/chart',
    } });
    expect(res.status).toBe(202);
    expect(res.data.ok).toBe(true);
  });
});

describe('прод-режим: вход по контакту закрыт', () => {
  const PROD_PASSWORD = 'стенд-руководителя-2026';
  const PROD_TOTP = generateTotpSecret();
  let prod: QaServer;

  beforeAll(async () => {
    prod = await startQaServer({
      env: {
        NODE_ENV: 'production',
        SERVE_STATIC: '0',
        SESSION_SECRET: 'a'.repeat(48),
        MANAGER_LOGIN: 'boss',
        MANAGER_PASSWORD_HASH: hashPassword(PROD_PASSWORD),
        MANAGER_TOTP_SECRET: PROD_TOTP,
        ALLOWED_ORIGINS: 'https://opciya.example.com',
      },
    });
  }, 60_000);

  afterAll(async () => {
    await prod?.stop();
  });

  it('старый /auth/session отвечает 410 AUTH_DEPRECATED', async () => {
    const res = await fetch(`${prod.base}/api/v1/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Кто-то',
        contact: 'victim@example.com',
        consent152Fz: true,
        acceptEduMode: true,
      }),
    });
    expect(res.status).toBe(410);
    expect((await res.json()).error).toBe('AUTH_DEPRECATED');
  });

  it('пользовательские маршруты без токена — 401, демо-аккаунтом стать нельзя', async () => {
    const active = await fetch(`${prod.base}/api/v1/forecasts/active`);
    expect(active.status).toBe(401);
    expect((await active.json()).error).toBe('AUTH_REQUIRED');

    const me = await fetch(`${prod.base}/api/v1/account/me`);
    expect(me.status).toBe(401);
  });

  it('руководитель входит по паролю и TOTP и выдаёт инвайт', async () => {
    const login = await fetch(`${prod.base}/api/v1/auth/manager-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        login: 'boss',
        password: PROD_PASSWORD,
        totp: generateTotp(PROD_TOTP, Date.now()),
      }),
    });
    expect(login.status).toBe(200);
    const { sessionToken } = await login.json();

    const invite = await fetch(`${prod.base}/api/v1/manager/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify({ count: 1, days: 0 }),
    });
    expect(invite.status).toBe(201);
    const code = (await invite.json()).invites[0].code;

    const reg = await fetch(`${prod.base}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(registerBody(code, 'produser')),
    });
    expect(reg.status).toBe(201);
    const { sessionToken: userToken } = await reg.json();

    const active = await fetch(`${prod.base}/api/v1/forecasts/active`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    expect(active.status).toBe(200);
  });
});
