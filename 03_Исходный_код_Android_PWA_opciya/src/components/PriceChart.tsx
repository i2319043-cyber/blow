import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  ColorType,
  LineStyle,
  IChartApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  IPriceLine,
  UTCTimestamp,
  CandlestickData,
  LineData,
  SeriesMarker,
  createTextWatermark,
  ITextWatermarkPluginApi,
  Time,
} from 'lightweight-charts';
import {
  CandlestickChart,
  TrendingUp,
  Bell,
  BellOff,
  Plus,
  Minus,
  RotateCcw,
  X,
} from 'lucide-react';
import { Candle, CorridorQuote, Forecast, MarketTick } from '../types';
import { CorridorBandPrimitive } from '../chart/corridorBand';

type ChartTimeframe = '15s' | '1m' | '5m' | '15m' | '1h';

/** Полная подпись таймфрейма — для фоновой надписи графика («1 минута»). */
const TIMEFRAME_LABEL: Record<ChartTimeframe, string> = {
  '15s': '15 секунд',
  '1m': '1 минута',
  '5m': '5 минут',
  '15m': '15 минут',
  '1h': '1 час',
};

export interface PriceLevel {
  id: string;
  symbol: string;
  price: number;
  alertEnabled: boolean;
  triggered: boolean;
  initialSide: 'above' | 'below';
}

interface PriceChartProps {
  symbol: string;
  decimals: number;
  candles: Candle[];
  latestTick: MarketTick | null;
  timeframe: ChartTimeframe;
  onChangeTimeframe: (tf: ChartTimeframe) => void;
  corridorPreview: CorridorQuote | null;
  showCorridorOverlay: boolean;
  activeForecasts: Forecast[];
  settledForecasts: Forecast[];
  levels: PriceLevel[];
  onAddLevel: (price: number, withAlert: boolean) => void;
  onToggleLevelAlert: (id: string) => void;
  onRemoveLevel: (id: string) => void;
  theme: 'dark' | 'light';
}

function computeEMA(candles: Candle[], period: number) {
  if (candles.length === 0) return [];
  const k = 2 / (period + 1);
  let ema = candles[0].close;
  return candles.map((c, idx) => {
    if (idx > 0) ema = c.close * k + ema * (1 - k);
    return { time: c.time as UTCTimestamp, value: ema };
  });
}

function computeBB(candles: Candle[], period = 20, mult = 2) {
  const upper: { time: UTCTimestamp; value: number }[] = [];
  const lower: { time: UTCTimestamp; value: number }[] = [];
  for (let i = period - 1; i < candles.length; i++) {
    const slice = candles.slice(i - period + 1, i + 1).map((c) => c.close);
    const mean = slice.reduce((a, b) => a + b, 0) / period;
    const sd = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period);
    upper.push({ time: candles[i].time as UTCTimestamp, value: mean + mult * sd });
    lower.push({ time: candles[i].time as UTCTimestamp, value: mean - mult * sd });
  }
  return { upper, lower };
}

function computeRSI(candles: Candle[], period = 14) {
  const out: { time: UTCTimestamp; value: number }[] = [];
  if (candles.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  const toRsi = (g: number, l: number) => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  out.push({ time: candles[period].time as UTCTimestamp, value: Math.round(toRsi(avgGain, avgLoss) * 10) / 10 });
  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out.push({ time: candles[i].time as UTCTimestamp, value: Math.round(toRsi(avgGain, avgLoss) * 10) / 10 });
  }
  return out;
}

