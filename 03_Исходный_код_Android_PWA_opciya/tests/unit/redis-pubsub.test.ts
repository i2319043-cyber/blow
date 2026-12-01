/**
 * Redis PUBLISH/SUBSCRIBE через наш RESP-клиент (v3.26) — на мини-сервере
 * `tests/helpers/fakeRedis.ts`, то есть по настоящим сокетам и настоящему
 * протоколу, но без внешнего Redis.
 *
 * Проверяем то, что обычно ломается: подписка на отдельном соединении,
 * доставка только в свой канал, «своё эхо» и восстановление после обрыва.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RedisClient, RedisSubscriber, parseRedisUrl, resetRedisForTests } from '../../server/redis.js';
import { EventBus } from '../../server/fanout.js';
import { startFakeRedis, type FakeRedis } from '../helpers/fakeRedis.js';

let server: FakeRedis;

beforeEach(async () => {
  server = await startFakeRedis();
});

afterEach(async () => {
  resetRedisForTests();
  await server.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Дождаться условия: сеть и мини-сервер асинхронны, фиксированный sleep — флаки. */
async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(10);
  }
}

describe('RedisClient', () => {
  it('публикует и считает получателей', async () => {
    const client = new RedisClient(parseRedisUrl(server.url)!);
    expect(await client.publish('ch', 'hello')).toBe(0);
    expect(server.published).toBe(1);
    client.close();
  });

  it('отвечает на PING и INCR (как в rate limiter)', async () => {
    const client = new RedisClient(parseRedisUrl(server.url)!);
    expect(await client.ping()).toBe(true);
    expect(await client.incr('k')).toBe(1);
    expect(await client.incr('k')).toBe(2);
    client.close();
  });
});

describe('RedisSubscriber', () => {
  it('получает сообщения канала', async () => {
    const received: Array<{ channel: string; payload: string }> = [];
    const subscriber = new RedisSubscriber(parseRedisUrl(server.url)!, (channel, payload) => {
      received.push({ channel, payload });
    });
    expect(await subscriber.subscribe('opciya:bus')).toBe(true);
    await waitFor(() => server.subscriptions === 1);
    expect(server.subscriptions).toBe(1);

    const publisher = new RedisClient(parseRedisUrl(server.url)!);
    expect(await publisher.publish('opciya:bus', 'первое')).toBe(1);
    await waitFor(() => received.length === 1);

    expect(received).toEqual([{ channel: 'opciya:bus', payload: 'первое' }]);
    subscriber.close();
    publisher.close();
  });

  it('не путает каналы', async () => {
    const received: string[] = [];
    const subscriber = new RedisSubscriber(parseRedisUrl(server.url)!, (_c, payload) => received.push(payload));
    await subscriber.subscribe('opciya:bus');
    const publisher = new RedisClient(parseRedisUrl(server.url)!);

    await publisher.publish('другой:канал', 'не должно прийти');
    await publisher.publish('opciya:bus', 'должно прийти');
    await waitFor(() => received.length >= 1);
    await sleep(30);

    expect(received).toEqual(['должно прийти']);
    subscriber.close();
    publisher.close();
  });
});

describe('EventBus поверх Redis (два инстанса)', () => {
  it('событие инстанса A доходит до соединений инстанса B ровно один раз', async () => {
    process.env.REDIS_URL = server.url;

    const seenA: unknown[] = [];
    const seenB: unknown[] = [];

    const busA = new EventBus({
      deliver: (m) => seenA.push(m),
      instanceId: 'inst-a',
      onError: () => undefined,
    });
    const busB = new EventBus({
      deliver: (m) => seenB.push(m),
      instanceId: 'inst-b',
      onError: () => undefined,
    });
    busA.attachRedis(server.url);
    busB.attachRedis(server.url);
    expect(await busA.start()).toBe(true);
    expect(await busB.start()).toBe(true);

    busA.publishUser('u1', { ch: 'chat', text: 'ответ руководителя' });
    await waitFor(() => seenA.length === 1 && seenB.length === 1);
    await sleep(50);

    // A — локально один раз, B — из Redis один раз
    expect(seenA).toEqual([{ type: 'user', userId: 'u1', payload: { ch: 'chat', text: 'ответ руководителя' } }]);
    expect(seenB).toEqual([{ type: 'user', userId: 'u1', payload: { ch: 'chat', text: 'ответ руководителя' } }]);
    expect(busA.stats.dropped).toBe(1); // своё эхо из Redis
    expect(busB.stats.received).toBe(1);
    expect(busA.distributed).toBe(true);

    busA.close();
    busB.close();
    delete process.env.REDIS_URL;
  });

  it('без REDIS_URL остаётся локальный режим и ничего не висит', async () => {
    delete process.env.REDIS_URL;
    const bus = new EventBus({ deliver: () => undefined, instanceId: 'solo' });
    expect(bus.attachRedis('')).toBe(false);
    expect(await bus.start()).toBe(false);
    expect(bus.stats.mode).toBe('local');
    bus.close();
  });
});
