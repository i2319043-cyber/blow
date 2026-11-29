/**
 * Перезапуск узла посреди прогноза (Этап 5, нагрузочный сценарий «до 1000
 * пользователей»: деплой/обновление/сон машины).
 *
 * Правило: если первый валидный тик после экспирации пришёл позже
 * `max_settlement_delay` (3 с для 30-секундного срока), считать исход по цене
 * пробуждения нельзя — прогноз аннулируется (VOIDED) с возвратом баллов.
 * Без этого «сервер ушёл в сон на минуту» давало бы пользователю случайный
 * выигрыш или проигрыш по чужой цене.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApi, sleep, startQaServer, type QaServer, type Session } from './harness.js';

let server: QaServer;
let api: ReturnType<typeof makeApi>;
let user: Session;
let dataDir: string;

beforeAll(async () => {
  server = await startQaServer();
  dataDir = server.dataDir;
  api = makeApi(server.base);
  await api('/api/v1/system/mode', { body: { feedMode: 'DEMO_SIM' } });
  user = await login(api, `qa-restart-${Math.random().toString(36).slice(2, 8)}@opciya.local`);
});

afterAll(async () => {
  await server?.stop();
});

describe('перезапуск сервера во время прогноза', () => {
  it('прогноз переживает рестарт и аннулируется с возвратом, а не считается по цене пробуждения', async () => {
    const opened = await api<{ forecast: any; balance: number }>('/api/v1/forecasts', {
      token: user.token,
      body: {
        clientRequestId: `restart-${Date.now()}`,
        symbol: 'EUR/USD',
        direction: 'HIGHER',
        durationSec: 30,
        stake: 250,
      },
    });
    expect(opened.status).toBe(201);
    const forecastId = opened.data.forecast.id;
    const balanceAfterOpen = opened.data.balance;

    // Даём стору записать снимок (запись отложенная), затем «деплой».
    await sleep(1_500);
    await server.stop();

    // Узел лежит дольше, чем срок прогноза + max_settlement_delay.
    await sleep(33_000);

    // Тот же каталог данных, новый процесс и порт.
    server = await startQaServer({ dataDir });
    api = makeApi(server.base);
    await api('/api/v1/system/mode', { body: { feedMode: 'DEMO_SIM' } });

    const deadline = Date.now() + 20_000;
    let settled: any = null;
    while (Date.now() < deadline && !settled) {
      const hist = await api<{ forecasts: any[] }>('/api/v1/forecasts/history?limit=50', {
        token: user.token,
      });
      const found = hist.data.forecasts.find((f) => f.id === forecastId);
      if (found && found.status !== 'OPEN' && found.status !== 'SETTLING') settled = found;
      else await sleep(500);
    }

    expect(settled, 'прогноз не найден после рестарта').not.toBeNull();
    expect(settled.status).toBe('VOIDED');
    expect(settled.netDelta).toBe(0);
    expect(settled.payoutAmount).toBe(250);

    const ledger = await api<{ balance: number; reconciliationSum: number; integrityOk: boolean }>(
      '/api/v1/account/ledger',
      { token: user.token },
    );
    expect(ledger.data.integrityOk).toBe(true);
    expect(ledger.data.balance).toBe(balanceAfterOpen + 250);
    expect(ledger.data.balance).toBe(ledger.data.reconciliationSum);
  });
});
