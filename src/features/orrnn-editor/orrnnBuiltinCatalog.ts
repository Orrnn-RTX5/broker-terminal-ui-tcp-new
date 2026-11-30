/* Copyright (c) 2026 Orrnn */

import {
  COMPACT_CATALOG_CATEGORY_COUNTS,
  COMPACT_CATALOG_TUPLES,
  type BuiltinCategoryCode,
} from './orrnnBuiltinCatalogData';

export type { BuiltinCategoryCode };

export type BuiltinDataRequirement =
  | 'ohlc'
  | 'ohlcv'
  | 'mtf'
  | 'multi_asset'
  | 'tick_proxy'
  | 'blocked_exchange';

export type BuiltinIndicatorStatus =
  | 'native_ready'
  | 'planned'
  | 'blocked_exchange';

export interface BuiltinCatalogCategoryMeta {
  readonly code: BuiltinCategoryCode;
  readonly name: string;
  readonly count: number;
}

export interface BuiltinIndicatorCatalogEntry {
  readonly id: string;
  readonly scriptId: string;
  readonly name: string;
  readonly categoryCode: BuiltinCategoryCode;
  readonly category: string;
  readonly subcategory: string;
  readonly overlay: boolean;
  readonly pane: 'main' | 'subpane';
  readonly dataRequirements: BuiltinDataRequirement;
  readonly description: string;
  readonly specification: string;
  readonly author: string;
  readonly license: 'PROPRIETARY-ORRNN-CLEAN-ROOM';
  readonly batch: number;
  readonly rx5Bytes: number;
  readonly status: BuiltinIndicatorStatus;
  readonly hasNativeSource: boolean;
  readonly hasNativeRx5: boolean;
}

export const BUILTIN_CATEGORY_BY_CODE: Readonly<Record<BuiltinCategoryCode, string>> = {
  A: 'Trend & Moving Averages',
  B: 'Momentum & Oscillators',
  C: 'Volatility & Channels',
  D: 'Volume & Order Flow',
  E: 'Support, Resistance & Sessions',
  F: 'Smart Money Concepts & ICT',
  G: 'Candlestick Patterns',
  H: 'Quantitative & Statistical',
  I: 'Automatic Chart Patterns',
  J: 'Cross-Asset & Market Analysis',
  K: 'Advanced Dashboards',
  X: 'Price Transformations & Adaptive Hybrids',
};

const CATEGORY_ORDER: readonly BuiltinCategoryCode[] = [
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'X',
];

export const BUILTIN_CATALOG_CATEGORIES: readonly BuiltinCatalogCategoryMeta[] = CATEGORY_ORDER.map(
  (code) => ({
    code,
    name: BUILTIN_CATEGORY_BY_CODE[code],
    count: COMPACT_CATALOG_CATEGORY_COUNTS[code],
  }),
);

const DATA_REQ_BY_INDEX: readonly BuiltinDataRequirement[] = [
  'ohlc',
  'ohlcv',
  'mtf',
  'multi_asset',
  'tick_proxy',
  'blocked_exchange',
];

const DATA_REQ_LABELS: Readonly<Record<BuiltinDataRequirement, string>> = {
  ohlc: 'OHLC',
  ohlcv: 'OHLCV',
  mtf: 'Multi-Timeframe',
  multi_asset: 'Multi-Asset',
  tick_proxy: 'Candle Proxy',
  blocked_exchange: 'Feed Unavailable',
};

export function formatDataRequirementLabel(req: BuiltinDataRequirement): string {
  return DATA_REQ_LABELS[req];
}

