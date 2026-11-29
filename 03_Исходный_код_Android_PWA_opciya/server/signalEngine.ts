import EventEmitter from 'node:events';
import { v4 as uuidv4 } from 'uuid';
import {
  Candle,
  DEFAULT_PAYOUT_K,
  Direction,
  MarketSignal,
  SignalStats,
} from '../src/types.js';
import { INSTRUMENTS, marketData } from './marketData.js';
import { store } from './store.js';

const STRATEGY_VERSION = 'v1.0';
const MIN_SAMPLE_FOR_STATS = 50;

function calcEMA(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRSI(values: number[], period = 14): number[] {
  const out: number[] = new Array(values.length).fill(50);
  if (values.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function calcBollinger(values: number[], period = 20, mult = 2) {
  const upper: number[] = [];
  const middle: number[] = [];
  const lower: number[] = [];
  const width: number[] = [];
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      upper.push(values[i]);
      middle.push(values[i]);
      lower.push(values[i]);
      width.push(0);
      continue;
    }
    const slice = values.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
    const sd = Math.sqrt(variance);
    upper.push(mean + mult * sd);
    middle.push(mean);
    lower.push(mean - mult * sd);
    width.push(mean > 0 ? (2 * mult * sd) / mean : 0);
  }
  return { upper, middle, lower, width };
}

function calcATR(candles: Candle[], period = 14): number[] {
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      trs.push(c.high - c.low);
    } else {
      const prevClose = candles[i - 1].close;
      trs.push(
        Math.max(
          c.high - c.low,
          Math.abs(c.high - prevClose),
          Math.abs(c.low - prevClose),
        ),
      );
    }
  }
  return calcEMA(trs, period);
}

/**
 * 95% Wilson Score Confidence Interval (z = 1.96) per Section 5.3 of TZ v1.0.
 */
export function wilsonCI95(wins: number, n: number): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 0 };
  const z = 1.96;
  const p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return {
    low: Math.max(0, Math.round((center - half) * 1000) / 10),
    high: Math.min(100, Math.round((center + half) * 1000) / 10),
  };
}

export class SignalEngine extends EventEmitter {
  private lastCooldown = new Map<string, number>();
  private bootstrapped = false;

  private settleTimer: NodeJS.Timeout | null = null;

  public start() {
    marketData.on('historyBootstrapped', () => {
      this.bootstrapHistoricalSignals();
    });

    marketData.on(
      'candleClosed',
      ({ symbol, timeframe, candle }: { symbol: string; timeframe: string; candle?: Candle }) => {
        if (timeframe !== '1m') return;
        this.evaluateClosedCandles(symbol);
        if (candle) this.evaluateHigherTimeframes(symbol, candle.time);
      },
    );

    // Grade expired pending signals every 2 seconds
    if (!this.settleTimer) {
      this.settleTimer = setInterval(() => {
        this.settlePendingSignals();
      }, 2000);
    }

    // Fallback bootstrap if history event already fired
    setTimeout(() => {
      if (!this.bootstrapped) this.bootstrapHistoricalSignals();
    }, 1800);
  }

  /** Остановка фонового расчёта сигналов (graceful shutdown). */
  public stop() {
    if (this.settleTimer) {
      clearInterval(this.settleTimer);
      this.settleTimer = null;
    }
    marketData.removeAllListeners('historyBootstrapped');
    marketData.removeAllListeners('candleClosed');
  }

