/**
 * Учебное восстановление (v3.27) — проверка на настоящей копии.
 *
 * Скрипт `scripts/restore-drill.mjs` полезен ровно настолько, насколько он умеет
 * сказать «нет». Поэтому здесь два сценария: честная копия должна пройти, а
 * испорченная — обязательно провалиться по целостности или по цепочке баланса.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runDrill } from '../../scripts/restore-drill.mjs';
import { SqliteStore } from '../../server/db.js';

const REPO = resolve(__dirname, '../..');

let dir: string;
let backup: string;
let live: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'opciya-drill-test-'));
  live = join(dir, 'store.sqlite');

  // База создаётся тем же SqliteStore, что и в бою: схема, индексы и триггеры
  // append-only должны быть ровно те, на которые рассчитывает скрипт.
  const store = new SqliteStore(live);
  store.close();

  const db = new DatabaseSync(live);
  try {
    const user = db.prepare('INSERT INTO users (id, payload) VALUES (?, ?)');
    for (const [index, name] of ['Анна', 'Борис', 'Мария'].entries()) {
      user.run(
        `u${index}`,
        JSON.stringify({ id: `u${index}`, displayName: name, role: 'USER', status: 'ACTIVE', createdAt: 1 }),
      );
    }

    // Настоящие проводки: депозит 1000, ставка −250, расчёт +480.
    // Цепочка balance_after должна сойтись сама собой — это и проверяет дрилл.
    const insert = db.prepare(
      'INSERT INTO balance_ledger (user_id, op_type, delta, balance_after, ref_forecast_id, idempotency_key, note, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)',
    );
    for (const userId of ['u0', 'u1', 'u2']) {
      let balance = 0;
      for (const [op, delta] of [
        ['DEPOSIT', 1000],
        ['BET', -250],
        ['PAYOUT', 480],
      ] as const) {
        balance = Math.round((balance + delta) * 100) / 100;
        insert.run(userId, op, delta, balance, `${userId}-${op}`, 'тест', Date.now());
      }
    }
  } finally {
    db.close();
  }

  // Копия делается тем же скриптом, что и на VPS, — без подмены «своим» кодом.
  execFileSync(process.execPath, [join(REPO, 'deploy/backup.mjs'), live, dir], { stdio: 'ignore' });
  const file = readdirSync(dir).find((name) => name.startsWith('store-') && name.endsWith('.gz'));
  if (!file) throw new Error('backup.mjs не создал копию');
  backup = join(dir, file);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('restore-drill', () => {
  it('настоящая копия проходит все проверки', async () => {
    const report = await runDrill({ backup, live });

    expect(report.ok).toBe(true);
    expect(report.error).toBeUndefined();
    const failed = report.checks.filter((check) => check.status === 'fail');
    expect(failed).toEqual([]);
    expect(report.counts?.users).toBe(3);
    expect(report.money?.ledgerRows).toBe(9);
    // 3 пользователя × (1000 − 250 + 480) = 3690
    expect(report.money?.ledgerSum).toBe(3690);
    expect(report.checks.some((check) => check.name === 'журнал' && check.status === 'pass')).toBe(true);
  }, 30_000);

  it('битая копия отклоняется, а не «восстанавливается»', async () => {
    // Обрезаем gzip до половины — так выглядит недокачанный архив.
    const raw = readFileSync(backup);
    const broken = join(dir, 'store-broken.sqlite.gz');
    writeFileSync(broken, raw.subarray(0, Math.floor(raw.length / 2)));

    const report = await runDrill({ backup: broken });
    expect(report.ok).toBe(false);
    // Либо распаковка не удалась, либо база не прошла integrity_check — важен итог.
    expect(report.checks.some((check) => check.status === 'fail')).toBe(true);
  }, 30_000);

  it('копия с подменённым балансом отклоняется по цепочке журнала', async () => {
    // Распаковываем копию, правим один balance_after и пакуем обратно —
    // ровно то повреждение, которое integrity_check не заметит.
    const unpacked = join(dir, 'tampered.sqlite');
    const { gunzipSync } = await import('node:zlib');
    writeFileSync(unpacked, gunzipSync(readFileSync(backup)));

    const db = new DatabaseSync(unpacked);
    // В испорченном файле триггеров может уже не быть (файл собран извне) —
    // снимаем защиту, иначе проверить реакцию дрилла невозможно.
    db.exec('DROP TRIGGER balance_ledger_no_update');
    db.prepare("UPDATE balance_ledger SET balance_after = balance_after + 500 WHERE op_type = 'BET'").run();
    db.close();

    const tampered = join(dir, 'store-tampered.sqlite.gz');
    writeFileSync(tampered, gzipSync(readFileSync(unpacked)));

    const report = await runDrill({ backup: tampered });
    expect(report.ok).toBe(false);
    const chain = report.checks.find((check) => check.name === 'журнал');
    expect(chain?.status).toBe('fail');
    expect(chain?.detail).toContain('расхождени');
  }, 30_000);

  it('копию, «новую» относительно рабочей базы, помечает как подозрительную', async () => {
    const older = join(dir, 'store-older.sqlite.gz');
    // Сдим копию ещё раз — она та же, поэтому «новее» не будет;
    // проверяем обратную ситуацию: рабочая база моложе снимка не бывает,
    // а вот снимок с чужим max(id) — бывает. Сдвигаем id в копии.
    const unpacked = join(dir, 'bumped.sqlite');
    const { gunzipSync } = await import('node:zlib');
    writeFileSync(unpacked, gunzipSync(readFileSync(backup)));
    const db = new DatabaseSync(unpacked);
    db.exec(`INSERT INTO balance_ledger (user_id, op_type, delta, balance_after, ref_forecast_id, idempotency_key, note, created_at)
             VALUES ('u0', 'DEPOSIT', 100, 0, NULL, 'extra-${createHash('sha1').update('x').digest('hex')}', 'лишняя', 1)`);
    db.close();
    writeFileSync(older, gzipSync(readFileSync(unpacked)));

    const report = await runDrill({ backup: older, live });
    expect(report.ok).toBe(false);
    const comparison = report.checks.find((check) => check.name === 'сравнение с рабочей базой');
    expect(comparison?.status).toBe('fail');
  }, 30_000);
});
