import { LineStyle } from 'lightweight-charts';

export type IndicatorWindowMode = 'overlay' | 'separate';

export type AppliedPrice =
  | 'close'
  | 'open'
  | 'high'
  | 'low'
  | 'hl2'
  | 'hlc3'
  | 'ohlc4';

export type IndicatorLineStyle =
  | 'solid'
  | 'dotted'
  | 'dashed'
  | 'large-dashed'
  | 'sparse-dotted';

export type IndicatorLineWidth = 1 | 2 | 3 | 4;

export type CanonicalIndicatorType =
  | 'sma'
  | 'ema'
  | 'bb'
  | 'rsi'
  | 'macd'
  | 'volume';

export interface IndicatorParameterSpec {
  key: string;
  label: string;
  type: 'integer' | 'number';
  defaultValue: number;
  min: number;
  max: number;
  step: number;
}

export interface IndicatorSpec {
  type: CanonicalIndicatorType;
  aliases: readonly string[];
  name: string;
  shortName: string;
  category: 'Trend' | 'Oscillators' | 'Volume';
  defaultWindow: IndicatorWindowMode;
  supportsAppliedPrice: boolean;
  appliedPrice: AppliedPrice;
  color: string;
  upperColor?: string;
  lowerColor?: string;
  lineWidth: IndicatorLineWidth;
  lineStyle: IndicatorLineStyle;
  defaultParameters: Record<string, unknown>;
  parameters: readonly IndicatorParameterSpec[];
}

export interface IndicatorConfig {
  id: string;
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  visible: boolean;
  color?: string;
  lineWidth?: IndicatorLineWidth;
  lineStyle?: IndicatorLineStyle;
  appliedPrice?: AppliedPrice;
  upperColor?: string;
  lowerColor?: string;
  window?: IndicatorWindowMode;
}

export interface AppliedPriceBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

