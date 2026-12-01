/**
 * SQLite-слой хранения (Этап 4): WAL, транзакции, append-only триггеры.
 *
 * Зачем: прежний `store.json` переписывался целиком каждые 300 мс и не давал
 * никаких гарантий на уровне хранилища. Здесь:
 *  - файл SQLite в режиме WAL (атомарные транзакции, устойчивость к падению);
 *  - `balance_ledger` и `admin_audit_log` защищены триггерами: UPDATE/DELETE
 *    запрещены на уровне СУБД (аналог append-only политики из ТЗ);
 *  - таблицы нормализованы до уровня «сущность = строка», полезная нагрузка
 *    хранится JSON-полем (переход на типизированные колонки PostgreSQL —
 *    следующий шаг, схема совместима по смыслу и именам);
 *  - при первом старте данные из старого `store.json` автоматически переносятся.
 *
 * Запись инкрементальная (v3.24). Раньше `save()` в каждой транзакции чистил
 * шесть таблиц и заливал их заново: на 1000 пользователях это десятки тысяч
 * строк каждые пару секунд. Теперь SqliteStore помнит, что уже лежит в базе
 * (payload строк в памяти, идентификаторы журналов), и пишет только то, что
 * реально изменилось: изменённые строки — upsert по id, исчезнувшие —
 * точечный DELETE, журналы — дозапись новых id. Отчёт о записи доступен
 * в `lastSave` и в /health (`storage.lastSave`).
 *
 * Используется встроенный `node:sqlite` (Node 22+), без нативных зависимостей.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  applyDiffToWritten,
  buildWrittenState,
  diffIncremental,
  diffSnapshots,
  emptyWrittenState,
  splitEvictedKey,
  type DirtyHints,
  type WrittenState,
} from './snapshotDiff.js';
import type {
  AdminAuditEntry,
  ChatMessage,
  Forecast,
  LedgerEntry,
  MarketSignal,
  UserAccount,
  UserSession,
} from '../src/types.js';

/** Структурно совпадает с PersistedData в store.ts. */
export interface PersistedSnapshot {
  users: UserAccount[];
  sessions: Record<string, UserSession[]>;
  ledger: LedgerEntry[];
  forecasts: Forecast[];
  signals: MarketSignal[];
  signalEvicted?: {
    byStrategy: Record<string, { wins: number; losses: number; refunds: number }>;
    bySymbol: Record<string, { wins: number; losses: number; refunds: number }>;
  };
  chatMessages: ChatMessage[];
  auditLog: AdminAuditEntry[];
  nextLedgerId: number;
  nextAuditId: number;
  meta?: {
    bootSeq: number;
    sessionSecret?: string;
    refreshTokens?: unknown[];
  };
}

const APPEND_ONLY_TABLES = ['balance_ledger', 'admin_audit_log'];

function appendOnlyTriggers(table: string): string {
  return `
CREATE TRIGGER IF NOT EXISTS ${table}_no_update
BEFORE UPDATE ON ${table}
BEGIN
  SELECT RAISE(ABORT, 'append-only: UPDATE запрещён');
END;
CREATE TRIGGER IF NOT EXISTS ${table}_no_delete
BEFORE DELETE ON ${table}
BEGIN
  SELECT RAISE(ABORT, 'append-only: DELETE запрещён');
END;`;
}

export interface SaveReport {
  /** Сколько строк реально записано/удалено по таблицам. */
  users: number;
  sessions: number;
  forecasts: number;
  signals: number;
  chat: number;
  ledger: number;
  audit: number;
  evicted: number;
  meta: number;
  deleted: number;
  /** Итог: 0 — снимок не изменился, транзакция не открывалась. */
  written: number;
  unchanged: boolean;
  durationMs: number;
  at: number;
}

export class SqliteStore {
  private db: DatabaseSync;
  /**
   * Теневая копия того, что уже в базе (общий расчёт — server/snapshotDiff.ts):
   * JSON строк, чтобы не писать неизменившиеся сущности, и множества id для
   * append-only журналов.
   */
  private written: WrittenState = emptyWrittenState();
  /** Что произошло при последней записи (диагностика, тесты). */
  lastSave: SaveReport = SqliteStore.emptyReport();

