#!/usr/bin/env node
/**
 * Самопроверка установленного стенда «Опции» — одна команда с телефона.
 *
 * Зачем: после `bootstrap.sh` правильность стенда проверялась по кусочкам
 * (`curl /health`, `grep`, глазами в браузере). Здесь всё собрано вместе и,
 * главное, проверяются вещи, которые «на глаз» не видны: срок сертификата,
 * что `/ready` действительно умеет отвечать 503, что манифест и иконки
 * отдаются с правильным типом, что WebSocket-эндпоинт жив, что бэкап свежий.
 *
 * Использование:
 *   node scripts/selfcheck.mjs https://opciya.example.com
 *   node scripts/selfcheck.mjs http://127.0.0.1:5173 --json
 *   node scripts/selfcheck.mjs https://опция.рф --insecure --backup-dir /var/backups/opciya
 *
 * Коды выхода: 0 — всё в порядке (возможны предупреждения), 1 — есть провалы,
 * 2 — не удалось даже подключиться (стенд лежит или адрес неверный).
 *
 * Зависимостей нет: только node:*, поэтому скрипт запускается прямо на VPS
 * без `npm install`.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const positional = args.filter((a) => !a.startsWith('--'));

/** Значение флага в любой форме: `--name=значение` или `--name значение`. */
function flagValue(name, fallback) {
  const inline = args.find((a) => a.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  if (index >= 0 && index + 1 < args.length && !args[index + 1].startsWith('--')) return args[index + 1];
  return fallback;
}

if (flags.has('--help') || flags.has('-h')) {
  console.log(
    [
      'Использование: node scripts/selfcheck.mjs <адрес> [опции]',
      '',
      '  <адрес>              http://127.0.0.1:5173 или https://домен',
      '  --json               вывод в JSON (для мониторинга)',
      '  --insecure           не проверять цепочку сертификата (самоподписанный стенд)',
      '  --backup-dir <путь>  проверить свежесть бэкапов (по умолчанию не проверяется)',
      '  --max-backup-age <ч> допустимый возраст бэкапа в часах (по умолчанию 36)',
      '  --timeout <мс>       таймаут одного запроса (по умолчанию 8000)',
      '  --expect-redis       считать отсутствие Redis провалом (для мультиинстансового стенда)',
      '',
      'Переменные окружения: SELFCHECK_URL, SELFCHECK_BACKUP_DIR.',
    ].join('\n'),
  );
  process.exit(0);
}

const baseUrl = (positional[0] || process.env.SELFCHECK_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '');
const asJson = flags.has('--json');
const insecure = flags.has('--insecure');
const timeoutMs = Number(flagValue('--timeout', '8000'));
const backupDir = flagValue('--backup-dir', process.env.SELFCHECK_BACKUP_DIR || '');
const maxBackupAgeHours = Number(flagValue('--max-backup-age', '36'));
const expectRedis = flags.has('--expect-redis');

/** @type {Array<{area:string,name:string,status:'pass'|'warn'|'fail',detail:string,ms?:number}>} */
const results = [];

function record(area, name, status, detail, ms) {
  results.push({ area, name, status, detail, ...(ms === undefined ? {} : { ms }) });
  if (asJson) return;
  const mark = status === 'pass' ? '\u2713' : status === 'warn' ? '!' : '\u2717';
  const color = status === 'pass' ? '\u001b[32m' : status === 'warn' ? '\u001b[33m' : '\u001b[31m';
  const tail = ms === undefined ? '' : ` \u001b[90m${ms} мс\u001b[0m`;
  console.log(`  ${color}${mark}\u001b[0m ${name} — ${detail}${tail}`);
}

function section(title) {
  if (!asJson) console.log(`\n\u001b[1m${title}\u001b[0m`);
}

/** HTTP-запрос с таймаутом. Возвращает {status, headers, body, ms, error}. */
async function request(path, { method = 'GET', headers = {}, redirect = 'manual' } = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      redirect,
      signal: controller.signal,
    });
    const body = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      body,
      ms: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 0,
      headers: new Headers(),
      body: '',
      ms: Date.now() - started,
      error: error?.name === 'AbortError' ? `таймаут ${timeoutMs} мс` : String(error?.cause?.code || error?.message || error),
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/* ---------------------------------- сеть ---------------------------------- */

