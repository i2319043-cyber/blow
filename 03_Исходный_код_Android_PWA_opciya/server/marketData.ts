import EventEmitter from 'node:events';
import WebSocket from 'ws';
import {
  Candle,
  DEFAULT_PAYOUT_K,
  FeedMode,
  InstrumentConfig,
  InstrumentFeedStatus,
  MarketTick,
} from '../src/types.js';
import { getMarketSession, isMarketOpen } from './marketHours.js';
import {
  cadenceForSymbol,
  getProviderForSymbol,
  PROVIDERS,
  RefreshCadence,
} from './providers.js';

/**
 * Контроль «свежести» живого фида.
 * Если последний тик старше TICK_STALE_AFTER_MS — инструмент помечается STALE
 * (прогнозы по нему не открываются, а незавершённые корректно отменяются).
 * Если живой фид молчит дольше AUTO_FALLBACK_AFTER_MS — сервер сам переходит
 * на демо-поток (DEMO_SIM), чтобы тренажёр оставался работоспособным.
 */
// ТЗ п.4: потоковый фид с задержкой > 2 с блокирует прогнозы.
// Для DEMO_SIM порог не применяется (там тик каждую секунду), для REST-источников
// действует отдельный, более мягкий порог ниже.
export const TICK_STALE_AFTER_MS = 2_000;
export const AUTO_FALLBACK_AFTER_MS = 20_000;
/** Для инструментов без потока (ECB/GoldAPI, опрос раз в 20 с) порог задержки выше */
export const TICK_REST_STALE_AFTER_MS = 55_000;
/**
 * Spike Filter: одиночный выброс цены больше SPIKE_SIGMA сигм 1-секундной
 * волатильности не публикуется, пока его не подтвердит следующий тик.
 */
export const SPIKE_SIGMA = 10;

export const INSTRUMENTS: InstrumentConfig[] = [
  {
    symbol: 'EUR/USD',
    label: 'Евро / Доллар США',
    assetClass: 'FX',
    sourceLabel: 'Kraken Public WS · Free',
    decimals: 5,
    tickSize: 0.00001,
    pipSize: 0.0001,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'EUR/USD',
    krakenRestPair: 'EURUSD',
    basePrice: 1.09258,
    baseSpread: 0.00002,
    baseVol1m: 0.00016,
  },
  {
    symbol: 'GBP/USD',
    label: 'Фунт / Доллар США',
    assetClass: 'FX',
    sourceLabel: 'Kraken Public WS · Free',
    decimals: 5,
    tickSize: 0.00001,
    pipSize: 0.0001,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'GBP/USD',
    krakenRestPair: 'GBPUSD',
    basePrice: 1.30908,
    baseSpread: 0.00003,
    baseVol1m: 0.0002,
  },
  {
    symbol: 'USD/JPY',
    label: 'Доллар США / Иена',
    assetClass: 'FX',
    sourceLabel: 'ECB Frankfurter · Free',
    refreshCadence: cadenceForSymbol('USD/JPY'),
    decimals: 3,
    tickSize: 0.001,
    pipSize: 0.01,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    basePrice: 159.54,
    baseSpread: 0.012,
    baseVol1m: 0.00022,
  },
  {
    symbol: 'USD/CHF',
    label: 'Доллар США / Франк',
    assetClass: 'FX',
    sourceLabel: 'Kraken Public WS · Free',
    decimals: 5,
    tickSize: 0.00001,
    pipSize: 0.0001,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'USD/CHF',
    krakenRestPair: 'USDCHF',
    basePrice: 0.83572,
    baseSpread: 0.00003,
    baseVol1m: 0.00017,
  },
  {
    symbol: 'AUD/USD',
    label: 'Австрал. доллар / USD',
    assetClass: 'FX',
    sourceLabel: 'Kraken Public WS · Free',
    decimals: 5,
    tickSize: 0.00001,
    pipSize: 0.0001,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'AUD/USD',
    krakenRestPair: 'AUDUSD',
    basePrice: 0.66685,
    baseSpread: 0.00003,
    baseVol1m: 0.00021,
  },
  {
    symbol: 'USD/CAD',
    label: 'Доллар США / Канад. долл.',
    assetClass: 'FX',
    sourceLabel: 'Kraken Public WS · Free',
    decimals: 5,
    tickSize: 0.00001,
    pipSize: 0.0001,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'USD/CAD',
    krakenRestPair: 'USDCAD',
    basePrice: 1.42448,
    baseSpread: 0.00004,
    baseVol1m: 0.00018,
  },
  {
    symbol: 'EUR/GBP',
    label: 'Евро / Британский фунт',
    assetClass: 'FX',
    sourceLabel: 'Kraken Public WS · Free',
    decimals: 5,
    tickSize: 0.00001,
    pipSize: 0.0001,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'EUR/GBP',
    krakenRestPair: 'EURGBP',
    basePrice: 0.83504,
    baseSpread: 0.00003,
    baseVol1m: 0.00014,
  },
  {
    symbol: 'XAU/USD',
    label: 'Золото (PAXG / Spot)',
    assetClass: 'METAL',
    sourceLabel: 'Kraken PAXG + GoldAPI · Free',
    decimals: 2,
    tickSize: 0.01,
    pipSize: 0.1,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'PAXG/USD',
    krakenRestPair: 'PAXGUSD',
    basePrice: 3644.0,
    baseSpread: 0.5,
    baseVol1m: 0.00038,
  },
  {
    symbol: 'XAG/USD',
    label: 'Серебро (Spot)',
    assetClass: 'METAL',
    sourceLabel: 'GoldAPI Public · Free',
    refreshCadence: cadenceForSymbol('XAG/USD'),
    decimals: 3,
    tickSize: 0.001,
    pipSize: 0.01,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    basePrice: 43.23,
    baseSpread: 0.015,
    baseVol1m: 0.00055,
  },
  {
    symbol: 'BTC/USD',
    label: 'Биткоин (24/7 Live)',
    assetClass: 'CRYPTO',
    sourceLabel: 'Kraken Public WS · 24/7 Free',
    decimals: 1,
    tickSize: 0.1,
    pipSize: 1.0,
    payoutK: DEFAULT_PAYOUT_K,
    corridorEnabled: true,
    krakenSymbol: 'BTC/USD',
    krakenRestPair: 'XBTUSD',
    basePrice: 58450.0,
    baseSpread: 0.2,
    baseVol1m: 0.00065,
  },
];

