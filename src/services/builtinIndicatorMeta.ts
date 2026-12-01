/* Copyright (c) 2026 Orrnn */

import type { IndicatorPlotStyleOverride } from '../features/orrnn-editor/IndicatorInputsDialog';
import type {
  Rx5Manifest,
  Rx5ManifestInput,
  Rx5PlotSchema,
  Rx5VisualSchema,
} from '../features/orrnn-editor/orrnnTypes';

export type CanonicalBuiltInIndicatorType = 'ma' | 'ema' | 'bb' | 'rsi' | 'macd';

export interface BuiltInIndicatorSpec {
  canonicalType: CanonicalBuiltInIndicatorType;
  title: string;
  overlay: boolean;
  defaultColorToken: string;
  inputs: Rx5ManifestInput[];
  plots: Rx5PlotSchema[];
  hlines?: Array<{
    id: string;
    price: number;
    title: string;
    color: string;
    line_style?: 'solid' | 'dashed' | 'dotted';
    line_width?: number;
  }>;
}

const BUILTIN_SPECS: Readonly<Record<CanonicalBuiltInIndicatorType, BuiltInIndicatorSpec>> = {
  ma: {
    canonicalType: 'ma',
    title: 'Moving Average',
    overlay: true,
    defaultColorToken: 'token:tv_blue',
    inputs: [
      {
        id: 'type',
        title: 'Method',
        type: 'enum',
        defval: 'SMA',
        options: ['SMA', 'EMA', 'SMMA', 'LWMA'],
        optimizable: true,
      },
      {
        id: 'period',
        title: 'Period',
        type: 'int',
        defval: 20,
        min: 1,
        max: 500,
        step: 1,
        optimizable: true,
      },
      {
        id: 'source',
        title: 'Source',
        type: 'source',
        defval: 'close',
        tooltip: 'Price input applied to the moving average calculation',
      },
      {
        id: 'shift',
        title: 'Shift',
        type: 'int',
        defval: 0,
        min: -200,
        max: 200,
        step: 1,
        unit: 'bars',
        tooltip: 'Horizontal bar offset forward (+) or backward (-)',
      },
    ],
    plots: [
      {
        id: 'plot_0',
        title: 'Moving Average',
        style: 'line',
        color: 'token:tv_blue',
        line_width: 2,
        pane: 0,
      },
    ],
  },
  ema: {
    canonicalType: 'ema',
    title: 'Exponential MA',
    overlay: true,
    defaultColorToken: 'token:tv_purple',
    inputs: [
      {
        id: 'period',
        title: 'Period',
        type: 'int',
        defval: 12,
        min: 1,
        max: 500,
        step: 1,
        optimizable: true,
      },
      {
        id: 'source',
        title: 'Source',
        type: 'source',
        defval: 'close',
        tooltip: 'Price input applied to the EMA calculation',
      },
      {
        id: 'shift',
        title: 'Shift',
        type: 'int',
        defval: 0,
        min: -200,
        max: 200,
        step: 1,
        unit: 'bars',
        tooltip: 'Horizontal bar offset forward (+) or backward (-)',
      },
    ],
    plots: [
      {
        id: 'plot_0',
        title: 'Exponential MA',
        style: 'line',
        color: 'token:tv_purple',
        line_width: 2,
        pane: 0,
      },
    ],
  },
  bb: {
    canonicalType: 'bb',
    title: 'Bollinger Bands',
    overlay: true,
    defaultColorToken: 'token:tv_red',
    inputs: [
      {
        id: 'period',
        title: 'Period',
        type: 'int',
        defval: 20,
        min: 1,
        max: 500,
        step: 1,
        optimizable: true,
      },
      {
        id: 'stdDev',
        title: 'Deviation',
        type: 'float',
        defval: 2,
        min: 0.1,
        max: 10,
        step: 0.1,
        optimizable: true,
      },
      {
        id: 'source',
        title: 'Source',
        type: 'source',
        defval: 'close',
        tooltip: 'Price input applied to the middle band and standard deviation',
      },
      {
        id: 'shift',
        title: 'Shift',
        type: 'int',
        defval: 0,
        min: -200,
        max: 200,
        step: 1,
        unit: 'bars',
        tooltip: 'Horizontal bar offset forward (+) or backward (-)',
      },
    ],
    plots: [
      {
        id: 'plot_0',
        title: 'Middle Band',
        style: 'line',
        color: 'token:tv_red',
        line_width: 2,
        pane: 0,
      },
      {
        id: 'upper',
        title: 'Upper Band',
        style: 'line',
        color: 'token:tv_red',
        line_width: 1,
        pane: 0,
      },
      {
        id: 'lower',
        title: 'Lower Band',
        style: 'line',
        color: 'token:tv_red',
        line_width: 1,
        pane: 0,
      },
    ],
  },
  rsi: {
    canonicalType: 'rsi',
    title: 'RSI',
    overlay: false,
    defaultColorToken: 'token:tv_orange',
    inputs: [
      {
        id: 'period',
        title: 'Period',
        type: 'int',
        defval: 14,
        min: 1,
        max: 500,
        step: 1,
        optimizable: true,
      },
      {
        id: 'source',
        title: 'Source',
        type: 'source',
        defval: 'close',
        tooltip: 'Price input applied to the RSI calculation',
      },
      {
        id: 'overbought',
        title: 'Overbought',
        type: 'float',
        defval: 70,
        min: 50,
        max: 100,
        step: 1,
        group: 'Levels',
      },
      {
        id: 'oversold',
        title: 'Oversold',
        type: 'float',
        defval: 30,
        min: 0,
        max: 50,
        step: 1,
        group: 'Levels',
      },
    ],
    plots: [
      {
        id: 'plot_0',
        title: 'RSI',
        style: 'line',
        color: 'token:tv_orange',
        line_width: 2,
        pane: 1,
      },
    ],
    hlines: [
      {
        id: 'hline_overbought',
        price: 70,
        title: 'Overbought Level',
        color: 'token:tv_red',
        line_style: 'dashed',
        line_width: 1,
      },
      {
        id: 'hline_oversold',
        price: 30,
        title: 'Oversold Level',
        color: 'token:tv_green',
        line_style: 'dashed',
        line_width: 1,
      },
    ],
  },
  macd: {
    canonicalType: 'macd',
    title: 'MACD',
    overlay: false,
    defaultColorToken: 'token:tv_green',
    inputs: [
      {
        id: 'fast',
        title: 'Fast Length',
        type: 'int',
        defval: 12,
        min: 1,
        max: 500,
        step: 1,
        optimizable: true,
      },
      {
        id: 'slow',
        title: 'Slow Length',
        type: 'int',
        defval: 26,
        min: 1,
        max: 500,
        step: 1,
        optimizable: true,
      },
      {
        id: 'signal',
        title: 'Signal Length',
        type: 'int',
        defval: 9,
        min: 1,
        max: 500,
        step: 1,
        optimizable: true,
      },
      {
        id: 'source',
        title: 'Source',
        type: 'source',
        defval: 'close',
        tooltip: 'Price input applied to fast and slow EMAs',
      },
    ],
    plots: [
      {
        id: 'plot_0',
        title: 'MACD Line',
        style: 'line',
        color: 'token:tv_green',
        line_width: 2,
        pane: 1,
      },
      {
        id: 'signal',
        title: 'Signal Line',
        style: 'line',
        color: 'token:tv_orange',
        line_width: 1,
        pane: 1,
      },
      {
        id: 'histogram',
        title: 'Histogram',
        style: 'histogram',
        color: 'token:tv_aqua',
        line_width: 1,
        pane: 1,
      },
    ],
  },
};

