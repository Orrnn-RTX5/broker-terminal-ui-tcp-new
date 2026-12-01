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
  type WorkerSecondaryBarUpdate,
  type WorkerSecondarySeriesInput,
  type WorkerSecondaryTickInput,
} from '../../workers/orrnn-indicator.worker';
import { decodeAndVerifyRx5 } from './orrnnRx5Codec';
import type {
  BarColorOutput,
  BarInput,
  BgColorOutput,
  BoxOutput,
  ChartIndicatorInstance,
  FillOutput,
  HLineOutput,
  IWorkspaceSyncAdapter,
  LabelOutput,
  LineOutput,
  MarkerOutput,
  PlotSeriesOutput,
  PolylineOutput,
  RuntimeOutputs,
  Rx5Manifest,
  Rx5VisualSchema,
  SymbolInfoInput,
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
  'token:tv_green': { cssVar: '--orrnn-color-green', namedFallback: 'seagreen' },
  'token:tv_red': { cssVar: '--orrnn-color-red', namedFallback: 'crimson' },
  'token:tv_blue': { cssVar: '--orrnn-color-blue', namedFallback: 'royalblue' },
  'token:tv_teal': { cssVar: '--orrnn-color-teal', namedFallback: 'teal' },
  'token:tv_aqua': { cssVar: '--orrnn-color-aqua', namedFallback: 'darkturquoise' },
  'token:tv_lime': { cssVar: '--orrnn-color-lime', namedFallback: 'springgreen' },
  'token:tv_maroon': { cssVar: '--orrnn-color-maroon', namedFallback: 'maroon' },
  'token:tv_purple': { cssVar: '--orrnn-color-purple', namedFallback: 'darkorchid' },
  'token:tv_fuchsia': { cssVar: '--orrnn-color-fuchsia', namedFallback: 'orchid' },
  'token:tv_orange': { cssVar: '--orrnn-color-orange', namedFallback: 'darkorange' },
  'token:tv_yellow': { cssVar: '--orrnn-color-yellow', namedFallback: 'gold' },
  'token:tv_gray': { cssVar: '--orrnn-color-gray', namedFallback: 'slategray' },
  'token:tv_silver': { cssVar: '--orrnn-color-silver', namedFallback: 'silver' },
  'token:tv_white': { cssVar: '--orrnn-color-white', namedFallback: 'gainsboro' },
  'token:tv_black': { cssVar: '--orrnn-color-black', namedFallback: 'black' },
  'token:tv_navy': { cssVar: '--orrnn-color-navy', namedFallback: 'navy' },
  'token:tv_olive': { cssVar: '--orrnn-color-olive', namedFallback: 'olive' },
};

export interface ResolvedOrrnnColor {
  color: string;
  alpha: number;
  hasExplicitAlpha: boolean;
}

const TRANSPARENT_COLOR_TOKENS = new Set([
  'transparent',
  'token:transparent',
  'none',
  'na',
  'nan',
]);

function resolveOrrnnColorAlphaWithStyle(
  rawColor: string | undefined,
  computedStyle: CSSStyleDeclaration | null,
): ResolvedOrrnnColor {
  const trimmed = (rawColor || 'token:info').trim();
  if (!trimmed || TRANSPARENT_COLOR_TOKENS.has(trimmed.toLowerCase())) {
    return { color: 'transparent', alpha: 0, hasExplicitAlpha: true };
  }

  let base = trimmed;
  let alpha = 1;
  let hasExplicitAlpha = false;
  const sep = trimmed.lastIndexOf('@');
  if (sep > 0) {
    const parsedAlpha = Number(trimmed.slice(sep + 1).trim());
    if (Number.isFinite(parsedAlpha)) {
      base = trimmed.slice(0, sep).trim();
      alpha = Math.max(0, Math.min(1, parsedAlpha));
      hasExplicitAlpha = true;
    }
  }

  if (!base || TRANSPARENT_COLOR_TOKENS.has(base.toLowerCase()) || alpha <= 0) {
    return { color: 'transparent', alpha: 0, hasExplicitAlpha: true };
  }

  const mapping = CSS_TOKEN_MAP[base];
  if (mapping) {
    if (computedStyle) {
      const computed = computedStyle.getPropertyValue(mapping.cssVar).trim();
      if (computed) return { color: computed, alpha, hasExplicitAlpha };
    }
    return { color: mapping.namedFallback, alpha, hasExplicitAlpha };
  }

  return { color: base || 'dodgerblue', alpha, hasExplicitAlpha };
}

function getSafeRootComputedStyle(element?: HTMLElement | null): CSSStyleDeclaration | null {
  if (typeof window !== 'undefined' && typeof getComputedStyle === 'function') {
    const target = element ?? (typeof document !== 'undefined' ? document.documentElement : null);
    if (!target) return null;
    const hasStylesheets = typeof document !== 'undefined' && document.styleSheets && document.styleSheets.length > 0;
    if (element || hasStylesheets || target.style.length > 0) {
      return getComputedStyle(target);
    }
  }
  return null;
}

export function resolveOrrnnColorWithAlpha(
  rawColor?: string,
  element?: HTMLElement | null,
): ResolvedOrrnnColor {
  return resolveOrrnnColorAlphaWithStyle(rawColor, getSafeRootComputedStyle(element));
}

function resolveOrrnnColorWithStyle(
  rawColor: string | undefined,
  computedStyle: CSSStyleDeclaration | null,
): string {
  const resolved = resolveOrrnnColorAlphaWithStyle(rawColor, computedStyle);
  return resolved.alpha <= 0 ? 'transparent' : resolved.color;
}

export function resolveOrrnnColorToken(rawColor?: string, element?: HTMLElement | null): string {
  const resolved = resolveOrrnnColorWithAlpha(rawColor, element);
  return resolved.alpha <= 0 ? 'transparent' : resolved.color;
}

function resolvePrimitiveFontSize(
  size?: 'tiny' | 'small' | 'normal' | 'large' | 'huge',
  defaultSize = 10,
): number {
  switch (size) {
    case 'tiny':
      return 9;
    case 'small':
      return 10;
    case 'normal':
      return 11;
    case 'large':
      return 13;
    case 'huge':
      return 16;
    default:
      return defaultSize;
  }
}

