/**
 * PgStore на встроенном PostgreSQL (PGlite, WASM) — v3.25.
 *
 * Зачем: настоящий PostgreSQL есть только в CI (services: postgres:16), а SQL
 * нужно проверять на каждом прогоне, включая локальную песочницу. PGlite — это
 * тот же PostgreSQL, собранный в WASM: схема, генерируемые колонки, триггеры,
 * ON CONFLICT и транзакции работают по-настоящему. Тесты в `tests/pg` остаются
 * для сетевого драйвера `pg` и реального сервера (типы, bigint, таймауты).
 *
 * Ограничение: PGlite поддерживает одно соединение, поэтому гонки здесь не
 * проверяются — только логика и корректность SQL.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { PgStore, type PgExecutor } from '../../server/pg.js';
import { SqliteStore, type PersistedSnapshot } from '../../server/db.js';
import { migrateSqliteToPg } from '../../server/migrateToPg.js';
import type { UserAccount } from '../../src/types.js';

function executor(db: PGlite): PgExecutor {
  const q = async <T>(sql: string, params?: unknown[]) =>
    (await db.query(sql, params as unknown[])) as unknown as { rows: T[] };
  return {
    query: q,
    exec: (sql: string) => db.exec(sql),
    connect: async () => ({ query: q, exec: (sql: string) => db.exec(sql), release: () => undefined }),
    end: async () => db.close(),
  };
}

const user = (id: string): UserAccount => ({
  id, displayName: id, contact: `${id}@qa.local`, role: 'USER', status: 'ACTIVE',
  blockReason: null, consent152FzAt: 1, eduModeAcceptedAt: 1, createdAt: 1,
});

const snap = (overrides: Partial<PersistedSnapshot> = {}): PersistedSnapshot => ({
  users: [user('u1'), user('u2')],
  sessions: {},
  ledger: [{ id: 1, userId: 'u1', opType: 'TOPUP_DEMO', delta: 500, balanceAfter: 1500, refForecastId: null, idempotencyKey: 'k1', note: 'n', createdAt: 1 }],
  forecasts: [],
  signals: [],
  signalEvicted: { byStrategy: { TREND_UP_V1: { wins: 1, losses: 0, refunds: 0 } }, bySymbol: {} },
  chatMessages: [],
  auditLog: [],
  nextLedgerId: 2,
  nextAuditId: 1,
  meta: { bootSeq: 1 },
  ...overrides,
});

describe('PgStore на PGlite', () => {
  it('полный цикл: init → save → load → diff → миграция', async () => {
    const db = new PGlite();
    await db.exec('SET search_path = public');
    const store = new PgStore(executor(db));
    await store.init();
    expect(await store.hasData()).toBe(false);

    const first = await store.save(snap());
    expect(first.written).toBeGreaterThan(0);
    expect(await store.hasData()).toBe(true);

    const loaded = await store.load();
    expect(loaded!.users.map((u) => u.id).sort()).toEqual(['u1', 'u2']);
    expect(loaded!.ledger[0].idempotencyKey).toBe('k1');
    expect(loaded!.signalEvicted?.byStrategy.TREND_UP_V1.wins).toBe(1);
    expect(loaded!.meta?.bootSeq).toBe(1);

    const second = await store.save(loaded!);
    expect(second.unchanged).toBe(true);

    const changed = await store.save(snap({ users: [user('u1'), user('u2')], ledger: [...snap().ledger, { id: 2, userId: 'u2', opType: 'TOPUP_DEMO', delta: 100, balanceAfter: 100, refForecastId: null, idempotencyKey: 'k2', note: 'n', createdAt: 2 }] }));
    expect(changed.ledger).toBe(1);

    const stats = await store.stats();
    expect(stats.users).toBe(2);
    expect(stats.ledger).toBe(2);

    // удаления
    const shrunk = await store.save(snap({ users: [user('u1')], ledger: snap().ledger }));
    expect(shrunk.deleted).toBe(1);

    // Регрессия v3.25.1: jsonb переставляет ключи объекта, поэтому сравнение
    // «как есть» давало ложные изменения и превращало запись в полную.
    // Возвращаем состояние к полному снимку (до этого u2 удалялся)
    await store.save(snap());
    const straight = user('u1') as unknown as Record<string, unknown>;
    const reversed: Record<string, unknown> = {};
    for (const key of Object.keys(straight).reverse()) reversed[key] = straight[key];
    const reordered = await store.save(
      snap({ users: [reversed as unknown as UserAccount, user('u2')], ledger: snap().ledger }),
    );
    expect(reordered.unchanged).toBe(true);

    // миграция из SQLite
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opciya-pglite-'));
    const sqlitePath = path.join(dir, 'store.sqlite');
    const sqlite = new SqliteStore(sqlitePath);
    sqlite.save(snap({ ledger: [{ id: 1, userId: 'u1', opType: 'TOPUP_DEMO', delta: 500, balanceAfter: 1500, refForecastId: null, idempotencyKey: 'k1', note: 'n', createdAt: 1 }] }));
    sqlite.close();

    const targetDb = new PGlite();
    await targetDb.exec('SET search_path = public');
    const target = new PgStore(executor(targetDb));
    await target.init();
    const report = await migrateSqliteToPg(sqlitePath, target);
    expect(report.verified).toBe(true);
    expect(report.snapshot.ledgerSumDelta).toBe(500);
    await target.close();
    fs.rmSync(dir, { recursive: true, force: true });
    await store.close();
  }, 60_000);
});
