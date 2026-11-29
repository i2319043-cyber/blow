/**
 * Квантили коридора q_p(I, T) — Этап 2, п.3.
 *
 * По ТЗ п.2.4 ширина коридора = q_p · σ_T, где q_p — эмпирический квантиль
 * распределения |доходность| на горизонте T. Целевая попадаемость — 50%
 * (допустимый коридор 47–53%), поэтому q_p — это медиана нормированного
 * |движения|, а не гауссовские 0.6745 «по умолчанию».
 *
 * Значения приходят из оффлайн-калибровки (server/tools/calibrateQuantiles.ts)
 * и лежат в server/calibration/quantiles.json. Если файла нет, выборка мала
 * или значение выглядит выбросом — используется гауссов fallback, и это
 * честно видно в поле source у цитаты коридора.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type AssetClass = 'FX' | 'METAL' | 'CRYPTO' | string;

export interface QuantileEntry {
  n: number;
  q: number;
}

export interface QuantileTable {
  version: string;
  generatedAt: string;
  source: string;
  /**
   * Качество выборки: LIVE — накопленная живая история (Kraken WS),
   * DEMO_ONLY — синтетический демо-поток (годится только для проверки конвейера).
   */
  quality?: 'LIVE' | 'DEMO_ONLY';
  /** bucket → квантиль; bucket = 'T30'|'T60'|'T300'|'T900' */
  byAssetClass: Record<string, Record<string, QuantileEntry>>;
}

const HORIZON_BUCKETS: Array<{ key: string; maxSec: number }> = [
  { key: 'T30', maxSec: 30 },
  { key: 'T60', maxSec: 60 },
  { key: 'T300', maxSec: 300 },
  { key: 'T900', maxSec: 900 },
];

/** Гауссовы значения по умолчанию: медиана |Z| для двустороннего интервала 50% */
const GAUSS_DEFAULT: Record<string, number> = {
  T30: 0.69,
  T60: 0.69,
  T300: 0.6745,
  T900: 0.665,
};

const MIN_SAMPLE = 300;
const SANE_RANGE: [number, number] = [0.35, 1.4];

const HERE = dirname(fileURLToPath(import.meta.url));
const CALIBRATION_PATH = join(HERE, 'calibration', 'quantiles.json');

let cached: { mtimeMs: number; table: QuantileTable | null } | null = null;

export function horizonBucket(durationSec: number): string {
  for (const b of HORIZON_BUCKETS) {
    if (durationSec <= b.maxSec) return b.key;
  }
  return 'T900';
}

/** Читает таблицу калибровки с диска (кэш по mtime, файл может отсутствовать). */
export function loadQuantileTable(): QuantileTable | null {
  if (!existsSync(CALIBRATION_PATH)) return null;
  try {
    const stat = readFileSync(CALIBRATION_PATH);
    const table = JSON.parse(stat.toString('utf-8')) as QuantileTable;
    if (!table || typeof table !== 'object' || !table.byAssetClass) return null;
    return table;
  } catch {
    return null;
  }
}

export interface ResolvedQuantile {
  q: number;
  source: 'CALIBRATED' | 'GAUSS_DEFAULT';
  n: number;
  version: string;
}

/**
 * Возвращает квантиль для класса актива и горизонта.
 * Калиброванное значение принимается только при достаточной выборке
 * и попадании в разумный диапазон — иначе гауссов fallback.
 */
export function resolveQuantile(
  assetClass: AssetClass,
  durationSec: number,
  table: QuantileTable | null = loadQuantileTable(),
): ResolvedQuantile {
  const bucket = horizonBucket(durationSec);
  const fallback = GAUSS_DEFAULT[bucket] ?? 0.6745;
  if (!table) {
    return { q: fallback, source: 'GAUSS_DEFAULT', n: 0, version: 'gauss' };
  }
  const qualityOk =
    table.quality !== 'DEMO_ONLY' || process.env.CORRIDOR_ALLOW_DEMO_CALIBRATION === '1';
  const entry = table.byAssetClass?.[assetClass]?.[bucket];
  if (
    qualityOk &&
    entry &&
    Number.isFinite(entry.q) &&
    entry.n >= MIN_SAMPLE &&
    entry.q >= SANE_RANGE[0] &&
    entry.q <= SANE_RANGE[1]
  ) {
    return { q: entry.q, source: 'CALIBRATED', n: entry.n, version: table.version };
  }
  return { q: fallback, source: 'GAUSS_DEFAULT', n: entry?.n ?? 0, version: table.version };
}

/** Сброс кэша — нужен тестам и CLI после перегенерации файла. */
export function resetQuantileCache() {
  cached = null;
}

export function calibrationPath(): string {
  return CALIBRATION_PATH;
}