export const APPLIED_PRICE_OPTIONS: ReadonlyArray<{ value: AppliedPrice; label: string }> = [
  { value: 'close', label: 'Close' },
  { value: 'open', label: 'Open' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
  { value: 'hl2', label: 'Median Price (HL/2)' },
  { value: 'hlc3', label: 'Typical Price (HLC/3)' },
  { value: 'ohlc4', label: 'Weighted Close (HLCC/4)' },
];

export const LINE_WIDTH_OPTIONS: readonly IndicatorLineWidth[] = [1, 2, 3, 4];

export const LINE_STYLE_OPTIONS: ReadonlyArray<{ value: IndicatorLineStyle; label: string }> = [
  { value: 'solid', label: 'Solid' },
  { value: 'dotted', label: 'Dotted' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'large-dashed', label: 'Large Dashed' },
  { value: 'sparse-dotted', label: 'Sparse Dotted' },
];

export const INDICATOR_SPECS: Readonly<Record<CanonicalIndicatorType, IndicatorSpec>> = {
  sma: {
    type: 'sma',
    aliases: ['sma', 'ma'],
    name: 'Moving Average',
    shortName: 'MA',
    category: 'Trend',
    defaultWindow: 'overlay',
    supportsAppliedPrice: true,
    appliedPrice: 'close',
    color: '#2196F3',
    lineWidth: 2,
    lineStyle: 'solid',
    defaultParameters: { period: 20 },
    parameters: [
      {
        key: 'period',
        label: 'Period',
        type: 'integer',
        defaultValue: 20,
        min: 1,
        max: 500,
        step: 1,
      },
    ],
  },
  ema: {
    type: 'ema',
    aliases: ['ema'],
    name: 'Exponential MA',
    shortName: 'EMA',
    category: 'Trend',
    defaultWindow: 'overlay',
    supportsAppliedPrice: true,
    appliedPrice: 'close',
    color: '#9C27B0',
    lineWidth: 2,
    lineStyle: 'solid',
    defaultParameters: { period: 12 },
    parameters: [
      {
        key: 'period',
        label: 'Period',
        type: 'integer',
        defaultValue: 12,
        min: 1,
        max: 500,
        step: 1,
      },
    ],
  },
  bb: {
    type: 'bb',
    aliases: ['bb', 'bollinger'],
    name: 'Bollinger Bands',
    shortName: 'BB',
    category: 'Trend',
    defaultWindow: 'overlay',
    supportsAppliedPrice: true,
    appliedPrice: 'close',
    color: '#E91E63',
    upperColor: '#E91E63',
    lowerColor: '#E91E63',
    lineWidth: 2,
    lineStyle: 'solid',
    defaultParameters: { period: 20, stdDev: 2 },
    parameters: [
      {
        key: 'period',
        label: 'Period',
        type: 'integer',
        defaultValue: 20,
        min: 1,
        max: 500,
        step: 1,
      },
      {
        key: 'stdDev',
        label: 'Deviations',
        type: 'number',
        defaultValue: 2,
        min: 0.1,
        max: 10,
        step: 0.1,
      },
    ],
  },
  rsi: {
    type: 'rsi',
    aliases: ['rsi'],
    name: 'RSI',
    shortName: 'RSI',
    category: 'Oscillators',
    defaultWindow: 'separate',
    supportsAppliedPrice: true,
    appliedPrice: 'close',
    color: '#FF9800',
    lineWidth: 2,
    lineStyle: 'solid',
    defaultParameters: { period: 14 },
    parameters: [
      {
        key: 'period',
        label: 'Period',
        type: 'integer',
        defaultValue: 14,
        min: 1,
        max: 500,
        step: 1,
      },
    ],
  },
  macd: {
    type: 'macd',
    aliases: ['macd'],
    name: 'MACD',
    shortName: 'MACD',
    category: 'Oscillators',
    defaultWindow: 'separate',
    supportsAppliedPrice: true,
    appliedPrice: 'close',
    color: '#4CAF50',
    lineWidth: 2,
    lineStyle: 'solid',
    defaultParameters: { fast: 12, slow: 26, signal: 9 },
    parameters: [
      {
        key: 'fast',
        label: 'Fast EMA',
        type: 'integer',
        defaultValue: 12,
        min: 1,
        max: 200,
        step: 1,
      },
      {
        key: 'slow',
        label: 'Slow EMA',
        type: 'integer',
        defaultValue: 26,
        min: 2,
        max: 500,
        step: 1,
      },
      {
        key: 'signal',
        label: 'Signal SMA',
        type: 'integer',
        defaultValue: 9,
        min: 1,
        max: 200,
        step: 1,
      },
    ],
  },
  volume: {
    type: 'volume',
    aliases: ['volume'],
    name: 'Volume',
    shortName: 'Vol',
    category: 'Volume',
    defaultWindow: 'separate',
    supportsAppliedPrice: false,
    appliedPrice: 'close',
    color: '#26A69A',
    lineWidth: 2,
    lineStyle: 'solid',
    defaultParameters: {},
    parameters: [],
  },
};

const ALIAS_TO_SPEC: Readonly<Record<string, IndicatorSpec>> = Object.values(INDICATOR_SPECS).reduce<
  Record<string, IndicatorSpec>
>((acc, spec) => {
  for (const alias of spec.aliases) {
    acc[alias] = spec;
  }
  return acc;
}, {});

const VALID_APPLIED_PRICES = new Set<AppliedPrice>([
  'close',
  'open',
  'high',
  'low',
  'hl2',
  'hlc3',
  'ohlc4',
]);

const STYLE_TO_LWC: Readonly<Record<IndicatorLineStyle, LineStyle>> = {
  solid: LineStyle.Solid,
  dotted: LineStyle.Dotted,
  dashed: LineStyle.Dashed,
  'large-dashed': LineStyle.LargeDashed,
  'sparse-dotted': LineStyle.SparseDotted,
};

const LWC_TO_STYLE: Readonly<Record<number, IndicatorLineStyle>> = {
  [LineStyle.Solid]: 'solid',
  [LineStyle.Dotted]: 'dotted',
  [LineStyle.Dashed]: 'dashed',
  [LineStyle.LargeDashed]: 'large-dashed',
  [LineStyle.SparseDotted]: 'sparse-dotted',
};

/** Resolve an indicator type or prefixed instance id to its canonical spec. */
export function getIndicatorSpec(typeOrId: string): IndicatorSpec | undefined {
  const normalized = typeOrId.trim().toLowerCase();
  if (!normalized) return undefined;
  const direct = ALIAS_TO_SPEC[normalized];
  if (direct) return direct;
  const prefix = normalized.split('-')[0];
  return prefix ? ALIAS_TO_SPEC[prefix] : undefined;
}

/** Normalize an applied price input to a valid AppliedPrice value. */
export function normalizeAppliedPrice(
  value: unknown,
  fallback: AppliedPrice = 'close',
): AppliedPrice {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase() as AppliedPrice;
    if (VALID_APPLIED_PRICES.has(normalized)) return normalized;
  }
  return fallback;
}

/** Normalize line width to a valid Lightweight Charts width (1..4). */
export function normalizeLineWidth(
  value: unknown,
  fallback: IndicatorLineWidth = 2,
): IndicatorLineWidth {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  const clamped = Math.min(4, Math.max(1, Math.round(numeric)));
  return clamped as IndicatorLineWidth;
}

