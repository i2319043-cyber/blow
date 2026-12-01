/**
 * Инкрементальная запись в SQLite (v3.24).
 *
 * Проверяем не «сколько стало быстро», а контракт: вторая запись того же
 * снимка не пишет ничего, изменение одного пользователя пишет одну строку,
 * исчезнувшие сущности удаляются точечно, журналы только дозаписываются,
 * а `load()` возвращает ровно то, что сохранили.
 *
 * Отдельно — совместимость: экземпляр, поднятый на существующей базе, после
 * `load()` знает её содержимое и тоже не переписывает ничего зря.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStore, type PersistedSnapshot } from '../../server/db.js';
import type {
  AdminAuditEntry,
  ChatMessage,
  Forecast,
  LedgerEntry,
  MarketSignal,
  UserAccount,
  UserSession,
} from '../../src/types.js';

let dir: string;
let file: string;
let store: SqliteStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opciya-db-'));
  file = path.join(dir, 'store.sqlite');
  store = new SqliteStore(file);
});

afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function user(id: string, extra: Partial<UserAccount> = {}): UserAccount {
  return {
    id,
    displayName: `QA ${id}`,
    contact: `${id}@qa.local`,
    role: 'USER',
    status: 'ACTIVE',
    blockReason: null,
    consent152FzAt: 1,
    eduModeAcceptedAt: 1,
    createdAt: 1,
    ...extra,
  };
}

function session(id: string): UserSession {
  return {
    id: `sess-${id}`,
    deviceName: 'QA Phone',
    ip: '127.0.0.1',
    createdAt: 1,
    lastSeenAt: 1,
    current: true,
  };
}

function ledger(id: number, userId: string, delta = 100): LedgerEntry {
  return {
    id,
    userId,
    opType: 'TOPUP_DEMO',
    delta,
    balanceAfter: 1000 + id,
    refForecastId: null,
    idempotencyKey: `key-${id}`,
    note: 'QA',
    createdAt: 1_700_000_000_000 + id,
  };
}

function forecast(id: string, userId: string, status: Forecast['status'] = 'OPEN'): Forecast {
  return {
    id,
    clientRequestId: `req-${id}`,
    userId,
    symbol: 'BTCUSD',
    direction: 'HIGHER',
    stake: 100,
    payoutK: 0.8,
    durationSec: 60,
    p0: 100,
    lowerBound: null,
    upperBound: null,
    entryTickId: 1,
    openedAt: 1,
    expiresAt: 2,
    pEnd: null,
    settlementTickId: null,
    settledAt: null,
    status,
    payoutAmount: 0,
    netDelta: 0,
    feedMode: 'SIM',
  };
}

function signal(id: string, publishedAt: number): MarketSignal {
  return {
    id,
    strategyCode: 'TREND_UP_V1',
    strategyName: 'Тренд вверх',
    strategyVersion: '1',
    symbol: 'BTCUSD',
    direction: 'HIGHER',
    durationSec: 60,
    timeframe: '1m',
    entryPrice: 100,
    lowerBound: null,
    upperBound: null,
    reasonText: 'QA',
    indicators: { rsi: 50 },
    publishedAt,
    ttlUntil: publishedAt + 60_000,
    expiresAt: publishedAt + 120_000,
    outcome: 'PENDING',
    pEnd: null,
    stats: { wins: 0, losses: 0, refunds: 0, total: 0 },
  };
}

function chat(id: string, threadUserId: string): ChatMessage {
  return {
    id,
    threadUserId,
    senderId: threadUserId,
    senderRole: 'USER',
    senderName: 'QA',
    bodyText: 'привет',
    clientMsgId: `c-${id}`,
    attachment: null,
    status: 'SENT',
    createdAt: 1,
    readAt: null,
  };
}

function audit(id: number): AdminAuditEntry {
  return {
    id,
    actorId: 'mgr-1',
    actorName: 'Руководитель',
    actionType: 'USER_BLOCK',
    targetUserId: 'u1',
    reason: 'QA',
    createdAt: 1_700_000_000_000 + id,
  };
}

function snapshot(overrides: Partial<PersistedSnapshot> = {}): PersistedSnapshot {
  return {
    users: [user('u1'), user('u2')],
    sessions: { u1: [session('u1')] },
    ledger: [ledger(1, 'u1'), ledger(2, 'u2')],
    forecasts: [forecast('f1', 'u1')],
    signals: [signal('sig1', 10), signal('sig2', 20)],
    signalEvicted: { byStrategy: { TREND_UP_V1: { wins: 1, losses: 0, refunds: 0 } }, bySymbol: {} },
    chatMessages: [chat('m1', 'u1')],
    auditLog: [audit(1)],
    nextLedgerId: 3,
    nextAuditId: 2,
    meta: { bootSeq: 1, sessionSecret: 'qa-secret' },
    ...overrides,
  };
}

describe('инкрементальная запись', () => {
  it('первая запись пишет всё, вторая — ничего', () => {
    const first = store.save(snapshot());
    expect(first.unchanged).toBe(false);
    expect(first.users).toBe(2);
    expect(first.ledger).toBe(2);
    expect(first.audit).toBe(1);
    expect(first.forecasts).toBe(1);
    expect(first.signals).toBe(2);
    expect(first.chat).toBe(1);
    expect(first.meta).toBe(1);
    expect(first.written).toBeGreaterThan(0);

    const second = store.save(snapshot());
    expect(second.unchanged).toBe(true);
    expect(second.written).toBe(0);
    expect(second.deleted).toBe(0);
  });

  it('изменение одного пользователя пишет одну строку', () => {
    store.save(snapshot());
    const changed = snapshot({ users: [user('u1', { status: 'BLOCKED' }), user('u2')] });
    const report = store.save(changed);
    expect(report.users).toBe(1);
    expect(report.forecasts).toBe(0);
    expect(report.signals).toBe(0);
    expect(report.ledger).toBe(0);
    expect(report.written).toBe(1);
  });

  it('новые записи журнала дозаписываются, старые не трогаются', () => {
    store.save(snapshot());
    const report = store.save(snapshot({ ledger: [ledger(1, 'u1'), ledger(2, 'u2'), ledger(3, 'u1')] }));
    expect(report.ledger).toBe(1);
    expect(report.users).toBe(0);
    expect(report.unchanged).toBe(false);
  });

  it('исчезнувшие сущности удаляются точечно', () => {
    store.save(snapshot());
    const shrunk = snapshot({
      users: [user('u1')],
      sessions: {},
      forecasts: [],
      signals: [signal('sig1', 10)],
      chatMessages: [],
      nextLedgerId: 3,
    });
    const report = store.save(shrunk);
    expect(report.deleted).toBe(1 + 1 + 1 + 1 + 1);
    const loaded = store.load()!;
    expect(loaded.users.map((u) => u.id)).toEqual(['u1']);
    expect(loaded.sessions).toEqual({});
    expect(loaded.forecasts).toHaveLength(0);
    expect(loaded.signals.map((s) => s.id)).toEqual(['sig1']);
    expect(loaded.chatMessages).toHaveLength(0);
  });

  it('журналы append-only: исчезновение из снимка не удаляет строки', () => {
    store.save(snapshot());
    // Такого в норме не бывает, но запись не имеет права «откатывать» журнал
    const report = store.save(snapshot({ ledger: [ledger(1, 'u1')], auditLog: [] }));
    expect(report.deleted).toBe(0);
    const loaded = store.load()!;
    expect(loaded.ledger.map((e) => e.id)).toEqual([1, 2]);
    expect(loaded.auditLog).toHaveLength(1);
  });

  it('структура: load() возвращает сохранённое без искажений', () => {
    store.save(snapshot({ forecasts: [forecast('f1', 'u1', 'WON')] }));
    const loaded = store.load()!;
    expect(loaded.users).toHaveLength(2);
    expect(loaded.sessions.u1[0].deviceName).toBe('QA Phone');
    expect(loaded.forecasts[0].status).toBe('WON');
    // Лента сигналов отдаётся свежими вперёд (published_at DESC)
    expect(loaded.signals.map((s) => s.id)).toEqual(['sig2', 'sig1']);
    expect(loaded.signalEvicted?.byStrategy.TREND_UP_V1).toEqual({ wins: 1, losses: 0, refunds: 0 });
    expect(loaded.nextLedgerId).toBe(3);
    expect(loaded.nextAuditId).toBe(2);
    expect(loaded.meta?.sessionSecret).toBe('qa-secret');
  });

  it('новый экземпляр на той же базе тоже не переписывает данные', () => {
    store.save(snapshot());
    const reopened = new SqliteStore(file);
    try {
      const loaded = reopened.load()!;
      const report = reopened.save(loaded);
      expect(report.unchanged).toBe(true);
      expect(report.written).toBe(0);
    } finally {
      reopened.close();
    }
  });

  it('смена meta пишется отдельной строкой', () => {
    store.save(snapshot());
    const report = store.save(snapshot({ meta: { bootSeq: 2, sessionSecret: 'qa-secret' } }));
    expect(report.meta).toBe(1);
    expect(report.users).toBe(0);
    expect(store.load()!.meta?.bootSeq).toBe(2);
  });

  it('отчёт попадает в stats() (виден в /health)', () => {
    store.save(snapshot());
    const stats = store.stats();
    expect(stats.lastSave.users).toBe(2);
    expect(stats.lastSave.unchanged).toBe(false);
    expect(stats.users).toBe(2);
    expect(stats.ledger).toBe(2);
  });
});

describe('нагрузка: запись не зависит от размера базы', () => {
  it('20 000 записей журнала: добавление трёх пишет три', () => {
    const users = Array.from({ length: 200 }, (_, i) => user(`u${i}`));
    const entries = Array.from({ length: 20_000 }, (_, i) => ledger(i + 1, `u${i % 200}`));
    store.save(snapshot({ users, ledger: entries, nextLedgerId: entries.length + 1 }));

    const added = [...entries, ledger(20_001, 'u0'), ledger(20_002, 'u1'), ledger(20_003, 'u2')];
    const started = Date.now();
    const report = store.save(snapshot({ users, ledger: added, nextLedgerId: 20_004 }));
    const elapsed = Date.now() - started;

    expect(report.ledger).toBe(3);
    expect(report.unchanged).toBe(false);
    // Раньше здесь переписывались все 20 003 строки; теперь — три.
    expect(elapsed).toBeLessThan(1500);
    expect(store.stats().ledger).toBe(20_003);
  }, 60_000);
});