function resolveTimeX(
  timeScale: ReturnType<IChartApi['timeScale']>,
  series: ISeriesApi<SeriesType, Time>,
  rawTime: number,
  mediaWidth: number,
): { x: number | null; side: 'left' | 'right' | 'inside' } {
  const direct = timeScale.timeToCoordinate(rawTime as Time);
  if (direct !== null && Number.isFinite(direct)) {
    return { x: direct, side: 'inside' };
  }

  const bars = series.data?.();
  if (bars && bars.length > 0) {
    const len = bars.length;
    const firstTime = Number(bars[0].time);
    const lastTime = Number(bars[len - 1].time);
    if (Number.isFinite(firstTime) && Number.isFinite(lastTime)) {
      if (rawTime > firstTime && rawTime < lastTime) {
        let lo = 0;
        let hi = len - 1;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          const midTime = Number(bars[mid].time);
          if (midTime <= rawTime) lo = mid;
          else hi = mid;
        }
        const t0 = Number(bars[lo].time);
        const t1 = Number(bars[hi].time);
        if (Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0) {
          const x0 = timeScale.timeToCoordinate(t0 as Time);
          const x1 = timeScale.timeToCoordinate(t1 as Time);
          if (x0 !== null && x1 !== null && Number.isFinite(x0) && Number.isFinite(x1)) {
            const x = x0 + ((rawTime - t0) / (t1 - t0)) * (x1 - x0);
            return { x, side: 'inside' };
          }
        }
      } else if (rawTime > lastTime && len >= 2) {
        const tPrev = Number(bars[len - 2].time);
        const dt = lastTime - tPrev;
        if (dt > 0) {
          const xPrev = timeScale.timeToCoordinate(tPrev as Time);
          const xLast = timeScale.timeToCoordinate(lastTime as Time);
          if (xPrev !== null && xLast !== null && Number.isFinite(xPrev) && Number.isFinite(xLast)) {
            const x = xLast + ((rawTime - lastTime) / dt) * (xLast - xPrev);
            if (x <= mediaWidth) return { x, side: 'inside' };
            return { x: mediaWidth, side: 'right' };
          }
        }
      }
    }
  }

  const visible = timeScale.getVisibleRange?.();
  if (visible) {
    const fromVal = Number(visible.from);
    const toVal = Number(visible.to);
    if (Number.isFinite(fromVal) && rawTime < fromVal) {
      return { x: 0, side: 'left' };
    }
    if (Number.isFinite(toVal) && rawTime > toVal) {
      return { x: mediaWidth, side: 'right' };
    }
  }

  return { x: null, side: 'inside' };
}

export function toLwcLineStyle(style?: 'solid' | 'dashed' | 'dotted'): LineStyle {
  if (style === 'dotted') return LineStyle.Dotted;
  if (style === 'dashed') return LineStyle.Dashed;
  return LineStyle.Solid;
}

export function toLwcLineWidth(width?: number): 1 | 2 | 3 | 4 {
  const rounded = Math.round(width ?? 2);
  if (rounded <= 1) return 1;
  if (rounded === 2) return 2;
  if (rounded === 3) return 3;
  return 4;
}

function resolvePlotStyleOverride(
  overrides: Record<string, PlotStyleOverride> | undefined,
  plotId: string,
  plotIndex: number,
): PlotStyleOverride | undefined {
  if (!overrides) return undefined;
  return overrides[plotId] ?? overrides[`plot_${plotIndex}`];
}

export interface RenderedPrimitiveSnapshot {
  paneIndex: number;
  boxes: BoxOutput[];
  lines: LineOutput[];
  labels: LabelOutput[];
  tables: TableOutput[];
  polylines?: PolylineOutput[];
  fills?: FillOutput[];
  bgColors?: BgColorOutput[];
  barColors?: BarColorOutput[];
  plotsById?: Record<string, PlotSeriesOutput>;
}

interface SeriesBarDataItem {
  time: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  value?: number;
}

function readSeriesBars(series: ISeriesApi<SeriesType, Time>): SeriesBarDataItem[] {
  const dataFn = (series as ISeriesApi<SeriesType, Time> & { data?: () => readonly unknown[] }).data;
  if (typeof dataFn !== 'function') return [];
  const raw = dataFn.call(series);
  if (!Array.isArray(raw)) return [];
  return raw as SeriesBarDataItem[];
}

function estimateHalfBarWidth(
  timeScale: ReturnType<IChartApi['timeScale']>,
  bars: readonly SeriesBarDataItem[],
): number {
  if (bars.length < 2) return 4;
  for (let i = bars.length - 1; i >= 1; i--) {
    const x1 = timeScale.timeToCoordinate(bars[i].time as Time);
    const x0 = timeScale.timeToCoordinate(bars[i - 1].time as Time);
    if (x1 !== null && x0 !== null && Number.isFinite(x1) && Number.isFinite(x0)) {
      const step = Math.abs(x1 - x0);
      if (step > 0) return Math.max(2, Math.min(48, step * 0.45));
    }
  }
  return 4;
}

function drawBgColorsToCanvas(
  context: CanvasRenderingContext2D,
  timeScale: ReturnType<IChartApi['timeScale']>,
  series: ISeriesApi<SeriesType, Time>,
  bgColors: readonly BgColorOutput[],
  halfBarW: number,
  mediaWidth: number,
  mediaHeight: number,
  resolveColorAlpha: (raw?: string) => ResolvedOrrnnColor,
): void {
  for (const bg of bgColors) {
    for (const pt of bg.points) {
      const col = resolveColorAlpha(pt.color);
      if (col.alpha <= 0 || col.color === 'transparent') continue;
      const probe = resolveTimeX(timeScale, series, pt.time, mediaWidth);
      if (probe.x === null || probe.side !== 'inside') continue;
      if (probe.x + halfBarW < 0 || probe.x - halfBarW > mediaWidth) continue;
      context.save();
      context.globalAlpha = col.hasExplicitAlpha ? col.alpha : 0.18;
      context.fillStyle = col.color;
      context.fillRect(probe.x - halfBarW, 0, halfBarW * 2, mediaHeight);
      context.restore();
    }
  }
}

function drawFillsToCanvas(
  context: CanvasRenderingContext2D,
  timeScale: ReturnType<IChartApi['timeScale']>,
  series: ISeriesApi<SeriesType, Time>,
  fills: readonly FillOutput[],
  plotsById: Readonly<Record<string, PlotSeriesOutput>> | undefined,
  mediaWidth: number,
  resolveColorAlpha: (raw?: string) => ResolvedOrrnnColor,
): void {
  if (!plotsById || fills.length === 0) return;
  for (const fill of fills) {
    const p1 = plotsById[fill.plot1Id];
    const p2 = plotsById[fill.plot2Id];
    if (!p1 || !p2 || p1.points.length === 0 || p2.points.length === 0) continue;

    const p2Map = new Map<number, number>();
    for (const pt of p2.points) {
      if (Number.isFinite(pt.value)) p2Map.set(pt.time, pt.value);
    }

    const coords: Array<{ x: number; y1: number; y2: number }> = [];
    for (const pt of p1.points) {
      if (!Number.isFinite(pt.value)) continue;
      const v2 = p2Map.get(pt.time);
      if (v2 === undefined) continue;
      const probe = resolveTimeX(timeScale, series, pt.time, mediaWidth);
      if (probe.x === null) continue;
      const y1 = series.priceToCoordinate(pt.value);
      const y2 = series.priceToCoordinate(v2);
      if (y1 === null || y2 === null || !Number.isFinite(y1) || !Number.isFinite(y2)) continue;
      coords.push({ x: probe.x, y1, y2 });
    }
    if (coords.length < 2) continue;

    const col = resolveColorAlpha(fill.color ?? 'token:info');
    const fillAlpha = col.hasExplicitAlpha ? col.alpha : 0.2;
    if (fillAlpha <= 0 || col.color === 'transparent') continue;

    context.save();
    context.globalAlpha = fillAlpha;
    context.fillStyle = col.color;
    context.beginPath();
    context.moveTo(coords[0].x, coords[0].y1);
    for (let i = 1; i < coords.length; i++) {
      context.lineTo(coords[i].x, coords[i].y1);
    }
    for (let i = coords.length - 1; i >= 0; i--) {
      context.lineTo(coords[i].x, coords[i].y2);
    }
    context.closePath();
    context.fill();
    context.restore();
  }
}

