/**
 * Indicator Manager
 * Calculates and manages technical indicators using background Web Workers
 */

import type { IChartApi, IPriceLine, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { HistogramSeries, LineSeries } from 'lightweight-charts';
import { getWorkerManager } from './aggregationWorkerManager';
import { getActiveChartSource } from './activeChartSource';
import {
  OrrnnIndicatorHost,
  resolveOrrnnColorToken,
  toLwcLineStyle,
  toLwcLineWidth,
  type HostedIndicatorEntry,
  type PlotStyleOverride,
} from '../features/orrnn-editor/orrnnIndicatorHost';
import type { BarInput, IWorkspaceSyncAdapter, TickInput } from '../features/orrnn-editor/orrnnTypes';

export interface UpdateBuiltInIndicatorOptions {
  visible?: boolean;
  color?: string;
  lineWidth?: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  styleOverrides?: Record<string, PlotStyleOverride>;
  visibleTimeframes?: string[];
}

export interface ChartIndicatorBridge {
  contextId: string;
  getSymbol: () => string;
  getTimeframe: () => string;
  getIndicatorManager: () => IndicatorManager;
  getOrrnnHost: () => OrrnnIndicatorHost;
  updateBuiltInIndicator?: (
    id: string,
    parameters: Record<string, unknown>,
    options?: UpdateBuiltInIndicatorOptions,
  ) => void;
  toggleBuiltInIndicator?: (id: string) => void;
  removeBuiltInIndicator?: (id: string) => void;
  clearAllIndicators?: () => void;
}

const chartIndicatorBridges = new Map<string, ChartIndicatorBridge>();
const chartIndicatorBridgeListeners = new Set<() => void>();

const notifyChartIndicatorBridges = (): void => {
  chartIndicatorBridgeListeners.forEach((listener) => listener());
};

export const registerChartIndicatorBridge = (bridge: ChartIndicatorBridge): (() => void) => {
  chartIndicatorBridges.set(bridge.contextId, bridge);
  notifyChartIndicatorBridges();
  return () => {
    if (chartIndicatorBridges.get(bridge.contextId) !== bridge) return;
    chartIndicatorBridges.delete(bridge.contextId);
    notifyChartIndicatorBridges();
  };
};

export const getActiveChartIndicatorBridge = (): ChartIndicatorBridge | null => {
  const activeId = getActiveChartSource()?.id;
  if (activeId && chartIndicatorBridges.has(activeId)) {
    return chartIndicatorBridges.get(activeId) ?? null;
  }
  const all = Array.from(chartIndicatorBridges.values());
  return all.length > 0 ? all[all.length - 1] : null;
};

export const getChartIndicatorBridge = (contextId?: string): ChartIndicatorBridge | null => {
  if (contextId && chartIndicatorBridges.has(contextId)) {
    return chartIndicatorBridges.get(contextId) ?? null;
  }
  return getActiveChartIndicatorBridge();
};

export const subscribeChartIndicatorBridge = (listener: () => void): (() => void) => {
  chartIndicatorBridgeListeners.add(listener);
  return () => {
    chartIndicatorBridgeListeners.delete(listener);
  };
};

export interface IndicatorConfig {
  id: string;
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  visible: boolean;
  color?: string;
  lineWidth?: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  styleOverrides?: Record<string, PlotStyleOverride>;
  visibleTimeframes?: string[];
}

export interface OHLCData {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export class IndicatorManager {
  private indicators: Map<string, IndicatorConfig> = new Map();
  private indicatorSeries: Map<string, ISeriesApi<SeriesType>> = new Map();
  private indicatorValues: Map<string, Map<number, number>> = new Map();
  private rsiPriceLines: Map<string, { overbought: IPriceLine; oversold: IPriceLine }> = new Map();
  private chart: IChartApi | null = null;
  private rx5BaseSeries: ISeriesApi<SeriesType, Time> | null = null;
  private rx5Host: OrrnnIndicatorHost | null = null;
  private rx5SyncUnsub: (() => void) | null = null;
  private ohlcData: OHLCData[] = [];
  private hidden = false;

  constructor() { }

  private toRx5Bars(data: OHLCData[] = this.ohlcData): BarInput[] {
    const out: BarInput[] = [];
    for (let i = 0; i < data.length; i++) {
      const bar = data[i];
      const timeSec = Number(bar.time);
      if (!Number.isFinite(timeSec)) continue;
      out.push({
        time: timeSec,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume ?? 0,
        barIndex: i,
        isBarClosed: i < data.length - 1,
      });
    }
    return out;
  }

  /** Lazily initialize the multi-pane .rx5 indicator host for this chart. */
  ensureRx5Host(): OrrnnIndicatorHost {
    if (!this.rx5Host) {
      this.rx5Host = new OrrnnIndicatorHost();
      if (this.chart) {
        this.rx5Host.setChart(this.chart, this.rx5BaseSeries);
      }
      if (this.ohlcData.length > 0) {
        this.rx5Host.setBars(this.toRx5Bars());
      }
    }
    return this.rx5Host;
  }

  /** Bind LWC chart and Pane-0 base series to the multi-pane .rx5 host. */
  setRx5Chart(chart: IChartApi | null, baseSeries?: ISeriesApi<SeriesType, Time> | null): void {
    this.chart = chart;
    this.rx5BaseSeries = baseSeries ?? null;
    this.rx5Host?.setChart(chart, this.rx5BaseSeries);
  }

  /** Attach or detach WorkspaceSync adapter (EventKind = 8) on the .rx5 host. */
  attachRx5WorkspaceSync(syncAdapter: IWorkspaceSyncAdapter | null): () => void {
    this.rx5SyncUnsub?.();
    this.rx5SyncUnsub = null;
    if (!syncAdapter) {
      return () => undefined;
    }
    const unsub = this.ensureRx5Host().attachWorkspaceSync(syncAdapter);
    this.rx5SyncUnsub = unsub;
    return () => {
      unsub();
      if (this.rx5SyncUnsub === unsub) {
        this.rx5SyncUnsub = null;
      }
    };
  }

  /** Set current chart symbol/timeframe context for remote indicator sync filtering. */
  setRx5MarketContext(symbol: string, timeframe: string): void {
    this.ensureRx5Host().setMarketContext(symbol, timeframe);
  }

  /** Hydrate synced .rx5 indicators from /api/v2/workspace/snapshot once bars are ready. */
  hydrateRx5FromWorkspace(symbol: string, timeframe: string): Promise<void> {
    return this.ensureRx5Host().hydrateFromWorkspaceSnapshot(symbol, timeframe);
  }

  addRx5Indicator(params: Parameters<OrrnnIndicatorHost['addOrReplaceIndicator']>[0]): Promise<HostedIndicatorEntry> {
    return this.ensureRx5Host().addOrReplaceIndicator({
      ...params,
      bars: params.bars ?? (this.ohlcData.length > 0 ? this.toRx5Bars() : undefined),
    });
  }

  updateRx5Indicator(
    instanceId: string,
    inputs: Record<string, number | boolean | string>,
    visible?: boolean,
    opts?: { skipSync?: boolean },
  ): Promise<HostedIndicatorEntry | null> {
    if (!this.rx5Host) return Promise.resolve(null);
    return this.rx5Host.updateIndicator(instanceId, inputs, visible, opts);
  }

  removeRx5Indicator(instanceId: string, opts?: { skipSync?: boolean }): Promise<void> {
    if (!this.rx5Host) return Promise.resolve();
    return this.rx5Host.removeIndicator(instanceId, opts);
  }

  getRx5Indicators(): HostedIndicatorEntry[] {
    return this.rx5Host ? this.rx5Host.getIndicators() : [];
  }

  subscribeRx5Indicators(listener: () => void): () => void {
    return this.ensureRx5Host().subscribe(listener);
  }

  stepRx5Bar(bar: BarInput): Promise<void> {
    if (!this.rx5Host || this.rx5Host.getIndicators().length === 0) return Promise.resolve();
    return this.rx5Host.stepBar(bar);
  }

  stepRx5Tick(tick: TickInput): Promise<void> {
    if (!this.rx5Host || this.rx5Host.getIndicators().length === 0) return Promise.resolve();
    return this.rx5Host.stepTick(tick);
  }

  disposeRx5Host(): void {
    this.rx5SyncUnsub?.();
    this.rx5SyncUnsub = null;
    this.rx5Host?.dispose();
    this.rx5Host = null;
    this.rx5BaseSeries = null;
  }

  private activeTimeframe = '';

  /** Track current chart timeframe so built-in visibleTimeframes filters work live. */
  setActiveTimeframe(timeframe: string): void {
    const normalized = timeframe.trim().toUpperCase();
    if (this.activeTimeframe === normalized) return;
    this.activeTimeframe = normalized;
    this.applyVisibility();
  }

  private isConfigVisibleOnActiveTimeframe(config?: IndicatorConfig): boolean {
    if (!config) return false;
    if (config.visible === false) return false;
    const tfs = config.visibleTimeframes;
    if (!tfs || tfs.length === 0 || !this.activeTimeframe) return true;
    return tfs.some((tf) => tf.trim().toUpperCase() === this.activeTimeframe);
  }

  /** Chart-level visibility gate ("Hide indicators"); stacks with per-indicator visibility. */
  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.applyVisibility();
  }

  private resolvePlotStyleKey(key: string): {
    baseId: string;
    role: 'main' | 'upper' | 'lower' | 'signal' | 'histogram';
  } {
    if (key.endsWith('_upper')) return { baseId: key.slice(0, -'_upper'.length), role: 'upper' };
    if (key.endsWith('_lower')) return { baseId: key.slice(0, -'_lower'.length), role: 'lower' };
    if (key.endsWith('_signal')) return { baseId: key.slice(0, -'_signal'.length), role: 'signal' };
    if (key.endsWith('_histogram')) return { baseId: key.slice(0, -'_histogram'.length), role: 'histogram' };
    return { baseId: key, role: 'main' };
  }

  private resolveBuiltInSeriesAppearance(
    config: IndicatorConfig,
    role: 'main' | 'upper' | 'lower' | 'signal' | 'histogram',
  ): {
    color: string;
    lineWidth: 1 | 2 | 3 | 4;
    lineStyle: ReturnType<typeof toLwcLineStyle>;
    visible: boolean;
  } {
    const plotKey = role === 'main' ? 'plot_0' : role;
    const ov = config.styleOverrides?.[plotKey];
    const fallbackColor =
      role === 'upper'
        ? (typeof config.parameters.upperColor === 'string' && config.parameters.upperColor
          ? config.parameters.upperColor
          : '#E91E63')
        : role === 'lower'
          ? (typeof config.parameters.lowerColor === 'string' && config.parameters.lowerColor
            ? config.parameters.lowerColor
            : '#E91E63')
          : role === 'signal'
            ? 'token:tv_orange'
            : role === 'histogram'
              ? 'token:tv_aqua'
              : (config.color || this.getDefaultColor(config.type));
    const rawColor = ov?.color ?? fallbackColor;
    const color = rawColor.startsWith('token:') ? resolveOrrnnColorToken(rawColor) : rawColor;
    const defaultWidth = role === 'main' ? 2 : 1;
    const lineWidth = toLwcLineWidth(ov?.lineWidth ?? (role === 'main' ? config.lineWidth : undefined) ?? defaultWidth);
    const lineStyle = toLwcLineStyle(ov?.lineStyle ?? (role === 'main' ? config.lineStyle : undefined));
    const plotVisible = ov ? ov.visible !== false : true;
    const visible = !this.hidden && this.isConfigVisibleOnActiveTimeframe(config) && plotVisible;
    return { color, lineWidth, lineStyle, visible };
  }

  private resolveHlineAppearance(
    config: IndicatorConfig,
    hlineKey: 'hline_overbought' | 'hline_oversold',
  ): {
    price: number;
    color: string;
    lineWidth: 1 | 2 | 3 | 4;
    lineStyle: ReturnType<typeof toLwcLineStyle>;
    visible: boolean;
  } {
    const isOverbought = hlineKey === 'hline_overbought';
    const rawPrice = isOverbought ? config.parameters.overbought : config.parameters.oversold;
    const fallbackPrice = isOverbought ? 70 : 30;
    const parsedPrice = Number(rawPrice);
    const price = Number.isFinite(parsedPrice) ? parsedPrice : fallbackPrice;
    const ov = config.styleOverrides?.[hlineKey];
    const rawColor = ov?.color ?? (isOverbought ? 'token:tv_red' : 'token:tv_green');
    const color = rawColor.startsWith('token:') ? resolveOrrnnColorToken(rawColor) : rawColor;
    const lineWidth = toLwcLineWidth(ov?.lineWidth ?? 1);
    const lineStyle = toLwcLineStyle(ov?.lineStyle ?? 'dashed');
    const hlineVisible = ov ? ov.visible !== false : true;
    const visible = !this.hidden && this.isConfigVisibleOnActiveTimeframe(config) && hlineVisible;
    return { price, color, lineWidth, lineStyle, visible };
  }

  private syncRsiPriceLines(id: string, config: IndicatorConfig): void {
    if (config.type.toLowerCase() !== 'rsi') return;
    const series = this.indicatorSeries.get(id);
    if (!series) return;

    const ob = this.resolveHlineAppearance(config, 'hline_overbought');
    const os = this.resolveHlineAppearance(config, 'hline_oversold');

    let lines = this.rsiPriceLines.get(id);
    if (!lines) {
      lines = {
        overbought: series.createPriceLine({
          price: ob.price,
          color: ob.color,
          lineWidth: ob.lineWidth,
          lineStyle: ob.lineStyle,
          axisLabelVisible: true,
          lineVisible: ob.visible,
          title: 'Overbought',
        }),
        oversold: series.createPriceLine({
          price: os.price,
          color: os.color,
          lineWidth: os.lineWidth,
          lineStyle: os.lineStyle,
          axisLabelVisible: true,
          lineVisible: os.visible,
          title: 'Oversold',
        }),
      };
      this.rsiPriceLines.set(id, lines);
      return;
    }

    lines.overbought.applyOptions({
      price: ob.price,
      color: ob.color,
      lineWidth: ob.lineWidth,
      lineStyle: ob.lineStyle,
      axisLabelVisible: ob.visible,
      lineVisible: ob.visible,
    });
    lines.oversold.applyOptions({
      price: os.price,
      color: os.color,
      lineWidth: os.lineWidth,
      lineStyle: os.lineStyle,
      axisLabelVisible: os.visible,
      lineVisible: os.visible,
    });
  }

  private applySeriesAppearance(id: string, config: IndicatorConfig): void {
    const mainSeries = this.indicatorSeries.get(id);
    if (mainSeries) {
      const style = this.resolveBuiltInSeriesAppearance(config, 'main');
      mainSeries.applyOptions({
        color: style.color,
        lineWidth: style.lineWidth,
        lineStyle: style.lineStyle,
        visible: style.visible,
      });
    }
    const typeLower = config.type.toLowerCase();
    if (typeLower === 'bollinger' || typeLower === 'bb') {
      const upperSeries = this.indicatorSeries.get(`${id}_upper`);
      if (upperSeries) {
        const upperStyle = this.resolveBuiltInSeriesAppearance(config, 'upper');
        upperSeries.applyOptions({
          color: upperStyle.color,
          lineWidth: upperStyle.lineWidth,
          lineStyle: upperStyle.lineStyle,
          visible: upperStyle.visible,
        });
      }
      const lowerSeries = this.indicatorSeries.get(`${id}_lower`);
      if (lowerSeries) {
        const lowerStyle = this.resolveBuiltInSeriesAppearance(config, 'lower');
        lowerSeries.applyOptions({
          color: lowerStyle.color,
          lineWidth: lowerStyle.lineWidth,
          lineStyle: lowerStyle.lineStyle,
          visible: lowerStyle.visible,
        });
      }
    } else if (typeLower === 'macd') {
      const signalSeries = this.indicatorSeries.get(`${id}_signal`);
      if (signalSeries) {
        const signalStyle = this.resolveBuiltInSeriesAppearance(config, 'signal');
        signalSeries.applyOptions({
          color: signalStyle.color,
          lineWidth: signalStyle.lineWidth,
          lineStyle: signalStyle.lineStyle,
          visible: signalStyle.visible,
        });
      }
      const histogramSeries = this.indicatorSeries.get(`${id}_histogram`);
      if (histogramSeries) {
        const histStyle = this.resolveBuiltInSeriesAppearance(config, 'histogram');
        histogramSeries.applyOptions({
          color: histStyle.color,
          visible: histStyle.visible,
        });
      }
    } else if (typeLower === 'rsi') {
      this.syncRsiPriceLines(id, config);
    }
  }

  private applyVisibility(): void {
    this.indicatorSeries.forEach((series, key) => {
      const { baseId, role } = this.resolvePlotStyleKey(key);
      const config = this.indicators.get(baseId);
      const style = config
        ? this.resolveBuiltInSeriesAppearance(config, role)
        : { visible: false };
      series.applyOptions({ visible: style.visible });
    });
    this.indicators.forEach((config, id) => {
      if (config.type.toLowerCase() === 'rsi') {
        this.syncRsiPriceLines(id, config);
      }
    });
  }

  /** Price-scale indicator values at a chart time, for magnet snapping. */
  getSnapValuesAt(time: number): number[] {
    if (this.hidden) return [];
    const values: number[] = [];
    this.indicators.forEach((config, id) => {
      if (!this.isConfigVisibleOnActiveTimeframe(config) || this.needsSeparateScale(config.type)) return;
      [id, `${id}_upper`, `${id}_lower`].forEach((key) => {
        const value = this.indicatorValues.get(key)?.get(time);
        if (typeof value === 'number' && Number.isFinite(value)) values.push(value);
      });
    });
    return values;
  }

  private cacheIndicatorValues(key: string, data: Array<{ time?: Time; value: number }>): void {
    const values = new Map<number, number>();
    data.forEach((point) => {
      if (point.time === undefined) return;
      values.set(Number(point.time), point.value);
    });
    this.indicatorValues.set(key, values);
  }

  /**
   * Set chart reference
   */
  setChart(chart: IChartApi | null): void {
    this.chart = chart;
    if (!chart) {
      this.rx5BaseSeries = null;
    }
    this.rx5Host?.setChart(chart, this.rx5BaseSeries);
  }

  /**
   * Update OHLC data for calculations
   */
  setOHLCData(data: OHLCData[]): void {
    this.ohlcData = data;
    if (this.rx5Host) {
      const bars = this.toRx5Bars(data);
      this.rx5Host.setBars(bars);
      if (bars.length > 0 && this.rx5Host.getIndicators().length > 0) {
        void this.rx5Host.stepBar(bars[bars.length - 1]);
      }
    }
    this.recalculateAll();
  }

  /**
   * Add an indicator
   */
  addIndicator(config: IndicatorConfig): void {
    if (!this.chart) return;

    const normalizedParams = { ...(config.parameters ?? {}) };
    if (
      (config.type === 'bollinger' || config.type === 'bb')
      && normalizedParams.stdDev === undefined
      && normalizedParams.deviation !== undefined
    ) {
      normalizedParams.stdDev = normalizedParams.deviation;
    }
    const storedConfig: IndicatorConfig = {
      ...config,
      parameters: normalizedParams,
    };

    this.indicators.set(storedConfig.id, storedConfig);

    const typeLower = storedConfig.type.toLowerCase();
    if (typeLower === 'bollinger' || typeLower === 'bb') {
      const middleSeries = this.createIndicatorSeries(
        {
          ...storedConfig,
          name: `${storedConfig.name} (Middle)`,
        },
        'main',
      );
      if (middleSeries) {
        this.indicatorSeries.set(storedConfig.id, middleSeries);
      }

      const upperSeries = this.createIndicatorSeries(
        {
          ...storedConfig,
          id: `${storedConfig.id}_upper`,
          name: `${storedConfig.name} (Upper)`,
        },
        'upper',
      );
      if (upperSeries) {
        this.indicatorSeries.set(`${storedConfig.id}_upper`, upperSeries);
      }

      const lowerSeries = this.createIndicatorSeries(
        {
          ...storedConfig,
          id: `${storedConfig.id}_lower`,
          name: `${storedConfig.name} (Lower)`,
        },
        'lower',
      );
      if (lowerSeries) {
        this.indicatorSeries.set(`${storedConfig.id}_lower`, lowerSeries);
      }
    } else if (typeLower === 'macd') {
      const histogramSeries = this.createHistogramSeries(
        {
          ...storedConfig,
          id: `${storedConfig.id}_histogram`,
          name: `${storedConfig.name} Histogram`,
        },
        'histogram',
        storedConfig.id,
      );
      if (histogramSeries) {
        this.indicatorSeries.set(`${storedConfig.id}_histogram`, histogramSeries);
      }

      const mainSeries = this.createIndicatorSeries(storedConfig, 'main', storedConfig.id);
      if (mainSeries) {
        this.indicatorSeries.set(storedConfig.id, mainSeries);
      }

      const signalSeries = this.createIndicatorSeries(
        {
          ...storedConfig,
          id: `${storedConfig.id}_signal`,
          name: `${storedConfig.name} Signal`,
        },
        'signal',
        storedConfig.id,
      );
      if (signalSeries) {
        this.indicatorSeries.set(`${storedConfig.id}_signal`, signalSeries);
      }
    } else {
      const series = this.createIndicatorSeries(storedConfig, 'main');
      if (series) {
        this.indicatorSeries.set(storedConfig.id, series);
        if (typeLower === 'rsi') {
          this.syncRsiPriceLines(storedConfig.id, storedConfig);
        }
      }
    }

    // Calculate and display
    this.calculateIndicator(storedConfig.id);
  }

  /**
   * Remove an indicator
   */
  removeIndicator(id: string): void {
    if (!this.chart) return;

    const rsiLines = this.rsiPriceLines.get(id);
    const mainSeries = this.indicatorSeries.get(id);
    if (rsiLines && mainSeries) {
      try {
        mainSeries.removePriceLine(rsiLines.overbought);
        mainSeries.removePriceLine(rsiLines.oversold);
      } catch {
        // Series already disposed with chart teardown
      }
    }
    this.rsiPriceLines.delete(id);

    for (const key of [id, `${id}_upper`, `${id}_lower`, `${id}_signal`, `${id}_histogram`]) {
      const series = this.indicatorSeries.get(key);
      if (series) {
        this.chart.removeSeries(series);
        this.indicatorSeries.delete(key);
      }
      this.indicatorValues.delete(key);
    }

    this.indicators.delete(id);
  }

  /**
   * Toggle indicator visibility
   */
  toggleIndicator(id: string): void {
    const config = this.indicators.get(id);
    if (!config) return;

    config.visible = config.visible === false;
    this.applyVisibility();
  }

  /**
   * Set explicit visibility on an indicator
   */
  setIndicatorVisible(id: string, visible: boolean): void {
    const config = this.indicators.get(id);
    if (!config) return;
    config.visible = visible;
    this.applyVisibility();
  }

  /**
   * Update indicator parameters and appearance
   */
  updateIndicator(
    id: string,
    parameters: Record<string, unknown>,
    options?: UpdateBuiltInIndicatorOptions,
  ): void {
    const config = this.indicators.get(id);
    if (!config) return;

    const nextParameters = { ...config.parameters, ...parameters };
    if (
      (config.type === 'bollinger' || config.type === 'bb')
      && nextParameters.stdDev === undefined
      && nextParameters.deviation !== undefined
    ) {
      nextParameters.stdDev = nextParameters.deviation;
    }
    config.parameters = nextParameters;

    if (options) {
      if (options.visible !== undefined) config.visible = options.visible;
      if (options.color !== undefined) config.color = options.color;
      if (options.lineWidth !== undefined) config.lineWidth = options.lineWidth;
      if (options.lineStyle !== undefined) config.lineStyle = options.lineStyle;
      if (options.styleOverrides !== undefined) {
        config.styleOverrides = { ...options.styleOverrides };
        if (options.styleOverrides.plot_0?.color) {
          config.color = options.styleOverrides.plot_0.color;
        }
        if (options.styleOverrides.plot_0?.lineWidth) {
          config.lineWidth = options.styleOverrides.plot_0.lineWidth;
        }
        if (options.styleOverrides.plot_0?.lineStyle) {
          config.lineStyle = options.styleOverrides.plot_0.lineStyle;
        }
      }
      if (options.visibleTimeframes !== undefined) {
        config.visibleTimeframes = options.visibleTimeframes.slice();
      }
    }

    this.applySeriesAppearance(id, config);
    this.calculateIndicator(id);
  }

  /**
   * Get all indicators
   */
  getIndicators(): IndicatorConfig[] {
    return Array.from(this.indicators.values());
  }

  /** Named indicator values at one bar, for the long-press values tooltip. */
  getReadoutAt(time: number): Array<{ label: string; value: number; color?: string }> {
    if (this.hidden || !Number.isFinite(time)) return [];
    const rows: Array<{ label: string; value: number; color?: string }> = [];
    const colorOf = (color: unknown): string | undefined =>
      typeof color === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color) ? color : undefined;
    this.indicators.forEach((config, id) => {
      if (!this.isConfigVisibleOnActiveTimeframe(config)) return;
      const typeLower = config.type.toLowerCase();
      const series: Array<[string, string, unknown]> = [[id, config.name, config.color]];
      if (typeLower === 'bollinger' || typeLower === 'bb') {
        series.push(
          [`${id}_upper`, `${config.name} Upper`, config.styleOverrides?.upper?.color ?? config.parameters.upperColor],
          [`${id}_lower`, `${config.name} Lower`, config.styleOverrides?.lower?.color ?? config.parameters.lowerColor],
        );
      } else if (typeLower === 'macd') {
        series.push(
          [`${id}_signal`, `${config.name} Signal`, config.styleOverrides?.signal?.color],
          [`${id}_histogram`, `${config.name} Histogram`, config.styleOverrides?.histogram?.color],
        );
      }
      for (const [key, label, rawColor] of series) {
        const value = this.indicatorValues.get(key)?.get(time);
        const resolved = typeof rawColor === 'string' && rawColor.startsWith('token:')
          ? resolveOrrnnColorToken(rawColor)
          : rawColor;
        if (typeof value === 'number' && Number.isFinite(value)) rows.push({ label, value, color: colorOf(resolved) });
      }
    });
    return rows;
  }

  /**
   * Create series for indicator
   */
  private createIndicatorSeries(
    config: IndicatorConfig,
    role: 'main' | 'upper' | 'lower' | 'signal' = 'main',
    sharedScaleId?: string,
  ): ISeriesApi<SeriesType> | null {
    if (!this.chart) return null;

    const style = this.resolveBuiltInSeriesAppearance(config, role);

    const series = this.chart.addSeries(LineSeries, {
      color: style.color,
      lineWidth: style.lineWidth,
      lineStyle: style.lineStyle,
      lastValueVisible: false, // Fix: Hide indicator price labels on Y-axis
      priceLineVisible: false, // Fix: Hide indicator horizontal lines
      title: config.name,
      priceScaleId: sharedScaleId ?? (this.needsSeparateScale(config.type) ? config.id : 'right'),
      visible: style.visible,
    });

    return series;
  }

  private createHistogramSeries(
    config: IndicatorConfig,
    role: 'histogram',
    sharedScaleId: string,
  ): ISeriesApi<SeriesType> | null {
    if (!this.chart) return null;

    const style = this.resolveBuiltInSeriesAppearance(config, role);

    return this.chart.addSeries(HistogramSeries, {
      color: style.color,
      lastValueVisible: false,
      priceLineVisible: false,
      title: config.name,
      priceScaleId: sharedScaleId,
      visible: style.visible,
    });
  }

  private extractSourcePrices(ohlc: readonly OHLCData[], sourceRaw: unknown): number[] {
    const source = String(sourceRaw ?? 'close').trim().toLowerCase();
    return ohlc.map((c) => {
      switch (source) {
        case 'open':
          return c.open;
        case 'high':
          return c.high;
        case 'low':
          return c.low;
        case 'hl2':
          return (c.high + c.low) / 2;
        case 'hlc3':
          return (c.high + c.low + c.close) / 3;
        case 'ohlc4':
          return (c.open + c.high + c.low + c.close) / 4;
        case 'close':
        default:
          return c.close;
      }
    });
  }

  private computeSMMA(prices: readonly number[], period: number): number[] {
    const out: number[] = new Array<number>(prices.length).fill(NaN);
    if (period <= 0 || prices.length < period) return out;
    let sum = 0;
    for (let i = 0; i < period; i++) sum += prices[i];
    let prev = sum / period;
    out[period - 1] = prev;
    for (let i = period; i < prices.length; i++) {
      prev = (prev * (period - 1) + prices[i]) / period;
      out[i] = prev;
    }
    return out;
  }

  private computeLWMA(prices: readonly number[], period: number): number[] {
    const out: number[] = new Array<number>(prices.length).fill(NaN);
    if (period <= 0 || prices.length < period) return out;
    const denom = (period * (period + 1)) / 2;
    for (let i = period - 1; i < prices.length; i++) {
      let weightedSum = 0;
      for (let w = 0; w < period; w++) {
        weightedSum += prices[i - period + 1 + w] * (w + 1);
      }
      out[i] = weightedSum / denom;
    }
    return out;
  }

  private inferBarStepSec(ohlc: readonly OHLCData[]): number {
    for (let i = ohlc.length - 1; i > 0; i--) {
      const diff = Number(ohlc[i].time) - Number(ohlc[i - 1].time);
      if (Number.isFinite(diff) && diff > 0) return diff;
    }
    return 60;
  }

  private buildShiftedSeriesData(
    ohlc: readonly OHLCData[],
    values: readonly number[],
    shiftRaw: unknown,
  ): Array<{ time: Time; value: number }> {
    const parsedShift = Math.round(Number(shiftRaw ?? 0));
    const shift = Number.isFinite(parsedShift) ? Math.max(-200, Math.min(200, parsedShift)) : 0;
    const len = ohlc.length;
    if (len === 0) return [];
    const lastTime = Number(ohlc[len - 1]?.time);
    const stepSec = this.inferBarStepSec(ohlc);
    const data: Array<{ time: Time; value: number }> = [];

    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (!Number.isFinite(value)) continue;
      const targetIdx = i + shift;
      if (targetIdx < 0) continue;
      let time: Time | undefined;
      if (targetIdx < len) {
        time = ohlc[targetIdx]?.time;
      } else if (Number.isFinite(lastTime)) {
        time = (lastTime + (targetIdx - len + 1) * stepSec) as Time;
      }
      if (time !== undefined) {
        data.push({ time, value });
      }
    }
    return data;
  }

  /**
   * Calculate indicator values asynchronously via Web Workers
   */
  private calculateIndicator(id: string): void {
    const config = this.indicators.get(id);
    const series = this.indicatorSeries.get(id);

    if (!config || !series || this.ohlcData.length === 0) return;

    const currentOHLC = [...this.ohlcData];
    const prices = this.extractSourcePrices(currentOHLC, config.parameters.source);
    const worker = getWorkerManager();

    switch (config.type.toLowerCase()) {
      case 'ma':
      case 'sma': {
        const period = Math.max(1, Math.round(Number(config.parameters.period) || 20));
        const method = String(config.parameters.type ?? 'SMA').trim().toUpperCase();
        const shift = config.parameters.shift;
        if (method === 'SMMA' || method === 'LWMA' || method === 'WMA') {
          const computed = method === 'SMMA'
            ? this.computeSMMA(prices, period)
            : this.computeLWMA(prices, period);
          const data = this.buildShiftedSeriesData(currentOHLC, computed, shift);
          this.cacheIndicatorValues(id, data);
          series.setData(data);
          break;
        }
        const calcFn = method === 'EMA'
          ? (cb: (values: number[]) => void) => worker.calculateEMA(prices, period, cb)
          : (cb: (values: number[]) => void) => worker.calculateSMA(prices, period, cb);
        calcFn((values) => {
          if (!this.indicators.has(id)) return;
          const data = this.buildShiftedSeriesData(currentOHLC, values, shift);
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'ema': {
        const period = Math.max(1, Math.round(Number(config.parameters.period) || 12));
        const shift = config.parameters.shift;
        worker.calculateEMA(prices, period, (emaValues) => {
          if (!this.indicators.has(id)) return;
          const data = this.buildShiftedSeriesData(currentOHLC, emaValues, shift);
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'rsi': {
        const period = Math.max(1, Math.round(Number(config.parameters.period) || 14));
        worker.calculateRSI(prices, period, (rsiValues) => {
          if (!this.indicators.has(id)) return;
          const data = rsiValues
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value
            }))
            .filter((d): d is { time: Time; value: number } => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'macd': {
        const fast = Math.max(1, Math.round(Number(config.parameters.fast) || 12));
        const slow = Math.max(1, Math.round(Number(config.parameters.slow) || 26));
        const signal = Math.max(1, Math.round(Number(config.parameters.signal) || 9));
        worker.calculateMACD(prices, fast, slow, signal, (res) => {
          if (!this.indicators.has(id)) return;
          const data = res.macd
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value
            }))
            .filter((d): d is { time: Time; value: number } => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);

          const signalSeries = this.indicatorSeries.get(`${id}_signal`);
          if (signalSeries) {
            const signalData = res.signal
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
              }))
              .filter((d): d is { time: Time; value: number } => d.time !== undefined && !isNaN(d.value));
            this.cacheIndicatorValues(`${id}_signal`, signalData);
            signalSeries.setData(signalData);
          }

          const histogramSeries = this.indicatorSeries.get(`${id}_histogram`);
          if (histogramSeries) {
            const histogramData = res.histogram
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
              }))
              .filter((d): d is { time: Time; value: number } => d.time !== undefined && !isNaN(d.value));
            this.cacheIndicatorValues(`${id}_histogram`, histogramData);
            histogramSeries.setData(histogramData);
          }
        });
        break;
      }

      case 'bollinger':
      case 'bb': {
        const period = Math.max(1, Math.round(Number(config.parameters.period) || 20));
        const stdDev = Number(config.parameters.stdDev) || 2;
        const shift = config.parameters.shift;
        worker.calculateBollinger(prices, period, stdDev, (res) => {
          if (!this.indicators.has(id)) return;

          const middleSeries = this.indicatorSeries.get(id);
          const upperSeries = this.indicatorSeries.get(`${id}_upper`);
          const lowerSeries = this.indicatorSeries.get(`${id}_lower`);

          if (middleSeries) {
            const middleData = this.buildShiftedSeriesData(currentOHLC, res.middle, shift);
            this.cacheIndicatorValues(id, middleData);
            middleSeries.setData(middleData);
          }
          if (upperSeries) {
            const upperData = this.buildShiftedSeriesData(currentOHLC, res.upper, shift);
            this.cacheIndicatorValues(`${id}_upper`, upperData);
            upperSeries.setData(upperData);
          }
          if (lowerSeries) {
            const lowerData = this.buildShiftedSeriesData(currentOHLC, res.lower, shift);
            this.cacheIndicatorValues(`${id}_lower`, lowerData);
            lowerSeries.setData(lowerData);
          }
        });
        break;
      }

      default:
        console.warn(`Indicator type ${config.type} not implemented yet`);
        return;
    }
  }

  /**
   * Recalculate all indicators
   */
  private recalculateAll(): void {
    this.indicators.forEach((_, id) => {
      this.calculateIndicator(id);
    });
  }

  /**
   * Check if indicator needs separate price scale
   */
  private needsSeparateScale(type: string): boolean {
    const separateScaleIndicators = ['rsi', 'macd', 'stochastic', 'cci', 'mfi', 'awesome'];
    return separateScaleIndicators.includes(type.toLowerCase());
  }

  /**
   * Get default color for indicator type
   */
  private getDefaultColor(type: string): string {
    const colors: Record<string, string> = {
      'ma': '#2196F3',
      'ema': '#9C27B0',
      'sma': '#2196F3',
      'rsi': '#FF9800',
      'macd': '#4CAF50',
      'bb': '#E91E63',
      'bollinger': '#E91E63',
      'stochastic': '#00BCD4',
      'cci': '#FFEB3B',
      'momentum': '#8BC34A'
    };

    return colors[type.toLowerCase()] || '#2196F3';
  }

  /**
   * Clear all indicators
   */
  clearAll(): void {
    this.indicators.forEach((_, id) => {
      this.removeIndicator(id);
    });
    if (this.rx5Host) {
      for (const entry of this.rx5Host.getIndicators()) {
        void this.rx5Host.removeIndicator(entry.instanceId, { skipSync: true });
      }
    }
  }

  /**
   * Save indicators configuration
   */
  saveToStorage(symbol: string): void {
    try {
      const config = Array.from(this.indicators.values());
      const key = `chart-indicators-${symbol}`;
      localStorage.setItem(key, JSON.stringify(config));
    } catch (error) {
      console.error('Failed to save indicators:', error);
    }
  }

  /**
   * Load indicators configuration
   */
  loadFromStorage(symbol: string): void {
    try {
      const key = `chart-indicators-${symbol}`;
      const data = localStorage.getItem(key);

      if (data) {
        const configs: IndicatorConfig[] = JSON.parse(data);
        configs.forEach(config => {
          this.addIndicator(config);
        });
      }
    } catch (error) {
      console.error('Failed to load indicators:', error);
    }
  }
}

// Export singleton instance
export const indicatorManager = new IndicatorManager();