  /**
   * Evaluates v1 indicator rules across real loaded historical 1m closed candles
   * so the feed immediately shows authentic historical evaluations & honest stats.
   */
  private bootstrapHistoricalSignals() {
    if (this.bootstrapped) return;
    this.bootstrapped = true;

    const existing = store.getSignals();
    if (existing.length >= 12) {
      this.refreshAllStats();
      return;
    }

    const generated: MarketSignal[] = [];
    const now = Date.now();

    for (const inst of INSTRUMENTS) {
      const bars = marketData.getClosedCandles1m(inst.symbol);
      if (bars.length < 60) continue;

      const closes = bars.map((b) => b.close);
      const ema9 = calcEMA(closes, 9);
      const ema21 = calcEMA(closes, 21);
      const rsi14 = calcRSI(closes, 14);
      const bb = calcBollinger(closes, 20, 2);
      const atr14 = calcATR(bars, 14);

      let lastIdx = -10;

      for (let i = 30; i < bars.length; i++) {
        if (i - lastIdx < 5) continue;
        const det = this.detectRuleAt(bars, closes, ema9, ema21, rsi14, bb, atr14, i, inst.decimals);
        if (!det) continue;

        lastIdx = i;
        const barTimeMs = bars[i].time * 1000;
        const durationSec = det.durationSec;
        const expiresAt = barTimeMs + durationSec * 1000;
        // Горизонт оценки = реальный срок стратегии (1m-бары), а не фиксированные 5 баров
        const horizonBars = Math.max(1, Math.round(durationSec / 60));
        const lookaheadIdx = i + horizonBars;

        let outcome: MarketSignal['outcome'] = 'PENDING';
        let pEnd: number | null = null;
        if (lookaheadIdx < bars.length && expiresAt < now) {
          pEnd = bars[lookaheadIdx].close;
          outcome = this.gradeOutcome(det.direction, bars[i].close, pEnd, det.lowerBound, det.upperBound);
        }

        generated.push({
          id: uuidv4(),
          strategyCode: det.strategyCode,
          strategyName: det.strategyName,
          strategyVersion: STRATEGY_VERSION,
          symbol: inst.symbol,
          direction: det.direction,
          durationSec,
          timeframe: '1m',
          entryPrice: bars[i].close,
          lowerBound: det.lowerBound,
          upperBound: det.upperBound,
          reasonText: det.reasonText,
          indicators: det.indicators,
          publishedAt: barTimeMs,
          ttlUntil: barTimeMs + Math.min(60_000, durationSec * 250),
          expiresAt,
          outcome,
          pEnd,
          stats: this.emptyStats(det.strategyCode, inst.symbol, durationSec),
        });
      }
    }

    // Историческая оценка стратегий на старших таймфреймах (5m, 15m)
    for (const inst of INSTRUMENTS) {
      for (const cfg of SignalEngine.HTF) {
        const htfBars = marketData.getCandles(inst.symbol, cfg.tf).filter((b) => b.closed);
        if (htfBars.length < 40) continue;

        const closes = htfBars.map((b) => b.close);
        const ema9 = calcEMA(closes, 9);
        const ema21 = calcEMA(closes, 21);
        const rsi14 = calcRSI(closes, 14);
        const bb = calcBollinger(closes, 20, 2);
        const atr14 = calcATR(htfBars, 14);

        let lastIdx = -10;
        const tfSec = cfg.minutes * 60;
        const horizonBars = Math.max(1, Math.round(cfg.durationSec / tfSec));

        for (let i = 32; i < htfBars.length; i++) {
          if (i - lastIdx < 4) continue;
          const det = this.detectRuleAt(
            htfBars,
            closes,
            ema9,
            ema21,
            rsi14,
            bb,
            atr14,
            i,
            inst.decimals,
            cfg.durationSec,
          );
          if (!det) continue;
          lastIdx = i;

          const barTimeMs = htfBars[i].time * 1000;
          const expiresAt = barTimeMs + det.durationSec * 1000;
          const lookaheadIdx = i + horizonBars;

          let outcome: MarketSignal['outcome'] = 'PENDING';
          let pEnd: number | null = null;
          if (lookaheadIdx < htfBars.length && expiresAt < now) {
            pEnd = htfBars[lookaheadIdx].close;
            outcome = this.gradeOutcome(
              det.direction,
              htfBars[i].close,
              pEnd,
              det.lowerBound,
              det.upperBound,
            );
          }

          generated.push({
            id: uuidv4(),
            strategyCode: det.strategyCode,
            strategyName: det.strategyName,
            strategyVersion: STRATEGY_VERSION,
            symbol: inst.symbol,
            direction: det.direction,
            durationSec: det.durationSec,
            timeframe: cfg.tf,
            entryPrice: htfBars[i].close,
            lowerBound: det.lowerBound,
            upperBound: det.upperBound,
            reasonText: `${det.reasonText} (${cfg.tf})`,
            indicators: det.indicators,
            publishedAt: barTimeMs,
            ttlUntil: barTimeMs + Math.min(60_000, det.durationSec * 250),
            expiresAt,
            outcome,
            pEnd,
            stats: this.emptyStats(det.strategyCode, inst.symbol, det.durationSec),
          });
        }
      }
    }

    generated.sort((a, b) => b.publishedAt - a.publishedAt);
    store.setSignals(generated);
    this.refreshAllStats();
    console.log(`[signals] Bootstrapped ${generated.length} closed-candle signals from market history`);
  }

