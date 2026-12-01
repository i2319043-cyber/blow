#!/usr/bin/env node
/**
 * Нагрузочный прогон «Опции» (пункт 5 плана после выкатки).
 *
 * Зачем: до сих пор все цифры производительности были точечными («правка одного
 * пользователя 33 мс против 295 мс»), а поведение под потоком никто не мерил.
 * Этот скрипт поднимает N виртуальных пользователей, которые читают состояние,
 * ставят прогнозы и сидят в WebSocket, и показывает p50/p95/p99 по каждому
 * действию — ровно те числа, по которым решается, нужны ли «грязные сущности»
 * и общий кэш котировок.
 *
 * Два режима:
 *   --spawn   поднять свой сервер на свободном порту с временным каталогом данных
 *             и щедрыми лимитами (по умолчанию). Ничего на стенде не портит.
 *   --url     мерить существующий стенд (лимиты придётся поднять вручную).
 *
 * Примеры:
 *   node scripts/loadtest.mjs --users 200 --ws 50 --duration 15
 *   node scripts/loadtest.mjs --users 1000 --ws 200 --duration 30 --json > load.json
 *   node scripts/loadtest.mjs --url https://opciya.example.com --users 50 --ws 20
 *
 * Коды выхода: 0 — уложились в пороги, 1 — пороги нарушены, 2 — прогон не начался.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/* ------------------------------- аргументы -------------------------------- */

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--') && !a.includes('=')));
function value(name, fallback) {
  const inline = argv.find((a) => a.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = argv.indexOf(name);
  if (index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--')) return argv[index + 1];
  return fallback;
}

if (flags.has('--help') || flags.has('-h')) {
  console.log(
    [
      'Нагрузочный прогон «Опции».',
      '',
      '  --users <N>         виртуальных пользователей (по умолчанию 100)',
      '  --ws <N>            одновременных WebSocket-соединений (по умолчанию 30)',
      '  --duration <с>      длительность фазы чтения (по умолчанию 15)',
      '  --write-duration <с> длительность фазы прогнозов (по умолчанию 10)',
      '  --ws-duration <с>   длительность проверки доставки событий (по умолчанию 8)',
      '  --url <адрес>       мерить готовый стенд вместо запуска своего',
      '  --spawn             поднять свой сервер (по умолчанию, если нет --url)',
      '  --p95-max <мс>      порог p95 для HTTP (по умолчанию 800)',
      '  --ws-p95-max <мс>   порог p95 доставки события в WebSocket (по умолчанию 1500)',
      '  --max-error-rate <%> допустимая доля ошибок (по умолчанию 1)',
      '  --json              только JSON в stdout',
      '  --keep-server       не останавливать поднятый сервер (для ручного разбора)',
      '',
      'Внимание: в режиме --url поднимите лимиты на стенде, иначе регистрация',
      'упрётся в RATE_LIMIT_AUTH_MAX и прогон покажет не производительность,',
      'а работу лимитера.',
    ].join('\n'),
  );
  process.exit(0);
}

const options = {
  users: Math.max(1, Number(value('--users', '100'))),
  ws: Math.max(0, Number(value('--ws', '30'))),
  duration: Math.max(1, Number(value('--duration', '15'))),
  writeDuration: Math.max(0, Number(value('--write-duration', '10'))),
  wsDuration: Math.max(0, Number(value('--ws-duration', '8'))),
  url: value('--url', ''),
  p95Max: Number(value('--p95-max', '800')),
  wsP95Max: Number(value('--ws-p95-max', '1500')),
  maxErrorRate: Number(value('--max-error-rate', '1')) / 100,
  json: flags.has('--json'),
  keepServer: flags.has('--keep-server'),
};

const log = (...args) => {
  if (!options.json) console.log(...args);
};

/* --------------------------------- сервер --------------------------------- */

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePromise(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/v1/health`);
      if (response.ok) return await response.json();
    } catch {
      /* сервер ещё поднимается */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('сервер не ответил на /health за минуту');
}

async function startServer() {
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'opciya-load-'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      API_PORT: String(port),
      DATA_DIR: dataDir,
      SESSION_SECRET: 'loadtest-secret-0123456789abcdef',
      MANAGER_DEMO_CODE: 'DEMO-MANAGER',
      STORE_BACKEND: 'sqlite',
      // Лимиты нужны щедрые: иначе меряем лимитер, а не сервер.
      RATE_LIMIT_AUTH_MAX: '1000000',
      RATE_LIMIT_FORECAST_MAX: '1000000',
      RATE_LIMIT_CHAT_MAX: '1000000',
      RATE_LIMIT_CORRIDOR_MAX: '1000000',
      LOG_FORMAT: 'json',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const tail = [];
  const keepLog = (chunk) => {
    tail.push(...String(chunk).split('\n').filter(Boolean));
    if (tail.length > 200) tail.splice(0, tail.length - 200);
  };
  child.stdout.on('data', keepLog);
  child.stderr.on('data', keepLog);

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (error) {
    child.kill('SIGTERM');
    throw new Error(`${error.message}\nЛог сервера:\n${tail.slice(-20).join('\n')}`);
  }

  return {
    baseUrl,
    async stop() {
      if (options.keepServer) {
        log(`\nСервер оставлен работать: ${baseUrl} (данные ${dataDir})`);
        return;
      }
      child.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 500));
      if (!child.killed) child.kill('SIGKILL');
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        /* временный каталог мог остаться занятым */
      }
    },
    log: tail,
  };
}

/* --------------------------------- метрики -------------------------------- */

function makeCollector() {
  return {
    values: [],
    errors: 0,
    byStatus: new Map(),
    add(ms, status) {
      this.values.push(ms);
      this.byStatus.set(status, (this.byStatus.get(status) || 0) + 1);
      if (status === 0 || status >= 500) this.errors += 1;
    },
    get count() {
      return this.values.length;
    },
    get errorRate() {
      if (this.values.length === 0) return 0;
      return this.errors / this.values.length;
    },
  };
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function summary(collector) {
  return {
    count: collector.count,
    errors: collector.errors,
    errorRate: Number((collector.errorRate * 100).toFixed(2)),
    p50: Math.round(percentile(collector.values, 50)),
    p95: Math.round(percentile(collector.values, 95)),
    p99: Math.round(percentile(collector.values, 99)),
    max: Math.round(percentile(collector.values, 100)),
    statuses: Object.fromEntries([...collector.byStatus.entries()].sort((a, b) => a[0] - b[0])),
  };
}

async function timed(collector, fn) {
  const started = performance.now();
  try {
    const status = await fn();
    collector.add(performance.now() - started, status);
    return status;
  } catch (error) {
    collector.add(performance.now() - started, 0);
    if (collector.errors === 1 && !options.json) {
      log(`    (первая ошибка: ${error?.cause?.code || error?.message})`);
    }
    return 0;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Прогон задач с ограничением параллельности: N пользователей ≠ N сокетов сразу. */
async function pool(items, limit, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/* ------------------------------- сценарии -------------------------------- */

async function registerUsers(baseUrl, count, collector) {
  const users = [];
  const chunk = 25;
  for (let start = 0; start < count; start += chunk) {
    const batch = Array.from({ length: Math.min(chunk, count - start) }, (_, i) => start + i);
    await pool(batch, 10, async (index) => {
      const contact = `+7999${String(index).padStart(7, '0')}`;
      await timed(collector, async () => {
        const response = await fetch(`${baseUrl}/api/v1/auth/session`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            displayName: `Нагрузка ${index}`,
            contact,
            consent152Fz: true,
            acceptEduMode: true,
          }),
        });
        if (response.status === 429) {
          throw new Error('429: лимит регистраций (RATE_LIMIT_AUTH_MAX). Запустите без --url.');
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        users.push({ index, token: data.sessionToken, id: data.user.id });
        return response.status;
      });
    });
  }
  return users;
}

async function readPhase(baseUrl, users, collector) {
  const deadline = Date.now() + options.duration * 1000;
  await pool(users, Math.min(users.length, 50), async (user) => {
    while (Date.now() < deadline) {
      await timed(collector, async () => {
        const response = await fetch(`${baseUrl}/api/v1/account/me`, {
          headers: { authorization: `Bearer ${user.token}` },
        });
        await response.text();
        return response.status;
      });
      await sleep(50 + Math.random() * 100);
    }
  });
}

async function writePhase(baseUrl, users, collector) {
  if (options.writeDuration <= 0) return;
  const deadline = Date.now() + options.writeDuration * 1000;
  const symbols = ['BTC/USD', 'EUR/USD', 'XAU/USD'];
  let sequence = 0;

  await pool(users, Math.min(users.length, 40), async (user) => {
    while (Date.now() < deadline) {
      sequence += 1;
      const clientRequestId = `load-${user.index}-${sequence}-${Date.now()}`;
      const status = await timed(collector, async () => {
        const response = await fetch(`${baseUrl}/api/v1/forecasts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
          body: JSON.stringify({
            clientRequestId,
            symbol: symbols[sequence % symbols.length],
            direction: 'HIGHER',
            durationSec: 300,
            stake: 10,
          }),
        });
        await response.text();
        return response.status;
      });
      // 409 — законный ответ (нет котировки/мало баллов), но не бесконечный цикл.
      await sleep(status >= 400 ? 300 : 250);
    }
  });
}

