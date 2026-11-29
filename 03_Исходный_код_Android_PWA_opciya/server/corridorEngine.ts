import { v4 as uuidv4 } from 'uuid';
import { CorridorQuote } from '../src/types.js';
import { marketData } from './marketData.js';
import { resolveQuantile } from './quantiles.js';
import {
  LAMBDA_60M,
  corridorBounds,
  diurnalSeasonality,
  ewmaVariance,
  minHalfWidth,
  sigmaForHorizon,
} from './corridorMath.js';
import { corridorSlippageTolerance, quoteLockTtlMs } from './settlement.js';

const ALGO_VERSION = 'corridor-ewma-v1.1';

interface StoredQuote extends CorridorQuote {
  consumed: boolean;
}

/**
 * Короткий контур волатильности (ТЗ п.2.4.4):
 * для сроков 30 с и 1 мин используется 5-секундный контур, а если 5-секундных
 * баров ещё недостаточно (они строятся из тиков с момента старта) — 15-секундный.
 * Возвращает σ на горизонт durationSec с микроструктурным полом.
 */
export function shortHorizonSigma(
  bars: { time: number; close: number; closed: boolean }[],
  stepSec: number,
  durationSec: number,
  baseVol1m: number,
): number | null {
  const tail = bars.filter((b) => b.closed).slice(-Math.ceil(600 / stepSec)); // ~10 минут
  const minBars = Math.max(24, Math.ceil(120 / stepSec)); // ~2 минуты данных минимум
  if (tail.length < minBars) return null;

  const returns: number[] = [];
  for (let i = 1; i < tail.length; i++) {
    const prev = tail[i - 1];
    const curr = tail[i];
    if (curr.time - prev.time !== stepSec) continue;
    if (prev.close <= 0 || curr.close <= 0) continue;
    returns.push(Math.log(curr.close / prev.close));
  }
  if (returns.length < 12) return null;

  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  let varSum = 0;
  for (const r of returns) varSum += (r - mean) * (r - mean);
  const sigmaStep = Math.sqrt(varSum / (returns.length - 1));

  const sigmaT = sigmaStep * Math.sqrt(durationSec / stepSec);
  // Микроструктурный пол — как и для минутного контура
  const floor = baseVol1m * 0.45 * Math.sqrt(durationSec / 60);
  return Math.max(sigmaT, floor);
}

export class CorridorEngine {
  private quotes = new Map<string, StoredQuote>();
  private shockPausedUntil = new Map<string, number>();

