-- ============================================================================
-- «Опция» — целевая схема PostgreSQL 16 + TimescaleDB (Этап 4)
--
-- Зачем: сейчас приложение работает на SQLite (`server/db.ts`), где сущности
-- лежат в колонке `payload TEXT` (JSON). Для прототипа это быстро и удобно, но
-- аналитика («точность по инструменту/сроку/тегу/сессии», сверка ledger,
-- калибровка квантúлей) требует нормальных колонок и индексов, а тики — таблицы
-- с временными рядами.
--
-- Этот файл — НЕ активная миграция и не запускается сервером: он фиксирует
-- целевую типизированную схему, чтобы переход не проектировался заново.
-- Порядок применения при переезде:
--   1) CREATE EXTENSION timescaledb; CREATE EXTENSION pgcrypto;
--   2) psql -f server/sql/postgres.sql
--   3) перенос данных из SQLite (payload → колонки) отдельным скриптом,
--      сверка контрольных сумм ledger до/после.
--
-- Принципы, перенесённые из SQLite-версии:
--   • balance_ledger и admin_audit_log — append-only (триггеры ниже);
--   • money-подобные величины (баллы) — целые числа, без float;
--   • время — timestamptz, все расчёты в UTC;
--   • идемпотентность клиентских запросов — UNIQUE по client_request_id.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;      -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS timescaledb;   -- hypertables + continuous aggregates

-- ---------------------------------------------------------------- пользователи
CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  display_name    TEXT        NOT NULL,
  contact         TEXT        NOT NULL,
  role            TEXT        NOT NULL CHECK (role IN ('USER', 'MANAGER')),
  status          TEXT        NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'BLOCKED')),
  block_reason    TEXT,
  balance         BIGINT      NOT NULL DEFAULT 0 CHECK (balance >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at    TIMESTAMPTZ,
  -- 152-ФЗ: факт согласия фиксируем отдельно от контакта
  consent_152fz_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS users_contact_uniq ON users (lower(contact));

-- ---------------------------------------------------- устройства/сессии (UI)
CREATE TABLE IF NOT EXISTS user_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  device_label TEXT NOT NULL,
  user_agent   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions (user_id, last_seen_at DESC);

-- ------------------------------------------------ refresh-токены (ротация)
-- Хранится только SHA-256 от токена. Одноразовый: used_at + family_id дают
-- детект повторного использования (server/refreshTokens.ts).
CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash   CHAR(64) PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('USER', 'MANAGER')),
  mfa          BOOLEAN NOT NULL DEFAULT false,
  family_id    TEXT NOT NULL,
  issued_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  used_at      TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx ON refresh_tokens (user_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS refresh_tokens_expiry_idx ON refresh_tokens (expires_at);

-- --------------------------------------------------- журнал баланса (append-only)
CREATE TABLE IF NOT EXISTS balance_ledger (
  id            BIGSERIAL PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id),
  op_type       TEXT NOT NULL CHECK (op_type IN (
                  'WELCOME_BONUS', 'STAKE_LOCK', 'STAKE_UNLOCK', 'PAYOUT',
                  'REFUND', 'ADJUSTMENT', 'RESET')),
  delta         BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  forecast_id   TEXT,
  comment       TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS balance_ledger_user_idx ON balance_ledger (user_id, id);
CREATE INDEX IF NOT EXISTS balance_ledger_forecast_idx ON balance_ledger (forecast_id)
  WHERE forecast_id IS NOT NULL;

-- ---------------------------------------------------------------- прогнозы
CREATE TABLE IF NOT EXISTS forecasts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           TEXT NOT NULL REFERENCES users (id),
  client_request_id TEXT NOT NULL,
  symbol            TEXT NOT NULL,
  direction         TEXT NOT NULL CHECK (direction IN ('HIGHER', 'LOWER', 'CORRIDOR')),
  duration_sec      INTEGER NOT NULL CHECK (duration_sec BETWEEN 30 AND 21600),
  stake             BIGINT NOT NULL CHECK (stake > 0),
  payout_k          NUMERIC(4, 2) NOT NULL DEFAULT 0.80,
  -- фиксация входа (Quote Lock)
  entry_price       NUMERIC(18, 8) NOT NULL,
  entry_quote_id    TEXT,
  corridor_lower    NUMERIC(18, 8),
  corridor_upper    NUMERIC(18, 8),
  corridor_sigma    DOUBLE PRECISION,
  -- экспирация
  expires_at        TIMESTAMPTZ NOT NULL,
  settled_at        TIMESTAMPTZ,
  exit_price        NUMERIC(18, 8),
  status            TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN (
                      'OPEN', 'WON', 'LOST', 'REFUNDED', 'VOIDED')),
  net_delta         BIGINT,
  settlement_delay_ms INTEGER,
  -- дневник (v3.11)
  tag               TEXT CHECK (tag IN ('SIGNAL', 'TREND', 'LEVEL', 'RANGE', 'TEST')),
  note              VARCHAR(140),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT forecasts_client_request_uniq UNIQUE (user_id, client_request_id),
  CONSTRAINT forecasts_corridor_bounds CHECK (
    (direction <> 'CORRIDOR') OR (corridor_lower IS NOT NULL AND corridor_upper IS NOT NULL
                                  AND corridor_lower < corridor_upper))
);

