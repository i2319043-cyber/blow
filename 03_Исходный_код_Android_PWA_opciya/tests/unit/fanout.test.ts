/**
 * Шина событий (v3.26) — логика без сети: кому доставлять, что публиковать,
 * как не доставить дважды.
 *
 * Главные правила, которые здесь закреплены:
 *  • своё событие доставляется локально ровно один раз, даже если Redis вернёт
 *    публикацию обратно (иначе в WS «сообщение пришло дважды»);
 *  • чужое событие доставляется локально и НЕ переопубликовывается (иначе лавина);
 *  • мусор в канале не ломает шину;
 *  • без Redis всё работает как раньше — только внутри процесса.
 */
import { describe, expect, it, vi } from 'vitest';
import { BUS_CHANNEL, EventBus, type BusMessage, type BusTransport } from '../../server/fanout.js';

function fakeTransport() {
  const published: Array<{ channel: string; message: string }> = [];
  let handler: ((payload: string) => void) | null = null;
  const transport: BusTransport = {
    publish: async (channel, message) => {
      published.push({ channel, message });
      return 1;
    },
    subscribe: async (_channel, onMessage) => {
      handler = onMessage;
      return true;
    },
  };
  return {
    transport,
    published,
    /** Имитация сообщения, пришедшего из Redis. */
    emit: (raw: string) => handler?.(raw),
    get hasHandler() {
      return handler !== null;
    },
  };
}

describe('EventBus: локальный режим', () => {
  it('без транспорта доставляет только внутри процесса', () => {
    const seen: BusMessage[] = [];
    const bus = new EventBus({ deliver: (m) => seen.push(m), instanceId: 'inst-a' });

    bus.publishUser('u1', { ch: 'chat' });
    bus.publishAll({ ch: 'market' });

    expect(seen).toEqual([
      { type: 'user', userId: 'u1', payload: { ch: 'chat' } },
      { type: 'all', payload: { ch: 'market' } },
    ]);
    expect(bus.distributed).toBe(false);
    expect(bus.stats.mode).toBe('local');
  });
});

describe('EventBus: публикация', () => {
  it('доставляет локально и публикует в канал с идентификатором инстанса', async () => {
    const fake = fakeTransport();
    const seen: BusMessage[] = [];
    const bus = new EventBus({ deliver: (m) => seen.push(m), transport: fake.transport, instanceId: 'inst-a' });
    await bus.start();

    bus.publishUser('u1', { ch: 'chat', text: 'привет' });
    await new Promise((r) => setTimeout(r, 0));

    expect(seen).toHaveLength(1);
    expect(fake.published).toHaveLength(1);
    expect(fake.published[0].channel).toBe(BUS_CHANNEL);
    const envelope = JSON.parse(fake.published[0].message);
    expect(envelope).toMatchObject({ v: 1, from: 'inst-a', msg: { type: 'user', userId: 'u1' } });
    expect(bus.stats.published).toBe(1);
    expect(bus.distributed).toBe(true);
  });

  it('ошибка публикации не отменяет локальную доставку', async () => {
    const seen: BusMessage[] = [];
    const errors: unknown[] = [];
    const bus = new EventBus({
      deliver: (m) => seen.push(m),
      instanceId: 'inst-a',
      onError: (e) => errors.push(e),
      transport: {
        publish: async () => {
          throw new Error('redis недоступен');
        },
        subscribe: async () => true,
      },
    });

    bus.publishAll({ ch: 'signals' });
    await new Promise((r) => setTimeout(r, 0));

    expect(seen).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });
});

describe('EventBus: приём', () => {
  it('своё сообщение из канала отбрасывается (нет двойной доставки)', async () => {
    const fake = fakeTransport();
    const seen: BusMessage[] = [];
    const bus = new EventBus({ deliver: (m) => seen.push(m), transport: fake.transport, instanceId: 'inst-a' });
    await bus.start();

    fake.emit(JSON.stringify({ v: 1, from: 'inst-a', msg: { type: 'user', userId: 'u1', payload: {} } }));

    expect(seen).toHaveLength(0);
    expect(bus.stats.dropped).toBe(1);
  });

  it('чужое сообщение доставляется локально и не переопубликовывается', async () => {
    const fake = fakeTransport();
    const seen: BusMessage[] = [];
    const bus = new EventBus({ deliver: (m) => seen.push(m), transport: fake.transport, instanceId: 'inst-b' });
    await bus.start();

    fake.emit(JSON.stringify({ v: 1, from: 'inst-a', msg: { type: 'user', userId: 'u1', payload: { ch: 'chat' } } }));

    expect(seen).toEqual([{ type: 'user', userId: 'u1', payload: { ch: 'chat' } }]);
    expect(fake.published).toHaveLength(0);
    expect(bus.stats.received).toBe(1);
  });

  it('мусор и сообщения других версий не ломают шину', async () => {
    const fake = fakeTransport();
    const seen: BusMessage[] = [];
    const bus = new EventBus({ deliver: (m) => seen.push(m), transport: fake.transport, instanceId: 'inst-b' });
    await bus.start();

    fake.emit('не json');
    fake.emit(JSON.stringify({ v: 2, from: 'x', msg: { type: 'all', payload: {} } }));
    fake.emit(JSON.stringify({ v: 1, from: 'x', msg: { type: 'unknown' } }));
    fake.emit(JSON.stringify({ v: 1, from: 'x' }));
    fake.emit(JSON.stringify({ v: 1, from: 'inst-a', msg: { type: 'all', payload: { ch: 'ok' } } }));

    expect(seen).toHaveLength(1);
    expect(bus.stats.dropped).toBe(4);
    expect(bus.stats.received).toBe(1);
  });

  it('подписка без транспорта ничего не запускает', async () => {
    const bus = new EventBus({ deliver: vi.fn(), instanceId: 'inst-a' });
    await expect(bus.start()).resolves.toBe(false);
    expect(bus.distributed).toBe(false);
  });
});