  /**
   * Computes Corridor [L, U] per Sec. 2.4 of TZ v1.0:
   * 1) 1m log returns r_i = ln(P_i / P_{i-1})
   * 2) Deseasonalized EWMA variance v_i with ±5σ winsorization (half-life 60m)
   * 3) Blend v_now and v_long over horizon T with half-life H = 120m
   * 4) Empirical quantile q_p(I, T) calibrated around p = 50%
   * 5) Minimum-width check max(3*spread, 5*tick_size) & Quote Lock (TTL 3s / 1s for 30s)
   */
  public createQuote(symbol: string, durationSec: number): CorridorQuote {
    const inst = marketData.getInstrument(symbol);
    const tick = marketData.getLatestTick(symbol);
    const now = Date.now();
    // ТЗ п.2.4.7: Quote Lock TTL 3 с, для срока 30 с — 1 с (server/settlement.ts)
    const ttlMs = quoteLockTtlMs(durationSec);

    const makeUnavailable = (reason: string): CorridorQuote => ({
      quoteId: '',
      symbol,
      durationSec,
      p0: tick?.mid ?? inst?.basePrice ?? 0,
      lower: 0,
      upper: 0,
      halfWidthPips: 0,
      sigmaT: 0,
      qVal: 0.6745,
      qSource: 'GAUSS_DEFAULT',
      contour: null,
      algoVersion: ALGO_VERSION,
      createdAt: now,
      expiresAt: now,
      ttlMs,
      available: false,
      unavailableReason: reason,
    });

    if (!inst || !tick) {
      return makeUnavailable('Инструмент не найден или нет котировок');
    }
    if (tick.status === 'CLOSED') {
      return makeUnavailable('Рынок закрыт — расчёт коридора приостановлен');
    }
    if (tick.status === 'STALE') {
      return makeUnavailable('Котировки задерживаются — коридор временно отключён');
    }

    const pausedUntil = this.shockPausedUntil.get(symbol) || 0;
    if (now < pausedUntil) {
      return makeUnavailable('Защитная пауза 15 мин после резкого скачка > 5σ');
    }

    const bars = marketData.getClosedCandles1m(symbol);
    if (bars.length < 25) {
      return makeUnavailable('Недостаточно минутной истории для расчёта волатильности');
    }

    // Step 1 & 2: лог-доходности и десезонализация; ±5σ-винзоризация и EWMA —
    // в чистой функции `ewmaVariance` (server/corridorMath.ts), покрытой тестами.
    const returns: Array<{ r: number; s: number }> = [];
    let vProbe = inst.baseVol1m * inst.baseVol1m;

    for (let i = 1; i < bars.length; i++) {
      const prev = bars[i - 1];
      const curr = bars[i];
      // Skip weekend or >5m gaps
      if (curr.time - prev.time > 300 || prev.close <= 0 || curr.close <= 0) continue;
      const r = Math.log(curr.close / prev.close);
      const s = diurnalSeasonality(curr.time * 1000);
      const rAdj = r / s;
      const sigmaPrev = Math.sqrt(Math.max(vProbe, 1e-12));

      // Check 5σ shock on the very latest closed bar
      if (i === bars.length - 1 && Math.abs(rAdj) > 5 * sigmaPrev && Math.abs(r) > inst.baseVol1m * 5) {
        // Record shock only for extreme non-zero spikes
        this.shockPausedUntil.set(symbol, now + 15 * 60_000);
        return makeUnavailable('Зафиксирован выброс > 5σ — защитная пауза 15 мин');
      }

      const clipped = Math.max(-5 * sigmaPrev, Math.min(5 * sigmaPrev, rAdj));
      vProbe = LAMBDA_60M * vProbe + (1 - LAMBDA_60M) * clipped * clipped;
      returns.push({ r, s });
    }

    const { vEwma, vLongRaw } = ewmaVariance(returns, inst.baseVol1m * inst.baseVol1m);

    // Floor variance at realistic baseline microstructure floor (important on quiet Sunday Kraken bars)
    const minVar = Math.pow(inst.baseVol1m * 0.45, 2);
    const vNow = Math.max(vEwma, minVar);
    const vLong = Math.max(vLongRaw, minVar);

    // Step 3 & 4: смешивание на горизонте T + сезонная сумма будущих минут
    const tMin = durationSec / 60;
    let sigmaT = sigmaForHorizon(vNow, vLong, tMin, now);

    // Для сроков до 1 минуты учитываем короткий 15-секундный контур:
    // он ловит всплеск микроструктуры быстрее минутного EWMA. Берём максимум,
    // чтобы коридор никогда не становился уже, чем по минутной оценке
    // (нечестно узкий коридор занижал бы шансы пользователя).
    let contour: '5s' | '15s' | null = null;
    if (durationSec <= 60) {
      // Приоритет — 5-секундный контур (ТЗ п.2.4.4); 15-секундный — запасной,
      // пока 5-секундных баров недостаточно (они копятся с момента старта).
      const sigma5s = shortHorizonSigma(
        marketData.getCandles(symbol, '5s'),
        5,
        durationSec,
        inst.baseVol1m,
      );
      if (sigma5s !== null) {
        contour = '5s';
        if (sigma5s > sigmaT) sigmaT = sigma5s;
      } else {
        const sigma15s = shortHorizonSigma(
          marketData.getCandles(symbol, '15s'),
          15,
          durationSec,
          inst.baseVol1m,
        );
        if (sigma15s !== null) {
          contour = '15s';
          if (sigma15s > sigmaT) sigmaT = sigma15s;
        }
      }
    }

    // Step 5: эмпирический квантиль q_p(I, T) из оффлайн-калибровки.
    // Цель — попадаемость 50% (47–53%). Если калибровки нет или выборка мала,
    // используется гауссов fallback, и это видно в qSource (честно, без подгонки).
    const quantile = resolveQuantile(inst.assetClass, durationSec);
    const qVal = quantile.q;
    const h = qVal * sigmaT;

    const p0 = tick.mid;
    const halfWidthPrice = p0 * h;
    const minWidth = minHalfWidth(tick.spread, inst.tickSize);

    // Per Sec. 2.4: do NOT artificially widen corridor if narrower than min threshold
    if (halfWidthPrice < minWidth) {
      return makeUnavailable(
        `Коридор слишком узок относительно спреда (h < max(3·spread, 5·tick)) — выберите больший срок`,
      );
    }

    const { lower, upper } = corridorBounds({
      p0,
      sigmaT,
      q: qVal,
      tickSize: inst.tickSize,
      decimals: inst.decimals,
    });
    const halfWidthPips = Math.round(((upper - lower) / 2 / inst.pipSize) * 100) / 100;

    const quote: StoredQuote = {
      quoteId: uuidv4(),
      symbol,
      durationSec,
      p0,
      lower,
      upper,
      halfWidthPips,
      sigmaT: Math.round(sigmaT * 1000000) / 10000, // % with 4 decimals
      qVal,
      qSource: quantile.source,
      quantileVersion: quantile.version,
      contour,
      algoVersion: ALGO_VERSION,
      createdAt: now,
      expiresAt: now + ttlMs,
      ttlMs,
      available: true,
      consumed: false,
    };

    this.quotes.set(quote.quoteId, quote);
    this.gcOldQuotes();
    return quote;
  }