function drawBarColorsToCanvas(
  context: CanvasRenderingContext2D,
  timeScale: ReturnType<IChartApi['timeScale']>,
  series: ISeriesApi<SeriesType, Time>,
  barColors: readonly BarColorOutput[],
  barByTime: ReadonlyMap<number, SeriesBarDataItem>,
  halfBarW: number,
  mediaWidth: number,
  mediaHeight: number,
  resolveColorAlpha: (raw?: string) => ResolvedOrrnnColor,
): void {
  const bodyW = Math.max(2, halfBarW * 1.3);
  for (const bc of barColors) {
    for (const pt of bc.points) {
      const col = resolveColorAlpha(pt.color);
      if (col.alpha <= 0 || col.color === 'transparent') continue;
      const probe = resolveTimeX(timeScale, series, pt.time, mediaWidth);
      if (probe.x === null || probe.side !== 'inside') continue;
      if (probe.x + bodyW < 0 || probe.x - bodyW > mediaWidth) continue;

      const bar = barByTime.get(pt.time);
      context.save();
      context.globalAlpha = col.alpha;
      context.fillStyle = col.color;
      context.strokeStyle = col.color;

      if (bar && bar.high !== undefined && bar.low !== undefined) {
        const yH = series.priceToCoordinate(bar.high);
        const yL = series.priceToCoordinate(bar.low);
        const yO = series.priceToCoordinate(bar.open ?? bar.close ?? bar.low);
        const yC = series.priceToCoordinate(bar.close ?? bar.open ?? bar.high);
        if (yH !== null && yL !== null && Number.isFinite(yH) && Number.isFinite(yL)) {
          context.lineWidth = 1;
          context.beginPath();
          context.moveTo(probe.x, yH);
          context.lineTo(probe.x, yL);
          context.stroke();
          if (yO !== null && yC !== null && Number.isFinite(yO) && Number.isFinite(yC)) {
            const top = Math.min(yO, yC);
            const h = Math.max(1.5, Math.abs(yC - yO));
            context.fillRect(probe.x - bodyW * 0.5, top, bodyW, h);
          }
        }
      } else {
        context.fillRect(probe.x - 1, 0, 2, mediaHeight);
      }
      context.restore();
    }
  }
}

