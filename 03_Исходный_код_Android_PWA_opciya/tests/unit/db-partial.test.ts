/**
 * Инкрементальная запись по подсказкам стора (v3.34).
 *
 * Зачем отдельный файл: v3.24 научила SQLite писать только изменённые строки,
 * но чтобы понять, ЧТО изменилось, приходилось сериализовать весь снимок
 * (≈26–30 мс на 1000 участниках). Теперь стор сообщает наборы изменившихся id,
 * и diff считается только по ним.
 *
 * Здесь проверяется контракт, а не скорость:
 *  • partial-diff уступает полному по содержимому (после перезагрузки данные те же);
 *  • лишнего в транзакцию не попадает;
 *  • забытая подсказка лечится страховочной полной сверкой;
 *  • удаление сущности не «повисает» в базе.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildWrittenState,
  diffIncremental,
  diffSnapshots,
  emptyDirtyHints,
  type DirtyHints,
} from '../../server/snapshotDiff.js';
import { SqliteStore, type PersistedSnapshot } from '../../server/db.js';

let dir: string;
let file: string;
let store: SqliteStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opciya-partial-'));
  file = path.join(dir, 'store.sqlite');
  store = new SqliteStore(file);
});

afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function snapshot(users: number, forecasts = 2): PersistedSnapshot {
  return {
    users: Array.from({ length: users }, (_, i) => ({
      id: `usr-${i}`,
      displayName: `Участник ${i}`,
      contact: `u${i}@qa.local`,
      role: 'USER' as const,
      status: 'ACTIVE' as const,
      blockReason: null,
      consent152FzAt: 1,
      eduModeAcceptedAt: 1,
      createdAt: 1,
    })),
    sessions: Object.fromEntries(
      Array.from({ length: users }, (_, i) => [
        `usr-${i}`,
        [{ id: `sess-${i}`, deviceName: 'QA', ip: '127.0.0.1', createdAt: 1, lastSeenAt: 1, current: true }],
      ]),
    ),
    ledger: Array.from({ length: users }, (_, i) => ({
      id: i + 1,
      userId: `usr-${i}`,
      opType: 'INITIAL_GRANT' as const,
      delta: 10_000,
      balanceAfter: 10_000,
      refForecastId: null,
      idempotencyKey: `init:usr-${i}`,
      note: 'стартовый баланс',
      createdAt: 1,
    })),
    forecasts: Array.from({ length: forecasts }, (_, i) => ({
      id: `fc-${i}`,
      clientRequestId: `req-${i}`,
      userId: 'usr-0',
      symbol: 'EURUSD',
      direction: 'HIGHER' as const,
      stake: 100,
      payoutK: 0.8,
      durationSec: 60,
      p0: 1.09,
      lowerBound: null,
      upperBound: null,
      entryTickId: 1,
      openedAt: 1,
      expiresAt: 61,
      pEnd: null,
      settlementTickId: null,
      settledAt: null,
      status: 'OPEN' as const,
      payoutAmount: 0,
      netDelta: -100,
      feedMode: 'LIVE' as const,
      tag: null,
      note: null,
    })),
    signals: [],
    signalEvicted: { byStrategy: {}, bySymbol: {} },
    chatMessages: [],
    auditLog: [],
    nextLedgerId: 1000,
    nextAuditId: 1,
    meta: { bootSeq: 1 },
  };
}

describe('diffIncremental', () => {
  const hints = (patch: Partial<DirtyHints> = {}): DirtyHints => ({ ...emptyDirtyHints(), ...patch });

  it('находит ровно изменившиеся сущности и не отличается по итогу от полного diff', () => {
    const before = snapshot(5);
    const written = buildWrittenState(before);

    const after = structuredClone(before) as PersistedSnapshot;
    after.users[2].displayName = 'Переименован';
    after.forecasts[0].status = 'WON';

    // Что должно попасть в запись при точечных подсказках
    const partial = diffIncremental(written, after, hints({
      users: new Set(['usr-2']),
      forecasts: new Set(['fc-0']),
    }));
    expect(partial.changedUsers.map(([id]) => id)).toEqual(['usr-2']);
    expect(partial.changedForecasts.map(({ entity }) => entity.id)).toEqual(['fc-0']);
    expect(partial.changedSessions).toHaveLength(0);
    expect(partial.newLedger).toHaveLength(0);

    // Полная сверка обязана увидеть то же самое (и ничего сверх)
    const full = diffSnapshots(buildWrittenState(before), buildWrittenState(after), after);
    expect(full.changedUsers).toEqual(partial.changedUsers);
    expect(full.changedForecasts).toEqual(partial.changedForecasts);
    expect(full.written).toBe(partial.written);
  });

  it('full находит сущность, о которой подсказку забыли', () => {
    const before = snapshot(3);
    const written = buildWrittenState(before);
    const after = structuredClone(before) as PersistedSnapshot;
    after.users[1].status = 'BLOCKED';

    const missed = diffIncremental(written, after, hints());
    expect(missed.written).toBe(0);

    const repaired = diffIncremental(written, after, hints({ full: true }));
    expect(repaired.changedUsers.map(([id]) => id)).toEqual(['usr-1']);
  });

  it('журнал пополняется только незнакомыми id', () => {
    const before = snapshot(1);
    const written = buildWrittenState(before);
    const after = structuredClone(before) as PersistedSnapshot;
    after.ledger.push({ ...before.ledger[0], id: 42, idempotencyKey: 'new:1' } as never);

    const partial = diffIncremental(written, after, hints({ ledger: new Set([42]) }));
    expect(partial.newLedger.map((e) => e.id)).toEqual([42]);
    // Знакомый id повторно не пишется
    const again = diffIncremental(buildWrittenState(after), after, hints({ ledger: new Set([42, 1]) }));
    expect(again.newLedger).toHaveLength(0);
  });
});

describe('SqliteStore.save с подсказками', () => {
  it('пишет только изменённое и не теряет остальное', () => {
    const data = snapshot(20, 3);
    store.save(data); // первая запись — полная

    data.users[7].displayName = 'Новое имя';
    const hints: DirtyHints = { ...emptyDirtyHints(), users: new Set([data.users[7].id]) };
    const report = store.save(data, hints);

    expect(report.written).toBe(1);
    expect(report.users).toBe(1);
    expect(report.forecasts).toBe(0);
    expect(report.sessions).toBe(0);
    expect(report.ledger).toBe(0);

    const reopened = new SqliteStore(file);
    const loaded = reopened.load();
    reopened.close();
    expect(loaded.users.find((u) => u.id === 'usr-7')?.displayName).toBe('Новое имя');
    expect(loaded.users).toHaveLength(20);
    expect(loaded.ledger).toHaveLength(20);
  });

  it('удаление сущности проходит только через полную сверку', () => {
    const data = snapshot(3);
    store.save(data);

    data.users.splice(1, 1);
    // Сначала «как будто ничего не заметили» — база не должна измениться
    const quiet = store.save(data, { ...emptyDirtyHints() });
    expect(quiet.written).toBe(0);

    const repaired = store.save(data, { ...emptyDirtyHints(), full: true });
    expect(repaired.deleted).toBeGreaterThan(0);

    const reopened = new SqliteStore(file);
    const loaded = reopened.load();
    reopened.close();
    expect(loaded.users.map((u) => u.id)).toEqual(['usr-0', 'usr-2']);
  });
});
