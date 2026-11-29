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
 * Используется встроенный `node:sqlite` (Node 22+), без нативных зависимостей.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

export class SqliteStore {
  private db: DatabaseSync;

  constructor(private filePath: string) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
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

    return {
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
  }

  /**
   * Полная синхронизация снимка в базу в одной транзакции.
   * Мутируемые сущности перезаписываются, журналы — только дозаписываются
   * (INSERT OR IGNORE), поэтому UPDATE/DELETE-триггеры не срабатывают никогда.
   */
  save(snapshot: PersistedSnapshot) {
    const insertUser = this.db.prepare('INSERT OR REPLACE INTO users (id, payload) VALUES (?, ?)');
    const insertSession = this.db.prepare(
      'INSERT OR REPLACE INTO user_sessions (user_id, payload) VALUES (?, ?)',
    );
    const insertLedger = this.db.prepare(
      `INSERT OR IGNORE INTO balance_ledger
        (id, user_id, op_type, delta, balance_after, ref_forecast_id, idempotency_key, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertForecast = this.db.prepare(
      'INSERT OR REPLACE INTO forecasts (id, user_id, client_request_id, payload) VALUES (?, ?, ?, ?)',
    );
    const insertSignal = this.db.prepare(
      'INSERT OR REPLACE INTO signals (id, payload, published_at) VALUES (?, ?, ?)',
    );
    const insertChat = this.db.prepare(
      'INSERT OR REPLACE INTO chat_messages (id, thread_user_id, payload, created_at) VALUES (?, ?, ?, ?)',
    );
    const insertAudit = this.db.prepare(
      `INSERT OR IGNORE INTO admin_audit_log
        (id, actor_id, actor_name, action_type, target_user_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertEvicted = this.db.prepare(
      `INSERT OR REPLACE INTO signal_evicted (kind, key, wins, losses, refunds) VALUES (?, ?, ?, ?, ?)`,
    );
    const upsertMeta = this.db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)');

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM users');
      this.db.exec('DELETE FROM user_sessions');
      this.db.exec('DELETE FROM forecasts');
      this.db.exec('DELETE FROM signals');
      this.db.exec('DELETE FROM chat_messages');
      this.db.exec('DELETE FROM signal_evicted');

      for (const u of snapshot.users) insertUser.run(u.id, JSON.stringify(u));
      for (const [userId, list] of Object.entries(snapshot.sessions)) {
        insertSession.run(userId, JSON.stringify(list));
      }
      for (const f of snapshot.forecasts) insertForecast.run(f.id, f.userId, f.clientRequestId, JSON.stringify(f));
      for (const s of snapshot.signals) insertSignal.run(s.id, JSON.stringify(s), s.publishedAt);
      for (const m of snapshot.chatMessages) insertChat.run(m.id, m.threadUserId, JSON.stringify(m), m.createdAt);

      // Журналы только дозаписываем — существующие строки не трогаем
      for (const e of snapshot.ledger) {
        insertLedger.run(
          e.id,
          e.userId,
          e.opType,
          e.delta,
          e.balanceAfter,
          e.refForecastId,
          e.idempotencyKey,
          e.note,
          e.createdAt,
        );
      }
      for (const a of snapshot.auditLog) {
        insertAudit.run(a.id, a.actorId, a.actorName, a.actionType, a.targetUserId, a.reason, a.createdAt);
      }

      const evicted = snapshot.signalEvicted;
      if (evicted) {
        for (const [key, c] of Object.entries(evicted.byStrategy)) {
          insertEvicted.run('byStrategy', key, c.wins, c.losses, c.refunds);
        }
        for (const [key, c] of Object.entries(evicted.bySymbol)) {
          insertEvicted.run('bySymbol', key, c.wins, c.losses, c.refunds);
        }
      }

      upsertMeta.run('meta', JSON.stringify(snapshot.meta ?? {}));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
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
