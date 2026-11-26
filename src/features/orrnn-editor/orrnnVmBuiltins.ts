/* Copyright (c) 2026 Orrnn */

import {
  HeapLimitError,
  MAX_ALERTS,
  MAX_BOXES,
  MAX_LABELS,
  MAX_LINES,
  MAX_MARKERS,
  MAX_POLYLINES,
  MAX_TA_RING_LEN,
  MAX_TABLES,
  PermissionDeniedError,
  SignatureVerificationError,
  type AlertOutput,
  type BarColorOutput,
  type BarColorPointOutput,
  type BarInput,
  type BgColorOutput,
  type BgColorPointOutput,
  type BoxOutput,
  type FillOutput,
  type HLineOutput,
  type LabelOutput,
  type LineOutput,
  type MarkerOutput,
  type OrderIntentAction,
  type OrderIntentOutput,
  type PlotSeriesOutput,
  type PolylineOutput,
  type PolylinePointOutput,
  type Rx5PlotStyle,
  type TableOutput,
} from './orrnnTypes';

export interface VmArray {
  elemType: string;
  items: unknown[];
}

export interface VmMatrix {
  rows: number;
  cols: number;
  data: number[];
}

// ── Builtin Dispatch IDs ─────────────────────────────────────────────────────

export const BuiltinId = {
  UNKNOWN: 0,
  BLOCKED_TRADE: 1,
  TRADE_CALL: 2,
  LOG_NOP: 3,

  // Technical Analysis (17 existing)
  TA_SMA: 10,
  TA_EMA: 11,
  TA_RMA: 12,
  TA_WMA: 13,
  TA_RSI: 14,
  TA_TR: 15,
  TA_ATR: 16,
  TA_STDEV: 17,
  TA_MACD: 18,
  TA_BB: 19,
  TA_STOCH: 20,
  TA_HIGHEST: 21,
  TA_LOWEST: 22,
  TA_CROSSOVER: 23,
  TA_CROSSUNDER: 24,
  TA_CROSS: 25,
  TA_VWAP: 26,

  // Technical Analysis (37 new = 54 total)
  TA_PIVOTHIGH: 27,
  TA_PIVOTLOW: 28,
  TA_SUPERTREND: 29,
  TA_DMI: 30,
  TA_ADX: 31,
  TA_SAR: 32,
  TA_ICHIMOKU: 33,
  TA_CCI: 34,
  TA_WPR: 35,
  TA_MFI: 36,
  TA_OBV: 37,
  TA_ROC: 38,
  TA_MOM: 39,
  TA_HMA: 40,
  TA_DEMA: 41,
  TA_TEMA: 42,
  TA_VWMA: 43,
  TA_KC: 44,
  TA_DC: 45,
  TA_CHANGE: 46,
  TA_RISING: 47,
  TA_FALLING: 48,
  TA_BARSSINCE: 49,
  TA_VALUEWHEN: 50,
  TA_CUM: 51,
  TA_HIGHESTBARS: 52,
  TA_LOWESTBARS: 53,
  TA_LINREG: 54,
  TA_STOCHRSI: 55,
  TA_AO: 56,
  TA_TRIX: 57,
  TA_CMO: 58,
  TA_PPO: 59,
  TA_CMF: 60,
  TA_ADL: 61,
  TA_PVT: 62,
  TA_BOP: 63,

  // Math & NaN helpers
  MATH_ABS: 70,
  MATH_MAX: 71,
  MATH_MIN: 72,
  MATH_SQRT: 73,
  MATH_POW: 74,
  MATH_LOG: 75,
  MATH_LOG10: 76,
  MATH_EXP: 77,
  MATH_ROUND: 78,
  MATH_FLOOR: 79,
  MATH_CEIL: 80,
  MATH_SIN: 81,
  MATH_COS: 82,
  MATH_TAN: 83,
  MATH_ASIN: 84,
  MATH_ACOS: 85,
  MATH_ATAN: 86,
  MATH_SIGN: 87,
  MATH_AVG: 88,
  MATH_SUM: 89,
  MATH_CLAMP: 90,
  MATH_IS_NA: 91,
  MATH_NZ: 92,
  FIXNAN: 93,

  // Strings & Colors
  STR_TOSTRING: 100,
  STR_FORMAT: 101,
  STR_LENGTH: 102,
  STR_CONTAINS: 103,
  STR_UPPER: 104,
  STR_LOWER: 105,
  STR_SPLIT: 106,
  STR_REPLACE: 107,
  COLOR_NEW: 108,
  COLOR_RGB: 109,

  // Collections: array.* (33)
  ARRAY_NEW: 120,
  ARRAY_FROM: 121,
  ARRAY_SIZE: 122,
  ARRAY_GET: 123,
  ARRAY_SET: 124,
  ARRAY_PUSH: 125,
  ARRAY_POP: 126,
  ARRAY_SHIFT: 127,
  ARRAY_UNSHIFT: 128,
  ARRAY_INSERT: 129,
  ARRAY_REMOVE: 130,
  ARRAY_RESIZE: 131,
  ARRAY_CLEAR: 132,
  ARRAY_COPY: 133,
  ARRAY_SLICE: 134,
  ARRAY_REVERSE: 135,
  ARRAY_SORT: 136,
  ARRAY_INCLUDES: 137,
  ARRAY_INDEXOF: 138,
  ARRAY_MIN: 139,
  ARRAY_MAX: 140,
  ARRAY_SUM: 141,
  ARRAY_AVG: 142,
  ARRAY_MEDIAN: 143,
  ARRAY_STDEV: 144,
  ARRAY_PERCENTILE: 145,

  // Collections: map.* (10)
  MAP_NEW: 150,
  MAP_PUT: 151,
  MAP_GET: 152,
  MAP_REMOVE: 153,
  MAP_CONTAINS: 154,
  MAP_KEYS: 155,
  MAP_VALUES: 156,
  MAP_SIZE: 157,
  MAP_CLEAR: 158,
  MAP_COPY: 159,

  // Collections: matrix.* (11)
  MATRIX_NEW: 170,
  MATRIX_ROWS: 171,
  MATRIX_COLUMNS: 172,
  MATRIX_GET: 173,
  MATRIX_SET: 174,
  MATRIX_FILL: 175,
  MATRIX_COPY: 176,
  MATRIX_TRANSPOSE: 177,
  MATRIX_MULT: 178,
  MATRIX_SUM: 179,
  MATRIX_AVG: 180,

  // Visuals & Drawings
  PLOT: 190,
  HLINE: 191,
  PLOT_SHAPE: 192,
  FILL: 193,
  BGCOLOR: 194,
  BARCOLOR: 195,
  ALERT: 196,

  DRAW_BOX: 200,
  BOX_NEW: 201,
  BOX_DELETE: 202,
  BOX_COPY: 203,
  BOX_SET_LEFT: 204,
  BOX_SET_RIGHT: 205,
  BOX_SET_TOP: 206,
  BOX_SET_BOTTOM: 207,
  BOX_SET_LEFTTOP: 208,
  BOX_SET_RIGHTBOTTOM: 209,
  BOX_SET_BGCOLOR: 210,
  BOX_SET_BORDER_COLOR: 211,
  BOX_SET_BORDER_WIDTH: 212,
  BOX_SET_BORDER_STYLE: 213,
  BOX_SET_EXTEND: 214,
  BOX_SET_TEXT: 215,
  BOX_SET_TEXT_COLOR: 216,
  BOX_GET_TOP: 217,
  BOX_GET_BOTTOM: 218,
  BOX_GET_LEFT: 219,
  BOX_GET_RIGHT: 220,

  DRAW_LINE: 230,
  LINE_NEW: 231,
  LINE_DELETE: 232,
  LINE_COPY: 233,
  LINE_SET_XY1: 234,
  LINE_SET_XY2: 235,
  LINE_SET_X1: 236,
  LINE_SET_Y1: 237,
  LINE_SET_X2: 238,
  LINE_SET_Y2: 239,
  LINE_SET_COLOR: 240,
  LINE_SET_WIDTH: 241,
  LINE_SET_STYLE: 242,
  LINE_SET_EXTEND: 243,
  LINE_GET_X1: 244,
  LINE_GET_Y1: 245,
  LINE_GET_X2: 246,
  LINE_GET_Y2: 247,

  DRAW_LABEL: 250,
  LABEL_NEW: 251,
  LABEL_DELETE: 252,
  LABEL_COPY: 253,
  LABEL_SET_XY: 254,
  LABEL_SET_X: 255,
  LABEL_SET_Y: 256,
  LABEL_SET_TEXT: 257,
  LABEL_SET_COLOR: 258,
  LABEL_SET_TEXT_COLOR: 259,
  LABEL_SET_STYLE: 260,
  LABEL_SET_SIZE: 261,
  LABEL_GET_X: 262,
  LABEL_GET_Y: 263,
  LABEL_GET_TEXT: 264,

  DRAW_TABLE: 270,
  TABLE_NEW: 271,
  TABLE_DELETE: 272,
  DRAW_TABLE_CELL: 273,

  DRAW_POLYLINE: 280,
  POLYLINE_NEW: 281,
  POLYLINE_DELETE: 282,
  CHART_POINT_NEW: 283,

  DRAW_DELETE: 290,
  DRAW_DELETE_ALL: 291,
  DRAW_COPY: 292,
} as const;

