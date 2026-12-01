import { describe, expect, it } from 'vitest';
import { FEED_SILENCE_MS, feedState } from '../../src/utils/feedWatchdog';

const base = {
  deviceOnline: true,
  wsConnected: true,
  lastTickAt: 1_000_000,
  now: 1_000_500,
};

describe('feedState', () => {
  it('свежая котировка — проблем нет', () => {
    const s = feedState(base);
    expect(s.problem).toBeNull();
    expect(s.silent).toBe(false);
    expect(s.reason).toBeNull();
    expect(s.ageMs).toBe(500);
  });

  it('тишина дольше порога — поток считается мёртвым', () => {
    const s = feedState({ ...base, now: base.lastTickAt + FEED_SILENCE_MS + 1 });
    expect(s.problem).toBe('silent');
    expect(s.silent).toBe(true);
    expect(s.reason).toContain('не поступают');
  });

  it('ровно на пороге — ещё не обрыв', () => {
    const s = feedState({ ...base, now: base.lastTickAt + FEED_SILENCE_MS });
    expect(s.problem).toBeNull();
  });

  it('порог можно задать явно', () => {
    expect(feedState({ ...base, now: base.lastTickAt + 900, thresholdMs: 800 }).problem).toBe('silent');
  });

  it('без сети устройство виновато раньше, чем тишина', () => {
    const s = feedState({ ...base, deviceOnline: false, wsConnected: false });
    expect(s.problem).toBe('offline');
    expect(s.reason).toBe('Устройство без сети');
  });

  it('закрытый WebSocket — отдельная причина', () => {
    const s = feedState({ ...base, wsConnected: false });
    expect(s.problem).toBe('no-connection');
    expect(s.reason).toBe('Нет соединения с сервером');
    // Соединения нет — «тишиной» это называть нельзя: баннер другой.
    expect(s.silent).toBe(false);
  });

  it('котировок не было ни одной — это тишина, а не «свежая цена»', () => {
    const s = feedState({ ...base, lastTickAt: 0 });
    expect(s.problem).toBe('silent');
    expect(s.ageMs).toBe(Number.POSITIVE_INFINITY);
  });

  it('часы, ушедшие назад, не дают отрицательного возраста', () => {
    const s = feedState({ ...base, now: base.lastTickAt - 5_000 });
    expect(s.ageMs).toBe(0);
    expect(s.problem).toBeNull();
  });
});
