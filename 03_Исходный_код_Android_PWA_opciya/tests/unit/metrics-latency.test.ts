/**
 * Гистограмма задержек и сводка p95 (v3.36).
 *
 * Зачем отдельный файл: до v3.36 в `/metrics` были только `_sum` и `_count` —
 * среднее. Среднее прячет хвост: одна запись прогноза на 1,6 с в потоке из сотни
 * быстрых запросов почти не двигает среднее, а человек её видит. Поэтому здесь
 * проверяется именно то, чем p95 и берётся — кумулятивные бакеты и квантили,
 * плюс окно, по которому их считает `/status`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DURATION_BUCKETS, MetricsRegistry, quantile } from '../../server/metrics.js';

let registry: MetricsRegistry;

beforeEach(() => {
  registry = new MetricsRegistry();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('гистограмма длительности', () => {
  it('бакеты кумулятивные, как требует exposition-формат', () => {
    registry.observeRequest('GET', '/api/v1/health', 200, 3); // 0.003 c
    registry.observeRequest('GET', '/api/v1/health', 200, 30); // 0.03 c
    registry.observeRequest('POST', '/api/v1/forecasts', 201, 300); // 0.3 c

    const text = registry.render();
    const bucket = (route: string, le: string) => {
      const match = text.match(
        new RegExp(
          `opciya_http_request_duration_seconds_bucket\\{route="${route}",le="${le.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\} (\\d+)`,
        ),
      );
      return match ? Number(match[1]) : -1;
    };

    expect(bucket('/api/v1/health', '0.005')).toBe(1);
    expect(bucket('/api/v1/health', '0.025')).toBe(1);
    expect(bucket('/api/v1/health', '0.05')).toBe(2);
    expect(bucket('/api/v1/health', '0.25')).toBe(2);
    expect(bucket('/api/v1/health', '+Inf')).toBe(2);
    expect(bucket('/api/v1/forecasts', '0.25')).toBe(0);
    expect(bucket('/api/v1/forecasts', '0.5')).toBe(1);
  });

  it('объявляет histogram один раз, а не как counter', () => {
    registry.observeRequest('GET', '/api/v1/health', 200, 5);
    const text = registry.render();
    expect(text.match(/# TYPE opciya_http_request_duration_seconds histogram/g)).toHaveLength(1);
    expect(text).toContain('opciya_http_request_duration_seconds_count{route="/api/v1/health"} 1');
    expect(text).toContain('+Inf');
    // Среднее больше не живёт отдельными «counter»-сериями
    expect(text).not.toContain('# TYPE opciya_http_request_duration_seconds_sum');
  });

  it('замер ровно на границе бакета попадает в него', () => {
    registry.observeRequest('GET', '/a', 200, DURATION_BUCKETS[0] * 1000);
    const text = registry.render();
    expect(text).toContain(
      `opciya_http_request_duration_seconds_bucket{route="/a",le="${DURATION_BUCKETS[0]}"} 1`,
    );
  });
});

describe('квантили и сводка', () => {
  it('считает p50/p95/p99 по ближайшему рангу', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(quantile(sorted, 0.5)).toBe(50);
    expect(quantile(sorted, 0.95)).toBe(95);
    expect(quantile(sorted, 0.99)).toBe(99);
    expect(quantile([], 0.95)).toBe(0);
    expect(quantile([7], 0.95)).toBe(7);
  });

  it('сводка сортирует маршруты по p95 и ограничивает длину', () => {
    for (let i = 0; i < 20; i += 1) registry.observeRequest('GET', '/fast', 200, 2);
    for (let i = 0; i < 20; i += 1) registry.observeRequest('GET', '/slow', 200, 400);
    registry.observeRequest('GET', '/middle', 200, 60);

    const rows = registry.latencySnapshot(5 * 60_000, 2);
    expect(rows).toHaveLength(2);
    expect(rows[0].route).toBe('/slow');
    expect(rows[0].p95).toBe(400);
    expect(rows[0].count).toBe(20);
    expect(rows[1].route).toBe('/middle');
    expect(rows[1].p95).toBe(60);
  });

  it('выбрасывает замеры старше окна', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T10:00:00Z'));
    registry.observeRequest('GET', '/old', 200, 900);
    expect(registry.latencySnapshot().map((r) => r.route)).toContain('/old');

    vi.setSystemTime(new Date('2026-11-29T10:06:00Z')); // +6 минут
    expect(registry.latencySnapshot().map((r) => r.route)).not.toContain('/old');
  });

  it('длинная выборка не растёт бесконечно', () => {
    for (let i = 0; i < 1000; i += 1) registry.observeRequest('GET', '/burst', 200, 5);
    const row = registry.latencySnapshot()[0];
    expect(row.count).toBeLessThanOrEqual(400);
    // Гистограмма при этом считает все замеры
    expect(registry.render()).toContain(
      'opciya_http_request_duration_seconds_count{route="/burst"} 1000',
    );
  });
});
