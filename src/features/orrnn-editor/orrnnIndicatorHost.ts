/* Copyright (c) 2026 Orrnn */

import {
  AreaSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
  LineType,
  createSeriesMarkers,
  type IChartApi,
  type IPaneApi,
  type IPriceLine,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type ISeriesPrimitive,
  type SeriesAttachedParameter,
  type SeriesMarker,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import {
  attachIndicatorWorkerPort,
  type IndicatorWorkerPortLike,
  type IndicatorWorkerRequest,
  type IndicatorWorkerResponse,
} from '../../workers/orrnn-indicator.worker';
import { decodeAndVerifyRx5 } from './orrnnRx5Codec';
import type {
  BarInput,
  BoxOutput,
  ChartIndicatorInstance,
  HLineOutput,
  IWorkspaceSyncAdapter,
  LabelOutput,
  LineOutput,
  MarkerOutput,
  PlotSeriesOutput,
  RuntimeOutputs,
  Rx5Manifest,
  TableOutput,
  TickInput,
} from './orrnnTypes';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface IndicatorWorkerClientPort {
  postMessage(message: IndicatorWorkerRequest, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<IndicatorWorkerResponse>) => void) | null;
  onerror?: ((event: ErrorEvent) => void) | null;
  terminate?: () => void;
}

const CSS_TOKEN_MAP: Record<string, { cssVar: string; namedFallback: string }> = {
  'token:info': { cssVar: '--color-info', namedFallback: 'dodgerblue' },
  'token:profit': { cssVar: '--color-profit', namedFallback: 'seagreen' },
  'token:loss': { cssVar: '--color-loss', namedFallback: 'crimson' },
  'token:warning': { cssVar: '--color-warning', namedFallback: 'goldenrod' },
  'token:primary': { cssVar: '--color-primary', namedFallback: 'slategray' },
  'token:text': { cssVar: '--text-primary', namedFallback: 'white' },
  'token:bg': { cssVar: '--bg-elevated', namedFallback: 'black' },
  'token:border': { cssVar: '--border-primary', namedFallback: 'gray' },
};

function resolveOrrnnColorWithStyle(
  rawColor: string | undefined,
  computedStyle: CSSStyleDeclaration | null,
): string {
  const token = (rawColor || 'token:info').trim();
  const mapping = CSS_TOKEN_MAP[token];
  if (mapping) {
    if (computedStyle) {
      const computed = computedStyle.getPropertyValue(mapping.cssVar).trim();
      if (computed) return computed;
    }
    return mapping.namedFallback;
  }
  return token || 'dodgerblue';
}

export function resolveOrrnnColorToken(rawColor?: string, element?: HTMLElement | null): string {
  const token = (rawColor || 'token:info').trim();
  const mapping = CSS_TOKEN_MAP[token];
  if (mapping) {
    if (typeof window !== 'undefined' && typeof getComputedStyle === 'function') {
      const target = element ?? document.documentElement;
      const hasStylesheets = typeof document !== 'undefined' && document.styleSheets && document.styleSheets.length > 0;
      if (element || hasStylesheets || target.style.length > 0) {
        const computed = getComputedStyle(target).getPropertyValue(mapping.cssVar).trim();
        if (computed) return computed;
      }
    }
    return mapping.namedFallback;
  }
  return token || 'dodgerblue';
}

function toLwcLineStyle(style?: 'solid' | 'dashed' | 'dotted'): LineStyle {
  if (style === 'dotted') return LineStyle.Dotted;
  if (style === 'dashed') return LineStyle.Dashed;
  return LineStyle.Solid;
}

function toLwcLineWidth(width?: number): 1 | 2 | 3 | 4 {
  const rounded = Math.round(width ?? 2);
  if (rounded <= 1) return 1;
  if (rounded === 2) return 2;
  if (rounded === 3) return 3;
  return 4;
}

export interface RenderedPrimitiveSnapshot {
  paneIndex: number;
  boxes: BoxOutput[];
  lines: LineOutput[];
  labels: LabelOutput[];
  tables: TableOutput[];
}

/**
 * Per-pane clipped ISeriesPrimitive rendering OrrnnScript boxes, trendlines,
 * labels, and corner tables directly on the owning Lightweight Charts v5 pane canvas.
 */
class OrrnnDrawingsRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly owner: OrrnnDrawingsPrimitive) {}

  draw(target: CanvasRenderingTarget2D): void {
    this.owner.drawToCanvas(target);
  }
}

