import type {
  IChartApi,
  IPaneApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';

export type ChartOverlayLivePriceRenderer = (
  target: CanvasRenderingTarget2D,
  series: ISeriesApi<SeriesType>,
) => void;

export interface ChartOverlayGeometryPrimitiveOptions {
  clipToPane?: boolean;
}

export interface ChartPaneViewportSize {
  width: number;
  height: number;
}

export interface ChartPaneLayout {
  paneIndex: number;
  top: number;
  height: number;
  width: number;
  priceScaleWidth: number;
  primarySeries: ISeriesApi<SeriesType> | null;
}

export type DrawingPaneCanvasRenderer = (
  target: CanvasRenderingTarget2D,
  series: ISeriesApi<SeriesType> | null,
  paneIndex: number,
) => void;

export interface DrawingPanePrimitiveOptions {
  paneIndex: number;
  onViewportChange?: (paneIndex: number, size: ChartPaneViewportSize) => void;
  renderCanvas?: DrawingPaneCanvasRenderer;
  clipToPane?: boolean;
}

/**
 * Execute canvas drawing strictly inside a clip rectangle bounded by the owning
 * LWC pane's viewport dimensions so canvas primitives cannot bleed onto adjacent panes.
 */
export function withPaneCanvasClip<T>(
  target: CanvasRenderingTarget2D,
  draw: () => T,
): T {
  if (typeof target?.useBitmapCoordinateSpace === 'function') {
    return target.useBitmapCoordinateSpace(({ context, bitmapSize }) => {
      if (
        bitmapSize &&
        typeof context?.beginPath === 'function' &&
        typeof context?.rect === 'function' &&
        typeof context?.clip === 'function'
      ) {
        context.beginPath();
        context.rect(0, 0, Math.max(0, bitmapSize.width), Math.max(0, bitmapSize.height));
        context.clip();
      }
      return draw();
    });
  }
  if (typeof target?.useMediaCoordinateSpace === 'function') {
    return target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      if (
        mediaSize &&
        typeof context?.beginPath === 'function' &&
        typeof context?.rect === 'function' &&
        typeof context?.clip === 'function'
      ) {
        context.beginPath();
        context.rect(0, 0, Math.max(0, mediaSize.width), Math.max(0, mediaSize.height));
        context.clip();
      }
      return draw();
    });
  }
  return draw();
}

function normalizeNonNegativeInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function safePriceScaleWidth(
  chart: IChartApi,
  pane?: IPaneApi<Time> | null,
  paneIndex = 0,
): number {
  try {
    const paneScaleWidth = pane && typeof (pane as { priceScale?: (id: string) => { width(): number } }).priceScale === 'function'
      ? (pane as { priceScale: (id: string) => { width(): number } }).priceScale('right').width()
      : undefined;
    if (typeof paneScaleWidth === 'number' && Number.isFinite(paneScaleWidth)) {
      return Math.max(0, paneScaleWidth);
    }
  } catch {
    // Fall back to chart-level priceScale query on panes without a right scale.
  }

  try {
    if (typeof chart.priceScale === 'function') {
      const chartScaleFn = chart.priceScale as unknown as (id: string, p?: number) => { width(): number };
      const width = paneIndex > 0
        ? chartScaleFn.call(chart, 'right', paneIndex)?.width?.()
        : chartScaleFn.call(chart, 'right')?.width?.();
      if (typeof width === 'number' && Number.isFinite(width)) {
        return Math.max(0, width);
      }
    }
  } catch {
    // Minimal mock charts or torn-down instances may omit priceScale('right').
  }
  return 0;
}

function safeTimeScaleHeight(chart: IChartApi): number {
  try {
    if (typeof chart.timeScale === 'function') {
      const h = chart.timeScale()?.height?.();
      if (typeof h === 'number' && Number.isFinite(h)) {
        return Math.max(0, h);
      }
    }
  } catch {
    // Ignore disposed chart timeScale reads.
  }
  return 0;
}

/** Resolve the owning LWC v5 pane index for a series, defaulting to Pane 0. */
export function resolveSeriesPaneIndex(
  series: ISeriesApi<SeriesType> | null | undefined,
  chart?: IChartApi | null,
): number {
  if (!series) return 0;
  try {
    const pane = typeof (series as { getPane?: () => IPaneApi<Time> }).getPane === 'function'
      ? (series as { getPane: () => IPaneApi<Time> }).getPane()
      : null;
    if (pane && typeof pane.paneIndex === 'function') {
      return normalizeNonNegativeInt(pane.paneIndex());
    }
  } catch {
    // Fallback to chart.panes() inspection below.
  }

  try {
    if (chart && typeof (chart as { panes?: () => IPaneApi<Time>[] }).panes === 'function') {
      const panes = (chart as { panes: () => IPaneApi<Time>[] }).panes();
      for (let i = 0; i < panes.length; i += 1) {
        const pane = panes[i];
        const paneSeries = typeof pane?.getSeries === 'function' ? pane.getSeries() : [];
        if (paneSeries.includes(series)) {
          return typeof pane.paneIndex === 'function' ? normalizeNonNegativeInt(pane.paneIndex()) : i;
        }
      }
    }
  } catch {
    // Ignore mock charts without panes().
  }

  return 0;
}

