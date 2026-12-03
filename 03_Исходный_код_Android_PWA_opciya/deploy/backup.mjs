#!/usr/bin/env node
/**
 * Ежедневный бэкап SQLite-стора «Опции» (ADR-001 §8).
 *
 * `VACUUM INTO` делает консистентный снимок работающей базы (в отличие от cp,
 * который может поймать WAL посреди транзакции). Снимок сжимается gzip, старые
 * копии удаляются — оставляем KEEP последних.
 *
 * Использование:
 *   node deploy/backup.mjs /var/lib/opciya/store.sqlite /var/backups/opciya
 *
 * Cron (03:30 ежедневно):
 *   30 3 * * * /usr/bin/node /opt/opciya/deploy/backup.mjs \
 *     /var/lib/opciya/store.sqlite /var/backups/opciya >> /var/log/opciya-backup.log 2>&1
 *
 * Восстановление:
 *   gunzip -c store-<дата>.sqlite.gz > /var/lib/opciya/store.sqlite && systemctl restart opciya
 */
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { join, resolve } from 'node:path';

// Backup snapshots contain account and activity data: default to owner-only.
process.umask(0o077);

const KEEP = 7;
const src = resolve(process.argv[2] || 'server/data/store.sqlite');
const outDir = resolve(process.argv[3] || 'backups');

if (!existsSync(src)) {
  console.error(`[backup] нет базы: ${src}`);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true, mode: 0o700 });
chmodSync(outDir, 0o700);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const snapshot = join(outDir, `store-${stamp}.sqlite`);

const db = new DatabaseSync(src, { readOnly: true });
try {
  db.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

await pipeline(createReadStream(snapshot), createGzip({ level: 6 }), createWriteStream(`${snapshot}.gz`));
unlinkSync(snapshot);

const files = readdirSync(outDir)
  .filter((f) => f.startsWith('store-') && f.endsWith('.sqlite.gz'))
  .sort();
for (const old of files.slice(0, Math.max(0, files.length - KEEP))) {
  unlinkSync(join(outDir, old));
}

const size = statSync(`${snapshot}.gz`).size;
console.log(
  `[backup] ${snapshot}.gz — ${(size / 1024).toFixed(1)} КБ, копий: ${Math.min(files.length, KEEP)}`,
);