export const PriceChart: React.FC<PriceChartProps> = ({
  symbol,
  decimals,
  candles,
  latestTick,
  timeframe,
  onChangeTimeframe,
  corridorPreview,
  showCorridorOverlay,
  activeForecasts,
  settledForecasts,
  levels,
  onAddLevel,
  onToggleLevelAlert,
  onRemoveLevel,
  theme,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainSeriesRef = useRef<ISeriesApi<'Candlestick'> | ISeriesApi<'Line'> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<UTCTimestamp> | null>(null);
  const ema9Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const ema21Ref = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowRef = useRef<ISeriesApi<'Line'> | null>(null);
  const rsiRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  /**
   * Время последней точки, реально записанной в серию. `update()` в
   * lightweight-charts бросает исключение, если время меньше последнего:
   * тик, пришедший с опозданием (или с сервера с другой задержкой), не должен
   * ронять график.
   */
  const lastSeriesTimeRef = useRef<number>(0);
  /** Зона коридора + маркер экспирации (custom primitive, не ломает зум) */
  const corridorBandRef = useRef<CorridorBandPrimitive | null>(null);
  /** Подпись инструмента на фоне графика — не мешает читать свечи */
  const watermarkRef = useRef<ITextWatermarkPluginApi<Time> | null>(null);
  const seriesKindRef = useRef<'candles' | 'line'>('candles');
  // Накопленная «живая» свеча: high/low собираются по всем тикам, а не по последнему REST-снимку
  const liveBarRef = useRef<{ time: number; open: number; high: number; low: number; close: number } | null>(
    null,
  );
  // Что уже нарисовано — нужно для инкрементальных обновлений без сброса зума
  const plottedRef = useRef<{ key: string; candles: Candle[]; series: unknown } | null>(null);
  const [seriesVersion, setSeriesVersion] = useState(0);
  const [chartEpoch, setChartEpoch] = useState(0);
  const rsiFreshRef = useRef(false);

  const [chartType, setChartType] = useState<'candles' | 'line'>('candles');
  const [showEma, setShowEma] = useState(true);
  const [showBb, setShowBb] = useState(false);
  const [showRsi, setShowRsi] = useState(true);
  const [levelDrawerOpen, setLevelDrawerOpen] = useState(false);
  const [levelInput, setLevelInput] = useState('');
  const [levelWithAlert, setLevelWithAlert] = useState(true);
  const [hoverOhlc, setHoverOhlc] = useState<{
    open: number;
    high: number;
    low: number;
    close: number;
  } | null>(null);

  const symLevels = useMemo(() => levels.filter((l) => l.symbol === symbol), [levels, symbol]);

  // Educational technical summary from closed candles (EMA 9/21 + RSI 14)
  const techPulse = useMemo(() => {
    if (candles.length < 25) return null;
    const e9 = computeEMA(candles, 9);
    const e21 = computeEMA(candles, 21);
    const rsi = computeRSI(candles, 14);
    const lastRsi = rsi[rsi.length - 1]?.value;
    const lastE9 = e9[e9.length - 1]?.value;
    const lastE21 = e21[e21.length - 1]?.value;
    if (lastRsi === undefined || lastE9 === undefined || lastE21 === undefined) return null;

    let label = 'Флэт';
    let tone = 'text-slate-300 bg-slate-800/90 border-slate-700';
    if (lastRsi >= 70) {
      label = 'Перекуплен';
      tone = 'text-amber-300 bg-amber-500/15 border-amber-500/40';
    } else if (lastRsi <= 30) {
      label = 'Перепродан';
      tone = 'text-sky-300 bg-sky-500/15 border-sky-500/40';
    } else if (lastE9 > lastE21 && lastRsi > 52) {
      label = 'Бычий импульс';
      tone = 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35';
    } else if (lastE9 < lastE21 && lastRsi < 48) {
      label = 'Медвежий импульс';
      tone = 'text-rose-300 bg-rose-500/15 border-rose-500/35';
    }
    return { rsi: lastRsi, label, tone };
  }, [candles]);

  // Initialize / rebuild chart with explicit Two-Finger Pinch-to-Zoom & Touch Pan
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const isLight = theme === 'light';
    const gridCol = isLight ? '#E2E8F0' : '#1E293B';
    const textCol = isLight ? '#334155' : '#94A3B8';

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: 'rgba(0, 0, 0, 0)' },
        textColor: textCol,
        fontSize: 11,
        panes: {
          separatorColor: gridCol,
          separatorHoverColor: '#64748B',
          enableResize: false,
        },
      },
      grid: {
        vertLines: { color: gridCol },
        horzLines: { color: gridCol },
      },
      crosshair: {
        vertLine: { color: '#64748B', labelBackgroundColor: isLight ? '#334155' : '#1E293B' },
        horzLine: { color: '#64748B', labelBackgroundColor: isLight ? '#334155' : '#1E293B' },
      },
      handleScale: {
        pinch: true,
        mouseWheel: true,
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
      handleScroll: {
        horzTouchDrag: true,
        vertTouchDrag: false,
        pressedMouseMove: true,
        mouseWheel: true,
      },
      rightPriceScale: {
        borderColor: gridCol,
        scaleMargins: { top: 0.14, bottom: 0.12 },
      },
      timeScale: {
        borderColor: gridCol,
        timeVisible: true,
        secondsVisible: timeframe === '15s',
        rightOffset: 6,
        minBarSpacing: 2,
      },
      width: el.clientWidth,
      height: el.clientHeight || (showRsi ? 336 : 245),
    });

    const priceFormat = {
      type: 'price' as const,
      precision: decimals,
      minMove: Math.pow(10, -decimals),
    };

    seriesKindRef.current = chartType;
    const mainSeries =
      chartType === 'candles'
        ? chart.addSeries(CandlestickSeries, {
            upColor: '#10B981',
            downColor: '#EF4444',
            borderUpColor: '#10B981',
            borderDownColor: '#EF4444',
            wickUpColor: '#10B981',
            wickDownColor: '#EF4444',
            priceFormat,
          })
        : chart.addSeries(LineSeries, {
            color: '#2563EB',
            lineWidth: 2,
            priceFormat,
          });

    const markersPlugin = createSeriesMarkers<UTCTimestamp>(
      mainSeries as unknown as ISeriesApi<'Candlestick', UTCTimestamp>,
      [],
    );

    const ema9 = chart.addSeries(LineSeries, {
      color: '#0EA5E9',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    const ema21 = chart.addSeries(LineSeries, {
      color: '#F59E0B',
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    const bbUp = chart.addSeries(LineSeries, {
      color: 'rgba(148, 163, 184, 0.5)',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    const bbLow = chart.addSeries(LineSeries, {
      color: 'rgba(148, 163, 184, 0.5)',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });

    const rsiSeries: ISeriesApi<'Line'> | null = null;
    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.seriesData) {
        setHoverOhlc(null);
        return;
      }
      const activeSeries = mainSeriesRef.current;
      if (!activeSeries) {
        setHoverOhlc(null);
        return;
      }
      const d = param.seriesData.get(activeSeries);
      if (!d) {
        setHoverOhlc(null);
        return;
      }
      if ('open' in d) {
        const c = d as CandlestickData;
        setHoverOhlc({ open: c.open, high: c.high, low: c.low, close: c.close });
      } else if ('value' in d) {
        const l = d as LineData;
        setHoverOhlc({ open: l.value, high: l.value, low: l.value, close: l.value });
      }
    });

    chartRef.current = chart;
    mainSeriesRef.current = mainSeries;

    const corridorBand = new CorridorBandPrimitive();
    mainSeries.attachPrimitive(corridorBand);
    corridorBandRef.current = corridorBand;
    // Подпись на фоне: инструмент крупно, таймфрейм мелко. Прозрачность
    // подобрана так, чтобы подпись читалась как «бумага», а не как данные.
    try {
      const pane = chart.panes()[0];
      if (pane) {
        watermarkRef.current = createTextWatermark(pane, {
          horzAlign: 'center',
          vertAlign: 'center',
          lines: [
            {
              text: symbol,
              color: isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(148, 163, 184, 0.10)',
              fontSize: 46,
              fontStyle: 'bold',
            },
            {
              text: TIMEFRAME_LABEL[timeframe],
              color: isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(148, 163, 184, 0.07)',
              fontSize: 15,
            },
          ],
        });
      }
    } catch {
      // Подпись — украшение: если библиотека её не поддержит, график важнее.
    }

    markersPluginRef.current = markersPlugin;
    ema9Ref.current = ema9;
    ema21Ref.current = ema21;
    bbUpRef.current = bbUp;
    bbLowRef.current = bbLow;
    rsiRef.current = rsiSeries;
    priceLinesRef.current = [];

    const ro = new ResizeObserver(() => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight || (showRsi ? 336 : 245),
        });
      }
    });
    ro.observe(el);

    setChartEpoch((e) => e + 1);

    return () => {
      ro.disconnect();
      plottedRef.current = null;
      chart.remove();
      chartRef.current = null;
      mainSeriesRef.current = null;
      markersPluginRef.current = null;
      watermarkRef.current = null;
      rsiRef.current = null;
    };
    // График пересоздаётся ТОЛЬКО при смене инструмента/таймфрейма.
    // Тема, тип серии (свечи/линия) и панель RSI применяются «на месте»,
    // чтобы не сбрасывать зум, pinch-to-zoom и позицию просмотра.
  }, [symbol, timeframe]);

  // Тема применяется к существующему графику — без пересоздания и сброса масштаба
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const isLight = theme === 'light';
    const gridCol = isLight ? '#E2E8F0' : '#1E293B';
    const textCol = isLight ? '#334155' : '#94A3B8';
    const crosshairLabel = isLight ? '#334155' : '#1E293B';
    chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: 'rgba(0, 0, 0, 0)' }, textColor: textCol },
      grid: { vertLines: { color: gridCol }, horzLines: { color: gridCol } },
      rightPriceScale: { borderColor: gridCol },
      timeScale: { borderColor: gridCol },
      crosshair: {
        vertLine: { color: '#64748B', labelBackgroundColor: crosshairLabel },
        horzLine: { color: '#64748B', labelBackgroundColor: crosshairLabel },
      },
    });
  }, [theme, chartEpoch]);

  // Панель RSI включается/выключается на том же экземпляре графика
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (showRsi && !rsiRef.current) {
      const rsiSeries = chart.addSeries(
        LineSeries,
        {
          color: '#8B5CF6',
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: true,
          priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
          autoscaleInfoProvider: () => ({ priceRange: { minValue: 10, maxValue: 90 } }),
        },
        1,
      );
      // Линии перекупленности и перепроданности — без подписей: на панели
      // 96 px подписи «70»/«30» рисовались поверх кривой и читались как мусор
      // (видно на кадре из scripts/screenshots.mts, v3.32).
      rsiSeries.createPriceLine({
        price: 70,
        color: 'rgba(245, 158, 11, 0.55)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: 'rgba(14, 165, 233, 0.55)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      });
      // Панель RSI: своя высота и свои отступы шкалы. При 66 px подписи шкалы
      // («100.0», «0.0») обрезались снизу и наезжали на ось времени — видел
      // скриншот (v3.32). 96 px и внутренние поля решают это без правки данных.
      const panes = chart.panes();
      if (panes[1]) panes[1].setHeight(96);
      try {
        chart.priceScale('right', 1).applyOptions({
          scaleMargins: { top: 0.18, bottom: 0.18 },
          borderVisible: false,
        });
      } catch {
        // шкала панели — оформление, без неё RSI всё равно рисуется
      }
      rsiRef.current = rsiSeries;
      rsiFreshRef.current = true;
      setSeriesVersion((v) => v + 1);
    } else if (!showRsi && rsiRef.current) {
      try {
        chart.removeSeries(rsiRef.current);
      } catch {
        // ignore
      }
      rsiRef.current = null;
      setSeriesVersion((v) => v + 1);
    }
  }, [showRsi, chartEpoch]);

  // Переключение «Свечи ↔ Линия» заменяет только основную серию, сохраняя масштаб
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !mainSeriesRef.current) return;
    if (seriesKindRef.current === chartType) return;

    try {
      chart.removeSeries(mainSeriesRef.current);
    } catch {
      // ignore
    }

    const priceFormat = {
      type: 'price' as const,
      precision: decimals,
      minMove: Math.pow(10, -decimals),
    };
    const main =
      chartType === 'candles'
        ? chart.addSeries(CandlestickSeries, {
            upColor: '#10B981',
            downColor: '#EF4444',
            borderUpColor: '#10B981',
            borderDownColor: '#EF4444',
            wickUpColor: '#10B981',
            wickDownColor: '#EF4444',
            priceFormat,
          })
        : chart.addSeries(LineSeries, { color: '#2563EB', lineWidth: 2, priceFormat });

    seriesKindRef.current = chartType;
    mainSeriesRef.current = main;

    const corridorBand = new CorridorBandPrimitive();
    main.attachPrimitive(corridorBand);
    corridorBandRef.current = corridorBand;
    markersPluginRef.current = createSeriesMarkers(
      main as unknown as ISeriesApi<'Candlestick', UTCTimestamp>,
      [],
    );
    plottedRef.current = null;
    setSeriesVersion((v) => v + 1);
  }, [chartType, decimals]);

  // Populate historical candles + indicators + settled forecast markers.
  // После первой отрисовки обновляем только «хвост» (последний и новые бары),
  // чтобы фоновый REST-опрос раз в 15 с не сдвигал историю и не сбрасывал зум.
  useEffect(() => {
    const main = mainSeriesRef.current;
    if (!main || candles.length === 0) return;

    const sorted = [...candles].sort((a, b) => a.time - b.time);
    const dedup: Candle[] = [];
    for (const c of sorted) {
      if (dedup.length === 0 || dedup[dedup.length - 1].time < c.time) {
        dedup.push(c);
      } else {
        dedup[dedup.length - 1] = c;
      }
    }

    const plotKey = `${symbol}|${timeframe}|${chartType}`;
    const prev = plottedRef.current;
    const incremental =
      prev != null &&
      prev.series === main &&
      prev.key === plotKey &&
      prev.candles.length > 0 &&
      dedup.length >= prev.candles.length &&
      prev.candles.every((c, idx) => {
        const n = dedup[idx];
        if (!n || n.time !== c.time) return false;
        // последний бар ещё формируется — его изменения обрабатываются инкрементально
        if (idx === prev.candles.length - 1) return true;
        return n.open === c.open && n.high === c.high && n.low === c.low && n.close === c.close;
      });

    const from = incremental && prev ? Math.max(0, prev.candles.length - 1) : 0;

    /**
     * Основная серия: дописываем хвост, но с подстраховкой.
     *
     * `update()` в lightweight-charts бросает «Cannot update oldest data»,
     * если время меньше последней точки серии. Такое случается, когда снимок
     * приходит с той же или более ранней свечой (переподключение, повторная
     * загрузка после смены таймфрейма). Тогда честнее переложить данные
     * целиком: график важнее экономии на кадре.
     */
    const applySeries = (series: ISeriesApi<'Candlestick'> | ISeriesApi<'Line'> | null, mapFn: (c: Candle) => unknown) => {
      if (!series) return;
      if (!incremental) {
        (series as ISeriesApi<'Candlestick'>).setData(dedup.map(mapFn) as never);
        return;
      }
      try {
        for (let i = from; i < dedup.length; i++) {
          (series as ISeriesApi<'Candlestick'>).update(mapFn(dedup[i]) as never);
        }
      } catch {
        (series as ISeriesApi<'Candlestick'>).setData(dedup.map(mapFn) as never);
      }
    };

    applySeries(
      main,
      chartType === 'candles'
        ? (c) => ({
            time: c.time as UTCTimestamp,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          })
        : (c) => ({ time: c.time as UTCTimestamp, value: c.close }),
    );

    /**
     * Индикаторы (EMA, BB, RSI) — только `setData`.
     *
     * Раньше хвост тоже дописывался по индексам, вычисленным по свечам, но у
     * индикаторов массивы короче: EMA живёт с первой свечи, BB — с 20-й,
     * RSI — с 15-й. Индексы съезжали, `update()` получал более раннее время и
     * падал с «Cannot update oldest data» (поймано аудитом v3.33). Пересчёт
     * нескольких сотен точек раз в 15 секунд дешевле любой такой ошибки.
     */
    const applyLine = (series: ISeriesApi<'Line'> | null, data: { time: UTCTimestamp; value: number }[]) => {
      if (!series) return;
      series.setData(data);
    };

    if (showEma) {
      applyLine(ema9Ref.current, computeEMA(dedup, 9));
      applyLine(ema21Ref.current, computeEMA(dedup, 21));
    } else {
      ema9Ref.current?.setData([]);
      ema21Ref.current?.setData([]);
    }

    if (showBb) {
      const bb = computeBB(dedup, 20, 2);
      applyLine(bbUpRef.current, bb.upper);
      applyLine(bbLowRef.current, bb.lower);
    } else {
      bbUpRef.current?.setData([]);
      bbLowRef.current?.setData([]);
    }

    if (showRsi && rsiRef.current) {
      // RSI — так же целиком: массив начинается с 15-й свечи, индексация по
      // свечам здесь неверна.
      rsiRef.current.setData(computeRSI(dedup, 14));
      rsiFreshRef.current = false;
    }

    // Plot settled forecast markers on nearest candle
    if (markersPluginRef.current && dedup.length > 0) {
      const firstT = dedup[0].time;
      const lastT = dedup[dedup.length - 1].time;
      const symSettled = settledForecasts.filter((f) => f.symbol === symbol).slice(0, 18);

      const markers: SeriesMarker<UTCTimestamp>[] = [];
      for (const f of symSettled) {
        const tsSec = Math.floor((f.settledAt || f.openedAt) / 1000);
        if (tsSec < firstT - 60 || tsSec > lastT + 3600) continue;
        // Find closest candle time
        let closest = dedup[dedup.length - 1].time;
        let bestDiff = Infinity;
        for (const c of dedup) {
          const d = Math.abs(c.time - tsSec);
          if (d < bestDiff) {
            bestDiff = d;
            closest = c.time;
          }
        }
        const won = f.status === 'WON';
        const lost = f.status === 'LOST';
        markers.push({
          time: closest as UTCTimestamp,
          position: f.direction === 'LOWER' ? 'aboveBar' : 'belowBar',
          color: won ? '#10B981' : lost ? '#EF4444' : '#94A3B8',
          shape: f.direction === 'HIGHER' ? 'arrowUp' : f.direction === 'LOWER' ? 'arrowDown' : 'circle',
          text: `${won ? '✓' : lost ? '✕' : '='} ${f.netDelta > 0 ? '+' : ''}${f.netDelta}`,
        });
      }
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      markersPluginRef.current.setMarkers(markers);
    }

    plottedRef.current = { key: plotKey, candles: dedup, series: main };
  }, [
    candles,
    chartType,
    showEma,
    showBb,
    showRsi,
    settledForecasts,
    symbol,
    timeframe,
    seriesVersion,
    chartEpoch,
  ]);

  // Live tick update on the rightmost bar.
  // OHLC формирующейся свечи накапливается по ВСЕМ тикам (ref), а не только
  // по последнему REST-снимку — иначе фитили «прыгают» между опросами.
  useEffect(() => {
    const main = mainSeriesRef.current;
    if (!main || !latestTick || latestTick.symbol !== symbol || candles.length === 0) return;

    const bucketSec =
      timeframe === '15s'
        ? 15
        : timeframe === '1m'
          ? 60
          : timeframe === '5m'
            ? 300
            : timeframe === '15m'
              ? 900
              : 3600;
    const t = Math.floor(latestTick.ts / 1000 / bucketSec) * bucketSec;
    const last = candles[candles.length - 1];
    // Тик старше снимка или старше уже записанной точки — молча пропускаем.
    if (t < last.time) return;
    if (lastSeriesTimeRef.current && t < lastSeriesTimeRef.current) return;

    const price = latestTick.mid;
    let bar = liveBarRef.current;
    if (!bar || bar.time !== t) {
      bar =
        t === last.time
          ? { time: last.time, open: last.open, high: last.high, low: last.low, close: last.close }
          : { time: t, open: price, high: price, low: price, close: price };
    }
    bar.high = Math.max(bar.high, price);
    bar.low = Math.min(bar.low, price);
    bar.close = price;
    liveBarRef.current = bar;

    try {
      if (seriesKindRef.current === 'candles') {
        (main as ISeriesApi<'Candlestick'>).update({
          time: bar.time as UTCTimestamp,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
        });
      } else {
        (main as ISeriesApi<'Line'>).update({ time: bar.time as UTCTimestamp, value: price });
      }
      lastSeriesTimeRef.current = bar.time;
    } catch {
      // Даже если библиотека откажется принять точку, интерфейс не должен падать.
    }
  }, [latestTick, symbol, candles, timeframe, chartType]);

  // Новый REST-снимок свечей авторитетнее накопленного — переинициализируем «живую» свечу
  useEffect(() => {
    liveBarRef.current = null;
    lastSeriesTimeRef.current = candles.length > 0 ? candles[candles.length - 1].time : 0;
  }, [candles, symbol, timeframe]);

  // Второго эффекта «Live tick update» здесь больше нет: он дублировал
  // предыдущий и писал в серию время, не сверяясь с последней точкой. Именно
  // он давал в консоли «Cannot update oldest data» (найдено аудитом v3.33):
  // REST-снимок успевал уйти вперёд, а тик с той же секундой опаздывал.


  // Draw Corridor [L, U] preview lines + Active forecast lines + User S/R Price Levels & Alerts
  useEffect(() => {
    const main = mainSeriesRef.current;
    if (!main) return;

    for (const pl of priceLinesRef.current) {
      try {
        main.removePriceLine(pl);
      } catch {
        // ignore
      }
    }
    priceLinesRef.current = [];

    // Зона [L; U] заливкой + вертикальный маркер ближайшей экспирации
    const bandExpiry =
      activeForecasts
        .filter((f) => f.symbol === symbol)
        .map((f) => f.expiresAt)
        .sort((a, b) => a - b)[0] ?? null;
    corridorBandRef.current?.setState({
      upper: showCorridorOverlay && corridorPreview?.available ? corridorPreview.upper : null,
      lower: showCorridorOverlay && corridorPreview?.available ? corridorPreview.lower : null,
      expiryTime: bandExpiry ? Math.floor(bandExpiry / 1000) : null,
    });

    if (showCorridorOverlay && corridorPreview?.available) {
      priceLinesRef.current.push(
        main.createPriceLine({
          price: corridorPreview.upper,
          color: '#60A5FA',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'U · Коридор',
        }),
        main.createPriceLine({
          price: corridorPreview.lower,
          color: '#60A5FA',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: 'L · Коридор',
        }),
      );
    }

    const symForecasts = activeForecasts.filter((f) => f.symbol === symbol);
    for (const f of symForecasts) {
      if (f.direction === 'CORRIDOR' && f.lowerBound !== null && f.upperBound !== null) {
        priceLinesRef.current.push(
          main.createPriceLine({
            price: f.upperBound,
            color: '#38BDF8',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: `Актив U (${f.stake} б.)`,
          }),
          main.createPriceLine({
            price: f.lowerBound,
            color: '#38BDF8',
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: true,
            title: `Актив L (${f.stake} б.)`,
          }),
        );
      } else {
        priceLinesRef.current.push(
          main.createPriceLine({
            price: f.p0,
            color: f.direction === 'HIGHER' ? '#10B981' : '#EF4444',
            lineWidth: 1,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: `${f.direction === 'HIGHER' ? '↑' : '↓'} ${f.stake} б.`,
          }),
        );
      }
    }

    for (const lvl of symLevels) {
      priceLinesRef.current.push(
        main.createPriceLine({
          price: lvl.price,
          color: lvl.triggered ? '#10B981' : lvl.alertEnabled ? '#F59E0B' : '#A855F7',
          lineWidth: 1,
          lineStyle: LineStyle.LargeDashed,
          axisLabelVisible: true,
          title: lvl.alertEnabled ? (lvl.triggered ? '✓ Алерт' : '🔔 Алерт') : 'Уровень',
        }),
      );
    }
  }, [showCorridorOverlay, corridorPreview, activeForecasts, symLevels, symbol, chartType, seriesVersion, chartEpoch]);

  // Programmatic Zoom helpers (+ / - / reset) complementing native 2-finger pinch-to-zoom
  const zoomChart = (factor: number) => {
    const ts = chartRef.current?.timeScale();
    if (!ts) return;
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const span = range.to - range.from;
    const nextSpan = Math.max(12, Math.min(240, span * factor));
    const right = range.to;
    ts.setVisibleLogicalRange({ from: right - nextSpan, to: right });
  };

  const resetZoom = () => {
    chartRef.current?.timeScale().resetTimeScale();
    chartRef.current?.timeScale().scrollToRealTime();
  };

  const handleOpenLevelDrawer = () => {
    if (!levelDrawerOpen && latestTick) {
      setLevelInput(latestTick.mid.toFixed(decimals));
    }
    setLevelDrawerOpen((v) => !v);
  };

  const handleSubmitLevel = (e: React.FormEvent) => {
    e.preventDefault();
    const p = Number(levelInput.replace(',', '.'));
    if (!Number.isFinite(p) || p <= 0) return;
    onAddLevel(p, levelWithAlert);
    setLevelDrawerOpen(false);
  };

  const timeframes: { id: ChartTimeframe; label: string }[] = [
    { id: '15s', label: '15с' },
    { id: '1m', label: '1м' },
    { id: '5m', label: '5м' },
    { id: '15m', label: '15м' },
    { id: '1h', label: '1ч' },
  ];

  return (
    <section className="chart-shell border-b border-slate-800/80">
      {/* Compact Android Chart Controls Bar */}
      <div className="flex items-center justify-between px-3 py-1.5 gap-1.5 border-b border-slate-800/60 overflow-x-auto no-scrollbar">
        <div className="flex items-center gap-1 shrink-0">
          {timeframes.map((tf) => (
            <button
              key={tf.id}
              type="button"
              onClick={() => onChangeTimeframe(tf.id)}
              className={`flex min-h-7 items-center px-2 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                timeframe === tf.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200 bg-[#131C31]'
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setChartType(chartType === 'candles' ? 'line' : 'candles')}
            className="flex min-h-7 items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-[#131C31] text-slate-300 hover:text-white border border-slate-800 cursor-pointer"
            title="Свечи / Линия"
          >
            {chartType === 'candles' ? (
              <CandlestickChart className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <TrendingUp className="w-3.5 h-3.5 text-blue-400" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowEma((v) => !v)}
            aria-pressed={showEma}
            title="Показать или скрыть EMA 9/21"
            className={`flex min-h-7 items-center px-1.5 py-1 rounded-lg text-[10.5px] font-semibold border transition cursor-pointer ${
              showEma
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : 'bg-[#131C31] text-slate-400 border-slate-800'
            }`}
          >
            EMA
          </button>

          <button
            type="button"
            onClick={() => setShowBb((v) => !v)}
            className={`flex min-h-7 items-center px-1.5 py-1 rounded-lg text-[10.5px] font-semibold border transition cursor-pointer ${
              showBb
                ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40'
                : 'bg-[#131C31] text-slate-400 border-slate-800'
            }`}
          >
            BB
          </button>

          <button
            type="button"
            onClick={() => setShowRsi((v) => !v)}
            aria-pressed={showRsi}
            title="Показать или скрыть RSI 14"
            className={`flex min-h-7 items-center px-1.5 py-1 rounded-lg text-[10.5px] font-semibold border transition cursor-pointer ${
              showRsi
                ? 'bg-violet-500/20 text-violet-300 border-violet-500/45'
                : 'bg-[#131C31] text-slate-400 border-slate-800'
            }`}
          >
            RSI
          </button>

          <button
            type="button"
            onClick={handleOpenLevelDrawer}
            className={`flex min-h-7 min-w-7 items-center justify-center gap-0.5 px-1.5 py-1 rounded-lg text-[10.5px] font-semibold border transition cursor-pointer ${
              levelDrawerOpen || symLevels.length > 0
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                : 'bg-[#131C31] text-slate-400 border-slate-800'
            }`}
            title="Горизонтальный уровень и ценовой алерт"
          >
            <Bell className="w-3 h-3" />
            {symLevels.length > 0 ? symLevels.length : ''}
          </button>

          <button
            type="button"
            onClick={() => zoomChart(1.35)}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#131C31] text-slate-300 border border-slate-800 cursor-pointer"
            title="Отдалить (или свести 2 пальца)"
            aria-label="Отдалить график"
          >
            <Minus className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => zoomChart(0.72)}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#131C31] text-slate-300 border border-slate-800 cursor-pointer"
            title="Приблизить (или развести 2 пальца)"
            aria-label="Приблизить график"
          >
            <Plus className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={resetZoom}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#131C31] text-slate-400 hover:text-white border border-slate-800 cursor-pointer"
            title="Сбросить масштаб"
            aria-label="Сбросить масштаб графика"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
      </div>

      <details className="group border-b border-slate-800/60 px-3 py-1.5 text-[10.5px] text-slate-400">
        <summary className="min-h-7 cursor-pointer list-none font-semibold text-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
          Что показывают EMA, RSI и BB?
        </summary>
        <div className="space-y-1.5 pb-1.5 pt-1 leading-relaxed">
          <p><strong className="text-slate-200">EMA 9/21</strong> — две средние цены закрытия; EMA 9 быстрее реагирует на новые свечи, EMA 21 сглаживает движение.</p>
          <p><strong className="text-slate-200">RSI 14</strong> сравнивает недавние подъёмы и снижения в шкале от 0 до 100. Значения выше 70 или ниже 30 описывают сильное движение, но не гарантируют разворот.</p>
          <p><strong className="text-slate-200">BB</strong> — полосы вокруг средней цены, ширина которых меняется вместе с волатильностью.</p>
          <p className="text-slate-500">Индикаторы описывают прошлые котировки и могут запаздывать; это учебные инструменты, а не готовые рекомендации.</p>
        </div>
      </details>

      {/* Inline Support/Resistance Level & Price Alert Bar */}
      {(levelDrawerOpen || symLevels.length > 0) && (
        <div className="px-3 py-1.5 bg-[#0F172A] border-b border-slate-800/80 space-y-1.5">
          {levelDrawerOpen && (
            <form onSubmit={handleSubmitLevel} className="flex items-center gap-1.5">
              <input
                type="number"
                step="any"
                value={levelInput}
                onChange={(e) => setLevelInput(e.target.value)}
                placeholder="Цена уровня"
                aria-label="Цена уровня"
                inputMode="decimal"
                className="w-28 min-h-9 bg-[#0B1120] border border-slate-700 focus:border-amber-500 rounded-lg px-2 py-1 text-xs font-mono text-white focus:outline-none tabular-nums"
              />
              <button
                type="button"
                onClick={() => setLevelWithAlert((v) => !v)}
                className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold border cursor-pointer ${
                  levelWithAlert
                    ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                    : 'bg-[#131C31] border-slate-700 text-slate-400'
                }`}
              >
                {levelWithAlert ? <Bell className="w-3 h-3" /> : <BellOff className="w-3 h-3" />}
                Алерт
              </button>
              <button
                type="submit"
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-[11px] font-bold text-white cursor-pointer"
              >
                + Линия
              </button>
            </form>
          )}

          {symLevels.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {symLevels.map((lvl) => (
                <div
                  key={lvl.id}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-mono tabular-nums shrink-0 ${
                    lvl.triggered
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : lvl.alertEnabled
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                        : 'bg-purple-500/15 border-purple-500/40 text-purple-200'
                  }`}
                >
                  {/* Цели нажатия: на телефоне крестик 10 px не попадался пальцем. */}
                  <button
                    type="button"
                    onClick={() => onToggleLevelAlert(lvl.id)}
                    className="flex h-7 w-6 items-center justify-center cursor-pointer"
                    title="Вкл/выкл звуковой алерт"
                    aria-label={lvl.alertEnabled ? 'Выключить оповещение уровня' : 'Включить оповещение уровня'}
                    aria-pressed={lvl.alertEnabled}
                  >
                    {lvl.alertEnabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5 opacity-60" />}
                  </button>
                  <span>{lvl.price.toFixed(decimals)}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveLevel(lvl.id)}
                    className="flex h-7 w-6 items-center justify-center opacity-70 hover:opacity-100 cursor-pointer"
                    title="Удалить уровень"
                    aria-label="Удалить уровень"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Live Canvas Container with touch-action: none so 2-finger pinch zooms chart smoothly */}
      <div className={`relative w-full transition-all ${showRsi ? 'h-[336px] sm:h-[356px]' : 'h-[245px] sm:h-[265px]'}`}>
        {/* Тёмно-синий градиент за графиком (v3.39): canvas прозрачный,
            поэтому градиент виден сквозь него. Слой первый и без z-index,
            canvas — relative и позже в DOM, поэтому свечи поверх градиента. */}
        <div className="chart-glow pointer-events-none absolute inset-0" aria-hidden="true" />
        <div ref={containerRef} className="relative w-full h-full touch-none" />

        {/* Live Interactive OHLC Crosshair Legend OR Bid/Ask */}
        <div className="pointer-events-none absolute top-1.5 left-2.5 right-14 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-2 text-[10px] text-slate-400 bg-[#0B1120]/80 px-2 py-0.5 rounded-md backdrop-blur-xs tabular-nums font-mono truncate">
            {hoverOhlc ? (
              <>
                <span>O <strong className="text-slate-200">{hoverOhlc.open.toFixed(decimals)}</strong></span>
                <span>H <strong className="text-emerald-400">{hoverOhlc.high.toFixed(decimals)}</strong></span>
                <span>L <strong className="text-rose-400">{hoverOhlc.low.toFixed(decimals)}</strong></span>
                <span>C <strong className="text-white">{hoverOhlc.close.toFixed(decimals)}</strong></span>
              </>
            ) : latestTick ? (
              <>
                <span>Bid <strong className="text-slate-200">{latestTick.bid.toFixed(decimals)}</strong></span>
                <span>Ask <strong className="text-slate-200">{latestTick.ask.toFixed(decimals)}</strong></span>
              </>
            ) : null}
          </div>

          {techPulse && (
            <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold shrink-0 tabular-nums ${techPulse.tone}`}>
              RSI {techPulse.rsi.toFixed(0)} · {techPulse.label}
            </span>
          )}
        </div>

        {/* Раньше здесь стояла строка «Pinch-to-Zoom 2 пальцами · Lightweight
            Charts · источник» — отладочный текст, который на телефоне
            переносился и обрезался. Теперь это спокойная подпись источника. */}
        {/* В левом нижнем углу канваса библиотека рисует логотип TradingView —
            это требование её лицензии, убрать его нельзя. Подпись сдвинута
            вправо, чтобы не наезжать на логотип. */}
        <div className="pointer-events-none absolute bottom-1 left-16 right-12 flex items-center justify-between gap-2 text-[9px] text-slate-500/70">
          <span className="truncate">
            {latestTick?.source ? `котировки: ${latestTick.source}` : 'ожидание котировок'}
          </span>
          <span className="shrink-0">щипок — масштаб</span>
        </div>
      </div>
    </section>
  );
};
