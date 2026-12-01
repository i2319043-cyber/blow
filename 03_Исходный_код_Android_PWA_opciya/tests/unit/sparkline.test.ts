import { describe, expect, it } from 'vitest';
import { SAMPLE_LIMIT, TickSampler, pushSample, sparklineGeometry } from '../../src/utils/sparkline';

describe('pushSample', () => {
  it('добавляет значение и не хранит лишнего', () => {
    let h = pushSample({}, 'EURUSD', 1.09);
    h = pushSample(h, 'EURUSD', 1.091);
    expect(h.EURUSD).toEqual([1.09, 1.091]);
  });

  it('повтор того же значения не дублируется', () => {
    let h = pushSample({}, 'EURUSD', 1.09);
    const same = pushSample(h, 'EURUSD', 1.09);
    expect(same).toBe(h);
    expect(same.EURUSD).toEqual([1.09]);
  });

  it('не портит другие инструменты', () => {
    let h = pushSample({}, 'EURUSD', 1.09);
    h = pushSample(h, 'XAUUSD', 3600);
    expect(h.EURUSD).toEqual([1.09]);
    expect(h.XAUUSD).toEqual([3600]);
  });

  it('обрезает хвост по лимиту', () => {
    let h: Record<string, number[]> = {};
    for (let i = 0; i < SAMPLE_LIMIT + 10; i++) h = pushSample(h, 'BTCUSD', 58000 + i);
    expect(h.BTCUSD).toHaveLength(SAMPLE_LIMIT);
    expect(h.BTCUSD[0]).toBe(58010);
    expect(h.BTCUSD[SAMPLE_LIMIT - 1]).toBe(58000 + SAMPLE_LIMIT + 9);
  });

  it('игнорирует NaN и бесконечность', () => {
    const h = pushSample({}, 'EURUSD', Number.NaN);
    expect(h.EURUSD).toBeUndefined();
    expect(pushSample({}, 'EURUSD', Number.POSITIVE_INFINITY).EURUSD).toBeUndefined();
  });
});

describe('TickSampler', () => {
  it('отдаёт снимок один раз — второй вызов молчит, пока нет новых тиков', () => {
    const sampler = new TickSampler();
    sampler.add('EURUSD', 1.09);
    expect(sampler.takeIfDirty()?.EURUSD).toEqual([1.09]);
    expect(sampler.takeIfDirty()).toBeNull();
  });

  it('повтор без изменений не поднимает флаг', () => {
    const sampler = new TickSampler();
    sampler.add('EURUSD', 1.09);
    sampler.takeIfDirty();
    sampler.add('EURUSD', 1.09);
    expect(sampler.takeIfDirty()).toBeNull();
  });

  it('копит сразу по всем инструментам', () => {
    const sampler = new TickSampler();
    sampler.add('EURUSD', 1.09);
    sampler.add('XAUUSD', 3600);
    sampler.add('EURUSD', 1.091);
    const snapshot = sampler.takeIfDirty()!;
    expect(snapshot.EURUSD).toEqual([1.09, 1.091]);
    expect(snapshot.XAUUSD).toEqual([3600]);
  });

  it('peek не сбрасывает флаг', () => {
    const sampler = new TickSampler();
    sampler.add('EURUSD', 1.09);
    expect(sampler.peek().EURUSD).toEqual([1.09]);
    expect(sampler.takeIfDirty()).not.toBeNull();
  });

  it('уважает лимит точек', () => {
    const sampler = new TickSampler();
    for (let i = 0; i < 5; i++) sampler.add('EURUSD', 1.09 + i * 0.001, 3);
    expect(sampler.peek().EURUSD).toHaveLength(3);
  });
});

describe('sparklineGeometry', () => {
  const W = 56;
  const H = 22;

  it('одна точка — рисовать нечего', () => {
    expect(sparklineGeometry([1.09], W, H)).toBeNull();
    expect(sparklineGeometry([], W, H)).toBeNull();
  });

  it('рост даёт тренд up и линию от левого нижнего к правому верхнему', () => {
    const geo = sparklineGeometry([1, 2, 3], W, H, 2)!;
    expect(geo.trend).toBe('up');
    expect(geo.d.startsWith('M2.00,')).toBe(true);
    expect(geo.lastY).toBeCloseTo(2, 5);
    expect(geo.lastX).toBeCloseTo(W - 2, 5);
  });

  it('падение даёт тренд down', () => {
    expect(sparklineGeometry([3, 2, 1], W, H)!.trend).toBe('down');
  });

  it('плоский ряд — тренд flat и линия по центру', () => {
    const geo = sparklineGeometry([1.09, 1.09, 1.09], W, H, 2)!;
    expect(geo.trend).toBe('flat');
    expect(geo.lastY).toBeCloseTo(2 + (H - 4) / 2, 5);
  });

  it('дрожание в последнем знаке не считается трендом', () => {
    expect(sparklineGeometry([1.09, 1.09000001], W, H)!.trend).toBe('flat');
  });

  it('заливка замыкается по нижней кромке', () => {
    const geo = sparklineGeometry([1, 2], W, H, 2)!;
    expect(geo.area.endsWith('Z')).toBe(true);
    expect(geo.area).toContain(`,${H - 2}`);
  });

  it('не выходит за пределы холста', () => {
    const geo = sparklineGeometry([5, 1, 9, 3], W, H, 2)!;
    const ys = [...geo.d.matchAll(/,(\d+\.\d+)/g)].map((m) => Number(m[1]));
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(2);
      expect(y).toBeLessThanOrEqual(H - 2);
    }
  });
});