  private evaluateClosedCandles(symbol: string) {
    const inst = marketData.getInstrument(symbol);
    const tick = marketData.getLatestTick(symbol);
    if (!inst || !tick || tick.status !== 'ONLINE') return;

    const bars = marketData.getClosedCandles1m(symbol);
    if (bars.length < 35) return;

    const closes = bars.map((b) => b.close);
    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);
    const rsi14 = calcRSI(closes, 14);
    const bb = calcBollinger(closes, 20, 2);
    const atr14 = calcATR(bars, 14);

    const i = bars.length - 1;
    const det = this.detectRuleAt(bars, closes, ema9, ema21, rsi14, bb, atr14, i, inst.decimals);
    if (!det) return;

    const now = Date.now();
    const cooldownKey = `${symbol}:${det.durationSec}`;
    const lastPub = this.lastCooldown.get(cooldownKey) || 0;
    if (now - lastPub < det.durationSec * 1000) return;

    this.lastCooldown.set(cooldownKey, now);

    const sig: MarketSignal = {
      id: uuidv4(),
      strategyCode: det.strategyCode,
      strategyName: det.strategyName,
      strategyVersion: STRATEGY_VERSION,
      symbol,
      direction: det.direction,
      durationSec: det.durationSec,
      timeframe: '1m',
      entryPrice: bars[i].close,
      lowerBound: det.lowerBound,
      upperBound: det.upperBound,
      reasonText: det.reasonText,
      indicators: det.indicators,
      publishedAt: now,
      ttlUntil: now + Math.min(60_000, det.durationSec * 250),
      expiresAt: now + det.durationSec * 1000,
      outcome: 'PENDING',
      pEnd: null,
      stats: this.computeStatsFor(det.strategyCode, symbol, det.durationSec),
    };