/**
 * Проверка TLS через встроенный tls-сокет: fetch не отдаёт срок сертификата,
 * а именно он чаще всего истекает незамеченным.
 */
async function checkTls(url) {
  const target = new URL(url);
  if (target.protocol !== 'https:') {
    const local = ['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(target.hostname);
    record(
      'сеть',
      'TLS',
      local ? 'pass' : 'warn',
      local ? 'локальный стенд по http — сертификат не нужен' : 'стенд открыт по http — для телефона нужен https (пуши и установка PWA)',
    );
    return;
  }
  const { connect } = await import('node:tls');
  const certificate = await new Promise((resolvePromise) => {
    const socket = connect(
      {
        host: target.hostname,
        port: Number(target.port || 443),
        servername: target.hostname,
        rejectUnauthorized: !insecure,
        timeout: timeoutMs,
      },
      () => {
        const cert = socket.getPeerCertificate();
        socket.end();
        resolvePromise(cert && cert.valid_to ? cert : null);
      },
    );
    socket.on('error', (error) => {
      socket.destroy();
      resolvePromise({ error: error.code || error.message });
    });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      resolvePromise({ error: 'таймаут рукопожатия' });
    });
  });

  if (!certificate) {
    record('сеть', 'TLS', 'fail', 'сертификат не получен');
    return;
  }
  if (certificate.error) {
    record('сеть', 'TLS', 'fail', `рукопожатие не прошло: ${certificate.error}${insecure ? ' (даже с --insecure)' : ''}`);
    return;
  }
  const expires = new Date(certificate.valid_to);
  const daysLeft = Math.floor((expires.getTime() - Date.now()) / 86_400_000);
  const subject = certificate.subject?.CN || certificate.issuer?.CN || 'без CN';
  const altNames = (certificate.subjectaltname || '').split(',').map((s) => s.trim()).filter(Boolean);
  const hostCovered = altNames.some(
    (name) => name === `DNS:${target.hostname}` || (name.startsWith('DNS:*.') && target.hostname.endsWith(name.slice(6))),
  );

  if (daysLeft < 0) {
    record('сеть', 'TLS', 'fail', `сертификат истёк ${certificate.valid_to.slice(0, 10)}`);
  } else if (daysLeft < 10) {
    record('сеть', 'TLS', 'fail', `осталось ${daysLeft} дн. (Let's Encrypt продлевает за 30 — значит продление сломано)`);
  } else if (daysLeft < 21) {
    record('сеть', 'TLS', 'warn', `осталось ${daysLeft} дн. — проверьте автопродление`);
  } else {
    record('сеть', 'TLS', 'pass', `${subject}, осталось ${daysLeft} дн.`);
  }
  if (!hostCovered) record('сеть', 'TLS SAN', 'warn', `в сертификате нет имени ${target.hostname}`);
}

/* --------------------------------- /health -------------------------------- */

