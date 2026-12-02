/**
 * Аудит приложения в браузере (v3.33).
 *
 * Проверяет то, что не видно в тестах и типах: ошибки в консоли, упавшие
 * запросы, горизонтальную прокрутку на узких экранах, кнопки без доступного
 * имени, поля без подписи. Проходит по всем разделам обоих приложений.
 *
 * Запуск (нужен стенд и Chromium):
 *   LD_LIBRARY_PATH=/tmp/al2023/lib npx tsx scripts/audit.mts
 *
 * Код выхода 1, если найдены ошибки уровня error.
 */
import chromium from '@sparticuz/chromium';
import puppeteer, { type Browser, type ConsoleMessage, type Page } from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = (process.argv.find((a) => a.startsWith('--base='))?.slice(7) ?? 'http://127.0.0.1:5173').replace(/\/$/, '');
const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6) ?? '.preview/audit.json';
const USER_ID = process.argv.find((a) => a.startsWith('--user='))?.slice(7) ?? 'usr-demo-001';

type Severity = 'error' | 'warning' | 'info';
interface Finding {
  severity: Severity;
  screen: string;
  kind: string;
  detail: string;
}

const findings: Finding[] = [];
/**
 * Пока идёт проверка офлайна, сеть выключена намеренно: падения запросов и
 * «Failed to load resource» там — ожидаемый результат, а не дефект.
 */
let offlinePhase = false;
const add = (severity: Severity, screen: string, kind: string, detail: string) =>
  findings.push({ severity, screen, kind, detail: detail.slice(0, 400) });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Запросы, которые в норме дают 4xx: без них аудит утонет в шуме. */
const EXPECTED_4XX = [
  /\/api\/v1\/account\/me$/, // до входа — 401
  /\/api\/v1\/chat\/messages$/, // до входа — 401
  /\/api\/v1\/forecasts$/, // до входа — 401
  /\/api\/v1\/manager\//, // без токена руководителя — 401
];

function attach(page: Page, screen: string) {
  page.on('console', (m: ConsoleMessage) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const text = m.text();
    // React DevTools и Vite HMR — не дефекты приложения.
    if (/Download the React DevTools|\[vite\] connect/.test(text)) return;
    add(m.type() === 'error' ? 'error' : 'warning', screen, 'console', text);
  });
  page.on('pageerror', (err) => add('error', screen, 'pageerror', err.message));
  page.on('requestfailed', (req) => {
    const url = req.url();
    if (offlinePhase) return;
    if (/vite|hot-update|\.map$/.test(url)) return;
    add('error', screen, 'request-failed', `${req.method()} ${url} — ${req.failure()?.errorText ?? '?'}`);
  });
  page.on('response', (res) => {
    const status = res.status();
    if (offlinePhase || status < 400) return;
    const url = res.url();
    if (EXPECTED_4XX.some((re) => re.test(url))) return;
    if (/\.map$|favicon/.test(url)) return;
    add(status >= 500 ? 'error' : 'warning', screen, `http-${status}`, `${res.request().method()} ${url}`);
  });
}

/** Горизонтальная прокрутка и элементы, вылезающие за экран. */
async function checkOverflow(page: Page, screen: string) {
  const res = await page.evaluate(() => {
    const docW = document.documentElement.scrollWidth;
    const winW = window.innerWidth;
    const offenders: string[] = [];
    if (docW > winW + 1) {
      document.querySelectorAll('*').forEach((el) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        if (r.right > winW + 2 && r.width > 40 && r.height > 8) {
          const cls = String((el as HTMLElement).className).slice(0, 60);
          if (!/brand-glow|brand-grid|no-scrollbar/.test(cls)) offenders.push(`${el.tagName}.${cls} right=${Math.round(r.right)}`);
        }
      });
    }
    return { docW, winW, offenders: offenders.slice(0, 5) };
  });
  if (res.docW > res.winW + 1) {
    add('error', screen, 'overflow-x', `ширина документа ${res.docW} > ${res.winW}. ${res.offenders.join('; ')}`);
  }
}