  /**
   * Validates and consumes a corridor quote lock at forecast confirmation.
   * Checks: existence, unused, TTL, and slippage <= 0.1 * halfWidth.
   */
  public consumeQuote(
    quoteId: string,
    symbol: string,
    durationSec: number,
  ): { ok: true; quote: CorridorQuote } | { ok: false; code: string; message: string } {
    const q = this.quotes.get(quoteId);
    const now = Date.now();
    if (!q || q.symbol !== symbol || q.durationSec !== durationSec) {
      return { ok: false, code: 'QUOTE_NOT_FOUND', message: 'Предложение коридора не найдено. Обновите границы.' };
    }
    if (q.consumed) {
      return { ok: false, code: 'QUOTE_USED', message: 'Котировка уже использована. Запросите новую.' };
    }
    if (now > q.expiresAt + 350) {
      return { ok: false, code: 'QUOTE_EXPIRED', message: 'Срок действия границ коридора истёк — обновите предложение.' };
    }
    const tick = marketData.getLatestTick(symbol);
    if (!tick) {
      return { ok: false, code: 'NO_FEED', message: 'Нет актуальной котировки.' };
    }
    const shift = Math.abs(tick.mid - q.p0);
    if (shift > corridorSlippageTolerance(q.lower, q.upper)) {
      return {
        ok: false,
        code: 'QUOTE_SLIPPAGE',
        message: 'Цена сместилась более чем на 0,1 полуширины коридора. Подтвердите обновлённые границы.',
      };
    }

    q.consumed = true;
    return { ok: true, quote: q };
  }

  private gcOldQuotes() {
    const cutoff = Date.now() - 30_000;
    for (const [id, q] of this.quotes.entries()) {
      if (q.createdAt < cutoff) this.quotes.delete(id);
    }
  }
}

export const corridorEngine = new CorridorEngine();