  constructor(private filePath: string) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private static emptyReport(): SaveReport {
    return {
      users: 0,
      sessions: 0,
      forecasts: 0,
      signals: 0,
      chat: 0,
      ledger: 0,
      audit: 0,
      evicted: 0,
      meta: 0,
      deleted: 0,
      written: 0,
      unchanged: true,
      durationMs: 0,
      at: 0,
    };
  }

  /** Запомнить содержимое базы как «уже записанное» (после load). */
  private remember(snapshot: PersistedSnapshot) {
    this.written = buildWrittenState(snapshot);
  }

  private migrate() {
    this.db.exec(`
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_sessions (user_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS balance_ledger (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  op_type TEXT NOT NULL,
  delta REAL NOT NULL,
  balance_after REAL NOT NULL,
  ref_forecast_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS forecasts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE (user_id, client_request_id)
);
CREATE TABLE IF NOT EXISTS signals (id TEXT PRIMARY KEY, payload TEXT NOT NULL, published_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS signal_evicted (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  wins INTEGER NOT NULL,
  losses INTEGER NOT NULL,
  refunds INTEGER NOT NULL,
  PRIMARY KEY (kind, key)
);
CREATE TABLE IF NOT EXISTS chat_messages (id TEXT PRIMARY KEY, thread_user_id TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id INTEGER PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  action_type TEXT NOT NULL,
  target_user_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON balance_ledger(user_id);
CREATE INDEX IF NOT EXISTS idx_forecasts_user ON forecasts(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_thread ON chat_messages(thread_user_id);
${APPEND_ONLY_TABLES.map(appendOnlyTriggers).join('\n')}
`);
  }

