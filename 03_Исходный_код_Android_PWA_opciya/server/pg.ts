/**
 * Хранилище на PostgreSQL (v3.25) — второй бэкенд рядом с SQLite.
 *
 * Зачем: SQLite WAL держит одного писателя и один узел. Для роста (несколько
 * инстансов API, аналитика по тикам, реплика для бэкапов) нужна настоящая
 * СУБД. Контракт тот же, что у `SqliteStore` (hasData/load/save/stats/close),
 * но асинхронный: у `pg` нет синхронного API, и это честно отражено в сигнатурах.
 *
 * Схема: источник истины для сущности — `payload jsonb` (модель приложения пока
 * объектная), а «горячие» поля вынесены в ГЕНЕРИРУЕМЫЕ колонки
 * (`status`, `role`, `symbol`, `opened_at`…). Это даёт индексы и SQL-аналитику
 * без дублирования логики: колонки всегда равны содержимому payload, их нельзя
 * рассинхронизировать. Когда объекты окончательно разложатся на колонки,
 * generated-колонки просто станут обычными.
 *
 * Журналы (`balance_ledger`, `admin_audit_log`) защищены триггерами в самой
 * СУБД: UPDATE/DELETE запрещены, как и в SQLite-версии. Запись — инкрементальная,
 * ровно по тому же diff-у, что и в SQLite (`server/snapshotDiff.ts`).
 *
 * Не подключено автоматически: включается `STORE_BACKEND=postgres` +
 * `DATABASE_URL`. По умолчанию приложение продолжает жить на SQLite.
 */
import { Pool } from 'pg';
import type { PersistedSnapshot } from './db.js';
import type { AdminAuditEntry, ChatMessage, Forecast, LedgerEntry, MarketSignal, UserAccount, UserSession } from '../src/types.js';
import {
  applyDiffToWritten,
  buildWrittenState,
  canonicalJson,
  diffIncremental,
  diffSnapshots,
  emptyWrittenState,
  type DirtyHints,
  splitEvictedKey,
  type WrittenState,
} from './snapshotDiff.js';

/**
 * DDL. Генерируемые колонки — PG 12+; `jsonb` вместо `json`, чтобы сравнивать
 * и индексировать без перепарсинга. Триггеры append-only — в PL/pgSQL.
 */
