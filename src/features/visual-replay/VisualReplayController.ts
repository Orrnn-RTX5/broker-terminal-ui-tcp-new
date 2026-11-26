import {
  createSeriesMarkers,
  LineStyle,
  type CandlestickData,
  type CreatePriceLineOptions,
  type IChartApi,
  type IPriceLine,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type ISeriesPrimitive,
  type LineData,
  type LineWidth,
  type PrimitivePaneViewZOrder,
  type SeriesAttachedParameter,
  type SeriesMarker,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';

export const REPLAY_ROW_HEIGHT = 30;
export const REPLAY_JOURNAL_RING_CAPACITY = 50_000;
export const REPLAY_UI_THROTTLE_MS = 100; // 10 Hz bottom tabs cap
export const REPLAY_MAX_PRICE_LINE_POOL = 128;
export const VISUAL_REPLAY_SPEED_PRESETS = [1, 2, 5, 10, 25, 50, 100] as const;

export type VisualReplayPlaybackStatus = 'idle' | 'playing' | 'paused' | 'completed';
export type VisualReplayTabId = 'trade' | 'history' | 'operations' | 'journal';
export type VisualReplayHistoryViewMode = 'positions' | 'deals' | 'orders' | 'orders-and-deals';
export type VisualReplayJournalLevel = 'info' | 'trade' | 'warn' | 'error' | 'debug';
export type VisualPriceLineKind = 'bid' | 'ask' | 'entry' | 'sl' | 'tp' | 'pending';

export interface VisualReplayBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface VisualPriceLineSpec {
  id: string;
  kind: VisualPriceLineKind;
  price: number;
  side?: 'BUY' | 'SELL';
  title?: string;
  lineStyle?: LineStyle;
  lineWidth?: LineWidth;
  axisLabelVisible?: boolean;
}

export interface VisualTradeMarkerDelta {
  id: string;
  time: number;
  side: 'BUY' | 'SELL';
  lifecycle: 'open' | 'close';
  price: number;
  text?: string;
  ticket?: number;
}

export interface VisualConnectorDelta {
  id: string;
  ticket: number;
  symbol?: string;
  side: 'BUY' | 'SELL';
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  profit: number;
}

export interface VisualReplayPosition {
  ticket: number;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  openTime: number;
  openPrice: number;
  currentPrice: number;
  sl: number;
  tp: number;
  swap: number;
  commission: number;
  profit: number;
  magicNumber?: number;
  comment?: string;
  digits?: number;
}

export interface VisualReplayDeal {
  ticket: number;
  orderTicket: number;
  positionId: number;
  time: number;
  symbol: string;
  type: 'buy' | 'sell' | 'balance' | 'commission' | 'swap';
  direction: 'in' | 'out' | 'in/out' | 'balance';
  volume: number;
  price: number;
  sl?: number;
  tp?: number;
  commission: number;
  swap: number;
  fee?: number;
  profit: number;
  magicNumber?: number;
  comment?: string;
  digits?: number;
}

export interface VisualReplayOrder {
  ticket: number;
  openTime: number;
  closeTime?: number;
  symbol: string;
  type: string;
  volumeRequested: number;
  volumeFilled: number;
  price: number;
  sl?: number;
  tp?: number;
  state: 'filled' | 'cancelled' | 'expired' | 'rejected' | 'partial' | 'placed';
  magicNumber?: number;
  comment?: string;
  digits?: number;
}

export interface VisualReplayOperation {
  id: string;
  time: number;
  ticket?: number;
  action: string;
  symbol: string;
  volume?: number;
  price?: number;
  status: 'ok' | 'rejected' | 'requote' | 'warning';
  details: string;
}

export interface VisualReplayJournalInput {
  id?: string;
  time: number;
  level: VisualReplayJournalLevel;
  source: string;
  message: string;
}

export interface VisualReplayJournalEntry extends VisualReplayJournalInput {
  seq: number;
  id: string;
}

export interface VisualReplayAccountSnapshot {
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number;
  floatingPnL: number;
  currency: string;
  currencyDigits?: number;
}

/**
 * Compact TypedArray packet emitted by the Strategy Tester worker.
 * - `bars`: Float64Array stride 6 -> [timeSec, open, high, low, close, volume]
 * - `priceLevels`: Float64Array stride 4 -> [kindCode, price, ticket, sideCode]
 *   where kindCode: 0=bid, 1=ask, 2=entry, 3=sl, 4=tp, 5=pending; sideCode: 0=BUY, 1=SELL
 */
export interface VisualFrameDelta {
  seq: number;
  replayTimeMs: number;
  bid?: number;
  ask?: number;
  bars?: Float64Array;
  barFlags?: Uint8Array;
  priceLevels?: Float64Array;
  priceLineSpecs?: readonly VisualPriceLineSpec[];
  markers?: readonly VisualTradeMarkerDelta[];
  connectors?: readonly VisualConnectorDelta[];
  account?: VisualReplayAccountSnapshot;
  positions?: readonly VisualReplayPosition[];
  deals?: readonly VisualReplayDeal[];
  orders?: readonly VisualReplayOrder[];
  operations?: readonly VisualReplayOperation[];
  journalEntries?: readonly VisualReplayJournalInput[];
  progress?: number;
  completed?: boolean;
}

export type VisualReplayCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'step_bar' }
  | { type: 'step_tick' }
  | { type: 'set_speed'; speed: number }
  | { type: 'skip_to_date'; targetTimeMs: number }
  | { type: 'close' };

export interface VisualReplayPalette {
  buy: string;
  sell: string;
  info: string;
  warning: string;
  primary: string;
  textPrimary: string;
  textInverse: string;
}

export interface VisualReplayPlaybackState {
  status: VisualReplayPlaybackStatus;
  speed: number;
  replayTimeMs: number;
  bid: number | null;
  ask: number | null;
  progress: number;
  symbol: string;
  timeframe: string;
  disposed: boolean;
}