const KRAKEN_TO_APP: Record<string, string> = {
  'EUR/USD': 'EUR/USD',
  'GBP/USD': 'GBP/USD',
  'USD/CHF': 'USD/CHF',
  'AUD/USD': 'AUD/USD',
  'USD/CAD': 'USD/CAD',
  'EUR/GBP': 'EUR/GBP',
  'PAXG/USD': 'XAU/USD',
  'BTC/USD': 'BTC/USD',
};

function roundTo(val: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

export class MarketDataHub extends EventEmitter {
  public feedMode: FeedMode = 'LIVE_FREE';
  public krakenConnected = false;
  public forceStale = false;
  public forceClosed = false;
  /** true, если на демо-поток переключился сам сервер из-за простоя живого фида */
  public autoFallback = false;
  /** Время последнего «живого» (не демо) тика — база для авто-фолбэка */
  private lastLiveTickAt = 0;
  /** Сколько аномальных выбросов отброшено (телеметрия честности фида) */
  public spikesFiltered = 0;
  /** «Подозрительные» тики, ожидающие подтверждения следующим тиком */
  private spikeGuard = new Map<string, { mid: number; ts: number }>();

  /**
   * Сквозная нумерация тиков. База = номер запуска сервера × 1e6, поэтому
   * после рестарта идентификаторы не «сбрасываются» и остаются монотонными.
   */
  private tickSeq = 1_100_000;
  private bootSeq = 1;
  private latestTicks = new Map<string, MarketTick>();
  private openPrice24h = new Map<string, number>();
  private candles1m = new Map<string, Candle[]>();
  private candles15s = new Map<string, Candle[]>();
  /**
   * 5-секундные бары — короткий контур волатильности по ТЗ п.2.4.4
   * (для сроков 30 с и 1 мин). Строятся из тиков, истории для них нет.
   */
  private candles5s = new Map<string, Candle[]>();
  private demoPrices = new Map<string, number>();

  private krakenWs: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private demoTimer: NodeJS.Timeout | null = null;
  private restPollTimer: NodeJS.Timeout | null = null;
  private ready = false;

  /** Остановка всех таймеров и соединений (graceful shutdown). */
  public stop() {
    if (this.demoTimer) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    if (this.restPollTimer) {
      clearInterval(this.restPollTimer);
      this.restPollTimer = null;
    }
    if (this.krakenWs) {
      try {
        this.krakenWs.removeAllListeners();
        this.krakenWs.terminate();
      } catch {
        // ignore
      }
      this.krakenWs = null;
    }
    this.ready = false;
  }

  /**
   * Задаёт номер запуска (из стора) и сдвигает нумерацию тиков в его диапазон.
   * Вызывается один раз при старте, до первого тика.
   */
  public setBootSeq(bootSeq: number) {
    const seq = Number.isFinite(bootSeq) && bootSeq > 0 ? Math.floor(bootSeq) : 1;
    this.bootSeq = seq;
    this.tickSeq = seq * 1_000_000 + 100_000;
  }

  public getBootSeq(): number {
    return this.bootSeq;
  }

  public async start() {
    if (this.ready) return;
    this.ready = true;
    this.lastLiveTickAt = Date.now();

    // Частота обновления инструментов берётся из реестра провайдеров —
    // единственного места, где описаны источники данных.
    for (const inst of INSTRUMENTS) {
      inst.refreshCadence = cadenceForSymbol(inst.symbol);
      if (!getProviderForSymbol(inst.symbol)) {
        console.warn(
          `[marketData] для ${inst.symbol} не зарегистрирован провайдер — используется поток по умолчанию`,
        );
      }
    }

    // Seed baseline candles immediately so UI never starts blank
    for (const inst of INSTRUMENTS) {
      this.openPrice24h.set(inst.symbol, inst.basePrice);
      this.demoPrices.set(inst.symbol, inst.basePrice);
      // 600 минут ≈ 10 часов истории: хватает для оценки стратегий на 5m/15m
      this.seedSyntheticHistory(inst, inst.basePrice, 600);
      this.recordTick(inst, inst.basePrice - inst.baseSpread / 2, inst.basePrice + inst.baseSpread / 2, inst.sourceLabel, false);
    }

    // Fetch real historical OHLC & free public rates in parallel
    await this.bootstrapFreeData();

    // Connect to free Kraken Public WebSocket v2
    this.connectKrakenWs();

    // Poll free REST sources (gold-api + frankfurter) every 20s
    this.restPollTimer = setInterval(() => {
      if (this.feedMode === 'LIVE_FREE') {
        void this.pollFreeRestApis();
      }
    }, 20_000);

    // 1-second loop: drives DEMO_SIM ticks when in DEMO_SIM mode, and candle boundary closures
    this.demoTimer = setInterval(() => {
      this.onSecondHeartbeat();
    }, 1000);
  }

  private async bootstrapFreeData() {
    await Promise.allSettled([
      this.fetchKrakenOhlc('EUR/USD', 'EURUSD'),
      this.fetchKrakenOhlc('GBP/USD', 'GBPUSD'),
      this.fetchKrakenOhlc('USD/CHF', 'USDCHF'),
      this.fetchKrakenOhlc('AUD/USD', 'AUDUSD'),
      this.fetchKrakenOhlc('USD/CAD', 'USDCAD'),
      this.fetchKrakenOhlc('EUR/GBP', 'EURGBP'),
      this.fetchKrakenOhlc('XAU/USD', 'PAXGUSD'),
      this.fetchKrakenOhlc('BTC/USD', 'XBTUSD'),
      this.pollFreeRestApis(),
    ]);
    this.emit('historyBootstrapped');
  }

  private async fetchKrakenOhlc(symbol: string, krakenPair: string) {
    const inst = this.getInstrument(symbol);
    if (!inst) return;
    try {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${krakenPair}&interval=1`, {
        signal: ctrl.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) return;
      const json = (await res.json()) as { result?: Record<string, unknown> };
      if (!json.result) return;
      const rows = Object.entries(json.result).find(([k]) => k !== 'last')?.[1];
      if (!Array.isArray(rows) || rows.length < 30) return;

      const parsed: Candle[] = rows.slice(-400).map((r: unknown[], idx: number, arr: unknown[]) => ({
        time: Number(r[0]),
        open: roundTo(Number(r[1]), inst.decimals),
        high: roundTo(Number(r[2]), inst.decimals),
        low: roundTo(Number(r[3]), inst.decimals),
        close: roundTo(Number(r[4]), inst.decimals),
        closed: idx < arr.length - 1,
      }));
      this.candles1m.set(symbol, parsed);
      const firstOpen = parsed[0].open;
      const lastClose = parsed[parsed.length - 1].close;
      this.openPrice24h.set(symbol, firstOpen);
      this.demoPrices.set(symbol, lastClose);
      this.rebuild15sFrom1m(symbol);
      this.recordTick(
        inst,
        roundTo(lastClose - inst.baseSpread / 2, inst.decimals),
        roundTo(lastClose + inst.baseSpread / 2, inst.decimals),
        inst.sourceLabel,
        false,
      );
      console.log(`[market] Loaded ${parsed.length} real 1m candles for ${symbol} (last=${lastClose})`);
    } catch (err) {
      console.warn(`[market] OHLC fetch skipped for ${symbol}:`, (err as Error).message);
    }
  }

  private async pollFreeRestApis() {
    // 1. Frankfurter ECB free FX reference for USD/JPY
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      const res = await fetch('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,JPY', {
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (res.ok) {
        const j = (await res.json()) as { rates?: { USD?: number; JPY?: number } };
        if (j.rates?.USD && j.rates?.JPY) {
          const usdJpy = roundTo(j.rates.JPY / j.rates.USD, 3);
          const inst = this.getInstrument('USD/JPY');
          if (inst) {
            if (!this.openPrice24h.has('USD/JPY') || this.openPrice24h.get('USD/JPY') === inst.basePrice) {
              this.openPrice24h.set('USD/JPY', usdJpy);
              this.seedSyntheticHistory(inst, usdJpy, 240);
            }
            this.demoPrices.set('USD/JPY', usdJpy);
            if (this.feedMode === 'LIVE_FREE') {
              this.recordTick(
                inst,
                roundTo(usdJpy - inst.baseSpread / 2, inst.decimals),
                roundTo(usdJpy + inst.baseSpread / 2, inst.decimals),
                'ECB Frankfurter · Free',
                true,
              );
            }
          }
        }
      }
    } catch {
      // keep existing price
    }

    // 2. Gold-API free Spot Silver (XAG/USD)
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      const res = await fetch('https://api.gold-api.com/price/XAG', { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        const j = (await res.json()) as { price?: number };
        if (typeof j.price === 'number' && j.price > 0) {
          const xag = roundTo(j.price, 3);
          const inst = this.getInstrument('XAG/USD');
          if (inst) {
            if (Math.abs((this.openPrice24h.get('XAG/USD') || 0) - inst.basePrice) < 0.001) {
              this.openPrice24h.set('XAG/USD', xag);
              this.seedSyntheticHistory(inst, xag, 240);
            }
            this.demoPrices.set('XAG/USD', xag);
            if (this.feedMode === 'LIVE_FREE') {
              this.recordTick(
                inst,
                roundTo(xag - inst.baseSpread / 2, inst.decimals),
                roundTo(xag + inst.baseSpread / 2, inst.decimals),
                'GoldAPI Public · Free',
                true,
              );
            }
          }
        }
      }
    } catch {
      // keep existing price
    }
  }

  private connectKrakenWs() {
    try {
      if (this.krakenWs) {
        this.krakenWs.removeAllListeners();
        this.krakenWs.terminate();
      }
      const ws = new WebSocket('wss://ws.kraken.com/v2');
      this.krakenWs = ws;

      ws.on('open', () => {
        this.krakenConnected = true;
        console.log('[market] Connected to Kraken Public WebSocket v2 (free)');
        ws.send(
          JSON.stringify({
            method: 'subscribe',
            params: {
              channel: 'ticker',
              symbol: [
                'EUR/USD',
                'GBP/USD',
                'USD/CHF',
                'AUD/USD',
                'USD/CAD',
                'EUR/GBP',
                'PAXG/USD',
                'BTC/USD',
              ],
            },
          }),
        );
        this.emit('systemStatus');
      });

      ws.on('message', (buf) => {
        try {
          const msg = JSON.parse(buf.toString()) as {
            channel?: string;
            data?: Array<{
              symbol: string;
              bid: number;
              ask: number;
              last: number;
              change_pct?: number;
            }>;
          };
          if (msg.channel !== 'ticker' || !Array.isArray(msg.data)) return;
          for (const item of msg.data) {
            const appSymbol = KRAKEN_TO_APP[item.symbol];
            if (!appSymbol) continue;
            const inst = this.getInstrument(appSymbol);
            if (!inst) continue;

            const bid = roundTo(Number(item.bid), inst.decimals);
            const ask = roundTo(Number(item.ask), inst.decimals);
            if (!(bid > 0) || !(ask >= bid)) continue;

            const mid = roundTo((bid + ask) / 2, inst.decimals);

            // Живой фид восстановился после авто-фолбэка — возвращаемся на реальные котировки
            if (this.autoFallback) {
              console.log('[market] Живой фид восстановлен — возврат в LIVE_FREE');
              this.setFeedMode('LIVE_FREE');
            }

            if (this.feedMode === 'LIVE_FREE') {
              this.demoPrices.set(appSymbol, mid);
              this.recordTick(inst, bid, ask, inst.sourceLabel, true, item.change_pct);
            }
          }
        } catch {
          // ignore malformed frames
        }
      });

      ws.on('close', () => {
        this.krakenConnected = false;
        this.emit('systemStatus');
        this.scheduleReconnect();
      });

      ws.on('error', () => {
        this.krakenConnected = false;
      });
    } catch {
      this.krakenConnected = false;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectKrakenWs();
    }, 5000);
  }

  private seedSyntheticHistory(inst: InstrumentConfig, anchorPrice: number, count: number) {
    const nowMin = Math.floor(Date.now() / 60_000) * 60;
    const candles: Candle[] = [];
    // Walk backwards then reverse so final close matches anchorPrice cleanly
    const stepPrices: number[] = [anchorPrice];
    let p = anchorPrice;
    // Deterministic seeded PRNG per symbol so initial charts look realistic and smooth
    let seed = inst.symbol.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };
    for (let i = 1; i <= count; i++) {
      const z = (rand() + rand() + rand() - 1.5) * 1.15;
      p = p * Math.exp(-z * inst.baseVol1m);
      stepPrices.push(roundTo(p, inst.decimals));
    }
    stepPrices.reverse();

    for (let i = 0; i < count; i++) {
      const open = stepPrices[i];
      const close = stepPrices[i + 1];
      const wick = Math.abs(close - open) * (0.4 + rand() * 0.9) + anchorPrice * inst.baseVol1m * 0.35;
      const high = roundTo(Math.max(open, close) + wick * rand(), inst.decimals);
      const low = roundTo(Math.min(open, close) - wick * rand(), inst.decimals);
      candles.push({
        time: nowMin - (count - 1 - i) * 60,
        open,
        high,
        low,
        close,
        closed: i < count - 1,
      });
    }
    this.candles1m.set(inst.symbol, candles);
    this.rebuild15sFrom1m(inst.symbol);
  }

  private rebuild15sFrom1m(symbol: string) {
    const c1m = this.candles1m.get(symbol) || [];
    const recent = c1m.slice(-60);
    const inst = this.getInstrument(symbol);
    if (!inst) return;
    const res: Candle[] = [];
    for (const bar of recent) {
      const step = (bar.close - bar.open) / 4;
      for (let q = 0; q < 4; q++) {
        const o = roundTo(bar.open + step * q, inst.decimals);
        const c = q === 3 ? bar.close : roundTo(bar.open + step * (q + 1), inst.decimals);
        res.push({
          time: bar.time + q * 15,
          open: o,
          high: roundTo(Math.max(o, c, q === 1 ? bar.high : Math.max(o, c)), inst.decimals),
          low: roundTo(Math.min(o, c, q === 2 ? bar.low : Math.min(o, c)), inst.decimals),
          close: c,
          closed: bar.closed || q < 3,
        });
      }
    }
    this.candles15s.set(symbol, res);
  }

  private onSecondHeartbeat() {
    if (this.forceStale || this.forceClosed) {
      // Broadcast status tick without advancing prices
      for (const inst of INSTRUMENTS) {
        const last = this.latestTicks.get(inst.symbol);
        if (last) {
          const updated: MarketTick = {
            ...last,
            status: this.forceClosed ? 'CLOSED' : 'STALE',
          };
          this.latestTicks.set(inst.symbol, updated);
          this.emit('tick', updated);
        }
      }
      return;
    }

    if (this.feedMode === 'DEMO_SIM') {
      for (const inst of INSTRUMENTS) {
        const cur = this.demoPrices.get(inst.symbol) ?? inst.basePrice;
        // Box-Muller normal shock scaled to 1s (~1m_vol / sqrt(60) * 1.4 for lively visual demo)
        const u1 = Math.max(1e-7, Math.random());
        const u2 = Math.random();
        const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        const sigma1s = (inst.baseVol1m / Math.sqrt(60)) * 1.65;
        // Mild mean-reversion toward base anchor so demo doesn't drift wildly
        const anchor = this.openPrice24h.get(inst.symbol) ?? inst.basePrice;
        const drift = ((anchor - cur) / anchor) * 0.002;
        const nextMid = roundTo(cur * Math.exp(drift + sigma1s * z), inst.decimals);
        this.demoPrices.set(inst.symbol, nextMid);
        const halfSpread = inst.baseSpread / 2;
        this.recordTick(
          inst,
          roundTo(nextMid - halfSpread, inst.decimals),
          roundTo(nextMid + halfSpread, inst.decimals),
          'Тестовый поток · 1 тик/с',
          true,
        );
      }
    } else {
      const now = Date.now();

      // 1) Авто-детект «замёршего» фида: помечаем задержанные инструменты как STALE,
      //    чтобы прогнозы по ним не открывались на устаревшей цене.
      for (const inst of INSTRUMENTS) {
        const last = this.latestTicks.get(inst.symbol);
        if (!last) continue;

        // Торговые часы: вне сессии инструмент честно закрыт
        const session = getMarketSession(inst.assetClass, now);
        if (session !== 'OPEN') {
          if (last.status !== 'CLOSED') {
            const closed: MarketTick = { ...last, status: 'CLOSED' };
            this.latestTicks.set(inst.symbol, closed);
            this.emit('tick', closed);
          }
          continue;
        }

        const staleAfter = inst.krakenSymbol ? TICK_STALE_AFTER_MS : TICK_REST_STALE_AFTER_MS;
        if (last.status !== 'ONLINE' && last.status !== 'CLOSED') {
          // сессия открылась — вернём ONLINE, если данные не старые
          if (now - last.ts <= staleAfter) {
            const back: MarketTick = { ...last, status: 'ONLINE' };
            this.latestTicks.set(inst.symbol, back);
            this.emit('tick', back);
          }
        } else if (last.status === 'ONLINE' && now - last.ts > staleAfter) {
          const updated: MarketTick = { ...last, status: 'STALE' };
          this.latestTicks.set(inst.symbol, updated);
          this.emit('tick', updated);
        }
      }

      // 2) Живой поток молчит слишком долго (Kraken недоступен / сеть упала):
      //    тренажёр не должен «зависать» — переходим на демо-поток.
      if (now - this.lastLiveTickAt > AUTO_FALLBACK_AFTER_MS) {
        console.warn(
          '[market] Живой фид недоступен — автоматический переход на демо-поток (DEMO_SIM)',
        );
        this.setFeedMode('DEMO_SIM', { auto: true });
        return;
      }

      // 3) В LIVE_FREE режиме закрываем минутные свечи даже без новых тиков
      const nowSec = Math.floor(now / 1000);
      if (nowSec % 60 === 0) {
        for (const inst of INSTRUMENTS) {
          const last = this.latestTicks.get(inst.symbol);
          if (last) {
            this.updateCandles(inst.symbol, last.mid, now);
          }
        }
      }
    }
  }

  private recordTick(
    inst: InstrumentConfig,
    bid: number,
    ask: number,
    source: string,
    emitEvent: boolean,
    explicitChangePct?: number,
  ) {
    const now = Date.now();
    const mid = roundTo((bid + ask) / 2, inst.decimals);
    const spread = roundTo(Math.max(0, ask - bid), inst.decimals);

    // --- Spike Filter (только живой фид) ---
    // Одиночный выброс больше SPIKE_SIGMA сигм 1с-волатильности не публикуем,
    // пока следующий тик не подтвердит, что цена действительно там.
    if (emitEvent && this.feedMode === 'LIVE_FREE' && !this.forceStale && !this.forceClosed) {
      const prev = this.latestTicks.get(inst.symbol);
      if (prev) {
        const sigma1s = inst.baseVol1m / Math.sqrt(60);
        const threshold = Math.max(SPIKE_SIGMA * sigma1s, inst.tickSize * 25);
        const jump = Math.abs(mid - prev.mid);
        if (jump > threshold) {
          const pending = this.spikeGuard.get(inst.symbol);
          const confirmed = pending != null && Math.abs(mid - pending.mid) < threshold;
          if (!confirmed) {
            this.spikeGuard.set(inst.symbol, { mid, ts: now });
            this.spikesFiltered += 1;
            console.warn(
              `[market] Spike filter: ${inst.symbol} ${prev.mid} → ${mid} (порог ${threshold.toFixed(5)}) — тик отброшен до подтверждения`,
            );
            return;
          }
          this.spikeGuard.delete(inst.symbol);
        } else {
          this.spikeGuard.delete(inst.symbol);
        }
      }
    }

    const refOpen = this.openPrice24h.get(inst.symbol) || mid;
    const changePct24h =
      typeof explicitChangePct === 'number'
        ? Math.round(explicitChangePct * 100) / 100
        : Math.round(((mid - refOpen) / refOpen) * 10000) / 100;

    const sessionClosed = this.feedMode === 'LIVE_FREE' && !isMarketOpen(inst.assetClass, now);
    const status: InstrumentFeedStatus =
      this.forceClosed || sessionClosed
        ? 'CLOSED'
        : this.forceStale
          ? 'STALE'
          : 'ONLINE';

    const tick: MarketTick = {
      tickId: ++this.tickSeq,
      symbol: inst.symbol,
      ts: now,
      bid,
      ask,
      mid,
      spread,
      source,
      status,
      changePct24h,
    };

    // Фиксируем приход свежих живых данных (база для авто-фолбэка)
    if (status === 'ONLINE' && this.feedMode === 'LIVE_FREE') {
      this.lastLiveTickAt = now;
      if (this.autoFallback) {
        this.autoFallback = false;
        this.emit('systemStatus');
      }
    }

    this.latestTicks.set(inst.symbol, tick);
    this.updateCandles(inst.symbol, mid, now);

    if (emitEvent) {
      this.emit('tick', tick);
    }
  }

  private updateCandles(symbol: string, price: number, nowMs: number) {
    // 1m candles
    const bucket1m = Math.floor(nowMs / 60_000) * 60;
    const list1m = this.candles1m.get(symbol) || [];
    const last1m = list1m[list1m.length - 1];
    if (!last1m || bucket1m > last1m.time) {
      if (last1m && !last1m.closed) {
        last1m.closed = true;
        this.emit('candleClosed', { symbol, timeframe: '1m', candle: last1m });
      }
      list1m.push({
        time: bucket1m,
        open: price,
        high: price,
        low: price,
        close: price,
        closed: false,
      });
      if (list1m.length > 600) list1m.shift();
      this.candles1m.set(symbol, list1m);
    } else if (bucket1m === last1m.time) {
      last1m.high = Math.max(last1m.high, price);
      last1m.low = Math.min(last1m.low, price);
      last1m.close = price;
    }

    // 5s candles (короткий контур для 30 с / 1 мин)
    const bucket5s = Math.floor(nowMs / 5_000) * 5;
    const list5s = this.candles5s.get(symbol) || [];
    const last5s = list5s[list5s.length - 1];
    if (!last5s || bucket5s > last5s.time) {
      if (last5s && !last5s.closed) last5s.closed = true;
      list5s.push({
        time: bucket5s,
        open: price,
        high: price,
        low: price,
        close: price,
        closed: false,
      });
      if (list5s.length > 720) list5s.shift(); // час 5-секундных баров
      this.candles5s.set(symbol, list5s);
    } else if (bucket5s === last5s.time) {
      last5s.high = Math.max(last5s.high, price);
      last5s.low = Math.min(last5s.low, price);
      last5s.close = price;
    }

    // 15s candles
    const bucket15s = Math.floor(nowMs / 15_000) * 15;
    const list15s = this.candles15s.get(symbol) || [];
    const last15s = list15s[list15s.length - 1];
    if (!last15s || bucket15s > last15s.time) {
      if (last15s && !last15s.closed) {
        last15s.closed = true;
        this.emit('candleClosed', { symbol, timeframe: '15s', candle: last15s });
      }
      list15s.push({
        time: bucket15s,
        open: price,
        high: price,
        low: price,
        close: price,
        closed: false,
      });
      if (list15s.length > 400) list15s.shift();
      this.candles15s.set(symbol, list15s);
    } else if (bucket15s === last15s.time) {
      last15s.high = Math.max(last15s.high, price);
      last15s.low = Math.min(last15s.low, price);
      last15s.close = price;
    }
  }

  public setFeedMode(mode: FeedMode, opts: { auto?: boolean } = {}) {
    const prevMode = this.feedMode;
    this.feedMode = mode;
    this.autoFallback = Boolean(opts.auto);
    // Новый режим получает собственный grace-период, чтобы авто-фолбэк не срабатывал повторно
    this.lastLiveTickAt = Date.now();
    for (const inst of INSTRUMENTS) {
      const last = this.latestTicks.get(inst.symbol);
      if (last) {
        this.demoPrices.set(inst.symbol, last.mid);
        const updated: MarketTick = {
          ...last,
          source: mode === 'DEMO_SIM' ? 'Тестовый поток · 1 тик/с' : inst.sourceLabel,
          status: this.forceClosed ? 'CLOSED' : this.forceStale ? 'STALE' : 'ONLINE',
        };
        this.latestTicks.set(inst.symbol, updated);
        this.emit('tick', updated);
      }
    }
    if (prevMode !== mode) {
      this.emit('feedModeChanged', { prev: prevMode, next: mode, auto: Boolean(opts.auto) });
    }
    this.emit('systemStatus');
  }

  /** Максимальный «возраст» последнего тика по всем инструментам (мс) */
  public getMaxTickAgeMs(): number {
    const now = Date.now();
    let maxAge = 0;
    for (const inst of INSTRUMENTS) {
      const last = this.latestTicks.get(inst.symbol);
      if (!last) return Number.MAX_SAFE_INTEGER;
      maxAge = Math.max(maxAge, now - last.ts);
    }
    return maxAge;
  }

  /**
   * Состояние источников данных для API/UI: реестр провайдеров + живой статус.
   * Никакой бизнес-логики — только описание того, откуда берутся котировки.
   */
  public providerStates(): Array<{
    id: string;
    label: string;
    transport: 'WS' | 'REST';
    cadence: RefreshCadence;
    description: string;
    symbols: Array<{ symbol: string; lastTickAgeMs: number | null }>;
    connected: boolean;
  }> {
    const now = Date.now();
    const krakenConnected =
      this.krakenWs !== null && this.krakenWs.readyState === WebSocket.OPEN;

    return PROVIDERS.map((p) => {
      const symbols = p.symbols
        .filter((sym) => INSTRUMENTS.some((i) => i.symbol === sym))
        .map((sym) => {
          const tick = this.latestTicks.get(sym);
          return { symbol: sym, lastTickAgeMs: tick ? now - tick.ts : null };
        });
      return {
        id: p.id,
        label: p.label,
        transport: p.transport,
        cadence: p.cadence,
        description: p.description,
        symbols,
        connected:
          p.transport === 'WS'
            ? krakenConnected
            : this.feedMode === 'LIVE_FREE' || p.cadence === 'DAILY',
      };
    });
  }

  public setQaOverrides(opts: { forceStale?: boolean; forceClosed?: boolean }) {
    if (typeof opts.forceStale === 'boolean') this.forceStale = opts.forceStale;
    if (typeof opts.forceClosed === 'boolean') this.forceClosed = opts.forceClosed;
    for (const inst of INSTRUMENTS) {
      const last = this.latestTicks.get(inst.symbol);
      if (last) {
        const updated: MarketTick = {
          ...last,
          status: this.forceClosed ? 'CLOSED' : this.forceStale ? 'STALE' : 'ONLINE',
        };
        this.latestTicks.set(inst.symbol, updated);
        this.emit('tick', updated);
      }
    }
    this.emit('systemStatus');
  }

  public getInstrument(symbol: string): InstrumentConfig | undefined {
    return INSTRUMENTS.find((i) => i.symbol === symbol);
  }

  public getLatestTick(symbol: string): MarketTick | undefined {
    return this.latestTicks.get(symbol);
  }

  public getAllTicks(): MarketTick[] {
    return INSTRUMENTS.map((i) => this.latestTicks.get(i.symbol)).filter(Boolean) as MarketTick[];
  }

  public getCandles(
    symbol: string,
    tf: '5s' | '15s' | '1m' | '5m' | '15m' | '1h' = '1m',
  ): Candle[] {
    if (tf === '5s') return (this.candles5s.get(symbol) || []).slice(-240);
    if (tf === '15s') return (this.candles15s.get(symbol) || []).slice(-220);
    const base = this.candles1m.get(symbol) || [];
    if (tf === '1m') return base.slice(-260);

    const stepMin = tf === '5m' ? 5 : tf === '15m' ? 15 : 60;
    const stepSec = stepMin * 60;
    const map = new Map<number, Candle>();
    for (const c of base) {
      const bucket = Math.floor(c.time / stepSec) * stepSec;
      const existing = map.get(bucket);
      if (!existing) {
        map.set(bucket, {
          time: bucket,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          closed: c.closed,
        });
      } else {
        existing.high = Math.max(existing.high, c.high);
        existing.low = Math.min(existing.low, c.low);
        existing.close = c.close;
        existing.closed = c.closed;
      }
    }
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
  }

  public getClosedCandles1m(symbol: string): Candle[] {
    return (this.candles1m.get(symbol) || []).filter((c) => c.closed);
  }
}

export const marketData = new MarketDataHub();
