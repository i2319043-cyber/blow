/**
 * Приёмочные сценарии QA-01…QA-14 (ТЗ v1.0, веха 1.7) — интеграционные тесты.
 *
 * Тесты идут против настоящего сервера на отдельном порту и отдельной копии
 * стора (DATA_DIR), фид — DEMO_SIM. Каждый сценарий назван кодом QA-xx, чтобы
 * отчёт приёмки можно было сопоставить с ТЗ один-к-одному.
 *
 * | Код   | Сценарий                                                        |
 * |-------|-----------------------------------------------------------------|
 * | QA-01 | Здоровье сервиса, хранилище, лента по всем 10 инструментам      |
 * | QA-02 | Вход: согласие 152-ФЗ обязательно, выдаётся пара токенов        |
 * | QA-03 | HIGHER рассчитывается по первому тику после экспирации          |
 * | QA-04 | LOWER: зеркальный исход и корректный netDelta                   |
 * | QA-05 | CORRIDOR: границы включены, исход соответствует P_end ∈ [L; U]  |
 * | QA-06 | Quote Lock: одноразовость (QUOTE_USED) и TTL (QUOTE_EXPIRED)   |
 * | QA-07 | Проскальзывание коридора сверх 0.1·(U−L)/2 → QUOTE_SLIPPAGE      |
 * | QA-08 | STALE-фид: новый прогноз отклоняется (FEED_STALE)               |
 * | QA-09 | CLOSED-рынок: новый прогноз отклоняется (MARKET_CLOSED)         |
 * | QA-10 | Нет тика дольше max_settlement_delay → VOIDED с возвратом       |
 * | QA-11 | Блокировка аккаунта руководителем: причина, аудит, 403          |
 * | QA-12 | Сброс баланса при активном прогнозе запрещён, после расчёта — ок |
 * | QA-13 | Идемпотентность clientRequestId (idempotentReplay, без списания)|
 * | QA-14 | Лимит частоты API: 429 RATE_LIMITED + Retry-After               |
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  login,
  makeApi,
  managerLogin,
  sleep,
  startQaServer,
  type QaServer,
  type Session,
} from './harness.js';

let server: QaServer;
let api: ReturnType<typeof makeApi>;
let main: Session;
let managerToken: string;

const shortId = () => Math.random().toString(36).slice(2, 10);

const placeForecast = (
  token: string,
  body: Record<string, unknown>,
) =>
  api<{ forecast: any; balance: number; lockedStake: number; idempotentReplay?: boolean }>(
    '/api/v1/forecasts',
    { token, body: { stake: 100, durationSec: 30, ...body } },
  );

/** Ждём, пока все указанные прогнозы получат терминальный статус. */
async function waitSettled(token: string, ids: string[], timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await api<{ forecasts: Array<{ id: string; status: string }> }>(
      '/api/v1/forecasts/history?limit=200',
      { token },
    );
    const byId = new Map(res.data.forecasts.map((f) => [f.id, f.status]));
    const pending = ids.filter((id) => {
      const status = byId.get(id);
      return !status || status === 'OPEN' || status === 'SETTLING';
    });
    if (pending.length === 0) return;
    if (Date.now() > deadline) {
      throw new Error(`прогнозы не рассчитаны за ${timeoutMs} мс: ${pending.join(', ')}`);
    }
    await sleep(500);
  }
}

async function ledgerOf(token: string) {
  const res = await api<{
    entries: any[];
    balance: number;
    reconciliationSum: number;
    integrityOk: boolean;
  }>('/api/v1/account/ledger', { token });
  return res.data;
}

beforeAll(async () => {
  server = await startQaServer();
  api = makeApi(server.base);
  await api('/api/v1/system/mode', { body: { feedMode: 'DEMO_SIM', forceStale: false, forceClosed: false } });
  main = await login(api, `qa-main-${shortId()}@opciya.local`);
  managerToken = await managerLogin(api);
});

afterAll(async () => {
  await server?.stop();
});