export interface VisualReplayUiSnapshot {
  playback: VisualReplayPlaybackState;
  account: VisualReplayAccountSnapshot;
  positions: readonly VisualReplayPosition[];
  closedPositions: readonly VisualReplayPosition[];
  deals: readonly VisualReplayDeal[];
  orders: readonly VisualReplayOrder[];
  operations: readonly VisualReplayOperation[];
  journalVersion: number;
  journalCount: number;
}

export interface VisualReplayMetrics {
  enqueuedPackets: number;
  rafFlushes: number;
  seriesUpdateCalls: number;
  seriesSetDataCalls: number;
  priceLineCreateCalls: number;
  priceLineReuseCalls: number;
  markerSyncCalls: number;
  uiThrottleEmissions: number;
}

export interface VisualReplayChartAttachmentOptions {
  volumeSeries?: ISeriesApi<SeriesType> | null;
  markersFactory?: typeof createSeriesMarkers;
  palette?: Partial<VisualReplayPalette>;
}

export interface VisualReplayControllerOptions {
  symbol?: string;
  timeframe?: string;
  initialSpeed?: number;
  uiThrottleMs?: number;
  journalCapacity?: number;
  initialAccount?: Partial<VisualReplayAccountSnapshot>;
  onCommand?: (command: VisualReplayCommand) => void;
  scheduleFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  now?: () => number;
}

const DEFAULT_ACCOUNT_SNAPSHOT: VisualReplayAccountSnapshot = {
  balance: 10_000,
  equity: 10_000,
  margin: 0,
  freeMargin: 10_000,
  marginLevel: 0,
  floatingPnL: 0,
  currency: 'USD',
  currencyDigits: 2,
};

const readCssVar = (style: CSSStyleDeclaration | null, name: string, fallback: string): string => {
  const value = style?.getPropertyValue(name)?.trim();
  return value && value.length > 0 ? value : fallback;
};

/**
 * Resolves live theme.css custom properties into Canvas/LWC-safe strings without
 * introducing any hardcoded hex or rgb literals.
 */
export function resolveVisualReplayPalette(overrides?: Partial<VisualReplayPalette>): VisualReplayPalette {
  const style = typeof document !== 'undefined' && typeof getComputedStyle === 'function'
    ? getComputedStyle(document.documentElement)
    : null;

  return {
    buy: overrides?.buy ?? readCssVar(style, '--color-profit', 'dodgerblue'),
    sell: overrides?.sell ?? readCssVar(style, '--color-loss', 'crimson'),
    info: overrides?.info ?? readCssVar(style, '--color-info', 'steelblue'),
    warning: overrides?.warning ?? readCssVar(style, '--color-warning', 'goldenrod'),
    primary: overrides?.primary ?? readCssVar(style, '--color-primary', 'slategray'),
    textPrimary: overrides?.textPrimary ?? readCssVar(style, '--text-primary', 'white'),
    textInverse: overrides?.textInverse ?? readCssVar(style, '--text-inverse', 'black'),
  };
}

/**
 * Fixed-capacity O(1) circular ring buffer holding up to 50,000 replay journal lines
 * without array shifting or unbounded heap growth.
 */
export class VisualReplayJournalRing {
  private readonly capacity: number;
  private readonly buffer: Array<VisualReplayJournalEntry | undefined>;
  private head = 0;
  private count = 0;
  private nextSeq = 0;

  constructor(capacity = REPLAY_JOURNAL_RING_CAPACITY) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.buffer = new Array<VisualReplayJournalEntry | undefined>(this.capacity);
  }

  get maxCapacity(): number {
    return this.capacity;
  }

  get length(): number {
    return this.count;
  }

  get totalWritten(): number {
    return this.nextSeq;
  }

  push(input: VisualReplayJournalInput): VisualReplayJournalEntry {
    const seq = this.nextSeq;
    this.nextSeq += 1;
    const entry: VisualReplayJournalEntry = {
      seq,
      id: input.id ?? `replay-j-${seq}`,
      time: normalizeTimeMs(input.time),
      level: input.level,
      source: input.source,
      message: input.message,
    };

    if (this.count < this.capacity) {
      const writeIdx = (this.head + this.count) % this.capacity;
      this.buffer[writeIdx] = entry;
      this.count += 1;
    } else {
      this.buffer[this.head] = entry;
      this.head = (this.head + 1) % this.capacity;
    }

    return entry;
  }

  pushBatch(entries: readonly VisualReplayJournalInput[]): void {
    for (let i = 0; i < entries.length; i += 1) {
      this.push(entries[i]);
    }
  }

  at(index: number): VisualReplayJournalEntry | undefined {
    if (index < 0 || index >= this.count) return undefined;
    return this.buffer[(this.head + index) % this.capacity];
  }

  slice(startIndex: number, endIndex: number): VisualReplayJournalEntry[] {
    const start = Math.max(0, Math.floor(startIndex));
    const end = Math.min(this.count, Math.floor(endIndex));
    if (end <= start) return [];
    const result: VisualReplayJournalEntry[] = [];
    for (let i = start; i < end; i += 1) {
      const item = this.at(i);
      if (item !== undefined) result.push(item);
    }
    return result;
  }

  toArray(): VisualReplayJournalEntry[] {
    return this.slice(0, this.count);
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
    this.nextSeq = 0;
  }
}

const normalizeTimeSeconds = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > 1_000_000_000_000 ? Math.floor(value / 1000) : Math.floor(value);
};

const normalizeTimeMs = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.round(value);
};

const clampSpeed = (speed: number): number => {
  if (!Number.isFinite(speed)) return 1;
  return Math.max(1, Math.min(100, Math.round(speed)));
};

const decodePriceLineKind = (code: number): VisualPriceLineKind => {
  switch (Math.trunc(code)) {
    case 0: return 'bid';
    case 1: return 'ask';
    case 2: return 'entry';
    case 3: return 'sl';
    case 4: return 'tp';
    case 5:
    default:
      return 'pending';
  }
};

/**
 * LWC v5 ISeriesPrimitive drawing dotted entry->exit connectors culled strictly
 * to the visible chart time range on the replay series pane.
 */
