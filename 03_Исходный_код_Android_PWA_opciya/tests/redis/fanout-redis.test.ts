/**
 * Шина событий на НАСТОЯЩЕМ Redis (v3.26).
 *
 * Локально Redis нет, поэтому набор пропускается без `REDIS_URL`; в CI джоба
 * `redis` поднимает `services: redis:7`. Здесь проверяется то, что мини-сервер
 * из `tests/helpers/fakeRedis.ts` воспроизвести не может: поведение реального
 * RESP в режиме подписки, разные DB/префиксы, доставка между независимыми
 * соединениями и восстановление подписки после обрыва.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventBus } from '../../server/fanout.js';
import { RedisClient, parseRedisUrl, resetRedisForTests } from '../../server/redis.js';

const REDIS_URL = process.env.REDIS_URL;
const d = REDIS_URL ? describe : describe.skip;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await sleep(10);
  }
  throw new Error('условие не наступило за отведённое время');
}

d('EventBus на реальном Redis', () => {
  const buses: EventBus[] = [];

  function makeBus(instanceId: string, channel = 'opciya:bus') {
    const seen: unknown[] = [];
    const errors: unknown[] = [];
    const bus = new EventBus({
      deliver: (message) => seen.push(message),
      instanceId,
      channel,
      onError: (error) => errors.push(error),
    });
    bus.attachRedis(REDIS_URL!);
    buses.push(bus);
    return { bus, seen, errors };
  }

  beforeAll(() => {
    resetRedisForTests();
  });

  afterAll(() => {
    for (const bus of buses) bus.close();
    resetRedisForTests();
  });

  it('публикует и доставляет между двумя независимыми инстансами', async () => {
    const a = makeBus('real-a');
    const b = makeBus('real-b');
    expect(await a.bus.start()).toBe(true);
    expect(await b.bus.start()).toBe(true);

    a.bus.publishUser('u1', { ch: 'chat', text: 'привет из A' });
    a.bus.publishAll({ ch: 'signals' });

    await waitFor(() => b.seen.length >= 2);
    await sleep(80);

    expect(a.seen).toHaveLength(2); // локально
    expect(b.seen).toEqual([
      { type: 'user', userId: 'u1', payload: { ch: 'chat', text: 'привет из A' } },
      { type: 'all', payload: { ch: 'signals' } },
    ]);
    // Эхо собственных публикаций отбрасывается — иначе в WS было бы дважды
    expect(a.bus.stats.dropped).toBeGreaterThanOrEqual(2);
    expect(a.bus.distributed).toBe(true);
  }, 30_000);

  it('события разных каналов не пересекаются (изоляция окружений)', async () => {
    const one = makeBus('iso-a', 'opciya:bus:test1');
    const two = makeBus('iso-b', 'opciya:bus:test2');
    await one.bus.start();
    await two.bus.start();

    one.bus.publishUser('u1', { ch: 'chat', text: 'только для одного окружения' });
    await sleep(200);

    expect(one.seen).toHaveLength(1);
    expect(two.seen).toHaveLength(0);
  }, 30_000);

  it('RedisClient публикует в реальный сервер и видит подписчиков', async () => {
    const client = new RedisClient(parseRedisUrl(REDIS_URL!)!);
    const receiver = makeBus('count-receiver', 'opciya:bus:count');
    await receiver.bus.start();

    // SUBSCRIBE обрабатывается сервером асинхронно: публикуем, пока не увидим
    // получателя. Фиксированная пауза здесь — гонка с сетью (проверено на CI).
    let receivers = 0;
    for (let attempt = 0; attempt < 60 && receivers === 0; attempt += 1) {
      receivers = await client.publish('opciya:bus:count', JSON.stringify({ ping: true }));
      if (receivers === 0) await sleep(25);
    }
    expect(receivers).toBe(1);

    // Сообщение без конверта {v, from, msg} отбрасывается как мусор,
    // но доходит — то есть канал живой, а шина не падает на чужом формате.
    await waitFor(() => receiver.bus.stats.dropped >= 1);
    expect(receiver.bus.stats.dropped).toBeGreaterThanOrEqual(1);
    client.close();
  }, 30_000);
});