const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  payload     JSONB NOT NULL,
  role        TEXT GENERATED ALWAYS AS (payload->>'role') STORED,
  status      TEXT GENERATED ALWAYS AS (payload->>'status') STORED,
  contact     TEXT GENERATED ALWAYS AS (lower(payload->>'contact')) STORED,
  deleted_at  TEXT GENERATED ALWAYS AS (payload->>'deletedAt') STORED
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_contact_uniq ON users (contact) WHERE contact IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS users_status_idx ON users (status)`,
  `CREATE TABLE IF NOT EXISTS user_sessions (
  user_id  TEXT PRIMARY KEY,
  payload  JSONB NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS balance_ledger (
  id               BIGINT PRIMARY KEY,
  user_id          TEXT   NOT NULL,
  op_type          TEXT   NOT NULL,
  delta            BIGINT NOT NULL,
  balance_after    BIGINT NOT NULL,
  ref_forecast_id  TEXT,
  idempotency_key  TEXT   NOT NULL UNIQUE,
  note             TEXT   NOT NULL,
  created_at       BIGINT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS ledger_user_idx ON balance_ledger (user_id, id)`,
  `CREATE TABLE IF NOT EXISTS forecasts (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  client_request_id  TEXT NOT NULL,
  payload            JSONB NOT NULL,
  status             TEXT GENERATED ALWAYS AS (payload->>'status') STORED,
  symbol             TEXT GENERATED ALWAYS AS (payload->>'symbol') STORED,
  opened_at          BIGINT GENERATED ALWAYS AS ((payload->>'openedAt')::bigint) STORED,
  expires_at         BIGINT GENERATED ALWAYS AS ((payload->>'expiresAt')::bigint) STORED,
  UNIQUE (user_id, client_request_id)
)`,
  `CREATE INDEX IF NOT EXISTS forecasts_user_idx ON forecasts (user_id)`,
  `CREATE INDEX IF NOT EXISTS forecasts_status_idx ON forecasts (status, expires_at)`,
  `CREATE TABLE IF NOT EXISTS signals (
  id           TEXT PRIMARY KEY,
  payload      JSONB NOT NULL,
  published_at BIGINT NOT NULL,
  strategy     TEXT GENERATED ALWAYS AS (payload->>'strategyCode') STORED,
  symbol       TEXT GENERATED ALWAYS AS (payload->>'symbol') STORED,
  outcome      TEXT GENERATED ALWAYS AS (payload->>'outcome') STORED
)`,
  `CREATE INDEX IF NOT EXISTS signals_published_idx ON signals (published_at DESC)`,
  `CREATE TABLE IF NOT EXISTS signal_evicted (
  kind    TEXT NOT NULL,
  key     TEXT NOT NULL,
  wins    BIGINT NOT NULL,
  losses  BIGINT NOT NULL,
  refunds BIGINT NOT NULL,
  PRIMARY KEY (kind, key)
)`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
  id              TEXT PRIMARY KEY,
  thread_user_id  TEXT NOT NULL,
  payload         JSONB NOT NULL,
  created_at      BIGINT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS chat_thread_idx ON chat_messages (thread_user_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS admin_audit_log (
  id              BIGINT PRIMARY KEY,
  actor_id        TEXT NOT NULL,
  actor_name      TEXT NOT NULL,
  action_type     TEXT NOT NULL,
  target_user_id  TEXT NOT NULL,
  reason          TEXT NOT NULL,
  created_at      BIGINT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS audit_target_idx ON admin_audit_log (target_user_id, id)`,
  `CREATE OR REPLACE FUNCTION opciya_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % в таблице % запрещён', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS balance_ledger_append_only ON balance_ledger`,
  `CREATE TRIGGER balance_ledger_append_only
  BEFORE UPDATE OR DELETE ON balance_ledger
  FOR EACH ROW EXECUTE FUNCTION opciya_append_only()`,
  `DROP TRIGGER IF EXISTS admin_audit_log_append_only ON admin_audit_log`,
  `CREATE TRIGGER admin_audit_log_append_only
  BEFORE UPDATE OR DELETE ON admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION opciya_append_only()`,
];

/** Весь скрипт целиком — для psql/документации. */
export const PG_SCHEMA = SCHEMA_STATEMENTS.join(';\n\n') + ';\n';


/** Отчёт о записи — тот же контракт, что у SQLite-версии. */
export interface PgSaveReport {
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
  written: number;
  unchanged: boolean;
  durationMs: number;
  at: number;
}

/**
 * Минимальный интерфейс, который нужен хранилищу: `query` + транзакционный
 * `connect`. Благодаря нему PgStore можно прогнать на встроенном PostgreSQL
 * (PGlite) локально, без сервера и Docker — и отладить SQL до CI.
 */
export interface PgQueryable {
  query<T = unknown>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Выполнить скрипт из нескольких команд (DDL). Есть у PGlite; у `pg` — query. */
  exec?(sql: string): Promise<unknown>;
}

export interface PgExecutor extends PgQueryable {
  connect(): Promise<PgQueryable & { release(): void }>;
  end(): Promise<void>;
}

const emptyReport = (): PgSaveReport => ({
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
});

export class PgStore {
  private pool: PgExecutor;
  private written: WrittenState = emptyWrittenState();
  lastSave: PgSaveReport = emptyReport();

  /**
   * `connectionString` — обычная строка подключения (`pg.Pool`).
   * Либо готовый исполнитель (тесты на PGlite, внешний пул).
   */
  constructor(target: string | PgExecutor) {
    this.pool =
      typeof target === 'string'
        ? (new Pool({ connectionString: target, max: 4, connectionTimeoutMillis: 10_000 }) as unknown as PgExecutor)
        : target;
  }

  /** Создать схему (идемпотентно). Ошибка подключения пробрасывается наверх. */
  async init(): Promise<void> {
    const client = await this.pool.connect();
    try {
      // По одному statement-у: не зависим от того, разрешает ли драйвер
      // multi-statement строку (pg — да, PGlite — нет), и видно, какой именно
      // оператор сломался.
      for (const statement of SCHEMA_STATEMENTS) {
        await client.query(statement);
      }
    } finally {
      client.release();
    }
  }

  async hasData(): Promise<boolean> {
    const res = await this.pool.query<{ n: string }>('SELECT COUNT(*)::text AS n FROM users');
    return Number(res.rows[0]?.n ?? 0) > 0;
  }

  async load(): Promise<PersistedSnapshot | null> {
    if (!(await this.hasData())) return null;

    const [users, sessions, ledger, forecasts, signals, chat, audit, evicted, metaRow] =
      await Promise.all([
        this.pool.query<{ payload: UserAccount }>('SELECT payload FROM users'),
        this.pool.query<{ user_id: string; payload: UserSession[] }>('SELECT user_id, payload FROM user_sessions'),
        this.pool.query<Record<string, unknown>>(
          `SELECT id, user_id, op_type, delta, balance_after, ref_forecast_id, idempotency_key, note, created_at
             FROM balance_ledger ORDER BY id`,
        ),
        this.pool.query<{ payload: Forecast }>('SELECT payload FROM forecasts'),
        this.pool.query<{ payload: MarketSignal }>('SELECT payload FROM signals ORDER BY published_at DESC'),
        this.pool.query<{ payload: ChatMessage }>('SELECT payload FROM chat_messages ORDER BY created_at'),
        this.pool.query<Record<string, unknown>>(
          `SELECT id, actor_id, actor_name, action_type, target_user_id, reason, created_at
             FROM admin_audit_log ORDER BY id`,
        ),
        this.pool.query<{ kind: string; key: string; wins: string; losses: string; refunds: string }>(
          'SELECT kind, key, wins, losses, refunds FROM signal_evicted',
        ),
        this.pool.query<{ value: PersistedSnapshot['meta'] }>(
          "SELECT value FROM app_meta WHERE key = 'meta'",
        ),
      ]);

    const ledgerRows: LedgerEntry[] = ledger.rows.map((r) => ({
      id: Number(r.id),
      userId: String(r.user_id),
      opType: String(r.op_type) as LedgerEntry['opType'],
      delta: Number(r.delta),
      balanceAfter: Number(r.balance_after),
      refForecastId: r.ref_forecast_id === null ? null : String(r.ref_forecast_id),
      idempotencyKey: String(r.idempotency_key),
      note: String(r.note),
      createdAt: Number(r.created_at),
    }));

    const auditRows: AdminAuditEntry[] = audit.rows.map((r) => ({
      id: Number(r.id),
      actorId: String(r.actor_id),
      actorName: String(r.actor_name),
      actionType: String(r.action_type) as AdminAuditEntry['actionType'],
      targetUserId: String(r.target_user_id),
      reason: String(r.reason),
      createdAt: Number(r.created_at),
    }));

    const sessionsMap: Record<string, UserSession[]> = {};
    for (const row of sessions.rows) sessionsMap[row.user_id] = row.payload;

    const signalEvicted = {
      byStrategy: {} as NonNullable<PersistedSnapshot['signalEvicted']>['byStrategy'],
      bySymbol: {} as NonNullable<PersistedSnapshot['signalEvicted']>['bySymbol'],
    };
    for (const row of evicted.rows) {
      const target = row.kind === 'bySymbol' ? signalEvicted.bySymbol : signalEvicted.byStrategy;
      target[row.key] = { wins: Number(row.wins), losses: Number(row.losses), refunds: Number(row.refunds) };
    }

    const maxLedgerId = ledgerRows.reduce((max, e) => Math.max(max, e.id), 0);
    const maxAuditId = auditRows.reduce((max, e) => Math.max(max, e.id), 0);

    const snapshot: PersistedSnapshot = {
      users: users.rows.map((r) => r.payload),
      sessions: sessionsMap,
      ledger: ledgerRows,
      forecasts: forecasts.rows.map((r) => r.payload),
      signals: signals.rows.map((r) => r.payload),
      signalEvicted,
      chatMessages: chat.rows.map((r) => r.payload),
      auditLog: auditRows,
      nextLedgerId: Math.max(maxLedgerId + 1, 1),
      nextAuditId: Math.max(maxAuditId + 1, 1),
      meta: metaRow.rows[0]?.value,
    };

    this.written = buildWrittenState(snapshot, { canonical: true });
    // В базе может не быть строки meta — тогда писать её нужно
    this.written.meta = metaRow.rows[0] ? canonicalJson(metaRow.rows[0].value) : null;
    return snapshot;
  }

  /**
   * Записать изменения. Одна транзакция: либо весь diff, либо ничего.
   * Если ничего не изменилось — соединение не берётся вовсе.
   */
  async save(snapshot: PersistedSnapshot, hints?: DirtyHints): Promise<PgSaveReport> {
    const started = Date.now();
    // canonical: jsonb переставляет ключи, поэтому сравниваем каноническую форму.
    // v3.34: при наличии подсказок пересобираем строки только изменившихся сущностей.
    const next = hints && !hints.full ? null : buildWrittenState(snapshot, { canonical: true });
    const diff = next
      ? diffSnapshots(this.written, next, snapshot, { canonical: true })
      : diffIncremental(this.written, snapshot, hints as DirtyHints, { canonical: true });

    if (diff.written === 0 && diff.deleted === 0) {
      const quiet = { ...emptyReport(), unchanged: true, durationMs: Date.now() - started, at: Date.now() };
      this.lastSave = quiet;
      return quiet;
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      try {
        for (const [id, payload] of diff.changedUsers) {
          await client.query(
            'INSERT INTO users (id, payload) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload',
            [id, payload],
          );
        }
        for (const id of diff.deletedUsers) await client.query('DELETE FROM users WHERE id = $1', [id]);

        for (const [userId, payload] of diff.changedSessions) {
          await client.query(
            'INSERT INTO user_sessions (user_id, payload) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET payload = EXCLUDED.payload',
            [userId, payload],
          );
        }
        for (const id of diff.deletedSessions) {
          await client.query('DELETE FROM user_sessions WHERE user_id = $1', [id]);
        }

        for (const { payload, entity } of diff.changedForecasts) {
          await client.query(
            `INSERT INTO forecasts (id, user_id, client_request_id, payload)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload`,
            [entity.id, entity.userId, entity.clientRequestId, payload],
          );
        }
        for (const id of diff.deletedForecasts) await client.query('DELETE FROM forecasts WHERE id = $1', [id]);

        for (const { payload, entity } of diff.changedSignals) {
          await client.query(
            `INSERT INTO signals (id, payload, published_at) VALUES ($1, $2::jsonb, $3)
             ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload, published_at = EXCLUDED.published_at`,
            [entity.id, payload, entity.publishedAt],
          );
        }
        for (const id of diff.deletedSignals) await client.query('DELETE FROM signals WHERE id = $1', [id]);

        for (const { payload, entity } of diff.changedChat) {
          await client.query(
            `INSERT INTO chat_messages (id, thread_user_id, payload, created_at) VALUES ($1, $2, $3::jsonb, $4)
             ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload`,
            [entity.id, entity.threadUserId, payload, entity.createdAt],
          );
        }
        for (const id of diff.deletedChat) await client.query('DELETE FROM chat_messages WHERE id = $1', [id]);

        // Журналы: только дозапись; ON CONFLICT DO NOTHING — повторная отправка
        // того же diff-а после сетевой ошибки не ломает append-only
        for (const entry of diff.newLedger) {
          await client.query(
            `INSERT INTO balance_ledger
               (id, user_id, op_type, delta, balance_after, ref_forecast_id, idempotency_key, note, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id) DO NOTHING`,
            [
              entry.id,
              entry.userId,
              entry.opType,
              entry.delta,
              entry.balanceAfter,
              entry.refForecastId,
              entry.idempotencyKey,
              entry.note,
              entry.createdAt,
            ],
          );
        }
        for (const entry of diff.newAudit) {
          await client.query(
            `INSERT INTO admin_audit_log
               (id, actor_id, actor_name, action_type, target_user_id, reason, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (id) DO NOTHING`,
            [entry.id, entry.actorId, entry.actorName, entry.actionType, entry.targetUserId, entry.reason, entry.createdAt],
          );
        }

        for (const [compound, value] of diff.changedEvicted) {
          const { kind, key } = splitEvictedKey(compound);
          const [wins, losses, refunds] = value.split(',').map(Number);
          await client.query(
            `INSERT INTO signal_evicted (kind, key, wins, losses, refunds) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (kind, key) DO UPDATE
               SET wins = EXCLUDED.wins, losses = EXCLUDED.losses, refunds = EXCLUDED.refunds`,
            [kind, key, wins, losses, refunds],
          );
        }
        for (const compound of diff.deletedEvicted) {
          const { kind, key } = splitEvictedKey(compound);
          await client.query('DELETE FROM signal_evicted WHERE kind = $1 AND key = $2', [kind, key]);
        }

        if (diff.metaChanged) {
          await client.query(
            `INSERT INTO app_meta (key, value) VALUES ('meta', $1::jsonb)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
            [diff.metaValue],
          );
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    } finally {
      client.release();
    }

    if (next) this.written = next;
    else applyDiffToWritten(this.written, diff);

    const result: PgSaveReport = {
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

  async stats(): Promise<{
    backend: 'postgres';
    users: number;
    ledger: number;
    forecasts: number;
    signals: number;
    chatMessages: number;
    auditLog: number;
    lastSave: PgSaveReport;
  }> {
    const res = await this.pool.query<{
      users: string;
      ledger: string;
      forecasts: string;
      signals: string;
      chat: string;
      audit: string;
    }>(`SELECT
          (SELECT COUNT(*) FROM users)::text AS users,
          (SELECT COUNT(*) FROM balance_ledger)::text AS ledger,
          (SELECT COUNT(*) FROM forecasts)::text AS forecasts,
          (SELECT COUNT(*) FROM signals)::text AS signals,
          (SELECT COUNT(*) FROM chat_messages)::text AS chat,
          (SELECT COUNT(*) FROM admin_audit_log)::text AS audit`);
    const row = res.rows[0];
    return {
      backend: 'postgres',
      users: Number(row.users),
      ledger: Number(row.ledger),
      forecasts: Number(row.forecasts),
      signals: Number(row.signals),
      chatMessages: Number(row.chat),
      auditLog: Number(row.audit),
      lastSave: this.lastSave,
    };
  }

  /** Проверка соединения для /ready и healthcheck контейнера. */
  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }
}