export class VisualReplayConnectorPrimitive implements ISeriesPrimitive<Time> {
  private attachedToChart = false;
  private attachedChart: IChartApi | null = null;
  private attachedSeries: ISeriesApi<SeriesType> | null = null;
  private requestUpdateFn: (() => void) | null = null;
  private connectors: readonly VisualConnectorDelta[] = [];
  private palette: VisualReplayPalette;
  private lastDrawnCount = 0;

  private readonly paneRenderer: IPrimitivePaneRenderer = {
    draw: (target: CanvasRenderingTarget2D) => {
      this.drawConnectors(target);
    },
  };

  private readonly views: readonly IPrimitivePaneView[] = [{
    zOrder: (): PrimitivePaneViewZOrder => 'top',
    renderer: () => this.paneRenderer,
  }];

  constructor(
    palette: VisualReplayPalette,
    private readonly fallbackChart?: IChartApi | null,
    private readonly fallbackSeries?: ISeriesApi<SeriesType> | null,
  ) {
    this.palette = palette;
  }

  setPalette(palette: VisualReplayPalette): void {
    this.palette = palette;
  }

  setConnectors(connectors: readonly VisualConnectorDelta[]): void {
    this.connectors = connectors;
    this.requestUpdate();
  }

  getLastDrawnCount(): number {
    return this.lastDrawnCount;
  }

  attached(param?: SeriesAttachedParameter<Time>): void {
    this.attachedToChart = true;
    this.attachedChart = (param?.chart as IChartApi | undefined) ?? this.fallbackChart ?? null;
    this.attachedSeries = (param?.series as ISeriesApi<SeriesType> | undefined) ?? this.fallbackSeries ?? null;
    this.requestUpdateFn = param?.requestUpdate ?? null;
  }

  detached(): void {
    this.attachedToChart = false;
    this.attachedChart = null;
    this.attachedSeries = null;
    this.requestUpdateFn = null;
    this.connectors = [];
    this.lastDrawnCount = 0;
  }

  requestUpdate(): void {
    if (!this.attachedToChart) return;
    try {
      this.requestUpdateFn?.();
    } catch {
      // Ignore disposed chart updates.
    }
  }

  updateAllViews(): void {
    // Coordinates are projected directly against the committed timeScale & priceScale on draw.
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private drawConnectors(target: CanvasRenderingTarget2D): void {
    if (!this.attachedToChart || this.connectors.length === 0) {
      this.lastDrawnCount = 0;
      return;
    }
    const chart = this.attachedChart ?? this.fallbackChart;
    const series = this.attachedSeries ?? this.fallbackSeries;
    if (!chart || !series) {
      this.lastDrawnCount = 0;
      return;
    }

    const timeScale = chart.timeScale();
    const visibleRange = typeof timeScale.getVisibleRange === 'function'
      ? timeScale.getVisibleRange()
      : null;
    const visibleFrom = visibleRange && typeof visibleRange.from === 'number' ? visibleRange.from : null;
    const visibleTo = visibleRange && typeof visibleRange.to === 'number' ? visibleRange.to : null;

    target.useBitmapCoordinateSpace(({
      context,
      bitmapSize,
      horizontalPixelRatio,
      verticalPixelRatio,
    }) => {
      context.save();
      context.beginPath();
      context.rect(0, 0, bitmapSize.width, bitmapSize.height);
      context.clip();
      context.lineCap = 'round';
      context.lineWidth = Math.max(1, Math.round(horizontalPixelRatio));
      context.setLineDash([3 * horizontalPixelRatio, 3 * horizontalPixelRatio]);

      let drawn = 0;
      for (let i = 0; i < this.connectors.length; i += 1) {
        const segment = this.connectors[i];
        const t1 = normalizeTimeSeconds(segment.entryTime);
        const t2 = normalizeTimeSeconds(segment.exitTime);
        const minT = Math.min(t1, t2);
        const maxT = Math.max(t1, t2);

        if (visibleFrom !== null && visibleTo !== null) {
          if (maxT < visibleFrom || minT > visibleTo) {
            continue;
          }
        }

        const x1Media = timeScale.timeToCoordinate(t1 as Time);
        const x2Media = timeScale.timeToCoordinate(t2 as Time);
        const y1Media = series.priceToCoordinate(segment.entryPrice);
        const y2Media = series.priceToCoordinate(segment.exitPrice);

        if (
          x1Media === null || x2Media === null || y1Media === null || y2Media === null
          || !Number.isFinite(x1Media) || !Number.isFinite(x2Media)
          || !Number.isFinite(y1Media) || !Number.isFinite(y2Media)
        ) {
          continue;
        }

        const x1 = x1Media * horizontalPixelRatio;
        const y1 = y1Media * verticalPixelRatio;
        const x2 = x2Media * horizontalPixelRatio;
        const y2 = y2Media * verticalPixelRatio;

        context.strokeStyle = segment.profit >= 0 ? this.palette.buy : this.palette.sell;
        context.beginPath();
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
        context.stroke();
        drawn += 1;
      }

      this.lastDrawnCount = drawn;
      context.restore();
    });
  }
}

interface PooledPriceLineSlot {
  line: IPriceLine;
  active: boolean;
  lastKey: string;
}

/**
 * High-frequency Strategy Tester Visual Mode controller:
 * - Coalesces TypedArray VisualFrameDelta packets to <= 1 flush per requestAnimationFrame (60 FPS)
 * - Mutates the replay series strictly via incremental series.update() (never setData() mid-replay)
 * - Pools PriceLine handles, updates LWC v5 createSeriesMarkers(), renders visible-range dotted connectors
 * - Throttles UI bottom-tab snapshots to 10 Hz with a 50,000-line ring buffer journal
 * - Completely isolated from live useAppStore and live chart drawings; tears down cleanly on close
 */
export class VisualReplayController {
  private readonly uiThrottleMs: number;
  private onCommand?: (command: VisualReplayCommand) => void;
  private readonly scheduleFrame: (callback: FrameRequestCallback) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly now: () => number;

  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType> | null = null;
  private volumeSeries: ISeriesApi<SeriesType> | null = null;
  private markersPlugin: ISeriesMarkersPluginApi<Time> | null = null;
  private connectorPrimitive: VisualReplayConnectorPrimitive | null = null;
  private palette: VisualReplayPalette;