async function checkHealth() {
  const response = await request('/api/v1/health');
  const health = parseJson(response.body);
  if (response.status !== 200 || !health?.ok) {
    record('API', '/health', 'fail', response.error || `HTTP ${response.status}`, response.ms);
    return null;
  }
  record('API', '/health', 'pass', `версия ${health.version}, commit ${String(health.commit || '—').slice(0, 7)}`, response.ms);

  const storageBackend = health.storage?.backend || 'неизвестно';
  const writable = health.storage?.writable;
  if (String(storageBackend).startsWith('postgres') || storageBackend === 'sqlite' || storageBackend === 'json') {
    record('данные', 'хранилище', writable === false ? 'fail' : 'pass', `${storageBackend}${writable === false ? ', недоступно на запись' : ''}`);
  } else {
    record('данные', 'хранилище', 'warn', `неизвестный бэкенд: ${storageBackend}`);
  }

  // Шина событий: при одном инстансе локальный режим — норма, при нескольких нет.
  const busMode = health.bus?.mode || 'local';
  if (busMode === 'redis') {
    record('шина', 'события между инстансами', 'pass', `redis, опубликовано ${health.bus.published}, принято ${health.bus.received}`);
  } else if (expectRedis) {
    record('шина', 'события между инстансами', 'fail', 'ожидался redis, а шина локальная — чат между инстансами не работает');
  } else {
    record('шина', 'события между инстансами', 'pass', 'локальная (инстанс один — так и должно быть)');
  }

  // В /health это {buckets, backend, redisReady}; mode оставлен для совместимости.
  const rateMode = health.rateLimit?.backend || health.rateLimit?.mode || 'memory';
  record(
    'лимиты',
    'rate limiter',
    rateMode === 'redis' || !expectRedis ? 'pass' : 'warn',
    rateMode === 'redis' ? 'общий (redis)' : 'локальный (memory)',
  );

  const push = health.push || {};
  if (push.enabled) {
    record('уведомления', 'Web Push', push.ephemeral ? 'warn' : 'pass', push.ephemeral ? 'включён на временных VAPID-ключах (после перезапуска подписки умирают)' : 'включён');
  } else {
    record('уведомления', 'Web Push', 'warn', 'выключен: браузер не получит уведомление о сигнале');
  }

  const fcm = health.fcm || {};
  if (fcm.enabled) {
    record('уведомления', 'FCM (APK)', 'pass', `включён, проект ${fcm.projectId}`);
  } else {
    record('уведомления', 'FCM (APK)', 'warn', 'выключен: APK не получит пуш, пока нет сервисного аккаунта');
  }

  const managerAuth = health.managerAuth || 'disabled';
  record(
    'доступ',
    'вход руководителя',
    managerAuth === 'demo' ? 'warn' : managerAuth === 'disabled' ? 'warn' : 'pass',
    managerAuth === 'demo' ? 'демо-код (только для стенда, в проде нужен пароль+TOTP)' : managerAuth === 'disabled' ? 'выключен' : 'пароль + TOTP',
  );

  const keys = health.auth?.keys;
  if (keys?.current) {
    record('доступ', 'ключ подписи сессий', 'pass', `kid ${keys.current.kid}${keys.previous?.length ? `, предыдущих: ${keys.previous.length}` : ''}`);
  }

  const system = health.system || {};
  if (typeof system.feedMode === 'string') {
    const ageSec = Math.round((system.lastTickAgeMs || 0) / 1000);
    const staleAfterSec = Math.round((system.tickStaleAfterMs || 0) / 1000);
    const stale = (system.lastTickAgeMs || 0) > (system.tickStaleAfterMs || Infinity);
    const parts = [system.feedMode, system.krakenConnected ? 'kraken подключён' : 'kraken недоступен'];
    if (system.forceStale) parts.push('принудительно устаревшие данные (стенд)');
    if (system.forceClosed) parts.push('рынок закрыт (стенд)');
    parts.push(`последний тик ${ageSec} с назад${staleAfterSec ? ` (порог ${staleAfterSec} с)` : ''}`);
    // Устаревший фид в выходные (FX/METAL закрыты с Пт 22:00 до Вс 22:00 UTC) — норма.
    record('котировки', 'источник', stale && !system.forceStale ? 'warn' : 'pass', parts.join(', '));
  } else {
    record('котировки', 'источник', 'warn', 'в /health нет состояния фида — проверьте график вручную');
  }

  return health;
}

/* --------------------------------- /ready --------------------------------- */

async function checkReady() {
  const response = await request('/api/v1/ready');
  const body = parseJson(response.body);
  if (response.status === 200 && body?.ready) {
    record('API', '/ready', 'pass', `хранилище ${body.checks?.storage || 'ok'} (${body.checks?.storageBackend || '—'})`, response.ms);
  } else if (response.status === 503) {
    record('API', '/ready', 'fail', `503: ${body?.checks?.storage || 'storage'} ${body?.checks?.shuttingDown ? '(идёт остановка)' : ''}`);
  } else {
    record('API', '/ready', 'fail', response.error || `HTTP ${response.status}`, response.ms);
  }
}

/* ------------------------------ статика PWA ------------------------------ */

