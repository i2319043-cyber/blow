/**
 * Миграция SQLite → PostgreSQL (v3.25).
 *
 * Задача не «скопировать строки», а **доказать**, что после переезда деньги и
 * журналы совпадают: приложение считает баланс по ledger, и потеря одной записи
 * превращается в «исчезнувшие» баллы у конкретного человека. Поэтому миграция
 * сразу после записи читает PG заново и сверяет контрольные суммы.
 *
 * Правила:
 *  • источник открывается только на чтение — если что-то пойдёт не так, SQLite
 *    остаётся нетронутым (переключение бэкенда — отдельное действие владельца);
 *  • PG должен быть пустым: миграция в непустую базу — почти всегда ошибка
 *    (перепутали DATABASE_URL), и лучше остановиться, чем смешать данные;
 *  • сверяются: число пользователей/прогнозов/сигналов/сообщений, число и суммы
 *    журнала (`SUM(delta)`, `SUM(balance_after)`), максимумы id и число
 *    аудит-записей. Любое расхождение — исключение с описанием.
 */
import { SqliteStore, type PersistedSnapshot } from './db.js';
import { PgStore } from './pg.js';
import type { LedgerEntry, AdminAuditEntry } from '../src/types.js';

export interface Checksum {
  users: number;
  forecasts: number;
  signals: number;
  chatMessages: number;
  ledgerRows: number;
  ledgerSumDelta: number;
  ledgerSumBalanceAfter: number;
  ledgerMaxId: number;
  auditRows: number;
  auditMaxId: number;
}

export interface MigrationReport {
  from: string;
  snapshot: Checksum;
  target: Checksum;
  verified: boolean;
  durationMs: number;
}

/** Деньги — целые, но сумма Float-ов могла бы «дрожать»: округляем до тысячных. */
function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function checksumOf(snapshot: {
  users: unknown[];
  forecasts: unknown[];
  signals: unknown[];
  chatMessages: unknown[];
  ledger: LedgerEntry[];
  auditLog: AdminAuditEntry[];
}): Checksum {
  return {
    users: snapshot.users.length,
    forecasts: snapshot.forecasts.length,
    signals: snapshot.signals.length,
    chatMessages: snapshot.chatMessages.length,
    ledgerRows: snapshot.ledger.length,
    ledgerSumDelta: round(snapshot.ledger.reduce((acc, e) => acc + e.delta, 0)),
    ledgerSumBalanceAfter: round(snapshot.ledger.reduce((acc, e) => acc + e.balanceAfter, 0)),
    ledgerMaxId: snapshot.ledger.reduce((max, e) => Math.max(max, e.id), 0),
    auditRows: snapshot.auditLog.length,
    auditMaxId: snapshot.auditLog.reduce((max, e) => Math.max(max, e.id), 0),
  };
}

export function compareChecksums(source: Checksum, target: Checksum): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(source) as Array<keyof Checksum>) {
    if (source[key] !== target[key]) {
      problems.push(`${key}: было ${source[key]}, стало ${target[key]}`);
    }
  }
  return problems;
}

/**
 * Перенести данные из SQLite в PostgreSQL.
 * `pg` должен быть уже инициализирован (`await pg.init()`).
 */
export async function migrateSqliteToPg(
  sqlitePath: string,
  pg: PgStore,
): Promise<MigrationReport> {
  const started = Date.now();

  if (await pg.hasData()) {
    throw new Error(
      'Целевая база PostgreSQL не пуста — миграция остановлена, чтобы не смешать данные. ' +
        'Проверьте DATABASE_URL или очистите таблицы вручную.',
    );
  }

  const sqlite = new SqliteStore(sqlitePath);
  let snapshot: PersistedSnapshot | null;
  try {
    snapshot = sqlite.load();
  } finally {
    sqlite.close();
  }
  if (!snapshot) {
    throw new Error(`В SQLite нет данных: ${sqlitePath}`);
  }

  const before = checksumOf(snapshot);
  const report = await pg.save(snapshot);
  if (report.unchanged) {
    throw new Error('PostgreSQL сообщил «нечего записывать» — данные не перенесены.');
  }

  const reloaded = await pg.load();
  if (!reloaded) {
    throw new Error('После записи PostgreSQL пуст — миграция не удалась.');
  }
  const after = checksumOf(reloaded);
  const problems = compareChecksums(before, after);
  if (problems.length > 0) {
    throw new Error(`Сверка не сошлась:\n  ${problems.join('\n  ')}`);
  }

  return {
    from: sqlitePath,
    snapshot: before,
    target: after,
    verified: true,
    durationMs: Date.now() - started,
  };
}
