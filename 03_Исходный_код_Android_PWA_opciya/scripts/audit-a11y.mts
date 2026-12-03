/**
 * Проверка доступности через axe-core (v3.34).
 *
 * В v3.33 аудит искал только «кнопку без имени» и «поле без подписи» своими
 * руками. axe-core отвечает на десятки правил сразу — в первую очередь про
 * контраст текста, чего самодельная проверка не умела вовсе.
 *
 * Запуск (нужен стенд и Chromium):
 *   LD_LIBRARY_PATH=/tmp/al2023/lib npm run audit:a11y
 *
 * Код выхода 1, если есть нарушения уровня serious или critical.
 */
import chromium from '@sparticuz/chromium';
import puppeteer, { type Page } from 'puppeteer-core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');
const AXE_SOURCE = readFileSync(AXE_PATH, 'utf8');

const BASE = (process.argv.find((a) => a.startsWith('--base='))?.slice(7) ?? 'http://127.0.0.1:5173').replace(/\/$/, '');
const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6) ?? '.preview/a11y.json';
const USER_ID = process.argv.find((a) => a.startsWith('--user='))?.slice(7) ?? 'usr-demo-001';

interface Violation {
  id: string;
  impact: string | null;
  help: string;
  nodes: { target: string; failureSummary?: string; html: string }[];
}

interface ScreenReport {
  screen: string;
  violations: Violation[];
}

const report: ScreenReport[] = [];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runAxe(page: Page, screen: string) {
  await page.evaluate(AXE_SOURCE);
  const result = await page.evaluate(async () => {
    // @ts-expect-error — axe подключается в рантайме
    const axe = window.axe;
    const res = await axe.run(document, {
      resultTypes: ['violations'],
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
    });
    return res.violations.map((v: any) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.slice(0, 6).map((n: any) => ({
        target: n.target.join(' '),
        failureSummary: n.failureSummary,
        html: String(n.html).slice(0, 120),
      })),
    }));
  });
  report.push({ screen, violations: result });
  const serious = result.filter((v: Violation) => v.impact === 'serious' || v.impact === 'critical');
  console.log(`\n— ${screen}: нарушений ${result.length} (серьёзных ${serious.length})`);
  for (const v of result) {
    console.log(`  [${v.impact}] ${v.id}: ${v.help} — узлов ${v.nodes.length}`);
    for (const n of v.nodes.slice(0, 3)) {
      console.log(`     ${n.target}`);
      if (n.failureSummary) console.log(`     ${n.failureSummary.replace(/\n/g, ' ').slice(0, 180)}`);
    }
  }
}

async function waitSplash(page: Page) {
  await page.waitForFunction(
    () => !document.querySelector('.splash-root') && !document.querySelector('#boot-splash'),
    { timeout: 30000, polling: 200 },
  ).catch(() => console.warn('заставка не исчезла за 30 с'));
}

async function openTab(page: Page, label: string) {
  await page.evaluate((text) => {
    const nav = document.querySelector('nav');
    const target = nav && [...nav.querySelectorAll('button')].find((b) => (b.textContent || '').includes(text));
    if (target) (target as HTMLElement).click();
  }, label);
  await wait(1300);
}

async function main() {
  const browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: 'shell' as never,
    defaultViewport: { width: 390, height: 844, deviceScaleFactor: 1 },
  });

  // 1. Экран входа (гость).
  const guest = await browser.newPage();
  await guest.setBypassServiceWorker(true);
  await guest.goto(BASE, { waitUntil: 'networkidle2' });
  await guest.evaluate(() => {
    for (const k of ['opciya_onboarded', 'opciya_user_id', 'opciya_session_token']) localStorage.removeItem(k);
  });
  await guest.reload({ waitUntil: 'networkidle2' });
  await waitSplash(guest);
  await wait(800);
  await runAxe(guest, 'вход (тёмная тема)');

  // 2. Приложение: все разделы.
  const app = await browser.newPage();
  await app.setBypassServiceWorker(true);
  await app.goto(BASE, { waitUntil: 'domcontentloaded' });
  await app.evaluate((id) => {
    localStorage.setItem('opciya_onboarded', '1');
    localStorage.setItem('opciya_user_id', id);
    localStorage.setItem('opciya_theme', 'dark');
  }, USER_ID);
  await app.reload({ waitUntil: 'networkidle2' });
  await waitSplash(app);
  await wait(6000);

  for (const label of ['График', 'Сигналы', 'История', 'Чат', 'Кабинет']) {
    await openTab(app, label);
    await runAxe(app, `${label.toLowerCase()} (тёмная)`);
  }

  // 2б. Модальные окна тоже проверяются: axe обходит только то, что видно,
  //     а крестики и роли диалогов живут именно в них (v3.37).
  await openTab(app, 'Кабинет');
  const educationOpened = await app.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /обучение/i.test(b.textContent || ''),
    );
    if (btn) (btn as HTMLElement).click();
    return Boolean(btn);
  });
  if (educationOpened) {
    await wait(1200);
    await runAxe(app, 'обучение (модалка)');
    await app.evaluate(() => {
      const btn = document.querySelector('button[aria-label="Закрыть обучение"]');
      if (btn) (btn as HTMLElement).click();
    });
    await wait(800);
  }

  // 3. Светлая тема — контраст проверяется отдельно, это другая палитра.
  await openTab(app, 'Кабинет');
  await app.evaluate(() => {
    const row = [...document.querySelectorAll('button')].find((b) => /Тема оформления/.test(b.textContent || ''));
    (row as HTMLElement | undefined)?.click();
  });
  await wait(1200);
  for (const label of ['График', 'Сигналы', 'История', 'Кабинет']) {
    await openTab(app, label);
    await runAxe(app, `${label.toLowerCase()} (светлая)`);
  }
  await app.screenshot({ path: '.preview/a11y-light.png' });
  await app.evaluate(() => {
    const row = [...document.querySelectorAll('button')].find((b) => /Тема оформления/.test(b.textContent || ''));
    (row as HTMLElement | undefined)?.click();
  });

  // 4. Кабинет руководителя — экран входа.
  const mgr = await browser.newPage();
  await mgr.setBypassServiceWorker(true);
  await mgr.goto(`${BASE}/manager`, { waitUntil: 'networkidle2' });
  await waitSplash(mgr);
  await wait(800);
  await runAxe(mgr, 'кабинет №2: вход');

  mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 1));

  const all = report.flatMap((r) => r.violations);
  const serious = all.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  const byRule = new Map<string, number>();
  for (const v of all) byRule.set(v.id, (byRule.get(v.id) ?? 0) + v.nodes.length);
  console.log('\n=== итог ===');
  console.log(`нарушений всего: ${all.length}, серьёзных: ${serious.length}`);
  for (const [rule, count] of [...byRule.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${rule}: ${count} узлов`);
  }
  await browser.close();
  process.exit(serious.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Проверка axe упала:', err);
  process.exit(2);
});