  private readonly priceLinePool: PooledPriceLineSlot[] = [];
  private readonly pendingBars = new Map<number, VisualReplayBar>();
  private pendingBarsOrder: number[] = [];
  private lastAppliedBarTimeSec = -1;

  private pendingBid: number | null = null;
  private pendingAsk: number | null = null;
  private latestPriceLevels: Float64Array | null = null;
  private latestPriceLineSpecs: readonly VisualPriceLineSpec[] | null = null;
  private priceLinesDirty = false;

  private readonly markerMap = new Map<string, VisualTradeMarkerDelta>();
  private markersDirty = false;

  private readonly connectorMap = new Map<string, VisualConnectorDelta>();
  private connectorsDirty = false;

  private playback: VisualReplayPlaybackState;
  private account: VisualReplayAccountSnapshot;
  private positions: readonly VisualReplayPosition[] = [];
  private closedPositions: VisualReplayPosition[] = [];
  private readonly openPositionSnapshotByTicket = new Map<number, VisualReplayPosition>();
  private deals: VisualReplayDeal[] = [];
  private orders: VisualReplayOrder[] = [];
  private readonly orderIndexByTicket = new Map<number, number>();
  private operations: VisualReplayOperation[] = [];
  private readonly journalRing: VisualReplayJournalRing;

  private rafId: number | null = null;
  private uiThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastUiEmitAt = -Infinity;
  private uiDirty = false;
  private disposed = false;

  private readonly playbackListeners = new Set<(state: VisualReplayPlaybackState) => void>();
  private readonly uiListeners = new Set<(snapshot: VisualReplayUiSnapshot) => void>();

  private readonly metrics: VisualReplayMetrics = {
    enqueuedPackets: 0,
    rafFlushes: 0,
    seriesUpdateCalls: 0,
    seriesSetDataCalls: 0,
    priceLineCreateCalls: 0,
    priceLineReuseCalls: 0,
    markerSyncCalls: 0,
    uiThrottleEmissions: 0,
  };

  constructor(options: VisualReplayControllerOptions = {}) {
    this.uiThrottleMs = Math.max(16, options.uiThrottleMs ?? REPLAY_UI_THROTTLE_MS);
    this.onCommand = options.onCommand;
    this.scheduleFrame = options.scheduleFrame ?? ((cb) => globalThis.requestAnimationFrame(cb));
    this.cancelFrame = options.cancelFrame ?? ((id) => globalThis.cancelAnimationFrame(id));
    this.now = options.now ?? (() => Date.now());
    this.palette = resolveVisualReplayPalette();
    this.journalRing = new VisualReplayJournalRing(options.journalCapacity ?? REPLAY_JOURNAL_RING_CAPACITY);

    this.playback = {
      status: 'idle',
      speed: clampSpeed(options.initialSpeed ?? 1),
      replayTimeMs: 0,
      bid: null,
      ask: null,
      progress: 0,
      symbol: options.symbol ?? '',
      timeframe: options.timeframe ?? 'M1',
      disposed: false,
    };

    this.account = {
      ...DEFAULT_ACCOUNT_SNAPSHOT,
      ...options.initialAccount,
    };
  }

  attachChart(
    chart: IChartApi,
    series: ISeriesApi<SeriesType>,
    options: VisualReplayChartAttachmentOptions = {},
  ): void {
    if (this.disposed) return;
    this.detachChartPrimitives();
    this.lastAppliedBarTimeSec = -1;

    this.chart = chart;
    this.series = series;
    this.volumeSeries = options.volumeSeries ?? null;
    this.palette = resolveVisualReplayPalette(options.palette);

    const existingBars = typeof series.data === 'function' ? series.data() : [];
    if (Array.isArray(existingBars) && existingBars.length > 0) {
      const last = existingBars[existingBars.length - 1] as { time?: unknown };
      if (typeof last?.time === 'number' && Number.isFinite(last.time)) {
        this.lastAppliedBarTimeSec = normalizeTimeSeconds(last.time);
      }
    }

    const createMarkersFn = options.markersFactory ?? createSeriesMarkers;
    try {
      this.markersPlugin = createMarkersFn(series, [], {
        autoScale: true,
        zOrder: 'aboveSeries',
      });
    } catch {
      this.markersPlugin = null;
    }

    const primitive = new VisualReplayConnectorPrimitive(this.palette, chart, series);
    this.connectorPrimitive = primitive;
    try {
      series.attachPrimitive(primitive);
    } catch {
      this.connectorPrimitive = null;
    }
  }

  setCommandHandler(handler: ((command: VisualReplayCommand) => void) | undefined): void {
    this.onCommand = handler;
  }

  setSessionMetadata(symbol: string, timeframe: string): void {
    if (this.disposed) return;
    this.playback = {
      ...this.playback,
      symbol,
      timeframe,
    };
    this.emitPlayback();
    this.scheduleThrottledUiEmit();
  }

  play(): void {
    if (this.disposed) return;
    if (this.playback.status === 'completed') {
      this.playback = { ...this.playback, status: 'playing', progress: 0 };
    } else {
      this.playback = { ...this.playback, status: 'playing' };
    }
    this.emitPlayback();
    this.scheduleThrottledUiEmit();
    this.onCommand?.({ type: 'play' });
  }

  pause(): void {
    if (this.disposed) return;
    this.playback = { ...this.playback, status: 'paused' };
    this.emitPlayback();
    this.scheduleThrottledUiEmit();
    this.onCommand?.({ type: 'pause' });
  }

  togglePlayPause(): void {
    if (this.playback.status === 'playing') {
      this.pause();
    } else {
      this.play();
    }
  }

  stepBar(): void {
    if (this.disposed) return;
    if (this.playback.status === 'playing') {
      this.playback = { ...this.playback, status: 'paused' };
      this.emitPlayback();
    }
    this.onCommand?.({ type: 'step_bar' });
  }