async function managerToken(baseUrl) {
  try {
    const response = await fetch(`${baseUrl}/api/v1/auth/manager-session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ managerCode: 'DEMO-MANAGER' }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return data.sessionToken || null;
  } catch {
    return null;
  }
}

/**
 * WebSocket-фаза: соединения + измерение доставки события «пользователь написал
 * руководителю». Меряем от начала POST до прихода события на сокет — это и есть
 * то, что человек ощущает как «сообщение появилось».
 */
async function wsPhase(baseUrl, users, connectCollector, deliveryCollector) {
  if (options.ws <= 0) return { connected: 0, events: 0 };
  const wsUrl = `${baseUrl.replace(/^http/, 'ws')}/ws`;
  const sockets = [];
  let managerSocket = null;
  let connected = 0;

  await pool(users.slice(0, options.ws), 20, async (user) => {
    await timed(connectCollector, async () => {
      const socket = new WebSocket(`${wsUrl}?token=${encodeURIComponent(user.token)}`);
      await new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => reject(new Error('таймаут рукопожатия')), 10_000);
        socket.addEventListener('open', () => {
          clearTimeout(timer);
          resolvePromise();
        });
        socket.addEventListener('error', () => {
          clearTimeout(timer);
          reject(new Error('ошибка рукопожатия'));
        });
      });
      user.socket = socket;
      sockets.push(socket);
      connected += 1;
      return 101;
    });
  });

  const token = await managerToken(baseUrl);
  if (token) {
    managerSocket = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
    await new Promise((resolvePromise) => {
      managerSocket.addEventListener('open', resolvePromise, { once: true });
      managerSocket.addEventListener('error', resolvePromise, { once: true });
    });
  }

  const pendingByUser = new Map();
  if (managerSocket) {
    managerSocket.addEventListener('message', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.ch !== 'chat:thread' || payload?.event !== 'MESSAGE_NEW') return;
        // Сообщение вернулось на сокет руководителя — фиксируем по threadUserId.
        const key = payload?.message?.threadUserId || payload?.message?.userId;
        const started = pendingByUser.get(key);
        if (started) {
          pendingByUser.delete(key);
          deliveryCollector.add(performance.now() - started, 200);
        }
      } catch {
        /* не наш формат */
      }
    });
  }

  const deadline = Date.now() + options.wsDuration * 1000;
  const senders = users.filter((user) => user.socket).slice(0, Math.max(1, Math.min(options.ws, 20)));
  let sequence = 0;

  await pool(senders, 5, async (user) => {
    while (Date.now() < deadline) {
      sequence += 1;
      const started = performance.now();
      pendingByUser.set(user.id, started);
      const status = await timed(deliveryCollector, async () => {
        const response = await fetch(`${baseUrl}/api/v1/chat/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
          body: JSON.stringify({ bodyText: `нагрузка ${user.index}-${sequence}`, clientMsgId: `lt-${user.index}-${sequence}` }),
        });
        await response.text();
        return response.status;
      });
      if (status >= 400) pendingByUser.delete(user.id);
      await sleep(150);
    }
  });
  // Дать последним событиям дойти, затем закрыть соединения аккуратно.
  await sleep(300);
  for (const socket of sockets) socket.close();
  if (managerSocket) managerSocket.close();

  return { connected, managerConnected: Boolean(managerSocket) };
}