export class OrrnnDrawingsPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdateFn: (() => void) | null = null;
  private snapshot: RenderedPrimitiveSnapshot = {
    paneIndex: 0,
    boxes: [],
    lines: [],
    labels: [],
    tables: [],
  };

  private readonly rendererImpl: IPrimitivePaneRenderer = new OrrnnDrawingsRenderer(this);

  private readonly views: readonly IPrimitivePaneView[] = [
    {
      zOrder: () => 'top',
      renderer: () => this.rendererImpl,
    },
  ];

  drawToCanvas(target: CanvasRenderingTarget2D): void {
    if (!this.chart || !this.series) return;
    const snap = this.snapshot;
    if (
      snap.boxes.length === 0 &&
      snap.lines.length === 0 &&
      snap.labels.length === 0 &&
      snap.tables.length === 0
    ) {
      return;
    }

    const timeScale = this.chart.timeScale();
    const series = this.series;
    target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
      context.save();
      context.beginPath();
      context.rect(0, 0, bitmapSize.width, bitmapSize.height);
      context.clip();
      context.scale(horizontalPixelRatio, verticalPixelRatio);

      const mediaWidth = bitmapSize.width / horizontalPixelRatio;
      const mediaHeight = bitmapSize.height / verticalPixelRatio;

      // Draw boxes
      for (const box of snap.boxes) {
        const x1 = timeScale.timeToCoordinate(box.leftTime as Time);
        const x2 = timeScale.timeToCoordinate(box.rightTime as Time);
        const y1 = series.priceToCoordinate(box.topPrice);
        const y2 = series.priceToCoordinate(box.bottomPrice);
        if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
        const left = Math.min(x1, x2);
        const top = Math.min(y1, y2);
        const width = Math.max(1, Math.abs(x2 - x1));
        const height = Math.max(1, Math.abs(y2 - y1));

        context.save();
        if (box.bgColor) {
          context.globalAlpha = 0.2;
          context.fillStyle = resolveOrrnnColorToken(box.bgColor);
          context.fillRect(left, top, width, height);
          context.globalAlpha = 1;
        }
        context.strokeStyle = resolveOrrnnColorToken(box.borderColor ?? 'token:info');
        context.lineWidth = box.borderWidth ?? 1;
        context.strokeRect(left, top, width, height);
        if (box.text) {
          context.fillStyle = resolveOrrnnColorToken('token:text');
          context.font = '11px sans-serif';
          context.fillText(box.text, left + 4, top + 14);
        }
        context.restore();
      }

      // Draw lines
      for (const ln of snap.lines) {
        const x1 = timeScale.timeToCoordinate(ln.x1Time as Time);
        const x2 = timeScale.timeToCoordinate(ln.x2Time as Time);
        const y1 = series.priceToCoordinate(ln.y1Price);
        const y2 = series.priceToCoordinate(ln.y2Price);
        if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
        context.save();
        context.strokeStyle = resolveOrrnnColorToken(ln.color ?? 'token:info');
        context.lineWidth = ln.width ?? 1;
        if (ln.style === 'dashed') context.setLineDash([6, 4]);
        else if (ln.style === 'dotted') context.setLineDash([2, 3]);
        context.beginPath();
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
        context.stroke();
        context.restore();
      }

      // Draw labels
      for (const lbl of snap.labels) {
        const x = timeScale.timeToCoordinate(lbl.time as Time);
        const y = series.priceToCoordinate(lbl.price);
        if (x === null || y === null) continue;
        context.save();
        context.font = '11px sans-serif';
        const padX = 6;
        const boxH = 18;
        const textW = context.measureText(lbl.text).width;
        const boxW = textW + padX * 2;
        const bx = x - boxW / 2;
        const by = lbl.style === 'label_down' ? y - boxH - 4 : y + 4;
        context.fillStyle = resolveOrrnnColorToken(lbl.color ?? 'token:bg');
        context.strokeStyle = resolveOrrnnColorToken('token:border');
        context.fillRect(bx, by, boxW, boxH);
        context.strokeRect(bx, by, boxW, boxH);
        context.fillStyle = resolveOrrnnColorToken(lbl.textColor ?? 'token:text');
        context.fillText(lbl.text, bx + padX, by + 13);
        context.restore();
      }

      // Draw tables
      for (const tbl of snap.tables) {
        const cellW = 84;
        const cellH = 22;
        const w = tbl.columns * cellW;
        const h = tbl.rows * cellH;
        const margin = 12;
        let ox = margin;
        let oy = margin;
        if (tbl.position === 'top_right' || tbl.position === 'bottom_right' || tbl.position === 'middle_right') {
          ox = Math.max(margin, mediaWidth - w - margin);
        }
        if (tbl.position === 'bottom_left' || tbl.position === 'bottom_right') {
          oy = Math.max(margin, mediaHeight - h - margin);
        } else if (tbl.position === 'middle_right') {
          oy = Math.max(margin, (mediaHeight - h) / 2);
        }

        context.save();
        context.fillStyle = resolveOrrnnColorToken(tbl.bgColor ?? 'token:bg');
        context.strokeStyle = resolveOrrnnColorToken(tbl.borderColor ?? 'token:border');
        context.fillRect(ox, oy, w, h);
        context.strokeRect(ox, oy, w, h);
        context.font = '11px sans-serif';

        for (const cell of tbl.cells) {
          const cx = ox + cell.col * cellW;
          const cy = oy + cell.row * cellH;
          if (cell.bgColor) {
            context.fillStyle = resolveOrrnnColorToken(cell.bgColor);
            context.fillRect(cx + 1, cy + 1, cellW - 2, cellH - 2);
          }
          context.strokeStyle = resolveOrrnnColorToken(tbl.borderColor ?? 'token:border');
          context.strokeRect(cx, cy, cellW, cellH);
          context.fillStyle = resolveOrrnnColorToken(cell.textColor ?? 'token:text');
          context.fillText(cell.text, cx + 6, cy + 15, cellW - 12);
        }
        context.restore();
      }

      context.restore();
    });
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart as IChartApi;
    this.series = param.series as ISeriesApi<SeriesType, Time>;
    this.requestUpdateFn = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdateFn = null;
  }

  setSnapshot(snapshot: RenderedPrimitiveSnapshot): void {
    this.snapshot = snapshot;
    this.requestUpdateFn?.();
  }

  getSnapshot(): RenderedPrimitiveSnapshot {
    return this.snapshot;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }
}