/** Normalize a string or numeric LineStyle into a canonical IndicatorLineStyle. */
export function normalizeLineStyle(
  value: unknown,
  fallback: IndicatorLineStyle = 'solid',
): IndicatorLineStyle {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase() as IndicatorLineStyle;
    if (normalized in STYLE_TO_LWC) return normalized;
  }
  if (typeof value === 'number' && value in LWC_TO_STYLE) {
    return LWC_TO_STYLE[value] ?? fallback;
  }
  return fallback;
}

/** Convert an IndicatorLineStyle or numeric value into a Lightweight Charts LineStyle enum. */
export function toLwcLineStyle(
  value: unknown,
  fallback: IndicatorLineStyle = 'solid',
): LineStyle {
  return STYLE_TO_LWC[normalizeLineStyle(value, fallback)];
}

/** Extract a single MT5 applied-price value from an OHLC bar. */
export function extractAppliedPrice(
  bar: AppliedPriceBar,
  appliedPrice: AppliedPrice = 'close',
): number {
  switch (appliedPrice) {
    case 'open':
      return bar.open;
    case 'high':
      return bar.high;
    case 'low':
      return bar.low;
    case 'hl2':
      return (bar.high + bar.low) / 2;
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3;
    case 'ohlc4':
      return (bar.high + bar.low + 2 * bar.close) / 4;
    case 'close':
    default:
      return bar.close;
  }
}

/** Extract an applied-price series array from OHLC bars. */
export function extractAppliedPriceSeries(
  bars: ReadonlyArray<AppliedPriceBar>,
  appliedPrice: AppliedPrice = 'close',
): number[] {
  return bars.map((bar) => extractAppliedPrice(bar, appliedPrice));
}

/** Clamp indicator parameters against their spec bounds and normalize aliases (e.g. deviation -> stdDev). */
export function clampIndicatorParameters(
  typeOrId: string,
  parameters: Record<string, unknown>,
): Record<string, unknown> {
  const spec = getIndicatorSpec(typeOrId);
  const next: Record<string, unknown> = { ...parameters };

  if (spec?.type === 'bb' && next.stdDev === undefined && next.deviation !== undefined) {
    next.stdDev = next.deviation;
  }

  if (!spec) return next;

  for (const paramSpec of spec.parameters) {
    const rawValue = next[paramSpec.key];
    const parsed = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!Number.isFinite(parsed)) {
      next[paramSpec.key] = paramSpec.defaultValue;
      continue;
    }
    const clamped = Math.min(paramSpec.max, Math.max(paramSpec.min, parsed));
    next[paramSpec.key] = paramSpec.type === 'integer'
      ? Math.round(clamped)
      : Number(clamped.toFixed(4));
  }

  return next;
}

/** Build a complete default IndicatorConfig for a given indicator type with optional overrides. */
export function getDefaultIndicatorConfig(
  typeOrId: string,
  overrides: Partial<IndicatorConfig> = {},
): IndicatorConfig {
  const spec = getIndicatorSpec(typeOrId);
  const resolvedType = overrides.type ?? spec?.type ?? typeOrId.trim().toLowerCase();
  const baseParams = {
    ...(spec?.defaultParameters ?? {}),
    ...(overrides.parameters ?? {}),
  };
  const parameters = clampIndicatorParameters(resolvedType, baseParams);

  const config: IndicatorConfig = {
    id: overrides.id ?? `${resolvedType}-${Date.now()}`,
    name: overrides.name ?? spec?.name ?? resolvedType.toUpperCase(),
    type: resolvedType,
    parameters,
    visible: overrides.visible ?? true,
    color: overrides.color ?? spec?.color ?? '#2196F3',
    lineWidth: normalizeLineWidth(overrides.lineWidth, spec?.lineWidth ?? 2),
    lineStyle: normalizeLineStyle(overrides.lineStyle, spec?.lineStyle ?? 'solid'),
    appliedPrice: normalizeAppliedPrice(overrides.appliedPrice, spec?.appliedPrice ?? 'close'),
    window: overrides.window ?? spec?.defaultWindow ?? 'overlay',
  };

  if (spec?.upperColor !== undefined || overrides.upperColor !== undefined) {
    config.upperColor = overrides.upperColor ?? spec?.upperColor;
  }
  if (spec?.lowerColor !== undefined || overrides.lowerColor !== undefined) {
    config.lowerColor = overrides.lowerColor ?? spec?.lowerColor;
  }

  return config;
}