export const BUILTIN_ID_BY_NAME: Record<string, number> = {
  // Existing 17 TA
  'ta.sma': BuiltinId.TA_SMA,
  'ta.ema': BuiltinId.TA_EMA,
  'ta.rma': BuiltinId.TA_RMA,
  'ta.wma': BuiltinId.TA_WMA,
  'ta.rsi': BuiltinId.TA_RSI,
  'ta.tr': BuiltinId.TA_TR,
  'ta.atr': BuiltinId.TA_ATR,
  'ta.stdev': BuiltinId.TA_STDEV,
  'ta.macd': BuiltinId.TA_MACD,
  'ta.bb': BuiltinId.TA_BB,
  'ta.stoch': BuiltinId.TA_STOCH,
  'ta.highest': BuiltinId.TA_HIGHEST,
  'ta.lowest': BuiltinId.TA_LOWEST,
  'ta.crossover': BuiltinId.TA_CROSSOVER,
  'ta.crossunder': BuiltinId.TA_CROSSUNDER,
  'ta.cross': BuiltinId.TA_CROSS,
  'ta.vwap': BuiltinId.TA_VWAP,

  // 37 New TA (54 total)
  'ta.pivothigh': BuiltinId.TA_PIVOTHIGH,
  'ta.pivotlow': BuiltinId.TA_PIVOTLOW,
  'ta.supertrend': BuiltinId.TA_SUPERTREND,
  'ta.dmi': BuiltinId.TA_DMI,
  'ta.adx': BuiltinId.TA_ADX,
  'ta.sar': BuiltinId.TA_SAR,
  'ta.ichimoku': BuiltinId.TA_ICHIMOKU,
  'ta.cci': BuiltinId.TA_CCI,
  'ta.wpr': BuiltinId.TA_WPR,
  'ta.mfi': BuiltinId.TA_MFI,
  'ta.obv': BuiltinId.TA_OBV,
  'ta.roc': BuiltinId.TA_ROC,
  'ta.mom': BuiltinId.TA_MOM,
  'ta.hma': BuiltinId.TA_HMA,
  'ta.dema': BuiltinId.TA_DEMA,
  'ta.tema': BuiltinId.TA_TEMA,
  'ta.vwma': BuiltinId.TA_VWMA,
  'ta.kc': BuiltinId.TA_KC,
  'ta.dc': BuiltinId.TA_DC,
  'ta.change': BuiltinId.TA_CHANGE,
  'ta.rising': BuiltinId.TA_RISING,
  'ta.falling': BuiltinId.TA_FALLING,
  'ta.barssince': BuiltinId.TA_BARSSINCE,
  'ta.valuewhen': BuiltinId.TA_VALUEWHEN,
  'ta.cum': BuiltinId.TA_CUM,
  'ta.highestbars': BuiltinId.TA_HIGHESTBARS,
  'ta.lowestbars': BuiltinId.TA_LOWESTBARS,
  'ta.linreg': BuiltinId.TA_LINREG,
  'ta.stochrsi': BuiltinId.TA_STOCHRSI,
  'ta.ao': BuiltinId.TA_AO,
  'ta.trix': BuiltinId.TA_TRIX,
  'ta.cmo': BuiltinId.TA_CMO,
  'ta.ppo': BuiltinId.TA_PPO,
  'ta.cmf': BuiltinId.TA_CMF,
  'ta.adl': BuiltinId.TA_ADL,
  'ta.pvt': BuiltinId.TA_PVT,
  'ta.bop': BuiltinId.TA_BOP,

  // Math & NaN helpers
  'math.abs': BuiltinId.MATH_ABS,
  'math.max': BuiltinId.MATH_MAX,
  'math.min': BuiltinId.MATH_MIN,
  'math.sqrt': BuiltinId.MATH_SQRT,
  'math.pow': BuiltinId.MATH_POW,
  'math.log': BuiltinId.MATH_LOG,
  'math.log10': BuiltinId.MATH_LOG10,
  'math.exp': BuiltinId.MATH_EXP,
  'math.round': BuiltinId.MATH_ROUND,
  'math.floor': BuiltinId.MATH_FLOOR,
  'math.ceil': BuiltinId.MATH_CEIL,
  'math.sin': BuiltinId.MATH_SIN,
  'math.cos': BuiltinId.MATH_COS,
  'math.tan': BuiltinId.MATH_TAN,
  'math.asin': BuiltinId.MATH_ASIN,
  'math.acos': BuiltinId.MATH_ACOS,
  'math.atan': BuiltinId.MATH_ATAN,
  'math.sign': BuiltinId.MATH_SIGN,
  'math.avg': BuiltinId.MATH_AVG,
  'math.sum': BuiltinId.MATH_SUM,
  'math.clamp': BuiltinId.MATH_CLAMP,
  'math.is_na': BuiltinId.MATH_IS_NA,
  na: BuiltinId.MATH_IS_NA,
  'math.nz': BuiltinId.MATH_NZ,
  nz: BuiltinId.MATH_NZ,
  fixnan: BuiltinId.FIXNAN,

  // String & Color
  'str.tostring': BuiltinId.STR_TOSTRING,
  'str.format': BuiltinId.STR_FORMAT,
  'str.length': BuiltinId.STR_LENGTH,
  'str.contains': BuiltinId.STR_CONTAINS,
  'str.upper': BuiltinId.STR_UPPER,
  'str.lower': BuiltinId.STR_LOWER,
  'str.split': BuiltinId.STR_SPLIT,
  'str.replace': BuiltinId.STR_REPLACE,
  'color.new': BuiltinId.COLOR_NEW,
  'color.rgb': BuiltinId.COLOR_RGB,

  // Collections: array.* (33)
  'array.new': BuiltinId.ARRAY_NEW,
  'array.new_float': BuiltinId.ARRAY_NEW,
  'array.new_int': BuiltinId.ARRAY_NEW,
  'array.new_bool': BuiltinId.ARRAY_NEW,
  'array.new_string': BuiltinId.ARRAY_NEW,
  'array.new_box': BuiltinId.ARRAY_NEW,
  'array.new_line': BuiltinId.ARRAY_NEW,
  'array.new_label': BuiltinId.ARRAY_NEW,
  'array.from': BuiltinId.ARRAY_FROM,
  'array.size': BuiltinId.ARRAY_SIZE,
  'array.get': BuiltinId.ARRAY_GET,
  'array.set': BuiltinId.ARRAY_SET,
  'array.push': BuiltinId.ARRAY_PUSH,
  'array.pop': BuiltinId.ARRAY_POP,
  'array.shift': BuiltinId.ARRAY_SHIFT,
  'array.unshift': BuiltinId.ARRAY_UNSHIFT,
  'array.insert': BuiltinId.ARRAY_INSERT,
  'array.remove': BuiltinId.ARRAY_REMOVE,
  'array.resize': BuiltinId.ARRAY_RESIZE,
  'array.clear': BuiltinId.ARRAY_CLEAR,
  'array.copy': BuiltinId.ARRAY_COPY,
  'array.slice': BuiltinId.ARRAY_SLICE,
  'array.reverse': BuiltinId.ARRAY_REVERSE,
  'array.sort': BuiltinId.ARRAY_SORT,
  'array.includes': BuiltinId.ARRAY_INCLUDES,
  'array.indexof': BuiltinId.ARRAY_INDEXOF,
  'array.min': BuiltinId.ARRAY_MIN,
  'array.max': BuiltinId.ARRAY_MAX,
  'array.sum': BuiltinId.ARRAY_SUM,
  'array.avg': BuiltinId.ARRAY_AVG,
  'array.median': BuiltinId.ARRAY_MEDIAN,
  'array.stdev': BuiltinId.ARRAY_STDEV,
  'array.percentile': BuiltinId.ARRAY_PERCENTILE,

  // Collections: map.* (10)
  'map.new': BuiltinId.MAP_NEW,
  'map.put': BuiltinId.MAP_PUT,
  'map.get': BuiltinId.MAP_GET,
  'map.remove': BuiltinId.MAP_REMOVE,
  'map.contains': BuiltinId.MAP_CONTAINS,
  'map.keys': BuiltinId.MAP_KEYS,
  'map.values': BuiltinId.MAP_VALUES,
  'map.size': BuiltinId.MAP_SIZE,
  'map.clear': BuiltinId.MAP_CLEAR,
  'map.copy': BuiltinId.MAP_COPY,

  // Collections: matrix.* (11)
  'matrix.new': BuiltinId.MATRIX_NEW,
  'matrix.rows': BuiltinId.MATRIX_ROWS,
  'matrix.columns': BuiltinId.MATRIX_COLUMNS,
  'matrix.get': BuiltinId.MATRIX_GET,
  'matrix.set': BuiltinId.MATRIX_SET,
  'matrix.fill': BuiltinId.MATRIX_FILL,
  'matrix.copy': BuiltinId.MATRIX_COPY,
  'matrix.transpose': BuiltinId.MATRIX_TRANSPOSE,
  'matrix.mult': BuiltinId.MATRIX_MULT,
  'matrix.sum': BuiltinId.MATRIX_SUM,
  'matrix.avg': BuiltinId.MATRIX_AVG,

  // Visuals & Drawings
  plot: BuiltinId.PLOT,
  hline: BuiltinId.HLINE,
  plot_shape: BuiltinId.PLOT_SHAPE,
  plotshape: BuiltinId.PLOT_SHAPE,
  fill: BuiltinId.FILL,
  bgcolor: BuiltinId.BGCOLOR,
  barcolor: BuiltinId.BARCOLOR,
  alert: BuiltinId.ALERT,

  'draw.box': BuiltinId.DRAW_BOX,
  'box.new': BuiltinId.BOX_NEW,
  'box.delete': BuiltinId.BOX_DELETE,
  'box.copy': BuiltinId.BOX_COPY,
  'box.set_left': BuiltinId.BOX_SET_LEFT,
  'box.set_right': BuiltinId.BOX_SET_RIGHT,
  'box.set_top': BuiltinId.BOX_SET_TOP,
  'box.set_bottom': BuiltinId.BOX_SET_BOTTOM,
  'box.set_lefttop': BuiltinId.BOX_SET_LEFTTOP,
  'box.set_rightbottom': BuiltinId.BOX_SET_RIGHTBOTTOM,
  'box.set_bgcolor': BuiltinId.BOX_SET_BGCOLOR,
  'box.set_border_color': BuiltinId.BOX_SET_BORDER_COLOR,
  'box.set_border_width': BuiltinId.BOX_SET_BORDER_WIDTH,
  'box.set_border_style': BuiltinId.BOX_SET_BORDER_STYLE,
  'box.set_extend': BuiltinId.BOX_SET_EXTEND,
  'box.set_text': BuiltinId.BOX_SET_TEXT,
  'box.set_text_color': BuiltinId.BOX_SET_TEXT_COLOR,
  'box.get_top': BuiltinId.BOX_GET_TOP,
  'box.get_bottom': BuiltinId.BOX_GET_BOTTOM,
  'box.get_left': BuiltinId.BOX_GET_LEFT,
  'box.get_right': BuiltinId.BOX_GET_RIGHT,

  'draw.line': BuiltinId.DRAW_LINE,
  'line.new': BuiltinId.LINE_NEW,
  'line.delete': BuiltinId.LINE_DELETE,
  'line.copy': BuiltinId.LINE_COPY,
  'line.set_xy1': BuiltinId.LINE_SET_XY1,
  'line.set_xy2': BuiltinId.LINE_SET_XY2,
  'line.set_x1': BuiltinId.LINE_SET_X1,
  'line.set_y1': BuiltinId.LINE_SET_Y1,
  'line.set_x2': BuiltinId.LINE_SET_X2,
  'line.set_y2': BuiltinId.LINE_SET_Y2,
  'line.set_color': BuiltinId.LINE_SET_COLOR,
  'line.set_width': BuiltinId.LINE_SET_WIDTH,
  'line.set_style': BuiltinId.LINE_SET_STYLE,
  'line.set_extend': BuiltinId.LINE_SET_EXTEND,
  'line.get_x1': BuiltinId.LINE_GET_X1,
  'line.get_y1': BuiltinId.LINE_GET_Y1,
  'line.get_x2': BuiltinId.LINE_GET_X2,
  'line.get_y2': BuiltinId.LINE_GET_Y2,

  'draw.label': BuiltinId.DRAW_LABEL,
  'label.new': BuiltinId.LABEL_NEW,
  'label.delete': BuiltinId.LABEL_DELETE,
  'label.copy': BuiltinId.LABEL_COPY,
  'label.set_xy': BuiltinId.LABEL_SET_XY,
  'label.set_x': BuiltinId.LABEL_SET_X,
  'label.set_y': BuiltinId.LABEL_SET_Y,
  'label.set_text': BuiltinId.LABEL_SET_TEXT,
  'label.set_color': BuiltinId.LABEL_SET_COLOR,
  'label.set_textcolor': BuiltinId.LABEL_SET_TEXT_COLOR,
  'label.set_text_color': BuiltinId.LABEL_SET_TEXT_COLOR,
  'label.set_style': BuiltinId.LABEL_SET_STYLE,
  'label.set_size': BuiltinId.LABEL_SET_SIZE,
  'label.get_x': BuiltinId.LABEL_GET_X,
  'label.get_y': BuiltinId.LABEL_GET_Y,
  'label.get_text': BuiltinId.LABEL_GET_TEXT,

  'draw.table': BuiltinId.DRAW_TABLE,
  'table.new': BuiltinId.TABLE_NEW,
  'table.delete': BuiltinId.TABLE_DELETE,
  'draw.table_cell': BuiltinId.DRAW_TABLE_CELL,
  'table.cell': BuiltinId.DRAW_TABLE_CELL,

  'draw.polyline': BuiltinId.DRAW_POLYLINE,
  'polyline.new': BuiltinId.POLYLINE_NEW,
  'polyline.delete': BuiltinId.POLYLINE_DELETE,
  'chart.point.new': BuiltinId.CHART_POINT_NEW,
  'chart.point.from_time': BuiltinId.CHART_POINT_NEW,

  'draw.delete': BuiltinId.DRAW_DELETE,
  'draw.delete_all': BuiltinId.DRAW_DELETE_ALL,
  'draw.copy': BuiltinId.DRAW_COPY,

  'log.info': BuiltinId.LOG_NOP,
  'log.warn': BuiltinId.LOG_NOP,
  'log.error': BuiltinId.LOG_NOP,
};

export const TRADE_ACTION_MAP: Record<string, OrderIntentAction> = {
  'trade.buy': 'buy',
  'trade.sell': 'sell',
  'trade.buy_limit': 'buy_limit',
  'trade.sell_limit': 'sell_limit',
  'trade.buy_stop': 'buy_stop',
  'trade.sell_stop': 'sell_stop',
  'trade.modify': 'modify',
  'trade.close': 'close',
  'trade.close_all': 'close_all',
  'trade.cancel': 'cancel',
  'trade.cancel_all': 'cancel_all',
};

// ── Stateful TA Indicator Slot Storage ───────────────────────────────────────

export interface TaSlotState {
  ring?: Float64Array;
  ringHead: number;
  ringCount: number;
  sum: number;
  ema: number;
  ema2: number;
  rma: number;
  avgGain: number;
  avgLoss: number;
  prevVal: number;
  prevA: number;
  prevB: number;
  cumPV: number;
  cumVol: number;
  cumVal: number;
  seenFinite: boolean;
  barsSince: number;
  prevUpper: number;
  prevLower: number;
  prevSt: number;
  prevDir: number;
  sarVal: number;
  sarEp: number;
  sarAf: number;
  sarTrend: number;
  prevHigh: number;
  prevLow: number;
  prev2High: number;
  prev2Low: number;
  extra?: TaSlotState;
  extra2?: TaSlotState;
  extra3?: TaSlotState;
}

export class TaSlotStateClass implements TaSlotState {
  ring?: Float64Array = undefined;
  ringHead = 0;
  ringCount = 0;
  sum = 0;
  ema = Number.NaN;
  ema2 = Number.NaN;
  rma = Number.NaN;
  avgGain = Number.NaN;
  avgLoss = Number.NaN;
  prevVal = Number.NaN;
  prevA = Number.NaN;
  prevB = Number.NaN;
  cumPV = 0;
  cumVol = 0;
  cumVal = 0;
  seenFinite = false;
  barsSince = -1;
  prevUpper = Number.NaN;
  prevLower = Number.NaN;
  prevSt = Number.NaN;
  prevDir = 1;
  sarVal = Number.NaN;
  sarEp = Number.NaN;
  sarAf = Number.NaN;
  sarTrend = 0;
  prevHigh = Number.NaN;
  prevLow = Number.NaN;
  prev2High = Number.NaN;
  prev2Low = Number.NaN;
  extra?: TaSlotState = undefined;
  extra2?: TaSlotState = undefined;
  extra3?: TaSlotState = undefined;
}

export function createTaState(): TaSlotState {
  return new TaSlotStateClass();
}

export function cloneTaState(src: TaSlotState): TaSlotState {
  return {
    ring: src.ring ? src.ring.slice() : undefined,
    ringHead: src.ringHead,
    ringCount: src.ringCount,
    sum: src.sum,
    ema: src.ema,
    ema2: src.ema2,
    rma: src.rma,
    avgGain: src.avgGain,
    avgLoss: src.avgLoss,
    prevVal: src.prevVal,
    prevA: src.prevA,
    prevB: src.prevB,
    cumPV: src.cumPV,
    cumVol: src.cumVol,
    cumVal: src.cumVal,
    seenFinite: src.seenFinite,
    barsSince: src.barsSince,
    prevUpper: src.prevUpper,
    prevLower: src.prevLower,
    prevSt: src.prevSt,
    prevDir: src.prevDir,
    sarVal: src.sarVal,
    sarEp: src.sarEp,
    sarAf: src.sarAf,
    sarTrend: src.sarTrend,
    prevHigh: src.prevHigh,
    prevLow: src.prevLow,
    prev2High: src.prev2High,
    prev2Low: src.prev2Low,
    extra: src.extra ? cloneTaState(src.extra) : undefined,
    extra2: src.extra2 ? cloneTaState(src.extra2) : undefined,
    extra3: src.extra3 ? cloneTaState(src.extra3) : undefined,
  };
}

export function serializeTaState(src: TaSlotState | undefined): unknown {
  if (!src) return null;
  let ringArr: number[] | null = null;
  if (src.ring) {
    ringArr = Array.from(src.ring);
  }
  return {
    r: ringArr,
    rh: src.ringHead,
    rc: src.ringCount,
    sum: src.sum,
    ema: src.ema,
    ema2: src.ema2,
    rma: src.rma,
    ag: src.avgGain,
    al: src.avgLoss,
    pv: src.prevVal,
    pa: src.prevA,
    pb: src.prevB,
    cpv: src.cumPV,
    cv: src.cumVol,
    cval: src.cumVal,
    sf: src.seenFinite,
    bs: src.barsSince,
    pu: src.prevUpper,
    pl: src.prevLower,
    pst: src.prevSt,
    pd: src.prevDir,
    sv: src.sarVal,
    sep: src.sarEp,
    saf: src.sarAf,
    st: src.sarTrend,
    ph: src.prevHigh,
    plow: src.prevLow,
    p2h: src.prev2High,
    p2l: src.prev2Low,
    e1: serializeTaState(src.extra),
    e2: serializeTaState(src.extra2),
    e3: serializeTaState(src.extra3),
  };
}

export function deserializeTaState(raw: unknown): TaSlotState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const st = createTaState();
  if (Array.isArray(o.r) && o.r.length <= MAX_TA_RING_LEN) {
    st.ring = Float64Array.from(o.r.map((x) => Number(x)));
  }
  st.ringHead = Number(o.rh ?? 0);
  st.ringCount = Number(o.rc ?? 0);
  st.sum = Number(o.sum ?? 0);
  st.ema = Number(o.ema ?? Number.NaN);
  st.ema2 = Number(o.ema2 ?? Number.NaN);
  st.rma = Number(o.rma ?? Number.NaN);
  st.avgGain = Number(o.ag ?? Number.NaN);
  st.avgLoss = Number(o.al ?? Number.NaN);
  st.prevVal = Number(o.pv ?? Number.NaN);
  st.prevA = Number(o.pa ?? Number.NaN);
  st.prevB = Number(o.pb ?? Number.NaN);
  st.cumPV = Number(o.cpv ?? 0);
  st.cumVol = Number(o.cv ?? 0);
  st.cumVal = Number(o.cval ?? 0);
  st.seenFinite = Boolean(o.sf);
  st.barsSince = Number(o.bs ?? -1);
  st.prevUpper = Number(o.pu ?? Number.NaN);
  st.prevLower = Number(o.pl ?? Number.NaN);
  st.prevSt = Number(o.pst ?? Number.NaN);
  st.prevDir = Number(o.pd ?? 1);
  st.sarVal = Number(o.sv ?? Number.NaN);
  st.sarEp = Number(o.sep ?? Number.NaN);
  st.sarAf = Number(o.saf ?? Number.NaN);
  st.sarTrend = Number(o.st ?? 0);
  st.prevHigh = Number(o.ph ?? Number.NaN);
  st.prevLow = Number(o.plow ?? Number.NaN);
  st.prev2High = Number(o.p2h ?? Number.NaN);
  st.prev2Low = Number(o.p2l ?? Number.NaN);
  st.extra = deserializeTaState(o.e1);
  st.extra2 = deserializeTaState(o.e2);
  st.extra3 = deserializeTaState(o.e3);
  return st;
}

export function measureTaStateBytes(st: TaSlotState | undefined): number {
  if (!st) return 0;
  let total = st.ring ? st.ring.length * 8 : 0;
  if (st.extra) total += measureTaStateBytes(st.extra);
  if (st.extra2) total += measureTaStateBytes(st.extra2);
  if (st.extra3) total += measureTaStateBytes(st.extra3);
  return total;
}

