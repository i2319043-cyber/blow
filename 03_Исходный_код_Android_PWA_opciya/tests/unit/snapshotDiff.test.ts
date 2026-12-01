/**
 * Общий расчёт diff (v3.25) — тот, что используют и SQLite, и PostgreSQL.
 *
 * Проверяется здесь, а не только через бэкенды: именно эта функция решает, что
 * писать, и ошибка в ней (забыли удаление, посчитали meta изменённой) проявилась
 * бы одинаково в обеих базах — уже на проде.
 */
import { describe, expect, it } from 'vitest';
import {
  buildWrittenState,
  diffSnapshots,
  emptyWrittenState,
  evictedKey,
  splitEvictedKey,
} from '../../server/snapshotDiff.js';
import type { PersistedSnapshot } from '../../server/db.js';
import type { LedgerEntry, UserAccount } from '../../src/types.js';

function user(id: string): UserAccount {
  return {
    id,
    displayName: id,
    contact: `${id}@qa.local`,
    role: 'USER',
    status: 'ACTIVE',
    blockReason: null,
    consent152FzAt: 1,
    eduModeAcceptedAt: 1,
    createdAt: 1,
  };
}

function ledger(id: number): LedgerEntry {
  return {
    id,
    userId: 'u1',
    opType: 'TOPUP_DEMO',
    delta: 10,
    balanceAfter: 1010,
    refForecastId: null,
    idempotencyKey: `key-${id}`,
    note: 'QA',
    createdAt: 1,
  };
}

function snapshot(overrides: Partial<PersistedSnapshot> = {}): PersistedSnapshot {
  return {
    users: [user('u1')],
    sessions: {},
    ledger: [ledger(1)],
    forecasts: [],
    signals: [],
    chatMessages: [],
    auditLog: [],
    nextLedgerId: 2,
    nextAuditId: 1,
    meta: { bootSeq: 1 },
    ...overrides,
  };
}

describe('buildWrittenState', () => {
  it('сериализует сущности и meta', () => {
    const state = buildWrittenState(snapshot());
    expect(state.users.get('u1')).toContain('"contact":"u1@qa.local"');
    expect(state.ledger.has(1)).toBe(true);
    expect(state.meta).toBe('{"bootSeq":1}');
  });

  it('пустая meta сравнивается как {}', () => {
    const state = buildWrittenState(snapshot({ meta: undefined }));
    expect(state.meta).toBe('{}');
  });
});

describe('diffSnapshots', () => {
  it('первый diff от пустого состояния пишет всё', () => {
    const snap = snapshot({ users: [user('u1'), user('u2')], ledger: [ledger(1), ledger(2)] });
    const diff = diffSnapshots(emptyWrittenState(), buildWrittenState(snap), snap);
    expect(diff.changedUsers).toHaveLength(2);
    expect(diff.newLedger).toHaveLength(2);
    expect(diff.metaChanged).toBe(true);
    expect(diff.written).toBe(5); // 2 users + 2 ledger + meta
    expect(diff.deleted).toBe(0);
  });

  it('тождественный снимок — ноль изменений', () => {
    const snap = snapshot();
    const state = buildWrittenState(snap);
    const diff = diffSnapshots(state, buildWrittenState(snap), snap);
    expect(diff.written).toBe(0);
    expect(diff.deleted).toBe(0);
    expect(diff.metaChanged).toBe(false);
  });

  it('удаления считаются по каждой таблице', () => {
    const before = snapshot();
    const after = snapshot({ users: [], ledger: [ledger(1)] });
    const diff = diffSnapshots(buildWrittenState(before), buildWrittenState(after), after);
    expect(diff.deletedUsers).toEqual(['u1']);
    expect(diff.deleted).toBe(1);
    // Журнал append-only: пропажа строки из снимка не порождает удаления
    expect(diff.newLedger).toHaveLength(0);
  });

  it('signalEvicted сравнивается по составному ключу', () => {
    const before = snapshot();
    const after = snapshot({
      signalEvicted: { byStrategy: { TREND_UP_V1: { wins: 2, losses: 1, refunds: 0 } }, bySymbol: {} },
    });
    const diff = diffSnapshots(buildWrittenState(before), buildWrittenState(after), after);
    expect(diff.changedEvicted).toEqual([[evictedKey('byStrategy', 'TREND_UP_V1'), '2,1,0']]);
  });

  it('счётчики written/deleted суммируют все таблицы', () => {
    const before = snapshot({ users: [user('u1'), user('u2')] });
    const after = snapshot({ users: [user('u1')], ledger: [ledger(1), ledger(2)] });
    const diff = diffSnapshots(buildWrittenState(before), buildWrittenState(after), after);
    expect(diff.written).toBe(1); // один новый ledger
    expect(diff.deleted).toBe(1); // один исчезнувший пользователь
  });

  it('изменение meta видно отдельно', () => {
    const before = snapshot();
    const after = snapshot({ meta: { bootSeq: 2 } });
    const diff = diffSnapshots(buildWrittenState(before), buildWrittenState(after), after);
    expect(diff.metaChanged).toBe(true);
    expect(diff.metaValue).toBe('{"bootSeq":2}');
    expect(diff.written).toBe(1);
  });
});

describe('ключи signal_evicted', () => {
  it('склеиваются и расклеиваются без потерь, даже если key содержит пробелы', () => {
    const compound = evictedKey('bySymbol', 'BTC USD');
    expect(splitEvictedKey(compound)).toEqual({ kind: 'bySymbol', key: 'BTC USD' });
  });
});
