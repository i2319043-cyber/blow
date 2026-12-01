/**
 * PostgreSQL-хранилище (v3.25).
 *
 * Локально сервера нет, поэтому файл сам себя пропускает без `DATABASE_URL`.
 * В CI джоба `postgres` поднимает `services: postgres:16` и запускает именно
 * этот набор — то есть SQL проверяется настоящей СУБД, а не заглушкой.
 *
 * Каждый прогон работает в отдельной схеме (`test_<случайное имя>`): так тесты
 * не мешают друг другу и не оставляют мусор в базе по умолчанию. Схема
 * подставляется через `options=-c search_path=…` в строке подключения.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgStore } from '../../server/pg.js';
import { SqliteStore, type PersistedSnapshot } from '../../server/db.js';
import { checksumOf, compareChecksums, migrateSqliteToPg } from '../../server/migrateToPg.js';
import type { Forecast, LedgerEntry, MarketSignal, UserAccount } from '../../src/types.js';

const BASE_URL = process.env.DATABASE_URL;
const enabled = Boolean(BASE_URL);
const d = enabled ? describe : describe.skip;

const schema = `test_${crypto.randomBytes(4).toString('hex')}`;
let url = BASE_URL ?? '';

function withSchema(base: string, name: string): string {
  const u = new URL(base);
  u.searchParams.set('options', `-c search_path=${name}`);
  return u.toString();
}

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

function ledger(id: number, userId: string, delta = 100): LedgerEntry {
  return {
    id,
    userId,
    opType: 'TOPUP_DEMO',
    delta,
    balanceAfter: 1000 + delta,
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
    strategyName: 'Тренд',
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

function snapshot(overrides: Partial<PersistedSnapshot> = {}): PersistedSnapshot {
  return {
    users: [user('u1'), user('u2')],
    sessions: { u1: [{ id: 's1', deviceName: 'Pixel', ip: '127.0.0.1', createdAt: 1, lastSeenAt: 1, current: true }] },
    ledger: [ledger(1, 'u1', 500), ledger(2, 'u2', 250)],
    forecasts: [forecast('f1', 'u1')],
    signals: [signal('sig1', 10), signal('sig2', 20)],
    signalEvicted: { byStrategy: { TREND_UP_V1: { wins: 3, losses: 1, refunds: 0 } }, bySymbol: {} },
    chatMessages: [
      {
        id: 'm1',
        threadUserId: 'u1',
        senderId: 'u1',
        senderRole: 'USER',
        senderName: 'QA',
        bodyText: 'привет',
        clientMsgId: 'c1',
        attachment: null,
        status: 'SENT',
        createdAt: 1,
        readAt: null,
      },
    ],
    auditLog: [
      {
        id: 1,
        actorId: 'mgr-1',
        actorName: 'Руководитель',
        actionType: 'USER_BLOCK',
        targetUserId: 'u1',
        reason: 'QA',
        createdAt: 1_700_000_000_000,
      },
    ],
    nextLedgerId: 3,
    nextAuditId: 2,
    meta: { bootSeq: 1, sessionSecret: 'qa-secret' },
    ...overrides,
  };
}

let admin: Pool;
let store: PgStore;

beforeAll(async () => {
  if (!enabled) return;
  admin = new Pool({ connectionString: BASE_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  url = withSchema(BASE_URL!, schema);
  store = new PgStore(url);
  await store.init();
}, 60_000);

afterAll(async () => {
  if (!enabled) return;
  await store?.close();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});

d('PostgreSQL: схема и загрузка', () => {
  it('пустая база: hasData=false, load=null', async () => {
    expect(await store.hasData()).toBe(false);
    expect(await store.load()).toBeNull();
  });

  it('генерируемые колонки заполняются из payload', async () => {
    await store.save(snapshot());
    const rows = await admin.query(
      `SELECT id, role, status, contact FROM ${schema}.users ORDER BY id`,
    );
    expect(rows.rows).toEqual([
      { id: 'u1', role: 'USER', status: 'ACTIVE', contact: 'u1@qa.local' },
      { id: 'u2', role: 'USER', status: 'ACTIVE', contact: 'u2@qa.local' },
    ]);
    const f = await admin.query(`SELECT status, symbol, opened_at FROM ${schema}.forecasts`);
    expect(f.rows[0]).toMatchObject({ status: 'OPEN', symbol: 'BTCUSD', opened_at: '1' });
  });

  it('load() возвращает сохранённое без искажений', async () => {
    const loaded = await store.load();
    expect(loaded).not.toBeNull();
    expect(loaded!.users.map((u) => u.id).sort()).toEqual(['u1', 'u2']);
    expect(loaded!.ledger.map((e) => e.id)).toEqual([1, 2]);
    expect(loaded!.forecasts[0].id).toBe('f1');
    expect(loaded!.signals.map((s) => s.id)).toEqual(['sig2', 'sig1']);
    expect(loaded!.chatMessages).toHaveLength(1);
    expect(loaded!.auditLog).toHaveLength(1);
    expect(loaded!.signalEvicted?.byStrategy.TREND_UP_V1).toEqual({ wins: 3, losses: 1, refunds: 0 });
    expect(loaded!.nextLedgerId).toBe(3);
    expect(loaded!.meta?.sessionSecret).toBe('qa-secret');
  });
});

d('PostgreSQL: инкрементальная запись', () => {
  it('повторная запись того же снимка ничего не пишет', async () => {
    const loaded = await store.load();
    const report = await store.save(loaded!);
    expect(report.unchanged).toBe(true);
    expect(report.written).toBe(0);
  });

  it('изменение одного пользователя пишет одну строку', async () => {
    const changed = snapshot({ users: [user('u1', { status: 'BLOCKED' }), user('u2')] });
    const report = await store.save(changed);
    expect(report.users).toBe(1);
    expect(report.ledger).toBe(0);
    expect(report.written).toBe(1);
  });

  it('исчезнувшие сущности удаляются, журнал остаётся', async () => {
    const shrunk = snapshot({ users: [user('u1')], forecasts: [], signals: [], chatMessages: [], ledger: [ledger(1, 'u1', 500)] });
    const report = await store.save(shrunk);
    expect(report.deleted).toBeGreaterThan(0);
    const loaded = await store.load();
    expect(loaded!.users.map((u) => u.id)).toEqual(['u1']);
    expect(loaded!.forecasts).toHaveLength(0);
    // append-only: исчезновение из снимка не удаляет строки журнала
    expect(loaded!.ledger.map((e) => e.id)).toEqual([1, 2]);
  });

  it('журналы защищены триггерами в самой СУБД', async () => {
    await expect(
      admin.query(`UPDATE ${schema}.balance_ledger SET note = 'взлом' WHERE id = 1`),
    ).rejects.toThrow(/append-only/);
    await expect(admin.query(`DELETE FROM ${schema}.admin_audit_log WHERE id = 1`)).rejects.toThrow(
      /append-only/,
    );
  });
});

d('PostgreSQL: миграция из SQLite', () => {
  it('переносит данные и сверяет контрольные суммы', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opciya-pg-'));
    const sqlitePath = path.join(dir, 'store.sqlite');
    const sqlite = new SqliteStore(sqlitePath);
    const source = snapshot({ ledger: [ledger(1, 'u1', 500), ledger(2, 'u2', 250), ledger(3, 'u1', -100)] });
    sqlite.save(source);
    sqlite.close();

    // Чистая схема под миграцию
    const targetSchema = `${schema}_m`;
    await admin.query(`CREATE SCHEMA ${targetSchema}`);
    const target = new PgStore(withSchema(BASE_URL!, targetSchema));
    await target.init();

    const report = await migrateSqliteToPg(sqlitePath, target);
    expect(report.verified).toBe(true);
    expect(report.target).toEqual(report.snapshot);
    expect(report.snapshot.ledgerRows).toBe(3);
    expect(report.snapshot.ledgerSumDelta).toBe(650);

    // Повторный запуск в непустую базу — отказ, а не «смешали данные»
    await expect(migrateSqliteToPg(sqlitePath, target)).rejects.toThrow(/не пуста/);

    // Загруженное из PG совпадает по суммам с источником
    const reloaded = await target.load();
    const problems = compareChecksums(checksumOf(source), checksumOf(reloaded!));
    expect(problems).toEqual([]);

    await target.close();
    await admin.query(`DROP SCHEMA ${targetSchema} CASCADE`);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