export function pushTaRing(st: TaSlotState, len: number, val: number): number {
  if (!Number.isFinite(len) || len < 1 || len > MAX_TA_RING_LEN) {
    throw new HeapLimitError(`TA ring length ${len} exceeds MAX_TA_RING_LEN (${MAX_TA_RING_LEN})`);
  }
  if (!st.ring || st.ring.length !== len) {
    st.ring = new Float64Array(len);
    st.ring.fill(Number.NaN);
    st.ringHead = 0;
    st.ringCount = 0;
    st.sum = 0;
  }
  if (st.ringCount === len) {
    const oldest = st.ring[st.ringHead];
    if (Number.isFinite(oldest)) st.sum -= oldest;
  } else {
    st.ringCount++;
  }
  st.ring[st.ringHead] = val;
  st.ringHead = (st.ringHead + 1) % len;
  if (Number.isFinite(val)) st.sum += val;
  return st.ringCount;
}

export function readTaRingAt(st: TaSlotState, offset: number): number {
  if (!st.ring || offset < 0 || offset >= st.ringCount) return Number.NaN;
  const len = st.ring.length;
  const idx = (st.ringHead - 1 - offset + len) % len;
  return st.ring[idx];
}

// ── Canonical TA Step Helpers (Bit-Exact TS <-> Go Contract) ─────────────────

export function computeEmaStep(st: TaSlotState, src: number, len: number): number {
  if (!Number.isFinite(src) || len <= 0) return Number.NaN;
  if (len === 1) return src;
  if (!Number.isFinite(st.ema)) {
    const count = pushTaRing(st, len, src);
    if (count < len) return Number.NaN;
    st.ema = st.sum / len;
    return st.ema;
  }
  const alpha = 2 / (len + 1);
  st.ema = alpha * src + (1 - alpha) * st.ema;
  return st.ema;
}

export function computeRmaStep(st: TaSlotState, src: number, len: number): number {
  if (!Number.isFinite(src) || len <= 0) return Number.NaN;
  if (len === 1) return src;
  if (!Number.isFinite(st.rma)) {
    const count = pushTaRing(st, len, src);
    if (count < len) return Number.NaN;
    st.rma = st.sum / len;
    return st.rma;
  }
  const alpha = 1 / len;
  st.rma = alpha * src + (1 - alpha) * st.rma;
  return st.rma;
}

export function computeSmaStep(st: TaSlotState, src: number, len: number): number {
  if (!Number.isFinite(src) || len <= 0) return Number.NaN;
  const count = pushTaRing(st, len, src);
  if (count < len) return Number.NaN;
  for (let i = 0; i < len; i++) {
    if (!Number.isFinite(readTaRingAt(st, i))) return Number.NaN;
  }
  return st.sum / len;
}

export function computeWmaStep(st: TaSlotState, src: number, len: number): number {
  if (!Number.isFinite(src) || len <= 0) return Number.NaN;
  const count = pushTaRing(st, len, src);
  if (count < len) return Number.NaN;
  let weighted = 0;
  let denom = 0;
  for (let i = 0; i < len; i++) {
    const w = len - i;
    const v = readTaRingAt(st, i);
    if (!Number.isFinite(v)) return Number.NaN;
    weighted += v * w;
    denom += w;
  }
  return denom > 0 ? weighted / denom : Number.NaN;
}

