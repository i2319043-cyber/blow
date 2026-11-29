/**
 * Оффлайн-калибровка квантилей коридора q_p(I, T).  Этап 2, п.3.
 *
 * Запуск (dev-сервер должен быть поднят):
 *   npx tsx server/tools/calibrateQuantiles.ts
 *   npx tsx server/tools/calibrateQuantiles.ts --base http://127.0.0.1:3001 --min 300
 *
 * Что делает:
 *  1) забирает закрытые свечи по каждому инструменту (1m и 15s);
 *  2) нормирует фактические движения на горизонтах 30/60/300/900 с на
 *     модельную σ (σ минутных доходностей × √T);
 *  3) берёт медиану |z| — это и есть q_p, дающий попадаемость 50%;
 *  4) группирует по классу актива (FX / METAL / CRYPTO);
 *  5) проверяет попадаемость на исторических окнах и пишет
 *     server/calibration/quantiles.json.
 *
 * Ограничения: на демо-сиде (случайное блуждание) калибровка сходится
 * к гауссовым значениям — это ожидаемо и подтверждает корректность метода.
 * Для реальной калибровки нужна накопленная живая история (Kraken WS).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface CandleDto {
  time: number;
  close: number;
  closed?: boolean;
}

interface Args {
  base: string;
  min: number;
  out: string;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const get = (name: string, def: string): string => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
  };
  const here = dirname(fileURLToPath(import.meta.url));
  return {
    base: get('base', 'http://127.0.0.1:3001'),
    min: Number(get('min', '300')),
    out: get('out', join(here, '..', 'calibration', 'quantiles.json')),
  };
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function fetchCandles(base: string, symbol: string, tf: string): Promise<CandleDto[]> {
  const url = `${base}/api/v1/market/${encodeURIComponent(symbol)}/candles?tf=${tf}`;
  const data = await fetchJson<{ candles: CandleDto[] }>(url);
  return data.candles
    .filter((c) => c.closed !== false)
    .sort((a, b) => a.time - b.time);
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Нормированные |движения| на горизонте barsAhead баров. */
function normalizedMoves(bars: CandleDto[], barsAhead: number, maxGapSec: number): number[] {
  const closes = bars.map((b) => b.close).filter((c) => c > 0);
  if (closes.length < barsAhead + 30) return [];

  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const gap = bars[i].time - bars[i - 1].time;
    if (gap > maxGapSec) continue;
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (rets.length < 30) return [];
  const sigma = Math.sqrt(rets.reduce((a, r) => a + r * r, 0) / rets.length);
  if (!Number.isFinite(sigma) || sigma <= 0) return [];

  const out: number[] = [];
  for (let i = 0; i + barsAhead < closes.length; i++) {
    const span = bars[i + barsAhead].time - bars[i].time;
    if (span > maxGapSec * barsAhead) continue;
    const move = Math.log(closes[i + barsAhead] / closes[i]);
    if (!Number.isFinite(move)) continue;
    out.push(Math.abs(move) / (sigma * Math.sqrt(barsAhead)));
  }
  return out;
}

interface BucketSample {
  /** Нормированные |движения| по каждому инструменту отдельно (порядок сохраняется). */
  series: number[][];
  symbols: Set<string>;
}

/** Доля выборки на обучение; остаток — отложенный тест попадаемости. */
const TRAIN_SHARE = 0.6;

