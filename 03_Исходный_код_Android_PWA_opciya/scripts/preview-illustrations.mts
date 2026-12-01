/**
 * Предпросмотр рисунков пустых состояний (v3.31).
 *
 * Рисунки — строки SVG в `src/brand/illustrations.ts`. Чтобы не проверять их
 * «на глаз в приложении» (и не гадать, почему на телефоне читается хуже), этот
 * скрипт рендерит все варианты в две полосы PNG: клиентскую и кабинетную.
 *
 *   npm run illustrations:preview
 *   → .preview/illustrations-client.png, .preview/illustrations-manager.png
 *
 * Каталог `.preview/` — рабочий, в git не попадает.
 */
import { Resvg } from '@resvg/resvg-js';
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  ILLUSTRATION_VARIANTS,
  illustrationSvg,
  type IllustrationTone,
} from '../src/brand/illustrations';

const OUT = '.preview';
const CELL = 140;
const BG = '#0B1120';

mkdirSync(OUT, { recursive: true });

for (const tone of ['client', 'manager'] as IllustrationTone[]) {
  const width = ILLUSTRATION_VARIANTS.length * CELL;
  const parts = ILLUSTRATION_VARIANTS.map((variant, i) => {
    // Внешний <svg> каждой картинки превращаем во вложенный: так все варианты
    // живут в одной полосе и сравниваются в одинаковых условиях.
    return illustrationSvg(variant, { id: `p${tone}${i}`, tone }).replace(
      '<svg ',
      `<svg x="${i * CELL + 10}" y="10" width="120" height="120" `,
    );
  }).join('');

  const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="140" viewBox="0 0 ${width} 140"><rect width="100%" height="100%" fill="${BG}"/>${parts}</svg>`;
  const png = new Resvg(sheet, { background: BG }).render().asPng();
  const file = `${OUT}/illustrations-${tone}.png`;
  writeFileSync(file, png);
  console.log(`${file} — ${ILLUSTRATION_VARIANTS.join(', ')}`);
}