function selectPrimarySeriesForPane(
  pane: IPaneApi<Time> | null | undefined,
  paneIndex: number,
  fallbackSeries: ISeriesApi<SeriesType> | null | undefined,
  fallbackPaneIndex: number,
): ISeriesApi<SeriesType> | null {
  const paneSeries: ISeriesApi<SeriesType>[] = (() => {
    try {
      return pane && typeof pane.getSeries === 'function'
        ? (pane.getSeries() as ISeriesApi<SeriesType>[])
        : [];
    } catch {
      return [];
    }
  })();

  if (fallbackSeries && paneIndex === fallbackPaneIndex) {
    if (paneSeries.length === 0 || paneSeries.includes(fallbackSeries)) {
      return fallbackSeries;
    }
  }

  if (paneSeries.length === 0) {
    return paneIndex === fallbackPaneIndex ? (fallbackSeries ?? null) : null;
  }

  // Prefer a visible non-volume primary series so helper series (e.g. grid host / volume overlay)
  // mounted earlier on Pane 0 never shadow the real oscillator or price series.
  for (const candidate of paneSeries) {
    try {
      const opts = typeof candidate.options === 'function'
        ? (candidate.options() as { visible?: boolean; priceScaleId?: string } | undefined)
        : undefined;
      if (opts?.visible !== false && opts?.priceScaleId !== 'volume') {
        return candidate;
      }
    } catch {
      return candidate;
    }
  }

  for (const candidate of paneSeries) {
    try {
      const opts = typeof candidate.options === 'function'
        ? (candidate.options() as { visible?: boolean } | undefined)
        : undefined;
      if (opts?.visible !== false) {
        return candidate;
      }
    } catch {
      return candidate;
    }
  }

  return paneSeries[0] ?? null;
}

/**
 * Resolve viewport geometry and primary series for every active LWC v5 pane.
 * Falls back cleanly to a single Pane 0 layout on legacy single-pane / mock charts.
 */
