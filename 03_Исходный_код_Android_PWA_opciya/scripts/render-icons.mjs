#!/usr/bin/env node
/**
 * Сборка PNG-иконок и картинок для сплэшей из SVG (v3.28).
 *
 * Почему скрипт, а не «положить готовые PNG»: иконки — это три SVG-исходника
 * (`public/icon.svg`, `icon-maskable.svg`, `icon-manager.svg`), а PNG нужны
 * в шести размерах. Руками такое поддерживать нельзя: при любой правке знака
 * половина размеров останется старой, и на телефоне будет «две разные иконки»
 * (лаунчер берёт 192, заставка — 512).
 *
 * Рендер через `@resvg/resvg-js`: prebuilt-бинарь, без системных зависимостей
 * (ImageMagick в контейнерах часто собран без SVG-делегата — проверено).
 *
 *   npm run icons           # пересобрать всё
 *   npm run icons -- --check  # только проверить, что PNG новее SVG (для CI)
 */
import { Resvg } from '@resvg/resvg-js';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PUBLIC = resolve(ROOT, 'public');
const RESOURCES = resolve(ROOT, 'resources');

/** Что из чего: источник → размеры (px) и имена файлов. */
const JOBS = [
  {
    source: 'public/icon.svg',
    outputs: [
      { file: 'public/icon-192.png', size: 192 },
      { file: 'public/icon-512.png', size: 512 },
      { file: 'public/apple-touch-icon.png', size: 180 },
      // Ресурсы для `npx @capacitor/assets generate` (Android/iOS-иконки)
      { file: 'resources/icon.png', size: 1024 },
    ],
  },
  {
    source: 'public/icon-maskable.svg',
    outputs: [
      { file: 'public/icon-maskable-192.png', size: 192 },
      { file: 'public/icon-maskable-512.png', size: 512 },
    ],
  },
  {
    source: 'public/icon-manager.svg',
    outputs: [
      { file: 'public/icon-manager-192.png', size: 192 },
      { file: 'public/icon-manager-512.png', size: 512 },
    ],
  },
];

/**
 * Сплэш для нативной оболочки: 2732×2732 — требование @capacitor/assets,
 * знак по центру на фоне приложения. В браузере используется своя заставка
 * (index.html + src/brand/Splash.tsx), а этот файл нужен APK.
 */
function splashSvg(inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2732 2732">
    <defs>
      <radialGradient id="bg" cx="50%" cy="38%" r="70%">
        <stop offset="0%" stop-color="#122546"/>
        <stop offset="55%" stop-color="#0A1428"/>
        <stop offset="100%" stop-color="#05080F"/>
      </radialGradient>
    </defs>
    <rect width="2732" height="2732" fill="url(#bg)"/>
    <g transform="translate(1150 1080) scale(6.75)">${inner}</g>
  </svg>`;
}

/** Внутренности знака без внешней плашки — для сплэша. */
function markBody(svg) {
  const start = svg.indexOf('<circle');
  const end = svg.lastIndexOf('</svg>');
  return svg.slice(start, end);
}

const checkOnly = process.argv.includes('--check');
const problems = [];

for (const job of JOBS) {
  const sourcePath = resolve(ROOT, job.source);
  if (!existsSync(sourcePath)) {
    problems.push(`нет исходника: ${job.source}`);
    continue;
  }
  const svg = readFileSync(sourcePath, 'utf8');
  const sourceMtime = statSync(sourcePath).mtimeMs;

  for (const output of job.outputs) {
    const target = resolve(ROOT, output.file);
    if (checkOnly) {
      if (!existsSync(target)) problems.push(`не собран: ${output.file}`);
      else if (statSync(target).mtimeMs < sourceMtime) problems.push(`старше исходника: ${output.file}`);
      continue;
    }
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: output.size },
      background: 'rgba(0,0,0,0)',
    });
    writeFileSync(target, resvg.render().asPng());
    console.log(`[icons] ${output.file} — ${output.size}×${output.size}`);
  }
}

// Сплэш-картинки для APK: клиентская и кабинетная (две разные заставки).
const splashJobs = [
  { file: 'resources/splash.png', source: 'public/icon.svg' },
  { file: 'resources/splash-manager.png', source: 'public/icon-manager.svg' },
];
for (const job of splashJobs) {
  const svg = readFileSync(resolve(ROOT, job.source), 'utf8');
  const target = resolve(ROOT, job.file);
  if (checkOnly) {
    if (!existsSync(target)) problems.push(`не собран: ${job.file}`);
    continue;
  }
  const resvg = new Resvg(splashSvg(markBody(svg)), { fitTo: { mode: 'width', value: 2732 } });
  writeFileSync(target, resvg.render().asPng());
  console.log(`[icons] ${job.file} — 2732×2732 (сплэш APK)`);
}

if (checkOnly && problems.length) {
  console.error('[icons] расхождения между SVG и PNG:');
  for (const problem of problems) console.error(`  • ${problem}`);
  console.error('Запустите: npm run icons');
  process.exit(1);
}
if (checkOnly) console.log('[icons] PNG соответствуют SVG');