  stepTick(): void {
    if (this.disposed) return;
    if (this.playback.status === 'playing') {
      this.playback = { ...this.playback, status: 'paused' };
      this.emitPlayback();
    }
    this.onCommand?.({ type: 'step_tick' });
  }

  setSpeed(speed: number): void {
    if (this.disposed) return;
    const clamped = clampSpeed(speed);
    this.playback = { ...this.playback, speed: clamped };
    this.emitPlayback();
    this.scheduleThrottledUiEmit();
    this.onCommand?.({ type: 'set_speed', speed: clamped });
  }

  skipToDate(targetTimestamp: number | string | Date): boolean {
    if (this.disposed) return false;
    let targetMs: number;
    if (targetTimestamp instanceof Date) {
      targetMs = targetTimestamp.getTime();
    } else if (typeof targetTimestamp === 'string') {
      targetMs = Date.parse(targetTimestamp);
    } else {
      targetMs = normalizeTimeMs(targetTimestamp);
    }
    if (!Number.isFinite(targetMs) || targetMs <= 0) return false;
    this.onCommand?.({ type: 'skip_to_date', targetTimeMs: targetMs });
    return true;
  }

  /**
   * Queues a compact TypedArray delta packet from the tester worker.
   * Never touches the chart synchronously; coalesces multiple deltas into at most 1 rAF flush.
   */
  enqueueFrame(delta: VisualFrameDelta): void {
    if (this.disposed) return;
    this.metrics.enqueuedPackets += 1;

    const replayTimeMs = normalizeTimeMs(delta.replayTimeMs);
    const nextBid = typeof delta.bid === 'number' && Number.isFinite(delta.bid) ? delta.bid : this.playback.bid;
    const nextAsk = typeof delta.ask === 'number' && Number.isFinite(delta.ask) ? delta.ask : this.playback.ask;
    if (typeof delta.bid === 'number' && Number.isFinite(delta.bid)) {
      this.pendingBid = delta.bid;
      this.priceLinesDirty = true;
    }
    if (typeof delta.ask === 'number' && Number.isFinite(delta.ask)) {
      this.pendingAsk = delta.ask;
      this.priceLinesDirty = true;
    }

    this.playback = {
      ...this.playback,
      replayTimeMs: replayTimeMs > 0 ? replayTimeMs : this.playback.replayTimeMs,
      bid: nextBid,
      ask: nextAsk,
      progress: typeof delta.progress === 'number' && Number.isFinite(delta.progress)
        ? Math.max(0, Math.min(1, delta.progress))
        : this.playback.progress,
      status: delta.completed ? 'completed' : this.playback.status,
    };

    if (delta.bars && delta.bars.length >= 6) {
      const len = delta.bars.length - (delta.bars.length % 6);
      for (let i = 0; i < len; i += 6) {
        const timeSec = normalizeTimeSeconds(delta.bars[i]);
        if (timeSec <= 0) continue;
        const bar: VisualReplayBar = {
          time: timeSec,
          open: delta.bars[i + 1],
          high: delta.bars[i + 2],
          low: delta.bars[i + 3],
          close: delta.bars[i + 4],
          volume: delta.bars[i + 5],
        };
        if (!this.pendingBars.has(timeSec)) {
          this.pendingBarsOrder.push(timeSec);
        }
        this.pendingBars.set(timeSec, bar);
      }
    }

    if (delta.priceLevels !== undefined) {
      this.latestPriceLevels = delta.priceLevels;
      this.priceLinesDirty = true;
    }
    if (delta.priceLineSpecs !== undefined) {
      this.latestPriceLineSpecs = delta.priceLineSpecs;
      this.priceLinesDirty = true;
    }
    if (delta.positions !== undefined || delta.orders !== undefined) {
      this.priceLinesDirty = true;
    }

    if (delta.markers && delta.markers.length > 0) {
      for (let i = 0; i < delta.markers.length; i += 1) {
        const marker = delta.markers[i];
        this.markerMap.set(marker.id, marker);
      }
      this.markersDirty = true;
    }

    if (delta.connectors && delta.connectors.length > 0) {
      for (let i = 0; i < delta.connectors.length; i += 1) {
        const connector = delta.connectors[i];
        this.connectorMap.set(connector.id, connector);
      }
      this.connectorsDirty = true;
    }

    if (delta.account) {
      this.account = { ...delta.account };
      this.uiDirty = true;
    }

    if (delta.positions) {
      for (let i = 0; i < delta.positions.length; i += 1) {
        const pos = delta.positions[i];
        this.openPositionSnapshotByTicket.set(pos.ticket, pos);
      }
      this.positions = delta.positions;
      this.uiDirty = true;
    }

    if (delta.deals && delta.deals.length > 0) {
      for (let i = 0; i < delta.deals.length; i += 1) {
        const deal = delta.deals[i];
        this.deals.push(deal);
        if (deal.direction === 'out' || deal.direction === 'in/out') {
          const prevOpen = this.openPositionSnapshotByTicket.get(deal.positionId);
          this.closedPositions.push({
            ticket: deal.positionId || deal.ticket,
            symbol: deal.symbol,
            side: prevOpen?.side ?? (deal.type === 'sell' ? 'BUY' : 'SELL'),
            volume: deal.volume,
            openTime: prevOpen?.openTime ?? deal.time,
            openPrice: prevOpen?.openPrice ?? deal.price,
            currentPrice: deal.price,
            sl: deal.sl ?? prevOpen?.sl ?? 0,
            tp: deal.tp ?? prevOpen?.tp ?? 0,
            swap: deal.swap,
            commission: deal.commission,
            profit: deal.profit,
            magicNumber: deal.magicNumber,
            comment: deal.comment,
            digits: deal.digits,
          });
          this.openPositionSnapshotByTicket.delete(deal.positionId);
        }
      }
      this.uiDirty = true;
    }

    if (delta.orders && delta.orders.length > 0) {
      for (let i = 0; i < delta.orders.length; i += 1) {
        const order = delta.orders[i];
        const existingIdx = this.orderIndexByTicket.get(order.ticket);
        if (existingIdx !== undefined) {
          this.orders[existingIdx] = order;
        } else {
          this.orderIndexByTicket.set(order.ticket, this.orders.length);
          this.orders.push(order);
        }
      }
      this.uiDirty = true;
    }

    if (delta.operations && delta.operations.length > 0) {
      for (let i = 0; i < delta.operations.length; i += 1) {
        this.operations.push(delta.operations[i]);
      }
      this.uiDirty = true;
    }

    if (delta.journalEntries && delta.journalEntries.length > 0) {
      this.journalRing.pushBatch(delta.journalEntries);
      this.uiDirty = true;
    }

    this.scheduleRafFlush();
  }