CREATE INDEX IF NOT EXISTS forecasts_user_created_idx ON forecasts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS forecasts_open_idx ON forecasts (status, expires_at) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS forecasts_analytics_idx ON forecasts (user_id, symbol, duration_sec, status);
CREATE INDEX IF NOT EXISTS forecasts_tag_idx ON forecasts (tag) WHERE tag IS NOT NULL;

-- ---------------------------------------------------------------- сигналы
CREATE TABLE IF NOT EXISTS signals (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol       TEXT NOT NULL,
  timeframe    TEXT NOT NULL,
  strategy     TEXT NOT NULL,
  direction    TEXT NOT NULL CHECK (direction IN ('HIGHER', 'LOWER')),
  entry_price  NUMERIC(18, 8) NOT NULL,
  target_price NUMERIC(18, 8),
  stop_price   NUMERIC(18, 8),
  confidence   DOUBLE PRECISION NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  sample_size  INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'WON', 'LOST', 'REFUNDED')),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ,
  settled_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS signals_published_idx ON signals (published_at DESC);
CREATE INDEX IF NOT EXISTS signals_strategy_idx ON signals (strategy, status);

-- Счётчики вытесненных из ленты сигналов (аналог SQLite signal_evicted):
-- статистика стратегий не «обнуляется» при очистке ленты.
CREATE TABLE IF NOT EXISTS signal_evicted (
  strategy TEXT NOT NULL,
  symbol   TEXT NOT NULL,
  wins     INTEGER NOT NULL DEFAULT 0,
  losses   INTEGER NOT NULL DEFAULT 0,
  refunds  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (strategy, symbol)
);

-- ---------------------------------------------------------------- чат 1-на-1
CREATE TABLE IF NOT EXISTS chat_messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_user_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  sender_user_id   TEXT NOT NULL,
  sender_role      TEXT NOT NULL CHECK (sender_role IN ('USER', 'MANAGER')),
  body_text        TEXT NOT NULL CHECK (char_length(body_text) <= 4000),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at          TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS chat_thread_idx ON chat_messages (thread_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS chat_unread_idx ON chat_messages (thread_user_id)
  WHERE read_at IS NULL;

-- Вложения чата: серверная очистка EXIF уже сделана (server/images.ts),
-- здесь фиксируем и результат очистки — для аудита.
CREATE TABLE IF NOT EXISTS chat_attachments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id    UUID NOT NULL REFERENCES chat_messages (id) ON DELETE CASCADE,
  mime_type     TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5 * 1024 * 1024),
  removed_tags  TEXT[] NOT NULL DEFAULT '{}',
  removed_bytes INTEGER NOT NULL DEFAULT 0,
  data          BYTEA NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ------------------------------------------------------- аудит руководителя
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    TEXT NOT NULL,
  action      TEXT NOT NULL,
  target_id   TEXT,
  reason      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_audit_target_idx ON admin_audit_log (target_id, id);

