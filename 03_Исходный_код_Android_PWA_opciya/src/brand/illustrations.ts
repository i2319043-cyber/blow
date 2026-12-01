/**
 * Рисунки пустых состояний (v3.31).
 *
 * Пустой экран — это тоже экран, и он не должен выглядеть как ошибка. Раньше на
 * месте «здесь пока ничего нет» стояла одна серая строка: пользователь не мог
 * отличить «данных ещё нет» от «сломалось». Теперь у каждого случая свой рисунок
 * и своя фраза.
 *
 * Рисунки — чистые строки SVG, а не JSX: тот же код, что рисует экран, можно
 * отрендерить в PNG скриптом `scripts/preview-illustrations.mjs` и глазами
 * проверить результат. Никаких внешних картинок и шрифтов: они не нужны ни в
 * офлайне, ни в APK.
 *
 * Идентификаторы градиентов обязаны быть уникальными на странице: React-обёртка
 * передаёт сюда `useId`, скрипт предпросмотра — индекс. Два одинаковых id ломают
 * отрисовку второго рисунка (браузер берёт первый).
 */

export type IllustrationVariant = 'signals' | 'history' | 'chats' | 'forecasts' | 'search' | 'offline';
export type IllustrationTone = 'client' | 'manager';

const TONES: Record<IllustrationTone, { from: string; to: string; glow: string }> = {
  // Те же пары, что у знаков и заставок (§38): клиент — небо → изумруд,
  // кабинет — индиго → золото. Рисунок не должен «выпадать» из палитры.
  client: { from: '#38BDF8', to: '#34D399', glow: '#0EA5E9' },
  manager: { from: '#818CF8', to: '#FBBF24', glow: '#6366F1' },
};

const SOFT = '#64748B';

interface Args {
  tone?: IllustrationTone;
  /** Уникальный префикс для id градиентов. */
  id: string;
}

/** Заголовок рисунка с градиентом и общей обвязкой. */
function wrap(id: string, tone: IllustrationTone, body: string): string {
  const t = TONES[tone];
  return [
    `<svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">`,
    `<defs>`,
    `<linearGradient id="${id}-g" x1="24" y1="96" x2="96" y2="24" gradientUnits="userSpaceOnUse">`,
    `<stop stop-color="${t.from}"/><stop offset="1" stop-color="${t.to}"/>`,
    `</linearGradient>`,
    `<radialGradient id="${id}-h" cx="60" cy="60" r="52" gradientUnits="userSpaceOnUse">`,
    `<stop stop-color="${t.glow}" stop-opacity="0.22"/><stop offset="1" stop-color="${t.glow}" stop-opacity="0"/>`,
    `</radialGradient>`,
    `</defs>`,
    `<circle cx="60" cy="60" r="52" fill="url(#${id}-h)"/>`,
    body,
    `</svg>`,
  ].join('');
}

const stroke = (id: string, width = 2.2, opacity = 1) =>
  `stroke="url(#${id}-g)" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"` +
  (opacity === 1 ? '' : ` stroke-opacity="${opacity}"`);

/** Радар с отметкой — «сигналов пока нет». */
function signals({ id, tone = 'client' }: Args): string {
  const t = TONES[tone];
  return wrap(
    id,
    tone,
    [
      // Три дуги — «развёртка» радара: дальняя еле видна, ближняя к центру ярче.
      `<circle cx="60" cy="62" r="46" stroke="${SOFT}" stroke-opacity="0.16" stroke-width="2" stroke-dasharray="3 8"/>`,
      `<path d="M22.41 48.32 A40 40 0 0 1 97.59 48.32" ${stroke(id, 2.2, 0.28)}/>`,
      `<path d="M29.93 51.06 A32 32 0 0 1 90.07 51.06" ${stroke(id, 2.2, 0.55)}/>`,
      `<path d="M37.45 53.79 A24 24 0 0 1 82.55 53.79" ${stroke(id, 2.4, 0.9)}/>`,
      `<path d="M60 62 L85 41" ${stroke(id, 2.6)}/>`,
      `<circle cx="85" cy="41" r="6" fill="${t.to}" fill-opacity="0.16"/>`,
      `<circle cx="85" cy="41" r="2.8" fill="${t.to}"/>`,
      `<circle cx="60" cy="62" r="3" ${stroke(id, 2.2, 0.7)}/>`,
    ].join(''),
  );
}

/** Стопка расчётных карточек — «прогнозов ещё нет». */
function history({ id, tone = 'client' }: Args): string {
  const t = TONES[tone];
  return wrap(
    id,
    tone,
    [
      `<rect x="26" y="26" width="56" height="58" rx="12" stroke="${SOFT}" stroke-opacity="0.22" stroke-width="2" transform="rotate(-8 26 26)"/>`,
      `<rect x="32" y="34" width="60" height="58" rx="12" fill="#0B1120" stroke="${SOFT}" stroke-opacity="0.3" stroke-width="2"/>`,
      `<path d="M44 50 L74 50" ${stroke(id, 2.4, 0.95)}/>`,
      `<path d="M44 62 L82 62" stroke="${SOFT}" stroke-opacity="0.35" stroke-width="2.2" stroke-linecap="round"/>`,
      `<path d="M44 74 L68 74" stroke="${SOFT}" stroke-opacity="0.22" stroke-width="2.2" stroke-linecap="round"/>`,
      `<circle cx="88" cy="82" r="17" fill="#0B1120"/>`,
      `<circle cx="88" cy="82" r="13.5" ${stroke(id, 2.4, 0.85)}/>`,
      `<path d="M82 82 L86.5 87 L94.5 77" ${stroke(id, 2.6)}/>`,
      `<circle cx="88" cy="82" r="2" fill="${t.to}"/>`,
    ].join(''),
  );
}

