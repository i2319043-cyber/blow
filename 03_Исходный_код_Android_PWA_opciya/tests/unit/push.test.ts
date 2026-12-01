/**
 * Web Push (v3.19): конфигурация, проверки endpoint/ключей и доставка.
 *
 * Сеть не нужна: отправитель подменяется функцией-шпионом, хранилище —
 * простым объектом в памяти. Проверяем именно логику: что считаем мёртвой
 * подписью, как учитываются темы и ошибки, как устроен SSRF-фильтр.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  PUSH_MAX_FAILURES,
  PUSH_MAX_PER_USER,
  PushService,
  isAllowedPushEndpoint,
  readPushConfig,
  type PushSender,
  type PushStore,
  type PushSubscriptionRecord,
} from '../../server/push.js';

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123';

function fakeStore(initial: PushSubscriptionRecord[] = []): PushStore & { items: PushSubscriptionRecord[] } {
  const items = [...initial];
  return {
    items,
    listPushSubscriptions: (userId?: string) =>
      userId ? items.filter((item) => item.userId === userId) : [...items],
    upsertPushSubscription: (record: PushSubscriptionRecord) => {
      const index = items.findIndex((item) => item.endpoint === record.endpoint);
      if (index >= 0) items[index] = record;
      else items.push(record);
    },
    removePushSubscription: (endpoint: string) => {
      const index = items.findIndex((item) => item.endpoint === endpoint);
      if (index < 0) return false;
      items.splice(index, 1);
      return true;
    },
    patchPushSubscription: (endpoint: string, patch: Partial<PushSubscriptionRecord>) => {
      const index = items.findIndex((item) => item.endpoint === endpoint);
      if (index >= 0) items[index] = { ...items[index], ...patch };
    },
  };
}

function cfg(overrides: Partial<ReturnType<typeof readPushConfig>> = {}) {
  return {
    enabled: true,
    publicKey: 'BPublicKeyForTestsOnly_1234567890',
    privateKey: 'PrivateKeyForTestsOnly',
    subject: 'mailto:qa@example.com',
    ephemeral: false,
    allowedHosts: ['fcm.googleapis.com', '*.push.apple.com', 'updates.push.services.mozilla.com'],
    ...overrides,
  };
}

const keys = {
  p256dh: 'B'.repeat(87),
  auth: 'A'.repeat(22),
};

describe('readPushConfig', () => {
  it('выключен, если ключей нет и генерация не разрешена', () => {
    const config = readPushConfig({}, {});
    expect(config.enabled).toBe(false);
    expect(config.publicKey).toBe('');
    expect(config.disabledReason).toContain('VAPID');
  });

  it('включается при полной паре ключей', () => {
    const config = readPushConfig({ VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' }, {});
    expect(config.enabled).toBe(true);
    expect(config.ephemeral).toBe(false);
    expect(config.subject).toContain('mailto:');
  });

  it('один ключ без пары — выключен с понятной причиной', () => {
    const config = readPushConfig({ VAPID_PUBLIC_KEY: 'pub' }, {});
    expect(config.enabled).toBe(false);
    expect(config.disabledReason).toContain('не полностью');
  });

  it('на стенде генерирует временные ключи', () => {
    const config = readPushConfig({}, { generateEphemeral: true });
    expect(config.enabled).toBe(true);
    expect(config.ephemeral).toBe(true);
    expect(config.publicKey.length).toBeGreaterThan(80);
    expect(config.privateKey.length).toBeGreaterThan(30);
  });

  it('PUSH_ALLOWED_HOSTS заменяет список хостов', () => {
    const config = readPushConfig(
      { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', PUSH_ALLOWED_HOSTS: 'push.example.com' },
      {},
    );
    expect(config.allowedHosts).toEqual(['push.example.com']);
  });
});

describe('isAllowedPushEndpoint', () => {
  const hosts = ['fcm.googleapis.com', '*.push.apple.com'];

  it('принимает известный https-хост', () => {
    expect(isAllowedPushEndpoint(ENDPOINT, hosts)).toBe(true);
  });

  it('принимает поддомен по маске', () => {
    expect(isAllowedPushEndpoint('https://web.push.apple.com/x', hosts)).toBe(true);
  });

  it('отклоняет http, локальные и внутренние адреса (SSRF)', () => {
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/x', hosts)).toBe(false);
    expect(isAllowedPushEndpoint('https://127.0.0.1/x', hosts)).toBe(false);
    expect(isAllowedPushEndpoint('https://localhost:8080/x', hosts)).toBe(false);
    expect(isAllowedPushEndpoint('https://169.254.169.254/latest/meta-data', hosts)).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.ru/x', hosts)).toBe(false);
    expect(isAllowedPushEndpoint('not-a-url', hosts)).toBe(false);
  });
});

describe('PushService.subscribe', () => {
  it('сохраняет подпись и владельца', () => {
    const store = fakeStore();
    const service = new PushService({ config: cfg(), store });
    const result = service.subscribe('usr-1', { endpoint: ENDPOINT, keys, userAgent: 'Chrome' });
    expect(result.ok).toBe(true);
    expect(store.items).toHaveLength(1);
    expect(store.items[0].userId).toBe('usr-1');
    expect(store.items[0].topics).toEqual({ chat: true, security: true, system: true });
  });

  it('повторная подписка обновляет запись, а не дублирует', () => {
    const store = fakeStore();
    const service = new PushService({ config: cfg(), store });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys: { p256dh: 'C'.repeat(87), auth: keys.auth } });
    expect(store.items).toHaveLength(1);
    expect(store.items[0].p256dh.startsWith('C')).toBe(true);
  });

  it('переход устройства к другому аккаунту меняет владельца', () => {
    const store = fakeStore();
    const service = new PushService({ config: cfg(), store });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys });
    service.subscribe('usr-2', { endpoint: ENDPOINT, keys });
    expect(store.items).toHaveLength(1);
    expect(store.items[0].userId).toBe('usr-2');
  });

  it('отклоняет чужой хост, кривые ключи и лишние устройства', () => {
    const store = fakeStore();
    const service = new PushService({ config: cfg(), store });
    expect(service.subscribe('usr-1', { endpoint: 'https://evil.example/x', keys })).toEqual({
      ok: false,
      error: 'INVALID_ENDPOINT',
    });
    expect(service.subscribe('usr-1', { endpoint: ENDPOINT, keys: { p256dh: 'short', auth: 'x' } })).toEqual({
      ok: false,
      error: 'INVALID_KEYS',
    });

    for (let i = 0; i < PUSH_MAX_PER_USER; i += 1) {
      const result = service.subscribe('usr-1', { endpoint: `${ENDPOINT}-${i}`, keys });
      expect(result.ok).toBe(true);
    }
    expect(service.subscribe('usr-1', { endpoint: `${ENDPOINT}-extra`, keys })).toEqual({
      ok: false,
      error: 'TOO_MANY_DEVICES',
    });
  });

  it('выключенный сервис не принимает подписки', () => {
    const service = new PushService({ config: cfg({ enabled: false }), store: fakeStore() });
    expect(service.subscribe('usr-1', { endpoint: ENDPOINT, keys })).toEqual({
      ok: false,
      error: 'PUSH_DISABLED',
    });
  });
});

describe('PushService.sendToUser', () => {
  it('отправляет на все устройства пользователя и обновляет метку доставки', async () => {
    const store = fakeStore();
    const sender = vi.fn<PushSender>(async () => ({ statusCode: 201 }));
    const service = new PushService({ config: cfg(), store, sender });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys });
    service.subscribe('usr-1', { endpoint: `${ENDPOINT}-2`, keys });

    const result = await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
    expect(result).toMatchObject({ sent: 2, failed: 0, removed: 0 });
    expect(sender).toHaveBeenCalledTimes(2);
    expect(store.items.every((item) => item.lastSuccessAt > 0)).toBe(true);

    const payload = JSON.parse(sender.mock.calls[0][1]);
    expect(payload).toMatchObject({ title: 'T', body: 'B', kind: 'chat', url: '/' });
    expect(sender.mock.calls[0][2].vapid.subject).toBe('mailto:qa@example.com');
  });

  it('не отправляет уведомление по выключенной теме', async () => {
    const store = fakeStore();
    const sender = vi.fn<PushSender>(async () => ({ statusCode: 201 }));
    const service = new PushService({ config: cfg(), store, sender });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys, topics: { chat: false } });

    const result = await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
    expect(result).toMatchObject({ sent: 0, skipped: 'NO_SUBSCRIPTIONS' });
    expect(sender).not.toHaveBeenCalled();
  });

  it('удаляет подпись, которую push-сервис считает исчезнувшей (410)', async () => {
    const store = fakeStore();
    const sender = vi.fn<PushSender>(async () => ({ statusCode: 410 }));
    const service = new PushService({ config: cfg(), store, sender });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys });

    const result = await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'security' });
    expect(result).toMatchObject({ sent: 0, failed: 1, removed: 1 });
    expect(store.items).toHaveLength(0);
  });

  it('терпит временные ошибки и удаляет подпись после серии неудач', async () => {
    const store = fakeStore();
    const sender = vi.fn<PushSender>(async () => {
      throw Object.assign(new Error('boom'), { statusCode: 500 });
    });
    const service = new PushService({ config: cfg(), store, sender });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys });

    for (let i = 1; i < PUSH_MAX_FAILURES; i += 1) {
      await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
      expect(store.items).toHaveLength(1);
      expect(store.items[0].failCount).toBe(i);
    }
    const last = await service.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' });
    expect(last.removed).toBe(1);
    expect(store.items).toHaveLength(0);
  });

  it('сообщает об отсутствии подписок и о выключенном сервисе', async () => {
    const store = fakeStore();
    const service = new PushService({ config: cfg(), store, sender: vi.fn() });
    expect(await service.sendToUser('usr-x', { title: 'T', body: 'B', kind: 'chat' })).toMatchObject({
      skipped: 'NO_SUBSCRIPTIONS',
    });

    const disabled = new PushService({ config: cfg({ enabled: false }), store, sender: vi.fn() });
    expect(await disabled.sendToUser('usr-1', { title: 'T', body: 'B', kind: 'chat' })).toMatchObject({
      skipped: 'DISABLED',
    });
  });
});

describe('PushService.unsubscribe / list', () => {
  it('отписывает только своё устройство и не отдаёт секреты в списке', () => {
    const store = fakeStore();
    const service = new PushService({ config: cfg(), store });
    service.subscribe('usr-1', { endpoint: ENDPOINT, keys });
    service.subscribe('usr-2', { endpoint: `${ENDPOINT}-2`, keys });

    expect(service.unsubscribe('usr-2', ENDPOINT)).toBe(false);
    expect(service.unsubscribe('usr-1', ENDPOINT)).toBe(true);

    const list = service.list('usr-2');
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty('endpoint');
    expect(list[0]).not.toHaveProperty('p256dh');
    expect(list[0]).not.toHaveProperty('auth');
    expect(list[0]).toHaveProperty('topics');
  });
});