async function checkStatic() {
  const page = await request('/');
  if (page.status === 200 && /<div id="root">/.test(page.body)) {
    const hasManifest = /rel="manifest"/.test(page.body);
    record('интерфейс', 'страница', 'pass', `${(page.body.length / 1024).toFixed(0)} КБ${hasManifest ? ', манифест подключён' : ''}`, page.ms);
  } else {
    record('интерфейс', 'страница', 'fail', page.error || `HTTP ${page.status}, не похоже на приложение`);
  }

  const manifestResponse = await request('/manifest.json');
  const manifest = parseJson(manifestResponse.body);
  if (manifestResponse.status === 200 && manifest?.name) {
    record('интерфейс', 'манифест', 'pass', `«${manifest.short_name || manifest.name}», иконок ${manifest.icons?.length || 0}`, manifestResponse.ms);
    // Иконки: 404 иконки ломают установку на Android, а на глаз это не видно.
    const broken = [];
    for (const icon of manifest.icons || []) {
      if (!icon.src) continue;
      const head = await request(icon.src, { method: 'GET' });
      const type = head.headers.get('content-type') || '';
      if (head.status !== 200 || !type.startsWith('image/')) broken.push(`${icon.src} (${head.status}, ${type || 'без типа'})`);
    }
    if (broken.length) record('интерфейс', 'иконки', 'fail', `не отдаются: ${broken.join('; ')}`);
    else record('интерфейс', 'иконки', 'pass', `все ${manifest.icons?.length || 0} отдаются с image/*`);
  } else {
    record('интерфейс', 'манифест', 'fail', manifestResponse.error || `HTTP ${manifestResponse.status}`);
  }

  const sw = await request('/sw.js');
  const swType = sw.headers.get('content-type') || '';
  if (sw.status === 200 && sw.body.length > 0) {
    record('интерфейс', 'service worker', 'pass', `${(sw.body.length / 1024).toFixed(1)} КБ${swType.includes('javascript') ? '' : `, тип ${swType}`}`);
  } else {
    record('интерфейс', 'service worker', 'fail', sw.error || `HTTP ${sw.status} — офлайн-режим и пуши не работают`);
  }
}

/* --------------------------- служебные экраны ----------------------------- */

/**
 * `/status` и `/metrics` (v3.29). Проверяются как обычные страницы: если
 * кто-то закрыл их токеном, это не провал — но знать об этом надо, потому что
 * Prometheus и внешний монитор тогда молча получают 401.
 */
