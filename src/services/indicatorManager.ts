/**
 * Indicator Manager
 * Calculates and manages technical indicators using background Web Workers
 */

import type { IChartApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { LineSeries } from 'lightweight-charts';
import { getWorkerManager } from './aggregationWorkerManager';
import { getActiveChartSource } from './activeChartSource';
import { OrrnnIndicatorHost, type HostedIndicatorEntry } from '../features/orrnn-editor/orrnnIndicatorHost';
import type { BarInput, IWorkspaceSyncAdapter, TickInput } from '../features/orrnn-editor/orrnnTypes';

export interface ChartIndicatorBridge {
  contextId: string;
  getSymbol: () => string;
  getTimeframe: () => string;
  getIndicatorManager: () => IndicatorManager;
  getOrrnnHost: () => OrrnnIndicatorHost;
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

  /** Chart-level visibility gate ("Hide indicators"); stacks with per-indicator visibility. */
  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.applyVisibility();
  }

  private applyVisibility(): void {
    this.indicatorSeries.forEach((series, key) => {
      const baseId = key.replace(/_(upper|lower)$/, '');
      const config = this.indicators.get(baseId);
      series.applyOptions({ visible: !this.hidden && config?.visible !== false });
    });
  }

  /** Price-scale indicator values at a chart time, for magnet snapping. */
  getSnapValuesAt(time: number): number[] {
    if (this.hidden) return [];
    const values: number[] = [];
    this.indicators.forEach((config, id) => {
      if (config.visible === false || this.needsSeparateScale(config.type)) return;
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

    this.indicators.set(config.id, config);

    if (config.type === 'bollinger' || config.type === 'bb') {
      // Create middle (main) series
      const middleSeries = this.createIndicatorSeries({
        ...config,
        name: `${config.name} (Middle)`
      });
      if (middleSeries) {
        this.indicatorSeries.set(config.id, middleSeries);
      }

      // Create upper series
      const upperSeries = this.createIndicatorSeries({
        ...config,
        id: `${config.id}_upper`,
        name: `${config.name} (Upper)`,
        color: typeof config.parameters.upperColor === 'string' && config.parameters.upperColor
          ? config.parameters.upperColor
          : '#E91E63'
      });
      if (upperSeries) {
        this.indicatorSeries.set(`${config.id}_upper`, upperSeries);
      }

      // Create lower series
      const lowerSeries = this.createIndicatorSeries({
        ...config,
        id: `${config.id}_lower`,
        name: `${config.name} (Lower)`,
        color: typeof config.parameters.lowerColor === 'string' && config.parameters.lowerColor
          ? config.parameters.lowerColor
          : '#E91E63'
      });
      if (lowerSeries) {
        this.indicatorSeries.set(`${config.id}_lower`, lowerSeries);
      }
    } else {
      // Standard single line indicator series
      const series = this.createIndicatorSeries(config);
      if (series) {
        this.indicatorSeries.set(config.id, series);
      }
    }

    // Calculate and display
    this.calculateIndicator(config.id);
  }

  /**
   * Remove an indicator
   */
  removeIndicator(id: string): void {
    if (!this.chart) return;

    const series = this.indicatorSeries.get(id);
    if (series) {
      this.chart.removeSeries(series);
      this.indicatorSeries.delete(id);
    }

    // Also check for and clean up Bollinger Bands companion series
    const upper = this.indicatorSeries.get(`${id}_upper`);
    if (upper) {
      this.chart.removeSeries(upper);
      this.indicatorSeries.delete(`${id}_upper`);
    }
    const lower = this.indicatorSeries.get(`${id}_lower`);
    if (lower) {
      this.chart.removeSeries(lower);
      this.indicatorSeries.delete(`${id}_lower`);
    }

    this.indicatorValues.delete(id);
    this.indicatorValues.delete(`${id}_upper`);
    this.indicatorValues.delete(`${id}_lower`);
    this.indicators.delete(id);
  }

  /**
   * Toggle indicator visibility
   */
  toggleIndicator(id: string): void {
    const config = this.indicators.get(id);
    if (!config) return;

    config.visible = !config.visible;
    this.applyVisibility();
  }

  /**
   * Update indicator parameters
   */
  updateIndicator(id: string, parameters: Record<string, unknown>): void {
    const config = this.indicators.get(id);
    if (!config) return;

    config.parameters = { ...config.parameters, ...parameters };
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
      if (config.visible === false) return;
      const series: Array<[string, string, unknown]> = [[id, config.name, config.color]];
      if (config.type === 'bollinger' || config.type === 'bb') {
        series.push(
          [`${id}_upper`, `${config.name} Upper`, config.parameters.upperColor],
          [`${id}_lower`, `${config.name} Lower`, config.parameters.lowerColor],
        );
      }
      for (const [key, label, color] of series) {
        const value = this.indicatorValues.get(key)?.get(time);
        if (typeof value === 'number' && Number.isFinite(value)) rows.push({ label, value, color: colorOf(color) });
      }
    });
    return rows;
  }

  /**
   * Create series for indicator
   */
  private createIndicatorSeries(config: IndicatorConfig): ISeriesApi<SeriesType> | null {
    if (!this.chart) return null;

    const isCompanion = config.id.endsWith('_upper') || config.id.endsWith('_lower');

    // Most indicators use line series
    const series = this.chart.addSeries(LineSeries, {
      color: config.color || this.getDefaultColor(config.type),
      lineWidth: isCompanion ? 1 : 2, // Thinner lines for Bollinger Band boundaries
      lastValueVisible: false, // Fix: Hide indicator price labels on Y-axis
      priceLineVisible: false, // Fix: Hide indicator horizontal lines
      title: config.name,
      priceScaleId: this.needsSeparateScale(config.type) ? config.id : 'right',
      visible: config.visible !== false && !this.hidden
    });

    return series;
  }

  /**
   * Calculate indicator values asynchronously via Web Workers
   */
  private calculateIndicator(id: string): void {
    const config = this.indicators.get(id);
    const series = this.indicatorSeries.get(id);

    if (!config || !series || this.ohlcData.length === 0) return;

    const currentOHLC = [...this.ohlcData];
    const prices = currentOHLC.map(c => c.close);
    const worker = getWorkerManager();

    switch (config.type.toLowerCase()) {
      case 'ma':
      case 'sma': {
        const period = Number(config.parameters.period) || 20;
        worker.calculateSMA(prices, period, (smaValues) => {
          if (!this.indicators.has(id)) return;
          const data = smaValues
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value
            }))
            .filter(d => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'ema': {
        const period = Number(config.parameters.period) || 12;
        worker.calculateEMA(prices, period, (emaValues) => {
          if (!this.indicators.has(id)) return;
          const data = emaValues
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value
            }))
            .filter(d => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'rsi': {
        const period = Number(config.parameters.period) || 14;
        worker.calculateRSI(prices, period, (rsiValues) => {
          if (!this.indicators.has(id)) return;
          const data = rsiValues
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value
            }))
            .filter(d => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'macd': {
        const fast = Number(config.parameters.fast) || 12;
        const slow = Number(config.parameters.slow) || 26;
        const signal = Number(config.parameters.signal) || 9;
        worker.calculateMACD(prices, fast, slow, signal, (res) => {
          if (!this.indicators.has(id)) return;
          const data = res.macd
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value
            }))
            .filter(d => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'bollinger':
      case 'bb': {
        const period = Number(config.parameters.period) || 20;
        const stdDev = Number(config.parameters.stdDev) || 2;
        worker.calculateBollinger(prices, period, stdDev, (res) => {
          if (!this.indicators.has(id)) return;

          const middleSeries = this.indicatorSeries.get(id);
          const upperSeries = this.indicatorSeries.get(`${id}_upper`);
          const lowerSeries = this.indicatorSeries.get(`${id}_lower`);

          if (middleSeries) {
            const middleData = res.middle
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value
              }))
              .filter(d => d.time !== undefined && !isNaN(d.value));
            this.cacheIndicatorValues(id, middleData);
            middleSeries.setData(middleData);
          }
          if (upperSeries) {
            const upperData = res.upper
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value
              }))
              .filter(d => d.time !== undefined && !isNaN(d.value));
            this.cacheIndicatorValues(`${id}_upper`, upperData);
            upperSeries.setData(upperData);
          }
          if (lowerSeries) {
            const lowerData = res.lower
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value
              }))
              .filter(d => d.time !== undefined && !isNaN(d.value));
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