export function resolveChartPaneLayouts(
  chart: IChartApi | null | undefined,
  fallbackSeries: ISeriesApi<SeriesType> | null | undefined,
  containerWidth: number,
  containerHeight: number,
  containerElement?: HTMLElement | null,
): ChartPaneLayout[] {
  const safeContainerW = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0;
  const safeContainerH = Number.isFinite(containerHeight) ? Math.max(0, containerHeight) : 0;
  if (!chart) return [];

  const panesApi = typeof (chart as { panes?: () => IPaneApi<Time>[] }).panes === 'function'
    ? (() => {
        try {
          return (chart as { panes: () => IPaneApi<Time>[] }).panes() ?? [];
        } catch {
          return [];
        }
      })()
    : [];

  if (panesApi.length === 0) {
    const priceScaleWidth = safePriceScaleWidth(chart, null, 0);
    const timeScaleHeight = safeTimeScaleHeight(chart);
    return [{
      paneIndex: 0,
      top: 0,
      height: Math.max(0, safeContainerH - timeScaleHeight),
      width: Math.max(0, safeContainerW - priceScaleWidth),
      priceScaleWidth,
      primarySeries: fallbackSeries ?? null,
    }];
  }

  const timeScaleHeight = safeTimeScaleHeight(chart);
  const fallbackPaneIndex = resolveSeriesPaneIndex(fallbackSeries, chart);
  const paneSizeFn = typeof (chart as { paneSize?: (index?: number) => { width: number; height: number } }).paneSize === 'function'
    ? (chart as { paneSize: (index?: number) => { width: number; height: number } }).paneSize.bind(chart)
    : null;

  const containerRect = containerElement && typeof containerElement.getBoundingClientRect === 'function'
    ? containerElement.getBoundingClientRect()
    : null;

  const prelim = panesApi.map((pane, idx) => {
    const paneIndex = typeof pane?.paneIndex === 'function'
      ? normalizeNonNegativeInt(pane.paneIndex())
      : idx;
    const priceScaleWidth = safePriceScaleWidth(chart, pane, paneIndex);
    let reportedSize: { width: number; height: number } | null = null;
    if (paneSizeFn) {
      try {
        reportedSize = paneSizeFn(paneIndex);
      } catch {
        reportedSize = null;
      }
    }
    const rawPaneHeight = typeof pane?.getHeight === 'function'
      ? pane.getHeight()
      : reportedSize?.height;
    const height = typeof rawPaneHeight === 'number' && Number.isFinite(rawPaneHeight)
      ? Math.max(0, rawPaneHeight)
      : Math.max(0, safeContainerH - timeScaleHeight);

    const fallbackPlotWidth = Math.max(0, safeContainerW - priceScaleWidth);
    const reportedWidth = reportedSize && Number.isFinite(reportedSize.width) && reportedSize.width > 0
      ? reportedSize.width
      : 0;
    const width = safeContainerW > 0
      ? (reportedWidth > 0 ? Math.min(reportedWidth, fallbackPlotWidth || reportedWidth) : fallbackPlotWidth)
      : reportedWidth;

    let domTop: number | null = null;
    try {
      const paneEl = typeof pane?.getHTMLElement === 'function' ? pane.getHTMLElement() : null;
      if (paneEl && containerElement && containerRect && paneEl !== containerElement) {
        const paneRect = paneEl.getBoundingClientRect();
        const relTop = paneRect.top - containerRect.top;
        if (
          Number.isFinite(paneRect.height) &&
          paneRect.height > 0 &&
          Math.abs(paneRect.height - height) <= 2 &&
          Number.isFinite(relTop) &&
          (idx === 0 || relTop > 0)
        ) {
          domTop = Math.max(0, relTop);
        }
      }
    } catch {
      domTop = null;
    }

    return {
      paneIndex,
      height,
      width,
      priceScaleWidth,
      domTop,
      primarySeries: selectPrimarySeriesForPane(pane, paneIndex, fallbackSeries, fallbackPaneIndex),
    };
  });

  const sumHeights = prelim.reduce((sum, item) => sum + item.height, 0);
  const availablePlotHeight = safeContainerH > 0 ? Math.max(sumHeights, safeContainerH - timeScaleHeight) : sumHeights;
  const remainingGap = prelim.length > 1 ? Math.max(0, availablePlotHeight - sumHeights) : 0;
  const avgGap = prelim.length > 1 ? remainingGap / (prelim.length - 1) : 0;
  const inferredSeparatorHeight = avgGap > 0 && avgGap <= 4 ? avgGap : 0;

  let cursorTop = 0;
  return prelim.map((item, idx) => {
    const resolvedTop = item.domTop !== null && (idx === 0 || item.domTop >= cursorTop - 0.5)
      ? item.domTop
      : cursorTop;
    cursorTop = resolvedTop + item.height + (idx < prelim.length - 1 ? inferredSeparatorHeight : 0);
    return {
      paneIndex: item.paneIndex,
      top: resolvedTop,
      height: item.height,
      width: item.width,
      priceScaleWidth: item.priceScaleWidth,
      primarySeries: item.primarySeries,
    };
  });
}

/** Find the pane layout whose vertical span [top, top + height) contains container Y. */
export function resolveChartPaneLayoutAtY(
  layouts: readonly ChartPaneLayout[],
  y: number,
): ChartPaneLayout | null {
  if (!Number.isFinite(y) || layouts.length === 0) return null;
  for (const layout of layouts) {
    if (y >= layout.top && y < layout.top + layout.height) {
      return layout;
    }
  }
  return null;
}

/**
 * Series primitive attached per pane to detect pane resize / addPane viewport
 * transitions inside Lightweight Charts' render frame and keep canvas overlays
 * strictly clipped to the owning pane's viewport bounds.
 */
export class DrawingPanePrimitive implements ISeriesPrimitive<Time> {
  private attachedToPane = false;
  private attachedSeries: ISeriesApi<SeriesType> | null = null;
  private requestUpdateFn: (() => void) | null = null;
  private lastViewport: ChartPaneViewportSize | null = null;
  private pendingViewportNotify = false;

  private readonly paneRenderer: IPrimitivePaneRenderer = {
    draw: (target: CanvasRenderingTarget2D) => {
      if (!this.attachedToPane) return;
      this.detectViewportChange(target);
      if (this.pendingViewportNotify) {
        this.pendingViewportNotify = false;
        if (this.lastViewport) {
          this.options.onViewportChange?.(this.options.paneIndex, this.lastViewport);
        }
      }
      if (this.options.renderCanvas) {
        const invoke = () => {
          this.options.renderCanvas?.(target, this.attachedSeries, this.options.paneIndex);
        };
        if (this.options.clipToPane !== false) {
          withPaneCanvasClip(target, invoke);
        } else {
          invoke();
        }
      }
    },
  };

