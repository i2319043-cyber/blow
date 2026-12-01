/**
 * Web Push через HTTP (v3.19): конфиг, подписка, отписка, тестовая отправка.
 *
 * Сервер в тестах стартует без VAPID-ключей в env, поэтому push включается в
 * «стендовом» режиме с временными ключами — именно этот путь и проверяем.
 * Реальная отправка в FCM не выполняется: тестовое уведомление вызывается
 * только когда подписок нет (ответ NO_SUBSCRIPTIONS), иначе тест зависел бы
 * от доступности fcm.googleapis.com.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApi, managerLogin, startQaServer, type QaServer, type Session } from './harness.js';

let server: QaServer;

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/qa-endpoint-1';
const KEYS = { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };

beforeAll(async () => {
  server = await startQaServer({ env: { RATE_LIMIT_PUSH_MAX: '50' } });
}, 60_000);

afterAll(async () => {
  await server?.stop();
});

describe('Web Push API', () => {
  it('отдаёт публичный ключ и признак стендовых ключей', async () => {
    const api = makeApi(server.base);
    const res = await api<{ enabled: boolean; publicKey: string; ephemeral: boolean; topics: string[] }>(
      '/api/v1/push/config',
    );
    expect(res.status).toBe(200);
    expect(res.data.enabled).toBe(true);
    expect(res.data.publicKey.length).toBeGreaterThan(80);
    expect(res.data.ephemeral).toBe(true);
    expect(res.data.topics).toEqual(['chat', 'security', 'system']);
  }, 30_000);

  it('без подписок тестовое уведомление честно сообщает NO_SUBSCRIPTIONS', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'push-empty@qa.local');
    const res = await api<{ delivery: { skipped?: string }; devices: number }>('/api/v1/push/test', {
      method: 'POST',
      token: session.token,
      body: {},
    });
    expect(res.status).toBe(200);
    expect(res.data.delivery.skipped).toBe('NO_SUBSCRIPTIONS');
    expect(res.data.devices).toBe(0);
  }, 30_000);

  it('отклоняет чужой endpoint (SSRF-фильтр)', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'push-ssrf@qa.local');
    const res = await api<{ error: string }>('/api/v1/push/subscribe', {
      method: 'POST',
      token: session.token,
      body: { endpoint: 'https://169.254.169.254/latest/meta-data', keys: KEYS },
    });
    expect(res.status).toBe(400);
    expect(res.data.error).toBe('INVALID_ENDPOINT');
  }, 30_000);

  it('подписывает, показывает устройство без секретов и отписывает', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'push-flow@qa.local');

    const subscribed = await api<{ subscription: Record<string, unknown> }>('/api/v1/push/subscribe', {
      method: 'POST',
      token: session.token,
      body: { endpoint: ENDPOINT, keys: KEYS, userAgent: 'vitest' },
    });
    expect(subscribed.status).toBe(201);
    expect(subscribed.data.subscription).toMatchObject({
      failCount: 0,
      userAgent: 'vitest',
      topics: { chat: true, security: true, system: true },
    });
    expect(subscribed.data.subscription).not.toHaveProperty('endpoint');
    expect(subscribed.data.subscription).not.toHaveProperty('p256dh');

    const list = await api<{ subscriptions: Array<Record<string, unknown>> }>('/api/v1/push/subscriptions', {
      token: session.token,
    });
    expect(list.status).toBe(200);
    expect(list.data.subscriptions).toHaveLength(1);
    expect(JSON.stringify(list.data)).not.toContain('fcm.googleapis.com');

    const removed = await api<{ removed: boolean }>('/api/v1/push/unsubscribe', {
      method: 'POST',
      token: session.token,
      body: { endpoint: ENDPOINT },
    });
    expect(removed.status).toBe(200);
    expect(removed.data.removed).toBe(true);

    const after = await api<{ subscriptions: unknown[] }>('/api/v1/push/subscriptions', {
      token: session.token,
    });
    expect(after.data.subscriptions).toHaveLength(0);
  }, 30_000);

  it('повторная подписка с того же устройства не создаёт дубликат', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'push-dedupe@qa.local');
    const endpoint = `${ENDPOINT}-dedupe`;
    for (let i = 0; i < 2; i += 1) {
      const res = await api('/api/v1/push/subscribe', {
        method: 'POST',
        token: session.token,
        body: { endpoint, keys: KEYS },
      });
      expect(res.status).toBe(201);
    }
    const list = await api<{ subscriptions: unknown[] }>('/api/v1/push/subscriptions', {
      token: session.token,
    });
    expect(list.data.subscriptions).toHaveLength(1);
  }, 30_000);

  it('заблокированный аккаунт не может подписаться', async () => {
    const api = makeApi(server.base);
    const session: Session = await login(api, 'push-blocked@qa.local');
    const managerToken = await managerLogin(api);

    const blocked = await api('/api/v1/manager/users/' + session.userId + '/status', {
      method: 'PATCH',
      token: managerToken,
      body: { status: 'BLOCKED', reason: 'QA: проверка push для заблокированного' },
    });
    expect(blocked.status).toBe(200);

    const res = await api<{ error: string }>('/api/v1/push/subscribe', {
      method: 'POST',
      token: session.token,
      body: { endpoint: `${ENDPOINT}-blocked`, keys: KEYS },
    });
    expect(res.status).toBe(403);
    expect(res.data.error).toBe('ACCOUNT_BLOCKED');
  }, 30_000);

  it('выгрузка данных (152-ФЗ) содержит сведения о подключённых устройствах', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'push-export@qa.local');
    await api('/api/v1/push/subscribe', {
      method: 'POST',
      token: session.token,
      body: { endpoint: `${ENDPOINT}-export`, keys: KEYS },
    });

    const exported = await api<{ pushSubscriptions: Array<Record<string, unknown>> }>(
      '/api/v1/account/export.json',
      { token: session.token },
    );
    expect(exported.status).toBe(200);
    expect(exported.data.pushSubscriptions).toHaveLength(1);
    // В выгрузку не должны попадать ключи подписи
    expect(JSON.stringify(exported.data.pushSubscriptions)).not.toContain('fcm.googleapis.com');
  }, 30_000);
});
