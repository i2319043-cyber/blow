/**
 * Инвариант append-only ledger и правила расчёта на уровне стора.
 *
 * Тест работает на настоящем `AppStore` (не на моке), но с отдельным
 * каталогом данных (DATA_DIR) и JSON-бэкендом, поэтому рабочие
 * `server/data` не затрагиваются.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Forecast, LedgerEntry } from '../../src/types.js';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'opciya-ledger-'));
process.env.STORE_BACKEND = 'json';

let store: import('../../server/store.js').AppStore;

beforeAll(async () => {
  ({ store } = await import('../../server/store.js'));
});

const user = () => store.getDefaultUser();

function openForecast(overrides: Partial<Forecast> = {}): Forecast {
  const stake = overrides.stake ?? 100;
  const forecast: Forecast = {
    id: randomUUID(),
    clientRequestId: `req-${randomUUID()}`,
    userId: user().id,
    symbol: 'EUR/USD',
    direction: 'HIGHER',
    stake,
    payoutK: 0.8,
    durationSec: 30,
    p0: 1.085,
    lowerBound: null,
    upperBound: null,
    entryTickId: 1,
    openedAt: Date.now(),
    expiresAt: Date.now() + 30_000,
    pEnd: null,
    settlementTickId: null,
    settledAt: null,
    status: 'OPEN',
    payoutAmount: 0,
    netDelta: -stake,
    feedMode: 'DEMO_SIM',
    ...overrides,
  };
  store.appendLedger(
    forecast.userId,
    'DEBIT_STAKE',
    -stake,
    forecast.id,
    `debit:${forecast.clientRequestId}`,
    `Прогноз ${forecast.symbol}`,
  );
  store.addForecast(forecast);
  return forecast;
}

const ledgerSum = (entries: LedgerEntry[]) =>
  Math.round(entries.reduce((acc, e) => acc + e.delta, 0) * 100) / 100;

describe('append-only ledger', () => {
  it('баланс всегда равен сумме всех записей журнала', () => {
    const entries = store.getLedger(user().id);
    expect(entries.length).toBeGreaterThan(0);
    expect(ledgerSum(entries)).toBe(store.getBalance(user().id));
  });

  it('стартовый баланс — 10 000 виртуальных баллов одним начислением', () => {
    const initial = store.getLedger(user().id).find((e) => e.opType === 'INITIAL_GRANT');
    expect(initial).toBeDefined();
    expect(initial!.delta).toBe(10_000);
  });

  it('идемпотентность по ключу операции: повтор не создаёт вторую запись', () => {
    const before = store.getLedger(user().id).length;
    const balanceBefore = store.getBalance(user().id);
    const key = 'debit:idempotent-test';
    const first = store.appendLedger(user().id, 'DEBIT_STAKE', -50, null, key, 'тест идемпотентности');
    const second = store.appendLedger(user().id, 'DEBIT_STAKE', -50, null, key, 'повтор');
    expect(second.id).toBe(first.id);
    expect(store.getLedger(user().id).length).toBe(before + 1);
    expect(store.getBalance(user().id)).toBe(Math.round((balanceBefore - 50) * 100) / 100);
  });

  it('нельзя уйти в минус: запись отклоняется и журнал не меняется', () => {
    const before = store.getLedger(user().id);
    expect(() =>
      store.appendLedger(user().id, 'DEBIT_STAKE', -1_000_000, null, `debit:${randomUUID()}`, 'слишком много'),
    ).toThrow(/INSUFFICIENT_BALANCE/);
    expect(store.getLedger(user().id)).toHaveLength(before.length);
    expect(store.getBalance(user().id)).toBe(ledgerSum(store.getLedger(user().id)));
  });

  it('уже записанные строки не меняются при последующих операциях', () => {
    const snapshot = JSON.parse(JSON.stringify(store.getLedger(user().id))) as LedgerEntry[];
    const f = openForecast({ stake: 100 });
    store.settleForecast(f.id, 'WON', 1.086, 2);
    store.resetBalance(user().id);
    const after = store.getLedger(user().id);
    // все прежние записи присутствуют и побайтово те же
    for (const entry of snapshot) {
      expect(after.find((e) => e.id === entry.id)).toEqual(entry);
    }
  });
});

describe('расчёт прогноза через стор', () => {
  it('WON: выплата ×1.8, netDelta +80 % ставки, баланс увеличивается', () => {
    const balanceBefore = store.getBalance(user().id);
    const f = openForecast({ stake: 1000 });
    expect(store.getBalance(user().id)).toBe(Math.round((balanceBefore - 1000) * 100) / 100);
    const settled = store.settleForecast(f.id, 'WON', 1.086, 2)!;
    expect(settled.forecast.status).toBe('WON');
    expect(settled.forecast.payoutAmount).toBe(1800);
    expect(settled.forecast.netDelta).toBe(800);
    expect(settled.balanceAfter).toBe(Math.round((balanceBefore + 800) * 100) / 100);
    const credit = store.getLedger(user().id).find((e) => e.refForecastId === f.id && e.delta > 0);
    expect(credit?.delta).toBe(1800);
  });

  it('LOST: ставка списывается, дополнительных записей нет', () => {
    const f = openForecast({ stake: 500 });
    const before = store.getBalance(user().id);
    const settled = store.settleForecast(f.id, 'LOST', 1.084, 3)!;
    expect(settled.forecast.netDelta).toBe(-500);
    expect(store.getBalance(user().id)).toBe(before);
  });

  it('REFUNDED и VOIDED возвращают ставку целиком (netDelta = 0)', () => {
    for (const status of ['REFUNDED', 'VOIDED'] as const) {
      const f = openForecast({ stake: 300 });
      const before = store.getBalance(user().id);
      const settled = store.settleForecast(f.id, status, 1.085, 4)!;
      expect(settled.forecast.netDelta).toBe(0);
      expect(settled.forecast.payoutAmount).toBe(300);
      expect(store.getBalance(user().id)).toBe(before + 300);
    }
  });

  it('терминальный статус неизменяем: повторный расчёт возвращает null', () => {
    const f = openForecast({ stake: 100 });
    expect(store.settleForecast(f.id, 'WON', 1.09, 5)).not.toBeNull();
    expect(store.settleForecast(f.id, 'LOST', 1.07, 6)).toBeNull();
    const stored = store.getAllUserForecasts(user().id).find((x) => x.id === f.id)!;
    expect(stored.status).toBe('WON');
  });

  it('идемпотентность по clientRequestId: прогноз находится по ключу клиента', () => {
    const f = openForecast();
    expect(store.findForecastByClientRequest(user().id, f.clientRequestId)?.id).toBe(f.id);
    expect(store.findForecastByClientRequest(user().id, 'нет-такого')).toBeUndefined();
    expect(store.findForecastByClientRequest('чужой-пользователь', f.clientRequestId)).toBeUndefined();
    // закрываем прогноз, чтобы он не мешал сбросу баланса в следующих тестах
    store.settleForecast(f.id, 'LOST', 1.08, 8);
  });

  it('сброс баланса при активном прогнозе запрещён (ACTIVE_FORECASTS_EXIST)', () => {
    const f = openForecast({ stake: 100 });
    expect(() => store.resetBalance(user().id)).toThrow(/ACTIVE_FORECASTS_EXIST/);
    store.settleForecast(f.id, 'LOST', 1.08, 7);
  });

  it('после расчёта сброс возвращает 10 000 б. и сохраняет историю', () => {
    const historyBefore = store.getUserForecastHistory(user().id).length;
    const { balance, entry } = store.resetBalance(user().id);
    expect(balance).toBe(10_000);
    expect(entry.opType).toBe('BALANCE_RESET');
    expect(store.getBalance(user().id)).toBe(10_000);
    expect(ledgerSum(store.getLedger(user().id))).toBe(10_000);
    expect(store.getUserForecastHistory(user().id)).toHaveLength(historyBefore);
  });
});