/* --------------------------------- отчёт --------------------------------- */

function printLine(name, stats, limit) {
  const mark = stats.p95 <= limit ? '\u001b[32m✓\u001b[0m' : '\u001b[31m✗\u001b[0m';
  log(
    `  ${mark} ${name.padEnd(26)} ${String(stats.count).padStart(7)} | ` +
      `p50 ${String(stats.p50).padStart(4)} мс | p95 ${String(stats.p95).padStart(5)} мс | ` +
      `p99 ${String(stats.p99).padStart(5)} мс | макс ${String(stats.max).padStart(6)} мс | ошибок ${stats.errorRate}%`,
  );
}

async function main() {
  const started = Date.now();
  const startedAt = new Date();
  let server = null;
  let baseUrl = options.url;

  if (!baseUrl) {
    log('\u001b[1mНагрузочный прогон «Опции»\u001b[0m — поднимаю свой сервер...');
    server = await startServer();
    baseUrl = server.baseUrl;
  } else {
    baseUrl = baseUrl.replace(/\/+$/, '');
    log(`\u001b[1mНагрузочный прогон «Опции»\u001b[0m — ${baseUrl}`);
    const health = await waitForHealth(baseUrl, 15_000).catch(() => null);
    if (!health) {
      console.error(`\u001b[31mСтенд не отвечает на /health:\u001b[0m ${baseUrl}`);
      process.exit(2);
    }
  }
  baseUrl = baseUrl.replace(/\/+$/, '');

  const before = await fetch(`${baseUrl}/api/v1/health`).then((r) => r.json());
  log(
    `  версия ${before.version}, хранилище ${before.storage?.backend}, шина ${before.bus?.mode}, ` +
      `лимиты ${before.rateLimit?.backend || before.rateLimit?.mode}`,
  );
  if (options.url) {
    log('  \u001b[33mвнешний стенд: если регистрация упадёт с 429 — поднимите RATE_LIMIT_* на сервере\u001b[0m');
  }

  const registration = makeCollector();
  const reads = makeCollector();
  const writes = makeCollector();
  const wsConnect = makeCollector();
  const wsDelivery = makeCollector();

  log(`\n1. Регистрация ${options.users} пользователей...`);
  const users = await registerUsers(baseUrl, options.users, registration);
  log(`   зарегистрировано ${users.length} из ${options.users} (${summary(registration).p50} мс на вход)`);
  if (users.length === 0) {
    console.error('\u001b[31mНи один пользователь не зарегистрирован — прогон невозможен.\u001b[0m');
    if (server) await server.stop();
    process.exit(2);
  }

  log(`\n2. Чтение (${options.duration} с, ${users.length} пользователей)...`);
  await readPhase(baseUrl, users, reads);

  if (options.writeDuration > 0) {
    log(`\n3. Прогнозы (${options.writeDuration} с) — инкрементальная запись под потоком...`);
    await writePhase(baseUrl, users, writes);
  }

  if (options.ws > 0) {
    log(`\n4. WebSocket: ${options.ws} соединений и доставка сообщений (${options.wsDuration} с)...`);
    await wsPhase(baseUrl, users, wsConnect, wsDelivery);
  }

  const after = await fetch(`${baseUrl}/api/v1/health`).then((r) => r.json());

  const report = {
    url: baseUrl,
    startedAt: startedAt.toISOString(),
    elapsedSec: Math.round((Date.now() - started) / 1000),
    server: {
      version: after.version,
      storage: after.storage?.backend,
      bus: after.bus?.mode,
      rateLimit: after.rateLimit?.backend,
    },
    users: users.length,
    phases: {
      registration: summary(registration),
      reads: summary(reads),
      writes: summary(writes),
      wsConnect: summary(wsConnect),
      wsDelivery: summary(wsDelivery),
    },
    thresholds: { p95Max: options.p95Max, wsP95Max: options.wsP95Max, maxErrorRate: options.maxErrorRate * 100 },
  };

  const violations = [];
  if (report.phases.reads.count > 0 && report.phases.reads.p95 > options.p95Max)
    violations.push(`чтение p95 ${report.phases.reads.p95} мс > ${options.p95Max} мс`);
  if (report.phases.writes.count > 0 && report.phases.writes.p95 > options.p95Max)
    violations.push(`прогнозы p95 ${report.phases.writes.p95} мс > ${options.p95Max} мс`);
  if (report.phases.wsDelivery.count > 0 && report.phases.wsDelivery.p95 > options.wsP95Max)
    violations.push(`доставка события p95 ${report.phases.wsDelivery.p95} мс > ${options.wsP95Max} мс`);
  for (const [name, phase] of Object.entries(report.phases)) {
    if (phase.count > 0 && phase.errorRate > options.maxErrorRate * 100 && name !== 'wsDelivery') {
      violations.push(`${name}: ошибок ${phase.errorRate}%`);
    }
  }
  report.ok = violations.length === 0;
  report.violations = violations;

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    log('\n\u001b[1mРезультат\u001b[0m (время, мс)');
    printLine('регистрация', report.phases.registration, Infinity);
    printLine('/account/me', report.phases.reads, options.p95Max);
    printLine('создание прогноза', report.phases.writes, options.p95Max);
    printLine('WebSocket рукопожатие', report.phases.wsConnect, options.p95Max);
    printLine('доставка сообщения WS', report.phases.wsDelivery, options.wsP95Max);

    const total = (Date.now() - started) / 1000;
    log(`\nВсего ${total.toFixed(0)} с, ${users.length} пользователей.`);
    if (report.ok) {
      log('\u001b[32m\u001b[1mВ пороги уложились.\u001b[0m');
    } else {
      log('\u001b[31m\u001b[1mПороги нарушены:\u001b[0m');
      for (const violation of violations) log(`  • ${violation}`);
      log('\nЧто делать: посмотрите, какая фаза просела. Запись — «грязные» сущности (v3.24-остаток),');
      log('чтение — индексы/кэш, доставка — шина событий и число инстансов.');
    }
  }

  if (server) await server.stop();
  process.exit(report.ok ? 0 : 1);
}

main().catch(async (error) => {
  console.error('\u001b[31mПрогон упал:\u001b[0m', error?.message || error);
  process.exit(2);
});