export function resolveBuiltInIndicatorSpec(
  idOrType?: string,
  name?: string,
): BuiltInIndicatorSpec | null {
  const token = (idOrType ?? '').trim().toLowerCase().split('-')[0];
  if (token === 'ma' || token === 'sma') return BUILTIN_SPECS.ma;
  if (token === 'ema') return BUILTIN_SPECS.ema;
  if (token === 'bb' || token === 'bollinger') return BUILTIN_SPECS.bb;
  if (token === 'rsi') return BUILTIN_SPECS.rsi;
  if (token === 'macd') return BUILTIN_SPECS.macd;

  const normalizedName = (name ?? '').trim().toLowerCase();
  if (normalizedName.includes('bollinger')) return BUILTIN_SPECS.bb;
  if (normalizedName.includes('exponential') || normalizedName === 'ema') return BUILTIN_SPECS.ema;
  if (normalizedName.includes('moving average') || normalizedName === 'ma' || normalizedName === 'sma') {
    return BUILTIN_SPECS.ma;
  }
  if (normalizedName.includes('relative strength') || normalizedName === 'rsi') return BUILTIN_SPECS.rsi;
  if (normalizedName.includes('macd')) return BUILTIN_SPECS.macd;
  return null;
}

export interface BuiltInDialogConfigInput {
  id?: string;
  type?: string;
  name: string;
  parameters?: Record<string, unknown>;
  color?: string;
  lineWidth?: number;
  lineStyle?: 'solid' | 'dashed' | 'dotted';
  styleOverrides?: Record<string, IndicatorPlotStyleOverride>;
  visible?: boolean;
  visibleTimeframes?: string[];
}