  private readonly views: readonly IPrimitivePaneView[] = [{
    zOrder: () => 'top',
    renderer: () => this.paneRenderer,
  }];

  constructor(private readonly options: DrawingPanePrimitiveOptions) {}

  get paneIndex(): number {
    return this.options.paneIndex;
  }

  attached(param?: SeriesAttachedParameter<Time>): void {
    this.attachedToPane = true;
    this.attachedSeries = (param?.series as ISeriesApi<SeriesType> | undefined) ?? null;
    this.requestUpdateFn = param?.requestUpdate ?? null;
    this.pendingViewportNotify = false;
  }

  detached(): void {
    this.attachedToPane = false;
    this.attachedSeries = null;
    this.requestUpdateFn = null;
    this.lastViewport = null;
    this.pendingViewportNotify = false;
  }

  requestUpdate(): void {
    if (!this.attachedToPane) return;
    try {
      this.requestUpdateFn?.();
    } catch {
      // Ignore disposed chart updates.
    }
  }

  updateAllViews(): void {
    // Re-check pane dimensions during the next draw frame.
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private detectViewportChange(target: CanvasRenderingTarget2D): void {
    let nextSize: ChartPaneViewportSize | null = null;
    if (typeof target?.useMediaCoordinateSpace === 'function') {
      target.useMediaCoordinateSpace(({ mediaSize }) => {
        if (mediaSize && Number.isFinite(mediaSize.width) && Number.isFinite(mediaSize.height)) {
          nextSize = { width: mediaSize.width, height: mediaSize.height };
        }
      });
    } else if (typeof target?.useBitmapCoordinateSpace === 'function') {
      target.useBitmapCoordinateSpace(({ mediaSize, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
        const width = mediaSize?.width ?? (bitmapSize.width / (horizontalPixelRatio || 1));
        const height = mediaSize?.height ?? (bitmapSize.height / (verticalPixelRatio || 1));
        if (Number.isFinite(width) && Number.isFinite(height)) {
          nextSize = { width, height };
        }
      });
    }

    if (!nextSize) return;
    const prev = this.lastViewport;
    if (!prev) {
      this.lastViewport = nextSize;
      return;
    }
    if (
      Math.abs(prev.width - nextSize.width) > 0.5 ||
      Math.abs(prev.height - nextSize.height) > 0.5
    ) {
      this.lastViewport = nextSize;
      this.pendingViewportNotify = true;
    }
  }
}

/**
 * Reproject DOM overlays and paint the live bid price line inside the exact
 * same Lightweight Charts canvas frame as the forming candle so price line and
 * live candle move in lockstep on every tick, DPI scale, and platform.
 */
export class ChartOverlayGeometryPrimitive implements ISeriesPrimitive<Time> {
  private attachedToChart = false;
  private dirty = true;
  private attachedSeries: ISeriesApi<SeriesType> | null = null;
  private requestUpdateFn: (() => void) | null = null;
  private readonly paneRenderer: IPrimitivePaneRenderer = {
    draw: (target: CanvasRenderingTarget2D) => {
      if (!this.attachedToChart) return;
      if (this.dirty) {
        this.dirty = false;
        this.repaintGeometry();
      }
      if (this.attachedSeries && this.renderLivePrice) {
        if (this.options?.clipToPane) {
          withPaneCanvasClip(target, () => {
            this.renderLivePrice?.(target, this.attachedSeries!);
          });
        } else {
          this.renderLivePrice(target, this.attachedSeries);
        }
      }
    },
  };
  private readonly views: readonly IPrimitivePaneView[] = [{
    zOrder: () => 'top',
    renderer: () => this.paneRenderer,
  }];

  constructor(
    private readonly repaintGeometry: () => void,
    private readonly renderLivePrice?: ChartOverlayLivePriceRenderer,
    private readonly options?: ChartOverlayGeometryPrimitiveOptions,
  ) {}

  attached(param?: SeriesAttachedParameter<Time>): void {
    this.attachedToChart = true;
    this.dirty = true;
    this.attachedSeries = (param?.series as ISeriesApi<SeriesType> | undefined) ?? null;
    this.requestUpdateFn = param?.requestUpdate ?? null;
  }

  detached(): void {
    this.attachedToChart = false;
    this.attachedSeries = null;
    this.requestUpdateFn = null;
  }

  requestUpdate(): void {
    if (!this.attachedToChart) return;
    this.dirty = true;
    try {
      this.requestUpdateFn?.();
    } catch {
      // Ignore disposed chart updates.
    }
  }

  updateAllViews(): void {
    this.dirty = true;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }
}