/** Два облака переписки — «сообщений нет». */
function chats({ id, tone = 'client' }: Args): string {
  const t = TONES[tone];
  return wrap(
    id,
    tone,
    [
      `<path d="M28 34 h44 a10 10 0 0 1 10 10 v18 a10 10 0 0 1 -10 10 h-26 l-12 10 v-10 h-6 a10 10 0 0 1 -10 -10 v-18 a10 10 0 0 1 10 -10 z" fill="#0B1120" ${stroke(id, 2.3, 0.9)}/>`,
      `<circle cx="46" cy="53" r="2.8" fill="${t.to}" fill-opacity="0.9"/>`,
      `<circle cx="58" cy="53" r="2.8" fill="${t.to}" fill-opacity="0.55"/>`,
      `<circle cx="70" cy="53" r="2.8" fill="${t.to}" fill-opacity="0.28"/>`,
      `<path d="M56 92 h34 a9 9 0 0 0 9 -9 v-14 a9 9 0 0 0 -9 -9 h-6" stroke="${SOFT}" stroke-opacity="0.3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
      `<path d="M56 92 l-9 8 v-8" stroke="${SOFT}" stroke-opacity="0.3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ].join(''),
  );
}

/** Кольцо опциона с часовой стрелкой — «активных прогнозов нет». */
function forecasts({ id, tone = 'client' }: Args): string {
  const t = TONES[tone];
  const tick = (x1: number, y1: number, x2: number, y2: number, o: number) =>
    `<path d="M${x1} ${y1} L${x2} ${y2}" ${stroke(id, 2, o)}/>`;
  return wrap(
    id,
    tone,
    [
      `<circle cx="60" cy="60" r="34" stroke="${t.to}" stroke-opacity="0.14" stroke-width="8"/>`,
      // Четыре риски — как на циферблате: срок прогноза всегда ограничен.
      tick(60, 20, 60, 26, 0.4),
      tick(100, 60, 94, 60, 0.4),
      tick(60, 100, 60, 94, 0.4),
      tick(20, 60, 26, 60, 0.4),
      `<circle cx="60" cy="60" r="34" ${stroke(id, 2.6, 0.95)}/>`,
      `<path d="M60 60 L60 34" ${stroke(id, 2.6)}/>`,
      `<path d="M60 60 L78 70" stroke="${SOFT}" stroke-opacity="0.45" stroke-width="2.4" stroke-linecap="round"/>`,
      `<circle cx="60" cy="60" r="3.2" fill="${t.to}"/>`,
    ].join(''),
  );
}

/** Лупа над списком — «по запросу никого не нашли». */
function search({ id, tone = 'client' }: Args): string {
  const t = TONES[tone];
  return wrap(
    id,
    tone,
    [
      `<circle cx="54" cy="54" r="26" ${stroke(id, 2.6, 0.95)}/>`,
      `<path d="M70 74 L88 92" ${stroke(id, 3.2)}/>`,
      `<path d="M44 46 L64 46" stroke="${SOFT}" stroke-opacity="0.4" stroke-width="2.2" stroke-linecap="round"/>`,
      `<path d="M44 56 L60 56" stroke="${SOFT}" stroke-opacity="0.26" stroke-width="2.2" stroke-linecap="round"/>`,
      `<path d="M44 66 L54 66" stroke="${SOFT}" stroke-opacity="0.16" stroke-width="2.2" stroke-linecap="round"/>`,
      `<circle cx="88" cy="92" r="5" fill="${t.to}" fill-opacity="0.18"/>`,
    ].join(''),
  );
}

/** Облако с перечёркнутой связью — «нет соединения с сервером». */
function offline({ id, tone = 'client' }: Args): string {
  const t = TONES[tone];
  return wrap(
    id,
    tone,
    [
      `<path d="M38 74 a13 13 0 0 1 2 -25.8 a18 18 0 0 1 33 -5.4 a14 14 0 0 1 9 29.1" fill="#0B1120" stroke="${SOFT}" stroke-opacity="0.4" stroke-width="2.2" stroke-linecap="round"/>`,
      `<path d="M32 92 L88 36" stroke="${t.from}" stroke-width="2.6" stroke-linecap="round"/>`,
      `<path d="M32 92 L88 36" stroke="${t.to}" stroke-width="2.6" stroke-linecap="round" stroke-opacity="0.55"/>`,
      `<path d="M52 88 h16" stroke="${SOFT}" stroke-opacity="0.2" stroke-width="2.2" stroke-linecap="round"/>`,
    ].join(''),
  );
}

const BUILDERS: Record<IllustrationVariant, (a: Args) => string> = {
  signals,
  history,
  chats,
  forecasts,
  search,
  offline,
};

export function illustrationSvg(variant: IllustrationVariant, args: Args): string {
  return BUILDERS[variant](args);
}

export const ILLUSTRATION_VARIANTS = Object.keys(BUILDERS) as IllustrationVariant[];

/**
 * Размер по умолчанию: 104 px — заметно, но не вытесняет текст с экрана
 * телефона (ширина 360 px, карточка ~330 px).
 */
export const ILLUSTRATION_SIZE = 104;
