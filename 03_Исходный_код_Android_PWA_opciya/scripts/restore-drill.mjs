#!/usr/bin/env node
/**
 * Учебное восстановление из резервной копии (restore drill).
 *
 * Инструкция «gunzip в /var/lib/opciya и перезапустить» существует давно, но ни
 * разу не проверялась: неизвестно, распаковывается ли копия, цела ли база и
 * сходятся ли после неё балансы. Здесь это делается за одну команду и на
 * временном каталоге (боевую базу скрипт не трогает — только читает).
 *
 * Проверяется:
 *  1. файл найден и распаковывается;
 *  2. `PRAGMA integrity_check` = ok;
 *  3. на месте все таблицы схемы;
 *  4. цепочка журнала: для каждой записи `balance_after` = предыдущий + `delta`
 *     (это и есть доказательство, что копия не «побилась»);
 *  5. каждый пользователь из журнала есть в `users` (ссылочная целостность);
 *  6. если указана рабочая база — копия не «новее» её (журнал не откатился).
 *
 * Использование:
 *   node scripts/restore-drill.mjs --backup-dir /var/backups/opciya
 *   node scripts/restore-drill.mjs --backup /var/backups/opciya/store-2026-11-30.sqlite.gz \
 *     --live /var/lib/opciya/store.sqlite
 *   node scripts/restore-drill.mjs --backup-dir ./backups --json
 *   node scripts/restore-drill.mjs --backup-dir ./backups --keep   # оставить распакованное
 *
 * Коды выхода: 0 — копия пригодна, 1 — есть провалы, 2 — копия не найдена/не читается.
 *
 * Раз в месяц прогонять на VPS (cron): восстановление, которое не проверяли, —
 * это не бэкап, а надежда.
 */
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Таблицы, без которых восстановленная база бесполезна. */
const REQUIRED_TABLES = ['users', 'balance_ledger', 'forecasts', 'chat_messages', 'admin_audit_log'];

/** Допуск сравнения денег: баллы хранятся как REAL, но округлены до копеек. */
const MONEY_EPSILON = 0.011;

/* ------------------------------- утилиты CLI ------------------------------ */

function parseArgs(argv) {
  const options = { backupDir: '', backup: '', live: '', outDir: '', keep: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`флагу ${arg} нужно значение`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--backup-dir':
        options.backupDir = next();
        break;
      case '--backup':
        options.backup = next();
        break;
      case '--live':
        options.live = next();
        break;
      case '--out-dir':
        options.outDir = next();
        break;
      case '--keep':
        options.keep = true;
        break;
      case '--json':
        options.json = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--backup-dir=':
        break;
      default:
        if (arg.startsWith('--backup-dir=')) options.backupDir = arg.slice(13);
        else if (arg.startsWith('--backup=')) options.backup = arg.slice(9);
        else if (arg.startsWith('--live=')) options.live = arg.slice(7);
        else if (arg.startsWith('--out-dir=')) options.outDir = arg.slice(10);
        else throw new Error(`неизвестный аргумент: ${arg}`);
    }
  }
  return options;
}

const HELP = [
  'Использование: node scripts/restore-drill.mjs (--backup-dir <каталог> | --backup <файл>) [опции]',
  '',
  '  --backup-dir <каталог>  взять самую свежую копию из каталога',
  '  --backup <файл>         конкретная копия store-*.sqlite.gz',
  '  --live <файл>           рабочая база для сравнения (только чтение)',
  '  --out-dir <каталог>     куда распаковать (по умолчанию временный)',
  '  --keep                  не удалять распакованную копию',
  '  --json                  вывод в JSON',
].join('\n');

/* --------------------------------- проверки -------------------------------- */

function pickBackup({ backup, backupDir }) {
  if (backup) {
    const path = resolve(backup);
    if (!existsSync(path)) throw Object.assign(new Error(`копия не найдена: ${path}`), { fatal: true });
    return path;
  }
  const dir = resolve(backupDir || 'backups');
  if (!existsSync(dir)) throw Object.assign(new Error(`каталога нет: ${dir}`), { fatal: true });
  const files = readdirSync(dir)
    .filter((name) => /^store-.*\.sqlite\.gz$/.test(name))
    .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  if (files.length === 0) throw Object.assign(new Error(`в ${dir} нет копий store-*.sqlite.gz`), { fatal: true });
  return join(dir, files[0].name);
}