async function main() {
  const args = parseArgs();

  const instRes = await fetchJson<{
    instruments: Array<{ symbol: string; assetClass: string; label: string }>;
  }>(`${args.base}/api/v1/instruments`);
  const instruments = instRes.instruments;
  let feedMode = 'UNKNOWN';
  let providersLive = false;
  try {
    const prov = await fetchJson<{
      feedMode: string;
      providers: Array<{ transport: string; connected: boolean }>;
    }>(`${args.base}/api/v1/providers`);
    feedMode = prov.feedMode;
    // «Живая» выборка только если каждый WS-провайдер реально подключён:
    // в режиме LIVE_FREE без соединения сервер отдаёт демо-сид, и это не LIVE.
    providersLive =
      feedMode === 'LIVE_FREE' &&
      prov.providers.every((p) => p.transport !== 'WS' || p.connected);
  } catch {
    // эндпоинт провайдеров может отсутствовать в старой сборке — не критично
  }
  const quality = providersLive ? 'LIVE' : 'DEMO_ONLY';
  console.log(
    `Инструментов: ${instruments.length} · база ${args.base} · режим фида ${feedMode} · качество выборки ${quality}`,
  );

  // bucket → класс актива → выборка
  const buckets: Record<string, Map<string, BucketSample>> = {
    T30: new Map(),
    T60: new Map(),
    T300: new Map(),
    T900: new Map(),
  };

  const push = (bucket: string, assetClass: string, symbol: string, zs: number[]) => {
    if (zs.length === 0) return;
    const map = buckets[bucket];
    const cur = map.get(assetClass) ?? { series: [], symbols: new Set<string>() };
    cur.series.push(zs);
    cur.symbols.add(symbol);
    map.set(assetClass, cur);
  };

  for (const inst of instruments) {
    try {
      const bars15 = await fetchCandles(args.base, inst.symbol, '15s');
      const bars1m = await fetchCandles(args.base, inst.symbol, '1m');
      push('T30', inst.assetClass, inst.symbol, normalizedMoves(bars15, 2, 30));
      push('T60', inst.assetClass, inst.symbol, normalizedMoves(bars1m, 1, 300));
      push('T300', inst.assetClass, inst.symbol, normalizedMoves(bars1m, 5, 300));
      push('T900', inst.assetClass, inst.symbol, normalizedMoves(bars1m, 15, 300));
      console.log(
        `  ${inst.symbol.padEnd(9)} 15s=${bars15.length} 1m=${bars1m.length} (${inst.assetClass})`,
      );
    } catch (err) {
      console.warn(`  ${inst.symbol}: пропуск — ${(err as Error).message}`);
    }
  }

  const byAssetClass: Record<string, Record<string, { n: number; q: number }>> = {};
  const report: string[] = [];

  for (const [bucket, perClass] of Object.entries(buckets)) {
    for (const [assetClass, sample] of perClass.entries()) {
      const train: number[] = [];
      const test: number[] = [];
      for (const series of sample.series) {
        const cut = Math.floor(series.length * TRAIN_SHARE);
        train.push(...series.slice(0, cut));
        test.push(...series.slice(cut));
      }
      const sortedTrain = [...train].sort((a, b) => a - b);
      const q = quantile(sortedTrain, 0.5);
      const accepted = sortedTrain.length >= args.min;
      if (!accepted) {
        report.push(
          `${bucket} ${assetClass}: n=${sortedTrain.length} — мало данных (<${args.min}), в файл не пишем`,
        );
        continue;
      }
      // Попадаемость на отложенной выборке — независимая проверка цели 47–53%
      const hit = test.filter((z) => z <= q).length / Math.max(test.length, 1);
      const ci = 1.96 * Math.sqrt((hit * (1 - hit)) / Math.max(test.length, 1));
      const ok = Math.abs(hit - 0.5) <= 0.03;
      byAssetClass[assetClass] = byAssetClass[assetClass] ?? {};
      byAssetClass[assetClass][bucket] = {
        n: sortedTrain.length,
        q: Math.round(q * 10000) / 10000,
      };
      report.push(
        `${bucket} ${assetClass}: train=${sortedTrain.length}, test=${test.length} (${sample.symbols.size} инстр.) ` +
          `q=${q.toFixed(4)} · попадаемость на тесте ${(hit * 100).toFixed(1)}% ±${(ci * 100).toFixed(1)} п.п. ` +
          `${ok ? '✓ в цели 47–53%' : '⚠ вне цели'}`,
      );
    }
  }

  const table = {
    version: `calib-v1.${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
    generatedAt: new Date().toISOString(),
    source: `api:${args.base} · инструментов ${instruments.length} · gate ${args.min} наблюдений`,
    quality,
    byAssetClass,
  };

  console.log('\nРезультаты калибровки:');
  for (const line of report) console.log('  ' + line);

  if (Object.keys(byAssetClass).length === 0) {
    console.error('\nНедостаточно данных ни по одному классу — файл не записан.');
    process.exitCode = 1;
    return;
  }

  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, JSON.stringify(table, null, 2) + '\n', 'utf-8');
  console.log(`\nЗаписано: ${args.out}`);
  console.log(`Версия: ${table.version}`);
}

void main();