  flushNow(): void {
    if (this.rafId !== null) {
      try {
        this.cancelFrame(this.rafId);
      } catch {
        // Ignore cancel failures in test mocks.
      }
      this.rafId = null;
    }
    this.flushFrame();
  }

  getPlaybackState(): VisualReplayPlaybackState {
    return this.playback;
  }

  getUiSnapshot(): VisualReplayUiSnapshot {
    return {
      playback: this.playback,
      account: this.account,
      positions: this.positions,
      closedPositions: this.closedPositions,
      deals: this.deals,
      orders: this.orders,
      operations: this.operations,
      journalVersion: this.journalRing.totalWritten,
      journalCount: this.journalRing.length,
    };
  }

  getJournalRing(): VisualReplayJournalRing {
    return this.journalRing;
  }

  getMetrics(): Readonly<VisualReplayMetrics> {
    return { ...this.metrics };
  }

  getActivePriceLineCount(): number {
    let active = 0;
    for (let i = 0; i < this.priceLinePool.length; i += 1) {
      if (this.priceLinePool[i].active) active += 1;
    }
    return active;
  }

  getPriceLinePoolSize(): number {
    return this.priceLinePool.length;
  }

  getConnectorPrimitive(): VisualReplayConnectorPrimitive | null {
    return this.connectorPrimitive;
  }

  isChartAttached(): boolean {
    return this.chart !== null && this.series !== null && !this.disposed;
  }

  /**
   * Resets accumulated replay trades, markers, connectors, price lines, and bar cursor
   * while keeping the attached chart instance intact (used for seek-backward scrubbing).
   */
  resetReplayState(initialAccount?: Partial<VisualReplayAccountSnapshot>, lastAppliedBarTimeSec = -1): void {
    if (this.disposed) return;
    if (this.rafId !== null) {
      try {
        this.cancelFrame(this.rafId);
      } catch {
        // Ignore cancel errors in test mocks.
      }
      this.rafId = null;
    }

    this.pendingBars.clear();
    this.pendingBarsOrder = [];
    this.lastAppliedBarTimeSec = lastAppliedBarTimeSec;
    this.pendingBid = null;
    this.pendingAsk = null;
    this.latestPriceLevels = null;
    this.latestPriceLineSpecs = null;
    this.priceLinesDirty = true;
    this.markerMap.clear();
    this.markersDirty = true;
    this.connectorMap.clear();
    this.connectorsDirty = true;
    this.positions = [];
    this.closedPositions = [];
    this.openPositionSnapshotByTicket.clear();
    this.deals = [];
    this.orders = [];
    this.orderIndexByTicket.clear();
    this.operations = [];
    this.journalRing.clear();

    if (initialAccount) {
      this.account = { ...DEFAULT_ACCOUNT_SNAPSHOT, ...initialAccount };
    } else {
      this.account = { ...DEFAULT_ACCOUNT_SNAPSHOT, currency: this.account.currency };
    }
    this.playback = {
      ...this.playback,
      replayTimeMs: 0,
      bid: null,
      ask: null,
      progress: 0,
      status: this.playback.status === 'completed' ? 'paused' : this.playback.status,
    };

    this.flushPriceLines();
    this.flushMarkers();
    this.flushConnectors();
    this.emitPlayback();
    this.emitUiSnapshot();
  }

  subscribePlayback(listener: (state: VisualReplayPlaybackState) => void): () => void {
    this.playbackListeners.add(listener);
    listener(this.playback);
    return () => {
      this.playbackListeners.delete(listener);
    };
  }

  subscribeThrottledState(listener: (snapshot: VisualReplayUiSnapshot) => void): () => void {
    this.uiListeners.add(listener);
    listener(this.getUiSnapshot());
    return () => {
      this.uiListeners.delete(listener);
    };
  }