export function computeRsiStep(st: TaSlotState, src: number, len: number): number {
  if (!Number.isFinite(src) || len <= 0) return Number.NaN;
  if (!Number.isFinite(st.prevVal)) {
    st.prevVal = src;
    return Number.NaN;
  }
  const diff = src - st.prevVal;
  st.prevVal = src;
  const gain = diff > 0 ? diff : 0;
  const loss = diff < 0 ? -diff : 0;

  if (!st.extra) st.extra = createTaState();
  if (!st.extra2) st.extra2 = createTaState();
  const avgGain = computeRmaStep(st.extra, gain, len);
  const avgLoss = computeRmaStep(st.extra2, loss, len);
  if (!Number.isFinite(avgGain) || !Number.isFinite(avgLoss)) return Number.NaN;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function computeStdevStep(
  st: TaSlotState,
  src: number,
  len: number,
  biased = true,
): { mean: number; stdev: number } {
  if (!Number.isFinite(src) || len <= 0) return { mean: Number.NaN, stdev: Number.NaN };
  const count = pushTaRing(st, len, src);
  if (count < len) return { mean: Number.NaN, stdev: Number.NaN };
  for (let i = 0; i < len; i++) {
    if (!Number.isFinite(readTaRingAt(st, i))) return { mean: Number.NaN, stdev: Number.NaN };
  }
  const mean = st.sum / len;
  let sq = 0;
  for (let i = 0; i < len; i++) {
    const d = readTaRingAt(st, i) - mean;
    sq += d * d;
  }
  const denom = biased ? len : Math.max(1, len - 1);
  return { mean, stdev: Math.sqrt(sq / denom) };
}

export function computeTrueRange(high: number, low: number, prevClose: number): number {
  if (!Number.isFinite(prevClose)) return high - low;
  return Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
}

export function computeHighestRing(st: TaSlotState, src: number, len: number): number {
  if (len <= 0) return Number.NaN;
  const count = pushTaRing(st, len, src);
  if (count < len) return Number.NaN;
  let maxV = -Infinity;
  for (let i = 0; i < len; i++) {
    const v = readTaRingAt(st, i);
    if (!Number.isFinite(v)) return Number.NaN;
    if (v > maxV) maxV = v;
  }
  return maxV;
}

export function computeLowestRing(st: TaSlotState, src: number, len: number): number {
  if (len <= 0) return Number.NaN;
  const count = pushTaRing(st, len, src);
  if (count < len) return Number.NaN;
  let minV = Infinity;
  for (let i = 0; i < len; i++) {
    const v = readTaRingAt(st, i);
    if (!Number.isFinite(v)) return Number.NaN;
    if (v < minV) minV = v;
  }
  return minV;
}

export function computePivot(st: TaSlotState, src: number, left: number, right: number, isHigh: boolean): number {
  if (left < 1 || right < 1) return Number.NaN;
  const winLen = left + 1 + right;
  const cnt = pushTaRing(st, winLen, src);
  if (cnt < winLen) return Number.NaN;
  const cand = readTaRingAt(st, right);
  if (!Number.isFinite(cand)) return Number.NaN;
  // Left bars (older than pivot, offsets right+1 .. right+left): inclusive >= / <=
  for (let off = right + 1; off <= right + left; off++) {
    const v = readTaRingAt(st, off);
    if (!Number.isFinite(v)) return Number.NaN;
    if (isHigh ? cand < v : cand > v) return Number.NaN;
  }
  // Right bars (newer than pivot, offsets 0 .. right-1): strict > / <
  for (let off = 0; off < right; off++) {
    const v = readTaRingAt(st, off);
    if (!Number.isFinite(v)) return Number.NaN;
    if (isHigh ? cand <= v : cand >= v) return Number.NaN;
  }
  return cand;
}

// ── Color Helpers ────────────────────────────────────────────────────────────

export function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function toColorArgString(val: unknown): string | undefined {
  if (val === undefined) return undefined;
  if (val === null || (typeof val === 'number' && Number.isNaN(val))) {
    return 'token:transparent';
  }
  return typeof val === 'string' ? val : String(val);
}

export function rgbToHslColor(r: number, g: number, b: number, transp?: number): string {
  if (transp !== undefined && Number.isFinite(transp) && transp >= 100) return 'token:transparent';
  const rn = clampNum(Math.round(r), 0, 255) / 255;
  const gn = clampNum(Math.round(g), 0, 255) / 255;
  const bn = clampNum(Math.round(b), 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  const hDeg = Math.round(h * 360);
  const sPct = Math.round(s * 100);
  const lPct = Math.round(l * 100);
  const base = `hsl(${hDeg}, ${sPct}%, ${lPct}%)`;
  if (transp !== undefined && Number.isFinite(transp) && transp > 0) {
    const alpha = Math.round(100 - clampNum(transp, 0, 100)) / 100;
    if (alpha <= 0) return 'token:transparent';
    return `${base}@${alpha}`;
  }
  return base;
}

export function applyColorNew(raw: unknown, transp?: number): string {
  const base = toColorArgString(raw) ?? 'token:info';
  const cleanBase = base.includes('@') ? base.slice(0, base.indexOf('@')) : base;
  if (
    cleanBase === 'token:transparent' ||
    cleanBase === 'transparent' ||
    cleanBase === 'none' ||
    cleanBase === 'na'
  ) {
    return 'token:transparent';
  }
  if (transp === undefined || !Number.isFinite(transp)) return base;
  const t = clampNum(transp, 0, 100);
  const alpha = Math.round(100 - t) / 100;
  return `${cleanBase}@${alpha}`;
}

export function formatNumberWithPattern(val: number, pattern: string): string {
  if (!Number.isFinite(val)) return 'NaN';
  const dotIdx = pattern.indexOf('.');
  if (dotIdx < 0) return String(Math.round(val));
  const frac = pattern.slice(dotIdx + 1);
  let decimals = 0;
  for (let i = 0; i < frac.length; i++) {
    if (frac[i] === '#' || frac[i] === '0') decimals++;
  }
  return val.toFixed(decimals);
}


export function fifoCapMap<T>(map: Map<string, T>, maxSize: number): void {
  while (map.size > maxSize) {
    const first = map.keys().next();
    if (first.done) break;
    map.delete(first.value);
  }
}

export function fifoCapArray<T>(arr: T[], maxSize: number): void {
  if (arr.length > maxSize) {
    arr.splice(0, arr.length - maxSize);
  }
}


export interface VmBuiltinHost {
  readonly currentBar: BarInput;
  readonly currentBarIndex: number;
  readonly prevBarClose: number;
  readonly defaultOverlay: boolean;
  readonly defaultPaneIndex: number;
  drawSeq: number;
  barColorOutput: BarColorOutput | null;
  readonly arrays: Map<string, VmArray>;
  readonly maps: Map<string, Map<string, unknown>>;
  readonly matrices: Map<string, VmMatrix>;
  readonly alerts: AlertOutput[];
  readonly orderIntents: OrderIntentOutput[];
  readonly stepOrderIntents: OrderIntentOutput[];
  readonly plotOrderSlots: number[];
  readonly plotsBySlot: Array<PlotSeriesOutput | undefined>;
  readonly plotsByKey: Map<string, PlotSeriesOutput>;
  readonly hlinesBySlot: Array<HLineOutput | undefined>;
  readonly hlinesByKey: Map<string, HLineOutput>;
  readonly markers: MarkerOutput[];
  readonly boxesById: Map<string, BoxOutput>;
  readonly linesById: Map<string, LineOutput>;
  readonly labelsById: Map<string, LabelOutput>;
  readonly tablesById: Map<string, TableOutput>;
  readonly polylinesById: Map<string, PolylineOutput>;
  readonly fillsBySlot: Map<string, FillOutput>;
  readonly bgColorsBySlot: Map<string, BgColorOutput>;
  getTaState(slot: number): TaSlotState;
  allocateArray(elemType: string, items: unknown[]): string;
  requireArray(handle: unknown): VmArray;
  allocateMap(initial?: Map<string, unknown>): string;
  requireMap(handle: unknown): Map<string, unknown>;
  allocateMatrix(rows: number, cols: number, data: number[]): string;
  requireMatrix(handle: unknown): VmMatrix;
  checkAdditionalCapacity(extraCollections: number, extraElems: number, extraBytes: number): void;
  clearDrawSlotCaches(): void;
}

export function executeVmBuiltin(
  host: VmBuiltinHost,
  builtinId: number,
  fnName: string,
  pos: unknown[],
  named: Record<string, unknown>,
  taSlot: number,
): unknown {
  const paneIndex = host.defaultPaneIndex;

    if (builtinId === BuiltinId.TRADE_CALL) {
      const action = TRADE_ACTION_MAP[fnName];
      if (!action) {
        throw new PermissionDeniedError(`Unsupported trade call '${fnName}'`);
      }
      const isPending =
        action === 'buy_limit' || action === 'sell_limit' || action === 'buy_stop' || action === 'sell_stop';
      const isExit = action === 'close' || action === 'close_all';

      const optNum = (v: unknown): number | undefined => {
        if (v === undefined || v === null) return undefined;
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
      };

      const volume = optNum(
        named.lots ??
          named.volume ??
          named.qty ??
          (action !== 'modify' && action !== 'cancel' && action !== 'cancel_all' && action !== 'close_all'
            ? pos[0]
            : undefined),
      );
      const price = optNum(named.price ?? (isPending ? pos[1] : undefined));
      const sl = optNum(
        named.sl ??
          (isPending
            ? pos[2]
            : action === 'buy' || action === 'sell'
              ? pos[1]
              : action === 'modify'
                ? pos[0]
                : undefined),
      );
      const tp = optNum(
        named.tp ??
          (isPending
            ? pos[3]
            : action === 'buy' || action === 'sell'
              ? pos[2]
              : action === 'modify'
                ? pos[1]
                : undefined),
      );
      const ticket = optNum(named.ticket ?? (action === 'cancel' ? pos[0] : undefined));
      const comment = named.comment !== undefined ? String(named.comment) : undefined;
      const symbol = named.symbol !== undefined ? String(named.symbol) : undefined;
      const reduceOnly = named.reduce_only !== undefined ? Boolean(named.reduce_only) : isExit ? true : undefined;

      const intent: OrderIntentOutput = {
        action,
        symbol,
        volume,
        price,
        sl,
        tp,
        ticket,
        comment,
        reduceOnly,
        barTime: host.currentBar.time,
        barIndex: host.currentBarIndex,
      };
      host.orderIntents.push(intent);
      host.stepOrderIntents.push(intent);
      return true;
    }

    switch (builtinId) {
      // ── Existing 17 TA ─────────────────────────────────────────────────────
      case BuiltinId.TA_SMA:
        return computeSmaStep(host.getTaState(taSlot), Number(pos[0]), Math.max(1, Math.floor(Number(pos[1] ?? 14))));
      case BuiltinId.TA_EMA:
        return computeEmaStep(host.getTaState(taSlot), Number(pos[0]), Math.max(1, Math.floor(Number(pos[1] ?? 14))));
      case BuiltinId.TA_RMA:
        return computeRmaStep(host.getTaState(taSlot), Number(pos[0]), Math.max(1, Math.floor(Number(pos[1] ?? 14))));
      case BuiltinId.TA_WMA:
        return computeWmaStep(host.getTaState(taSlot), Number(pos[0]), Math.max(1, Math.floor(Number(pos[1] ?? 14))));
      case BuiltinId.TA_RSI:
        return computeRsiStep(host.getTaState(taSlot), Number(pos[0]), Math.max(1, Math.floor(Number(pos[1] ?? 14))));
      case BuiltinId.TA_TR:
        return computeTrueRange(host.currentBar.high, host.currentBar.low, host.prevBarClose);
      case BuiltinId.TA_ATR: {
        const len = Math.max(1, Math.floor(Number(pos[0] ?? 14)));
        const tr = computeTrueRange(host.currentBar.high, host.currentBar.low, host.prevBarClose);
        return computeRmaStep(host.getTaState(taSlot), tr, len);
      }
      case BuiltinId.TA_STDEV: {
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 20)));
        const biased = pos[2] !== undefined ? Boolean(pos[2]) : named.biased !== undefined ? Boolean(named.biased) : true;
        return computeStdevStep(host.getTaState(taSlot), Number(pos[0]), len, biased).stdev;
      }
      case BuiltinId.TA_MACD: {
        const src = Number(pos[0]);
        const fastLen = Math.max(1, Math.floor(Number(pos[1] ?? 12)));
        const slowLen = Math.max(1, Math.floor(Number(pos[2] ?? 26)));
        const sigLen = Math.max(1, Math.floor(Number(pos[3] ?? 9)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        const fast = computeEmaStep(st, src, fastLen);
        const slow = computeEmaStep(st.extra, src, slowLen);
        const macd = Number.isFinite(fast) && Number.isFinite(slow) ? fast - slow : Number.NaN;
        const signal = Number.isFinite(macd) ? computeEmaStep(st.extra2, macd, sigLen) : Number.NaN;
        const hist = Number.isFinite(macd) && Number.isFinite(signal) ? macd - signal : Number.NaN;
        return { 0: macd, 1: signal, 2: hist, macd, signal, hist };
      }
      case BuiltinId.TA_BB: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 20)));
        const mult = Number(pos[2] ?? 2);
        const { mean, stdev } = computeStdevStep(host.getTaState(taSlot), src, len, true);
        const upper = Number.isFinite(mean) && Number.isFinite(stdev) ? mean + mult * stdev : Number.NaN;
        const lower = Number.isFinite(mean) && Number.isFinite(stdev) ? mean - mult * stdev : Number.NaN;
        return { 0: mean, 1: upper, 2: lower, middle: mean, upper, lower };
      }
      case BuiltinId.TA_STOCH: {
        const h = Number(pos[0] ?? host.currentBar.high);
        const l = Number(pos[1] ?? host.currentBar.low);
        const c = Number(pos[2] ?? host.currentBar.close);
        const kLen = Math.max(1, Math.floor(Number(pos[3] ?? 14)));
        const dLen = Math.max(1, Math.floor(Number(pos[4] ?? 3)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        const hc = pushTaRing(st, kLen, h);
        pushTaRing(st.extra, kLen, l);
        let k = Number.NaN;
        if (hc >= kLen) {
          let hh = -Infinity;
          let ll = Infinity;
          for (let i = 0; i < kLen; i++) {
            hh = Math.max(hh, readTaRingAt(st, i));
            ll = Math.min(ll, readTaRingAt(st.extra, i));
          }
          k = hh === ll ? 50 : ((c - ll) / (hh - ll)) * 100;
        }
        const d = Number.isFinite(k) ? computeSmaStep(st.extra2, k, dLen) : Number.NaN;
        return { 0: k, 1: d, k, d };
      }
      case BuiltinId.TA_HIGHEST: {
        const src = pos.length >= 2 ? Number(pos[0]) : host.currentBar.high;
        const len = Math.max(1, Math.floor(Number(pos.length >= 2 ? pos[1] : (pos[0] ?? 14))));
        return computeHighestRing(host.getTaState(taSlot), src, len);
      }
      case BuiltinId.TA_LOWEST: {
        const src = pos.length >= 2 ? Number(pos[0]) : host.currentBar.low;
        const len = Math.max(1, Math.floor(Number(pos.length >= 2 ? pos[1] : (pos[0] ?? 14))));
        return computeLowestRing(host.getTaState(taSlot), src, len);
      }
      case BuiltinId.TA_CROSSOVER: {
        const a = Number(pos[0]);
        const b = Number(pos[1]);
        const st = host.getTaState(taSlot);
        const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && a > b && st.prevA <= st.prevB;
        st.prevA = a;
        st.prevB = b;
        return crossed;
      }
      case BuiltinId.TA_CROSSUNDER: {
        const a = Number(pos[0]);
        const b = Number(pos[1]);
        const st = host.getTaState(taSlot);
        const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && a < b && st.prevA >= st.prevB;
        st.prevA = a;
        st.prevB = b;
        return crossed;
      }
      case BuiltinId.TA_CROSS: {
        const a = Number(pos[0]);
        const b = Number(pos[1]);
        const st = host.getTaState(taSlot);
        const crossed =
          Number.isFinite(st.prevA) &&
          Number.isFinite(st.prevB) &&
          ((a > b && st.prevA <= st.prevB) || (a < b && st.prevA >= st.prevB));
        st.prevA = a;
        st.prevB = b;
        return crossed;
      }
      case BuiltinId.TA_VWAP: {
        const st = host.getTaState(taSlot);
        const typical = pos[0] !== undefined ? Number(pos[0]) : (host.currentBar.high + host.currentBar.low + host.currentBar.close) / 3;
        const vol = Math.max(0, host.currentBar.volume || 1);
        st.cumPV += typical * vol;
        st.cumVol += vol;
        return st.cumVol > 0 ? st.cumPV / st.cumVol : typical;
      }

      // ── 37 New TA Indicators ───────────────────────────────────────────────
      case BuiltinId.TA_PIVOTHIGH: {
        const hasSrc = pos.length >= 3;
        const src = hasSrc ? Number(pos[0]) : host.currentBar.high;
        const left = Math.max(1, Math.floor(Number(hasSrc ? pos[1] : pos[0])));
        const right = Math.max(1, Math.floor(Number(hasSrc ? pos[2] : pos[1])));
        return computePivot(host.getTaState(taSlot), src, left, right, true);
      }
      case BuiltinId.TA_PIVOTLOW: {
        const hasSrc = pos.length >= 3;
        const src = hasSrc ? Number(pos[0]) : host.currentBar.low;
        const left = Math.max(1, Math.floor(Number(hasSrc ? pos[1] : pos[0])));
        const right = Math.max(1, Math.floor(Number(hasSrc ? pos[2] : pos[1])));
        return computePivot(host.getTaState(taSlot), src, left, right, false);
      }
      case BuiltinId.TA_SUPERTREND: {
        const factor = Number(named.factor ?? pos[0] ?? 3);
        const atrLen = Math.max(1, Math.floor(Number(named.atrPeriod ?? named.atr_len ?? pos[1] ?? 10)));
        const st = host.getTaState(taSlot);
        const tr = computeTrueRange(host.currentBar.high, host.currentBar.low, host.prevBarClose);
        const atr = computeRmaStep(st, tr, atrLen);
        if (!Number.isFinite(atr)) {
          return [Number.NaN, Number.NaN];
        }
        const hl2 = (host.currentBar.high + host.currentBar.low) / 2;
        const basicUpper = hl2 + factor * atr;
        const basicLower = hl2 - factor * atr;
        let finalUpper = basicUpper;
        let finalLower = basicLower;
        let dir = 1;
        let val = finalUpper;
        if (Number.isFinite(st.prevUpper)) {
          const prevClose = Number.isFinite(host.prevBarClose) ? host.prevBarClose : host.currentBar.open;
          finalLower = basicLower > st.prevLower || prevClose < st.prevLower ? basicLower : st.prevLower;
          finalUpper = basicUpper < st.prevUpper || prevClose > st.prevUpper ? basicUpper : st.prevUpper;
          if (st.prevDir === 1) {
            dir = host.currentBar.close > finalUpper ? -1 : 1;
          } else {
            dir = host.currentBar.close < finalLower ? 1 : -1;
          }
          val = dir === -1 ? finalLower : finalUpper;
        }
        st.prevUpper = finalUpper;
        st.prevLower = finalLower;
        st.prevSt = val;
        st.prevDir = dir;
        return [val, dir];
      }
      case BuiltinId.TA_DMI: {
        const diLen = Math.max(1, Math.floor(Number(pos[0] ?? 14)));
        const adxSmooth = Math.max(1, Math.floor(Number(pos[1] ?? diLen)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        if (!st.extra3) st.extra3 = createTaState();

        const tr = computeTrueRange(host.currentBar.high, host.currentBar.low, host.prevBarClose);
        const trur = computeRmaStep(st, tr, diLen);

        if (!Number.isFinite(st.prevHigh)) {
          st.prevHigh = host.currentBar.high;
          st.prevLow = host.currentBar.low;
          return [Number.NaN, Number.NaN, Number.NaN];
        }
        const up = host.currentBar.high - st.prevHigh;
        const down = st.prevLow - host.currentBar.low;
        st.prevHigh = host.currentBar.high;
        st.prevLow = host.currentBar.low;

        const plusDM = up > down && up > 0 ? up : 0;
        const minusDM = down > up && down > 0 ? down : 0;
        const plusRma = computeRmaStep(st.extra, plusDM, diLen);
        const minusRma = computeRmaStep(st.extra2, minusDM, diLen);

        if (!Number.isFinite(trur) || trur === 0 || !Number.isFinite(plusRma) || !Number.isFinite(minusRma)) {
          return [Number.NaN, Number.NaN, Number.NaN];
        }
        const plusDI = (100 * plusRma) / trur;
        const minusDI = (100 * minusRma) / trur;
        const diSum = plusDI + minusDI;
        const dx = diSum === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / diSum;
        const adx = computeRmaStep(st.extra3, dx, adxSmooth);
        return [plusDI, minusDI, adx];
      }
      case BuiltinId.TA_ADX: {
        const len = Math.max(1, Math.floor(Number(pos[0] ?? 14)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        if (!st.extra3) st.extra3 = createTaState();

        const tr = computeTrueRange(host.currentBar.high, host.currentBar.low, host.prevBarClose);
        const trur = computeRmaStep(st, tr, len);

        if (!Number.isFinite(st.prevHigh)) {
          st.prevHigh = host.currentBar.high;
          st.prevLow = host.currentBar.low;
          return Number.NaN;
        }
        const up = host.currentBar.high - st.prevHigh;
        const down = st.prevLow - host.currentBar.low;
        st.prevHigh = host.currentBar.high;
        st.prevLow = host.currentBar.low;

        const plusDM = up > down && up > 0 ? up : 0;
        const minusDM = down > up && down > 0 ? down : 0;
        const plusRma = computeRmaStep(st.extra, plusDM, len);
        const minusRma = computeRmaStep(st.extra2, minusDM, len);

        if (!Number.isFinite(trur) || trur === 0 || !Number.isFinite(plusRma) || !Number.isFinite(minusRma)) {
          return Number.NaN;
        }
        const plusDI = (100 * plusRma) / trur;
        const minusDI = (100 * minusRma) / trur;
        const diSum = plusDI + minusDI;
        const dx = diSum === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / diSum;
        return computeRmaStep(st.extra3, dx, len);
      }
      case BuiltinId.TA_SAR: {
        const start = Number(pos[0] ?? 0.02);
        const inc = Number(pos[1] ?? 0.02);
        const maxAf = Number(pos[2] ?? 0.2);
        const st = host.getTaState(taSlot);
        const h = host.currentBar.high;
        const l = host.currentBar.low;
        const c = host.currentBar.close;

        if (!Number.isFinite(st.prevVal)) {
          st.prevVal = c;
          st.prevHigh = h;
          st.prevLow = l;
          return Number.NaN;
        }
        if (st.sarTrend === 0) {
          st.sarTrend = c > st.prevVal ? 1 : -1;
          st.sarVal = st.sarTrend === 1 ? st.prevLow : st.prevHigh;
          st.sarEp = st.sarTrend === 1 ? h : l;
          st.sarAf = start;
          st.prev2High = st.prevHigh;
          st.prev2Low = st.prevLow;
          st.prevHigh = h;
          st.prevLow = l;
          st.prevVal = c;
          return st.sarVal;
        }

        let nextSar = st.sarVal + st.sarAf * (st.sarEp - st.sarVal);
        if (st.sarTrend === 1) {
          nextSar = Math.min(nextSar, st.prevLow, st.prev2Low);
          if (l < nextSar) {
            st.sarTrend = -1;
            nextSar = st.sarEp;
            st.sarEp = l;
            st.sarAf = start;
          } else if (h > st.sarEp) {
            st.sarEp = h;
            st.sarAf = Math.min(maxAf, st.sarAf + inc);
          }
        } else {
          nextSar = Math.max(nextSar, st.prevHigh, st.prev2High);
          if (h > nextSar) {
            st.sarTrend = 1;
            nextSar = st.sarEp;
            st.sarEp = h;
            st.sarAf = start;
          } else if (l < st.sarEp) {
            st.sarEp = l;
            st.sarAf = Math.min(maxAf, st.sarAf + inc);
          }
        }
        st.sarVal = nextSar;
        st.prev2High = st.prevHigh;
        st.prev2Low = st.prevLow;
        st.prevHigh = h;
        st.prevLow = l;
        st.prevVal = c;
        return nextSar;
      }
      case BuiltinId.TA_ICHIMOKU: {
        const convLen = Math.max(1, Math.floor(Number(pos[0] ?? 9)));
        const baseLen = Math.max(1, Math.floor(Number(pos[1] ?? 26)));
        const lagSpan2Len = Math.max(1, Math.floor(Number(pos[2] ?? 52)));
        const disp = Math.max(1, Math.floor(Number(pos[3] ?? 26)));
        const maxDonchian = Math.max(convLen, baseLen, lagSpan2Len);
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        if (!st.extra3) st.extra3 = createTaState();

        const hCnt = pushTaRing(st, maxDonchian, host.currentBar.high);
        pushTaRing(st.extra, maxDonchian, host.currentBar.low);

        const donchian = (len: number): number => {
          if (hCnt < len) return Number.NaN;
          let hh = -Infinity;
          let ll = Infinity;
          for (let i = 0; i < len; i++) {
            const hv = readTaRingAt(st, i);
            const lv = readTaRingAt(st.extra!, i);
            if (!Number.isFinite(hv) || !Number.isFinite(lv)) return Number.NaN;
            if (hv > hh) hh = hv;
            if (lv < ll) ll = lv;
          }
          return (hh + ll) / 2;
        };

        const tenkan = donchian(convLen);
        const kijun = donchian(baseLen);
        const rawSpanA = Number.isFinite(tenkan) && Number.isFinite(kijun) ? (tenkan + kijun) / 2 : Number.NaN;
        const rawSpanB = donchian(lagSpan2Len);

        const shift = Math.max(0, disp - 1);
        const aCnt = pushTaRing(st.extra2, shift + 1, rawSpanA);
        const bCnt = pushTaRing(st.extra3, shift + 1, rawSpanB);
        const senkouA = aCnt >= shift + 1 ? readTaRingAt(st.extra2, shift) : Number.NaN;
        const senkouB = bCnt >= shift + 1 ? readTaRingAt(st.extra3, shift) : Number.NaN;
        const chikou = host.currentBar.close;
        return [tenkan, kijun, senkouA, senkouB, chikou];
      }
      case BuiltinId.TA_CCI: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 20)));
        const st = host.getTaState(taSlot);
        const mean = computeSmaStep(st, src, len);
        if (!Number.isFinite(mean)) return Number.NaN;
        let mad = 0;
        for (let i = 0; i < len; i++) mad += Math.abs(readTaRingAt(st, i) - mean);
        mad /= len;
        return mad === 0 ? 0 : (src - mean) / (0.015 * mad);
      }
      case BuiltinId.TA_WPR: {
        const len = Math.max(1, Math.floor(Number(pos[0] ?? 14)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        const hh = computeHighestRing(st, host.currentBar.high, len);
        const ll = computeLowestRing(st.extra, host.currentBar.low, len);
        if (!Number.isFinite(hh) || !Number.isFinite(ll)) return Number.NaN;
        return hh === ll ? -50 : ((hh - host.currentBar.close) / (hh - ll)) * -100;
      }
      case BuiltinId.TA_MFI: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 14)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        if (!Number.isFinite(st.prevVal)) {
          st.prevVal = src;
          return Number.NaN;
        }
        const mf = src * host.currentBar.volume;
        const posMF = src > st.prevVal ? mf : 0;
        const negMF = src < st.prevVal ? mf : 0;
        st.prevVal = src;
        const posCnt = pushTaRing(st.extra, len, posMF);
        pushTaRing(st.extra2, len, negMF);
        if (posCnt < len) return Number.NaN;
        if (st.extra2.sum === 0) return st.extra.sum === 0 ? 50 : 100;
        return 100 - 100 / (1 + st.extra.sum / st.extra2.sum);
      }
      case BuiltinId.TA_OBV: {
        const st = host.getTaState(taSlot);
        const c = host.currentBar.close;
        if (!Number.isFinite(st.prevVal)) {
          st.prevVal = c;
          st.cumVal = 0;
          return 0;
        }
        if (c > st.prevVal) st.cumVal += host.currentBar.volume;
        else if (c < st.prevVal) st.cumVal -= host.currentBar.volume;
        st.prevVal = c;
        return st.cumVal;
      }
      case BuiltinId.TA_ROC: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 9)));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len + 1, src);
        if (cnt < len + 1) return Number.NaN;
        const prev = readTaRingAt(st, len);
        if (!Number.isFinite(prev) || prev === 0 || !Number.isFinite(src)) return Number.NaN;
        return ((src - prev) / prev) * 100;
      }
      case BuiltinId.TA_MOM: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 10)));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len + 1, src);
        if (cnt < len + 1) return Number.NaN;
        const prev = readTaRingAt(st, len);
        return Number.isFinite(src) && Number.isFinite(prev) ? src - prev : Number.NaN;
      }
      case BuiltinId.TA_HMA: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 9)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        const halfLen = Math.max(1, Math.floor(len / 2));
        const sqrtLen = Math.max(1, Math.round(Math.sqrt(len)));
        const wHalf = computeWmaStep(st, src, halfLen);
        const wFull = computeWmaStep(st.extra, src, len);
        const diff = Number.isFinite(wHalf) && Number.isFinite(wFull) ? 2 * wHalf - wFull : Number.NaN;
        return computeWmaStep(st.extra2, diff, sqrtLen);
      }
      case BuiltinId.TA_DEMA: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 9)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        const e1 = computeEmaStep(st, src, len);
        const e2 = computeEmaStep(st.extra, e1, len);
        return Number.isFinite(e1) && Number.isFinite(e2) ? 2 * e1 - e2 : Number.NaN;
      }
      case BuiltinId.TA_TEMA: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 9)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        const e1 = computeEmaStep(st, src, len);
        const e2 = computeEmaStep(st.extra, e1, len);
        const e3 = computeEmaStep(st.extra2, e2, len);
        return Number.isFinite(e1) && Number.isFinite(e2) && Number.isFinite(e3) ? 3 * (e1 - e2) + e3 : Number.NaN;
      }
      case BuiltinId.TA_VWMA: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 20)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        const pv = src * host.currentBar.volume;
        const pvAvg = computeSmaStep(st, pv, len);
        const volAvg = computeSmaStep(st.extra, host.currentBar.volume, len);
        return Number.isFinite(pvAvg) && Number.isFinite(volAvg) && volAvg !== 0 ? pvAvg / volAvg : Number.NaN;
      }
      case BuiltinId.TA_KC: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 20)));
        const mult = Number(pos[2] ?? 1.5);
        const useTr = pos[3] !== undefined ? Boolean(pos[3]) : true;
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        const mid = computeEmaStep(st, src, len);
        const rng = useTr
          ? computeTrueRange(host.currentBar.high, host.currentBar.low, host.prevBarClose)
          : host.currentBar.high - host.currentBar.low;
        const atr = computeRmaStep(st.extra, rng, len);
        if (!Number.isFinite(mid) || !Number.isFinite(atr)) {
          return [Number.NaN, Number.NaN, Number.NaN];
        }
        return [mid, mid + mult * atr, mid - mult * atr];
      }
      case BuiltinId.TA_DC: {
        const len = Math.max(1, Math.floor(Number(pos[0] ?? 20)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        const upper = computeHighestRing(st, host.currentBar.high, len);
        const lower = computeLowestRing(st.extra, host.currentBar.low, len);
        const mid = Number.isFinite(upper) && Number.isFinite(lower) ? (upper + lower) / 2 : Number.NaN;
        return [mid, upper, lower];
      }
      case BuiltinId.TA_CHANGE: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 1)));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len + 1, src);
        if (cnt < len + 1) return Number.NaN;
        const prev = readTaRingAt(st, len);
        return Number.isFinite(src) && Number.isFinite(prev) ? src - prev : Number.NaN;
      }
      case BuiltinId.TA_RISING: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1])));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len + 1, src);
        if (cnt < len + 1 || !Number.isFinite(src)) return false;
        for (let i = 1; i <= len; i++) {
          const prev = readTaRingAt(st, i);
          if (!Number.isFinite(prev) || !(src > prev)) return false;
        }
        return true;
      }
      case BuiltinId.TA_FALLING: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1])));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len + 1, src);
        if (cnt < len + 1 || !Number.isFinite(src)) return false;
        for (let i = 1; i <= len; i++) {
          const prev = readTaRingAt(st, i);
          if (!Number.isFinite(prev) || !(src < prev)) return false;
        }
        return true;
      }
      case BuiltinId.TA_BARSSINCE: {
        const cond = Boolean(pos[0]);
        const st = host.getTaState(taSlot);
        if (cond) {
          st.barsSince = 0;
          return 0;
        }
        if (st.barsSince >= 0) {
          st.barsSince++;
          return st.barsSince;
        }
        return Number.NaN;
      }
      case BuiltinId.TA_VALUEWHEN: {
        const cond = Boolean(pos[0]);
        const src = Number(pos[1]);
        const occ = Math.max(0, Math.floor(Number(pos[2] ?? 0)));
        const st = host.getTaState(taSlot);
        const cap = Math.max(occ + 1, st.ring?.length ?? 0);
        if (cond) {
          pushTaRing(st, cap, src);
        }
        return occ < st.ringCount ? readTaRingAt(st, occ) : Number.NaN;
      }
      case BuiltinId.TA_CUM: {
        const src = Number(pos[0]);
        const st = host.getTaState(taSlot);
        if (Number.isFinite(src)) {
          st.cumVal += src;
          st.seenFinite = true;
        }
        return st.seenFinite ? st.cumVal : Number.NaN;
      }
      case BuiltinId.TA_HIGHESTBARS: {
        const src = pos.length >= 2 ? Number(pos[0]) : host.currentBar.high;
        const len = Math.max(1, Math.floor(Number(pos.length >= 2 ? pos[1] : (pos[0] ?? 14))));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len, src);
        if (cnt < len) return Number.NaN;
        let bestOff = 0;
        let maxV = -Infinity;
        for (let i = 0; i < len; i++) {
          const v = readTaRingAt(st, i);
          if (!Number.isFinite(v)) return Number.NaN;
          if (v > maxV) {
            maxV = v;
            bestOff = i;
          }
        }
        return -bestOff;
      }
      case BuiltinId.TA_LOWESTBARS: {
        const src = pos.length >= 2 ? Number(pos[0]) : host.currentBar.low;
        const len = Math.max(1, Math.floor(Number(pos.length >= 2 ? pos[1] : (pos[0] ?? 14))));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len, src);
        if (cnt < len) return Number.NaN;
        let bestOff = 0;
        let minV = Infinity;
        for (let i = 0; i < len; i++) {
          const v = readTaRingAt(st, i);
          if (!Number.isFinite(v)) return Number.NaN;
          if (v < minV) {
            minV = v;
            bestOff = i;
          }
        }
        return -bestOff;
      }
      case BuiltinId.TA_LINREG: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1])));
        const offset = Math.floor(Number(pos[2] ?? 0));
        const st = host.getTaState(taSlot);
        const cnt = pushTaRing(st, len, src);
        if (cnt < len) return Number.NaN;
        if (len === 1) return Number.isFinite(src) ? src : Number.NaN;
        let sumX = 0;
        let sumY = 0;
        let sumX2 = 0;
        let sumXY = 0;
        for (let x = 0; x < len; x++) {
          const y = readTaRingAt(st, len - 1 - x);
          if (!Number.isFinite(y)) return Number.NaN;
          sumX += x;
          sumY += y;
          sumX2 += x * x;
          sumXY += x * y;
        }
        const denom = len * sumX2 - sumX * sumX;
        if (denom === 0) return Number.NaN;
        const slope = (len * sumXY - sumX * sumY) / denom;
        const intercept = (sumY - slope * sumX) / len;
        return intercept + slope * (len - 1 - offset);
      }
      case BuiltinId.TA_STOCHRSI: {
        const src = Number(pos[0]);
        const rsiLen = Math.max(1, Math.floor(Number(pos[1] ?? 14)));
        const stochLen = Math.max(1, Math.floor(Number(pos[2] ?? 14)));
        const kSmooth = Math.max(1, Math.floor(Number(pos[3] ?? 3)));
        const dSmooth = Math.max(1, Math.floor(Number(pos[4] ?? 3)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        if (!st.extra3) st.extra3 = createTaState();

        // Keep computeRsiStep isolated in st.extra (which owns st.extra.extra/extra2 for avgGain/avgLoss)
        // while st itself holds the stochLen RSI ring cleanly with zero child-slot aliasing.
        const rsi = computeRsiStep(st.extra, src, rsiLen);
        let rawK = Number.NaN;
        if (Number.isFinite(rsi)) {
          const rCnt = pushTaRing(st, stochLen, rsi);
          if (rCnt >= stochLen) {
            let hh = -Infinity;
            let ll = Infinity;
            for (let i = 0; i < stochLen; i++) {
              const v = readTaRingAt(st, i);
              if (v > hh) hh = v;
              if (v < ll) ll = v;
            }
            rawK = hh === ll ? 50 : ((rsi - ll) / (hh - ll)) * 100;
          }
        }
        const k = Number.isFinite(rawK) ? computeSmaStep(st.extra2, rawK, kSmooth) : Number.NaN;
        const d = Number.isFinite(k) ? computeSmaStep(st.extra3, k, dSmooth) : Number.NaN;
        return [k, d];
      }
      case BuiltinId.TA_AO: {
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        const hl2 = (host.currentBar.high + host.currentBar.low) / 2;
        const s5 = computeSmaStep(st, hl2, 5);
        const s34 = computeSmaStep(st.extra, hl2, 34);
        return Number.isFinite(s5) && Number.isFinite(s34) ? s5 - s34 : Number.NaN;
      }
      case BuiltinId.TA_TRIX: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 18)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        const e1 = computeEmaStep(st, src, len);
        const e2 = computeEmaStep(st.extra, e1, len);
        const e3 = computeEmaStep(st.extra2, e2, len);
        if (!Number.isFinite(e3)) return Number.NaN;
        let out = Number.NaN;
        if (Number.isFinite(st.prevVal) && st.prevVal !== 0) {
          out = ((e3 - st.prevVal) / st.prevVal) * 100;
        }
        st.prevVal = e3;
        return out;
      }
      case BuiltinId.TA_CMO: {
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 14)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        if (!Number.isFinite(st.prevVal)) {
          st.prevVal = src;
          return Number.NaN;
        }
        const diff = src - st.prevVal;
        st.prevVal = src;
        const cnt = pushTaRing(st.extra, len, diff > 0 ? diff : 0);
        pushTaRing(st.extra2, len, diff < 0 ? -diff : 0);
        if (cnt < len) return Number.NaN;
        const denom = st.extra.sum + st.extra2.sum;
        return denom === 0 ? 0 : (100 * (st.extra.sum - st.extra2.sum)) / denom;
      }
      case BuiltinId.TA_PPO: {
        const src = Number(pos[0]);
        const fastLen = Math.max(1, Math.floor(Number(pos[1] ?? 12)));
        const slowLen = Math.max(1, Math.floor(Number(pos[2] ?? 26)));
        const sigLen = Math.max(1, Math.floor(Number(pos[3] ?? 9)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        const fast = computeEmaStep(st, src, fastLen);
        const slow = computeEmaStep(st.extra, src, slowLen);
        const ppo = Number.isFinite(fast) && Number.isFinite(slow) && slow !== 0 ? ((fast - slow) / slow) * 100 : Number.NaN;
        const signal = Number.isFinite(ppo) ? computeEmaStep(st.extra2, ppo, sigLen) : Number.NaN;
        const hist = Number.isFinite(ppo) && Number.isFinite(signal) ? ppo - signal : Number.NaN;
        return [ppo, signal, hist];
      }
      case BuiltinId.TA_CMF: {
        const len = Math.max(1, Math.floor(Number(pos[0] ?? 20)));
        const st = host.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        const h = host.currentBar.high;
        const l = host.currentBar.low;
        const c = host.currentBar.close;
        const mfm = h === l ? 0 : (c - l - (h - c)) / (h - l);
        const mfv = mfm * host.currentBar.volume;
        const cnt = pushTaRing(st, len, mfv);
        pushTaRing(st.extra, len, host.currentBar.volume);
        if (cnt < len) return Number.NaN;
        return st.extra.sum === 0 ? 0 : st.sum / st.extra.sum;
      }
      case BuiltinId.TA_ADL: {
        const st = host.getTaState(taSlot);
        const h = host.currentBar.high;
        const l = host.currentBar.low;
        const c = host.currentBar.close;
        const mfm = h === l ? 0 : (c - l - (h - c)) / (h - l);
        st.cumVal += mfm * host.currentBar.volume;
        return st.cumVal;
      }
      case BuiltinId.TA_PVT: {
        const st = host.getTaState(taSlot);
        const c = host.currentBar.close;
        if (!Number.isFinite(st.prevVal)) {
          st.prevVal = c;
          st.cumVal = 0;
          return 0;
        }
        if (st.prevVal !== 0) {
          st.cumVal += ((c - st.prevVal) / st.prevVal) * host.currentBar.volume;
        }
        st.prevVal = c;
        return st.cumVal;
      }
      case BuiltinId.TA_BOP: {
        const h = host.currentBar.high;
        const l = host.currentBar.low;
        return h === l ? 0 : (host.currentBar.close - host.currentBar.open) / (h - l);
      }

      // ── Math & NaN Helpers ─────────────────────────────────────────────────
      case BuiltinId.MATH_ABS: return Math.abs(Number(pos[0]));
      case BuiltinId.MATH_MAX: {
        let best = -Infinity;
        for (const x of pos) {
          const v = Number(x);
          if (Number.isNaN(v)) return Number.NaN;
          if (v > best) best = v;
        }
        return pos.length > 0 ? best : Number.NaN;
      }
      case BuiltinId.MATH_MIN: {
        let best = Infinity;
        for (const x of pos) {
          const v = Number(x);
          if (Number.isNaN(v)) return Number.NaN;
          if (v < best) best = v;
        }
        return pos.length > 0 ? best : Number.NaN;
      }
      case BuiltinId.MATH_SQRT: return Math.sqrt(Number(pos[0]));
      case BuiltinId.MATH_POW: return Math.pow(Number(pos[0]), Number(pos[1]));
      case BuiltinId.MATH_LOG: return Math.log(Number(pos[0]));
      case BuiltinId.MATH_LOG10: return Math.log10(Number(pos[0]));
      case BuiltinId.MATH_EXP: return Math.exp(Number(pos[0]));
      case BuiltinId.MATH_ROUND: return Math.round(Number(pos[0]));
      case BuiltinId.MATH_FLOOR: return Math.floor(Number(pos[0]));
      case BuiltinId.MATH_CEIL: return Math.ceil(Number(pos[0]));
      case BuiltinId.MATH_SIN: return Math.sin(Number(pos[0]));
      case BuiltinId.MATH_COS: return Math.cos(Number(pos[0]));
      case BuiltinId.MATH_TAN: return Math.tan(Number(pos[0]));
      case BuiltinId.MATH_ASIN: return Math.asin(Number(pos[0]));
      case BuiltinId.MATH_ACOS: return Math.acos(Number(pos[0]));
      case BuiltinId.MATH_ATAN: return Math.atan(Number(pos[0]));
      case BuiltinId.MATH_SIGN: return Math.sign(Number(pos[0]));
      case BuiltinId.MATH_AVG: {
        if (pos.length === 0) return Number.NaN;
        let sum = 0;
        for (const x of pos) {
          const v = Number(x);
          if (Number.isNaN(v)) return Number.NaN;
          sum += v;
        }
        return sum / pos.length;
      }
      case BuiltinId.MATH_SUM: {
        let sum = 0;
        for (const x of pos) {
          const v = Number(x);
          if (Number.isNaN(v)) return Number.NaN;
          sum += v;
        }
        return sum;
      }
      case BuiltinId.MATH_CLAMP: return clampNum(Number(pos[0]), Number(pos[1]), Number(pos[2]));
      case BuiltinId.MATH_IS_NA: {
        const v = pos[0];
        return v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v));
      }
      case BuiltinId.MATH_NZ: {
        const v = pos[0];
        const isNa = v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v));
        if (!isNa) return v;
        return pos.length >= 2 ? pos[1] : 0;
      }
      case BuiltinId.FIXNAN: {
        const v = Number(pos[0]);
        const st = host.getTaState(taSlot);
        if (Number.isFinite(v)) {
          st.prevVal = v;
          return v;
        }
        return st.prevVal;
      }

      // ── Strings & Colors ───────────────────────────────────────────────────
      case BuiltinId.STR_TOSTRING: {
        const v = pos[0];
        const fmt = pos[1] !== undefined ? String(pos[1]) : undefined;
        if (typeof v === 'number') {
          if (!Number.isFinite(v)) return 'NaN';
          return fmt ? formatNumberWithPattern(v, fmt) : String(v);
        }
        if (v === null || v === undefined) return 'na';
        if (Array.isArray(v)) return `[${v.map((x) => String(x)).join(', ')}]`;
        return String(v);
      }
      case BuiltinId.STR_FORMAT: {
        const fmt = String(pos[0] ?? '');
        return fmt.replace(/\{(\d+)(?:,number,([^}]+))?\}/g, (_match, idxStr: string, pattern?: string) => {
          const idx = Number(idxStr) + 1;
          const arg = pos[idx];
          if (pattern && typeof arg === 'number') {
            return formatNumberWithPattern(arg, pattern);
          }
          if (typeof arg === 'number' && !Number.isFinite(arg)) return 'NaN';
          return arg === undefined || arg === null ? '' : String(arg);
        });
      }
      case BuiltinId.STR_LENGTH:
        return String(pos[0] ?? '').length;
      case BuiltinId.STR_CONTAINS:
        return String(pos[0] ?? '').includes(String(pos[1] ?? ''));
      case BuiltinId.STR_UPPER:
        return String(pos[0] ?? '').toUpperCase();
      case BuiltinId.STR_LOWER:
        return String(pos[0] ?? '').toLowerCase();
      case BuiltinId.STR_SPLIT: {
        const parts = String(pos[0] ?? '').split(String(pos[1] ?? ''));
        return host.allocateArray('string', parts);
      }
      case BuiltinId.STR_REPLACE: {
        const src = String(pos[0] ?? '');
        const target = String(pos[1] ?? '');
        const rep = String(pos[2] ?? '');
        if (!target) return src;
        if (pos[3] === undefined) {
          return src.replace(target, rep);
        }
        const occ = Number(pos[3]);
        if (occ < 0) {
          return src.split(target).join(rep);
        }
        let fromIdx = 0;
        let seen = 0;
        while (true) {
          const found = src.indexOf(target, fromIdx);
          if (found < 0) return src;
          if (seen === Math.floor(occ)) {
            return src.slice(0, found) + rep + src.slice(found + target.length);
          }
          seen++;
          fromIdx = found + target.length;
        }
      }
      case BuiltinId.COLOR_NEW:
        return applyColorNew(
          named.color !== undefined ? named.color : pos[0],
          named.transp !== undefined ? Number(named.transp) : pos[1] !== undefined ? Number(pos[1]) : undefined,
        );
      case BuiltinId.COLOR_RGB:
        return rgbToHslColor(
          Number(pos[0] ?? 0),
          Number(pos[1] ?? 0),
          Number(pos[2] ?? 0),
          pos[3] !== undefined ? Number(pos[3]) : undefined,
        );

      // ── Collections: array.* (33) ──────────────────────────────────────────
      case BuiltinId.ARRAY_NEW: {
        const size = Math.max(0, Math.floor(Number(named.size ?? pos[0] ?? 0)));
        if (Number(named.size ?? pos[0] ?? 0) < 0) {
          throw new HeapLimitError('Negative array size');
        }
        let elemType = 'float';
        let defVal: unknown = Number.NaN;
        if (fnName === 'array.new_int') {
          elemType = 'int';
          defVal = 0;
        } else if (fnName === 'array.new_bool') {
          elemType = 'bool';
          defVal = false;
        } else if (fnName === 'array.new_string') {
          elemType = 'string';
          defVal = '';
        } else if (fnName === 'array.new_box' || fnName === 'array.new_line' || fnName === 'array.new_label') {
          elemType = fnName.slice(10);
          defVal = null;
        }
        const initVal = named.initial_value !== undefined ? named.initial_value : pos.length >= 2 ? pos[1] : defVal;
        const items = new Array<unknown>(size);
        for (let i = 0; i < size; i++) items[i] = initVal;
        return host.allocateArray(elemType, items);
      }
      case BuiltinId.ARRAY_FROM:
        return host.allocateArray('any', pos.slice());
      case BuiltinId.ARRAY_SIZE:
        return host.requireArray(pos[0]).items.length;
      case BuiltinId.ARRAY_GET: {
        const arr = host.requireArray(pos[0]);
        const i = Math.trunc(Number(pos[1]));
        return i >= 0 && i < arr.items.length ? arr.items[i] : Number.NaN;
      }
      case BuiltinId.ARRAY_SET: {
        const arr = host.requireArray(pos[0]);
        const i = Math.trunc(Number(pos[1]));
        if (i < 0 || i >= arr.items.length) {
          throw new HeapLimitError(`array.set index ${i} out of bounds [0..${arr.items.length - 1}]`);
        }
        arr.items[i] = pos[2];
        return pos[2];
      }
      case BuiltinId.ARRAY_PUSH: {
        const arr = host.requireArray(pos[0]);
        host.checkAdditionalCapacity(0, 1, 16);
        arr.items.push(pos[1]);
        return arr.items.length;
      }
      case BuiltinId.ARRAY_POP: {
        const arr = host.requireArray(pos[0]);
        return arr.items.length > 0 ? arr.items.pop() : Number.NaN;
      }
      case BuiltinId.ARRAY_SHIFT: {
        const arr = host.requireArray(pos[0]);
        return arr.items.length > 0 ? arr.items.shift() : Number.NaN;
      }
      case BuiltinId.ARRAY_UNSHIFT: {
        const arr = host.requireArray(pos[0]);
        host.checkAdditionalCapacity(0, 1, 16);
        arr.items.unshift(pos[1]);
        return arr.items.length;
      }
      case BuiltinId.ARRAY_INSERT: {
        const arr = host.requireArray(pos[0]);
        const i = Math.trunc(Number(pos[1]));
        if (i < 0 || i > arr.items.length) {
          throw new HeapLimitError(`array.insert index ${i} out of bounds [0..${arr.items.length}]`);
        }
        host.checkAdditionalCapacity(0, 1, 16);
        arr.items.splice(i, 0, pos[2]);
        return null;
      }
      case BuiltinId.ARRAY_REMOVE: {
        const arr = host.requireArray(pos[0]);
        const i = Math.trunc(Number(pos[1]));
        if (i < 0 || i >= arr.items.length) {
          throw new HeapLimitError(`array.remove index ${i} out of bounds [0..${arr.items.length - 1}]`);
        }
        return arr.items.splice(i, 1)[0];
      }
      case BuiltinId.ARRAY_RESIZE: {
        const arr = host.requireArray(pos[0]);
        const newSize = Math.floor(Number(pos[1]));
        if (newSize < 0) throw new HeapLimitError(`Negative array.resize size ${newSize}`);
        const fillVal = pos.length >= 3 ? pos[2] : Number.NaN;
        if (newSize > arr.items.length) {
          const added = newSize - arr.items.length;
          host.checkAdditionalCapacity(0, added, added * 16);
          for (let i = 0; i < added; i++) arr.items.push(fillVal);
        } else {
          arr.items.length = newSize;
        }
        return arr.items.length;
      }
      case BuiltinId.ARRAY_CLEAR: {
        const arr = host.requireArray(pos[0]);
        arr.items.length = 0;
        return null;
      }
      case BuiltinId.ARRAY_COPY: {
        const arr = host.requireArray(pos[0]);
        return host.allocateArray(arr.elemType, arr.items.slice());
      }
      case BuiltinId.ARRAY_SLICE: {
        const arr = host.requireArray(pos[0]);
        const from = Math.max(0, Math.trunc(Number(pos[1])));
        const to = pos[2] !== undefined ? Math.min(arr.items.length, Math.trunc(Number(pos[2]))) : arr.items.length;
        const sliced = to > from ? arr.items.slice(from, to) : [];
        return host.allocateArray(arr.elemType, sliced);
      }
      case BuiltinId.ARRAY_REVERSE: {
        const arr = host.requireArray(pos[0]);
        arr.items.reverse();
        return pos[0];
      }
      case BuiltinId.ARRAY_SORT: {
        const arr = host.requireArray(pos[0]);
        const rawOrder = named.order ?? pos[1] ?? 'ascending';
        const desc = rawOrder === 'descending' || rawOrder === 'desc' || rawOrder === -1 || rawOrder === false;
        arr.items.sort((x, y) => {
          if (typeof x === 'string' && typeof y === 'string') {
            return desc ? y.localeCompare(x) : x.localeCompare(y);
          }
          const nx = Number(x);
          const ny = Number(y);
          const fx = Number.isFinite(nx);
          const fy = Number.isFinite(ny);
          if (!fx && !fy) return 0;
          if (!fx) return 1;
          if (!fy) return -1;
          return desc ? ny - nx : nx - ny;
        });
        return pos[0];
      }
      case BuiltinId.ARRAY_INCLUDES: {
        const arr = host.requireArray(pos[0]);
        const target = pos[1];
        return arr.items.some((x) => x === target || (typeof x === 'number' && typeof target === 'number' && Number.isNaN(x) && Number.isNaN(target)));
      }
      case BuiltinId.ARRAY_INDEXOF: {
        const arr = host.requireArray(pos[0]);
        const target = pos[1];
        for (let i = 0; i < arr.items.length; i++) {
          const x = arr.items[i];
          if (x === target || (typeof x === 'number' && typeof target === 'number' && Number.isNaN(x) && Number.isNaN(target))) {
            return i;
          }
        }
        return -1;
      }
      case BuiltinId.ARRAY_MIN: {
        const arr = host.requireArray(pos[0]);
        const nth = Math.max(0, Math.floor(Number(pos[1] ?? 0)));
        const nums = arr.items.map((v) => Number(v)).filter((v) => Number.isFinite(v));
        if (nth >= nums.length) return Number.NaN;
        nums.sort((x, y) => x - y);
        return nums[nth];
      }
      case BuiltinId.ARRAY_MAX: {
        const arr = host.requireArray(pos[0]);
        const nth = Math.max(0, Math.floor(Number(pos[1] ?? 0)));
        const nums = arr.items.map((v) => Number(v)).filter((v) => Number.isFinite(v));
        if (nth >= nums.length) return Number.NaN;
        nums.sort((x, y) => y - x);
        return nums[nth];
      }
      case BuiltinId.ARRAY_SUM: {
        const arr = host.requireArray(pos[0]);
        if (arr.items.length === 0) return 0;
        let sum = 0;
        let finite = 0;
        for (const v of arr.items) {
          const n = Number(v);
          if (Number.isFinite(n)) {
            sum += n;
            finite++;
          }
        }
        return finite > 0 ? sum : Number.NaN;
      }
      case BuiltinId.ARRAY_AVG: {
        const arr = host.requireArray(pos[0]);
        let sum = 0;
        let finite = 0;
        for (const v of arr.items) {
          const n = Number(v);
          if (Number.isFinite(n)) {
            sum += n;
            finite++;
          }
        }
        return finite > 0 ? sum / finite : Number.NaN;
      }
      case BuiltinId.ARRAY_MEDIAN: {
        const arr = host.requireArray(pos[0]);
        const nums = arr.items.map((v) => Number(v)).filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
        if (nums.length === 0) return Number.NaN;
        const mid = Math.floor(nums.length / 2);
        return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
      }
      case BuiltinId.ARRAY_STDEV: {
        const arr = host.requireArray(pos[0]);
        const biased = pos[1] !== undefined ? Boolean(pos[1]) : true;
        const nums = arr.items.map((v) => Number(v)).filter((v) => Number.isFinite(v));
        if (nums.length === 0) return Number.NaN;
        let sum = 0;
        for (const n of nums) sum += n;
        const mean = sum / nums.length;
        let sq = 0;
        for (const n of nums) sq += (n - mean) * (n - mean);
        const denom = biased ? nums.length : Math.max(1, nums.length - 1);
        return Math.sqrt(sq / denom);
      }
      case BuiltinId.ARRAY_PERCENTILE: {
        const arr = host.requireArray(pos[0]);
        const pct = clampNum(Number(pos[1]), 0, 100);
        const nums = arr.items.map((v) => Number(v)).filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
        if (nums.length === 0) return Number.NaN;
        if (nums.length === 1) return nums[0];
        const idx = (pct / 100) * (nums.length - 1);
        const lo = Math.floor(idx);
        const hi = Math.ceil(idx);
        const frac = idx - lo;
        return nums[lo] * (1 - frac) + nums[hi] * frac;
      }

      // ── Collections: map.* (10) ────────────────────────────────────────────
      case BuiltinId.MAP_NEW:
        return host.allocateMap();
      case BuiltinId.MAP_PUT: {
        const map = host.requireMap(pos[0]);
        const k = String(pos[1]);
        const prev = map.has(k) ? map.get(k) : Number.NaN;
        if (!map.has(k)) host.checkAdditionalCapacity(0, 1, 32);
        map.set(k, pos[2]);
        return prev;
      }
      case BuiltinId.MAP_GET: {
        const map = host.requireMap(pos[0]);
        const k = String(pos[1]);
        return map.has(k) ? map.get(k) : Number.NaN;
      }
      case BuiltinId.MAP_REMOVE: {
        const map = host.requireMap(pos[0]);
        const k = String(pos[1]);
        if (!map.has(k)) return Number.NaN;
        const prev = map.get(k);
        map.delete(k);
        return prev;
      }
      case BuiltinId.MAP_CONTAINS: {
        const map = host.requireMap(pos[0]);
        return map.has(String(pos[1]));
      }
      case BuiltinId.MAP_KEYS: {
        const map = host.requireMap(pos[0]);
        return host.allocateArray('string', Array.from(map.keys()));
      }
      case BuiltinId.MAP_VALUES: {
        const map = host.requireMap(pos[0]);
        return host.allocateArray('any', Array.from(map.values()));
      }
      case BuiltinId.MAP_SIZE:
        return host.requireMap(pos[0]).size;
      case BuiltinId.MAP_CLEAR:
        host.requireMap(pos[0]).clear();
        return null;
      case BuiltinId.MAP_COPY:
        return host.allocateMap(host.requireMap(pos[0]));

      // ── Collections: matrix.* (11) ─────────────────────────────────────────
      case BuiltinId.MATRIX_NEW: {
        const rows = Math.floor(Number(pos[0] ?? 0));
        const cols = Math.floor(Number(pos[1] ?? 0));
        const init = pos[2] !== undefined ? Number(pos[2]) : 0;
        if (rows < 0 || cols < 0) throw new HeapLimitError(`Negative matrix dimensions ${rows}x${cols}`);
        const data = new Array<number>(rows * cols).fill(init);
        return host.allocateMatrix(rows, cols, data);
      }
      case BuiltinId.MATRIX_ROWS:
        return host.requireMatrix(pos[0]).rows;
      case BuiltinId.MATRIX_COLUMNS:
        return host.requireMatrix(pos[0]).cols;
      case BuiltinId.MATRIX_GET: {
        const mat = host.requireMatrix(pos[0]);
        const r = Math.trunc(Number(pos[1]));
        const c = Math.trunc(Number(pos[2]));
        if (r < 0 || r >= mat.rows || c < 0 || c >= mat.cols) return Number.NaN;
        return mat.data[r * mat.cols + c];
      }
      case BuiltinId.MATRIX_SET: {
        const mat = host.requireMatrix(pos[0]);
        const r = Math.trunc(Number(pos[1]));
        const c = Math.trunc(Number(pos[2]));
        if (r < 0 || r >= mat.rows || c < 0 || c >= mat.cols) {
          throw new HeapLimitError(`matrix.set (${r},${c}) out of bounds (${mat.rows}x${mat.cols})`);
        }
        const val = Number(pos[3]);
        mat.data[r * mat.cols + c] = val;
        return val;
      }
      case BuiltinId.MATRIX_FILL: {
        const mat = host.requireMatrix(pos[0]);
        const val = Number(pos[1]);
        const r0 = Math.max(0, Math.floor(Number(pos[2] ?? 0)));
        const r1 = Math.min(mat.rows, Math.floor(Number(pos[3] ?? mat.rows)));
        const c0 = Math.max(0, Math.floor(Number(pos[4] ?? 0)));
        const c1 = Math.min(mat.cols, Math.floor(Number(pos[5] ?? mat.cols)));
        for (let r = r0; r < r1; r++) {
          for (let c = c0; c < c1; c++) {
            mat.data[r * mat.cols + c] = val;
          }
        }
        return null;
      }
      case BuiltinId.MATRIX_COPY: {
        const mat = host.requireMatrix(pos[0]);
        return host.allocateMatrix(mat.rows, mat.cols, mat.data.slice());
      }
      case BuiltinId.MATRIX_TRANSPOSE: {
        const mat = host.requireMatrix(pos[0]);
        const out = new Array<number>(mat.rows * mat.cols);
        for (let r = 0; r < mat.rows; r++) {
          for (let c = 0; c < mat.cols; c++) {
            out[c * mat.rows + r] = mat.data[r * mat.cols + c];
          }
        }
        return host.allocateMatrix(mat.cols, mat.rows, out);
      }
      case BuiltinId.MATRIX_MULT: {
        const m1 = host.requireMatrix(pos[0]);
        const m2 = host.requireMatrix(pos[1]);
        if (m1.cols !== m2.rows) {
          throw new HeapLimitError(`matrix.mult dimension mismatch: ${m1.rows}x${m1.cols} * ${m2.rows}x${m2.cols}`);
        }
        const out = new Array<number>(m1.rows * m2.cols);
        for (let i = 0; i < m1.rows; i++) {
          for (let j = 0; j < m2.cols; j++) {
            let acc = 0;
            for (let k = 0; k < m1.cols; k++) {
              acc += m1.data[i * m1.cols + k] * m2.data[k * m2.cols + j];
            }
            out[i * m2.cols + j] = acc;
          }
        }
        return host.allocateMatrix(m1.rows, m2.cols, out);
      }
      case BuiltinId.MATRIX_SUM: {
        const mat = host.requireMatrix(pos[0]);
        let sum = 0;
        let finite = 0;
        for (const v of mat.data) {
          if (Number.isFinite(v)) {
            sum += v;
            finite++;
          }
        }
        return finite > 0 ? sum : Number.NaN;
      }
      case BuiltinId.MATRIX_AVG: {
        const mat = host.requireMatrix(pos[0]);
        let sum = 0;
        let finite = 0;
        for (const v of mat.data) {
          if (Number.isFinite(v)) {
            sum += v;
            finite++;
          }
        }
        return finite > 0 ? sum / finite : Number.NaN;
      }

      // ── Visuals & Drawings ─────────────────────────────────────────────────
      case BuiltinId.PLOT: {
        const value = Number(named.series ?? named.x ?? pos[0]);
        let series = host.plotsBySlot[taSlot];
        if (!series) {
          const id = `plot:${taSlot}`;
          const rawDefaultColor = named.color !== undefined ? named.color : pos[2];
          const color = toColorArgString(rawDefaultColor);
          series = {
            id,
            title: String(named.title ?? pos[1] ?? `Plot ${taSlot + 1}`),
            style: String(named.style ?? 'line') as Rx5PlotStyle,
            color,
            lineWidth: Number(named.linewidth ?? 2),
            overlay: host.defaultOverlay,
            paneIndex,
            hasPointColors: false,
            points: [],
          };
          host.plotsBySlot[taSlot] = series;
          host.plotsByKey.set(id, series);
          host.plotOrderSlots.push(taSlot);
        }
        if (Number.isFinite(value)) {
          const rawColor = named.color ?? pos[2];
          const colorStr = toColorArgString(rawColor);
          const ptColor = colorStr !== undefined && colorStr !== series.color ? colorStr : undefined;
          if (ptColor !== undefined) series.hasPointColors = true;
          const pts = series.points;
          if (pts.length > 0 && pts[pts.length - 1].time === host.currentBar.time) {
            pts[pts.length - 1].value = value;
            if (ptColor !== undefined || pts[pts.length - 1].color !== undefined) pts[pts.length - 1].color = ptColor;
          } else {
            pts.push(ptColor !== undefined ? { time: host.currentBar.time, value, color: ptColor } : { time: host.currentBar.time, value });
          }
        }
        return series.id;
      }
      case BuiltinId.HLINE: {
        const price = Number(named.price ?? pos[0]);
        let hl = host.hlinesBySlot[taSlot];
        if (!hl) {
          const id = `hline:${taSlot}`;
          hl = {
            id,
            title: String(named.title ?? pos[1] ?? `Level ${taSlot + 1}`),
            price,
            color: toColorArgString(named.color),
            lineStyle: String(named.linestyle ?? 'dashed') as HLineOutput['lineStyle'],
            lineWidth: Number(named.linewidth ?? 1),
            paneIndex,
          };
          host.hlinesBySlot[taSlot] = hl;
          host.hlinesByKey.set(id, hl);
        } else {
          hl.price = price;
        }
        return hl.id;
      }
      case BuiltinId.PLOT_SHAPE: {
        const cond = Boolean(named.series ?? pos[0]);
        if (!cond) return false;
        const rawShape = String(named.shape ?? named.style ?? pos[2] ?? 'arrow_up');
        const shape: MarkerOutput['shape'] =
          rawShape === 'arrow_up' || rawShape === 'arrowUp' || rawShape === 'shape.triangleup' || rawShape === 'triangleup'
            ? 'arrowUp'
            : rawShape === 'arrow_down' || rawShape === 'arrowDown' || rawShape === 'shape.triangledown' || rawShape === 'triangledown'
              ? 'arrowDown'
              : rawShape === 'square' || rawShape === 'shape.square'
                ? 'square'
                : 'circle';
        const rawLoc = String(named.location ?? 'belowbar');
        const position: MarkerOutput['position'] =
          rawLoc === 'abovebar' || rawLoc === 'aboveBar' || rawLoc === 'location.abovebar'
            ? 'aboveBar'
            : rawLoc === 'inbar' || rawLoc === 'inBar' || rawLoc === 'location.inbar'
              ? 'inBar'
              : 'belowBar';
        host.markers.push({
          id: `m_${taSlot}_${host.currentBar.time}`,
          time: host.currentBar.time,
          position,
          shape,
          color: toColorArgString(named.color),
          text: named.text !== undefined ? String(named.text) : undefined,
          size: named.size !== undefined ? Number(named.size) : 1,
        });
        fifoCapArray(host.markers, MAX_MARKERS);
        return true;
      }
      case BuiltinId.FILL: {
        const plot1Id = String(named.plot1 ?? pos[0] ?? '');
        const plot2Id = String(named.plot2 ?? pos[1] ?? '');
        const id = `fill:${taSlot}`;
        host.fillsBySlot.set(id, {
          id,
          plot1Id,
          plot2Id,
          color: toColorArgString(named.color !== undefined ? named.color : pos[2]),
          title: named.title !== undefined ? String(named.title) : pos[3] !== undefined ? String(pos[3]) : undefined,
          paneIndex,
        });
        return id;
      }
      case BuiltinId.BGCOLOR: {
        const raw = named.color ?? pos[0];
        if (raw === undefined || raw === null || raw === 'token:transparent' || (typeof raw === 'number' && !Number.isFinite(raw))) {
          return null;
        }
        const id = `bg:${taSlot}`;
        let bg = host.bgColorsBySlot.get(id);
        if (!bg) {
          bg = { id, paneIndex, points: [] };
          host.bgColorsBySlot.set(id, bg);
        }
        const pt: BgColorPointOutput = { time: host.currentBar.time, color: String(raw) };
        if (bg.points.length > 0 && bg.points[bg.points.length - 1].time === host.currentBar.time) {
          bg.points[bg.points.length - 1] = pt;
        } else {
          bg.points.push(pt);
        }
        return id;
      }
      case BuiltinId.BARCOLOR: {
        const raw = named.color ?? pos[0];
        if (raw === undefined || raw === null || raw === 'token:transparent' || (typeof raw === 'number' && !Number.isFinite(raw))) {
          return null;
        }
        if (!host.barColorOutput) {
          host.barColorOutput = { id: 'barcolor:0', points: [] };
        }
        const pt: BarColorPointOutput = { time: host.currentBar.time, color: String(raw) };
        const pts = host.barColorOutput.points;
        if (pts.length > 0 && pts[pts.length - 1].time === host.currentBar.time) {
          pts[pts.length - 1] = pt;
        } else {
          pts.push(pt);
        }
        return host.barColorOutput.id;
      }
      case BuiltinId.ALERT: {
        const title = String(named.title ?? pos[0] ?? 'Orrnn Alert');
        const message = String(named.message ?? pos[1] ?? title);
        host.alerts.push({ id: `al_${taSlot}_${host.currentBar.time}`, title, message, time: host.currentBar.time });
        fifoCapArray(host.alerts, MAX_ALERTS);
        return true;
      }

      // ── Box Lifecycle ──────────────────────────────────────────────────────
      case BuiltinId.BOX_NEW:
      case BuiltinId.DRAW_BOX: {
        let id: string;
        let off = 0;
        if (builtinId === BuiltinId.BOX_NEW) {
          id = named.id !== undefined ? String(named.id) : `box:${++host.drawSeq}`;
        } else if (named.id !== undefined) {
          id = String(named.id);
        } else if (typeof pos[0] === 'string') {
          id = pos[0];
          off = 1;
        } else {
          id = `box:${taSlot}`;
        }
        const box: BoxOutput = {
          id,
          leftTime: Number(named.left ?? pos[off] ?? host.currentBar.time),
          topPrice: Number(named.top ?? pos[off + 1] ?? host.currentBar.high),
          rightTime: Number(named.right ?? pos[off + 2] ?? host.currentBar.time),
          bottomPrice: Number(named.bottom ?? pos[off + 3] ?? host.currentBar.low),
          borderColor: toColorArgString(named.border_color !== undefined ? named.border_color : pos[off + 4]),
          borderWidth:
            named.border_width !== undefined
              ? Number(named.border_width)
              : pos[off + 5] !== undefined
                ? Number(pos[off + 5])
                : 1,
          borderStyle: (named.border_style ?? pos[off + 6]) as BoxOutput['borderStyle'],
          extend: (named.extend ?? pos[off + 7]) as BoxOutput['extend'],
          bgColor: toColorArgString(
            named.bgcolor !== undefined ? named.bgcolor : named.bg_color !== undefined ? named.bg_color : pos[off + 8],
          ),
          text:
            named.text !== undefined
              ? String(named.text)
              : pos[off + 9] !== undefined
                ? String(pos[off + 9])
                : undefined,
          textSize: (named.text_size ?? pos[off + 10]) as BoxOutput['textSize'],
          textColor: toColorArgString(
            named.text_color !== undefined
              ? named.text_color
              : named.textcolor !== undefined
                ? named.textcolor
                : pos[off + 11],
          ),
          textHAlign: (named.text_halign ?? pos[off + 12]) as BoxOutput['textHAlign'],
          textVAlign: (named.text_valign ?? pos[off + 13]) as BoxOutput['textVAlign'],
          paneIndex,
        };
        host.boxesById.set(id, box);
        fifoCapMap(host.boxesById, MAX_BOXES);
        return id;
      }
      case BuiltinId.BOX_DELETE:
        if (typeof pos[0] === 'string') host.boxesById.delete(pos[0]);
        return null;
      case BuiltinId.BOX_COPY: {
        const src = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (!src) return null;
        const copyId = `box:${++host.drawSeq}`;
        host.boxesById.set(copyId, { ...src, id: copyId });
        fifoCapMap(host.boxesById, MAX_BOXES);
        return copyId;
      }
      case BuiltinId.BOX_SET_LEFT: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.leftTime = Number(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_RIGHT: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.rightTime = Number(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_TOP: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.topPrice = Number(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_BOTTOM: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.bottomPrice = Number(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_LEFTTOP: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) {
          b.leftTime = Number(pos[1]);
          b.topPrice = Number(pos[2]);
        }
        return null;
      }
      case BuiltinId.BOX_SET_RIGHTBOTTOM: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) {
          b.rightTime = Number(pos[1]);
          b.bottomPrice = Number(pos[2]);
        }
        return null;
      }
      case BuiltinId.BOX_SET_BGCOLOR: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.bgColor = toColorArgString(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_BORDER_COLOR: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.borderColor = toColorArgString(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_BORDER_WIDTH: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.borderWidth = Number(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_BORDER_STYLE: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.borderStyle = String(pos[1]) as BoxOutput['borderStyle'];
        return null;
      }
      case BuiltinId.BOX_SET_EXTEND: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.extend = String(pos[1]) as BoxOutput['extend'];
        return null;
      }
      case BuiltinId.BOX_SET_TEXT: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.text = String(pos[1]);
        return null;
      }
      case BuiltinId.BOX_SET_TEXT_COLOR: {
        const b = typeof pos[0] === 'string' ? host.boxesById.get(pos[0]) : undefined;
        if (b) b.textColor = toColorArgString(pos[1]);
        return null;
      }
      case BuiltinId.BOX_GET_TOP:
        return (typeof pos[0] === 'string' ? host.boxesById.get(pos[0])?.topPrice : undefined) ?? Number.NaN;
      case BuiltinId.BOX_GET_BOTTOM:
        return (typeof pos[0] === 'string' ? host.boxesById.get(pos[0])?.bottomPrice : undefined) ?? Number.NaN;
      case BuiltinId.BOX_GET_LEFT:
        return (typeof pos[0] === 'string' ? host.boxesById.get(pos[0])?.leftTime : undefined) ?? Number.NaN;
      case BuiltinId.BOX_GET_RIGHT:
        return (typeof pos[0] === 'string' ? host.boxesById.get(pos[0])?.rightTime : undefined) ?? Number.NaN;

      // ── Line Lifecycle ─────────────────────────────────────────────────────
      case BuiltinId.LINE_NEW:
      case BuiltinId.DRAW_LINE: {
        let id: string;
        let off = 0;
        if (builtinId === BuiltinId.LINE_NEW) {
          id = named.id !== undefined ? String(named.id) : `line:${++host.drawSeq}`;
        } else if (named.id !== undefined) {
          id = String(named.id);
        } else if (typeof pos[0] === 'string') {
          id = pos[0];
          off = 1;
        } else {
          id = `line:${taSlot}`;
        }
        const line: LineOutput = {
          id,
          x1Time: Number(named.x1 ?? pos[off] ?? host.currentBar.time),
          y1Price: Number(named.y1 ?? pos[off + 1] ?? host.currentBar.close),
          x2Time: Number(named.x2 ?? pos[off + 2] ?? host.currentBar.time),
          y2Price: Number(named.y2 ?? pos[off + 3] ?? host.currentBar.close),
          extend: String(named.extend ?? pos[off + 4] ?? 'none') as LineOutput['extend'],
          color: toColorArgString(named.color !== undefined ? named.color : pos[off + 5]),
          style: String(named.style ?? pos[off + 6] ?? 'solid') as LineOutput['style'],
          width: Number(named.width ?? pos[off + 7] ?? 1),
          paneIndex,
        };
        host.linesById.set(id, line);
        fifoCapMap(host.linesById, MAX_LINES);
        return id;
      }
      case BuiltinId.LINE_DELETE:
        if (typeof pos[0] === 'string') host.linesById.delete(pos[0]);
        return null;
      case BuiltinId.LINE_COPY: {
        const src = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (!src) return null;
        const copyId = `line:${++host.drawSeq}`;
        host.linesById.set(copyId, { ...src, id: copyId });
        fifoCapMap(host.linesById, MAX_LINES);
        return copyId;
      }
      case BuiltinId.LINE_SET_XY1: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) {
          l.x1Time = Number(pos[1]);
          l.y1Price = Number(pos[2]);
        }
        return null;
      }
      case BuiltinId.LINE_SET_XY2: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) {
          l.x2Time = Number(pos[1]);
          l.y2Price = Number(pos[2]);
        }
        return null;
      }
      case BuiltinId.LINE_SET_X1: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.x1Time = Number(pos[1]);
        return null;
      }
      case BuiltinId.LINE_SET_Y1: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.y1Price = Number(pos[1]);
        return null;
      }
      case BuiltinId.LINE_SET_X2: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.x2Time = Number(pos[1]);
        return null;
      }
      case BuiltinId.LINE_SET_Y2: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.y2Price = Number(pos[1]);
        return null;
      }
      case BuiltinId.LINE_SET_COLOR: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.color = toColorArgString(pos[1]);
        return null;
      }
      case BuiltinId.LINE_SET_WIDTH: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.width = Number(pos[1]);
        return null;
      }
      case BuiltinId.LINE_SET_STYLE: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.style = String(pos[1]) as LineOutput['style'];
        return null;
      }
      case BuiltinId.LINE_SET_EXTEND: {
        const l = typeof pos[0] === 'string' ? host.linesById.get(pos[0]) : undefined;
        if (l) l.extend = String(pos[1]) as LineOutput['extend'];
        return null;
      }
      case BuiltinId.LINE_GET_X1:
        return (typeof pos[0] === 'string' ? host.linesById.get(pos[0])?.x1Time : undefined) ?? Number.NaN;
      case BuiltinId.LINE_GET_Y1:
        return (typeof pos[0] === 'string' ? host.linesById.get(pos[0])?.y1Price : undefined) ?? Number.NaN;
      case BuiltinId.LINE_GET_X2:
        return (typeof pos[0] === 'string' ? host.linesById.get(pos[0])?.x2Time : undefined) ?? Number.NaN;
      case BuiltinId.LINE_GET_Y2:
        return (typeof pos[0] === 'string' ? host.linesById.get(pos[0])?.y2Price : undefined) ?? Number.NaN;

      // ── Label Lifecycle ────────────────────────────────────────────────────
      case BuiltinId.LABEL_NEW:
      case BuiltinId.DRAW_LABEL: {
        let id: string;
        let off = 0;
        if (builtinId === BuiltinId.LABEL_NEW) {
          id = named.id !== undefined ? String(named.id) : `label:${++host.drawSeq}`;
        } else if (named.id !== undefined) {
          id = String(named.id);
        } else if (typeof pos[0] === 'string') {
          id = pos[0];
          off = 1;
        } else {
          id = `label:${taSlot}`;
        }
        const label: LabelOutput = {
          id,
          time: Number(named.x ?? named.time ?? pos[off] ?? host.currentBar.time),
          price: Number(named.y ?? named.price ?? pos[off + 1] ?? host.currentBar.close),
          text: String(named.text ?? pos[off + 2] ?? ''),
          color: toColorArgString(named.color !== undefined ? named.color : pos[off + 3]),
          style: String(named.style ?? pos[off + 4] ?? 'label_up') as LabelOutput['style'],
          textColor: toColorArgString(
            named.textcolor !== undefined
              ? named.textcolor
              : named.text_color !== undefined
                ? named.text_color
                : pos[off + 5],
          ),
          size: (named.size ?? pos[off + 6]) as LabelOutput['size'],
          paneIndex,
        };
        host.labelsById.set(id, label);
        fifoCapMap(host.labelsById, MAX_LABELS);
        return id;
      }
      case BuiltinId.LABEL_DELETE:
        if (typeof pos[0] === 'string') host.labelsById.delete(pos[0]);
        return null;
      case BuiltinId.LABEL_COPY: {
        const src = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (!src) return null;
        const copyId = `label:${++host.drawSeq}`;
        host.labelsById.set(copyId, { ...src, id: copyId });
        fifoCapMap(host.labelsById, MAX_LABELS);
        return copyId;
      }
      case BuiltinId.LABEL_SET_XY: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) {
          lb.time = Number(pos[1]);
          lb.price = Number(pos[2]);
        }
        return null;
      }
      case BuiltinId.LABEL_SET_X: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) lb.time = Number(pos[1]);
        return null;
      }
      case BuiltinId.LABEL_SET_Y: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) lb.price = Number(pos[1]);
        return null;
      }
      case BuiltinId.LABEL_SET_TEXT: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) lb.text = String(pos[1]);
        return null;
      }
      case BuiltinId.LABEL_SET_COLOR: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) lb.color = toColorArgString(pos[1]);
        return null;
      }
      case BuiltinId.LABEL_SET_TEXT_COLOR: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) lb.textColor = toColorArgString(pos[1]);
        return null;
      }
      case BuiltinId.LABEL_SET_STYLE: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) lb.style = String(pos[1]) as LabelOutput['style'];
        return null;
      }
      case BuiltinId.LABEL_SET_SIZE: {
        const lb = typeof pos[0] === 'string' ? host.labelsById.get(pos[0]) : undefined;
        if (lb) lb.size = String(pos[1]) as LabelOutput['size'];
        return null;
      }
      case BuiltinId.LABEL_GET_X:
        return (typeof pos[0] === 'string' ? host.labelsById.get(pos[0])?.time : undefined) ?? Number.NaN;
      case BuiltinId.LABEL_GET_Y:
        return (typeof pos[0] === 'string' ? host.labelsById.get(pos[0])?.price : undefined) ?? Number.NaN;
      case BuiltinId.LABEL_GET_TEXT:
        return (typeof pos[0] === 'string' ? host.labelsById.get(pos[0])?.text : undefined) ?? '';

      // ── Table Lifecycle ────────────────────────────────────────────────────
      case BuiltinId.TABLE_NEW:
      case BuiltinId.DRAW_TABLE: {
        const posNames = new Set(['top_left', 'top_right', 'bottom_left', 'bottom_right', 'middle_right']);
        let id: string;
        let off = 0;
        if (builtinId === BuiltinId.TABLE_NEW) {
          id = named.id !== undefined ? String(named.id) : `table:${++host.drawSeq}`;
        } else if (named.id !== undefined) {
          id = String(named.id);
        } else if (typeof pos[0] === 'string' && !posNames.has(pos[0])) {
          id = pos[0];
          off = 1;
        } else {
          id = 'table_0';
        }
        const existing = host.tablesById.get(id);
        const table: TableOutput = existing ?? {
          id,
          position: 'top_right',
          columns: 2,
          rows: 2,
          cells: [],
          paneIndex,
        };
        table.position = String(named.position ?? pos[off] ?? table.position) as TableOutput['position'];
        table.columns = Math.max(1, Math.floor(Number(named.columns ?? pos[off + 1] ?? table.columns)));
        table.rows = Math.max(1, Math.floor(Number(named.rows ?? pos[off + 2] ?? table.rows)));
        if (named.bgcolor !== undefined) table.bgColor = toColorArgString(named.bgcolor);
        else if (named.bg_color !== undefined) table.bgColor = toColorArgString(named.bg_color);
        if (named.border_color !== undefined) table.borderColor = toColorArgString(named.border_color);
        host.tablesById.set(id, table);
        fifoCapMap(host.tablesById, MAX_TABLES);
        return id;
      }
      case BuiltinId.TABLE_DELETE:
        if (typeof pos[0] === 'string') host.tablesById.delete(pos[0]);
        return null;
      case BuiltinId.DRAW_TABLE_CELL: {
        const id = String(named.id ?? pos[0] ?? 'table_0');
        let table = host.tablesById.get(id);
        if (!table) {
          table = { id, position: 'top_right', columns: 2, rows: 2, cells: [], paneIndex };
          host.tablesById.set(id, table);
          fifoCapMap(host.tablesById, MAX_TABLES);
        }
        const col = Math.max(0, Math.floor(Number(named.col ?? named.column ?? pos[1] ?? 0)));
        const row = Math.max(0, Math.floor(Number(named.row ?? pos[2] ?? 0)));
        if (col + 1 > table.columns) table.columns = col + 1;
        if (row + 1 > table.rows) table.rows = row + 1;
        const text = String(named.text ?? pos[3] ?? '');
        const textColor = toColorArgString(
          named.text_color !== undefined
            ? named.text_color
            : named.textcolor !== undefined
              ? named.textcolor
              : pos[4],
        );
        const bgColor = toColorArgString(
          named.bgcolor !== undefined
            ? named.bgcolor
            : named.bg_color !== undefined
              ? named.bg_color
              : pos[5],
        );
        const idx = table.cells.findIndex((c) => c.col === col && c.row === row);
        if (idx >= 0) {
          table.cells[idx] = { col, row, text, textColor, bgColor };
        } else {
          table.cells.push({ col, row, text, textColor, bgColor });
        }
        return id;
      }

      // ── Polyline & Chart Points ────────────────────────────────────────────
      case BuiltinId.CHART_POINT_NEW: {
        const time = Number(named.time ?? pos[0] ?? host.currentBar.time);
        const price = Number(named.price ?? pos[1] ?? host.currentBar.close);
        return { time, price };
      }
      case BuiltinId.POLYLINE_NEW:
      case BuiltinId.DRAW_POLYLINE: {
        const id =
          builtinId === BuiltinId.POLYLINE_NEW
            ? named.id !== undefined
              ? String(named.id)
              : `poly:${++host.drawSeq}`
            : String(named.id ?? `poly:${taSlot}`);
        const ptsArg = named.points ?? pos[0];
        const rawPts =
          typeof ptsArg === 'string' && ptsArg.startsWith('__arr:')
            ? (host.arrays.get(ptsArg)?.items ?? [])
            : Array.isArray(ptsArg)
              ? ptsArg
              : [];
        const points: PolylinePointOutput[] = [];
        for (const item of rawPts) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const ptObj = item as Record<string, unknown>;
            points.push({ time: Number(ptObj.time ?? host.currentBar.time), price: Number(ptObj.price ?? 0) });
          } else if (Array.isArray(item)) {
            points.push({ time: Number(item[0] ?? host.currentBar.time), price: Number(item[1] ?? 0) });
          }
        }
        host.polylinesById.set(id, {
          id,
          points,
          curved: named.curved !== undefined ? Boolean(named.curved) : pos[1] !== undefined ? Boolean(pos[1]) : false,
          closed: named.closed !== undefined ? Boolean(named.closed) : pos[2] !== undefined ? Boolean(pos[2]) : false,
          lineColor: toColorArgString(named.line_color !== undefined ? named.line_color : pos[3]),
          fillColor: toColorArgString(named.fill_color !== undefined ? named.fill_color : pos[4]),
          lineWidth: Number(named.line_width ?? pos[5] ?? 1),
          lineStyle: String(named.line_style ?? pos[6] ?? 'solid') as PolylineOutput['lineStyle'],
          paneIndex,
        });
        fifoCapMap(host.polylinesById, MAX_POLYLINES);
        return id;
      }
      case BuiltinId.POLYLINE_DELETE:
        if (typeof pos[0] === 'string') host.polylinesById.delete(pos[0]);
        return null;

      // ── Unified Drawing Lifecycle ──────────────────────────────────────────
      case BuiltinId.DRAW_DELETE: {
        const h = typeof pos[0] === 'string' ? pos[0] : '';
        if (!h) return null;
        host.boxesById.delete(h);
        host.linesById.delete(h);
        host.labelsById.delete(h);
        host.tablesById.delete(h);
        host.polylinesById.delete(h);
        host.fillsBySlot.delete(h);
        return null;
      }
      case BuiltinId.DRAW_DELETE_ALL: {
        host.clearDrawSlotCaches();
        const kind = pos[0] !== undefined ? String(pos[0]).toLowerCase() : 'all';
        if (kind === 'all' || kind === 'box' || kind === 'boxes') host.boxesById.clear();
        if (kind === 'all' || kind === 'line' || kind === 'lines') host.linesById.clear();
        if (kind === 'all' || kind === 'label' || kind === 'labels') host.labelsById.clear();
        if (kind === 'all' || kind === 'table' || kind === 'tables') host.tablesById.clear();
        if (kind === 'all' || kind === 'polyline' || kind === 'polylines' || kind === 'poly') host.polylinesById.clear();
        if (kind === 'all' || kind === 'fill' || kind === 'fills') host.fillsBySlot.clear();
        return null;
      }
      case BuiltinId.DRAW_COPY: {
        const h = typeof pos[0] === 'string' ? pos[0] : '';
        if (!h) return null;
        const b = host.boxesById.get(h);
        if (b) {
          const id = `box:${++host.drawSeq}`;
          host.boxesById.set(id, { ...b, id });
          fifoCapMap(host.boxesById, MAX_BOXES);
          return id;
        }
        const l = host.linesById.get(h);
        if (l) {
          const id = `line:${++host.drawSeq}`;
          host.linesById.set(id, { ...l, id });
          fifoCapMap(host.linesById, MAX_LINES);
          return id;
        }
        const lb = host.labelsById.get(h);
        if (lb) {
          const id = `label:${++host.drawSeq}`;
          host.labelsById.set(id, { ...lb, id });
          fifoCapMap(host.labelsById, MAX_LABELS);
          return id;
        }
        return null;
      }

      default:
        throw new SignatureVerificationError(`Unsupported VM builtin '${fnName}'`);
    }
}
