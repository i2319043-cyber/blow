#!/usr/bin/env node
/**
 * Перенос данных из SQLite в PostgreSQL (v3.25).
 *
 * Запуск (на сервере, из каталога приложения):
 *   DATABASE_URL=postgres://opciya:…@127.0.0.1:5432/opciya \
 *     npx tsx scripts/migrate-to-postgres.ts [--sqlite /data/store.sqlite]
 *
 * Без `--sqlite` берётся `$DATA_DIR/store.sqlite` (по умолчанию server/data).
 * Скрипт ничего не удаляет в SQLite и не трогает `.env`: после успешной сверки
 * владелец сам переключает `STORE_BACKEND=postgres`.
 *
 * Код выхода: 0 — перенесено и сверено, 1 — ошибка (данные не тронуты).
 */
import path from 'node:path';
import { PgStore } from '../server/pg.js';
import { migrateSqliteToPg } from '../server/migrateToPg.js';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('Нужен DATABASE_URL, например: postgres://opciya:пароль@127.0.0.1:5432/opciya');
    process.exit(1);
  }

  const dataDir = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'server/data'));
  const sqlitePath = arg('--sqlite') || path.join(dataDir, 'store.sqlite');

  const pg = new PgStore(databaseUrl);
  try {
    await pg.init();
    console.log(`[migrate] источник: ${sqlitePath}`);
    const report = await migrateSqliteToPg(sqlitePath, pg);
    console.log('[migrate] перенесено:', JSON.stringify(report.snapshot, null, 2));
    console.log(`[migrate] сверка сошлась за ${report.durationMs} мс`);
    console.log('');
    console.log('Дальше: в deploy/.env добавить');
    console.log('  STORE_BACKEND=postgres');
    console.log(`  DATABASE_URL=${databaseUrl.replace(/:\/\/([^:]+):[^@]+@/, '://$1:***@')}`);
    console.log('и перезапустить API: docker compose up -d api');
  } finally {
    await pg.close();
  }
}

main().catch((err) => {
  console.error('[migrate] ошибка:', err instanceof Error ? err.message : err);
  process.exit(1);
});
