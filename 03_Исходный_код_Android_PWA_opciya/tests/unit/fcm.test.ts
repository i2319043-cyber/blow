/**
 * FCM (v3.22): конфигурация, JWT, доставка, учёт мёртвых токенов.
 *
 * Google не дёргаем: подменяем fetch и часы. Проверяем то, что легко сломать
 * незаметно — формат assertion, кеш access token, повтор после 401, удаление
 * токена после серии отказов, состав сообщения.
 */
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  FCM_MAX_FAILURES,
  FCM_MAX_PER_USER,
  FcmService,
  readFcmConfig,
  type FcmConfig,
  type FcmStore,
  type FcmTokenRecord,
  type FetchLike,
} from '../../server/fcm.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const SERVICE_ACCOUNT = {
  type: 'service_account',
  project_id: 'opciya-test',
  private_key_id: 'kid-1',
  private_key: privateKey,
  client_email: 'firebase@opciya-test.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token',
};

const TOKEN = 'f'.repeat(150);

function config(overrides: Partial<FcmConfig> = {}): FcmConfig {
  return {
    enabled: true,
    projectId: SERVICE_ACCOUNT.project_id,
    clientEmail: SERVICE_ACCOUNT.client_email,
    privateKey: SERVICE_ACCOUNT.private_key,
    privateKeyId: SERVICE_ACCOUNT.private_key_id,
    tokenUri: SERVICE_ACCOUNT.token_uri,
    ...overrides,
  };
}

function fakeStore(initial: FcmTokenRecord[] = []): FcmStore & { items: FcmTokenRecord[] } {
  const items = [...initial];
  return {
    items,
    listFcmTokens: (userId?: string) => (userId ? items.filter((i) => i.userId === userId) : [...items]),
    upsertFcmToken: (record) => {
      const index = items.findIndex((item) => item.token === record.token);
      if (index >= 0) items[index] = record;
      else items.push(record);
    },
    removeFcmToken: (token) => {
      const index = items.findIndex((item) => item.token === token);
      if (index < 0) return false;
      items.splice(index, 1);
      return true;
    },
    patchFcmToken: (token, patch) => {
      const index = items.findIndex((item) => item.token === token);
      if (index >= 0) items[index] = { ...items[index], ...patch };
    },
    deleteFcmTokensForUser: (userId) => {
      const before = items.length;
      const rest = items.filter((item) => item.userId !== userId);
      items.length = 0;
      items.push(...rest);
      return before - rest.length;
    },
  };
}

/** fetch-заглушка: OAuth + отправка сообщений, с настраиваемыми ответами. */
function fakeFetch(options: { sendStatus?: number[]; tokenStatus?: number } = {}) {
  const calls: Array<{ url: string; body?: string; headers: Record<string, string> }> = [];
  const statuses = [...(options.sendStatus ?? [200])];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, body: init.body, headers: init.headers });
    if (url.includes('oauth2')) {
      const status = options.tokenStatus ?? 200;
      return {
        ok: status === 200,
        status,
        json: async () => ({ access_token: 'ya29.test', expires_in: 3600 }),
      };
    }
    const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
    return { ok: status >= 200 && status < 300, status, json: async () => ({}) };
  };
  return { impl, calls };
}

describe('readFcmConfig', () => {
  it('выключен без сервисного аккаунта', () => {
    const cfg = readFcmConfig({});
    expect(cfg.enabled).toBe(false);
    expect(cfg.disabledReason).toContain('FCM');
  });

  it('принимает JSON строкой и base64', () => {
    const json = JSON.stringify(SERVICE_ACCOUNT);
    const a = readFcmConfig({ FCM_SERVICE_ACCOUNT_JSON: json });
    const b = readFcmConfig({ FCM_SERVICE_ACCOUNT_JSON: Buffer.from(json).toString('base64') });
    expect(a.enabled).toBe(true);
    expect(b.enabled).toBe(true);
    expect(a.projectId).toBe('opciya-test');
    expect(b.privateKey).toContain('PRIVATE KEY');
  });

  it('сообщает причину, если JSON битый', () => {
    const cfg = readFcmConfig({ FCM_SERVICE_ACCOUNT_JSON: '{"broken":' });
    expect(cfg.enabled).toBe(false);
    expect(cfg.disabledReason).toContain('не удалось разобрать');
  });
});

describe('FcmService: регистрация устройств', () => {
  it('сохраняет токен и владельца', () => {
    const store = fakeStore();
    const service = new FcmService({ config: config(), store });
    const result = service.register('usr-1', { token: TOKEN, deviceName: 'Pixel' });
    expect(result.ok).toBe(true);
    expect(store.items).toHaveLength(1);
    expect(store.items[0]).toMatchObject({ userId: 'usr-1', deviceName: 'Pixel', platform: 'android' });
  });

  it('отклоняет короткий токен, чужого владельца не дублирует, лимит устройств соблюдает', () => {
    const store = fakeStore();
    const service = new FcmService({ config: config(), store });
    expect(service.register('usr-1', { token: 'short' })).toEqual({ ok: false, error: 'INVALID_TOKEN' });

    service.register('usr-1', { token: TOKEN });
    service.register('usr-2', { token: TOKEN });
    expect(store.items).toHaveLength(1);
    expect(store.items[0].userId).toBe('usr-2');

    for (let i = 0; i < FCM_MAX_PER_USER; i += 1) {
      expect(service.register('usr-3', { token: `${TOKEN}-${i}` }).ok).toBe(true);
    }
    expect(service.register('usr-3', { token: `${TOKEN}-extra` })).toEqual({
      ok: false,
      error: 'TOO_MANY_DEVICES',
    });
  });

  it('выключенный сервис не принимает токены', () => {
    const service = new FcmService({ config: config({ enabled: false }), store: fakeStore() });
    expect(service.register('usr-1', { token: TOKEN })).toEqual({ ok: false, error: 'FCM_DISABLED' });
  });

  it('в списке устройств нет самих токенов', () => {
    const store = fakeStore();
    const service = new FcmService({ config: config(), store });
    service.register('usr-1', { token: TOKEN });
    const list = service.list('usr-1');
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('token');
    expect(JSON.stringify(list)).not.toContain(TOKEN);
  });
});