export interface BuiltInDialogModel {
  spec: BuiltInIndicatorSpec;
  manifest: Rx5Manifest;
  visualSchema: Rx5VisualSchema;
  initialValues: Record<string, number | boolean | string>;
  initialStyleOverrides: Record<string, IndicatorPlotStyleOverride>;
  initialVisible: boolean;
  initialVisibleTimeframes?: string[];
}

function normalizeBuiltInInitialValues(
  spec: BuiltInIndicatorSpec,
  parameters?: Record<string, unknown>,
): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  for (const inp of spec.inputs) {
    out[inp.id] = inp.defval;
  }
  if (!parameters) return out;

  for (const inp of spec.inputs) {
    let raw: unknown = parameters[inp.id];
    if (raw === undefined && inp.id === 'stdDev') {
      raw = parameters.deviation;
    }
    if (typeof raw === 'number' || typeof raw === 'boolean' || typeof raw === 'string') {
      if (inp.type === 'int' || inp.type === 'float') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          out[inp.id] = inp.type === 'int' ? Math.round(parsed) : parsed;
        }
      } else {
        out[inp.id] = String(raw);
      }
    }
  }
  return out;
}

function resolveInitialStyleOverrides(
  spec: BuiltInIndicatorSpec,
  config: BuiltInDialogConfigInput,
): Record<string, IndicatorPlotStyleOverride> {
  const out: Record<string, IndicatorPlotStyleOverride> = {};
  for (const plot of spec.plots) {
    const baseColor = plot.color ?? spec.defaultColorToken;
    out[plot.id] = {
      color: baseColor,
      lineWidth: plot.line_width ?? 2,
      visible: true,
      lineStyle: 'solid',
    };
  }
  for (const hline of spec.hlines ?? []) {
    out[hline.id] = {
      color: hline.color ?? 'token:primary',
      lineWidth: hline.line_width ?? 1,
      visible: true,
      lineStyle: hline.line_style ?? 'dashed',
    };
  }

  if (config.color && config.color.startsWith('token:')) {
    out.plot_0 = {
      ...out.plot_0,
      color: config.color,
    };
  }
  if (typeof config.lineWidth === 'number') {
    out.plot_0 = { ...out.plot_0, lineWidth: config.lineWidth };
  }
  if (config.lineStyle) {
    out.plot_0 = { ...out.plot_0, lineStyle: config.lineStyle };
  }

  if (spec.canonicalType === 'bb' && config.parameters) {
    const upperColor = config.parameters.upperColor;
    if (typeof upperColor === 'string' && upperColor.startsWith('token:')) {
      out.upper = { ...out.upper, color: upperColor };
    }
    const lowerColor = config.parameters.lowerColor;
    if (typeof lowerColor === 'string' && lowerColor.startsWith('token:')) {
      out.lower = { ...out.lower, color: lowerColor };
    }
  }

  if (config.styleOverrides) {
    for (const [plotId, ov] of Object.entries(config.styleOverrides)) {
      if (!ov || typeof ov !== 'object') continue;
      out[plotId] = {
        color: ov.color ?? out[plotId]?.color ?? spec.defaultColorToken,
        lineWidth: ov.lineWidth ?? out[plotId]?.lineWidth ?? 2,
        visible: ov.visible !== false,
        lineStyle: ov.lineStyle ?? out[plotId]?.lineStyle ?? 'solid',
      };
    }
  }

  return out;
}