    store.addSignal(sig);
    this.emit('signalNew', sig);
  }

  /** Старшие таймфреймы: те же правила на закрытых свечах 5m и 15m */
  private static readonly HTF: { tf: '5m' | '15m'; minutes: number; durationSec: number }[] = [
    { tf: '5m', minutes: 5, durationSec: 1800 },
    { tf: '15m', minutes: 15, durationSec: 3600 },
  ];

  private evaluateHigherTimeframes(symbol: string, lastClosed1mTime: number) {
    const inst = marketData.getInstrument(symbol);
    const tick = marketData.getLatestTick(symbol);
    if (!inst || !tick || tick.status !== 'ONLINE') return;

    for (const cfg of SignalEngine.HTF) {
      // Оцениваем только в момент, когда закрылся 1m-бар на границе старшего бакета
      if ((lastClosed1mTime + 60) % (cfg.minutes * 60) !== 0) continue;

      const bars = marketData.getCandles(symbol, cfg.tf).filter((b) => b.closed);
      if (bars.length < 35) continue;

      const closes = bars.map((b) => b.close);
      const ema9 = calcEMA(closes, 9);
      const ema21 = calcEMA(closes, 21);
      const rsi14 = calcRSI(closes, 14);
      const bb = calcBollinger(closes, 20, 2);
      const atr14 = calcATR(bars, 14);

      const i = bars.length - 1;
      const det = this.detectRuleAt(
        bars,
        closes,
        ema9,
        ema21,
        rsi14,
        bb,
        atr14,
        i,
        inst.decimals,
        cfg.durationSec,
      );
      if (!det) continue;

      const now = Date.now();
      const cooldownKey = `${symbol}:${cfg.tf}:${det.durationSec}`;
      const lastPub = this.lastCooldown.get(cooldownKey) || 0;
      if (now - lastPub < det.durationSec * 1000) continue;
      this.lastCooldown.set(cooldownKey, now);

      const sig: MarketSignal = {
        id: uuidv4(),
        strategyCode: det.strategyCode,
        strategyName: det.strategyName,
        strategyVersion: STRATEGY_VERSION,
        symbol,
        direction: det.direction,
        durationSec: det.durationSec,
        timeframe: cfg.tf,
        entryPrice: bars[i].close,
        lowerBound: det.lowerBound,
        upperBound: det.upperBound,
        reasonText: `${det.reasonText} (${cfg.tf})`,
        indicators: det.indicators,
        publishedAt: now,
        ttlUntil: now + Math.min(60_000, det.durationSec * 250),
        expiresAt: now + det.durationSec * 1000,
        outcome: 'PENDING',
        pEnd: null,
        stats: this.computeStatsFor(det.strategyCode, symbol, det.durationSec),
      };

      store.addSignal(sig);
      this.emit('signalNew', sig);
    }
  }

  private detectRuleAt(
    bars: Candle[],
    closes: number[],
    ema9: number[],
    ema21: number[],
    rsi14: number[],
    bb: { upper: number[]; middle: number[]; lower: number[]; width: number[] },
    atr14: number[],
    i: number,
    decimals: number,
    horizonSec?: number,
  ): {
    strategyCode: MarketSignal['strategyCode'];
    strategyName: string;
    direction: Direction;
    durationSec: number;
    lowerBound: number | null;
    upperBound: number | null;
    reasonText: string;
    indicators: Record<string, number>;
  } | null {
    const f = Math.pow(10, decimals);
    const r = (v: number) => Math.round(v * f) / f;

    // 1. Trend Up: EMA 9 crosses EMA 21 upwards, RSI(14) in [50, 70]
    if (ema9[i - 1] <= ema21[i - 1] && ema9[i] > ema21[i] && rsi14[i] >= 50 && rsi14[i] <= 70) {
      return {
        strategyCode: 'TREND_UP_V1',
        strategyName: 'Тренд вверх (EMA + RSI)',
        direction: 'HIGHER',
        durationSec: horizonSec ?? 300,
        lowerBound: null,
        upperBound: null,
        reasonText: `Пересечение EMA(9) вверх над EMA(21) на закрытой свече, RSI(14) = ${rsi14[i].toFixed(1)}`,
        indicators: { ema9: r(ema9[i]), ema21: r(ema21[i]), rsi14: Number(rsi14[i].toFixed(1)) },
      };
    }

    // 2. Trend Down: EMA 9 crosses EMA 21 downwards, RSI(14) in [30, 50]
    if (ema9[i - 1] >= ema21[i - 1] && ema9[i] < ema21[i] && rsi14[i] >= 30 && rsi14[i] <= 50) {
      return {
        strategyCode: 'TREND_DOWN_V1',
        strategyName: 'Тренд вниз (EMA + RSI)',
        direction: 'LOWER',
        durationSec: horizonSec ?? 300,
        lowerBound: null,
        upperBound: null,
        reasonText: `Пересечение EMA(9) вниз под EMA(21) на закрытой свече, RSI(14) = ${rsi14[i].toFixed(1)}`,
        indicators: { ema9: r(ema9[i]), ema21: r(ema21[i]), rsi14: Number(rsi14[i].toFixed(1)) },
      };
    }

    // 3. Mean Reversion: previous close outside BB(20,2), current returns inside
    if (closes[i - 1] < bb.lower[i - 1] && closes[i] >= bb.lower[i] && rsi14[i] < 38) {
      return {
        strategyCode: 'MEAN_REV_V1',
        strategyName: 'Возврат к среднему (BB + RSI)',
        direction: 'HIGHER',
        durationSec: horizonSec ?? 300,
        lowerBound: null,
        upperBound: null,
        reasonText: `Возврат цены внутрь нижней полосы Боллинджера (20, 2), RSI(14) = ${rsi14[i].toFixed(1)}`,
        indicators: { bbLower: r(bb.lower[i]), rsi14: Number(rsi14[i].toFixed(1)) },
      };
    }
    if (closes[i - 1] > bb.upper[i - 1] && closes[i] <= bb.upper[i] && rsi14[i] > 62) {
      return {
        strategyCode: 'MEAN_REV_V1',
        strategyName: 'Возврат к среднему (BB + RSI)',
        direction: 'LOWER',
        durationSec: horizonSec ?? 300,
        lowerBound: null,
        upperBound: null,
        reasonText: `Возврат цены внутрь верхней полосы Боллинджера (20, 2), RSI(14) = ${rsi14[i].toFixed(1)}`,
        indicators: { bbUpper: r(bb.upper[i]), rsi14: Number(rsi14[i].toFixed(1)) },
      };
    }

    // 4. Corridor / Flat: low BB width & low ATR relative to recent 40 bars + flat EMAs
    if (i >= 45) {
      const recentWidths = bb.width.slice(i - 40, i).sort((a, b) => a - b);
      const q25Width = recentWidths[Math.floor(recentWidths.length * 0.25)];
      const emaSpread = Math.abs(ema9[i] - ema21[i]);
      if (bb.width[i] > 0 && bb.width[i] <= q25Width && atr14[i] > 0 && emaSpread < 0.3 * atr14[i]) {
        const half = Math.max(atr14[i] * 1.15, closes[i] * 0.00025);
        return {
          strategyCode: 'RANGE_FLAT_V1',
          strategyName: 'Коридор / Флэт (BB Width + ATR)',
          direction: 'CORRIDOR',
          durationSec: horizonSec ?? 900,
          lowerBound: r(closes[i] - half),
          upperBound: r(closes[i] + half),
          reasonText: `Низкая волатильность (BB Width ≤ 25-го перцентиля) и горизонтальные EMA(9/21)`,
          indicators: { atr14: r(atr14[i]), rsi14: Number(rsi14[i].toFixed(1)) },
        };
      }
    }

    return null;
  }

  private gradeOutcome(
    direction: Direction,
    entryPrice: number,
    pEnd: number,
    lower: number | null,
    upper: number | null,
  ): 'WON' | 'LOST' | 'REFUNDED' {
    if (direction === 'HIGHER') {
      if (pEnd > entryPrice) return 'WON';
      if (pEnd === entryPrice) return 'REFUNDED';
      return 'LOST';
    }
    if (direction === 'LOWER') {
      if (pEnd < entryPrice) return 'WON';
      if (pEnd === entryPrice) return 'REFUNDED';
      return 'LOST';
    }
    if (lower !== null && upper !== null && pEnd >= lower && pEnd <= upper) {
      return 'WON';
    }
    return 'LOST';
  }

  private settlePendingSignals() {
    const now = Date.now();
    const list = store.getSignals();
    let changed = false;
    for (const sig of list) {
      if (sig.outcome !== 'PENDING') continue;
      if (now < sig.expiresAt) continue;
      const tick = marketData.getLatestTick(sig.symbol);
      // Исход фиксируем только по первому тику, время которого наступило после экспирации
      if (!tick || tick.ts < sig.expiresAt) continue;
      sig.pEnd = tick.mid;
      sig.outcome = this.gradeOutcome(
        sig.direction,
        sig.entryPrice,
        tick.mid,
        sig.lowerBound,
        sig.upperBound,
      );
      changed = true;
    }
    if (changed) {
      this.refreshAllStats();
      store.persistNow();
      this.emit('signalsUpdated');
    }
  }

  private emptyStats(strategyCode: string, symbol: string, durationSec: number): SignalStats {
    return {
      strategyCode,
      strategyVersion: STRATEGY_VERSION,
      symbol,
      durationSec,
      total: 0,
      wins: 0,
      losses: 0,
      refunds: 0,
      enoughData: false,
      minSampleRequired: MIN_SAMPLE_FOR_STATS,
      winRatePct: null,
      wilsonLowPct: null,
      wilsonHighPct: null,
      breakevenPct: Math.round((1 / (1 + DEFAULT_PAYOUT_K)) * 1000) / 10,
      periodLabel: 'Текущая версия v1.0',
    };
  }

  public computeStatsFor(strategyCode: string, symbol: string, durationSec: number): SignalStats {
    const windowSignals = store.getSignals().filter(
      (s) =>
        s.strategyCode === strategyCode &&
        s.strategyVersion === STRATEGY_VERSION &&
        s.outcome !== 'PENDING' &&
        s.outcome !== 'VOIDED',
    );
    const count = (list: MarketSignal[], outcome: MarketSignal['outcome']) =>
      list.filter((s) => s.outcome === outcome).length;

    // Срез по паре: окно ленты + агрегаты по вытесненным записям
    const symWindow = windowSignals.filter(
      (s) => s.symbol === symbol && s.durationSec === durationSec,
    );
    const evSym = store.getEvictedForSymbol(strategyCode, symbol, durationSec);
    const symWins = evSym.wins + count(symWindow, 'WON');
    const symLosses = evSym.losses + count(symWindow, 'LOST');
    const symRefunds = evSym.refunds + count(symWindow, 'REFUNDED');

    // Стратегический срез (все пары): окно + агрегаты
    const evAll = store.getEvictedForStrategy(strategyCode);
    const allWins = evAll.wins + count(windowSignals, 'WON');
    const allLosses = evAll.losses + count(windowSignals, 'LOST');
    const allRefunds = evAll.refunds + count(windowSignals, 'REFUNDED');

    // Честная выборка: статистика по паре, если накоплено достаточно исходов
    const useSymbol = symWins + symLosses >= MIN_SAMPLE_FOR_STATS;
    const wins = useSymbol ? symWins : allWins;
    const losses = useSymbol ? symLosses : allLosses;
    const refunds = useSymbol ? symRefunds : allRefunds;

    const decided = wins + losses;
    const enoughData = decided >= MIN_SAMPLE_FOR_STATS;
    const ci = enoughData ? wilsonCI95(wins, decided) : null;

    return {
      strategyCode,
      strategyVersion: STRATEGY_VERSION,
      symbol,
      durationSec,
      total: decided,
      wins,
      losses,
      refunds,
      enoughData,
      minSampleRequired: MIN_SAMPLE_FOR_STATS,
      winRatePct: enoughData ? Math.round((wins / decided) * 1000) / 10 : null,
      wilsonLowPct: ci ? ci.low : null,
      wilsonHighPct: ci ? ci.high : null,
      breakevenPct: Math.round((1 / (1 + DEFAULT_PAYOUT_K)) * 1000) / 10,
      periodLabel: useSymbol ? `${symbol} · ${STRATEGY_VERSION}` : `Все пары · ${STRATEGY_VERSION}`,
    };
  }

  private refreshAllStats() {
    const list = store.getSignals();
    for (const sig of list) {
      sig.stats = this.computeStatsFor(sig.strategyCode, sig.symbol, sig.durationSec);
    }
  }
}

export const signalEngine = new SignalEngine();