export interface HostedIndicatorEntry {
  instanceId: string;
  scriptId: string;
  title: string;
  manifest: Rx5Manifest;
  overlay: boolean;
  paneIndex: number;
  visible: boolean;
  inputs: Record<string, number | boolean | string>;
  outputs: RuntimeOutputs | null;
  lastElapsedMs: number;
}

interface InternalIndicatorSlot {
  instanceId: string;
  scriptId: string;
  rx5Bytes: Uint8Array;
  manifest: Rx5Manifest;
  inputs: Record<string, number | boolean | string>;
  visible: boolean;
  paneApi: IPaneApi<Time> | null;
  paneIndex: number;
  seriesList: Array<ISeriesApi<SeriesType, Time>>;
  hostSeriesRef: ISeriesApi<SeriesType, Time> | null;
  plotSeriesMap: Map<string, ISeriesApi<SeriesType, Time>>;
  priceLines: IPriceLine[];
  markersPlugin: ISeriesMarkersPluginApi<Time> | null;
  drawingsPrimitive: OrrnnDrawingsPrimitive | null;
  lastOutputs: RuntimeOutputs | null;
  lastElapsedMs: number;
  entityRev: number;
  symbol: string;
  timeframe: string;
  scopeMode: 'symbol_all_tf' | 'symbol_tf';
}

function packBarsForWorker(bars: readonly BarInput[]): Float64Array {
  const packed = new Float64Array(bars.length * 8);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const off = i * 8;
    packed[off] = b.time;
    packed[off + 1] = b.open;
    packed[off + 2] = b.high;
    packed[off + 3] = b.low;
    packed[off + 4] = b.close;
    packed[off + 5] = b.volume;
    packed[off + 6] = b.barIndex ?? Number.NaN;
    packed[off + 7] = (b.isBarClosed !== false ? 1 : 0) | (b.isRealtime ? 2 : 0);
  }
  return packed;
}

export class OrrnnIndicatorHost {
  private chart: IChartApi | null = null;
  private pane0BaseSeries: ISeriesApi<SeriesType, Time> | null = null;
  private bars: BarInput[] = [];
  private packedBarsCache: Float64Array | null = null;
  private worker: IndicatorWorkerClientPort | null = null;
  private cleanupPort: (() => void) | null = null;
  private reqCounter = 0;
  private readonly pending = new Map<
    string,
    { resolve: (res: IndicatorWorkerResponse) => void; reject: (err: Error) => void }
  >();
  private readonly slots = new Map<string, InternalIndicatorSlot>();
  private readonly listeners = new Set<() => void>();
  private syncAdapter: IWorkspaceSyncAdapter | null = null;
  private unsubSync: (() => void) | null = null;
  private currentSymbol = '';
  private currentTimeframe = '';
  private readonly remoteApplyQueue = new Map<string, Promise<void>>();

  constructor(private readonly workerFactory?: () => IndicatorWorkerClientPort) {}

  setChart(chart: IChartApi | null, pane0BaseSeries?: ISeriesApi<SeriesType, Time> | null): void {
    this.chart = chart;
    this.pane0BaseSeries = pane0BaseSeries ?? null;
  }