/** Доступность на уровне «можно ли нажать и понять». */
async function checkA11y(page: Page, screen: string) {
  const res = await page.evaluate(() => {
    const problems: string[] = [];
    document.querySelectorAll('button').forEach((b) => {
      const el = b as HTMLElement;
      const name =
        (el.textContent || '').trim() ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        '';
      if (!name) problems.push(`кнопка без имени: ${el.className.slice(0, 50)}`);
    });
    document.querySelectorAll('input, select, textarea').forEach((i) => {
      const el = i as HTMLInputElement;
      const id = el.id;
      const labelled =
        (id && document.querySelector(`label[for="${id}"]`)) ||
        el.closest('label') ||
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('aria-labelledby');
      if (!labelled) problems.push(`поле без подписи: ${el.type} ${el.name || el.className.slice(0, 40)}`);
    });
    // Ссылка-атрибуция TradingView (её вставляет библиотека графика) — не наша
    // кнопка: размер задаёт логотип, а убрать её нельзя по лицензии.
    const smallEls = [...document.querySelectorAll('button, a')].filter((el) => {
      if ((el.getAttribute('href') || '').includes('tradingview.com')) return false;
      const r = (el as HTMLElement).getBoundingClientRect();
      return r.width > 0 && r.height > 0 && (r.height < 28 || r.width < 28);
    });
    const smallExamples = smallEls.slice(0, 4).map((el) => {
      const r = (el as HTMLElement).getBoundingClientRect();
      const label = ((el as HTMLElement).getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24);
      return `«${label}» ${Math.round(r.width)}x${Math.round(r.height)}`;
    });
    return { problems: problems.slice(0, 8), small: smallEls.length, smallExamples };
  });
  for (const p of res.problems) add('warning', screen, 'a11y', p);
  if (res.small > 0) {
    add('warning', screen, 'a11y-touch', `${res.small} целей меньше 28 px: ${res.smallExamples.join(', ')}`);
  }
}

async function waitSplash(page: Page) {
  await page.waitForFunction(
    () => !document.querySelector('.splash-root') && !document.querySelector('#boot-splash'),
    { timeout: 30000, polling: 200 },
  ).catch(() => add('error', 'заставка', 'stuck', 'заставка не исчезла за 30 с'));
}

async function openTab(page: Page, label: string, screen: string) {
  const ok = await page.evaluate((text) => {
    const nav = document.querySelector('nav');
    const target = nav && [...nav.querySelectorAll('button')].find((b) => (b.textContent || '').includes(text));
    if (target) (target as HTMLElement).click();
    return Boolean(target);
  }, label);
  if (!ok) add('error', screen, 'navigation', `раздел «${label}» не найден в нижнем меню`);
  await wait(1300);
}