function tableCounts(db) {
  const counts = {};
  for (const table of REQUIRED_TABLES) {
    counts[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  }
  return counts;
}

/** Полная проверка цепочки журнала: баланс после каждой операции = предыдущий + дельта. */
function checkLedgerChain(db) {
  const rows = db
    .prepare('SELECT id, user_id, delta, balance_after FROM balance_ledger ORDER BY user_id, id')
    .all();
  const problems = [];
  const perUser = new Map();
  for (const row of rows) {
    const delta = Number(row.delta);
    const balanceAfter = Number(row.balance_after);
    const previous = perUser.get(row.user_id);
    if (previous === undefined) {
      // Первая запись: баланс после неё должен равняться самой дельте,
      // потому что баланс = сумма дельт, и до неё ничего не было.
      if (Math.abs(balanceAfter - delta) > MONEY_EPSILON) {
        problems.push(`запись #${row.id}: старт ${balanceAfter.toFixed(2)} ≠ дельта ${delta.toFixed(2)}`);
      }
    } else if (Math.abs(balanceAfter - (previous + delta)) > MONEY_EPSILON) {
      problems.push(
        `запись #${row.id}: ${previous.toFixed(2)} + ${delta.toFixed(2)} ≠ ${balanceAfter.toFixed(2)}`,
      );
    }
    perUser.set(row.user_id, balanceAfter);
  }
  return { rows: rows.length, users: perUser.size, problems };
}

/** Ссылочная целостность: каждая запись журнала указывает на существующего пользователя. */
function checkReferences(db) {
  const orphans = Number(
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM balance_ledger l LEFT JOIN users u ON u.id = l.user_id WHERE u.id IS NULL',
      )
      .get().n,
  );
  const orphanForecasts = Number(
    db
      .prepare('SELECT COUNT(*) AS n FROM forecasts f LEFT JOIN users u ON u.id = f.user_id WHERE u.id IS NULL')
      .get().n,
  );
  return { orphans, orphanForecasts };
}

function moneyStats(db) {
  const ledger = db
    .prepare('SELECT COALESCE(SUM(delta), 0) AS sum, MIN(created_at) AS first, MAX(created_at) AS last, MAX(id) AS maxId FROM balance_ledger')
    .get();
  // Прогнозы хранятся как payload JSON: статус достаём из него, а не из колонки.
  const forecasts = db
    .prepare(
      "SELECT COUNT(*) AS total, " +
        "SUM(CASE WHEN json_extract(payload, '$.status') IN ('OPEN', 'SETTLING') THEN 1 ELSE 0 END) AS open " +
        'FROM forecasts',
    )
    .get();
  return {
    ledgerRows: Number(db.prepare('SELECT COUNT(*) AS n FROM balance_ledger').get().n),
    ledgerSum: Number(ledger.sum),
    ledgerMaxId: Number(ledger.maxId || 0),
    ledgerFirstAt: ledger.first ? Number(ledger.first) : null,
    ledgerLastAt: ledger.last ? Number(ledger.last) : null,
    forecastRows: Number(forecasts.total || 0),
    forecastOpen: Number(forecasts.open || 0),
  };
}

/**
 * Прогон проверки. Экспортируется, чтобы тест мог прогнать настоящую копию,
 * а не копию вывода скрипта.
 */
