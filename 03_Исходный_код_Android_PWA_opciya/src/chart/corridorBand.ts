/**
 * Примитив графика: полупрозрачная зона коридора [L; U] и вертикальный маркер
 * времени экспирации активного прогноза (Этап 3).
 *
 * Сделано как custom primitive Lightweight Charts v5, поэтому не требует
 * пересоздания графика и не ломает зум/pinch: примитив рисуется поверх
 * канваса при каждом кадре, координаты берутся у самой серии.
 */
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';

export interface CorridorBandState {
  /** Верхняя граница коридора (null — не рисовать зону) */
  upper: number | null;
  /** Нижняя граница коридора */
  lower: number | null;
  /** Время экспирации активного прогноза, сек UTC (null — не рисовать) */
  expiryTime: number | null;
}

const EMPTY: CorridorBandState = { upper: null, lower: null, expiryTime: null };

/**
 * Минимальный контракт канвас-скоупа FancyCanvas (сам тип библиотека не экспортирует).
 * Описываем только то, что используем: контекст, размеры и пиксельные коэффициенты.
 */
interface BitmapScope {
  context: CanvasRenderingContext2D;
  bitmapSize: { width: number; height: number };
  verticalPixelRatio: number;
  horizontalPixelRatio: number;
}

interface CanvasTarget {
  useBitmapCoordinateSpace(callback: (scope: BitmapScope) => void): void;
}

class BandRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly owner: CorridorBandPrimitive) {}

  draw(target: CanvasTarget): void {
    const series = this.owner.seriesApi;
    const chart = this.owner.chartApi;
    if (!series) return;
    const state = this.owner.state;

    target.useBitmapCoordinateSpace((scope) => {
      const ctx = scope.context;
      const width = scope.bitmapSize.width;
      const height = scope.bitmapSize.height;
      const vRatio = scope.verticalPixelRatio;
      const hRatio = scope.horizontalPixelRatio;

      if (state.upper !== null && state.lower !== null) {
        const yUpper = series.priceToCoordinate(state.upper);
        const yLower = series.priceToCoordinate(state.lower);
        if (yUpper !== null && yLower !== null) {
          const top = Math.min(yUpper, yLower) * vRatio;
          const bottom = Math.max(yUpper, yLower) * vRatio;
          ctx.fillStyle = 'rgba(96, 165, 250, 0.12)';
          ctx.fillRect(0, top, width, Math.max(0, bottom - top));

          ctx.strokeStyle = 'rgba(96, 165, 250, 0.45)';
          ctx.lineWidth = Math.max(1, vRatio);
          ctx.beginPath();
          ctx.moveTo(0, top);
          ctx.lineTo(width, top);
          ctx.moveTo(0, bottom);
          ctx.lineTo(width, bottom);
          ctx.stroke();
        }
      }

      if (state.expiryTime !== null && chart) {
        const x = chart.timeScale().timeToCoordinate(state.expiryTime as Time);
        if (x !== null) {
          const px = x * hRatio;
          ctx.save();
          ctx.setLineDash([4 * hRatio, 4 * hRatio]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
          ctx.lineWidth = Math.max(1, hRatio);
          ctx.beginPath();
          ctx.moveTo(px, 0);
          ctx.lineTo(px, height);
          ctx.stroke();
          ctx.restore();
        }
      }
    });
  }
}

class BandView implements IPrimitivePaneView {
  private readonly rendererInstance: BandRenderer;

  constructor(owner: CorridorBandPrimitive) {
    this.rendererInstance = new BandRenderer(owner);
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'bottom';
  }

  renderer(): IPrimitivePaneRenderer {
    return this.rendererInstance;
  }
}

class ExpiryView implements IPrimitivePaneView {
  private readonly rendererInstance: BandRenderer;

  constructor(owner: CorridorBandPrimitive) {
    this.rendererInstance = new BandRenderer(owner);
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer {
    return this.rendererInstance;
  }
}

export class CorridorBandPrimitive implements ISeriesPrimitive<Time> {
  public chartApi: IChartApi | null = null;
  public seriesApi: ISeriesApi<SeriesType> | null = null;
  public state: CorridorBandState = { ...EMPTY };

  private requestUpdateFn: (() => void) | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    this.views = [new BandView(this), new ExpiryView(this)];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chartApi = param.chart;
    this.seriesApi = param.series as ISeriesApi<SeriesType>;
    this.requestUpdateFn = param.requestUpdate;
  }

  detached(): void {
    this.chartApi = null;
    this.seriesApi = null;
    this.requestUpdateFn = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** Обновляет данные и просит библиотеку перерисовать слой. */
  setState(next: Partial<CorridorBandState>): void {
    const merged: CorridorBandState = { ...this.state, ...next };
    if (
      merged.upper === this.state.upper &&
      merged.lower === this.state.lower &&
      merged.expiryTime === this.state.expiryTime
    ) {
      return;
    }
    this.state = merged;
    this.requestUpdateFn?.();
  }
}
