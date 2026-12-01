/**
 * FCM через HTTP (v3.22): регистрация устройства, отписка, лимиты, блокировка.
 *
 * Настоящий Firebase в тестах не нужен: регистрация — это запись токена в
 * стор, сеть включается только при отправке. Поэтому поднимаем сервер с
 * синтетическим сервисным аккаунтом: JWT подписывается, но никуда не уходит.
 * Отдельным сервером проверяем честное «канал выключен», когда ключа нет.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApi, managerLogin, startQaServer, type QaServer } from './harness.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const SERVICE_ACCOUNT = {
  type: 'service_account',
  project_id: 'opciya-qa',
  private_key_id: 'qa-kid',
  private_key: privateKey,
  client_email: 'firebase@opciya-qa.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token',
};

let server: QaServer;

const token = (suffix: string) => `qa-token-${suffix}-${'x'.repeat(120)}`;

beforeAll(async () => {
  server = await startQaServer({
    env: {
      RATE_LIMIT_PUSH_MAX: '80',
      FCM_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify(SERVICE_ACCOUNT)).toString('base64'),
    },
  });
}, 90_000);

afterAll(async () => {
  await server?.stop();
});

describe('FCM: состояние канала', () => {
  it('health показывает включённый FCM и проект', async () => {
    const api = makeApi(server.base);
    const res = await api<{ fcm: { enabled: boolean; projectId: string | null } }>('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.data.fcm).toEqual({ enabled: true, projectId: 'opciya-qa' });
  });
});

describe('FCM: регистрация устройства', () => {
  it('принимает токен и сообщает количество устройств', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'fcm-one@qa.local');

    const res = await api<{ devices: number; platform: string }>('/api/v1/push/fcm/register', {
      token: session.token,
      body: { token: token('one'), deviceName: 'Pixel QA' },
    });
    expect(res.status).toBe(201);
    expect(res.data).toEqual({ devices: 1, platform: 'android' });

    const subs = await api<{ fcmEnabled: boolean; fcmDevices: Array<Record<string, unknown>> }>(
      '/api/v1/push/subscriptions',
      { token: session.token },
    );
    expect(subs.status).toBe(200);
    expect(subs.data.fcmEnabled).toBe(true);
    expect(subs.data.fcmDevices).toHaveLength(1);
    expect(subs.data.fcmDevices[0]).toMatchObject({ platform: 'android', deviceName: 'Pixel QA' });
    // Токен — секрет устройства, наружу не отдаётся
    expect(JSON.stringify(subs.data)).not.toContain(token('one'));
  }, 30_000);

  it('отклоняет мусор вместо токена', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'fcm-short@qa.local');
    const res = await api<{ error: string }>('/api/v1/push/fcm/register', {
      token: session.token,
      body: { token: 'abc' },
    });
    expect(res.status).toBe(400);
    // Схема отсекает короткий токен раньше сервиса — это тот же отказ,
    // просто на уровень выше (INVALID_PAYLOAD вместо INVALID_TOKEN).
    expect(res.data.error).toBe('INVALID_PAYLOAD');
  }, 30_000);

  it('терпит не больше пяти устройств на аккаунт', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'fcm-many@qa.local');
    for (let i = 0; i < 5; i += 1) {
      const res = await api('/api/v1/push/fcm/register', {
        token: session.token,
        body: { token: token(`many-${i}`) },
      });
      expect(res.status).toBe(201);
    }
    const extra = await api<{ error: string }>('/api/v1/push/fcm/register', {
      token: session.token,
      body: { token: token('many-extra') },
    });
    expect(extra.status).toBe(400);
    expect(extra.data.error).toBe('TOO_MANY_DEVICES');
  }, 45_000);

  it('переустановка приложения переносит токен на нового владельца', async () => {
    const api = makeApi(server.base);
    const first = await login(api, 'fcm-old@qa.local');
    const second = await login(api, 'fcm-new@qa.local');

    await api('/api/v1/push/fcm/register', { token: first.token, body: { token: token('shared') } });
    const moved = await api<{ devices: number }>('/api/v1/push/fcm/register', {
      token: second.token,
      body: { token: token('shared') },
    });
    expect(moved.status).toBe(201);
    expect(moved.data.devices).toBe(1);

    const oldSubs = await api<{ fcmDevices: unknown[] }>('/api/v1/push/subscriptions', {
      token: first.token,
    });
    expect(oldSubs.data.fcmDevices).toHaveLength(0);
  }, 30_000);
});

describe('FCM: отписка и блокировка', () => {
  it('удаляет токен по запросу и сообщает removed', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'fcm-unsub@qa.local');
    await api('/api/v1/push/fcm/register', { token: session.token, body: { token: token('unsub') } });

    const res = await api<{ removed: boolean }>('/api/v1/push/fcm/unregister', {
      token: session.token,
      body: { token: token('unsub') },
    });
    expect(res.status).toBe(200);
    expect(res.data.removed).toBe(true);

    const again = await api<{ removed: boolean }>('/api/v1/push/fcm/unregister', {
      token: session.token,
      body: { token: token('unsub') },
    });
    expect(again.data.removed).toBe(false);
  }, 30_000);

  it('заблокированный аккаунт не может зарегистрировать устройство', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'fcm-blocked@qa.local');
    const manager = await managerLogin(api);

    const blocked = await api('/api/v1/manager/users/' + session.userId + '/status', {
      method: 'PATCH',
      token: manager,
      body: { status: 'BLOCKED', reason: 'QA: проверка FCM-канала' },
    });
    expect(blocked.status).toBe(200);

    const res = await api<{ error: string }>('/api/v1/push/fcm/register', {
      token: session.token,
      body: { token: token('blocked') },
    });
    expect(res.status).toBe(403);
    expect(res.data.error).toBe('ACCOUNT_BLOCKED');
  }, 30_000);
});

describe('FCM: выгрузка по 152-ФЗ', () => {
  it('перечисляет устройства в данных пользователя', async () => {
    const api = makeApi(server.base);
    const session = await login(api, 'fcm-export@qa.local');
    await api('/api/v1/push/fcm/register', {
      token: session.token,
      body: { token: token('export'), deviceName: 'QA Phone' },
    });

    const res = await api<{ fcmDevices: Array<Record<string, unknown>> }>(
      '/api/v1/account/export.json',
      { token: session.token },
    );
    expect(res.status).toBe(200);
    expect(res.data.fcmDevices).toHaveLength(1);
    expect(res.data.fcmDevices[0]).toMatchObject({ deviceName: 'QA Phone' });
    expect(JSON.stringify(res.data)).not.toContain(token('export'));
  }, 30_000);
});

describe('FCM: канал выключен', () => {
  it('без сервисного аккаунта отвечает 503 FCM_DISABLED и не мешает работать', async () => {
    const bare = await startQaServer({});
    try {
      const api = makeApi(bare.base);
      const session = await login(api, 'fcm-off@qa.local');

      const health = await api<{ fcm: { enabled: boolean } }>('/api/v1/health');
      expect(health.data.fcm).toEqual({ enabled: false, projectId: null });

      const res = await api<{ error: string }>('/api/v1/push/fcm/register', {
        token: session.token,
        body: { token: token('off') },
      });
      expect(res.status).toBe(503);
      expect(res.data.error).toBe('FCM_DISABLED');

      // Web Push при этом продолжает работать в стендовом режиме
      const config = await api<{ enabled: boolean }>('/api/v1/push/config');
      expect(config.data.enabled).toBe(true);
    } finally {
      await bare.stop();
    }
  }, 90_000);
});