  setMarketContext(symbol: string, timeframe: string): void {
    this.currentSymbol = symbol.trim().toUpperCase();
    this.currentTimeframe = timeframe.trim();
  }

  setBars(bars: readonly BarInput[]): void {
    this.bars = bars.slice();
    this.packedBarsCache = packBarsForWorker(this.bars);
  }

  attachWorkspaceSync(syncAdapter: IWorkspaceSyncAdapter): () => void {
    this.unsubSync?.();
    this.syncAdapter = syncAdapter;
    this.unsubSync = syncAdapter.subscribe((delta) => {
      if (delta.entity_type !== 'indicator') return;
      if (delta.op === 'delete') {
        void this.removeIndicator(delta.entity_id, { skipSync: true });
      } else if (delta.op === 'upsert') {
        const inst = (delta.payload_json ?? delta.payload) as unknown as ChartIndicatorInstance | undefined;
        if (inst?.instance_id) {
          void this.enqueueRemoteApply(inst);
        }
      }
    });
    return () => {
      this.unsubSync?.();
      this.unsubSync = null;
    };
  }

  async hydrateFromWorkspaceSnapshot(symbol: string, timeframe: string): Promise<void> {
    this.setMarketContext(symbol, timeframe);
    if (!this.syncAdapter) return;
    const snap = await this.syncAdapter.getSnapshot(symbol, timeframe);
    for (const ind of snap.indicators ?? []) {
      if (!ind.deleted_at) {
        await this.enqueueRemoteApply(ind);
      }
    }
  }