describe('FcmService: JWT и доступ', () => {
  it('строит RS256-assertion с нужными полями и проверяемой подписью', () => {
    const service = new FcmService({ config: config(), store: fakeStore() });
    const assertion = service.buildAssertion(1_700_000_000);
    const [header, claims, signature] = assertion.split('.');
    const decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString());
    const decodedClaims = JSON.parse(Buffer.from(claims, 'base64url').toString());

    expect(decodedHeader).toMatchObject({ alg: 'RS256', typ: 'JWT', kid: 'kid-1' });
    expect(decodedClaims).toMatchObject({
      iss: SERVICE_ACCOUNT.client_email,
      aud: SERVICE_ACCOUNT.token_uri,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      iat: 1_700_000_000,
    });
    expect(decodedClaims.exp - decodedClaims.iat).toBe(55 * 60);

    const verified = crypto
      .createVerify('RSA-SHA256')
      .update(`${header}.${claims}`)
      .verify(
        crypto.createPublicKey({ key: SERVICE_ACCOUNT.private_key, format: 'pem' }),
        Buffer.from(signature, 'base64url'),
      );
    expect(verified).toBe(true);
  });

  it('кеширует access token и не запрашивает его повторно', async () => {
    const { impl, calls } = fakeFetch();
    const service = new FcmService({ config: config(), store: fakeStore(), fetchImpl: impl });
    service.register('usr-1', { token: TOKEN });
    await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
    await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });

    const oauthCalls = calls.filter((call) => call.url.includes('oauth2'));
    const sendCalls = calls.filter((call) => call.url.includes('messages:send'));
    expect(oauthCalls).toHaveLength(1);
    expect(sendCalls).toHaveLength(2);
    expect(sendCalls[0].headers.Authorization).toBe('Bearer ya29.test');
  });
});

describe('FcmService: доставка', () => {
  it('сообщение содержит notification, data и android-канал', async () => {
    const { impl, calls } = fakeFetch();
    const service = new FcmService({ config: config(), store: fakeStore(), fetchImpl: impl });
    service.register('usr-1', { token: TOKEN });
    const result = await service.sendToUser('usr-1', {
      title: 'Ответ руководителя',
      body: 'Смотрю',
      url: '/?tab=chat',
      tag: 'opciya-chat',
      kind: 'chat',
    });

    expect(result).toMatchObject({ sent: 1, failed: 0, removed: 0 });
    const body = JSON.parse(calls.find((c) => c.url.includes('messages:send'))!.body!);
    expect(body.message).toMatchObject({
      token: TOKEN,
      notification: { title: 'Ответ руководителя', body: 'Смотрю' },
      data: { url: '/?tab=chat', kind: 'chat' },
      android: { notification: { channel_id: 'opciya_default', tag: 'opciya-chat' } },
    });
  });

  it('повторяет отправку после 401 с новым access token', async () => {
    const { impl, calls } = fakeFetch({ sendStatus: [401, 200] });
    const service = new FcmService({ config: config(), store: fakeStore(), fetchImpl: impl });
    service.register('usr-1', { token: TOKEN });

    const result = await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
    expect(result).toMatchObject({ sent: 1, failed: 0 });
    // OAuth запрошен дважды: первый токен «протух», после 401 берём новый
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(2);
  });

  it('удаляет токен по 404 и после серии отказов', async () => {
    const gone = fakeFetch({ sendStatus: [404] });
    const store = fakeStore();
    const service = new FcmService({ config: config(), store, fetchImpl: gone.impl });
    service.register('usr-1', { token: TOKEN });
    expect(await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' })).toMatchObject({
      failed: 1,
      removed: 1,
    });
    expect(store.items).toHaveLength(0);

    const failing = fakeFetch({ sendStatus: [500] });
    const store2 = fakeStore();
    const service2 = new FcmService({ config: config(), store: store2, fetchImpl: failing.impl });
    service2.register('usr-1', { token: TOKEN });
    for (let i = 1; i < FCM_MAX_FAILURES; i += 1) {
      await service2.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
      expect(store2.items).toHaveLength(1);
    }
    const last = await service2.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
    expect(last.removed).toBe(1);
    expect(store2.items).toHaveLength(0);
  });

  it('без устройств и при выключенном сервисе честно сообщает причину', async () => {
    const service = new FcmService({ config: config(), store: fakeStore(), fetchImpl: fakeFetch().impl });
    expect(await service.sendToUser('usr-x', { title: 'T', body: 'B', kind: 'chat' })).toMatchObject({
      skipped: 'NO_DEVICES',
    });

    const disabled = new FcmService({
      config: config({ enabled: false }),
      store: fakeStore(),
      fetchImpl: fakeFetch().impl,
    });
    expect(await disabled.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' })).toMatchObject({
      skipped: 'DISABLED',
    });
  });

  it('ошибка OAuth не роняет отправку, а возвращает failed', async () => {
    const { impl } = fakeFetch({ tokenStatus: 400 });
    const store = fakeStore();
    const service = new FcmService({ config: config(), store, fetchImpl: impl });
    service.register('usr-1', { token: TOKEN });
    const result = await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
    expect(result.sent).toBe(0);
    expect(result.failed).toBe(1);
    expect(store.items).toHaveLength(1);
  });
});
