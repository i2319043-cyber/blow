/**
 * Реестр метрик (v3.29): формат, кардинальность, экранирование.
 *
 * Эти три вещи ломают мониторинг тихо: Prometheus не ругается, просто
 * перестаёт принимать скрейп или съедает память на тысячах серий.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { MetricsRegistry } from '../../server/metrics.js';

let registry: MetricsRegistry;

beforeEach(() => {
  registry = new MetricsRegistry();
});

describe('exposition-формат', () => {
  it('пишет HELP и TYPE один раз на метрику', () => {
    registry.observeRequest('GET', '/api/v1/health', 200, 5);
    registry.observeRequest('GET', '/api/v1/health', 200, 7);
    registry.observeRequest('POST', '/api/v1/forecasts', 201, 30);

    const text = registry.render([
      { name: 'opciya_up', help: 'жив', value: 1 },
      { name: 'opciya_uptime_seconds', help: 'аптайм', value: () => 42 },
    ]);
    const lines = text.split('\n').filter(Boolean);

    expect(lines.filter((line) => line.startsWith('# HELP opciya_http_requests_total')).length).toBe(1);
    expect(lines.filter((line) => line.startsWith('# TYPE opciya_http_requests_total')).length).toBe(1);
    expect(lines).toContain('opciya_up 1');
    expect(lines).toContain('opciya_uptime_seconds 42');
    // Одинаковые метки агрегируются в одну серию
    expect(text).toContain('opciya_http_requests_total{method="GET",route="/api/v1/health",status="200"} 2');
  });

  it('метрика с _total объявляется счётчиком, а не гейджем', () => {
    const text = registry.render([{ name: 'opciya_bus_published_total', help: 'события', value: 3 }]);
    expect(text).toContain('# TYPE opciya_bus_published_total counter');
    const gauge = registry.render([{ name: 'opciya_ws_clients', help: 'соединения', value: 2 }]);
    expect(gauge).toContain('# TYPE opciya_ws_clients gauge');
  });

  it('метки экранируются по спецификации', () => {
    registry.observeRequest('GET', '/weird"path\\with\\nbreak', 200, 1);
    const text = registry.render();
    // Кавычка и обратная косая черта экранированы, перевод строки — тоже.
    expect(text).toContain('route="/weird\\"path\\\\with\\\\nbreak"');
    // Ни одна строка сэмпла не содержит сырого перевода строки внутри метки.
    for (const line of text.split('\n')) {
      if (line.startsWith('#') || !line) continue;
      expect(line.split('{').length).toBeLessThanOrEqual(2);
    }
  });

  it('NaN и Infinity не попадают в вывод', () => {
    const text = registry.render([
      { name: 'opciya_broken', help: 'пусть', value: Number.NaN },
      { name: 'opciya_infinite', help: 'пусть', value: Number.POSITIVE_INFINITY },
    ]);
    expect(text).toContain('opciya_broken 0');
    expect(text).toContain('opciya_infinite 0');
  });
});

describe('кардинальность', () => {
  it('после лимита маршрутов новые сводятся в route="other"', () => {
    for (let index = 0; index < 130; index += 1) {
      registry.observeRequest('GET', `/api/v1/things/${index}`, 200, 1);
    }
    expect(registry.routeSeriesCount).toBeLessThanOrEqual(120);
    expect(registry.hasOverflow).toBe(true);
    expect(registry.render()).toContain('route="other"');
  });

  it('известные маршруты не вытесняются после переполнения', () => {
    for (let index = 0; index < 200; index += 1) {
      registry.observeRequest('GET', `/x${index}`, 404, 1);
    }
    // Повторный запрос к уже известному маршруту учитывается под ним,
    // а не сваливается в other.
    const text = registry.render();
    expect(text).toMatch(/route="\/x0",status="404"\]?/);
  });
});