  /** Есть ли в базе хоть один пользователь (то есть данные уже перенесены). */
  hasData(): boolean {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number } | undefined;
    return (row?.n ?? 0) > 0;
  }

  load(): PersistedSnapshot | null {
    if (!this.hasData()) return null;

    const users = (this.db.prepare('SELECT payload FROM users').all() as Array<{ payload: string }>).map(
      (r) => JSON.parse(r.payload) as UserAccount,
    );

    const sessions: Record<string, UserSession[]> = {};
    for (const row of this.db.prepare('SELECT user_id, payload FROM user_sessions').all() as Array<{
      user_id: string;
      payload: string;
    }>) {
      sessions[row.user_id] = JSON.parse(row.payload) as UserSession[];
    }

    const ledger = (
      this.db
        .prepare(
          `SELECT id, user_id, op_type, delta, balance_after, ref_forecast_id, idempotency_key, note, created_at
           FROM balance_ledger ORDER BY id`,
        )
        .all() as Array<Record<string, unknown>>
    ).map(
      (r): LedgerEntry => ({
        id: Number(r.id),
        userId: String(r.user_id),
        opType: String(r.op_type) as LedgerEntry['opType'],
        delta: Number(r.delta),
        balanceAfter: Number(r.balance_after),
        refForecastId: r.ref_forecast_id === null ? null : String(r.ref_forecast_id),
        idempotencyKey: String(r.idempotency_key),
        note: String(r.note),
        createdAt: Number(r.created_at),
      }),
    );

    const forecasts = (
      this.db.prepare('SELECT payload FROM forecasts').all() as Array<{ payload: string }>
    ).map((r) => JSON.parse(r.payload) as Forecast);

    const signals = (
      this.db.prepare('SELECT payload FROM signals ORDER BY published_at DESC').all() as Array<{
        payload: string;
      }>
    ).map((r) => JSON.parse(r.payload) as MarketSignal);

    const chatMessages = (
      this.db.prepare('SELECT payload FROM chat_messages ORDER BY created_at').all() as Array<{
        payload: string;
      }>
    ).map((r) => JSON.parse(r.payload) as ChatMessage);

    const auditLog = (
      this.db
        .prepare(
          `SELECT id, actor_id, actor_name, action_type, target_user_id, reason, created_at
           FROM admin_audit_log ORDER BY id`,
        )
        .all() as Array<Record<string, unknown>>
    ).map(
      (r): AdminAuditEntry => ({
        id: Number(r.id),
        actorId: String(r.actor_id),
        actorName: String(r.actor_name),
        actionType: String(r.action_type) as AdminAuditEntry['actionType'],
        targetUserId: String(r.target_user_id),
        reason: String(r.reason),
        createdAt: Number(r.created_at),
      }),
    );

    const signalEvicted = { byStrategy: {}, bySymbol: {} } as NonNullable<
      PersistedSnapshot['signalEvicted']
    >;
    for (const row of this.db
      .prepare('SELECT kind, key, wins, losses, refunds FROM signal_evicted')
      .all() as Array<{ kind: string; key: string; wins: number; losses: number; refunds: number }>) {
      const target = row.kind === 'bySymbol' ? signalEvicted.bySymbol : signalEvicted.byStrategy;
      target[row.key] = { wins: row.wins, losses: row.losses, refunds: row.refunds };
    }

    const metaRow = this.db.prepare("SELECT value FROM app_meta WHERE key = 'meta'").get() as
      | { value: string }
      | undefined;
    const meta = metaRow ? (JSON.parse(metaRow.value) as PersistedSnapshot['meta']) : undefined;

    const maxLedgerId = ledger.reduce((max, e) => Math.max(max, e.id), 0);
    const maxAuditId = auditLog.reduce((max, e) => Math.max(max, e.id), 0);

    const snapshot: PersistedSnapshot = {
      users,
      sessions,
      ledger,
      forecasts,
      signals,
      signalEvicted,
      chatMessages,
      auditLog,
      nextLedgerId: Math.max(maxLedgerId + 1, 1),
      nextAuditId: Math.max(maxAuditId + 1, 1),
      meta,
    };
    this.remember(snapshot);
    this.written.meta = metaRow?.value ?? null;
    return snapshot;
  }

  /**
   * Запись изменений снимка (v3.24): пишем только то, что отличается от
   * содержимого базы. Мутируемые сущности (users, sessions, forecasts, signals,
   * chat, signal_evicted) обновляются upsert-ом по id и удаляются точечно,
   * журналы (balance_ledger, admin_audit_log) — только дозаписываются новыми
   * id: UPDATE/DELETE-триггеры не срабатывают никогда.
   *
   * Стоимость одной записи пропорциональна числу ИЗМЕНЕНИЙ, а не размеру базы.
   * Сравнение идёт по строке JSON: сериализация сущности и так неизбежна,
   * зато сравнение строк дешевле, чем запись и fsync тех же строк в SQLite.
   */
  save(snapshot: PersistedSnapshot, hints?: DirtyHints): SaveReport {
    const started = Date.now();
    // v3.34: если стор сказал, что именно изменилось, полный пересбор строк
    // не нужен — diff считается только по этим сущностям.
    const next = hints && !hints.full ? null : buildWrittenState(snapshot);
    const diff =
      hints && next === null
        ? diffIncremental(this.written, snapshot, hints)
        : diffSnapshots(this.written, next as WrittenState, snapshot);

    if (diff.written === 0 && diff.deleted === 0) {
      const quiet: SaveReport = {
        ...SqliteStore.emptyReport(),
        unchanged: true,
        durationMs: Date.now() - started,
        at: Date.now(),
      };
      this.lastSave = quiet;
      return quiet;
    }

    const upsertUser = this.db.prepare('INSERT OR REPLACE INTO users (id, payload) VALUES (?, ?)');
    const upsertSession = this.db.prepare(
      'INSERT OR REPLACE INTO user_sessions (user_id, payload) VALUES (?, ?)',
    );
    const upsertLedger = this.db.prepare(
      `INSERT OR IGNORE INTO balance_ledger
        (id, user_id, op_type, delta, balance_after, ref_forecast_id, idempotency_key, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const upsertForecast = this.db.prepare(
      'INSERT OR REPLACE INTO forecasts (id, user_id, client_request_id, payload) VALUES (?, ?, ?, ?)',
    );
    const upsertSignal = this.db.prepare(
      'INSERT OR REPLACE INTO signals (id, payload, published_at) VALUES (?, ?, ?)',
    );
    const upsertChat = this.db.prepare(
      'INSERT OR REPLACE INTO chat_messages (id, thread_user_id, payload, created_at) VALUES (?, ?, ?, ?)',
    );
    const upsertAudit = this.db.prepare(
      `INSERT OR IGNORE INTO admin_audit_log
        (id, actor_id, actor_name, action_type, target_user_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const upsertEvicted = this.db.prepare(
      `INSERT OR REPLACE INTO signal_evicted (kind, key, wins, losses, refunds) VALUES (?, ?, ?, ?, ?)`,
    );
    const upsertMeta = this.db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)');

    const deleteUser = this.db.prepare('DELETE FROM users WHERE id = ?');
    const deleteSession = this.db.prepare('DELETE FROM user_sessions WHERE user_id = ?');
    const deleteForecast = this.db.prepare('DELETE FROM forecasts WHERE id = ?');
    const deleteSignal = this.db.prepare('DELETE FROM signals WHERE id = ?');
    const deleteChat = this.db.prepare('DELETE FROM chat_messages WHERE id = ?');
    const deleteEvicted = this.db.prepare('DELETE FROM signal_evicted WHERE kind = ? AND key = ?');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [id, payload] of diff.changedUsers) upsertUser.run(id, payload);
      for (const id of diff.deletedUsers) deleteUser.run(id);
      for (const [userId, payload] of diff.changedSessions) upsertSession.run(userId, payload);
      for (const id of diff.deletedSessions) deleteSession.run(id);

      for (const { payload, entity } of diff.changedForecasts) {
        upsertForecast.run(entity.id, entity.userId, entity.clientRequestId, payload);
      }
      for (const id of diff.deletedForecasts) deleteForecast.run(id);

      for (const { payload, entity } of diff.changedSignals) {
        upsertSignal.run(entity.id, payload, entity.publishedAt);
      }
      for (const id of diff.deletedSignals) deleteSignal.run(id);

      for (const { payload, entity } of diff.changedChat) {
        upsertChat.run(entity.id, entity.threadUserId, payload, entity.createdAt);
      }
      for (const id of diff.deletedChat) deleteChat.run(id);

      // Журналы: только дозапись новых id
      for (const entry of diff.newLedger) {
        upsertLedger.run(
          entry.id,
          entry.userId,
          entry.opType,
          entry.delta,
          entry.balanceAfter,
          entry.refForecastId,
          entry.idempotencyKey,
          entry.note,
          entry.createdAt,
        );
      }
      for (const entry of diff.newAudit) {
        upsertAudit.run(
          entry.id,
          entry.actorId,
          entry.actorName,
          entry.actionType,
          entry.targetUserId,
          entry.reason,
          entry.createdAt,
        );
      }

      for (const [compound, value] of diff.changedEvicted) {
        const { kind, key } = splitEvictedKey(compound);
        const [wins, losses, refunds] = value.split(',').map(Number);
        upsertEvicted.run(kind, key, wins, losses, refunds);
      }
      for (const compound of diff.deletedEvicted) {
        const { kind, key } = splitEvictedKey(compound);
        deleteEvicted.run(kind, key);
      }

      if (diff.metaChanged) upsertMeta.run('meta', diff.metaValue);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    // Новое состояние фиксируем только после успешного коммита
    if (next) this.written = next;
    else applyDiffToWritten(this.written, diff);

    const result: SaveReport = {
      users: diff.changedUsers.length,
      sessions: diff.changedSessions.length,
      forecasts: diff.changedForecasts.length,
      signals: diff.changedSignals.length,
      chat: diff.changedChat.length,
      ledger: diff.newLedger.length,
      audit: diff.newAudit.length,
      evicted: diff.changedEvicted.length,
      meta: diff.metaChanged ? 1 : 0,
      deleted: diff.deleted,
      written: diff.written,
      unchanged: false,
      durationMs: Date.now() - started,
      at: Date.now(),
    };
    this.lastSave = result;
    return result;
  }

  /** Диагностика для API/тестов. */
  stats() {
    const count = (table: string) =>
      (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const journal = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    return {
      journalMode: journal.journal_mode,
      users: count('users'),
      ledger: count('balance_ledger'),
      forecasts: count('forecasts'),
      signals: count('signals'),
      chatMessages: count('chat_messages'),
      auditLog: count('admin_audit_log'),
      appendOnlyTriggers: APPEND_ONLY_TABLES.length * 2,
      /** Сколько строк записала последняя транзакция (v3.24). */
      lastSave: this.lastSave,
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      // уже закрыта
    }
  }
}