export function buildBuiltInIndicatorDialogModel(
  config: BuiltInDialogConfigInput,
): BuiltInDialogModel | null {
  const spec = resolveBuiltInIndicatorSpec(config.type ?? config.id, config.name);
  if (!spec) return null;

  const manifest: Rx5Manifest = {
    id: `builtin-${spec.canonicalType}`,
    title: config.name || spec.title,
    version: '1.0.0',
    author_id: 'orrnn-builtin',
    engine_kind: 'orrnn-vm-v1',
    mode: 'indicator',
    overlay: spec.overlay,
    separate_pane: !spec.overlay,
    inputs: spec.inputs,
    required_symbols: [],
    required_tfs: [],
    max_bars_back: 0,
    permissions: {
      place_orders: false,
      modify_orders: false,
      simulated_orders: false,
      read_account: false,
      request_history: false,
      emit_alerts: false,
      gpu_compute: false,
    },
    gas_limit_per_bar: 0,
    max_heap_bytes: 0,
  };

  const visualSchema: Rx5VisualSchema = {
    plots: spec.plots,
    hlines: spec.hlines ?? [],
    drawings: [],
    alerts: [],
  };

  return {
    spec,
    manifest,
    visualSchema,
    initialValues: normalizeBuiltInInitialValues(spec, config.parameters),
    initialStyleOverrides: resolveInitialStyleOverrides(spec, config),
    initialVisible: config.visible !== false,
    initialVisibleTimeframes: config.visibleTimeframes,
  };
}

const IGNORED_SUMMARY_PARAM_KEYS = new Set([
  'paneIndex',
  'scriptId',
  'upperColor',
  'lowerColor',
  'color',
  'lineWidth',
  'lineStyle',
  'overbought',
  'oversold',
]);

function shouldIncludeSummaryParam(key: string, val: unknown): boolean {
  if (IGNORED_SUMMARY_PARAM_KEYS.has(key)) return false;
  if (key === 'source' && String(val).trim().toLowerCase() === 'close') return false;
  if (key === 'shift' && Number(val) === 0) return false;
  return true;
}

export function formatIndicatorLegendLabel(
  name: string,
  parameters?: Record<string, unknown>,
  manifestInputs?: readonly Rx5ManifestInput[],
): string {
  const parts: string[] = [];
  if (manifestInputs && manifestInputs.length > 0 && parameters) {
    for (const inp of manifestInputs) {
      if (parts.length >= 3) break;
      const val = Object.prototype.hasOwnProperty.call(parameters, inp.id)
        ? parameters[inp.id]
        : inp.defval;
      if (!shouldIncludeSummaryParam(inp.id, val)) continue;
      if (typeof val === 'number' || typeof val === 'string') {
        const text = String(val).trim();
        if (text) parts.push(text);
      }
    }
  } else if (parameters) {
    for (const [key, val] of Object.entries(parameters)) {
      if (!shouldIncludeSummaryParam(key, val)) continue;
      if (parts.length >= 3) break;
      if (typeof val === 'number' || typeof val === 'string') {
        const text = String(val).trim();
        if (text) parts.push(text);
      }
    }
  }

  return parts.length > 0 ? `${name} (${parts.join(', ')})` : name;
}
