/**
 * Служебные экраны `/status` и `/metrics` (v3.29).
 *
 * Проверяем не только «200 ок», а три вещи, из-за которых такие страницы
 * обычно и подводят:
 *  • страница не отдаёт секретов и имён — её по умолчанию открывают с телефона;
 *  • формат метрик соответствует exposition-формату (иначе Prometheus молча
 *    отвергнет скрейп, а не покажет ошибку);
 *  • токен-защита работает во всех трёх видах: query, Bearer и заголовок.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startQaServer, type QaServer } from './harness.js';

let server: QaServer;

beforeAll(async () => {
  server = await startQaServer({ env: { SESSION_SECRET: 'status-metrics-secret-0123456789' } });
});

afterAll(async () => {
  await server?.stop();
});

describe('/status', () => {
  it('отдаётся как HTML для человека и содержит ключевые проверки', async () => {
    const response = await fetch(`${server.base}/status`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    const html = await response.text();

    expect(html).toContain('ОПЦИЯ');
    expect(html).toContain('состояние сервера');
    // Компоненты проверок
    for (const title of ['Хранилище', 'Котировки', 'Журнал операций', 'Лимиты запросов', 'Память процесса']) {
      expect(html).toContain(title);
    }
    // Ничего секретного: ни секрета сессий, ни хешей паролей, ни токенов.
    expect(html).not.toContain('status-metrics-secret-0123456789');
    expect(html).not.toContain('passwordHash');
    expect(html).not.toContain('scrypt$');
  });

  it('JSON-версия годится для мониторинга и повторяет ту же модель', async () => {
    const response = await fetch(`${server.base}/status.json`);
    expect(response.status).toBe(200);
    const model = await response.json();

    expect(model.app).toBe('Опция');
    expect(typeof model.version).toBe('string');
    expect(['ok', 'warn', 'fail']).toContain(model.overall);
    expect(Array.isArray(model.checks)).toBe(true);
    expect(model.checks.length).toBeGreaterThanOrEqual(8);
    for (const check of model.checks) {
      expect(['ok', 'warn', 'fail']).toContain(check.status);
      expect(typeof check.title).toBe('string');
      expect(typeof check.detail).toBe('string');
    }
    // Хранилище в тестовом харнессе — json, и он обязан быть на запись.
    const storage = model.checks.find((check: { id: string }) => check.id === 'storage');
    expect(storage.status).toBe('ok');
  });

  it('показывает p95 по маршрутам за последние 5 минут', async () => {
    // Нагреваем замеры: без запросов окно пустое и раздел честно пишет «нет замеров».
    await fetch(`${server.base}/api/v1/health`);
    await fetch(`${server.base}/api/v1/instruments`);

    const model = await (await fetch(`${server.base}/status.json`)).json();
    expect(Array.isArray(model.latency)).toBe(true);
    const row = model.latency.find((r: { route: string }) => r.route === '/api/v1/health');
    expect(row, 'маршрут /api/v1/health должен быть в сводке').toBeTruthy();
    expect(row.count).toBeGreaterThan(0);
    for (const key of ['p50', 'p95', 'p99', 'max']) {
      expect(typeof row[key]).toBe('number');
      expect(row[key]).toBeGreaterThanOrEqual(0);
    }
    expect(row.p99).toBeGreaterThanOrEqual(row.p50);

    const html = await (await fetch(`${server.base}/status`)).text();
    expect(html).toContain('Задержки запросов');
    expect(html).toContain('/api/v1/health');
  });

  it('журнал и данные считаются по реальному хранилищу', async () => {
    const model = await (await fetch(`${server.base}/status.json`)).json();
    const ledger = model.checks.find((check: { id: string }) => check.id === 'ledger');
    const data = model.checks.find((check: { id: string }) => check.id === 'data');
    expect(ledger.status).toBe('ok');
    expect(ledger.detail).toMatch(/записей/);
    expect(data.detail).toMatch(/пользователей \d+/);
  });
});

describe('/metrics', () => {
  it('отдаёт корректный exposition-формат', async () => {
    // Нагреваем счётчики настоящими запросами.
    await fetch(`${server.base}/api/v1/health`);
    await fetch(`${server.base}/api/v1/instruments`);
    await fetch(`${server.base}/api/v1/no-such-route`);

    const response = await fetch(`${server.base}/metrics`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    const text = await response.text();

    const lines = text.split('\n').filter(Boolean);
    let samples = 0;
    for (const line of lines) {
      if (line.startsWith('# HELP ')) {
        expect(line.length).toBeGreaterThan(8);
        continue;
      }
      if (line.startsWith('# TYPE ')) {
        const [, , name, type] = line.split(/\s+/);
        expect(name).toMatch(/^[a-zA-Z_:][a-zA-Z0-9_:]*$/);
        expect(['counter', 'gauge', 'histogram', 'summary']).toContain(type);
        continue;
      }
      // Сэмпл: имя{метки} значение — значение обязано быть числом.
      const match = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^}]*\})? (-?[0-9.eE+]+)$/);
      expect(match, `строка не по формату: ${line}`).not.toBeNull();
      samples += 1;
    }
    expect(samples).toBeGreaterThan(10);

    // Обязательный минимум для алертов.
    for (const metric of [
      'opciya_up 1',
      'opciya_uptime_seconds',
      'opciya_ws_clients',
      'opciya_users_total',
      'opciya_bus_redis',
      'opciya_rate_limit_redis',
      'opciya_tick_age_seconds',
      'opciya_process_heap_bytes',
    ]) {
      expect(text).toContain(metric);
    }

    // Гистограмма длительности (v3.36): бакеты с le, обязательный +Inf и
    // объявление histogram — иначе p95 из метрик не посчитать.
    expect(text).toContain('# TYPE opciya_http_request_duration_seconds histogram');
    expect(text).toMatch(
      /opciya_http_request_duration_seconds_bucket\{route="\/api\/v1\/health",le="0\.05"\} \d+/,
    );
    expect(text).toMatch(
      /opciya_http_request_duration_seconds_bucket\{route="\/api\/v1\/health",le="\+Inf"\} \d+/,
    );
    expect(text).toMatch(/opciya_http_request_duration_seconds_sum\{route="\/api\/v1\/health"\} [0-9.e-]+/);

    // Счётчики HTTP: шаблон маршрута, а не конкретный URL.
    expect(text).toMatch(/opciya_http_requests_total\{method="GET",route="\/api\/v1\/health",status="200"\} \d+/);
    // Сам скрейп не должен попадать в статистику запросов.
    expect(text).not.toContain('route="/metrics"');
  });

  it('счётчик растёт от запросов, а не показывает константу', async () => {
    const read = async () => {
      const text = await (await fetch(`${server.base}/metrics`)).text();
      const match = text.match(
        /opciya_http_requests_total\{method="GET",route="\/api\/v1\/instruments",status="200"\} (\d+)/,
      );
      return match ? Number(match[1]) : 0;
    };
    const before = await read();
    await fetch(`${server.base}/api/v1/instruments`);
    const after = await read();
    expect(after).toBe(before + 1);
  });
});

describe('защита токеном', () => {
  let guarded: QaServer;

  beforeAll(async () => {
    guarded = await startQaServer({
      env: { STATUS_TOKEN: 'status-token-123', METRICS_TOKEN: 'metrics-token-456' },
    });
  });

  afterAll(async () => {
    await guarded?.stop();
  });

  it('без токена отдаёт 401', async () => {
    expect((await fetch(`${guarded.base}/status`)).status).toBe(401);
    expect((await fetch(`${guarded.base}/status.json`)).status).toBe(401);
    expect((await fetch(`${guarded.base}/metrics`)).status).toBe(401);
  });

  it('принимает токен в query, Bearer и заголовке', async () => {
    expect((await fetch(`${guarded.base}/status.json?token=status-token-123`)).status).toBe(200);
    expect(
      (
        await fetch(`${guarded.base}/status.json`, {
          headers: { authorization: 'Bearer status-token-123' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${guarded.base}/status`, {
          headers: { 'x-status-token': 'status-token-123' },
        })
      ).status,
    ).toBe(200);

    expect((await fetch(`${guarded.base}/metrics?token=metrics-token-456`)).status).toBe(200);
    // Чужой токен не подходит
    expect((await fetch(`${guarded.base}/metrics?token=status-token-123`)).status).toBe(401);
  });
});