export async function runDrill(options = {}) {
  const results = [];
  const add = (name, status, detail) => results.push({ name, status, detail });
  const started = Date.now();
  let workDir;
  let dbPath = null;
  let db = null;

  try {
    const backupPath = pickBackup(options);
    const stat = statSync(backupPath);
    const ageHours = (Date.now() - stat.mtimeMs) / 3_600_000;
    add('копия', ageHours > 36 ? 'warn' : 'pass', `${backupPath}, ${(stat.size / 1024).toFixed(0)} КБ, возраст ${ageHours.toFixed(1)} ч`);
    add('формат', backupPath.endsWith('.gz') ? 'pass' : 'warn', backupPath.endsWith('.gz') ? 'gzip' : 'не gzip — распаковка не потребуется');

    workDir = options.outDir ? resolve(options.outDir) : mkdtempSync(join(tmpdir(), 'opciya-restore-'));
    const target = join(workDir, 'store-restored.sqlite');
    const raw = readFileSync(backupPath);
    const unpacked = backupPath.endsWith('.gz') ? gunzipSync(raw) : raw;
    writeFileSync(target, unpacked);
    dbPath = target;
    add('распаковка', 'pass', `${(unpacked.length / 1024).toFixed(0)} КБ → ${target}`);

    db = new DatabaseSync(target, { readOnly: true });

    const integrity = String(db.prepare('PRAGMA integrity_check').get().integrity_check);
    if (integrity === 'ok') add('целостность', 'pass', 'PRAGMA integrity_check = ok');
    else add('целостность', 'fail', `PRAGMA integrity_check = ${integrity.slice(0, 200)}`);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    const missing = REQUIRED_TABLES.filter((name) => !tables.includes(name));
    if (missing.length === 0) add('схема', 'pass', `${REQUIRED_TABLES.length} таблиц на месте, всего ${tables.length}`);
    else add('схема', 'fail', `нет таблиц: ${missing.join(', ')}`);

    const counts = tableCounts(db);
    const money = moneyStats(db);
    add(
      'содержимое',
      counts.users > 0 ? 'pass' : 'warn',
      `пользователей ${counts.users}, прогнозов ${money.forecastRows} (открытых ${money.forecastOpen}), ` +
        `сообщений ${counts.chat_messages}, записей журнала ${money.ledgerRows}, аудит ${counts.admin_audit_log}`,
    );

    const chain = checkLedgerChain(db);
    if (chain.problems.length === 0) {
      add(
        'журнал',
        'pass',
        `цепочка ${chain.rows} записей по ${chain.users} пользователям сходится, сумма ${money.ledgerSum.toFixed(2)}`,
      );
    } else {
      add('журнал', 'fail', `${chain.problems.length} расхождений: ${chain.problems.slice(0, 5).join('; ')}`);
    }

    const refs = checkReferences(db);
    if (refs.orphans === 0 && refs.orphanForecasts === 0) {
      add('ссылки', 'pass', 'все записи журнала и прогнозы ссылаются на существующих пользователей');
    } else {
      add('ссылки', 'fail', `записей журнала без пользователя: ${refs.orphans}, прогнозов: ${refs.orphanForecasts}`);
    }

    if (options.live) {
      const livePath = resolve(options.live);
      if (!existsSync(livePath)) {
        add('сравнение с рабочей базой', 'warn', `рабочей базы нет: ${livePath} — пропущено`);
      } else {
        const live = new DatabaseSync(livePath, { readOnly: true });
        try {
          const liveMoney = moneyStats(live);
          const liveCounts = tableCounts(live);
          const rolledBack = money.ledgerMaxId > liveMoney.ledgerMaxId;
          if (rolledBack) {
            add(
              'сравнение с рабочей базой',
              'fail',
              `копия «новее» рабочей базы (журнал ${money.ledgerMaxId} > ${liveMoney.ledgerMaxId}) — копия от другого стенда?`,
            );
          } else {
            const lost = Object.entries(counts).filter(
              ([table, n]) => n > (liveCounts[table] ?? Infinity),
            );
            if (lost.length) {
              add('сравнение с рабочей базой', 'fail', `в копии больше записей, чем в рабочей: ${lost.map(([t, n]) => `${t} ${n}`).join(', ')}`);
            } else {
              const deltaUsers = liveCounts.users - counts.users;
              add(
                'сравнение с рабочей базой',
                'pass',
                `копия отстаёт законно: пользователей +${deltaUsers}, записей журнала +${
                  liveMoney.ledgerMaxId - money.ledgerMaxId
                } появилось после снимка`,
              );
            }
          }
        } finally {
          live.close();
        }
      }
    }

    return {
      ok: results.every((r) => r.status !== 'fail'),
      backup: backupPath,
      restoredPath: options.keep || options.outDir ? dbPath : null,
      workDir: options.keep || options.outDir ? workDir : null,
      counts,
      money,
      elapsedMs: Date.now() - started,
      checks: results,
    };
  } catch (error) {
    if (error?.fatal) {
      return {
        ok: false,
        fatal: true,
        error: error.message,
        elapsedMs: Date.now() - started,
        checks: results,
      };
    }
    add('прогон', 'fail', String(error?.message || error));
    return { ok: false, error: String(error?.message || error), elapsedMs: Date.now() - started, checks: results };
  } finally {
    if (db) db.close();
    if (workDir && !options.keep && !options.outDir) rmSync(workDir, { recursive: true, force: true });
  }
}

/* ------------------------------- точка входа ------------------------------ */

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(HELP);
    process.exit(2);
  }
  if (options.help) {
    console.log(HELP);
    process.exit(0);
  }

  const report = await runDrill(options);

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.fatal) {
    console.error(`\u001b[31mКопия не найдена или не читается:\u001b[0m ${report.error}`);
    console.error('Укажите --backup-dir /var/backups/opciya или --backup <файл>.');
  } else {
    console.log('\n\u001b[1mУчебное восстановление «Опции»\u001b[0m\n');
    for (const item of report.checks) {
      const mark = item.status === 'pass' ? '\u001b[32m✓\u001b[0m' : item.status === 'warn' ? '\u001b[33m!\u001b[0m' : '\u001b[31m✗\u001b[0m';
      console.log(`  ${mark} ${item.name} — ${item.detail}`);
    }
    if (report.ok) {
      console.log(
        `\n\u001b[32m\u001b[1mКопия пригодна к восстановлению\u001b[0m — ${report.elapsedMs} мс.` +
          (report.workDir ? `\nРаспакованная база: ${report.restoredPath}` : ''),
      );
      console.log(
        '\nКак восстановить по-настоящему (на VPS):\n' +
          '  systemctl stop opciya\n' +
          '  gunzip -c /var/backups/opciya/store-<дата>.sqlite.gz > /var/lib/opciya/store.sqlite\n' +
          '  chown opciya:opciya /var/lib/opciya/store.sqlite\n' +
          '  systemctl start opciya && node scripts/selfcheck.mjs https://<домен>',
      );
    } else {
      console.log('\n\u001b[31m\u001b[1mКопия не годится\u001b[0m — не восстанавливайте её на боевой стенд.');
      if (report.error) console.log(`Причина: ${report.error}`);
    }
  }

  process.exit(report.fatal ? 2 : report.ok ? 0 : 1);
}
