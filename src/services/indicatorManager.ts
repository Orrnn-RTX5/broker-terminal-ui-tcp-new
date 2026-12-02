/**
 * Indicator Manager
 * Calculates and manages technical indicators using background Web Workers
 */

import type { IChartApi, IPaneApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { HistogramSeries, LineSeries, LineStyle } from 'lightweight-charts';
import { getWorkerManager } from './aggregationWorkerManager';
import {
  clampIndicatorParameters,
  extractAppliedPriceSeries,
  getIndicatorSpec,
  normalizeAppliedPrice,
  normalizeLineStyle,
  normalizeLineWidth,
  toLwcLineStyle,
  type AppliedPrice,
  type IndicatorConfig,
  type IndicatorLineStyle,
  type IndicatorLineWidth,
  type IndicatorParameterSpec,
  type IndicatorSpec,
  type IndicatorWindowMode,
} from '../features/trading-chart/model/indicatorSpecs';

export type {
  AppliedPrice,
  IndicatorConfig,
  IndicatorLineStyle,
  IndicatorLineWidth,
  IndicatorParameterSpec,
  IndicatorSpec,
  IndicatorWindowMode,
};

export interface OHLCData {
  time: Time;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface IndicatorUpdatePatch {
  name?: string;
  parameters?: Record<string, unknown>;
  visible?: boolean;
  color?: string;
  lineWidth?: IndicatorLineWidth;
  lineStyle?: IndicatorLineStyle;
  appliedPrice?: AppliedPrice;
  upperColor?: string;
  lowerColor?: string;
}

export type IndicatorListener = (indicators: IndicatorConfig[]) => void;

const DEFAULT_BB_BAND_COLOR = '#E91E63';
const DEFAULT_MACD_SIGNAL_COLOR = '#EF5350';
const DEFAULT_MACD_HISTOGRAM_UP_COLOR = '#26A69A';
const DEFAULT_MACD_HISTOGRAM_DOWN_COLOR = '#EF5350';
const RSI_LEVEL_LINE_COLOR = '#64748b';
const COMPANION_KEY_SUFFIXES = ['_upper', '_lower', '_signal', '_histogram'] as const;
const getIndicatorSeriesKeys = (id: string): string[] => [
  id,
  ...COMPANION_KEY_SUFFIXES.map((suffix) => `${id}${suffix}`),
];
const SEPARATE_PANE_STRETCH_FACTOR = 0.28;
const LEGACY_SEPARATE_SCALE_TYPES = new Set([
  'rsi',
  'macd',
  'volume',
  'stochastic',
  'cci',
  'mfi',
  'awesome',
]);
const PATCH_META_KEYS = new Set([
  'name',
  'parameters',
  'visible',
  'color',
  'lineWidth',
  'lineStyle',
  'appliedPrice',
  'upperColor',
  'lowerColor',
]);

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isNonEmptyString = (value: unknown): value is string => (
  typeof value === 'string' && value.trim().length > 0
);

const areParameterMapsEqual = (
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => Object.is(left[key], right[key]));
};

export class IndicatorManager {
  private indicators: Map<string, IndicatorConfig> = new Map();
  private indicatorSeries: Map<string, ISeriesApi<SeriesType>> = new Map();
  private indicatorPanes: Map<string, IPaneApi<Time>> = new Map();
  private indicatorValues: Map<string, Map<number, number>> = new Map();
  private calcVersions: Map<string, number> = new Map();
  private calcSequence = 0;
  private listeners: Set<IndicatorListener> = new Set();
  private chart: IChartApi | null = null;
  private ohlcData: OHLCData[] = [];
  private hidden = false;

  constructor() {}

  /** Subscribe to reactive indicator list/config updates. */
  subscribe(listener: IndicatorListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    if (this.listeners.size === 0) return;
    const snapshot = this.getIndicators();
    this.listeners.forEach((listener) => {
      try {
        listener(snapshot);
      } catch (error) {
        console.error('[IndicatorManager] Listener error:', error);
      }
    });
  }

  private cloneConfig(config: IndicatorConfig): IndicatorConfig {
    return {
      ...config,
      parameters: { ...config.parameters },
    };
  }

  /** Chart-level visibility gate ("Hide indicators"); stacks with per-indicator visibility. */
  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.applyVisibility();
  }

  private applyVisibilityForId(id: string): void {
    const config = this.indicators.get(id);
    if (!config) return;
    const visible = !this.hidden && config.visible !== false;
    getIndicatorSeriesKeys(id).forEach((key) => {
      this.indicatorSeries.get(key)?.applyOptions({ visible });
    });
  }

  private applyVisibility(): void {
    this.indicatorSeries.forEach((series, key) => {
      const baseId = key.replace(/_(upper|lower|signal|histogram)$/, '');
      const config = this.indicators.get(baseId);
      series.applyOptions({ visible: !this.hidden && config?.visible !== false });
    });
  }

  /** Price-scale indicator values at a chart time, for magnet snapping. */
  getSnapValuesAt(time: number): number[] {
    if (this.hidden) return [];
    const values: number[] = [];
    this.indicators.forEach((config, id) => {
      if (config.visible === false || this.needsSeparateScale(config)) return;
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
    if (this.chart === chart) return;
    this.indicatorSeries.clear();
    this.indicatorPanes.clear();
    this.calcVersions.clear();
    this.chart = chart;

    if (chart && this.indicators.size > 0) {
      const existing = Array.from(this.indicators.values(), (config) => this.cloneConfig(config));
      this.indicators.clear();
      this.indicatorValues.clear();
      existing.forEach((config) => this.attachIndicator(config, false));
      this.notifyListeners();
    }
  }

  /**
   * Update OHLC data for calculations
   */
  setOHLCData(data: OHLCData[]): void {
    this.ohlcData = data;
    this.recalculateAll();
  }

  /**
   * Add an indicator (cleaning up any prior instance with the same ID first).
   */
  addIndicator(config: IndicatorConfig): void {
    if (!this.chart) return;
    this.attachIndicator(config, true);
  }

  private normalizeConfig(config: IndicatorConfig): IndicatorConfig {
    const spec = getIndicatorSpec(config.type);
    const rawParams = isRecord(config.parameters) ? config.parameters : {};
    const parameters = clampIndicatorParameters(config.type, {
      ...(spec?.defaultParameters ?? {}),
      ...rawParams,
    });
    const color = isNonEmptyString(config.color)
      ? config.color
      : isNonEmptyString(rawParams.color)
        ? rawParams.color
        : spec?.color ?? this.getDefaultColor(config.type);
    const lineWidth = normalizeLineWidth(
      config.lineWidth ?? rawParams.lineWidth,
      spec?.lineWidth ?? 2,
    );
    const lineStyle = normalizeLineStyle(
      config.lineStyle ?? rawParams.lineStyle,
      spec?.lineStyle ?? 'solid',
    );
    const appliedPrice = normalizeAppliedPrice(
      config.appliedPrice ?? rawParams.appliedPrice,
      spec?.appliedPrice ?? 'close',
    );
    const windowMode: IndicatorWindowMode = config.window
      ?? spec?.defaultWindow
      ?? (this.needsSeparateScale(config.type) ? 'separate' : 'overlay');

    const normalized: IndicatorConfig = {
      id: config.id,
      name: config.name,
      type: config.type,
      parameters,
      visible: config.visible !== false,
      color,
      lineWidth,
      lineStyle,
      appliedPrice,
      window: windowMode,
    };

    const upperColor = isNonEmptyString(config.upperColor)
      ? config.upperColor
      : isNonEmptyString(rawParams.upperColor)
        ? rawParams.upperColor
        : spec?.upperColor;
    const lowerColor = isNonEmptyString(config.lowerColor)
      ? config.lowerColor
      : isNonEmptyString(rawParams.lowerColor)
        ? rawParams.lowerColor
        : spec?.lowerColor;

    if (upperColor !== undefined) normalized.upperColor = upperColor;
    if (lowerColor !== undefined) normalized.lowerColor = lowerColor;

    return normalized;
  }

  private attachIndicator(config: IndicatorConfig, notify: boolean): void {
    if (!this.chart) return;

    // Duplicate-ID cleanup before creating series/panes.
    if (
      this.indicators.has(config.id)
      || this.indicatorPanes.has(config.id)
      || getIndicatorSeriesKeys(config.id).some((key) => this.indicatorSeries.has(key))
    ) {
      this.removeIndicatorInternal(config.id, false);
    }

    const normalized = this.normalizeConfig(config);
    this.indicators.set(normalized.id, normalized);

    const pane = this.ensurePaneForIndicator(normalized);
    const normalizedType = normalized.type.trim().toLowerCase();

    if (normalizedType === 'bollinger' || normalizedType === 'bb') {
      const companionLineWidth = config.lineWidth !== undefined ? normalized.lineWidth : 1;

      const middleSeries = this.createIndicatorSeries(
        { ...normalized, name: `${normalized.name} (Middle)` },
        { pane, ownerId: normalized.id },
      );
      if (middleSeries) {
        this.indicatorSeries.set(normalized.id, middleSeries);
      }

      const upperSeries = this.createIndicatorSeries(
        {
          ...normalized,
          id: `${normalized.id}_upper`,
          name: `${normalized.name} (Upper)`,
          color: normalized.upperColor ?? DEFAULT_BB_BAND_COLOR,
          lineWidth: companionLineWidth,
        },
        { pane, ownerId: normalized.id },
      );
      if (upperSeries) {
        this.indicatorSeries.set(`${normalized.id}_upper`, upperSeries);
      }

      const lowerSeries = this.createIndicatorSeries(
        {
          ...normalized,
          id: `${normalized.id}_lower`,
          name: `${normalized.name} (Lower)`,
          color: normalized.lowerColor ?? DEFAULT_BB_BAND_COLOR,
          lineWidth: companionLineWidth,
        },
        { pane, ownerId: normalized.id },
      );
      if (lowerSeries) {
        this.indicatorSeries.set(`${normalized.id}_lower`, lowerSeries);
      }
    } else if (normalizedType === 'macd') {
      const histogramSeries = this.createHistogramSeries(
        {
          ...normalized,
          id: `${normalized.id}_histogram`,
          name: `${normalized.name} (Histogram)`,
          color: DEFAULT_MACD_HISTOGRAM_UP_COLOR,
        },
        { pane, ownerId: normalized.id },
      );
      if (histogramSeries) {
        this.indicatorSeries.set(`${normalized.id}_histogram`, histogramSeries);
      }

      const mainSeries = this.createIndicatorSeries(normalized, { pane, ownerId: normalized.id });
      if (mainSeries) {
        this.indicatorSeries.set(normalized.id, mainSeries);
      }

      const signalSeries = this.createIndicatorSeries(
        {
          ...normalized,
          id: `${normalized.id}_signal`,
          name: `${normalized.name} (Signal)`,
          color: DEFAULT_MACD_SIGNAL_COLOR,
          lineWidth: 1,
        },
        { pane, ownerId: normalized.id },
      );
      if (signalSeries) {
        this.indicatorSeries.set(`${normalized.id}_signal`, signalSeries);
      }
    } else {
      const series = this.createIndicatorSeries(normalized, { pane, ownerId: normalized.id });
      if (series) {
        this.indicatorSeries.set(normalized.id, series);
      }
    }

    this.calculateIndicator(normalized.id);
    if (notify) {
      this.notifyListeners();
    }
  }

  private ensurePaneForIndicator(config: IndicatorConfig): IPaneApi<Time> | null {
    if (!this.chart || !this.needsSeparateScale(config)) return null;

    const existingPane = this.indicatorPanes.get(config.id);
    if (existingPane) return existingPane;

    if (typeof this.chart.addPane !== 'function') return null;

    const pane = this.chart.addPane(false);
    if (typeof pane?.setStretchFactor === 'function') {
      pane.setStretchFactor(SEPARATE_PANE_STRETCH_FACTOR);
    }
    if (pane) {
      this.indicatorPanes.set(config.id, pane);
    }
    return pane ?? null;
  }

  private removePaneIfEmpty(pane: IPaneApi<Time> | undefined): void {
    if (!pane || !this.chart) return;

    try {
      if (typeof this.chart.panes === 'function') {
        const panes = this.chart.panes();
        const paneIdx = panes.indexOf(pane);
        if (paneIdx <= 0) return;
        const remainingSeries = typeof pane.getSeries === 'function' ? pane.getSeries() : [];
        if (remainingSeries.length === 0) {
          this.chart.removePane?.(paneIdx);
        }
        return;
      }

      if (typeof pane.paneIndex === 'function' && typeof this.chart.removePane === 'function') {
        const paneIdx = pane.paneIndex();
        if (paneIdx > 0) {
          const remainingSeries = typeof pane.getSeries === 'function' ? pane.getSeries() : [];
          if (remainingSeries.length === 0) {
            this.chart.removePane(paneIdx);
          }
        }
      }
    } catch {
      // Pane may already have been auto-removed when its last series was removed or chart disposed.
    }
  }

  private removeIndicatorInternal(id: string, notify: boolean): boolean {
    const keys = getIndicatorSeriesKeys(id);
    const hadState = this.indicators.has(id)
      || this.indicatorPanes.has(id)
      || keys.some((key) => this.indicatorSeries.has(key) || this.indicatorValues.has(key));

    const trackedPane = this.indicatorPanes.get(id);

    keys.forEach((key) => {
      const series = this.indicatorSeries.get(key);
      if (series && this.chart) {
        try {
          this.chart.removeSeries(series);
        } catch {
          // Ignore already-removed series during teardown or pane cleanup.
        }
      }
      this.indicatorSeries.delete(key);
      this.indicatorValues.delete(key);
    });

    this.indicatorPanes.delete(id);
    this.calcVersions.delete(id);
    this.indicators.delete(id);

    this.removePaneIfEmpty(trackedPane);

    if (notify && hadState) {
      this.notifyListeners();
    }
    return hadState;
  }

  /**
   * Remove an indicator and clean up its series and sub-pane if empty
   */
  removeIndicator(id: string): void {
    this.removeIndicatorInternal(id, true);
  }

  /**
   * Toggle indicator visibility
   */
  toggleIndicatorVisibility(id: string): void {
    const config = this.indicators.get(id);
    if (!config) return;

    config.visible = config.visible === false;
    this.applyVisibilityForId(id);
    this.notifyListeners();
  }

  /**
   * Backward-compatible alias for toggleIndicatorVisibility
   */
  toggleIndicator(id: string): void {
    this.toggleIndicatorVisibility(id);
  }

  /**
   * Update indicator parameters, appliedPrice, and/or style options
   */
  updateIndicator(
    id: string,
    patchOrParams: IndicatorUpdatePatch | Record<string, unknown>,
  ): void {
    const config = this.indicators.get(id);
    if (!config) return;

    const input = isRecord(patchOrParams) ? patchOrParams : {};
    const nestedParams = isRecord(input.parameters) ? input.parameters : {};
    const flatParams: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (!PATCH_META_KEYS.has(key)) {
        flatParams[key] = value;
      }
    }

    const prevParams = config.parameters;
    const mergedRawParams = {
      ...prevParams,
      ...flatParams,
      ...nestedParams,
    };
    const nextParameters = clampIndicatorParameters(config.type, mergedRawParams);
    const paramsChanged = !areParameterMapsEqual(prevParams, nextParameters);

    const prevAppliedPrice = normalizeAppliedPrice(config.appliedPrice, 'close');
    const nextAppliedPrice = input.appliedPrice !== undefined
      ? normalizeAppliedPrice(input.appliedPrice, prevAppliedPrice)
      : prevAppliedPrice;
    const appliedPriceChanged = nextAppliedPrice !== prevAppliedPrice;

    if (isNonEmptyString(input.name)) {
      config.name = input.name.trim();
    }
    if (typeof input.visible === 'boolean') {
      config.visible = input.visible;
    }
    if (isNonEmptyString(input.color)) {
      config.color = input.color;
    }
    if (input.lineWidth !== undefined) {
      config.lineWidth = normalizeLineWidth(input.lineWidth, config.lineWidth ?? 2);
    }
    if (input.lineStyle !== undefined) {
      config.lineStyle = normalizeLineStyle(input.lineStyle, config.lineStyle ?? 'solid');
    }

    const nextUpperColor = isNonEmptyString(input.upperColor)
      ? input.upperColor
      : isNonEmptyString(nestedParams.upperColor)
        ? nestedParams.upperColor
        : undefined;
    if (nextUpperColor !== undefined) {
      config.upperColor = nextUpperColor;
      if ('upperColor' in nextParameters) {
        nextParameters.upperColor = nextUpperColor;
      }
    }

    const nextLowerColor = isNonEmptyString(input.lowerColor)
      ? input.lowerColor
      : isNonEmptyString(nestedParams.lowerColor)
        ? nestedParams.lowerColor
        : undefined;
    if (nextLowerColor !== undefined) {
      config.lowerColor = nextLowerColor;
      if ('lowerColor' in nextParameters) {
        nextParameters.lowerColor = nextLowerColor;
      }
    }

    config.parameters = nextParameters;
    config.appliedPrice = nextAppliedPrice;

    this.applySeriesOptions(id, config);

    if (paramsChanged || appliedPriceChanged || !this.indicatorValues.has(id)) {
      this.calculateIndicator(id);
    }

    this.notifyListeners();
  }

  private applySeriesOptions(id: string, config: IndicatorConfig): void {
    const visible = !this.hidden && config.visible !== false;
    const normalizedType = config.type.trim().toLowerCase();
    const lwcLineStyle = toLwcLineStyle(config.lineStyle);
    const lineWidth = normalizeLineWidth(config.lineWidth, 2);
    const mainColor = config.color || this.getDefaultColor(config.type);

    const mainSeries = this.indicatorSeries.get(id);
    if (mainSeries) {
      if (normalizedType === 'volume') {
        mainSeries.applyOptions({
          color: mainColor,
          title: config.name,
          visible,
        });
      } else {
        mainSeries.applyOptions({
          color: mainColor,
          lineWidth,
          lineStyle: lwcLineStyle,
          title: normalizedType === 'bb' || normalizedType === 'bollinger'
            ? `${config.name} (Middle)`
            : config.name,
          visible,
        });
      }
    }

    if (normalizedType === 'bb' || normalizedType === 'bollinger') {
      const upperSeries = this.indicatorSeries.get(`${id}_upper`);
      if (upperSeries) {
        upperSeries.applyOptions({
          color: config.upperColor
            ?? (isNonEmptyString(config.parameters.upperColor) ? config.parameters.upperColor : DEFAULT_BB_BAND_COLOR),
          lineWidth,
          lineStyle: lwcLineStyle,
          title: `${config.name} (Upper)`,
          visible,
        });
      }

      const lowerSeries = this.indicatorSeries.get(`${id}_lower`);
      if (lowerSeries) {
        lowerSeries.applyOptions({
          color: config.lowerColor
            ?? (isNonEmptyString(config.parameters.lowerColor) ? config.parameters.lowerColor : DEFAULT_BB_BAND_COLOR),
          lineWidth,
          lineStyle: lwcLineStyle,
          title: `${config.name} (Lower)`,
          visible,
        });
      }
    } else if (normalizedType === 'macd') {
      const signalSeries = this.indicatorSeries.get(`${id}_signal`);
      if (signalSeries) {
        signalSeries.applyOptions({
          lineStyle: lwcLineStyle,
          title: `${config.name} (Signal)`,
          visible,
        });
      }

      const histogramSeries = this.indicatorSeries.get(`${id}_histogram`);
      if (histogramSeries) {
        histogramSeries.applyOptions({
          title: `${config.name} (Histogram)`,
          visible,
        });
      }
    }
  }

  /**
   * Get a single indicator configuration by ID
   */
  getIndicator(id: string): IndicatorConfig | undefined {
    const config = this.indicators.get(id);
    return config ? this.cloneConfig(config) : undefined;
  }

  /**
   * Get all indicators
   */
  getIndicators(): IndicatorConfig[] {
    return Array.from(this.indicators.values(), (config) => this.cloneConfig(config));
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
      const normalizedType = config.type.trim().toLowerCase();
      if (normalizedType === 'bollinger' || normalizedType === 'bb') {
        series.push(
          [`${id}_upper`, `${config.name} Upper`, config.upperColor ?? config.parameters.upperColor],
          [`${id}_lower`, `${config.name} Lower`, config.lowerColor ?? config.parameters.lowerColor],
        );
      } else if (normalizedType === 'macd') {
        series.push(
          [`${id}_signal`, `${config.name} Signal`, DEFAULT_MACD_SIGNAL_COLOR],
          [`${id}_histogram`, `${config.name} Histogram`, DEFAULT_MACD_HISTOGRAM_UP_COLOR],
        );
      }
      for (const [key, label, color] of series) {
        const value = this.indicatorValues.get(key)?.get(time);
        if (typeof value === 'number' && Number.isFinite(value)) {
          const resolvedColor = key === `${id}_histogram`
            ? (value < 0 ? DEFAULT_MACD_HISTOGRAM_DOWN_COLOR : DEFAULT_MACD_HISTOGRAM_UP_COLOR)
            : colorOf(color);
          rows.push({ label, value, color: resolvedColor });
        }
      }
    });
    return rows;
  }

  private createHistogramSeries(
    config: IndicatorConfig,
    context: { pane: IPaneApi<Time> | null; ownerId: string },
    priceFormat?: { type: 'volume' },
  ): ISeriesApi<SeriesType> | null {
    if (!this.chart) return null;

    const isSeparate = this.needsSeparateScale(config);
    const { pane, ownerId } = context;
    const histogramOptions = {
      color: config.color || this.getDefaultColor(config.type),
      ...(priceFormat ? { priceFormat } : {}),
      lastValueVisible: false,
      priceLineVisible: false,
      title: config.name,
      priceScaleId: pane || !isSeparate ? 'right' : ownerId,
      visible: config.visible !== false && !this.hidden,
    };
    if (pane && typeof pane.addSeries === 'function') {
      return pane.addSeries(HistogramSeries, histogramOptions);
    }
    if (pane && typeof pane.paneIndex === 'function') {
      return this.chart.addSeries(HistogramSeries, histogramOptions, pane.paneIndex());
    }
    return this.chart.addSeries(HistogramSeries, histogramOptions);
  }

  /**
   * Create series for indicator
   */
  private createIndicatorSeries(
    config: IndicatorConfig,
    context: { pane: IPaneApi<Time> | null; ownerId: string },
  ): ISeriesApi<SeriesType> | null {
    if (!this.chart) return null;

    const isCompanion = config.id.endsWith('_upper')
      || config.id.endsWith('_lower')
      || config.id.endsWith('_signal');
    const isSeparate = this.needsSeparateScale(config);
    const normalizedType = config.type.trim().toLowerCase();
    const { pane, ownerId } = context;

    if (normalizedType === 'volume') {
      return this.createHistogramSeries(config, context, { type: 'volume' });
    }

    const lineOptions = {
      color: config.color || this.getDefaultColor(config.type),
      lineWidth: normalizeLineWidth(config.lineWidth, isCompanion ? 1 : 2),
      lineStyle: toLwcLineStyle(config.lineStyle),
      lastValueVisible: false,
      priceLineVisible: false,
      title: config.name,
      priceScaleId: pane || !isSeparate ? 'right' : ownerId,
      visible: config.visible !== false && !this.hidden,
    };

    const series = pane && typeof pane.addSeries === 'function'
      ? pane.addSeries(LineSeries, lineOptions)
      : pane && typeof pane.paneIndex === 'function'
        ? this.chart.addSeries(LineSeries, lineOptions, pane.paneIndex())
        : this.chart.addSeries(LineSeries, lineOptions);

    if (series && normalizedType === 'rsi' && typeof series.createPriceLine === 'function') {
      const dashedLineStyle = LineStyle?.Dashed ?? 2;
      for (const level of [70, 30]) {
        series.createPriceLine({
          price: level,
          color: RSI_LEVEL_LINE_COLOR,
          lineWidth: 1,
          lineStyle: dashedLineStyle,
          axisLabelVisible: true,
          title: String(level),
        });
      }
    }

    return series;
  }

  /**
   * Calculate indicator values asynchronously via Web Workers with monotonic calcVersion guard
   */
  private calculateIndicator(id: string): void {
    const config = this.indicators.get(id);
    const series = this.indicatorSeries.get(id);

    if (!config || !series) return;

    const calcVersion = ++this.calcSequence;
    this.calcVersions.set(id, calcVersion);

    if (this.ohlcData.length === 0) {
      getIndicatorSeriesKeys(id).forEach((key) => {
        this.indicatorValues.delete(key);
        this.indicatorSeries.get(key)?.setData([]);
      });
      return;
    }

    const currentOHLC = [...this.ohlcData];
    const spec = getIndicatorSpec(config.type);
    const appliedPrice = normalizeAppliedPrice(
      config.appliedPrice,
      spec?.appliedPrice ?? 'close',
    );
    const prices = extractAppliedPriceSeries(currentOHLC, appliedPrice);
    const worker = getWorkerManager();

    const isStale = () => (
      !this.indicators.has(id)
      || this.calcVersions.get(id) !== calcVersion
      || this.indicatorSeries.get(id) !== series
    );

    switch (config.type.trim().toLowerCase()) {
      case 'ma':
      case 'sma': {
        const period = Number(config.parameters.period) || 20;
        worker.calculateSMA(prices, period, (smaValues) => {
          if (isStale()) return;
          const data = smaValues
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value,
            }))
            .filter((d) => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'ema': {
        const period = Number(config.parameters.period) || 12;
        worker.calculateEMA(prices, period, (emaValues) => {
          if (isStale()) return;
          const data = emaValues
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value,
            }))
            .filter((d) => d.time !== undefined && !isNaN(d.value));
          this.cacheIndicatorValues(id, data);
          series.setData(data);
        });
        break;
      }

      case 'rsi': {
        const period = Number(config.parameters.period) || 14;
        worker.calculateRSI(prices, period, (rsiValues) => {
          if (isStale()) return;
          const data = rsiValues
            .map((value, index) => ({
              time: currentOHLC[index]?.time,
              value,
            }))
            .filter((d) => d.time !== undefined && !isNaN(d.value));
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
          if (isStale()) return;

          const macdSeries = this.indicatorSeries.get(id);
          const signalSeries = this.indicatorSeries.get(`${id}_signal`);
          const histogramSeries = this.indicatorSeries.get(`${id}_histogram`);

          if (macdSeries) {
            const macdData = res.macd
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
              }))
              .filter((d) => d.time !== undefined && Number.isFinite(d.value));
            this.cacheIndicatorValues(id, macdData);
            macdSeries.setData(macdData);
          }

          if (signalSeries) {
            const signalData = res.signal
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
              }))
              .filter((d) => d.time !== undefined && Number.isFinite(d.value));
            this.cacheIndicatorValues(`${id}_signal`, signalData);
            signalSeries.setData(signalData);
          }

          if (histogramSeries) {
            const histogramData = res.histogram
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
                color: value >= 0 ? DEFAULT_MACD_HISTOGRAM_UP_COLOR : DEFAULT_MACD_HISTOGRAM_DOWN_COLOR,
              }))
              .filter((d) => d.time !== undefined && Number.isFinite(d.value));
            this.cacheIndicatorValues(`${id}_histogram`, histogramData);
            histogramSeries.setData(histogramData);
          }
        });
        break;
      }

      case 'bollinger':
      case 'bb': {
        const period = Number(config.parameters.period) || 20;
        const stdDev = Number(config.parameters.stdDev ?? config.parameters.deviation) || 2;
        worker.calculateBollinger(prices, period, stdDev, (res) => {
          if (isStale()) return;

          const middleSeries = this.indicatorSeries.get(id);
          const upperSeries = this.indicatorSeries.get(`${id}_upper`);
          const lowerSeries = this.indicatorSeries.get(`${id}_lower`);

          if (middleSeries) {
            const middleData = res.middle
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
              }))
              .filter((d) => d.time !== undefined && !isNaN(d.value));
            this.cacheIndicatorValues(id, middleData);
            middleSeries.setData(middleData);
          }
          if (upperSeries) {
            const upperData = res.upper
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
              }))
              .filter((d) => d.time !== undefined && !isNaN(d.value));
            this.cacheIndicatorValues(`${id}_upper`, upperData);
            upperSeries.setData(upperData);
          }
          if (lowerSeries) {
            const lowerData = res.lower
              .map((value, index) => ({
                time: currentOHLC[index]?.time,
                value,
              }))
              .filter((d) => d.time !== undefined && !isNaN(d.value));
            this.cacheIndicatorValues(`${id}_lower`, lowerData);
            lowerSeries.setData(lowerData);
          }
        });
        break;
      }

      case 'volume': {
        const volumeData = currentOHLC
          .map((bar) => ({
            time: bar.time,
            value: typeof bar.volume === 'number' && Number.isFinite(bar.volume) ? bar.volume : 0,
          }))
          .filter((d) => d.time !== undefined);
        this.cacheIndicatorValues(id, volumeData);
        series.setData(volumeData);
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
   * Check if indicator needs a separate pane/scale
   */
  private needsSeparateScale(typeOrConfig: string | IndicatorConfig): boolean {
    if (typeof typeOrConfig !== 'string') {
      if (typeOrConfig.window === 'separate') return true;
      if (typeOrConfig.window === 'overlay') return false;
      return this.needsSeparateScale(typeOrConfig.type);
    }
    const spec = getIndicatorSpec(typeOrConfig);
    if (spec) return spec.defaultWindow === 'separate';
    return LEGACY_SEPARATE_SCALE_TYPES.has(typeOrConfig.trim().toLowerCase());
  }

  /**
   * Get default color for indicator type
   */
  private getDefaultColor(type: string): string {
    const spec = getIndicatorSpec(type);
    if (spec) return spec.color;

    const colors: Record<string, string> = {
      ma: '#2196F3',
      ema: '#9C27B0',
      sma: '#2196F3',
      rsi: '#FF9800',
      macd: '#4CAF50',
      bb: '#E91E63',
      bollinger: '#E91E63',
      volume: '#26A69A',
      stochastic: '#00BCD4',
      cci: '#FFEB3B',
      momentum: '#8BC34A',
    };

    return colors[type.trim().toLowerCase()] || '#2196F3';
  }

  /**
   * Clear all indicators
   */
  clearAll(): void {
    const ids = Array.from(this.indicators.keys());
    for (const id of ids) {
      this.removeIndicatorInternal(id, false);
    }
    if (ids.length > 0) {
      this.notifyListeners();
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
   * Load indicators configuration (deduplicating duplicate IDs cleanly)
   */
  loadFromStorage(symbol: string): void {
    try {
      const key = `chart-indicators-${symbol}`;
      const data = localStorage.getItem(key);

      if (data) {
        const parsed: unknown = JSON.parse(data);
        if (!Array.isArray(parsed)) return;

        const dedupedById = new Map<string, IndicatorConfig>();
        for (const item of parsed) {
          if (isRecord(item) && isNonEmptyString(item.id) && isNonEmptyString(item.type)) {
            dedupedById.set(item.id, item as unknown as IndicatorConfig);
          }
        }

        dedupedById.forEach((config) => {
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