  /**
   * Unmounts all replay overlays, pooled PriceLines, markers, connectors, and
   * isolated replay buffers without touching live useAppStore or live drawings.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      try {
        this.cancelFrame(this.rafId);
      } catch {
        // Ignore mock cancel issues.
      }
      this.rafId = null;
    }

    if (this.uiThrottleTimer !== null) {
      clearTimeout(this.uiThrottleTimer);
      this.uiThrottleTimer = null;
    }

    this.detachChartPrimitives();

    this.pendingBars.clear();
    this.pendingBarsOrder = [];
    this.lastAppliedBarTimeSec = -1;
    this.pendingBid = null;
    this.pendingAsk = null;
    this.latestPriceLevels = null;
    this.latestPriceLineSpecs = null;
    this.priceLinesDirty = false;
    this.uiDirty = false;
    this.markerMap.clear();
    this.markersDirty = false;
    this.connectorMap.clear();
    this.connectorsDirty = false;
    this.positions = [];
    this.closedPositions = [];
    this.openPositionSnapshotByTicket.clear();
    this.deals = [];
    this.orders = [];
    this.orderIndexByTicket.clear();
    this.operations = [];
    this.journalRing.clear();

    this.playback = {
      ...this.playback,
      status: 'idle',
      bid: null,
      ask: null,
      progress: 0,
      disposed: true,
    };
    this.emitPlayback();
    this.emitUiSnapshot();

    this.playbackListeners.clear();
    this.uiListeners.clear();
    this.chart = null;
    this.series = null;
    this.volumeSeries = null;
    this.onCommand?.({ type: 'close' });
  }

  private scheduleRafFlush(): void {
    if (this.rafId !== null || this.disposed) return;
    this.rafId = this.scheduleFrame(() => {
      this.rafId = null;
      this.flushFrame();
    });
  }

  private flushFrame(): void {
    if (this.disposed) return;
    this.metrics.rafFlushes += 1;

    this.flushBars();
    this.flushPriceLines();
    this.flushMarkers();
    this.flushConnectors();
    this.emitPlayback();

    if (this.uiDirty) {
      this.uiDirty = false;
      this.scheduleThrottledUiEmit();
    }
  }

  private flushBars(): void {
    if (!this.series || this.pendingBarsOrder.length === 0) {
      this.pendingBars.clear();
      this.pendingBarsOrder = [];
      return;
    }

    if (this.pendingBarsOrder.length > 1) {
      this.pendingBarsOrder.sort((a, b) => a - b);
    }

    const seriesType = typeof this.series.seriesType === 'function'
      ? this.series.seriesType()
      : 'Candlestick';
    const isSingleValueSeries = seriesType === 'Line' || seriesType === 'Area' || seriesType === 'Baseline';

    for (let i = 0; i < this.pendingBarsOrder.length; i += 1) {
      const timeSec = this.pendingBarsOrder[i];
      const bar = this.pendingBars.get(timeSec);
      if (!bar) continue;
      if (timeSec < this.lastAppliedBarTimeSec) continue;

      if (isSingleValueSeries) {
        const point: LineData<Time> = { time: timeSec as Time, value: bar.close };
        this.series.update(point);
      } else {
        const candle: CandlestickData<Time> = {
          time: timeSec as Time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
        };
        this.series.update(candle);
      }
      this.metrics.seriesUpdateCalls += 1;
      this.lastAppliedBarTimeSec = timeSec;

      if (this.volumeSeries && typeof bar.volume === 'number' && Number.isFinite(bar.volume)) {
        this.volumeSeries.update({
          time: timeSec as Time,
          value: bar.volume,
          color: bar.close >= bar.open ? this.palette.buy : this.palette.sell,
        });
      }
    }

    this.pendingBars.clear();
    this.pendingBarsOrder = [];
  }

  private buildDesiredPriceLines(): VisualPriceLineSpec[] {
    const specs: VisualPriceLineSpec[] = [];
    const seen = new Set<string>();
    const addSpec = (spec: VisualPriceLineSpec) => {
      if (!Number.isFinite(spec.price) || spec.price <= 0 || seen.has(spec.id)) return;
      seen.add(spec.id);
      specs.push(spec);
    };

    if (this.pendingBid !== null) {
      addSpec({
        id: 'replay-bid',
        kind: 'bid',
        price: this.pendingBid,
        title: 'Bid',
        lineStyle: LineStyle.Solid,
        lineWidth: 1,
        axisLabelVisible: true,
      });
    }
    if (this.pendingAsk !== null) {
      addSpec({
        id: 'replay-ask',
        kind: 'ask',
        price: this.pendingAsk,
        title: 'Ask',
        lineStyle: LineStyle.Dotted,
        lineWidth: 1,
        axisLabelVisible: true,
      });
    }

    if (this.latestPriceLineSpecs) {
      for (let i = 0; i < this.latestPriceLineSpecs.length; i += 1) {
        addSpec(this.latestPriceLineSpecs[i]);
      }
    }

    if (this.latestPriceLevels && this.latestPriceLevels.length >= 4) {
      const len = this.latestPriceLevels.length - (this.latestPriceLevels.length % 4);
      for (let i = 0; i < len; i += 4) {
        const kind = decodePriceLineKind(this.latestPriceLevels[i]);
        const price = this.latestPriceLevels[i + 1];
        const ticket = Math.trunc(this.latestPriceLevels[i + 2]);
        const side: 'BUY' | 'SELL' = this.latestPriceLevels[i + 3] >= 0.5 ? 'SELL' : 'BUY';
        const id = ticket > 0 ? `replay-${kind}-${ticket}` : `replay-${kind}-${i}`;
        const labelPrefix = kind === 'entry'
          ? `${side} #${ticket}`
          : kind === 'pending'
            ? `Pending #${ticket}`
            : kind.toUpperCase();
        addSpec({
          id,
          kind,
          price,
          side,
          title: labelPrefix,
          lineStyle: kind === 'entry' ? LineStyle.Solid : LineStyle.Dashed,
          lineWidth: 1,
          axisLabelVisible: true,
        });
      }
    }

    const activePositions = this.positions;
    for (let i = 0; i < activePositions.length; i += 1) {
      const pos = activePositions[i];
      addSpec({
        id: `replay-pos-entry-${pos.ticket}`,
        kind: 'entry',
        price: pos.openPrice,
        side: pos.side,
        title: `${pos.side} ${pos.volume} #${pos.ticket}`,
        lineStyle: LineStyle.Solid,
        lineWidth: 1,
        axisLabelVisible: true,
      });
      if (pos.sl > 0) {
        addSpec({
          id: `replay-pos-sl-${pos.ticket}`,
          kind: 'sl',
          price: pos.sl,
          side: pos.side,
          title: `SL #${pos.ticket}`,
          lineStyle: LineStyle.Dashed,
          lineWidth: 1,
          axisLabelVisible: true,
        });
      }
      if (pos.tp > 0) {
        addSpec({
          id: `replay-pos-tp-${pos.ticket}`,
          kind: 'tp',
          price: pos.tp,
          side: pos.side,
          title: `TP #${pos.ticket}`,
          lineStyle: LineStyle.Dashed,
          lineWidth: 1,
          axisLabelVisible: true,
        });
      }
    }

    const activeOrders = this.orders;
    for (let i = 0; i < activeOrders.length; i += 1) {
      const ord = activeOrders[i];
      if (ord.state !== 'placed' && ord.state !== 'partial') continue;
      const side: 'BUY' | 'SELL' = ord.type.toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
      addSpec({
        id: `replay-ord-pending-${ord.ticket}`,
        kind: 'pending',
        price: ord.price,
        side,
        title: `${ord.type.toUpperCase()} #${ord.ticket}`,
        lineStyle: LineStyle.Dotted,
        lineWidth: 1,
        axisLabelVisible: true,
      });
    }

    return specs;
  }

  private resolvePriceLineColor(spec: VisualPriceLineSpec): string {
    switch (spec.kind) {
      case 'bid':
        return this.palette.primary;
      case 'ask':
        return this.palette.sell;
      case 'entry':
        return spec.side === 'SELL' ? this.palette.sell : this.palette.buy;
      case 'sl':
        return this.palette.sell;
      case 'tp':
        return this.palette.buy;
      case 'pending':
      default:
        return this.palette.warning;
    }
  }

  private flushPriceLines(): void {
    if (!this.series || !this.priceLinesDirty) return;
    this.priceLinesDirty = false;
    if (typeof this.series.createPriceLine !== 'function') return;

    const desired = this.buildDesiredPriceLines();

    for (let i = 0; i < desired.length && i < REPLAY_MAX_PRICE_LINE_POOL; i += 1) {
      const spec = desired[i];
      const color = this.resolvePriceLineColor(spec);
      const lineStyle = spec.lineStyle ?? LineStyle.Solid;
      const lineWidth: LineWidth = spec.lineWidth ?? 1;
      const axisLabelVisible = spec.axisLabelVisible ?? true;
      const title = spec.title ?? '';
      const key = `${spec.id}|${spec.price}|${color}|${lineStyle}|${lineWidth}|${axisLabelVisible}|${title}`;
      const options: CreatePriceLineOptions = {
        id: spec.id,
        price: spec.price,
        color,
        lineWidth,
        lineStyle,
        lineVisible: true,
        axisLabelVisible,
        title,
        axisLabelColor: color,
        axisLabelTextColor: this.palette.textPrimary,
      };

      const existing = this.priceLinePool[i];
      if (existing) {
        if (!existing.active || existing.lastKey !== key) {
          existing.line.applyOptions(options);
          existing.active = true;
          existing.lastKey = key;
          this.metrics.priceLineReuseCalls += 1;
        }
      } else {
        const line = this.series.createPriceLine(options);
        this.priceLinePool.push({ line, active: true, lastKey: key });
        this.metrics.priceLineCreateCalls += 1;
      }
    }

    for (let i = desired.length; i < this.priceLinePool.length; i += 1) {
      const slot = this.priceLinePool[i];
      if (slot.active) {
        slot.line.applyOptions({
          lineVisible: false,
          axisLabelVisible: false,
          title: '',
        });
        slot.active = false;
        slot.lastKey = '';
      }
    }
  }

  private flushMarkers(): void {
    if (!this.markersPlugin || !this.markersDirty) return;
    this.markersDirty = false;

    const sorted: SeriesMarker<Time>[] = Array.from(this.markerMap.values())
      .map((item): SeriesMarker<Time> => {
        const isBuyArrow = (item.lifecycle === 'open' && item.side === 'BUY')
          || (item.lifecycle === 'close' && item.side === 'SELL');
        return {
          id: item.id,
          time: normalizeTimeSeconds(item.time) as Time,
          position: isBuyArrow ? 'belowBar' : 'aboveBar',
          shape: isBuyArrow ? 'arrowUp' : 'arrowDown',
          color: item.side === 'BUY' ? this.palette.buy : this.palette.sell,
          text: item.text ?? `${item.side} ${item.lifecycle === 'open' ? 'IN' : 'OUT'}`,
          price: item.price,
        };
      })
      .sort((a, b) => Number(a.time) - Number(b.time));

    this.markersPlugin.setMarkers(sorted);
    this.metrics.markerSyncCalls += 1;
  }

  private flushConnectors(): void {
    if (!this.connectorPrimitive || !this.connectorsDirty) return;
    this.connectorsDirty = false;
    this.connectorPrimitive.setPalette(this.palette);
    this.connectorPrimitive.setConnectors(Array.from(this.connectorMap.values()));
  }

  private detachChartPrimitives(): void {
    if (this.series) {
      for (let i = 0; i < this.priceLinePool.length; i += 1) {
        try {
          this.series.removePriceLine?.(this.priceLinePool[i].line);
        } catch {
          // Ignore disposed series errors on teardown.
        }
      }
    }
    this.priceLinePool.length = 0;

    if (this.markersPlugin) {
      try {
        this.markersPlugin.setMarkers([]);
        this.markersPlugin.detach();
      } catch {
        // Ignore disposed plugin errors.
      }
      this.markersPlugin = null;
    }

    if (this.connectorPrimitive && this.series) {
      try {
        this.series.detachPrimitive?.(this.connectorPrimitive);
      } catch {
        // Ignore disposed primitive errors.
      }
    }
    this.connectorPrimitive = null;
  }

  private emitPlayback(): void {
    for (const listener of this.playbackListeners) {
      listener(this.playback);
    }
  }

  private scheduleThrottledUiEmit(): void {
    if (this.disposed) return;
    const currentNow = this.now();
    const elapsed = currentNow - this.lastUiEmitAt;
    if (elapsed >= this.uiThrottleMs) {
      if (this.uiThrottleTimer !== null) {
        clearTimeout(this.uiThrottleTimer);
        this.uiThrottleTimer = null;
      }
      this.emitUiSnapshot();
      return;
    }
    if (this.uiThrottleTimer !== null) return;
    const waitMs = Math.max(1, this.uiThrottleMs - elapsed);
    this.uiThrottleTimer = setTimeout(() => {
      this.uiThrottleTimer = null;
      if (!this.disposed) {
        this.emitUiSnapshot();
      }
    }, waitMs);
  }

  private emitUiSnapshot(): void {
    this.lastUiEmitAt = this.now();
    this.metrics.uiThrottleEmissions += 1;
    const snapshot = this.getUiSnapshot();
    for (const listener of this.uiListeners) {
      listener(snapshot);
    }
  }
}