async function checkServicePages() {
  const status = await request('/status');
  if (status.status === 200 && /ОПЦИЯ/.test(status.body)) {
    record('служебное', 'страница /status', 'pass', `${(status.body.length / 1024).toFixed(1)} КБ`, status.ms);
  } else if (status.status === 401) {
    record('служебное', 'страница /status', 'warn', 'закрыта STATUS_TOKEN — откройте с ?token=…');
  } else {
    record('служебное', 'страница /status', 'warn', status.error || `HTTP ${status.status}`);
  }

  const metrics = await request('/metrics');
  if (metrics.status === 200 && /^opciya_up 1$/m.test(metrics.body)) {
    const names = (metrics.body.match(/^# TYPE (\w+)/gm) || []).length;
    record('служебное', 'метрики /metrics', 'pass', `${names} метрик, формат Prometheus`, metrics.ms);
  } else if (metrics.status === 401) {
    record('служебное', 'метрики /metrics', 'warn', 'закрыты METRICS_TOKEN — Prometheus нужен bearer_token_file');
  } else {
    record('служебное', 'метрики /metrics', 'warn', metrics.error || `HTTP ${metrics.status}`);
  }
}

/* -------------------------------- WebSocket -------------------------------- */

/**
 * Рукопожатие без токена. Сервер обязан ответить 101 и сразу закрыть сокет
 * кодом 4401 (AUTH_REQUIRED) в проде — значит и прокси, и ws-путь настроены.
 */
async function checkWebSocket() {
  const url = new URL(baseUrl);
  const protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${url.host}/ws`;
  const outcome = await new Promise((resolvePromise) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolvePromise(value);
    };
    let socket;
    try {
      // Глобальный WebSocket есть в Node 22+, отдельная зависимость не нужна.
      socket = new WebSocket(wsUrl);
    } catch (error) {
      finish({ ok: false, detail: String(error) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        socket.close();
      } catch {
        /* уже закрыт */
      }
      finish({ ok: false, detail: `нет ответа за ${timeoutMs} мс` });
    }, timeoutMs);
    socket.addEventListener('open', () => finish({ ok: true, detail: 'соединение открыто' }));
    socket.addEventListener('close', (event) => {
      clearTimeout(timer);
      if (event.code === 4401) finish({ ok: true, detail: 'открыт и закрыт как анонимный (4401 AUTH_REQUIRED) — правильно' });
      else finish({ ok: true, detail: `закрыт кодом ${event.code}` });
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      finish({ ok: false, detail: 'ошибка рукопожатия (прокси не пропускает Upgrade?)' });
    });
    socket.addEventListener('open', () => clearTimeout(timer), { once: true });
  });

  record('связь', 'WebSocket /ws', outcome.ok ? 'pass' : 'fail', outcome.detail);
}

/* --------------------------------- бэкапы --------------------------------- */

function checkBackups() {
  if (!backupDir) {
    record('бэкапы', 'свежесть', 'warn', 'не проверялась (укажите --backup-dir /var/backups/opciya)');
    return;
  }
  const dir = resolve(backupDir);
  if (!existsSync(dir)) {
    record('бэкапы', 'свежесть', 'fail', `каталога нет: ${dir}`);
    return;
  }
  const files = readdirSync(dir)
    .filter((name) => /^store-.*\.sqlite\.gz$/.test(name))
    .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs, size: statSync(join(dir, name)).size }))
    .sort((a, b) => b.at - a.at);

  if (files.length === 0) {
    record('бэкапы', 'свежесть', 'fail', `в ${dir} нет ни одного store-*.sqlite.gz`);
    return;
  }
  const latest = files[0];
  const ageHours = (Date.now() - latest.at) / 3_600_000;
  const detail = `${latest.name}, ${(latest.size / 1024).toFixed(0)} КБ, возраст ${ageHours.toFixed(1)} ч, копий ${files.length}`;
  if (ageHours > maxBackupAgeHours) record('бэкапы', 'свежесть', 'fail', `${detail} — бэкап устарел (cron не работает?)`);
  else if (ageHours > maxBackupAgeHours / 2) record('бэкапы', 'свежесть', 'warn', detail);
  else record('бэкапы', 'свежесть', 'pass', detail);
}

/* ---------------------------------- запуск -------------------------------- */

async function main() {
  const started = Date.now();
  if (!asJson) {
    console.log(`\n\u001b[1mСамопроверка «Опции»\u001b[0m — ${baseUrl}` + (insecure ? ' \u001b[33m(--insecure)\u001b[0m' : ''));
  }

  await checkTls(baseUrl);

  // Сначала пробуем /health: если его нет — дальше проверять нечего.
  const health = await checkHealth();
  if (!health) {
    const failed = results.filter((r) => r.status === 'fail');
    finish(failed, started, { unreachable: true });
    return;
  }

  await Promise.all([checkReady(), checkStatic(), checkWebSocket(), checkServicePages()]);
  checkBackups();

  finish(results.filter((r) => r.status === 'fail'), started);
}

function finish(failed, started, options = {}) {
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const item of results) counts[item.status] += 1;
  const elapsed = Date.now() - started;

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          url: baseUrl,
          ok: counts.fail === 0,
          counts,
          elapsedMs: elapsed,
          checks: results,
        },
        null,
        2,
      ),
    );
  } else {
    const color = counts.fail === 0 ? '\u001b[32m' : '\u001b[31m';
    console.log(
      `\n${color}\u001b[1m${counts.fail === 0 ? 'Стенд в порядке' : 'Есть провалы'}\u001b[0m — ` +
        `\u001b[32m${counts.pass} ok\u001b[0m, \u001b[33m${counts.warn} предупр.\u001b[0m, \u001b[31m${counts.fail} провал(ов)\u001b[0m, ${elapsed} мс`,
    );
    if (counts.fail > 0) {
      console.log('\nЧто чинить:');
      for (const item of failed) console.log(`  • ${item.area}: ${item.name} — ${item.detail}`);
    }
    if (counts.warn > 0) {
      console.log('\nПредупреждения — не блокируют работу, но помните о них.');
    }
  }
  process.exit(options.unreachable ? 2 : counts.fail > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('\u001b[31mСамопроверка упала сама:\u001b[0m', error);
  process.exit(1);
});