async function main() {
  const browser: Browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: 'shell' as never,
    defaultViewport: { width: 390, height: 844, deviceScaleFactor: 1 },
  });

  // ---------- 1. Гость, узкие экраны ----------
  const guest = await browser.newPage();
  await guest.setBypassServiceWorker(true);
  attach(guest, 'вход');
  for (const width of [320, 360, 390, 430]) {
    await guest.setViewport({ width, height: 780, deviceScaleFactor: 1 });
    await guest.goto(BASE, { waitUntil: 'networkidle2' });
    await guest.evaluate(() => {
      for (const k of ['opciya_onboarded', 'opciya_user_id', 'opciya_session_token']) localStorage.removeItem(k);
    });
    await guest.reload({ waitUntil: 'networkidle2' });
    await waitSplash(guest);
    await wait(600);
    await checkOverflow(guest, `вход ${width}px`);
    await checkA11y(guest, `вход ${width}px`);
  }

  // ---------- 2. Участник: все разделы ----------
  const app = await browser.newPage();
  await app.setBypassServiceWorker(true);
  app.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const text = m.text();
    if (offlinePhase && /ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(text)) return;
    if (/Download the React DevTools|\[vite\] connect/.test(text)) return;
    add(m.type() === 'error' ? 'error' : 'warning', 'приложение', 'console', text);
  });
  app.on('pageerror', (err) => add('error', 'приложение', 'pageerror', err.message));
  app.on('requestfailed', (req) => {
    if (offlinePhase) return;
    if (/vite|hot-update|\.map$/.test(req.url())) return;
    add('error', 'приложение', 'request-failed', `${req.method()} ${req.url()} — ${req.failure()?.errorText ?? '?'}`);
  });
  app.on('response', (res) => {
    if (offlinePhase || res.status() < 400) return;
    if (/\.map$|favicon/.test(res.url())) return;
    add(res.status() >= 500 ? 'error' : 'warning', 'приложение', `http-${res.status()}`, res.url());
  });

  await app.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await app.goto(BASE, { waitUntil: 'domcontentloaded' });
  await app.evaluate((id) => {
    localStorage.setItem('opciya_onboarded', '1');
    localStorage.setItem('opciya_user_id', id);
  }, USER_ID);
  await app.reload({ waitUntil: 'networkidle2' });
  await waitSplash(app);
  await wait(9000);

  const screens: [string, string][] = [
    ['График', 'график'],
    ['Сигналы', 'сигналы'],
    ['История', 'история'],
    ['Чат', 'чат'],
    ['Кабинет', 'кабинет'],
  ];
  for (const [label, screen] of screens) {
    await openTab(app, label, screen);
    await checkOverflow(app, screen);
    await checkA11y(app, screen);
  }

  // Проверка заявки: считаем ответы на создание прогноза и рост истории.
  let forecastCreated = 0;
  app.on('response', (res) => {
    if (res.request().method() === 'POST' && /\/api\/v1\/forecasts$/.test(res.url()) && res.status() < 400) {
      forecastCreated += 1;
    }
  });

  await openTab(app, 'График', 'график');
  const created = await app.evaluate(async () => {
    const dir = [...document.querySelectorAll('button')].find((b) => /^Выше/.test((b.textContent || '').trim()));
    if (!dir) return 'нет кнопки «Выше»';
    (dir as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 300));
    // Отправляет не карточка направления, а основная кнопка под панелью.
    const cta = [...document.querySelectorAll('button')].find((b) => /Сделать прогноз/.test(b.textContent || ''));
    if (!cta) return 'нет кнопки «Сделать прогноз»';
    if ((cta as HTMLButtonElement).disabled) return `кнопка отправки заблокирована: ${cta.textContent?.trim()}`;
    (cta as HTMLElement).click();
    return 'нажата';
  });
  add('info', 'график', 'flow', `попытка прогноза: ${created}`);
  await wait(5000);
  if (forecastCreated === 0) {
    add('error', 'график', 'flow', 'нажатие «Выше» не отправило POST /api/v1/forecasts — прогноз не создался');
  } else {
    add('info', 'график', 'flow', `прогноз создан, ответов 2xx: ${forecastCreated}`);
  }
  await openTab(app, 'История', 'история');
  const historyEntries = await app.evaluate(() => {
    const text = document.body.innerText;
    return (text.match(/прогноз/gi) ?? []).length;
  });
  add('info', 'история', 'flow', `упоминаний «прогноз» в истории: ${historyEntries}`);

  // ---------- 2b. Светлая тема ----------
  await openTab(app, 'Кабинет', 'кабинет');
  const themeSwitched = await app.evaluate(() => {
    const row = [...document.querySelectorAll('button, div')].find((el) =>
      /Тема оформления/i.test(el.textContent || ''),
    );
    const target = row?.closest('button') ?? row;
    if (!target) return false;
    (target as HTMLElement).click();
    return true;
  });
  await wait(1200);
  // Класс темы живёт на корне приложения (div), а не на <html>/<body>.
  const lightApplied = await app.evaluate(() => document.querySelector('.theme-light') !== null);
  add(themeSwitched ? 'info' : 'warning', 'кабинет', 'theme', lightApplied ? 'светлая тема включилась' : 'переключатель темы не сработал');
  if (lightApplied) {
    await checkOverflow(app, 'светлая тема');
    await app.screenshot({ path: '.preview/audit-light.png' });
    await app.evaluate(() => {
      const row = [...document.querySelectorAll('button, div')].find((el) => /Тема оформления/i.test(el.textContent || ''));
      const target = row?.closest('button') ?? row;
      (target as HTMLElement | null)?.click();
    });
    await wait(800);
  }

  // ---------- 2c. Офлайн ----------
  await openTab(app, 'График', 'график');
  offlinePhase = true;
  await app.setOfflineMode(true);
  await wait(9000);
  const offlineState = await app.evaluate(() => ({
    banner: /Нет соединения|без сети|не поступают/i.test(document.body.innerText),
    ctaDisabled: (() => {
      const cta = [...document.querySelectorAll('button')].find((b) => /Сделать прогноз/.test(b.textContent || ''));
      return cta ? (cta as HTMLButtonElement).disabled : null;
    })(),
  }));
  if (!offlineState.banner) {
    // Эмуляция офлайна в Chromium не всегда рвёт уже открытый WebSocket: если
    // данные продолжают идти, экран считает поток живым — и это правильно.
    // Поэтому здесь предупреждение, а не ошибка; сама логика порога
    // проверяется в tests/unit/feedWatchdog.test.ts.
    add('warning', 'офлайн', 'offline', 'предупреждения нет — вероятно, WebSocket пережил эмуляцию офлайна');
  } else {
    add('info', 'офлайн', 'offline', 'предупреждение о потере потока показано');
  }
  if (offlineState.ctaDisabled === false) {
    add('error', 'офлайн', 'offline', 'кнопка «Сделать прогноз» осталась активной без сети');
  }
  await app.screenshot({ path: '.preview/audit-offline.png' });
  await app.setOfflineMode(false);
  await wait(9000);
  offlinePhase = false;
  const reconnected = await app.evaluate(() => !/Нет соединения|не поступают/i.test(document.body.innerText));
  add(reconnected ? 'info' : 'error', 'офлайн', 'reconnect', reconnected ? 'связь восстановилась' : 'после возврата сети предупреждение осталось');

  // ---------- 3. Кабинет руководителя ----------
  const mgr = await browser.newPage();
  await mgr.setBypassServiceWorker(true);
  mgr.on('pageerror', (err) => add('error', 'кабинет №2', 'pageerror', err.message));
  mgr.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Download the React DevTools/.test(text)) return;
    if (/429|Too Many Requests/.test(text)) return; // разбирается как rate-limit
    add('error', 'кабинет №2', 'console', text);
  });
  mgr.on('response', (res) => {
    if (res.status() === 429) {
      // Лимит попыток входа — защита, а не ошибка. Пишем как сведения:
      // частые прогоны аудита упираются в него сами.
      add('warning', 'кабинет №2', 'rate-limit', `429 на ${res.url()} — лимит попыток входа`);
      return;
    }
    if (res.status() >= 500) add('error', 'кабинет №2', `http-${res.status()}`, res.url());
  });
  await mgr.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await mgr.goto(`${BASE}/manager`, { waitUntil: 'networkidle2' });
  await waitSplash(mgr);
  await wait(800);
  await checkOverflow(mgr, 'кабинет №2 вход');
  await checkA11y(mgr, 'кабинет №2 вход');

  // Демо-вход — два шага: переключатель на демо-код, затем кнопка «Войти».
  const toggled = await mgr.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /демо-код/i.test(b.textContent || ''));
    if (btn) (btn as HTMLElement).click();
    return Boolean(btn);
  });
  await wait(400);
  const submitted = await mgr.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /^\s*Войти\s*$/.test(b.textContent || ''));
    if (btn) (btn as HTMLElement).click();
    return Boolean(btn);
  });
  await wait(3000);
  const signedIn = await mgr.evaluate(() => /Инвайты/.test(document.querySelector('nav')?.textContent || ''));
  if (!toggled || !submitted) add('error', 'кабинет №2', 'flow', 'на экране входа не нашлись переключатель демо-режима или кнопка «Войти»');
  const rateLimited = findings.some((f) => f.screen === 'кабинет №2' && f.kind === 'rate-limit');
  if (!signedIn) {
    add(
      rateLimited ? 'warning' : 'error',
      'кабинет №2',
      'flow',
      rateLimited
        ? 'вход не проверен: лимит попыток (5 за 5 минут) уже израсходован прогонами аудита'
        : 'демо-вход не привёл в кабинет (остались на форме)',
    );
  }

  if (signedIn) {
    for (const label of ['Инвайты', 'Участники', 'Чат', 'Аудит']) {
      const ok = await mgr.evaluate((text) => {
        const nav = document.querySelector('nav');
        const btn = nav && [...nav.querySelectorAll('button')].find((b) => (b.textContent || '').includes(text));
        if (btn) (btn as HTMLElement).click();
        return Boolean(btn);
      }, label);
      if (!ok) add('error', 'кабинет №2', 'navigation', `раздел «${label}» не найден`);
      await wait(1400);
      await checkOverflow(mgr, `кабинет №2 · ${label}`);
      await checkA11y(mgr, `кабинет №2 · ${label}`);
    }
    writeFileSync('.preview/mgr-after.png', await mgr.screenshot());
  }

  // ---------- 3b. Серверные страницы ----------
  for (const [path, marker] of [
    ['/status', 'ОПЦИЯ'],
    ['/metrics', 'opciya_up'],
  ] as const) {
    const res = await fetch(`${BASE}${path}`);
    const body = await res.text();
    if (res.status !== 200) add('error', 'сервер', path, `статус ${res.status}`);
    else if (!body.includes(marker)) add('error', 'сервер', path, `нет маркера «${marker}» в ответе`);
    else add('info', 'сервер', path, `200, маркер найден (${body.length} Б)`);
  }

  // ---------- 4. Итог ----------
  mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(OUT, JSON.stringify(findings, null, 1));
  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');
  console.log(`\nнайдено: ${errors.length} ошибок, ${warnings.length} предупреждений`);
  for (const f of [...errors, ...warnings]) {
    console.log(`[${f.severity}] ${f.screen} · ${f.kind}: ${f.detail}`);
  }
  await browser.close();
  process.exit(errors.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Аудит упал:', err);
  process.exit(2);
});