-- --------------------------------------------------- рыночные данные (Timescale)
-- 5-секундные тики. Hypertable с чанком в 1 день; политика хранения ставится
-- отдельно (см. блок в конце), чтобы на стенде не удалять данные неожиданно.
CREATE TABLE IF NOT EXISTS market_ticks (
  ts      TIMESTAMPTZ NOT NULL,
  symbol  TEXT NOT NULL,
  bid     NUMERIC(18, 8) NOT NULL,
  ask     NUMERIC(18, 8) NOT NULL,
  mid     NUMERIC(18, 8) GENERATED ALWAYS AS ((bid + ask) / 2) STORED,
  source  TEXT NOT NULL,
  PRIMARY KEY (symbol, ts)
);

SELECT create_hypertable('market_ticks', by_range('ts', INTERVAL '1 day'),
                         if_not_exists => TRUE);

-- Готовые свечи (собираются воркером из тиков; в SQLite версии — в памяти).
CREATE TABLE IF NOT EXISTS candles (
  symbol  TEXT NOT NULL,
  tf      TEXT NOT NULL CHECK (tf IN ('5s', '15s', '1m', '5m', '15m', '1h')),
  ts      TIMESTAMPTZ NOT NULL,
  open    NUMERIC(18, 8) NOT NULL,
  high    NUMERIC(18, 8) NOT NULL,
  low     NUMERIC(18, 8) NOT NULL,
  close   NUMERIC(18, 8) NOT NULL,
  volume  NUMERIC(24, 8) NOT NULL DEFAULT 0,
  PRIMARY KEY (symbol, tf, ts)
);

SELECT create_hypertable('candles', by_range('ts', INTERVAL '7 days'), if_not_exists => TRUE);

-- ----------------------------------------------------------------------------
-- Непрерывный агрегат: минутные бары из 5-секундных тиков. Держит аналитику
-- волатильности (короткий горизонт, σ_30с/σ_60с) без полного сканирования.
-- ----------------------------------------------------------------------------
CREATE MATERIALIZED VIEW IF NOT EXISTS candles_1m
WITH (timescaledb.continuous) AS
SELECT
  symbol,
  time_bucket(INTERVAL '1 minute', ts) AS bucket,
  first(mid, ts)  AS open,
  max(mid)        AS high,
  min(mid)        AS low,
  last(mid, ts)   AS close,
  count(*)        AS ticks
FROM market_ticks
GROUP BY symbol, bucket
WITH NO DATA;

-- Политики включаются осознанно на проде (на стенде история нужна целиком):
-- SELECT add_continuous_aggregate_policy('candles_1m',
--   start_offset => INTERVAL '3 days', end_offset => INTERVAL '1 minute',
--   schedule_interval => INTERVAL '1 minute');
-- SELECT add_retention_policy('market_ticks', INTERVAL '90 days');

-- ----------------------------------------------------------------------------
-- Append-only: те же гарантии, что и триггеры *_no_update/_no_delete в SQLite.
-- UPDATE/DELETE по ledger и аудиту запрещены на уровне БД, а не приложения.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION deny_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'append-only: % в таблице % запрещён', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS balance_ledger_no_update ON balance_ledger;
CREATE TRIGGER balance_ledger_no_update BEFORE UPDATE OR DELETE ON balance_ledger
  FOR EACH ROW EXECUTE FUNCTION deny_mutation();

DROP TRIGGER IF EXISTS admin_audit_log_no_update ON admin_audit_log;
CREATE TRIGGER admin_audit_log_no_update BEFORE UPDATE OR DELETE ON admin_audit_log
  FOR EACH ROW EXECUTE FUNCTION deny_mutation();

-- ----------------------------------------------------------------------------
-- Роли: приложение пишет, но не правит историю; аналитика — только чтение.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'opciya_app') THEN
    CREATE ROLE opciya_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'opciya_analytics') THEN
    CREATE ROLE opciya_analytics LOGIN;
  END IF;
END
$$;

GRANT SELECT, INSERT ON users, forecasts, chat_messages, chat_attachments,
      refresh_tokens, user_sessions, signals, signal_evicted, market_ticks, candles
  TO opciya_app;
GRANT SELECT, INSERT ON balance_ledger, admin_audit_log TO opciya_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO opciya_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO opciya_analytics;