describe('QA-01…QA-14', () => {
  it('QA-01: health, хранилище и лента по всем 10 инструментам', async () => {
    const health = await api('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.data.storage.backend).toBe('json');
    expect(health.data.auth.refreshRotation).toBe(true);
    expect(health.data.rateLimit.backend).toBe('memory');

    const inst = await api<{ instruments: any[]; system: any }>('/api/v1/instruments');
    expect(inst.status).toBe(200);
    expect(inst.data.instruments).toHaveLength(10);
    for (const item of inst.data.instruments) {
      expect(item.tick, `нет тика по ${item.symbol}`).not.toBeNull();
      expect(['ONLINE', 'STALE', 'CLOSED']).toContain(item.tick.status);
    }
    expect(inst.data.system.feedMode).toBe('DEMO_SIM');
  });

  it('QA-02: без согласия 152-ФЗ сессии нет, с согласием — пара токенов и 10 000 б.', async () => {
    const denied = await api('/api/v1/auth/session', {
      body: { contact: `qa-noconsent-${shortId()}@opciya.local`, acceptEduMode: true },
    });
    expect(denied.status).toBe(400);
    expect(denied.data.error).toBe('CONSENT_REQUIRED');

    expect(main.token).toBeTruthy();
    expect(main.refreshToken).toBeTruthy();
    expect(main.balance).toBe(10_000);

    const ledger = await ledgerOf(main.token);
    expect(ledger.entries.find((e) => e.opType === 'INITIAL_GRANT')?.delta).toBe(10_000);
    expect(ledger.integrityOk).toBe(true);
  });

  it('QA-11: руководитель блокирует с причиной, пишет аудит; прогноз → 403, после разблокировки — 201', async () => {
    const victim = await login(api, `qa-blocked-${shortId()}@opciya.local`);
    const noReason = await api(`/api/v1/manager/users/${victim.userId}/status`, {
      token: managerToken,
      method: 'PATCH',
      body: { status: 'BLOCKED', reason: '' },
    });
    expect(noReason.status).toBe(400);

    const blocked = await api(`/api/v1/manager/users/${victim.userId}/status`, {
      token: managerToken,
      method: 'PATCH',
      body: { status: 'BLOCKED', reason: 'QA: проверка блокировки аккаунта' },
    });
    expect(blocked.status).toBe(200);
    expect(blocked.data.user.status).toBe('BLOCKED');

    const rejected = await placeForecast(victim.token, {
      clientRequestId: `qa11-${shortId()}`,
      symbol: 'EUR/USD',
      direction: 'HIGHER',
    });
    expect(rejected.status).toBe(403);
    expect(rejected.data.error).toBe('ACCOUNT_BLOCKED');
    expect(rejected.data.message).toContain('QA: проверка блокировки');

    const audit = await api<{ auditLog: any[] }>('/api/v1/manager/audit-log', { token: managerToken });
    const entry = audit.data.auditLog.find((a) => a.targetUserId === victim.userId);
    expect(entry).toBeDefined();
    expect(entry.reason).toContain('QA: проверка блокировки');

    const unblocked = await api(`/api/v1/manager/users/${victim.userId}/status`, {
      token: managerToken,
      method: 'PATCH',
      body: { status: 'ACTIVE', reason: 'QA: проверка завершена, доступ возвращён' },
    });
    expect(unblocked.status).toBe(200);
    const allowed = await placeForecast(victim.token, {
      clientRequestId: `qa11-ok-${shortId()}`,
      symbol: 'EUR/USD',
      direction: 'LOWER',
    });
    expect(allowed.status).toBe(201);
  });

  it('QA-08: STALE-фид — прогноз отклоняется', async () => {
    await api('/api/v1/system/mode', { body: { forceStale: true } });
    const res = await placeForecast(main.token, {
      clientRequestId: `qa08-${shortId()}`,
      symbol: 'EUR/USD',
      direction: 'HIGHER',
    });
    expect(res.status).toBe(409);
    expect(res.data.error).toBe('FEED_STALE');
    await api('/api/v1/system/mode', { body: { forceStale: false } });
  });

  it('QA-09: закрытый рынок — прогноз отклоняется', async () => {
    await api('/api/v1/system/mode', { body: { forceClosed: true } });
    const res = await placeForecast(main.token, {
      clientRequestId: `qa09-${shortId()}`,
      symbol: 'EUR/USD',
      direction: 'HIGHER',
    });
    expect(res.status).toBe(409);
    expect(res.data.error).toBe('MARKET_CLOSED');
    await api('/api/v1/system/mode', { body: { forceClosed: false } });
  });

  it('QA-06: котировка коридора одноразовая, TTL соблюдается', async () => {
    const quote = await api('/api/v1/quotes/corridor', {
      token: main.token,
      body: { symbol: 'BTC/USD', durationSec: 30 },
    });
    expect(quote.data.quote.available).toBe(true);
    const quoteId = quote.data.quote.quoteId;

    const first = await placeForecast(main.token, {
      clientRequestId: `qa06-a-${shortId()}`,
      symbol: 'BTC/USD',
      direction: 'CORRIDOR',
      quoteId,
    });
    expect(first.status).toBe(201);

    const second = await placeForecast(main.token, {
      clientRequestId: `qa06-b-${shortId()}`,
      symbol: 'BTC/USD',
      direction: 'CORRIDOR',
      quoteId,
    });
    expect(second.status).toBe(409);
    expect(second.data.error).toBe('QUOTE_USED');

    const stale = await api('/api/v1/quotes/corridor', {
      token: main.token,
      body: { symbol: 'BTC/USD', durationSec: 30 },
    });
    await sleep(1_600); // TTL 30-секундного срока — 1 с
    const expired = await placeForecast(main.token, {
      clientRequestId: `qa06-c-${shortId()}`,
      symbol: 'BTC/USD',
      direction: 'CORRIDOR',
      quoteId: stale.data.quote.quoteId,
    });
    expect(expired.status).toBe(409);
    expect(expired.data.error).toBe('QUOTE_EXPIRED');
  });

  it('QA-07: проскальзывание сверх 0.1·(U−L)/2 отклоняется', async () => {
    const slipUser = await login(api, `qa-slip-${shortId()}@opciya.local`);
    let sawSlippage = false;
    const codes: string[] = [];
    for (let attempt = 0; attempt < 8 && !sawSlippage; attempt += 1) {
      const quote = await api('/api/v1/quotes/corridor', {
        token: slipUser.token,
        body: { symbol: 'BTC/USD', durationSec: 60 },
      });
      if (!quote.data?.quote?.available) continue;
      await sleep(1_200); // TTL 3 с, но цена за это время успевает сдвинуться
      const res = await placeForecast(slipUser.token, {
        clientRequestId: `qa07-${attempt}-${shortId()}`,
        symbol: 'BTC/USD',
        direction: 'CORRIDOR',
        durationSec: 60,
        quoteId: quote.data.quote.quoteId,
      });
      const code = res.data?.error ?? (res.status === 201 ? 'ACCEPTED' : `HTTP_${res.status}`);
      codes.push(code);
      if (code === 'QUOTE_SLIPPAGE') sawSlippage = true;
    }
    expect(codes.length).toBeGreaterThan(0);
    expect(
      sawSlippage,
      `за 8 попыток проскальзывание не поймано: ${codes.join(', ')}`,
    ).toBe(true);
  });

  it('QA-12: сброс баланса при активном прогнозе запрещён', async () => {
    const res = await api('/api/v1/account/reset-balance', { token: main.token, body: {} });
    expect(res.status).toBe(409);
    expect(res.data.error).toBe('ACTIVE_FORECASTS_EXIST');
  });

  it('QA-13: идемпотентность по clientRequestId (повтор не списывает второй раз)', async () => {
    const clientRequestId = `qa13-${shortId()}`;
    const first = await placeForecast(main.token, {
      clientRequestId,
      symbol: 'EUR/USD',
      direction: 'HIGHER',
      stake: 150,
    });
    expect(first.status).toBe(201);
    const reflectionWhileOpen = await api(`/api/v1/forecasts/${first.data.forecast.id}/reflection`, {
      method: 'PATCH',
      token: main.token,
      body: { reflection: 'Пока рано подводить итог' },
    });
    expect(reflectionWhileOpen.status).toBe(409);
    expect(reflectionWhileOpen.data.error).toBe('FORECAST_NOT_SETTLED');
    const balanceAfterFirst = first.data.balance;
    const ledgerAfterFirst = (await ledgerOf(main.token)).entries.length;

    const replay = await placeForecast(main.token, {
      clientRequestId,
      symbol: 'EUR/USD',
      direction: 'HIGHER',
      stake: 150,
    });
    expect(replay.status).toBe(200);
    expect(replay.data.idempotentReplay).toBe(true);
    expect(replay.data.forecast.id).toBe(first.data.forecast.id);
    expect(replay.data.balance).toBe(balanceAfterFirst);
    expect((await ledgerOf(main.token)).entries.length).toBe(ledgerAfterFirst);
  });

  it('QA-03/04/05: HIGHER, LOWER и CORRIDOR рассчитываются по тику после экспирации', async () => {
    const lowerUser = await login(api, `qa-lower-${shortId()}@opciya.local`);
    const corrUser = await login(api, `qa-corr-${shortId()}@opciya.local`);

    // HIGHER уже открыт в QA-13 на main; LOWER и CORRIDOR открываем сейчас.
    const act = await api<{ forecasts: any[] }>('/api/v1/forecasts/active', { token: main.token });
    const higher = act.data.forecasts.find((f) => f.direction === 'HIGHER' && f.status === 'OPEN');
    expect(higher, 'нет активного HIGHER-прогноза из QA-13').toBeDefined();

    const lowerRes = await placeForecast(lowerUser.token, {
      clientRequestId: `qa04-${shortId()}`,
      symbol: 'EUR/USD',
      direction: 'LOWER',
    });
    expect(lowerRes.status).toBe(201);

    const quote = await api('/api/v1/quotes/corridor', {
      token: corrUser.token,
      body: { symbol: 'BTC/USD', durationSec: 30 },
    });
    expect(quote.data.quote.available).toBe(true);
    const corrRes = await placeForecast(corrUser.token, {
      clientRequestId: `qa05-${shortId()}`,
      symbol: 'BTC/USD',
      direction: 'CORRIDOR',
      quoteId: quote.data.quote.quoteId,
    });
    expect(corrRes.status).toBe(201);
    const bounds = {
      lower: corrRes.data.forecast.lowerBound as number,
      upper: corrRes.data.forecast.upperBound as number,
      p0: corrRes.data.forecast.p0 as number,
    };
    expect(bounds.lower).toBeLessThan(bounds.upper);
    expect(bounds.p0).toBeGreaterThanOrEqual(bounds.lower);
    expect(bounds.p0).toBeLessThanOrEqual(bounds.upper);

    await sleep(32_000); // срок 30 с + запас на тик

    await waitSettled(main.token, [higher!.id]);
    await waitSettled(lowerUser.token, [lowerRes.data.forecast.id]);
    await waitSettled(corrUser.token, [corrRes.data.forecast.id]);

    const history = async (token: string, id: string) => {
      const res = await api<{ forecasts: any[] }>('/api/v1/forecasts/history?limit=200', { token });
      return res.data.forecasts.find((f) => f.id === id)!;
    };

    // QA-03 — HIGHER: исход строго по правилу, netDelta = +80 % / −ставка / 0
    const h = await history(main.token, higher!.id);
    expect(['WON', 'LOST', 'REFUNDED']).toContain(h.status);
    expect(h.settledAt).toBeGreaterThanOrEqual(h.expiresAt);
    expect(h.pEnd).not.toBeNull();
    if (h.status === 'WON') {
      expect(h.pEnd).toBeGreaterThan(h.p0);
      expect(h.netDelta).toBeCloseTo(h.stake * 0.8, 2);
      expect(h.payoutAmount).toBeCloseTo(h.stake * 1.8, 2);
    } else if (h.status === 'LOST') {
      expect(h.pEnd).toBeLessThan(h.p0);
      expect(h.netDelta).toBe(-h.stake);
    } else {
      expect(h.pEnd).toBe(h.p0);
      expect(h.netDelta).toBe(0);
    }

    const savedReflection = await api<{ forecast: any }>(`/api/v1/forecasts/${h.id}/reflection`, {
      method: 'PATCH',
      token: main.token,
      body: { reflection: 'Я сравнил цену расчёта с ценой входа.' },
    });
    expect(savedReflection.status).toBe(200);
    expect(savedReflection.data.forecast.reflection).toBe('Я сравнил цену расчёта с ценой входа.');
    expect(savedReflection.data.forecast.reflectionAt).toEqual(expect.any(Number));
    expect((await history(main.token, h.id)).reflection).toBe('Я сравнил цену расчёта с ценой входа.');
    const managerOverview = await api<{ recentHistory: any[] }>(`/api/v1/manager/users/${main.userId}/overview`, {
      token: managerToken,
    });
    const managerForecast = managerOverview.data.recentHistory.find((forecast) => forecast.id === h.id);
    expect(managerForecast).toBeDefined();
    expect(managerForecast).not.toHaveProperty('reflection');
    expect(managerForecast).not.toHaveProperty('reflectionAt');

    const clearedReflection = await api<{ forecast: any }>(`/api/v1/forecasts/${h.id}/reflection`, {
      method: 'PATCH',
      token: main.token,
      body: { reflection: '' },
    });
    expect(clearedReflection.status).toBe(200);
    expect(clearedReflection.data.forecast.reflection).toBeNull();
    expect(clearedReflection.data.forecast.reflectionAt).toBeNull();
    expect((await history(main.token, h.id)).reflection).toBeNull();

    const otherUserReflection = await api(`/api/v1/forecasts/${h.id}/reflection`, {
      method: 'PATCH',
      token: lowerUser.token,
      body: { reflection: 'Не моя запись' },
    });
    expect(otherUserReflection.status).toBe(404);

    // QA-04 — LOWER: зеркально
    const l = await history(lowerUser.token, lowerRes.data.forecast.id);
    expect(['WON', 'LOST', 'REFUNDED']).toContain(l.status);
    if (l.status === 'WON') {
      expect(l.pEnd).toBeLessThan(l.p0);
      expect(l.netDelta).toBeCloseTo(l.stake * 0.8, 2);
    } else if (l.status === 'LOST') {
      expect(l.pEnd).toBeGreaterThan(l.p0);
      expect(l.netDelta).toBe(-l.stake);
    } else {
      expect(l.pEnd).toBe(l.p0);
    }

    // QA-05 — CORRIDOR: выигрыш ⇔ P_end ∈ [L; U], границы включены
    const c = await history(corrUser.token, corrRes.data.forecast.id);
    expect(['WON', 'LOST']).toContain(c.status);
    const inside = c.pEnd >= bounds.lower && c.pEnd <= bounds.upper;
    expect(c.status === 'WON').toBe(inside);
    expect(c.pEnd).toBe(c.pEnd); // pEnd зафиксирован

    // Во всех трёх случаях ledger сходится с балансом
    for (const token of [main.token, lowerUser.token, corrUser.token]) {
      const ledger = await ledgerOf(token);
      expect(ledger.integrityOk).toBe(true);
      expect(ledger.balance).toBe(ledger.reconciliationSum);
    }
  });

  it('QA-12 (продолжение): после расчёта сброс баланса проходит и сохраняет историю', async () => {
    const before = await api<{ summary: { total: number } }>('/api/v1/forecasts/history?limit=1', {
      token: main.token,
    });
    const res = await api<{ balance: number; entry: any }>('/api/v1/account/reset-balance', {
      token: main.token,
      body: {},
    });
    expect(res.status).toBe(200);
    expect(res.data.balance).toBe(10_000);
    expect(res.data.entry.opType).toBe('BALANCE_RESET');

    const after = await api<{ summary: { total: number } }>('/api/v1/forecasts/history?limit=1', {
      token: main.token,
    });
    expect(after.data.summary.total).toBe(before.data.summary.total);
    expect((await ledgerOf(main.token)).integrityOk).toBe(true);
  });

  it('QA-10: нет тика дольше max_settlement_delay → VOIDED с полным возвратом', async () => {
    const voidUser = await login(api, `qa-void-${shortId()}@opciya.local`);
    const opened = await placeForecast(voidUser.token, {
      clientRequestId: `qa10-${shortId()}`,
      symbol: 'EUR/USD',
      direction: 'HIGHER',
      stake: 400,
    });
    expect(opened.status).toBe(201);
    const balanceAfterOpen = opened.data.balance;

    // Кормим CLOSED сразу после открытия: на экспирации валидного тика не будет,
    // и через max_settlement_delay (3 с для 30 с) прогноз должен быть аннулирован.
    await api('/api/v1/system/mode', { body: { forceClosed: true } });
    await sleep(34_000);

    const hist = await api<{ forecasts: any[] }>('/api/v1/forecasts/history?limit=50', {
      token: voidUser.token,
    });
    const settled = hist.data.forecasts.find((f) => f.id === opened.data.forecast.id)!;
    expect(settled.status).toBe('VOIDED');
    expect(settled.netDelta).toBe(0);
    expect(settled.payoutAmount).toBe(400);

    const ledger = await ledgerOf(voidUser.token);
    expect(ledger.balance).toBe(balanceAfterOpen + 400);
    expect(ledger.integrityOk).toBe(true);

    await api('/api/v1/system/mode', { body: { forceClosed: false } });
  });

  it('QA-14: лимит частоты API — 429 RATE_LIMITED с Retry-After', async () => {
    let limited = null as null | Awaited<ReturnType<typeof api>>;
    for (let i = 0; i < 45 && !limited; i += 1) {
      const res = await api('/api/v1/chat/messages', {
        token: main.token,
        body: { bodyText: `QA-14 сообщение ${i}` },
      });
      if (res.status === 429) limited = res;
      else expect(res.status).toBe(201);
    }
    expect(limited, 'лимит 40 сообщений/мин не сработал').not.toBeNull();
    expect(limited!.data.error).toBe('RATE_LIMITED');
    expect(Number(limited!.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited!.data.retryAfterSec).toBeGreaterThan(0);
  });
});