  private enqueueRemoteApply(inst: ChartIndicatorInstance): Promise<void> {
    const id = inst.instance_id;
    const prev = this.remoteApplyQueue.get(id) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.applyRemoteIndicator(inst))
      .finally(() => {
        if (this.remoteApplyQueue.get(id) === next) {
          this.remoteApplyQueue.delete(id);
        }
      });
    this.remoteApplyQueue.set(id, next);
    return next;
  }

  private async applyRemoteIndicator(inst: ChartIndicatorInstance): Promise<void> {
    if (!inst || !inst.instance_id || inst.deleted_at) return;
    if (this.syncAdapter?.isDeletedTombstone?.('indicator', inst.instance_id)) return;
    const instSymbol = (inst.symbol || '').trim().toUpperCase();
    if (this.currentSymbol && instSymbol && instSymbol !== this.currentSymbol) return;
    if (inst.scope_mode === 'symbol_tf' && this.currentTimeframe && inst.timeframe !== this.currentTimeframe) {
      return;
    }

    const existing = this.slots.get(inst.instance_id);
    if (existing) {
      await this.updateIndicator(inst.instance_id, inst.inputs_json ?? {}, inst.visible, { skipSync: true });
      if (typeof inst.entity_rev === 'number' && inst.entity_rev > 0) {
        existing.entityRev = inst.entity_rev;
      }
      return;
    }

    if (!inst.script_id || !this.syncAdapter?.fetchScriptRx5) return;
    const rx5Bytes = await this.syncAdapter.fetchScriptRx5(inst.script_id);
    if (!rx5Bytes) return;
    await this.addOrReplaceIndicator({
      instanceId: inst.instance_id,
      scriptId: inst.script_id,
      rx5Bytes,
      inputs: inst.inputs_json ?? {},
      visible: inst.visible,
      symbol: inst.symbol,
      timeframe: inst.timeframe,
      scopeMode: inst.scope_mode,
      entityRev: inst.entity_rev,
      skipSync: true,
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    this.listeners.forEach((fn) => fn());
  }

  private ensureWorker(): IndicatorWorkerClientPort {
    if (this.worker) return this.worker;

    if (this.workerFactory) {
      this.worker = this.workerFactory();
    } else if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(
          new URL('../../workers/orrnn-indicator.worker.ts', import.meta.url),
          { type: 'module' },
        ) as unknown as IndicatorWorkerClientPort;
      } catch {
        this.worker = this.createMessageChannelPort();
      }
    } else {
      this.worker = this.createMessageChannelPort();
    }

    this.worker.onmessage = (event: MessageEvent<IndicatorWorkerResponse>) => {
      const resp = event.data;
      if (resp?.packedPlots && resp.outputs) {
        for (let i = 0; i < resp.packedPlots.length; i++) {
          const item = resp.packedPlots[i];
          const plot = resp.outputs.plots[item.plotIndex];
          if (!plot) continue;
          const data = item.data;
          const count = Math.floor(data.length / 2);
          const points = new Array(count);
          for (let j = 0; j < count; j++) {
            points[j] = { time: data[j * 2], value: data[j * 2 + 1] };
          }
          plot.points = points;
        }
        resp.packedPlots = undefined;
      }
      const { requestId } = resp ?? {};
      const waiter = this.pending.get(requestId);
      if (!waiter) return;
      this.pending.delete(requestId);
      waiter.resolve(resp);
    };
    this.worker.onerror = (event: ErrorEvent) => {
      const err = new Error(event.message || 'Indicator worker error');
      this.pending.forEach((w) => w.reject(err));
      this.pending.clear();
    };
    return this.worker;
  }

  private createMessageChannelPort(): IndicatorWorkerClientPort {
    if (typeof MessageChannel !== 'undefined') {
      const channel = new MessageChannel();
      this.cleanupPort = attachIndicatorWorkerPort(channel.port2 as unknown as IndicatorWorkerPortLike);
      channel.port1.start?.();
      channel.port2.start?.();
      return {
        postMessage: (msg, transfer) => channel.port1.postMessage(msg, transfer ?? []),
        set onmessage(fn) {
          channel.port1.onmessage = fn as unknown as ((ev: MessageEvent) => void) | null;
        },
        get onmessage() {
          return channel.port1.onmessage as ((ev: MessageEvent<IndicatorWorkerResponse>) => void) | null;
        },
        terminate: () => {
          channel.port1.close();
          channel.port2.close();
        },
      };
    }
    throw new Error('Neither Web Worker nor MessageChannel is available in this runtime');
  }

  private sendWorkerRequest(
    req: DistributiveOmit<IndicatorWorkerRequest, 'requestId'>,
    transfer?: Transferable[],
  ): Promise<IndicatorWorkerResponse> {
    const worker = this.ensureWorker();
    const requestId = `ind_${++this.reqCounter}`;
    const fullReq = { ...req, requestId } as IndicatorWorkerRequest;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      try {
        worker.postMessage(fullReq, transfer);
      } catch (err) {
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async addOrReplaceIndicator(params: {
    instanceId: string;
    scriptId: string;
    rx5Bytes: Uint8Array;
    inputs?: Record<string, number | boolean | string>;
    visible?: boolean;
    bars?: readonly BarInput[];
    symbol?: string;
    timeframe?: string;
    scopeMode?: 'symbol_all_tf' | 'symbol_tf';
    entityRev?: number;
    skipSync?: boolean;
  }): Promise<HostedIndicatorEntry> {
    const existing = this.slots.get(params.instanceId);
    if (existing) {
      await this.removeIndicator(params.instanceId, { skipSync: true });
    }

    const barsToRun = params.bars ?? this.bars;
    const packedBars =
      !params.bars && this.packedBarsCache
        ? this.packedBarsCache.slice()
        : packBarsForWorker(barsToRun);

    const resp = await this.sendWorkerRequest(
      {
        type: 'execute_bars',
        instanceId: params.instanceId,
        rx5Bytes: params.rx5Bytes,
        packedBars,
        inputs: params.inputs,
      },
      [packedBars.buffer],
    );

    if (resp.type === 'error' || !resp.outputs) {
      const msg = typeof resp.error === 'string' ? resp.error : resp.error?.message ?? 'Indicator execution failed';
      throw new Error(msg);
    }

    const manifest = resp.handle?.manifest ?? decodeAndVerifyRx5(params.rx5Bytes).manifest;
    const defaultInputs: Record<string, number | boolean | string> = {};
    for (const inp of manifest.inputs) {
      defaultInputs[inp.id] = inp.defval;
    }
    const mergedInputs = { ...defaultInputs, ...(params.inputs ?? {}) };

    let paneApi: IPaneApi<Time> | null = null;
    let paneIndex = 0;
    if (!manifest.overlay && this.chart && typeof this.chart.addPane === 'function') {
      paneApi = this.chart.addPane(true);
      paneIndex = paneApi.paneIndex();
      paneApi.setStretchFactor?.(0.3);
    } else if (!manifest.overlay) {
      paneIndex = 1;
    }

    const slot: InternalIndicatorSlot = {
      instanceId: params.instanceId,
      scriptId: params.scriptId,
      rx5Bytes: params.rx5Bytes.slice(),
      manifest,
      inputs: mergedInputs,
      visible: params.visible !== false,
      paneApi,
      paneIndex,
      seriesList: [],
      hostSeriesRef: null,
      plotSeriesMap: new Map(),
      priceLines: [],
      markersPlugin: null,
      drawingsPrimitive: null,
      lastOutputs: resp.outputs,
      lastElapsedMs: resp.elapsedMs ?? 0,
      entityRev: params.entityRev && params.entityRev > 0 ? params.entityRev : 1,
      symbol: params.symbol ?? 'EURUSD',
      timeframe: params.timeframe ?? 'M1',
      scopeMode: params.scopeMode ?? 'symbol_all_tf',
    };
    this.slots.set(params.instanceId, slot);
    this.renderSlotOutputs(slot, resp.outputs);

    if (!params.skipSync && this.syncAdapter) {
      const saved = await this.syncAdapter.upsertIndicator({
        instance_id: slot.instanceId,
        broker_id: '',
        account_login: 0,
        symbol: slot.symbol,
        timeframe: slot.timeframe,
        scope_mode: slot.scopeMode,
        script_id: slot.scriptId,
        pane_id: slot.manifest.overlay ? 'pane-0' : `pane-${slot.paneIndex}`,
        inputs_json: slot.inputs,
        style_json: {},
        visible: slot.visible,
        z_order: slot.paneIndex,
        entity_rev: slot.entityRev,
        updated_by_client: '',
      });
      if (typeof saved?.entity_rev === 'number' && saved.entity_rev > 0) {
        slot.entityRev = saved.entity_rev;
      }
    }

    this.notify();
    return this.toEntry(slot);
  }

  async updateIndicator(
    instanceId: string,
    inputs: Record<string, number | boolean | string>,
    visible?: boolean,
    opts?: { skipSync?: boolean },
  ): Promise<HostedIndicatorEntry | null> {
    const slot = this.slots.get(instanceId);
    if (!slot) return null;

    slot.inputs = { ...slot.inputs, ...inputs };
    if (visible !== undefined) slot.visible = visible;

    const packedBars = this.packedBarsCache
      ? this.packedBarsCache.slice()
      : packBarsForWorker(this.bars);
    const resp = await this.sendWorkerRequest(
      {
        type: 'execute_bars',
        instanceId,
        rx5Bytes: slot.rx5Bytes,
        packedBars,
        inputs: slot.inputs,
      },
      [packedBars.buffer],
    );
    if (resp.type === 'execute_result' && resp.outputs) {
      slot.lastOutputs = resp.outputs;
      slot.lastElapsedMs = resp.elapsedMs ?? 0;
      this.renderSlotOutputs(slot, resp.outputs);
    }

    if (!opts?.skipSync && this.syncAdapter) {
      const prevRev = slot.entityRev;
      const saved = await this.syncAdapter.upsertIndicator({
        instance_id: slot.instanceId,
        broker_id: '',
        account_login: 0,
        symbol: slot.symbol,
        timeframe: slot.timeframe,
        scope_mode: slot.scopeMode,
        script_id: slot.scriptId,
        pane_id: slot.manifest.overlay ? 'pane-0' : `pane-${slot.paneIndex}`,
        inputs_json: slot.inputs,
        style_json: {},
        visible: slot.visible,
        z_order: slot.paneIndex,
        entity_rev: prevRev + 1,
        base_entity_rev: prevRev,
        updated_by_client: '',
      });
      slot.entityRev = typeof saved?.entity_rev === 'number' && saved.entity_rev > 0 ? saved.entity_rev : prevRev + 1;
    }

    this.notify();
    return this.toEntry(slot);
  }

  async stepBar(bar: BarInput): Promise<void> {
    this.packedBarsCache = null;
    const idx = this.bars.findIndex((b) => b.time === bar.time);
    if (idx >= 0) this.bars[idx] = bar;
    else this.bars.push(bar);

    for (const slot of this.slots.values()) {
      const resp = await this.sendWorkerRequest({
        type: 'step_bar',
        instanceId: slot.instanceId,
        bar,
      });
      if (resp.type === 'step_result' && resp.outputs) {
        slot.lastOutputs = resp.outputs;
        slot.lastElapsedMs = resp.elapsedMs ?? 0;
        this.renderSlotOutputs(slot, resp.outputs);
      }
    }
    this.notify();
  }

  async stepTick(tick: TickInput): Promise<void> {
    for (const slot of this.slots.values()) {
      const resp = await this.sendWorkerRequest({
        type: 'step_tick',
        instanceId: slot.instanceId,
        tick,
      });
      if (resp.type === 'step_result' && resp.outputs) {
        slot.lastOutputs = resp.outputs;
        slot.lastElapsedMs = resp.elapsedMs ?? 0;
        this.renderSlotOutputs(slot, resp.outputs);
      }
    }
    this.notify();
  }

  async removeIndicator(instanceId: string, opts?: { skipSync?: boolean }): Promise<void> {
    const slot = this.slots.get(instanceId);
    if (!slot) return;

    this.clearSlotChartArtifacts(slot);
    this.slots.delete(instanceId);

    if (slot.paneApi && this.chart && typeof this.chart.removePane === 'function') {
      const paneIdx = slot.paneApi.paneIndex();
      const stillInUse = Array.from(this.slots.values()).some((s) => s.paneIndex === paneIdx);
      if (!stillInUse && paneIdx > 0) {
        try {
          this.chart.removePane(paneIdx);
        } catch {
          // Ignore already removed pane
        }
      }
    }

    if (this.worker) {
      await this.sendWorkerRequest({ type: 'dispose', instanceId }).catch(() => undefined);
    }

    if (!opts?.skipSync && this.syncAdapter) {
      await this.syncAdapter.deleteIndicator(instanceId);
    }
    this.notify();
  }

  getIndicators(): HostedIndicatorEntry[] {
    return Array.from(this.slots.values()).map((slot) => this.toEntry(slot));
  }

  getIndicator(instanceId: string): HostedIndicatorEntry | undefined {
    const slot = this.slots.get(instanceId);
    return slot ? this.toEntry(slot) : undefined;
  }

  getLastPrimitiveSnapshot(instanceId: string): RenderedPrimitiveSnapshot | null {
    return this.slots.get(instanceId)?.drawingsPrimitive?.getSnapshot() ?? null;
  }

  dispose(): void {
    for (const slot of this.slots.values()) {
      this.clearSlotChartArtifacts(slot);
    }
    this.slots.clear();
    this.pending.forEach((w) => w.reject(new Error('Indicator host disposed')));
    this.pending.clear();
    this.cleanupPort?.();
    this.cleanupPort = null;
    this.worker?.terminate?.();
    this.worker = null;
    this.unsubSync?.();
    this.unsubSync = null;
    this.listeners.clear();
  }

  private toEntry(slot: InternalIndicatorSlot): HostedIndicatorEntry {
    return {
      instanceId: slot.instanceId,
      scriptId: slot.scriptId,
      title: slot.manifest.title,
      manifest: slot.manifest,
      overlay: slot.manifest.overlay,
      paneIndex: slot.paneIndex,
      visible: slot.visible,
      inputs: { ...slot.inputs },
      outputs: slot.lastOutputs,
      lastElapsedMs: slot.lastElapsedMs,
    };
  }

  private clearSlotChartArtifacts(slot: InternalIndicatorSlot): void {
    const hostSeries = slot.hostSeriesRef ?? slot.seriesList[0] ?? null;
    if (slot.markersPlugin) {
      try {
        slot.markersPlugin.setMarkers([]);
        slot.markersPlugin.detach();
      } catch {
        // Ignore detached markers
      }
      slot.markersPlugin = null;
    }
    for (const pl of slot.priceLines) {
      try {
        hostSeries?.removePriceLine(pl);
      } catch {
        // Ignore removed price line
      }
    }
    slot.priceLines = [];

    if (slot.drawingsPrimitive && hostSeries) {
      try {
        hostSeries.detachPrimitive(slot.drawingsPrimitive);
      } catch {
        // Ignore detached primitive
      }
    }
    slot.drawingsPrimitive = null;
    slot.hostSeriesRef = null;

    if (this.chart) {
      for (const s of slot.seriesList) {
        try {
          this.chart.removeSeries(s);
        } catch {
          // Ignore removed series
        }
      }
    }
    slot.seriesList = [];
    slot.plotSeriesMap.clear();
  }

  private ensurePlotSeries(
    slot: InternalIndicatorSlot,
    plot: PlotSeriesOutput,
    resolveColor: (raw?: string) => string = resolveOrrnnColorToken,
  ): ISeriesApi<SeriesType, Time> | null {
    const existing = slot.plotSeriesMap.get(plot.id);
    if (existing) return existing;
    if (!this.chart) return null;

    const color = resolveColor(plot.color);
    const commonOpts = {
      title: plot.title,
      visible: slot.visible,
      lastValueVisible: false,
      priceLineVisible: false,
    };

    let series: ISeriesApi<SeriesType, Time>;
    if (plot.style === 'histogram' || plot.style === 'columns') {
      series = this.chart.addSeries(
        HistogramSeries,
        { ...commonOpts, color },
        slot.paneIndex,
      );
    } else if (plot.style === 'area') {
      series = this.chart.addSeries(
        AreaSeries,
        { ...commonOpts, lineColor: color, lineWidth: toLwcLineWidth(plot.lineWidth) },
        slot.paneIndex,
      );
    } else {
      series = this.chart.addSeries(
        LineSeries,
        {
          ...commonOpts,
          color,
          lineWidth: toLwcLineWidth(plot.lineWidth),
          lineType: plot.style === 'step' ? LineType.WithSteps : LineType.Simple,
          pointMarkersVisible: plot.style === 'circles',
          lineVisible: plot.style !== 'circles',
        },
        slot.paneIndex,
      );
    }

    slot.plotSeriesMap.set(plot.id, series);
    slot.seriesList.push(series);
    return series;
  }

  private renderSlotOutputs(slot: InternalIndicatorSlot, outputs: RuntimeOutputs): void {
    const tokenCache = new Map<string, string>();
    const hasRootStyles =
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      typeof getComputedStyle === 'function' &&
      ((document.styleSheets && document.styleSheets.length > 0) ||
        document.documentElement.style.length > 0);
    const rootComputedStyle = hasRootStyles ? getComputedStyle(document.documentElement) : null;
    const resolveCachedColor = (raw?: string): string => {
      const key = raw || 'token:info';
      let resolved = tokenCache.get(key);
      if (resolved === undefined) {
        resolved = resolveOrrnnColorWithStyle(raw, rootComputedStyle);
        tokenCache.set(key, resolved);
      }
      return resolved;
    };

    // Update or create plot series
    for (const plot of outputs.plots) {
      const existed = slot.plotSeriesMap.has(plot.id);
      const series = this.ensurePlotSeries(slot, plot, resolveCachedColor);
      if (series) {
        if (existed) {
          series.applyOptions({ visible: slot.visible });
        }
        const plotDefaultColor = plot.color;
        const pts = plot.points;
        let hasColorOverride = plot.hasPointColors === true;
        if (!hasColorOverride && plot.hasPointColors === undefined) {
          for (let i = 0; i < pts.length; i++) {
            const c = pts[i].color;
            if (c && c !== plotDefaultColor) {
              hasColorOverride = true;
              break;
            }
          }
        }
        if (!hasColorOverride) {
          series.setData(pts as unknown as Array<{ time: Time; value: number }>);
        } else {
          const points = new Array(pts.length);
          for (let i = 0; i < pts.length; i++) {
            const pt = pts[i];
            points[i] = pt.color && pt.color !== plotDefaultColor
              ? { time: pt.time as Time, value: pt.value, color: resolveCachedColor(pt.color) }
              : { time: pt.time as Time, value: pt.value };
          }
          series.setData(points);
        }
      }
    }

    const hostSeries = slot.seriesList[0] ?? (slot.manifest.overlay ? this.pane0BaseSeries : null);
    if (!hostSeries) return;
    slot.hostSeriesRef = hostSeries;

    // Update HLines
    if (slot.priceLines.length > 0) {
      for (const pl of slot.priceLines) {
        try {
          hostSeries.removePriceLine(pl);
        } catch {
          // Ignore
        }
      }
      slot.priceLines = [];
    }
    if (slot.visible && outputs.hlines.length > 0) {
      slot.priceLines = outputs.hlines.map((hl: HLineOutput) =>
        hostSeries.createPriceLine({
          price: hl.price,
          color: resolveCachedColor(hl.color),
          lineWidth: toLwcLineWidth(hl.lineWidth),
          lineStyle: toLwcLineStyle(hl.lineStyle),
          axisLabelVisible: true,
          title: hl.title,
        }),
      );
    }

    // Update Markers via LWC v5 createSeriesMarkers
    if (outputs.markers.length > 0 || slot.markersPlugin) {
      const lwcMarkers: SeriesMarker<Time>[] =
        outputs.markers.length > 0 && slot.visible
          ? outputs.markers.map((m: MarkerOutput) => ({
              time: m.time as Time,
              position: m.position,
              shape: m.shape,
              color: resolveCachedColor(m.color),
              text: m.text,
              size: m.size,
            }))
          : [];
      if (!slot.markersPlugin && lwcMarkers.length > 0) {
        slot.markersPlugin = createSeriesMarkers(hostSeries, lwcMarkers);
      } else if (slot.markersPlugin) {
        slot.markersPlugin.setMarkers(lwcMarkers);
      }
    }

    // Update Per-Pane Clipped Boxes/Lines/Labels/Tables Primitive
    const hasDrawings =
      outputs.boxes.length > 0 ||
      outputs.lines.length > 0 ||
      outputs.labels.length > 0 ||
      outputs.tables.length > 0;
    if (hasDrawings && !slot.drawingsPrimitive) {
      slot.drawingsPrimitive = new OrrnnDrawingsPrimitive();
      hostSeries.attachPrimitive(slot.drawingsPrimitive);
    }
    if (slot.drawingsPrimitive) {
      slot.drawingsPrimitive.setSnapshot(
        slot.visible
          ? {
              paneIndex: slot.paneIndex,
              boxes: outputs.boxes,
              lines: outputs.lines,
              labels: outputs.labels,
              tables: outputs.tables,
            }
          : { paneIndex: slot.paneIndex, boxes: [], lines: [], labels: [], tables: [] },
      );
    }
  }
}