function fnv1a32(input: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function getBuiltinScriptId(indicatorId: string): string {
  const key = 'orrnn-builtin:' + indicatorId.trim().toLowerCase();
  const bytes = new Uint8Array(16);
  const parts = [
    fnv1a32(key + ':0', 0x811c9dc5),
    fnv1a32(key + ':1', 0x811c9dc5 ^ 0x9e3779b9),
    fnv1a32(key + ':2', 0x811c9dc5 ^ 0x85ebca6b),
    fnv1a32(key + ':3', 0x811c9dc5 ^ 0xc2b2ae35),
  ];
  for (let i = 0; i < 4; i++) {
    const w = parts[i];
    bytes[i * 4] = (w >>> 24) & 0xff;
    bytes[i * 4 + 1] = (w >>> 16) & 0xff;
    bytes[i * 4 + 2] = (w >>> 8) & 0xff;
    bytes[i * 4 + 3] = w & 0xff;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// Lazy-loaded on-demand Batch 1 native .orrnn sources (25 verified clean-room scripts)
const BATCH_SOURCE_LOADERS: Readonly<Record<string, () => Promise<string>>> = {
  "sma": async () => `//@orrnn=1
indicator("Simple Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs", tooltip = "Price source series")
let len = input.int(20, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

let val = ta.sma(src, len)
plot(val, title = "SMA", color = color.blue, linewidth = 2)
`,
  "ema": async () => `//@orrnn=1
indicator("Exponential Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

let val = ta.ema(src, len)
plot(val, title = "EMA", color = color.orange, linewidth = 2)
`,
  "wma": async () => `//@orrnn=1
indicator("Weighted Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

let val = ta.wma(src, len)
plot(val, title = "WMA", color = color.teal, linewidth = 2)
`,
  "rma": async () => `//@orrnn=1
indicator("Wilder Running Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(14, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

let val = ta.rma(src, len)
plot(val, title = "RMA", color = color.purple, linewidth = 2)
`,
  "dema": async () => `//@orrnn=1
indicator("Double Exponential Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

let val = ta.dema(src, len)
plot(val, title = "DEMA", color = color.aqua, linewidth = 2)
`,
  "tema": async () => `//@orrnn=1
indicator("Triple Exponential Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

let val = ta.tema(src, len)
plot(val, title = "TEMA", color = color.lime, linewidth = 2)
`,
  "hma": async () => `//@orrnn=1
indicator("Hull Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(16, title = "Length", min = 2, max = 500, step = 1, group = "Inputs")

let val = ta.hma(src, len)
let rising = val >= nz(val[1], val)
let hmaColor = color.profit
if not rising {
    hmaColor = color.loss
}
plot(val, title = "HMA", color = hmaColor, linewidth = 2)
`,
  "vwma": async () => `//@orrnn=1
indicator("Volume Weighted Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

let val = ta.vwma(src, len)
plot(val, title = "VWMA", color = color.blue, linewidth = 2)
`,
  "zlema": async () => `//@orrnn=1
indicator("Zero-Lag Exponential Moving Average", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 2, max = 500, step = 1, group = "Inputs")

let lag = math.floor((len - 1) / 2)
// Copy input.source into a bar-only series before indexing so initPc does not push a pre-bar 0 into the series ring.
let srcSeries = src
let lagVal = math.nz(srcSeries[lag], src)
let adjusted = src + (src - lagVal)
let val = ta.ema(adjusted, len)
plot(val, title = "ZLEMA", color = color.aqua, linewidth = 2)
`,
  "mcginley_dynamic": async () => `//@orrnn=1
indicator("McGinley Dynamic", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(14, title = "Length", min = 1, max = 500, step = 1, group = "Inputs")

state {
    let md = na
}

if math.is_na(md) {
    md = src
} else {
    let denomBase = math.max(1e-8, md)
    let ratio = src / denomBase
    let kFactor = math.max(1e-8, len * math.pow(ratio, 4.0))
    md = md + (src - md) / kFactor
}

plot(md, title = "McGinley Dynamic", color = color.orange, linewidth = 2)
`,
  "supertrend": async () => `//@orrnn=1
indicator("Supertrend", overlay = true)

let factor = input.float(3.0, title = "Multiplier", min = 0.5, max = 10.0, step = 0.1, group = "Inputs")
let atrPeriod = input.int(10, title = "ATR Length", min = 1, max = 200, step = 1, group = "Inputs")

let [stVal, stDir] = ta.supertrend(factor, atrPeriod)
let stColor = color.profit
if stDir > 0 {
    stColor = color.loss
}
plot(stVal, title = "Supertrend", color = stColor, linewidth = 2)
let bullFlip = stDir < 0 and stDir[1] > 0
let bearFlip = stDir > 0 and stDir[1] < 0
plot_shape(bullFlip, title = "Bull Flip", shape = "arrow_up", location = "belowbar", color = color.profit, text = "ST+")
plot_shape(bearFlip, title = "Bear Flip", shape = "arrow_down", location = "abovebar", color = color.loss, text = "ST-")
`,
  "ichimoku_cloud": async () => `//@orrnn=1
indicator("Ichimoku Kinko Hyo", overlay = true)

let convLen = input.int(9, title = "Conversion Line", min = 1, max = 200, group = "Inputs")
let baseLen = input.int(26, title = "Base Line", min = 1, max = 200, group = "Inputs")
let span2Len = input.int(52, title = "Leading Span B", min = 1, max = 400, group = "Inputs")
let disp = input.int(26, title = "Displacement", min = 1, max = 100, group = "Inputs")

let [tenkan, kijun, spanA, spanB, chikou] = ta.ichimoku(convLen, baseLen, span2Len, disp)

plot(tenkan, title = "Tenkan-sen", color = color.blue, linewidth = 1)
plot(kijun, title = "Kijun-sen", color = color.red, linewidth = 1)
let pSpanA = plot(spanA, title = "Senkou Span A", color = color.green, linewidth = 1)
let pSpanB = plot(spanB, title = "Senkou Span B", color = color.loss, linewidth = 1)
plot(chikou, title = "Chikou Span", color = color.purple, linewidth = 1)

let cloudColor = color.new(color.green, 82)
if spanA < spanB {
    cloudColor = color.new(color.red, 82)
}
fill(pSpanA, pSpanB, color = cloudColor, title = "Kumo Cloud")
`,
  "parabolic_sar": async () => `//@orrnn=1
indicator("Parabolic SAR", overlay = true)

let startAf = input.float(0.02, title = "Start AF", min = 0.001, max = 0.5, step = 0.01, group = "Inputs")
let incAf = input.float(0.02, title = "Increment AF", min = 0.001, max = 0.5, step = 0.01, group = "Inputs")
let maxAf = input.float(0.20, title = "Max AF", min = 0.05, max = 1.0, step = 0.02, group = "Inputs")

let sar = ta.sar(startAf, incAf, maxAf)
let sarColor = color.profit
if sar > close {
    sarColor = color.loss
}
plot(sar, title = "PSAR", color = sarColor, style = "circles", linewidth = 2)
`,
  "rsi": async () => `//@orrnn=1
indicator("Relative Strength Index", overlay = false)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(14, title = "Length", min = 1, max = 200, step = 1, group = "Inputs")
let ob = input.float(70.0, title = "Overbought", min = 50.0, max = 95.0, step = 1.0, group = "Levels")
let os = input.float(30.0, title = "Oversold", min = 5.0, max = 50.0, step = 1.0, group = "Levels")

let rsiVal = ta.rsi(src, len)
plot(rsiVal, title = "RSI", color = color.purple, linewidth = 2)
let hOb = hline(ob, title = "Overbought", color = color.loss, linestyle = "dashed")
let hMid = hline(50.0, title = "Midline", color = color.gray, linestyle = "dotted")
let hOs = hline(os, title = "Oversold", color = color.profit, linestyle = "dashed")
fill(hOb, hOs, color = color.new(color.purple, 90), title = "RSI Band Fill")
`,
  "macd": async () => `//@orrnn=1
indicator("Moving Average Convergence Divergence", overlay = false)

let src = input.source(close, title = "Source", group = "Inputs")
let fastLen = input.int(12, title = "Fast Length", min = 1, max = 200, group = "Inputs")
let slowLen = input.int(26, title = "Slow Length", min = 2, max = 300, group = "Inputs")
let sigLen = input.int(9, title = "Signal Smoothing", min = 1, max = 100, group = "Inputs")

let [macdLine, signalLine, hist] = ta.macd(src, fastLen, slowLen, sigLen)
let histColor = color.profit
if hist < 0 {
    histColor = color.loss
}

plot(hist, title = "Histogram", color = histColor, style = "histogram", linewidth = 2)
plot(macdLine, title = "MACD", color = color.blue, linewidth = 2)
plot(signalLine, title = "Signal", color = color.orange, linewidth = 1)
hline(0.0, title = "Zero Line", color = color.gray, linestyle = "dotted")
`,
  "stochastic": async () => `//@orrnn=1
indicator("Stochastic Oscillator (%K / %D)", overlay = false)

let kLen = input.int(14, title = "%K Length", min = 1, max = 200, group = "Inputs")
let dLen = input.int(3, title = "%D Smoothing", min = 1, max = 50, group = "Inputs")

let [kVal, dVal] = ta.stoch(high, low, close, kLen, dLen)
plot(kVal, title = "%K", color = color.blue, linewidth = 2)
plot(dVal, title = "%D", color = color.orange, linewidth = 1)
let h80 = hline(80.0, title = "Upper", color = color.loss, linestyle = "dashed")
let h20 = hline(20.0, title = "Lower", color = color.profit, linestyle = "dashed")
fill(h80, h20, color = color.new(color.blue, 90), title = "Stoch Zone Fill")
`,
  "cci": async () => `//@orrnn=1
indicator("Commodity Channel Index", overlay = false)

let src = input.source(hlc3, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 300, group = "Inputs")

let cciVal = ta.cci(src, len)
plot(cciVal, title = "CCI", color = color.teal, linewidth = 2)
let hUp = hline(100.0, title = "+100", color = color.loss, linestyle = "dashed")
hline(0.0, title = "Zero", color = color.gray, linestyle = "dotted")
let hDn = hline(-100.0, title = "-100", color = color.profit, linestyle = "dashed")
fill(hUp, hDn, color = color.new(color.teal, 90), title = "CCI Neutral Band")
`,
  "williams_r": async () => `//@orrnn=1
indicator("Williams %R", overlay = false)

let len = input.int(14, title = "Length", min = 1, max = 200, group = "Inputs")

let wprVal = ta.wpr(len)
plot(wprVal, title = "%R", color = color.purple, linewidth = 2)
let h20 = hline(-20.0, title = "Overbought", color = color.loss, linestyle = "dashed")
hline(-50.0, title = "Midline", color = color.gray, linestyle = "dotted")
let h80 = hline(-80.0, title = "Oversold", color = color.profit, linestyle = "dashed")
fill(h20, h80, color = color.new(color.purple, 90), title = "WPR Band")
`,
  "roc": async () => `//@orrnn=1
indicator("Rate of Change (%)", overlay = false)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(9, title = "Length", min = 1, max = 300, group = "Inputs")

let rocVal = ta.roc(src, len)
let rocColor = color.profit
if rocVal < 0 {
    rocColor = color.loss
}
plot(rocVal, title = "ROC %", color = rocColor, linewidth = 2)
hline(0.0, title = "Zero Line", color = color.gray, linestyle = "dashed")
`,
  "bollinger_bands": async () => `//@orrnn=1
indicator("Bollinger Bands", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 500, group = "Inputs")
let mult = input.float(2.0, title = "StdDev Multiplier", min = 0.1, max = 10.0, step = 0.1, group = "Inputs")

let [mid, upper, lower] = ta.bb(src, len, mult)
plot(mid, title = "Basis", color = color.orange, linewidth = 1)
let pUpper = plot(upper, title = "Upper Band", color = color.blue, linewidth = 2)
let pLower = plot(lower, title = "Lower Band", color = color.blue, linewidth = 2)
fill(pUpper, pLower, color = color.new(color.blue, 88), title = "BB Channel Fill")
`,
  "atr": async () => `//@orrnn=1
indicator("Average True Range", overlay = false)

let len = input.int(14, title = "ATR Length", min = 1, max = 200, group = "Inputs")

let atrVal = ta.atr(len)
plot(atrVal, title = "ATR", color = color.loss, linewidth = 2)
`,
  "keltner_channels": async () => `//@orrnn=1
indicator("Keltner Channels", overlay = true)

let src = input.source(close, title = "Source", group = "Inputs")
let len = input.int(20, title = "Length", min = 1, max = 500, group = "Inputs")
let mult = input.float(1.5, title = "ATR Multiplier", min = 0.1, max = 10.0, step = 0.1, group = "Inputs")
let useTr = input.bool(true, title = "Use True Range", group = "Inputs")

let [mid, upper, lower] = ta.kc(src, len, mult, useTr)
plot(mid, title = "EMA Basis", color = color.blue, linewidth = 1)
let pUpper = plot(upper, title = "Upper KC", color = color.teal, linewidth = 2)
let pLower = plot(lower, title = "Lower KC", color = color.teal, linewidth = 2)
fill(pUpper, pLower, color = color.new(color.teal, 88), title = "KC Channel Fill")
`,
  "donchian_channels": async () => `//@orrnn=1
indicator("Donchian Channels", overlay = true)

let len = input.int(20, title = "Length", min = 1, max = 500, group = "Inputs")

let [mid, upper, lower] = ta.dc(len)
plot(mid, title = "Midpoint", color = color.orange, linewidth = 1)
let pUpper = plot(upper, title = "Upper DC", color = color.aqua, linewidth = 2)
let pLower = plot(lower, title = "Lower DC", color = color.aqua, linewidth = 2)
fill(pUpper, pLower, color = color.new(color.aqua, 88), title = "DC Channel Fill")
`,
  "obv": async () => `//@orrnn=1
indicator("On-Balance Volume", overlay = false)

let obvVal = ta.obv()
plot(obvVal, title = "OBV", color = color.blue, linewidth = 2)
`,
  "mfi": async () => `//@orrnn=1
indicator("Money Flow Index", overlay = false)

let src = input.source(hlc3, title = "Source", group = "Inputs")
let len = input.int(14, title = "Length", min = 1, max = 200, group = "Inputs")

let mfiVal = ta.mfi(src, len)
plot(mfiVal, title = "MFI", color = color.teal, linewidth = 2)
let h80 = hline(80.0, title = "Overbought", color = color.loss, linestyle = "dashed")
hline(50.0, title = "Midline", color = color.gray, linestyle = "dotted")
let h20 = hline(20.0, title = "Oversold", color = color.profit, linestyle = "dashed")
fill(h80, h20, color = color.new(color.teal, 90), title = "MFI Neutral Zone")
`,
};

const loadedSourceCache = new Map<string, string>();
const loadedRx5Cache = new Map<string, Uint8Array>();

export function hasBuiltinInlineSource(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(BATCH_SOURCE_LOADERS, id);
}

export async function loadBuiltinIndicatorSource(id: string): Promise<string | null> {
  const cached = loadedSourceCache.get(id);
  if (cached !== undefined) return cached;
  const loader = BATCH_SOURCE_LOADERS[id];
  if (!loader) return null;
  const src = await loader();
  loadedSourceCache.set(id, src);
  return src;
}

function buildCatalogDescription(
  subcategory: string,
  overlay: boolean,
  specification: string,
): string {
  const placement = overlay ? 'Chart overlay' : 'Separate sub-pane';
  return `${subcategory} · ${placement} · ${specification}`;
}

export const BUILTIN_INDICATOR_CATALOG: readonly BuiltinIndicatorCatalogEntry[] = COMPACT_CATALOG_TUPLES.map(
  ([id, name, categoryCode, subcategory, overlayInt, dataReqIdx, specification, batch, rx5Bytes]) => {
    const overlay = overlayInt === 1;
    const dataRequirements = DATA_REQ_BY_INDEX[dataReqIdx];
    const hasNativeRx5 = dataRequirements !== 'blocked_exchange' && rx5Bytes > 0;
    const hasNativeSource = hasNativeRx5 || hasBuiltinInlineSource(id);
    const status: BuiltinIndicatorStatus =
      dataRequirements === 'blocked_exchange'
        ? 'blocked_exchange'
        : hasNativeSource
          ? 'native_ready'
          : 'planned';

    return {
      id,
      scriptId: getBuiltinScriptId(id),
      name,
      categoryCode,
      category: BUILTIN_CATEGORY_BY_CODE[categoryCode],
      subcategory,
      overlay,
      pane: overlay ? 'main' : 'subpane',
      dataRequirements,
      description: buildCatalogDescription(subcategory, overlay, specification),
      specification,
      author: 'Orrnn Built-in',
      license: 'PROPRIETARY-ORRNN-CLEAN-ROOM',
      batch,
      rx5Bytes,
      status,
      hasNativeSource,
      hasNativeRx5,
    };
  },
);

export const BUILTIN_CATALOG_BY_ID: ReadonlyMap<string, BuiltinIndicatorCatalogEntry> = new Map(
  BUILTIN_INDICATOR_CATALOG.map((entry) => [entry.id, entry]),
);

export function hasBuiltinNativeSource(id: string): boolean {
  const entry = BUILTIN_CATALOG_BY_ID.get(id);
  return Boolean(entry && entry.hasNativeSource);
}

export async function loadBuiltinRx5Bytes(id: string): Promise<Uint8Array | null> {
  const entry = BUILTIN_CATALOG_BY_ID.get(id);
  if (!entry || entry.status === 'blocked_exchange' || !entry.hasNativeRx5) {
    return null;
  }
  const cached = loadedRx5Cache.get(id);
  if (cached !== undefined) return cached;
  if (typeof fetch !== 'function') return null;

  try {
    const relUrl = `orrnn-indicators/${encodeURIComponent(id)}.rx5`;
    const baseHref =
      typeof window !== 'undefined' && typeof window.location?.href === 'string'
        ? window.location.href
        : undefined;
    const reqUrl =
      baseHref && /^https?:/i.test(baseHref)
        ? new URL(relUrl, baseHref).toString()
        : `/${relUrl}`;
    const res = await fetch(reqUrl);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    // Reject SPA HTML fallbacks returning 200 OK by checking RX5\0 header magic
    if (
      buf.byteLength < 64 ||
      buf[0] !== 0x52 ||
      buf[1] !== 0x58 ||
      buf[2] !== 0x35 ||
      buf[3] !== 0x00
    ) {
      return null;
    }
    loadedRx5Cache.set(id, buf);
    return buf;
  } catch {
    return null;
  }
}

export function getBuiltinCatalogStats(): {
  total: number;
  nativeReady: number;
  blockedExchange: number;
  planned: number;
  byCategory: Record<BuiltinCategoryCode, number>;
} {
  const byCategory: Record<BuiltinCategoryCode, number> = {
    A: 0,
    B: 0,
    C: 0,
    D: 0,
    E: 0,
    F: 0,
    G: 0,
    H: 0,
    I: 0,
    J: 0,
    K: 0,
    X: 0,
  };
  let nativeReady = 0;
  let blockedExchange = 0;
  let planned = 0;

  for (const item of BUILTIN_INDICATOR_CATALOG) {
    byCategory[item.categoryCode] += 1;
    if (item.status === 'native_ready') nativeReady += 1;
    else if (item.status === 'blocked_exchange') blockedExchange += 1;
    else planned += 1;
  }

  return {
    total: BUILTIN_INDICATOR_CATALOG.length,
    nativeReady,
    blockedExchange,
    planned,
    byCategory,
  };
}

export function searchBuiltinCatalog(
  query: string,
  categoryCode?: BuiltinCategoryCode | null,
): BuiltinIndicatorCatalogEntry[] {
  const norm = query.trim().toLowerCase();
  return BUILTIN_INDICATOR_CATALOG.filter((item) => {
    if (categoryCode && item.categoryCode !== categoryCode) return false;
    if (!norm) return true;
    return (
      item.name.toLowerCase().includes(norm) ||
      item.id.toLowerCase().includes(norm) ||
      item.subcategory.toLowerCase().includes(norm) ||
      item.category.toLowerCase().includes(norm) ||
      item.specification.toLowerCase().includes(norm)
    );
  });
}
