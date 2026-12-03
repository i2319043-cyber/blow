/**
 * Скриншоты приложения для показа (v3.32).
 *
 * Зачем скрипт, а не «сфотографировал телефоном»: скриншоты нужны повторяемые.
 * После каждой правки верстки старые фото расходятся с приложением, и на
 * встрече показывают несуществующий интерфейс. Здесь один прогон даёт полный
 * набор экранов в одном размере — с телефона, с живыми котировками.
 *
 * Требуется запущенный стенд (npm run dev или SERVE_STATIC=1 npm start) и
 * браузер Chromium. В песочнице Arena используется @sparticuz/chromium:
 *
 *   LD_LIBRARY_PATH=/tmp/al2023/lib npm run screenshots
 *
 * Параметры:
 *   --base=http://127.0.0.1:5173   адрес стенда
 *   --out=docs/screenshots         куда складывать PNG
 *   --user=usr-demo-001            демо-участник (локальное хранилище)
 *
 * Важно: экраны снимаются с включённым демо-участником, то есть с теми же
 * данными, что видит человек в демо. Это не «нарисованные» макеты.
 */
import chromium from '@sparticuz/chromium';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const arg = (name: string, fallback: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const BASE = arg('base', 'http://127.0.0.1:5173').replace(/\/$/, '');
const OUT = arg('out', 'docs/screenshots');
const USER_ID = arg('user', 'usr-demo-001');

/** Пауза: реальная, потому что интерфейс ждёт тиков и анимаций. */
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ждёт, пока заставка уйдёт.
 *
 * Первый прогон ловил в кадр анимированную заставку: сервис-воркер находил
 * новую версию бандла и перезагружал страницу прямо во время съёмки. Поэтому
 * сервис-воркер в этом прогоне отключён, а перед каждым кадром проверяется,
 * что ни мгновенной, ни анимированной заставки на экране нет.
 */
async function waitAppReady(page: Page) {
  await page.waitForFunction(
    () => !document.querySelector('.splash-root') && !document.querySelector('#boot-splash'),
    { timeout: 30000, polling: 250 },
  );
}

const shots: { file: string; title: string }[] = [];

async function shoot(page: Page, file: string, title: string) {
  await page.screenshot({ path: `${OUT}/${file}.png` });
  shots.push({ file, title });
  console.log(`✓ ${file}.png — ${title}`);
}

/** Открывает раздел по подписи в нижнем меню. */
async function openTab(page: Page, label: string) {
  const clicked = await page.evaluate((text) => {
    const nav = document.querySelector('nav');
    if (!nav) return false;
    const target = [...nav.querySelectorAll('button')].find((b) =>
      (b.textContent || '').includes(text),
    );
    if (!target) return false;
    (target as HTMLElement).click();
    return true;
  }, label);
  if (!clicked) throw new Error(`не нашёл раздел «${label}»`);
  // Прокрутка предыдущего раздела не должна переноситься в следующий кадр.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
  await wait(1200);
}

async function main() {
  mkdirSync(OUT, { recursive: true });

  const browser: Browser = await puppeteer.launch({
    args: chromium.args,
    executablePath: await chromium.executablePath(),
    headless: 'shell' as never,
    defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2 },
  });

  const page = await browser.newPage();
  page.on('pageerror', (err) => console.warn('ошибка страницы:', err.message));
  // Съёмка не должна прерываться автообновлением PWA: иначе в кадр попадает
  // заставка перезагрузки.
  await page.setBypassServiceWorker(true);

  // 1. Первый экран — как его видит новый участник: без сохранённого входа.
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await page.evaluate(() => {
    for (const key of ['opciya_onboarded', 'opciya_user_id', 'opciya_session_token']) {
      localStorage.removeItem(key);
    }
  });
  await page.reload({ waitUntil: 'networkidle2' });
  await waitAppReady(page);
  await wait(1200); // анимация появления карточки
  await shoot(page, '01-welcome', 'Вход: регистрация по инвайту');

  // 2. Рабочее приложение: демо-участник, живой поток котировок.
  await page.evaluate(
    (id) => {
      localStorage.setItem('opciya_onboarded', '1');
      localStorage.setItem('opciya_user_id', id);
    },
    USER_ID,
  );
  await page.reload({ waitUntil: 'networkidle2' });
  await waitAppReady(page);
  await wait(9000); // котировки, свечи, первые тики для спарклайнов
  await shoot(page, '02-chart', 'График: свечи, EMA, RSI, котировки');

  // 3. Список инструментов со спарклайнами.
  // Кнопка выбора инструмента в шапке: в ней есть название пары и шеврон,
  // а ширина меньше, чем у «пилюли» избранного в ленте.
  const opened = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(
      (b) =>
        /EUR\/USD/.test(b.textContent || '') &&
        b.querySelector('svg') !== null &&
        (b as HTMLElement).offsetWidth < 260,
    );
    if (!btn) return false;
    (btn as HTMLElement).click();
    return true;
  });
  if (!opened) throw new Error('не нашёл кнопку выбора инструмента');
  await wait(1800);
  await shoot(page, '03-instruments', 'Выбор инструмента: цены и спарклайны');
  await page.evaluate(() => {
    const close = [...document.querySelectorAll('button')].find(
      (b) => (b.textContent || '').trim() === 'Закрыть',
    );
    if (close) (close as HTMLElement).click();
  });
  await wait(800);

  // 4. Остальные разделы.
  await openTab(page, 'Сигналы');
  await shoot(page, '04-signals', 'Сигналы движка');

  await openTab(page, 'История');
  await shoot(page, '05-history', 'История прогнозов и аналитика');

  await openTab(page, 'Чат');
  await shoot(page, '06-chat', 'Личный канал с руководителем');

  await openTab(page, 'Кабинет');
  await wait(800);
  await shoot(page, '07-cabinet', 'Кабинет: баланс, журнал, сессии');

  // 5. Обучение и калькулятор EV: открывается из кабинета.
  const educationOpened = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) =>
      /обучение/i.test(b.textContent || ''),
    );
    if (btn) (btn as HTMLElement).click();
    return Boolean(btn);
  });
  if (educationOpened) {
    await wait(1400);
    await shoot(page, '08-education', 'Обучение: калькулятор ожидаемой доходности');
    // Закрываем крестиком: Esc в приложении не обрабатывается, а оставить
    // модалку открытой значит испортить все следующие кадры (проверено).
    const closed = await page.evaluate(() => {
      const btn = document.querySelector('button[aria-label="Закрыть обучение"]');
      if (btn) (btn as HTMLElement).click();
      return Boolean(btn);
    });
    await wait(closed ? 900 : 0);
    if (!closed) console.warn('не нашёл крестик обучения — кадр светлой темы может быть испорчен');
  }

  // 6. Светлая тема — отдельная палитра, её тоже надо показывать (v3.34).
  const themeToggled = await page.evaluate(() => {
    const row = [...document.querySelectorAll('button')].find((b) =>
      /Тема оформления/.test(b.textContent || ''),
    );
    if (row) (row as HTMLElement).click();
    return Boolean(row);
  });
  if (themeToggled) {
    await wait(1200);
    await openTab(page, 'График');
    await wait(1800);
    await shoot(page, '09-light-chart', 'Светлая тема: тот же график днём');
    // Возвращаем тёмную, чтобы следующие кадры были в основной теме.
    await openTab(page, 'Кабинет');
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('button')].find((b) =>
        /Тема оформления/.test(b.textContent || ''),
      );
      (row as HTMLElement | undefined)?.click();
    });
    await wait(900);
  }

  // 7. Кабинет руководителя (Приложение №2).
  await page.goto(`${BASE}/manager`, { waitUntil: 'networkidle2' });
  await waitAppReady(page);
  await wait(1200);
  await shoot(page, '10-manager-login', 'Приложение №2: вход руководителя');

  // Демо-вход и сам кабинет — лучший кадр, но он зависит от лимита попыток
  // (5 за 5 минут). Если лимит исчерпан, съёмка не должна падать: остаётся
  // экран входа, а в консоли — понятная строка.
  try {
    const toggled = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) =>
        /демо-код/i.test(b.textContent || ''),
      );
      if (btn) (btn as HTMLElement).click();
      return Boolean(btn);
    });
    await wait(500);
    const submitted = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /^\s*Войти\s*$/.test(b.textContent || ''));
      if (btn) (btn as HTMLElement).click();
      return Boolean(btn);
    });
    await wait(3200);
    const signedIn = await page.evaluate(() => /Инвайты/.test(document.querySelector('nav')?.textContent || ''));
    if (toggled && submitted && signedIn) {
      await shoot(page, '11-manager-panel', 'Приложение №2: инвайты, участники, чат, аудит');
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => /Участники/.test(b.textContent || ''));
        (btn as HTMLElement | undefined)?.click();
      });
      await wait(1400);
      await shoot(page, '12-manager-users', 'Приложение №2: участники и их показатели');
    } else {
      console.warn('демо-вход руководителя не удался (лимит попыток?) — кадры кабинета пропущены');
    }
  } catch (err) {
    console.warn('кадры кабинета №2 пропущены:', (err as Error).message);
  }

  await browser.close();

  console.log(`\nГотово: ${shots.length} экранов в ${OUT}/`);
  console.log(shots.map((s) => `- ${s.file}.png — ${s.title}`).join('\n'));
}

main().catch((err) => {
  console.error('Скриншоты не снялись:', err);
  process.exit(1);
});