function drawPolylinesToCanvas(
  context: CanvasRenderingContext2D,
  timeScale: ReturnType<IChartApi['timeScale']>,
  series: ISeriesApi<SeriesType, Time>,
  polylines: readonly PolylineOutput[],
  mediaWidth: number,
  resolveColorAlpha: (raw?: string) => ResolvedOrrnnColor,
): void {
  for (const poly of polylines) {
    const coords: Array<{ x: number; y: number }> = [];
    for (const pt of poly.points) {
      const probe = resolveTimeX(timeScale, series, pt.time, mediaWidth);
      const y = series.priceToCoordinate(pt.price);
      if (probe.x === null || y === null || !Number.isFinite(y)) continue;
      coords.push({ x: probe.x, y });
    }
    if (coords.length < 2) continue;

    context.save();
    context.beginPath();
    context.moveTo(coords[0].x, coords[0].y);
    if (poly.curved && coords.length >= 3) {
      for (let i = 1; i < coords.length - 1; i++) {
        const midX = (coords[i].x + coords[i + 1].x) * 0.5;
        const midY = (coords[i].y + coords[i + 1].y) * 0.5;
        context.quadraticCurveTo(coords[i].x, coords[i].y, midX, midY);
      }
      const last = coords[coords.length - 1];
      context.lineTo(last.x, last.y);
    } else {
      for (let i = 1; i < coords.length; i++) {
        context.lineTo(coords[i].x, coords[i].y);
      }
    }
    if (poly.closed) {
      context.closePath();
      if (poly.fillColor) {
        const fc = resolveColorAlpha(poly.fillColor);
        const fillAlpha = fc.hasExplicitAlpha ? fc.alpha : 0.2;
        if (fillAlpha > 0 && fc.color !== 'transparent') {
          context.globalAlpha = fillAlpha;
          context.fillStyle = fc.color;
          context.fill();
        }
      }
    }

    const lineW = poly.lineWidth ?? 1;
    const sc = resolveColorAlpha(poly.lineColor ?? 'token:info');
    if (lineW > 0 && sc.alpha > 0 && sc.color !== 'transparent') {
      context.globalAlpha = sc.alpha;
      context.strokeStyle = sc.color;
      context.lineWidth = lineW;
      if (poly.lineStyle === 'dashed') context.setLineDash([6, 4]);
      else if (poly.lineStyle === 'dotted') context.setLineDash([2, 3]);
      else context.setLineDash([]);
      context.stroke();
    }
    context.restore();
  }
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
    const polylines = snap.polylines ?? [];
    const fills = snap.fills ?? [];
    const bgColors = snap.bgColors ?? [];
    const barColors = snap.barColors ?? [];
    if (
      snap.boxes.length === 0 &&
      snap.lines.length === 0 &&
      snap.labels.length === 0 &&
      snap.tables.length === 0 &&
      polylines.length === 0 &&
      fills.length === 0 &&
      bgColors.length === 0 &&
      barColors.length === 0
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
      const rootComputedStyle = getSafeRootComputedStyle();
      const resolveColorAlpha = (raw?: string): ResolvedOrrnnColor =>
        resolveOrrnnColorAlphaWithStyle(raw, rootComputedStyle);

      if (bgColors.length > 0 || barColors.length > 0) {
        const seriesBars = readSeriesBars(series);
        const halfBarW = estimateHalfBarWidth(timeScale, seriesBars);
        if (bgColors.length > 0) {
          drawBgColorsToCanvas(
            context,
            timeScale,
            series,
            bgColors,
            halfBarW,
            mediaWidth,
            mediaHeight,
            resolveColorAlpha,
          );
        }
        if (barColors.length > 0) {
          const barByTime = new Map<number, SeriesBarDataItem>();
          for (const b of seriesBars) barByTime.set(Number(b.time), b);
          drawBarColorsToCanvas(
            context,
            timeScale,
            series,
            barColors,
            barByTime,
            halfBarW,
            mediaWidth,
            mediaHeight,
            resolveColorAlpha,
          );
        }
      }

      if (fills.length > 0) {
        drawFillsToCanvas(context, timeScale, series, fills, snap.plotsById, mediaWidth, resolveColorAlpha);
      }

      // Draw boxes
      for (const box of snap.boxes) {
        const leftProbe = resolveTimeX(timeScale, series, box.leftTime, mediaWidth);
        const rightProbe = resolveTimeX(timeScale, series, box.rightTime, mediaWidth);
        const extend = box.extend ?? 'none';

        let x1 = leftProbe.x;
        let x2 = rightProbe.x;
        if (extend === 'left' || extend === 'both') x1 = 0;
        if (extend === 'right' || extend === 'both') x2 = mediaWidth;
        if (x1 === null || x2 === null) continue;
        if (
          extend === 'none' &&
          ((leftProbe.side === 'left' && rightProbe.side === 'left') ||
            (leftProbe.side === 'right' && rightProbe.side === 'right'))
        ) {
          continue;
        }

        const y1 = series.priceToCoordinate(box.topPrice);
        const y2 = series.priceToCoordinate(box.bottomPrice);
        if (y1 === null || y2 === null || !Number.isFinite(y1) || !Number.isFinite(y2)) continue;
        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        if (right < 0 || left > mediaWidth || bottom < 0 || top > mediaHeight) continue;
        const width = Math.max(1, right - left);
        const height = Math.max(1, bottom - top);

        context.save();
        if (box.bgColor) {
          const bg = resolveColorAlpha(box.bgColor);
          const fillAlpha = bg.hasExplicitAlpha ? bg.alpha : 0.22;
          if (fillAlpha > 0) {
            context.globalAlpha = fillAlpha;
            context.fillStyle = bg.color;
            context.fillRect(left, top, width, height);
            context.globalAlpha = 1;
          }
        }

        const borderWidth = box.borderWidth ?? 1;
        if (borderWidth > 0) {
          const border = resolveColorAlpha(box.borderColor ?? 'token:info');
          if (border.alpha > 0) {
            context.globalAlpha = border.alpha;
            context.strokeStyle = border.color;
            context.lineWidth = borderWidth;
            if (box.borderStyle === 'dashed') context.setLineDash([6, 4]);
            else if (box.borderStyle === 'dotted') context.setLineDash([2, 3]);
            else context.setLineDash([]);
            context.strokeRect(left, top, width, height);
            context.setLineDash([]);
            context.globalAlpha = 1;
          }
        }

        if (box.text && box.text.trim().length > 0) {
          const txt = resolveColorAlpha(box.textColor ?? 'token:tv_white');
          if (txt.alpha > 0) {
            const fontSize = resolvePrimitiveFontSize(box.textSize, 10);
            const visLeft = Math.max(0, left);
            const visRight = Math.min(mediaWidth, right);
            const hAlign = box.textHAlign ?? 'center';
            const vAlign = box.textVAlign ?? 'center';
            const padX = 6;
            const padY = 4;
            const tx =
              hAlign === 'left'
                ? visLeft + padX
                : hAlign === 'right'
                  ? visRight - padX
                  : visLeft + (visRight - visLeft) / 2;
            const ty =
              vAlign === 'top'
                ? top + padY
                : vAlign === 'bottom'
                  ? top + height - padY
                  : top + height / 2;
            context.globalAlpha = txt.alpha;
            context.fillStyle = txt.color;
            context.font = `500 ${fontSize}px sans-serif`;
            context.textAlign = hAlign === 'left' ? 'left' : hAlign === 'right' ? 'right' : 'center';
            context.textBaseline = vAlign === 'top' ? 'top' : vAlign === 'bottom' ? 'bottom' : 'middle';
            context.fillText(box.text, tx, ty);
            context.globalAlpha = 1;
          }
        }
        context.restore();
      }

      // Draw polylines
      if (polylines.length > 0) {
        drawPolylinesToCanvas(context, timeScale, series, polylines, mediaWidth, resolveColorAlpha);
      }

      // Draw lines
      for (const ln of snap.lines) {
        const p1 = resolveTimeX(timeScale, series, ln.x1Time, mediaWidth);
        const p2 = resolveTimeX(timeScale, series, ln.x2Time, mediaWidth);
        const extend = ln.extend ?? 'none';
        if (p1.x === null || p2.x === null) continue;
        if (
          extend === 'none' &&
          ((p1.side === 'left' && p2.side === 'left') ||
            (p1.side === 'right' && p2.side === 'right'))
        ) {
          continue;
        }

        const y1Raw = series.priceToCoordinate(ln.y1Price);
        const y2Raw = series.priceToCoordinate(ln.y2Price);
        if (y1Raw === null || y2Raw === null || !Number.isFinite(y1Raw) || !Number.isFinite(y2Raw)) continue;

        let x1: number = p1.x;
        let y1: number = y1Raw;
        let x2: number = p2.x;
        let y2: number = y2Raw;

        if (x2 !== x1) {
          const slope = (y2 - y1) / (x2 - x1);
          if (extend === 'left' || extend === 'both') {
            y1 = y1 + slope * (0 - x1);
            x1 = 0;
          }
          if (extend === 'right' || extend === 'both') {
            y2 = y2 + slope * (mediaWidth - x2);
            x2 = mediaWidth;
          }
        } else if (extend !== 'none') {
          y1 = 0;
          y2 = mediaHeight;
        }

        if (Math.max(x1, x2) < 0 || Math.min(x1, x2) > mediaWidth) continue;
        if (Math.max(y1, y2) < 0 || Math.min(y1, y2) > mediaHeight) continue;

        const lineWidth = ln.width ?? 1;
        const strokeCol = resolveColorAlpha(ln.color ?? 'token:info');
        if (lineWidth <= 0 || strokeCol.alpha <= 0) continue;

        context.save();
        context.globalAlpha = strokeCol.alpha;
        context.strokeStyle = strokeCol.color;
        context.lineWidth = lineWidth;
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
        const probe = resolveTimeX(timeScale, series, lbl.time, mediaWidth);
        const y = series.priceToCoordinate(lbl.price);
        if (probe.x === null || probe.side !== 'inside' || y === null || !Number.isFinite(y)) continue;
        const x = probe.x;
        if (x < -160 || x > mediaWidth + 160 || y < -80 || y > mediaHeight + 80) continue;

        const style = (lbl.style ?? 'label_up').toLowerCase();
        const isStyleNone = style === 'none' || style === 'label_none';
        const bg = isStyleNone
          ? { color: 'transparent', alpha: 0, hasExplicitAlpha: true }
          : resolveColorAlpha(lbl.color ?? 'token:bg');
        const drawBg = !isStyleNone && bg.alpha > 0;
        const txt = resolveColorAlpha(lbl.textColor ?? 'token:tv_white');
        const fontSize = resolvePrimitiveFontSize(lbl.size, drawBg ? 11 : 10);

        context.save();
        context.font = `500 ${fontSize}px sans-serif`;
        const textW = typeof context.measureText === 'function' ? context.measureText(lbl.text).width : lbl.text.length * 6;
        const padX = 6;
        const padY = 4;
        const boxW = textW + padX * 2;
        const boxH = fontSize + padY * 2;
        const gap = drawBg ? 4 : 2;

        let bx = x - boxW / 2;
        let by = y - boxH / 2;
        if (style === 'none' || style === 'label_none' || style === 'label_center') {
          bx = x - boxW / 2;
          by = y - boxH / 2;
        } else if (style === 'label_down') {
          bx = x - boxW / 2;
          by = y - boxH - gap;
        } else if (style === 'label_up') {
          bx = x - boxW / 2;
          by = y + gap;
        } else if (style === 'label_left') {
          bx = x + gap;
          by = y - boxH / 2;
        } else if (style === 'label_right') {
          bx = x - boxW - gap;
          by = y - boxH / 2;
        }
        const tx = bx + boxW / 2;
        const ty = by + boxH / 2;

        if (drawBg) {
          context.globalAlpha = bg.alpha;
          context.fillStyle = bg.color;
          const roundRectFn = (
            context as CanvasRenderingContext2D & {
              roundRect?: (rx: number, ry: number, rw: number, rh: number, r: number) => void;
            }
          ).roundRect;
          if (typeof roundRectFn === 'function') {
            context.beginPath();
            roundRectFn.call(context, bx, by, boxW, boxH, 2);
            context.fill();
          } else {
            context.fillRect(bx, by, boxW, boxH);
          }
          if (!lbl.color || lbl.color === 'token:bg') {
            const borderCol = resolveColorAlpha('token:border');
            if (borderCol.alpha > 0) {
              context.strokeStyle = borderCol.color;
              context.lineWidth = 1;
              context.strokeRect(bx, by, boxW, boxH);
            }
          }
          context.globalAlpha = 1;
        }

        if (lbl.text && txt.alpha > 0) {
          context.globalAlpha = txt.alpha;
          context.fillStyle = txt.color;
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.fillText(lbl.text, tx, ty);
          context.globalAlpha = 1;
        }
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
        const tblBg = resolveColorAlpha(tbl.bgColor ?? 'token:bg');
        const tblBorder = resolveColorAlpha(tbl.borderColor ?? 'token:border');
        if (tblBg.alpha > 0) {
          context.globalAlpha = tblBg.alpha;
          context.fillStyle = tblBg.color;
          context.fillRect(ox, oy, w, h);
        }
        if (tblBorder.alpha > 0) {
          context.globalAlpha = tblBorder.alpha;
          context.strokeStyle = tblBorder.color;
          context.strokeRect(ox, oy, w, h);
        }
        context.globalAlpha = 1;
        context.font = '11px sans-serif';

        for (const cell of tbl.cells) {
          const cx = ox + cell.col * cellW;
          const cy = oy + cell.row * cellH;
          if (cell.bgColor) {
            const cellBg = resolveColorAlpha(cell.bgColor);
            if (cellBg.alpha > 0) {
              context.globalAlpha = cellBg.alpha;
              context.fillStyle = cellBg.color;
              context.fillRect(cx + 1, cy + 1, cellW - 2, cellH - 2);
            }
          }
          if (tblBorder.alpha > 0) {
            context.globalAlpha = tblBorder.alpha;
            context.strokeStyle = tblBorder.color;
            context.strokeRect(cx, cy, cellW, cellH);
          }
          const cellTxt = resolveColorAlpha(cell.textColor ?? 'token:text');
          if (cell.text && cellTxt.alpha > 0) {
            context.globalAlpha = cellTxt.alpha;
            context.fillStyle = cellTxt.color;
            context.fillText(cell.text, cx + 6, cy + 15, cellW - 12);
          }
          context.globalAlpha = 1;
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
  styleOverrides?: Record<string, PlotStyleOverride>;
  visibleTimeframes?: string[];
  scopeMode?: 'symbol_all_tf' | 'symbol_tf';
  visualSchema?: Rx5VisualSchema;
}

export interface PlotStyleOverride {
  color: string;
  lineWidth: number;
  visible: boolean;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
}

interface InternalIndicatorSlot {
  instanceId: string;
  scriptId: string;
  rx5Bytes: Uint8Array;
  manifest: Rx5Manifest;
  inputs: Record<string, number | boolean | string>;
  visible: boolean;
  styleOverrides?: Record<string, PlotStyleOverride>;
  visibleTimeframes?: string[];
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
  private readonly externalSlots = new Map<string, InternalIndicatorSlot>();
  private readonly listeners = new Set<() => void>();
  private syncAdapter: IWorkspaceSyncAdapter | null = null;
  private unsubSync: (() => void) | null = null;
  private currentSymbol = '';
  private currentTimeframe = '';
  private currentSymbolInfo: SymbolInfoInput | null = null;
  private readonly secondarySeriesMap = new Map<string, WorkerSecondarySeriesInput>();
  private readonly secondaryTicksList: WorkerSecondaryTickInput[] = [];
  private readonly remoteApplyQueue = new Map<string, Promise<void>>();

  constructor(private readonly workerFactory?: () => IndicatorWorkerClientPort) {}

  setChart(chart: IChartApi | null, pane0BaseSeries?: ISeriesApi<SeriesType, Time> | null): void {
    const nextBaseSeries = pane0BaseSeries ?? null;
    const chartChanged = this.chart !== chart;
    const baseSeriesChanged = this.pane0BaseSeries !== nextBaseSeries;
    if (!chartChanged && !baseSeriesChanged) {
      return;
    }

    const oldBaseSeries = this.pane0BaseSeries;
    for (const slot of this.slots.values()) {
      if (chartChanged || (baseSeriesChanged && slot.manifest.overlay && slot.hostSeriesRef === oldBaseSeries)) {
        this.clearSlotChartArtifacts(slot);
      }
    }
    for (const slot of this.externalSlots.values()) {
      if (chartChanged || (baseSeriesChanged && slot.manifest.overlay && slot.hostSeriesRef === oldBaseSeries)) {
        this.clearSlotChartArtifacts(slot);
      }
    }

    this.chart = chart;
    this.pane0BaseSeries = nextBaseSeries;

    if (this.chart || this.pane0BaseSeries) {
      for (const slot of this.slots.values()) {
        if (chartChanged && !slot.manifest.overlay) {
          if (this.chart && typeof this.chart.addPane === 'function') {
            slot.paneApi = this.chart.addPane(true);
            slot.paneIndex = slot.paneApi.paneIndex();
            slot.paneApi.setStretchFactor?.(0.3);
          } else {
            slot.paneApi = null;
            slot.paneIndex = 1;
          }
        }
        if (slot.lastOutputs && (chartChanged || !slot.hostSeriesRef)) {
          this.renderSlotOutputs(slot, slot.lastOutputs);
        }
      }
      for (const slot of this.externalSlots.values()) {
        if (slot.lastOutputs && (chartChanged || !slot.hostSeriesRef)) {
          this.renderSlotOutputs(slot, slot.lastOutputs);
        }
      }
    }
  }

  setMarketContext(symbol: string, timeframe: string, symbolInfo?: Partial<SymbolInfoInput>): void {
    this.currentSymbol = symbol.trim().toUpperCase();
    this.currentTimeframe = timeframe.trim();
    if (symbolInfo || this.currentSymbol) {
      this.currentSymbolInfo = {
        ...(this.currentSymbolInfo ?? {}),
        ...symbolInfo,
        symbol: symbolInfo?.symbol ?? (this.currentSymbol || 'UNKNOWN'),
      };
    }
  }

  setSymbolInfo(info: SymbolInfoInput): void {
    this.currentSymbolInfo = { ...info };
    if (info.symbol) {
      this.currentSymbol = info.symbol.trim().toUpperCase();
    }
  }

  setSecondarySeries(symbol: string, timeframe: string, bars: readonly BarInput[]): void {
    const sym = symbol.trim().toUpperCase();
    const tf = timeframe.trim();
    this.secondarySeriesMap.set(`${sym}|${tf}`, { symbol: sym, timeframe: tf, bars: bars.slice() });
  }

  setSecondaryTick(symbol: string, tick: TickInput): void {
    const sym = symbol.trim().toUpperCase();
    this.secondaryTicksList.push({ symbol: sym, tick: { ...tick } });
  }

  clearSecondaryData(): void {
    this.secondarySeriesMap.clear();
    this.secondaryTicksList.length = 0;
  }

  private buildWorkerContextPayload(
    overrideSymbol?: string,
    overrideTimeframe?: string,
    overrideSymbolInfo?: SymbolInfoInput,
    overrideSecondarySeries?: WorkerSecondarySeriesInput[],
  ): {
    symbolInfo?: SymbolInfoInput;
    timeframe?: string;
    secondarySeries?: WorkerSecondarySeriesInput[];
    secondaryTicks?: WorkerSecondaryTickInput[];
  } | null {
    const sym = (overrideSymbol ?? this.currentSymbol).trim().toUpperCase();
    const tf = (overrideTimeframe ?? this.currentTimeframe).trim();
    const hasSecondarySeries = Boolean(overrideSecondarySeries?.length || this.secondarySeriesMap.size > 0);
    const hasSecondaryTicks = this.secondaryTicksList.length > 0;
    if (!sym && !tf && !overrideSymbolInfo && !this.currentSymbolInfo && !hasSecondarySeries && !hasSecondaryTicks) {
      return null;
    }

    const out: {
      symbolInfo?: SymbolInfoInput;
      timeframe?: string;
      secondarySeries?: WorkerSecondarySeriesInput[];
      secondaryTicks?: WorkerSecondaryTickInput[];
    } = {};
    const symbolInfo =
      overrideSymbolInfo ??
      (this.currentSymbolInfo
        ? sym && this.currentSymbolInfo.symbol !== sym
          ? { ...this.currentSymbolInfo, symbol: sym }
          : this.currentSymbolInfo
        : sym
          ? { symbol: sym }
          : undefined);
    if (symbolInfo) out.symbolInfo = symbolInfo;
    if (tf) out.timeframe = tf;
    if (hasSecondarySeries) {
      out.secondarySeries = overrideSecondarySeries ?? Array.from(this.secondarySeriesMap.values());
    }
    if (hasSecondaryTicks) {
      out.secondaryTicks = this.secondaryTicksList.slice();
    }
    return out;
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
    styleOverrides?: Record<string, PlotStyleOverride>;
    visibleTimeframes?: string[];
    bars?: readonly BarInput[];
    symbol?: string;
    timeframe?: string;
    symbolInfo?: SymbolInfoInput;
    secondarySeries?: WorkerSecondarySeriesInput[];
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
    const ctx = this.buildWorkerContextPayload(
      params.symbol,
      params.timeframe,
      params.symbolInfo,
      params.secondarySeries,
    );

    const reqMsg: DistributiveOmit<IndicatorWorkerRequest, 'requestId'> = {
      type: 'execute_bars',
      instanceId: params.instanceId,
      rx5Bytes: params.rx5Bytes,
      packedBars,
      inputs: params.inputs,
    };
    if (ctx) Object.assign(reqMsg, ctx);

    const resp = await this.sendWorkerRequest(reqMsg, [packedBars.buffer]);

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
      styleOverrides: params.styleOverrides ? { ...params.styleOverrides } : undefined,
      visibleTimeframes: params.visibleTimeframes ? params.visibleTimeframes.slice() : undefined,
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

  updateIndicatorAppearance(
    instanceId: string,
    opts: {
      visible?: boolean;
      scopeMode?: 'symbol_all_tf' | 'symbol_tf';
      styleOverrides?: Record<string, PlotStyleOverride>;
      visibleTimeframes?: string[];
    },
  ): boolean {
    const slot = this.slots.get(instanceId);
    if (!slot) return false;
    if (opts.visible !== undefined) slot.visible = opts.visible;
    if (opts.scopeMode !== undefined) slot.scopeMode = opts.scopeMode;
    if (opts.styleOverrides !== undefined) slot.styleOverrides = { ...opts.styleOverrides };
    if (opts.visibleTimeframes !== undefined) slot.visibleTimeframes = opts.visibleTimeframes.slice();
    if (slot.lastOutputs) {
      this.renderSlotOutputs(slot, slot.lastOutputs);
    }
    this.notify();
    return true;
  }

  async updateIndicator(
    instanceId: string,
    inputs: Record<string, number | boolean | string>,
    visible?: boolean,
    opts?: {
      skipSync?: boolean;
      styleOverrides?: Record<string, PlotStyleOverride>;
      visibleTimeframes?: string[];
      scopeMode?: 'symbol_all_tf' | 'symbol_tf';
    },
  ): Promise<HostedIndicatorEntry | null> {
    const slot = this.slots.get(instanceId);
    if (!slot) return null;

    slot.inputs = { ...slot.inputs, ...inputs };
    if (visible !== undefined) slot.visible = visible;
    if (opts?.styleOverrides !== undefined) slot.styleOverrides = { ...opts.styleOverrides };
    if (opts?.visibleTimeframes !== undefined) slot.visibleTimeframes = opts.visibleTimeframes.slice();
    if (opts?.scopeMode !== undefined) slot.scopeMode = opts.scopeMode;

    const packedBars = this.packedBarsCache
      ? this.packedBarsCache.slice()
      : packBarsForWorker(this.bars);
    const ctx = this.buildWorkerContextPayload(slot.symbol, slot.timeframe);
    const reqMsg: DistributiveOmit<IndicatorWorkerRequest, 'requestId'> = {
      type: 'execute_bars',
      instanceId,
      rx5Bytes: slot.rx5Bytes,
      packedBars,
      inputs: slot.inputs,
    };
    if (ctx) Object.assign(reqMsg, ctx);
    const resp = await this.sendWorkerRequest(reqMsg, [packedBars.buffer]);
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

  async stepBar(bar: BarInput, secondaryBars?: WorkerSecondaryBarUpdate[]): Promise<void> {
    this.packedBarsCache = null;
    const idx = this.bars.findIndex((b) => b.time === bar.time);
    if (idx >= 0) this.bars[idx] = bar;
    else this.bars.push(bar);

    for (const slot of this.slots.values()) {
      const resp = await this.sendWorkerRequest({
        type: 'step_bar',
        instanceId: slot.instanceId,
        bar,
        ...(secondaryBars && secondaryBars.length > 0 ? { secondaryBars } : {}),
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
    if (!slot) {
      this.notify();
      return;
    }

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
      let disposeTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.sendWorkerRequest({ type: 'dispose', instanceId }).catch(() => undefined),
        new Promise<void>((resolve) => {
          disposeTimer = setTimeout(resolve, 150);
        }),
      ]);
      if (disposeTimer !== undefined) {
        clearTimeout(disposeTimer);
      }
    }

    // Notify subscribers before remote sync so UI pills close together with the chart series/pane even if workspace DELETE fails or lags.
    this.notify();

    if (!opts?.skipSync && this.syncAdapter) {
      try {
        await this.syncAdapter.deleteIndicator(instanceId);
      } catch (err) {
        console.warn('[OrrnnIndicatorHost] Failed to sync indicator deletion:', err);
      }
    }
    this.notify();
  }

  upsertExternalOutputs(
    instanceId: string,
    meta: {
      scriptId: string;
      title: string;
      overlay?: boolean;
      visible?: boolean;
      symbol?: string;
      timeframe?: string;
    },
    outputs: RuntimeOutputs,
  ): void {
    const overlay = meta.overlay ?? true;
    const visible = meta.visible ?? true;
    let slot = this.externalSlots.get(instanceId);
    if (!slot) {
      const syntheticManifest: Rx5Manifest = {
        id: meta.scriptId,
        title: meta.title,
        version: '1.0.0',
        author_id: '',
        engine_kind: 'orrnn-vm-v1',
        mode: 'algo',
        overlay,
        separate_pane: !overlay,
        inputs: [],
        required_symbols: [],
        required_tfs: [],
        max_bars_back: 0,
        permissions: {
          place_orders: true,
          modify_orders: true,
          simulated_orders: false,
          read_account: true,
          request_history: false,
          emit_alerts: true,
          gpu_compute: false,
        },
        gas_limit_per_bar: 0,
        max_heap_bytes: 0,
      };
      slot = {
        instanceId,
        scriptId: meta.scriptId,
        rx5Bytes: new Uint8Array(0),
        manifest: syntheticManifest,
        inputs: {},
        visible,
        paneApi: null,
        paneIndex: 0,
        seriesList: [],
        hostSeriesRef: null,
        plotSeriesMap: new Map(),
        priceLines: [],
        markersPlugin: null,
        drawingsPrimitive: null,
        lastOutputs: outputs,
        lastElapsedMs: 0,
        entityRev: 1,
        symbol: meta.symbol ?? this.currentSymbol,
        timeframe: meta.timeframe ?? this.currentTimeframe,
        scopeMode: 'symbol_all_tf',
      };
      this.externalSlots.set(instanceId, slot);
    } else {
      if (slot.scriptId !== meta.scriptId) {
        this.clearSlotChartArtifacts(slot);
      }
      slot.scriptId = meta.scriptId;
      slot.manifest.id = meta.scriptId;
      slot.manifest.title = meta.title;
      slot.manifest.overlay = overlay;
      slot.manifest.separate_pane = !overlay;
      slot.visible = visible;
      if (meta.symbol !== undefined) slot.symbol = meta.symbol;
      if (meta.timeframe !== undefined) slot.timeframe = meta.timeframe;
      slot.lastOutputs = outputs;
    }
    this.renderSlotOutputs(slot, outputs);
  }

  removeExternalOutputs(instanceId: string): void {
    const slot = this.externalSlots.get(instanceId);
    if (!slot) return;
    this.clearSlotChartArtifacts(slot);
    this.externalSlots.delete(instanceId);
  }

  getIndicators(): HostedIndicatorEntry[] {
    return Array.from(this.slots.values()).map((slot) => this.toEntry(slot));
  }

  getIndicator(instanceId: string): HostedIndicatorEntry | undefined {
    const slot = this.slots.get(instanceId);
    return slot ? this.toEntry(slot) : undefined;
  }

  getLastPrimitiveSnapshot(instanceId: string): RenderedPrimitiveSnapshot | null {
    const slot = this.slots.get(instanceId) ?? this.externalSlots.get(instanceId);
    return slot?.drawingsPrimitive?.getSnapshot() ?? null;
  }

  dispose(): void {
    for (const slot of this.slots.values()) {
      this.clearSlotChartArtifacts(slot);
    }
    this.slots.clear();
    for (const slot of this.externalSlots.values()) {
      this.clearSlotChartArtifacts(slot);
    }
    this.externalSlots.clear();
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
    const visualSchema: Rx5VisualSchema | undefined = slot.lastOutputs
      ? {
          plots: slot.lastOutputs.plots.map((p) => ({
            id: p.id,
            title: p.title,
            style: p.style,
            color: p.color,
            line_width: p.lineWidth,
            pane: p.paneIndex,
          })),
          hlines: slot.lastOutputs.hlines.map((hl, idx) => ({
            id: hl.id || `hline_${idx}`,
            title: hl.title,
            price: hl.price,
            color: hl.color,
            line_style: hl.lineStyle,
            line_width: hl.lineWidth,
          })),
          drawings: [],
          alerts: [],
        }
      : undefined;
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
      styleOverrides: slot.styleOverrides ? { ...slot.styleOverrides } : undefined,
      visibleTimeframes: slot.visibleTimeframes ? slot.visibleTimeframes.slice() : undefined,
      scopeMode: slot.scopeMode,
      visualSchema,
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
    offScaleTelemetry = false,
    effectiveVisible = true,
    resolvedStyleOverride?: PlotStyleOverride,
  ): ISeriesApi<SeriesType, Time> | null {
    const existing = slot.plotSeriesMap.get(plot.id);
    if (existing) return existing;
    if (!this.chart) return null;

    const styleOv = resolvedStyleOverride ?? slot.styleOverrides?.[plot.id];
    const color = resolveColor(styleOv?.color ?? plot.color);
    const lineWidth = toLwcLineWidth(styleOv?.lineWidth ?? plot.lineWidth);
    const lineStyle = toLwcLineStyle(styleOv?.lineStyle ?? plot.lineStyle);
    const suppressAutoscale = color === 'transparent' || (offScaleTelemetry && styleOv?.visible !== true);
    const commonOpts = {
      title: plot.title,
      visible: effectiveVisible,
      lastValueVisible: false,
      priceLineVisible: false,
      ...(offScaleTelemetry && styleOv?.visible !== true ? { priceScaleId: 'orrnn-overlay-aux' } : {}),
      ...(suppressAutoscale ? { autoscaleInfoProvider: () => null } : {}),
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
        { ...commonOpts, lineColor: color, lineWidth, lineStyle },
        slot.paneIndex,
      );
    } else {
      series = this.chart.addSeries(
        LineSeries,
        {
          ...commonOpts,
          color,
          lineWidth,
          lineStyle,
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

    // Compute base candlestick bounds on Pane 0 so non-price telemetry plots (e.g. OB counts, signal flags)
    // attached to overlay=true scripts cannot flatten the market price axis.
    let overlayBaseMin = Number.POSITIVE_INFINITY;
    let overlayBaseMax = Number.NEGATIVE_INFINITY;
    if (slot.paneIndex === 0 && this.bars.length > 0) {
      for (let i = 0; i < this.bars.length; i++) {
        const b = this.bars[i];
        if (Number.isFinite(b.low) && b.low < overlayBaseMin) overlayBaseMin = b.low;
        if (Number.isFinite(b.high) && b.high > overlayBaseMax) overlayBaseMax = b.high;
      }
    }
    const hasOverlayPriceBounds =
      slot.paneIndex === 0 &&
      Number.isFinite(overlayBaseMin) &&
      Number.isFinite(overlayBaseMax) &&
      overlayBaseMin > 0;

    const activeTf = (this.currentTimeframe || slot.timeframe || '').trim();
    const tfAllowed =
      !slot.visibleTimeframes ||
      slot.visibleTimeframes.length === 0 ||
      !activeTf ||
      slot.visibleTimeframes.includes(activeTf);
    const effectiveSlotVisible = slot.visible && tfAllowed;

    // Update or create plot series
    for (let plotIdx = 0; plotIdx < outputs.plots.length; plotIdx++) {
      const plot = outputs.plots[plotIdx];
      const pts = plot.points;
      let isOffScaleTelemetry = false;
      if (hasOverlayPriceBounds && pts.length > 0) {
        let pMin = Number.POSITIVE_INFINITY;
        let pMax = Number.NEGATIVE_INFINITY;
        let finiteCount = 0;
        for (let i = 0; i < pts.length; i++) {
          const v = pts[i].value;
          if (Number.isFinite(v)) {
            finiteCount++;
            if (v < pMin) pMin = v;
            if (v > pMax) pMax = v;
          }
        }
        if (finiteCount > 0 && (pMin < overlayBaseMin * 0.45 || pMax > overlayBaseMax * 2.2)) {
          isOffScaleTelemetry = true;
        }
      }

      const styleOv = resolvePlotStyleOverride(slot.styleOverrides, plot.id, plotIdx);
      const effectivePlotVisible = isOffScaleTelemetry
        ? Boolean(styleOv?.visible === true && effectiveSlotVisible)
        : effectiveSlotVisible && (styleOv ? styleOv.visible : true);
      const effectiveColor = resolveCachedColor(styleOv?.color ?? plot.color);
      const effectiveWidth = toLwcLineWidth(styleOv?.lineWidth ?? plot.lineWidth);
      const effectiveLineStyle = toLwcLineStyle(styleOv?.lineStyle ?? plot.lineStyle);

      const existed = slot.plotSeriesMap.has(plot.id);
      const series = this.ensurePlotSeries(slot, plot, resolveCachedColor, isOffScaleTelemetry, effectivePlotVisible, styleOv);
      if (series) {
        if (existed) {
          if (isOffScaleTelemetry && styleOv?.visible !== true) {
            series.applyOptions({
              visible: false,
              priceScaleId: 'orrnn-overlay-aux',
              autoscaleInfoProvider: () => null,
            });
          } else if (plot.style === 'histogram' || plot.style === 'columns') {
            series.applyOptions({ visible: effectivePlotVisible, color: effectiveColor });
          } else if (plot.style === 'area') {
            series.applyOptions({ visible: effectivePlotVisible, lineColor: effectiveColor, lineWidth: effectiveWidth, lineStyle: effectiveLineStyle });
          } else {
            series.applyOptions({ visible: effectivePlotVisible, color: effectiveColor, lineWidth: effectiveWidth, lineStyle: effectiveLineStyle });
          }
        }
        const plotDefaultColor = plot.color;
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

    const hostSeries = (slot.manifest.overlay ? this.pane0BaseSeries : null) ?? slot.seriesList[0] ?? null;
    if (!hostSeries) return;
    if (slot.hostSeriesRef && slot.hostSeriesRef !== hostSeries) {
      const prevHost = slot.hostSeriesRef;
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
          prevHost.removePriceLine(pl);
        } catch {
          // Ignore removed price line
        }
      }
      slot.priceLines = [];
      if (slot.drawingsPrimitive) {
        try {
          prevHost.detachPrimitive(slot.drawingsPrimitive);
        } catch {
          // Ignore detached primitive
        }
        slot.drawingsPrimitive = null;
      }
    }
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
    if (effectiveSlotVisible && outputs.hlines.length > 0) {
      slot.priceLines = [];
      outputs.hlines.forEach((hl: HLineOutput, idx: number) => {
        const hlOv = slot.styleOverrides?.['hline_' + idx];
        if (hlOv && !hlOv.visible) return;
        slot.priceLines.push(
          hostSeries.createPriceLine({
            price: hl.price,
            color: resolveCachedColor(hlOv?.color ?? hl.color),
            lineWidth: toLwcLineWidth(hlOv?.lineWidth ?? hl.lineWidth),
            lineStyle: toLwcLineStyle(hlOv?.lineStyle ?? hl.lineStyle),
            axisLabelVisible: true,
            title: hl.title,
          }),
        );
      });
    }

    // Update Markers via LWC v5 createSeriesMarkers
    if (outputs.markers.length > 0 || slot.markersPlugin) {
      const lwcMarkers: SeriesMarker<Time>[] =
        outputs.markers.length > 0 && effectiveSlotVisible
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

    // Update Per-Pane Clipped Boxes/Lines/Labels/Tables/Polylines/Fills/BgColors/BarColors Primitive
    const polylines = outputs.polylines ?? [];
    const fills = outputs.fills ?? [];
    const bgColors = outputs.bgColors ?? [];
    const barColors = outputs.barColors ?? [];
    const hasDrawings =
      outputs.boxes.length > 0 ||
      outputs.lines.length > 0 ||
      outputs.labels.length > 0 ||
      outputs.tables.length > 0 ||
      polylines.length > 0 ||
      fills.length > 0 ||
      bgColors.length > 0 ||
      barColors.length > 0;
    if (hasDrawings && !slot.drawingsPrimitive) {
      slot.drawingsPrimitive = new OrrnnDrawingsPrimitive();
      hostSeries.attachPrimitive(slot.drawingsPrimitive);
    }
    if (slot.drawingsPrimitive) {
      let plotsById: Record<string, PlotSeriesOutput> | undefined;
      if (effectiveSlotVisible && fills.length > 0) {
        plotsById = {};
        for (const p of outputs.plots) plotsById[p.id] = p;
      }
      slot.drawingsPrimitive.setSnapshot(
        effectiveSlotVisible
          ? {
              paneIndex: slot.paneIndex,
              boxes: outputs.boxes,
              lines: outputs.lines,
              labels: outputs.labels,
              tables: outputs.tables,
              polylines,
              fills,
              bgColors,
              barColors,
              plotsById,
            }
          : {
              paneIndex: slot.paneIndex,
              boxes: [],
              lines: [],
              labels: [],
              tables: [],
              polylines: [],
              fills: [],
              bgColors: [],
              barColors: [],
            },
      );
    }
  }
}
