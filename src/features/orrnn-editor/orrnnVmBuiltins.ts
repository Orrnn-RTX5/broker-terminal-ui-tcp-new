/* Copyright (c) 2026 Orrnn */

import { timeframeToSeconds } from './orrnnCompilerCore';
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
  type AccountStateInput,
  type AlertOutput,
  type BarColorOutput,
  type BarColorPointOutput,
  type BarInput,
  type BgColorOutput,
  type BgColorPointOutput,
  type BoxOutput,
  type FillOutput,
  type HistoryDealSnapshot,
  type HistoryOrderSnapshot,
  type HLineOutput,
  type LabelOutput,
  type LineOutput,
  type MarkerOutput,
  type OrderExecutionResult,
  type OrderIntentAction,
  type OrderIntentOutput,
  type PendingOrderSnapshot,
  type PlotSeriesOutput,
  type PolylineOutput,
  type PolylinePointOutput,
  type PositionSnapshot,
  type Rx5PlotStyle,
  type SymbolInfoInput,
  type TableOutput,
  type TradeEventInput,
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

  // M3: Multi-Symbol / Multi-TF Data & Symbol/Time Metadata
  REQUEST_SECURITY: 300,
  REQUEST_BARS: 301,
  REQUEST_TICK: 302,
  SYMBOL_NAME: 303,
  SYMBOL_BASE: 304,
  SYMBOL_QUOTE: 305,
  SYMBOL_TICK_SIZE: 306,
  SYMBOL_CONTRACT_SIZE: 307,
  SYMBOL_DIGITS: 308,
  SYMBOL_MIN_LOT: 309,
  SYMBOL_MAX_LOT: 310,
  SYMBOL_LOT_STEP: 311,
  SYMBOL_SPREAD: 312,
  SYMBOL_POINT: 328,
  SYMBOL_TICK_VALUE: 329,
  SYMBOL_STOPS_LEVEL: 330,
  SYMBOL_FREEZE_LEVEL: 331,
  SYMBOL_VOLUME_LIMIT: 332,
  SYMBOL_MARGIN_CURRENCY: 333,
  SYMBOL_CALC_MODE: 334,
  SYMBOL_SWAP_LONG: 335,
  SYMBOL_SWAP_SHORT: 336,
  SYMBOL_COMMISSION_PER_LOT: 337,
  SYMBOL_NORMALIZE_PRICE: 338,
  SYMBOL_NORMALIZE_VOLUME: 339,
  TF_CURRENT: 313,
  TF_IN_SECONDS: 314,
  TF_IS_INTRADAY: 315,
  TF_IS_DAILY: 316,
  TF_IS_WEEKLY: 317,
  TF_IS_MONTHLY: 318,
  TIME_YEAR: 319,
  TIME_MONTH: 320,
  TIME_DAY: 321,
  TIME_DAYOFWEEK: 322,
  TIME_HOUR: 323,
  TIME_MINUTE: 324,
  TIME_SECOND: 325,
  SESSION_IN_RANGE: 326,
  TIMER_NOW: 327,

  // M4: Ticket Enumeration, Account Metadata & Trade Events
  POS_TOTAL: 340,
  POS_TICKET: 341,
  POS_SYMBOL: 342,
  POS_SIDE: 343,
  POS_VOLUME: 344,
  POS_OPEN_PRICE: 345,
  POS_CURRENT_PRICE: 346,
  POS_SL: 347,
  POS_TP: 348,
  POS_PROFIT: 349,
  POS_SWAP: 350,
  POS_MAGIC: 351,
  POS_COMMENT: 352,
  POS_OPEN_TIME: 353,
  POS_LIST: 354,
  POS_TICKET_ID: 355,
  POS_COMMISSION: 356,
  POS_IS_OWNED: 357,
  POS_VERSION: 358,
  POS_SNAPSHOT_AGE_MS: 359,

  ORD_TOTAL: 360,
  ORD_TICKET: 361,
  ORD_SYMBOL: 362,
  ORD_TYPE: 363,
  ORD_VOLUME: 364,
  ORD_PRICE: 365,
  ORD_SL: 366,
  ORD_TP: 367,
  ORD_MAGIC: 368,
  ORD_COMMENT: 369,
  ORD_SETUP_TIME: 370,
  ORD_EXPIRATION: 371,
  ORD_LIST: 372,
  ORD_TICKET_ID: 373,

  ACCT_CURRENCY: 380,
  ACCT_LEVERAGE: 381,
  ACCT_MARGIN_LEVEL: 382,
  ACCT_IS_DEMO: 383,
  ACCT_IS_HEDGING: 384,
  ACCT_STOP_OUT_LEVEL: 385,
  ACCT_TRADE_ALLOWED: 386,
  ACCT_ALGO_ALLOWED: 387,

  TRADE_EVENT_TYPE: 390,
  TRADE_EVENT_TICKET: 391,
  TRADE_EVENT_SYMBOL: 392,
  TRADE_EVENT_VOLUME: 393,
  TRADE_EVENT_PRICE: 394,
  TRADE_EVENT_PROFIT: 395,
  TRADE_EVENT_COMMENT: 396,

  // OBC1 v2.2 Trading API 2.0: Basket, Execution Results, History & Calc
  BASKET_COUNT: 400,
  BASKET_VOLUME: 401,
  BASKET_PROFIT: 402,
  BASKET_NET_PROFIT: 403,
  BASKET_AVG_PRICE: 404,
  BASKET_HIGHEST_PRICE: 405,
  BASKET_LOWEST_PRICE: 406,
  BASKET_GROSS_VOLUME: 407,
  BASKET_NET_VOLUME: 408,
  BASKET_OLDEST_TICKET: 409,
  BASKET_WORST_LOSS_TICKET: 410,

  TRADE_LAST_INTENT_ID: 415,
  TRADE_RESULT_STATUS: 416,
  TRADE_RESULT_TICKET: 417,
  TRADE_RESULT_DEAL_TICKET: 418,
  TRADE_RESULT_FILLED_VOLUME: 419,
  TRADE_RESULT_REMAINING_VOLUME: 420,
  TRADE_RESULT_PRICE: 421,
  TRADE_RESULT_REJECT_CODE: 422,
  TRADE_RESULT_REJECT_REASON: 423,
  TRADE_RESULT_LATENCY_MS: 424,
  TRADE_CALC_MARGIN: 425,
  TRADE_CALC_PROFIT: 426,
  TRADE_CALC_LOTS_BY_RISK: 427,

  HIST_ORDER_TOTAL: 430,
  HIST_ORDER_TICKET: 431,
  HIST_ORDER_BY_COID: 432,
  HIST_ORDER_STATUS: 433,
  HIST_ORDER_FILLED_VOL: 434,
  HIST_ORDER_REM_VOL: 435,
  HIST_ORDER_PRICE: 436,
  HIST_ORDER_REJECT_CODE: 437,
  HIST_ORDER_REJECT_REASON: 438,
  HIST_DEAL_TOTAL: 440,
  HIST_DEAL_TICKET: 441,
  HIST_DEAL_SYMBOL: 442,
  HIST_DEAL_SIDE: 443,
  HIST_DEAL_VOLUME: 444,
  HIST_DEAL_PRICE: 445,
  HIST_DEAL_PROFIT: 446,
  HIST_DEAL_COMMISSION: 447,
  HIST_DEAL_SWAP: 448,
  HIST_DEAL_TIME: 449,
  HIST_DEAL_MAGIC: 450,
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

  // M3: Multi-Symbol / Multi-TF Data & Symbol/Time Metadata
  'request.security': BuiltinId.REQUEST_SECURITY,
  'request.bars': BuiltinId.REQUEST_BARS,
  'request.tick': BuiltinId.REQUEST_TICK,
  'syminfo.ticker': BuiltinId.SYMBOL_NAME,
  'symbol.name': BuiltinId.SYMBOL_NAME,
  'syminfo.basecurrency': BuiltinId.SYMBOL_BASE,
  'symbol.base_currency': BuiltinId.SYMBOL_BASE,
  'syminfo.currency': BuiltinId.SYMBOL_QUOTE,
  'symbol.quote_currency': BuiltinId.SYMBOL_QUOTE,
  'syminfo.mintick': BuiltinId.SYMBOL_TICK_SIZE,
  'symbol.tick_size': BuiltinId.SYMBOL_TICK_SIZE,
  'syminfo.pointvalue': BuiltinId.SYMBOL_CONTRACT_SIZE,
  'symbol.contract_size': BuiltinId.SYMBOL_CONTRACT_SIZE,
  'symbol.digits': BuiltinId.SYMBOL_DIGITS,
  'symbol.min_lot': BuiltinId.SYMBOL_MIN_LOT,
  'symbol.max_lot': BuiltinId.SYMBOL_MAX_LOT,
  'symbol.lot_step': BuiltinId.SYMBOL_LOT_STEP,
  'symbol.spread': BuiltinId.SYMBOL_SPREAD,
  'symbol.point': BuiltinId.SYMBOL_POINT,
  'symbol.tick_value': BuiltinId.SYMBOL_TICK_VALUE,
  'symbol.stops_level': BuiltinId.SYMBOL_STOPS_LEVEL,
  'symbol.freeze_level': BuiltinId.SYMBOL_FREEZE_LEVEL,
  'symbol.volume_limit': BuiltinId.SYMBOL_VOLUME_LIMIT,
  'symbol.margin_currency': BuiltinId.SYMBOL_MARGIN_CURRENCY,
  'symbol.calc_mode': BuiltinId.SYMBOL_CALC_MODE,
  'symbol.swap_long': BuiltinId.SYMBOL_SWAP_LONG,
  'symbol.swap_short': BuiltinId.SYMBOL_SWAP_SHORT,
  'symbol.commission_per_lot': BuiltinId.SYMBOL_COMMISSION_PER_LOT,
  'symbol.normalize_price': BuiltinId.SYMBOL_NORMALIZE_PRICE,
  'symbol.normalize_volume': BuiltinId.SYMBOL_NORMALIZE_VOLUME,
  'timeframe.period': BuiltinId.TF_CURRENT,
  'timeframe.current': BuiltinId.TF_CURRENT,
  'timeframe.in_seconds': BuiltinId.TF_IN_SECONDS,
  'timeframe.isintraday': BuiltinId.TF_IS_INTRADAY,
  'timeframe.isdaily': BuiltinId.TF_IS_DAILY,
  'timeframe.isweekly': BuiltinId.TF_IS_WEEKLY,
  'timeframe.ismonthly': BuiltinId.TF_IS_MONTHLY,
  'time.year': BuiltinId.TIME_YEAR,
  'time.month': BuiltinId.TIME_MONTH,
  'time.day': BuiltinId.TIME_DAY,
  'time.dayofweek': BuiltinId.TIME_DAYOFWEEK,
  'time.hour': BuiltinId.TIME_HOUR,
  'time.minute': BuiltinId.TIME_MINUTE,
  'time.second': BuiltinId.TIME_SECOND,
  'session.in_range': BuiltinId.SESSION_IN_RANGE,
  'timer.now': BuiltinId.TIMER_NOW,

  // M4 & OBC1 v2.2: Full EA Ticket Enumeration, Basket, Account, Trade Results & History
  'position.total': BuiltinId.POS_TOTAL,
  'position.list': BuiltinId.POS_LIST,
  'position.ticket': BuiltinId.POS_TICKET,
  'position.ticket_id': BuiltinId.POS_TICKET_ID,
  'position.ticket_str': BuiltinId.POS_TICKET_ID,
  'position.select_by_index': BuiltinId.POS_TICKET,
  'position.symbol': BuiltinId.POS_SYMBOL,
  'position.side': BuiltinId.POS_SIDE,
  'position.volume': BuiltinId.POS_VOLUME,
  'position.open_price': BuiltinId.POS_OPEN_PRICE,
  'position.current_price': BuiltinId.POS_CURRENT_PRICE,
  'position.sl': BuiltinId.POS_SL,
  'position.tp': BuiltinId.POS_TP,
  'position.profit': BuiltinId.POS_PROFIT,
  'position.swap': BuiltinId.POS_SWAP,
  'position.commission': BuiltinId.POS_COMMISSION,
  'position.magic': BuiltinId.POS_MAGIC,
  'position.comment': BuiltinId.POS_COMMENT,
  'position.open_time': BuiltinId.POS_OPEN_TIME,
  'position.is_owned': BuiltinId.POS_IS_OWNED,
  'position.version': BuiltinId.POS_VERSION,
  'position.snapshot_age_ms': BuiltinId.POS_SNAPSHOT_AGE_MS,

  'basket.count': BuiltinId.BASKET_COUNT,
  'basket.volume': BuiltinId.BASKET_VOLUME,
  'basket.profit': BuiltinId.BASKET_PROFIT,
  'basket.net_profit': BuiltinId.BASKET_NET_PROFIT,
  'basket.avg_price': BuiltinId.BASKET_AVG_PRICE,
  'basket.highest_price': BuiltinId.BASKET_HIGHEST_PRICE,
  'basket.lowest_price': BuiltinId.BASKET_LOWEST_PRICE,
  'basket.gross_volume': BuiltinId.BASKET_GROSS_VOLUME,
  'basket.net_volume': BuiltinId.BASKET_NET_VOLUME,
  'basket.oldest_ticket': BuiltinId.BASKET_OLDEST_TICKET,
  'basket.worst_loss_ticket': BuiltinId.BASKET_WORST_LOSS_TICKET,

  'order.total': BuiltinId.ORD_TOTAL,
  'order.list': BuiltinId.ORD_LIST,
  'order.ticket': BuiltinId.ORD_TICKET,
  'order.ticket_id': BuiltinId.ORD_TICKET_ID,
  'order.ticket_str': BuiltinId.ORD_TICKET_ID,
  'order.symbol': BuiltinId.ORD_SYMBOL,
  'order.type': BuiltinId.ORD_TYPE,
  'order.volume': BuiltinId.ORD_VOLUME,
  'order.price': BuiltinId.ORD_PRICE,
  'order.sl': BuiltinId.ORD_SL,
  'order.tp': BuiltinId.ORD_TP,
  'order.magic': BuiltinId.ORD_MAGIC,
  'order.comment': BuiltinId.ORD_COMMENT,
  'order.setup_time': BuiltinId.ORD_SETUP_TIME,
  'order.expiration': BuiltinId.ORD_EXPIRATION,

  'account.currency': BuiltinId.ACCT_CURRENCY,
  'account.leverage': BuiltinId.ACCT_LEVERAGE,
  'account.margin_level': BuiltinId.ACCT_MARGIN_LEVEL,
  'account.stop_out_level': BuiltinId.ACCT_STOP_OUT_LEVEL,
  'account.is_demo': BuiltinId.ACCT_IS_DEMO,
  'account.is_hedging': BuiltinId.ACCT_IS_HEDGING,
  'account.trade_allowed': BuiltinId.ACCT_TRADE_ALLOWED,
  'account.algo_allowed': BuiltinId.ACCT_ALGO_ALLOWED,

  'trade.event_type': BuiltinId.TRADE_EVENT_TYPE,
  'trade.event_ticket': BuiltinId.TRADE_EVENT_TICKET,
  'trade.event_symbol': BuiltinId.TRADE_EVENT_SYMBOL,
  'trade.event_volume': BuiltinId.TRADE_EVENT_VOLUME,
  'trade.event_price': BuiltinId.TRADE_EVENT_PRICE,
  'trade.event_profit': BuiltinId.TRADE_EVENT_PROFIT,
  'trade.event_comment': BuiltinId.TRADE_EVENT_COMMENT,

  'trade.last_intent_id': BuiltinId.TRADE_LAST_INTENT_ID,
  'trade.result_status': BuiltinId.TRADE_RESULT_STATUS,
  'trade.result_ticket': BuiltinId.TRADE_RESULT_TICKET,
  'trade.result_deal_ticket': BuiltinId.TRADE_RESULT_DEAL_TICKET,
  'trade.result_filled_volume': BuiltinId.TRADE_RESULT_FILLED_VOLUME,
  'trade.result_remaining_volume': BuiltinId.TRADE_RESULT_REMAINING_VOLUME,
  'trade.result_price': BuiltinId.TRADE_RESULT_PRICE,
  'trade.result_reject_code': BuiltinId.TRADE_RESULT_REJECT_CODE,
  'trade.result_reject_reason': BuiltinId.TRADE_RESULT_REJECT_REASON,
  'trade.result_latency_ms': BuiltinId.TRADE_RESULT_LATENCY_MS,
  'trade.calc_margin': BuiltinId.TRADE_CALC_MARGIN,
  'trade.calc_profit': BuiltinId.TRADE_CALC_PROFIT,
  'trade.calc_lots_by_risk': BuiltinId.TRADE_CALC_LOTS_BY_RISK,

  'history.order_total': BuiltinId.HIST_ORDER_TOTAL,
  'history.order_ticket': BuiltinId.HIST_ORDER_TICKET,
  'history.order_by_coid': BuiltinId.HIST_ORDER_BY_COID,
  'history.order_status': BuiltinId.HIST_ORDER_STATUS,
  'history.order_filled_volume': BuiltinId.HIST_ORDER_FILLED_VOL,
  'history.order_remaining_volume': BuiltinId.HIST_ORDER_REM_VOL,
  'history.order_price': BuiltinId.HIST_ORDER_PRICE,
  'history.order_reject_code': BuiltinId.HIST_ORDER_REJECT_CODE,
  'history.order_reject_reason': BuiltinId.HIST_ORDER_REJECT_REASON,
  'history.deal_total': BuiltinId.HIST_DEAL_TOTAL,
  'history.deal_ticket': BuiltinId.HIST_DEAL_TICKET,
  'history.deal_symbol': BuiltinId.HIST_DEAL_SYMBOL,
  'history.deal_side': BuiltinId.HIST_DEAL_SIDE,
  'history.deal_volume': BuiltinId.HIST_DEAL_VOLUME,
  'history.deal_price': BuiltinId.HIST_DEAL_PRICE,
  'history.deal_profit': BuiltinId.HIST_DEAL_PROFIT,
  'history.deal_commission': BuiltinId.HIST_DEAL_COMMISSION,
  'history.deal_swap': BuiltinId.HIST_DEAL_SWAP,
  'history.deal_time': BuiltinId.HIST_DEAL_TIME,
  'history.deal_magic': BuiltinId.HIST_DEAL_MAGIC,
};

export const TRADE_ACTION_MAP: Record<string, OrderIntentAction> = {
  'trade.buy': 'buy',
  'trade.sell': 'sell',
  'trade.buy_limit': 'buy_limit',
  'trade.sell_limit': 'sell_limit',
  'trade.buy_stop': 'buy_stop',
  'trade.sell_stop': 'sell_stop',
  'trade.buy_stop_limit': 'buy_stop_limit',
  'trade.sell_stop_limit': 'sell_stop_limit',
  'trade.modify': 'modify',
  'trade.modify_position': 'modify',
  'trade.modify_order': 'modify',
  'trade.modify_ticket': 'modify',
  'trade.trail_stop': 'modify',
  'trade.break_even': 'modify',
  'trade.close': 'close',
  'trade.close_ticket': 'close',
  'trade.close_partial': 'close_partial',
  'trade.close_side': 'close_side',
  'trade.close_by': 'close_by',
  'trade.close_all': 'close_all',
  'trade.cancel': 'cancel',
  'trade.cancel_order': 'cancel',
  'trade.cancel_ticket': 'cancel',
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
  readonly symbolInfo: SymbolInfoInput;
  readonly currentTimeframe: string;
  readonly currentTickTime: number | undefined;
  readonly currentTimerNowSec: number | undefined;
  readonly currentTradeEvent: TradeEventInput | null;
  readonly accountState: AccountStateInput;
  readonly maxHeapBytes: number;
  readonly executionResults: Map<string, OrderExecutionResult>;
  readonly intentVolumes: Map<string, number>;
  readonly dispatchedIntentIds: Set<string>;
  lastIntentId: string;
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
  consumeBuiltinGas(ops: number, context: string): void;
  clearDrawSlotCaches(): void;
  resolveUtcDate(tsArg: unknown): Date | null;
  evalSessionInRange(rangeStr: string, tzOffsetMin: number, tsArg: unknown): boolean;
  evalSecurityBar(symRaw: string, tfRaw: string, fieldRaw: unknown, lookaheadRaw: unknown, offsetRaw: unknown): number;
  evalSecurityTick(symRaw: string, fieldRaw: unknown): number;
  nextDeterministicIntentId(): string;
  recordExecutionResult(res: OrderExecutionResult): void;
  dispatchOrderIntent(baseIntent: Omit<OrderIntentOutput, 'intentId'>): string;
  normalizeTicketId(ticketVal: unknown): string;
  toSafeTicketNumber(ticketId: string): number | undefined;
  formatCompatTicket(raw: string | number): string | number;
  isPositionOwned(p: PositionSnapshot): boolean;
  getFilteredPositions(symFilter: string): PositionSnapshot[];
  filterBasketPositions(sideArg: unknown, symArg: unknown, magicArg: unknown): PositionSnapshot[];
  findPosition(ticketVal: unknown): PositionSnapshot | undefined;
  getFilteredOrders(symFilter: string): PendingOrderSnapshot[];
  findOrder(ticketVal: unknown): PendingOrderSnapshot | undefined;
  getFilteredHistoryOrders(symFilter: string): HistoryOrderSnapshot[];
  findHistoryOrder(ticketVal: unknown): HistoryOrderSnapshot | undefined;
  getFilteredHistoryDeals(symFilter: string): HistoryDealSnapshot[];
  findHistoryDeal(ticketVal: unknown): HistoryDealSnapshot | undefined;
  normalizePriceValue(price: number): number;
  normalizeVolumeValue(lots: number): number;
  calcMarginValue(sideRaw: unknown, lotsRaw: unknown, priceRaw: unknown): number;
  calcProfitValue(sideRaw: unknown, lotsRaw: unknown, openRaw: unknown, closeRaw: unknown): number;
  calcLotsByRiskValue(riskRaw: unknown, slDistRaw: unknown, isMoneyRaw: unknown): number;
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
        action === 'buy_limit' ||
        action === 'sell_limit' ||
        action === 'buy_stop' ||
        action === 'sell_stop' ||
        action === 'buy_stop_limit' ||
        action === 'sell_stop_limit';
      const isStopLimit = action === 'buy_stop_limit' || action === 'sell_stop_limit';
      const isExit =
        action === 'close' ||
        action === 'close_partial' ||
        action === 'close_side' ||
        action === 'close_by' ||
        action === 'close_all';

      const parseStrictNum = (v: unknown): { provided: boolean; valid: boolean; value?: number } => {
        if (v === undefined || v === null || v === '') return { provided: false, valid: true };
        if (typeof v === 'boolean') return { provided: true, valid: false };
        const n = Number(v);
        if (!Number.isFinite(n)) return { provided: true, valid: false };
        return { provided: true, valid: true, value: n };
      };

      const comment = named.comment !== undefined ? String(named.comment) : undefined;
      const fillingRaw = named.filling !== undefined ? String(named.filling).toLowerCase() : undefined;
      const filling =
        fillingRaw === 'fok' || fillingRaw === 'ioc' || fillingRaw === 'return' ? fillingRaw : undefined;
      const maxDevParsed = parseStrictNum(named.max_deviation ?? named.maxDeviation);
      const maxDeviation = maxDevParsed.valid ? maxDevParsed.value : undefined;
      const scopeRaw =
        named.scope !== undefined
          ? String(named.scope).toLowerCase()
          : fnName === 'trade.close_side' && typeof pos[3] === 'string'
            ? pos[3].toLowerCase()
            : fnName === 'trade.close_all' && typeof pos[1] === 'string'
              ? pos[1].toLowerCase()
              : undefined;
      const scope: 'owned' | 'all' | undefined =
        action === 'close_all' || action === 'close_side' || action === 'cancel_all'
          ? scopeRaw === 'all'
            ? 'all'
            : 'owned'
          : scopeRaw === 'all' || scopeRaw === 'owned'
            ? scopeRaw
            : undefined;

      // Special smart stop modifiers: trade.trail_stop & trade.break_even
      if (fnName === 'trade.trail_stop' || fnName === 'trade.break_even') {
        const rawTk = named.ticket ?? pos[0];
        const livePos = host.findPosition(rawTk);
        if (!livePos) return '';

        const tkStr = host.normalizeTicketId(livePos.ticket);
        const tkNum = host.toSafeTicketNumber(tkStr);
        const curPx = Number.isFinite(livePos.currentPrice) && livePos.currentPrice > 0
          ? livePos.currentPrice
          : host.currentBar.close;
        if (!Number.isFinite(curPx) || curPx <= 0) return '';

        let targetSl: number | undefined;
        if (fnName === 'trade.trail_stop') {
          const dist = Number(named.distance ?? pos[1]);
          const step = Math.max(0, Number(named.step ?? pos[2] ?? 0) || 0);
          if (!Number.isFinite(dist) || dist <= 0) return '';
          if (livePos.side === 'buy') {
            const cand = host.normalizePriceValue(curPx - dist);
            if (cand > 0 && cand < curPx && (livePos.sl <= 0 || cand >= livePos.sl + Math.max(step, 1e-12))) {
              targetSl = cand;
            }
          } else {
            const cand = host.normalizePriceValue(curPx + dist);
            if (cand > curPx && (livePos.sl <= 0 || cand <= livePos.sl - Math.max(step, 1e-12))) {
              targetSl = cand;
            }
          }
        } else {
          const triggerDist = Number(named.trigger_distance ?? named.trigger ?? pos[1]);
          const offset = Number(named.offset ?? pos[2] ?? 0) || 0;
          if (!Number.isFinite(triggerDist) || triggerDist <= 0 || !Number.isFinite(offset)) return '';
          if (livePos.side === 'buy') {
            if (curPx - livePos.openPrice >= triggerDist - 1e-12) {
              const beSl = host.normalizePriceValue(livePos.openPrice + offset);
              if (beSl > 0 && beSl < curPx && (livePos.sl <= 0 || livePos.sl < beSl - 1e-12)) {
                targetSl = beSl;
              }
            }
          } else {
            if (livePos.openPrice - curPx >= triggerDist - 1e-12) {
              const beSl = host.normalizePriceValue(livePos.openPrice - offset);
              if (beSl > curPx && (livePos.sl <= 0 || livePos.sl > beSl + 1e-12)) {
                targetSl = beSl;
              }
            }
          }
        }

        if (targetSl === undefined) return '';
        return host.dispatchOrderIntent({
          action: 'modify',
          symbol: livePos.symbol,
          sl: targetSl,
          tp: livePos.tp > 0 ? livePos.tp : undefined,
          ticket: tkNum,
          ticketId: tkStr,
          magic: livePos.magic,
          comment: comment ?? (fnName === 'trade.trail_stop' ? 'trail_stop' : 'break_even'),
          barTime: host.currentBar.time,
          barIndex: host.currentBarIndex,
        });
      }

      const isModPosAlias = fnName === 'trade.modify_position';
      const isModOrdAlias = fnName === 'trade.modify_order';
      const isModTicketAlias = fnName === 'trade.modify_ticket';
      const isCloseTicket = fnName === 'trade.close_ticket';
      const isClosePartial = fnName === 'trade.close_partial';
      const isCloseSide = fnName === 'trade.close_side';
      const isCloseBy = fnName === 'trade.close_by';
      const isCancelTicket = fnName === 'trade.cancel_ticket';
      const hasNamedTicket = named.ticket !== undefined;

      const rawVolVal =
        named.lots ??
        named.volume ??
        named.qty ??
        (isClosePartial
          ? pos[1]
          : action === 'buy' || action === 'sell' || isPending || fnName === 'trade.close'
            ? pos[0]
            : undefined);
      const volParsed = parseStrictNum(rawVolVal);

      const rawPriceVal =
        named.price ??
        (isPending
          ? pos[1]
          : isModOrdAlias
            ? hasNamedTicket
              ? pos[0]
              : pos[1]
            : isModTicketAlias
              ? hasNamedTicket
                ? pos[2]
                : pos[3]
              : undefined);
      const priceParsed = parseStrictNum(rawPriceVal);

      const rawStopLimVal = named.stop_limit_price ?? named.limit_price ?? (isStopLimit ? pos[2] : undefined);
      const stopLimParsed = parseStrictNum(rawStopLimVal);

      const rawSlVal =
        named.sl ??
        (isStopLimit
          ? pos[3]
          : isPending
            ? pos[2]
            : action === 'buy' || action === 'sell'
              ? pos[1]
              : isModTicketAlias
                ? hasNamedTicket
                  ? pos[0]
                  : pos[1]
                : isModPosAlias
                  ? hasNamedTicket
                    ? pos[0]
                    : pos[1]
                  : isModOrdAlias
                    ? hasNamedTicket
                      ? pos[1]
                      : pos[2]
                    : action === 'modify'
                      ? pos[0]
                      : undefined);
      const slParsed = parseStrictNum(rawSlVal);

      const rawTpVal =
        named.tp ??
        (isStopLimit
          ? pos[4]
          : isPending
            ? pos[3]
            : action === 'buy' || action === 'sell'
              ? pos[2]
              : isModTicketAlias
                ? hasNamedTicket
                  ? pos[1]
                  : pos[2]
                : isModPosAlias
                  ? hasNamedTicket
                    ? pos[1]
                    : pos[2]
                  : isModOrdAlias
                    ? hasNamedTicket
                      ? pos[2]
                      : pos[3]
                    : action === 'modify'
                      ? pos[1]
                      : undefined);
      const tpParsed = parseStrictNum(rawTpVal);

      const rawTicket =
        named.ticket ??
        named.ticket1 ??
        (isCloseTicket ||
        isClosePartial ||
        isCloseBy ||
        isCancelTicket ||
        action === 'cancel' ||
        ((isModPosAlias || isModOrdAlias || isModTicketAlias) && !hasNamedTicket)
          ? pos[0]
          : undefined);
      const ticketIdStr =
        rawTicket !== undefined && rawTicket !== null && String(rawTicket).trim() !== ''
          ? host.normalizeTicketId(rawTicket)
          : undefined;
      const ticketNum = ticketIdStr !== undefined ? host.toSafeTicketNumber(ticketIdStr) : undefined;

      const rawCounter = isCloseBy ? (named.counter_ticket ?? named.ticket2 ?? pos[1]) : undefined;
      const counterTicketIdStr =
        rawCounter !== undefined && rawCounter !== null && String(rawCounter).trim() !== ''
          ? host.normalizeTicketId(rawCounter)
          : undefined;

      const sideRaw = isCloseSide ? (named.side ?? pos[0]) : undefined;
      const sideNorm =
        sideRaw !== undefined
          ? String(sideRaw).trim().toLowerCase() === 'sell'
            ? 'sell'
            : String(sideRaw).trim().toLowerCase() === 'buy'
              ? 'buy'
              : undefined
          : undefined;

      const magicArg = named.magic ?? (isCloseSide ? pos[2] : undefined);
      const magicParsed = parseStrictNum(magicArg);
      const magic = magicParsed.valid ? magicParsed.value : undefined;
      const expParsed = parseStrictNum(named.expiration);
      const expiration = expParsed.valid ? expParsed.value : undefined;

      const symRaw =
        named.symbol ??
        (isCloseSide
          ? pos[1]
          : isCloseTicket
            ? pos[1]
            : action === 'close_all' || action === 'cancel_all'
              ? pos[0]
              : undefined);
      const symbol = symRaw !== undefined && String(symRaw).trim().length > 0 ? String(symRaw).trim() : undefined;
      const reduceOnly = named.reduce_only !== undefined ? Boolean(named.reduce_only) : isExit ? true : undefined;

      const requiresVolume = action === 'buy' || action === 'sell' || isPending || isClosePartial;
      if (
        !volParsed.valid
        || (requiresVolume && (!volParsed.provided || (volParsed.value ?? 0) <= 0))
        || (volParsed.provided && (volParsed.value ?? 0) <= 0)
      ) {
        const rejId = host.nextDeterministicIntentId();
        host.lastIntentId = rejId;
        host.recordExecutionResult({
          intentId: rejId,
          status: 'rejected',
          rejectCode: 'INVALID_VOLUME',
          rejectReason: 'Order volume must be finite and greater than zero',
        });
        return '';
      }
      if (
        !priceParsed.valid
        || (isPending && (!priceParsed.provided || (priceParsed.value ?? 0) <= 0))
        || (priceParsed.provided && (priceParsed.value ?? 0) <= 0)
        || !stopLimParsed.valid
        || (isStopLimit && stopLimParsed.provided && (stopLimParsed.value ?? 0) <= 0)
        || !slParsed.valid
        || (slParsed.provided && (slParsed.value ?? 0) < 0)
        || !tpParsed.valid
        || (tpParsed.provided && (tpParsed.value ?? 0) < 0)
      ) {
        const rejId = host.nextDeterministicIntentId();
        host.lastIntentId = rejId;
        host.recordExecutionResult({
          intentId: rejId,
          status: 'rejected',
          rejectCode: 'INVALID_PRICE',
          rejectReason: 'Order price/SL/TP must be finite and non-negative',
        });
        return '';
      }
      if ((isCloseTicket || isClosePartial || isCancelTicket) && !ticketIdStr) {
        const rejId = host.nextDeterministicIntentId();
        host.lastIntentId = rejId;
        host.recordExecutionResult({
          intentId: rejId,
          status: 'rejected',
          rejectCode: 'INVALID_TICKET',
          rejectReason: 'Missing target ticket identifier',
        });
        return '';
      }
      if (isCloseBy && (!ticketIdStr || !counterTicketIdStr)) {
        const rejId = host.nextDeterministicIntentId();
        host.lastIntentId = rejId;
        host.recordExecutionResult({
          intentId: rejId,
          status: 'rejected',
          rejectCode: 'INVALID_TICKET',
          rejectReason: 'close_by requires ticket1 and ticket2',
        });
        return '';
      }
      if (isCloseSide && !sideNorm) {
        const rejId = host.nextDeterministicIntentId();
        host.lastIntentId = rejId;
        host.recordExecutionResult({
          intentId: rejId,
          status: 'rejected',
          rejectCode: 'INVALID_SIDE',
          rejectReason: 'close_side requires buy or sell side',
        });
        return '';
      }

      return host.dispatchOrderIntent({
        action,
        symbol,
        side: sideNorm,
        volume: volParsed.value,
        price: priceParsed.value,
        stopLimitPrice: stopLimParsed.value,
        sl: slParsed.value,
        tp: tpParsed.value,
        ticket: ticketNum,
        ticketId: ticketIdStr,
        counterTicketId: counterTicketIdStr,
        magic,
        expiration,
        scope,
        filling,
        maxDeviation,
        comment,
        reduceOnly,
        barTime: host.currentBar.time,
        barIndex: host.currentBarIndex,
      });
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
        const out = fmt.replace(/\{(\d+)(?:,number,([^}]+))?\}/g, (_match, idxStr: string, pattern?: string) => {
          const idx = Number(idxStr) + 1;
          const arg = pos[idx];
          if (pattern && typeof arg === 'number') {
            return formatNumberWithPattern(arg, pattern);
          }
          if (typeof arg === 'number' && !Number.isFinite(arg)) return 'NaN';
          return arg === undefined || arg === null ? '' : String(arg);
        });
        if (out.length > 262_144 || out.length * 2 > host.maxHeapBytes) {
          throw new HeapLimitError(`str.format output length ${out.length} exceeds heap limit`);
        }
        return out;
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
        const rawSize = Number(named.size ?? pos[0] ?? 0);
        if (!Number.isFinite(rawSize) || rawSize < 0) {
          throw new HeapLimitError(`Invalid array size ${rawSize}`);
        }
        const size = Math.floor(rawSize);
        host.checkAdditionalCapacity(1, size, 64 + size * 16);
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
        const rawRows = Number(pos[0] ?? 0);
        const rawCols = Number(pos[1] ?? 0);
        const init = pos[2] !== undefined ? Number(pos[2]) : 0;
        if (!Number.isFinite(rawRows) || !Number.isFinite(rawCols) || rawRows < 0 || rawCols < 0) {
          throw new HeapLimitError(`Invalid matrix dimensions ${rawRows}x${rawCols}`);
        }
        const rows = Math.floor(rawRows);
        const cols = Math.floor(rawCols);
        const totalElems = rows * cols;
        if (!Number.isSafeInteger(totalElems)) {
          throw new HeapLimitError(`Matrix dimensions overflow: ${rows}x${cols}`);
        }
        host.checkAdditionalCapacity(1, totalElems, 64 + totalElems * 8);
        const data = new Array<number>(totalElems).fill(init);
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
        const ops = Math.max(0, r1 - r0) * Math.max(0, c1 - c0);
        host.consumeBuiltinGas(ops, 'matrix.fill');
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
        const total = mat.rows * mat.cols;
        host.checkAdditionalCapacity(1, total, 64 + total * 8);
        host.consumeBuiltinGas(total, 'matrix.transpose');
        const out = new Array<number>(total);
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
        const outElems = m1.rows * m2.cols;
        if (!Number.isSafeInteger(outElems)) {
          throw new HeapLimitError('matrix.mult output dimensions overflow');
        }
        host.checkAdditionalCapacity(1, outElems, 64 + outElems * 8);
        const ops = m1.rows * m2.cols * m1.cols;
        host.consumeBuiltinGas(ops, 'matrix.mult');
        const out = new Array<number>(outElems);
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

      // ── M3: Multi-Symbol / Multi-TF Data & Metadata ────────────────────────
      case BuiltinId.REQUEST_SECURITY:
        return host.evalSecurityBar(
          String(named.symbol ?? pos[0] ?? ''),
          String(named.timeframe ?? pos[1] ?? host.currentTimeframe),
          named.expression ?? named.field ?? pos[2] ?? 'close',
          named.lookahead ?? pos[3] ?? 'off',
          named.offset ?? 0,
        );
      case BuiltinId.REQUEST_BARS:
        return host.evalSecurityBar(
          String(named.symbol ?? pos[0] ?? ''),
          String(named.timeframe ?? pos[1] ?? host.currentTimeframe),
          named.field ?? pos[2] ?? 'close',
          named.lookahead ?? 'off',
          named.offset ?? pos[3] ?? 0,
        );
      case BuiltinId.REQUEST_TICK: {
        const hasSym = named.symbol !== undefined || pos.length >= 2;
        const sym = hasSym ? String(named.symbol ?? pos[0] ?? '') : '';
        const field = hasSym ? (named.field ?? pos[1] ?? 'bid') : (named.field ?? pos[0] ?? 'bid');
        return host.evalSecurityTick(sym, field);
      }
      case BuiltinId.SYMBOL_NAME:
        return host.symbolInfo.symbol ?? 'UNKNOWN';
      case BuiltinId.SYMBOL_BASE:
        return host.symbolInfo.baseCurrency ?? 'USD';
      case BuiltinId.SYMBOL_QUOTE:
        return host.symbolInfo.quoteCurrency ?? 'USD';
      case BuiltinId.SYMBOL_TICK_SIZE:
        return host.symbolInfo.tickSize ?? 0.0001;
      case BuiltinId.SYMBOL_CONTRACT_SIZE:
        return host.symbolInfo.contractSize ?? 100_000;
      case BuiltinId.SYMBOL_DIGITS:
        return host.symbolInfo.digits ?? 5;
      case BuiltinId.SYMBOL_MIN_LOT:
        return host.symbolInfo.minLot ?? 0.01;
      case BuiltinId.SYMBOL_MAX_LOT:
        return host.symbolInfo.maxLot ?? 100;
      case BuiltinId.SYMBOL_LOT_STEP:
        return host.symbolInfo.lotStep ?? 0.01;
      case BuiltinId.SYMBOL_SPREAD:
        if (host.currentBar.bid !== undefined && host.currentBar.ask !== undefined) {
          return host.currentBar.ask - host.currentBar.bid;
        }
        return host.symbolInfo.spread ?? 0;
      case BuiltinId.SYMBOL_POINT:
        return host.symbolInfo.point ?? host.symbolInfo.tickSize ?? 10 ** -(host.symbolInfo.digits ?? 5);
      case BuiltinId.SYMBOL_TICK_VALUE: {
        if (host.symbolInfo.tickValue !== undefined) return host.symbolInfo.tickValue;
        const ts = host.symbolInfo.tickSize ?? host.symbolInfo.point ?? 10 ** -(host.symbolInfo.digits ?? 5);
        const cs = host.symbolInfo.contractSize ?? 100_000;
        const rate = host.symbolInfo.quoteToAccountRate ?? 1;
        return ts * cs * rate;
      }
      case BuiltinId.SYMBOL_STOPS_LEVEL:
        return host.symbolInfo.stopsLevel ?? 0;
      case BuiltinId.SYMBOL_FREEZE_LEVEL:
        return host.symbolInfo.freezeLevel ?? 0;
      case BuiltinId.SYMBOL_VOLUME_LIMIT:
        return host.symbolInfo.volumeLimit ?? 0;
      case BuiltinId.SYMBOL_MARGIN_CURRENCY:
        return host.symbolInfo.marginCurrency ?? host.symbolInfo.baseCurrency ?? 'USD';
      case BuiltinId.SYMBOL_CALC_MODE:
        return host.symbolInfo.calcMode ?? 'forex';
      case BuiltinId.SYMBOL_SWAP_LONG:
        return host.symbolInfo.swapLong ?? 0;
      case BuiltinId.SYMBOL_SWAP_SHORT:
        return host.symbolInfo.swapShort ?? 0;
      case BuiltinId.SYMBOL_COMMISSION_PER_LOT:
        return host.symbolInfo.commissionPerLot ?? 0;
      case BuiltinId.SYMBOL_NORMALIZE_PRICE:
        return host.normalizePriceValue(Number(pos[0]));
      case BuiltinId.SYMBOL_NORMALIZE_VOLUME:
        return host.normalizeVolumeValue(Number(pos[0]));

      case BuiltinId.TF_CURRENT:
        return host.currentTimeframe;
      case BuiltinId.TF_IN_SECONDS:
        return timeframeToSeconds(pos[0] !== undefined ? String(pos[0]) : host.currentTimeframe);
      case BuiltinId.TF_IS_INTRADAY:
        return timeframeToSeconds(pos[0] !== undefined ? String(pos[0]) : host.currentTimeframe) < 86_400;
      case BuiltinId.TF_IS_DAILY:
        return timeframeToSeconds(pos[0] !== undefined ? String(pos[0]) : host.currentTimeframe) === 86_400;
      case BuiltinId.TF_IS_WEEKLY:
        return timeframeToSeconds(pos[0] !== undefined ? String(pos[0]) : host.currentTimeframe) === 604_800;
      case BuiltinId.TF_IS_MONTHLY:
        return timeframeToSeconds(pos[0] !== undefined ? String(pos[0]) : host.currentTimeframe) >= 2_592_000;

      case BuiltinId.TIME_YEAR: {
        const d = host.resolveUtcDate(pos[0]);
        return d ? d.getUTCFullYear() : Number.NaN;
      }
      case BuiltinId.TIME_MONTH: {
        const d = host.resolveUtcDate(pos[0]);
        return d ? d.getUTCMonth() + 1 : Number.NaN;
      }
      case BuiltinId.TIME_DAY: {
        const d = host.resolveUtcDate(pos[0]);
        return d ? d.getUTCDate() : Number.NaN;
      }
      case BuiltinId.TIME_DAYOFWEEK: {
        const d = host.resolveUtcDate(pos[0]);
        return d ? d.getUTCDay() : Number.NaN;
      }
      case BuiltinId.TIME_HOUR: {
        const d = host.resolveUtcDate(pos[0]);
        return d ? d.getUTCHours() : Number.NaN;
      }
      case BuiltinId.TIME_MINUTE: {
        const d = host.resolveUtcDate(pos[0]);
        return d ? d.getUTCMinutes() : Number.NaN;
      }
      case BuiltinId.TIME_SECOND: {
        const d = host.resolveUtcDate(pos[0]);
        return d ? d.getUTCSeconds() : Number.NaN;
      }
      case BuiltinId.SESSION_IN_RANGE:
        return host.evalSessionInRange(
          String(named.range ?? pos[0] ?? ''),
          Number(named.tz_offset ?? pos[1] ?? 0),
          named.ts ?? pos[2],
        );
      case BuiltinId.TIMER_NOW:
        return (
          host.currentTimerNowSec ??
          (host.currentBar.time >= 1e12 ? Math.floor(host.currentBar.time / 1000) : host.currentBar.time)
        );

      // ── M4 & OBC1 v2.2: Ticket Enumeration, Basket, Account, Results & History
      case BuiltinId.POS_TOTAL: {
        const symFilter = pos[0] !== undefined ? String(pos[0]).trim() : '';
        if (!host.accountState.positions) {
          if (!symFilter || symFilter === (host.symbolInfo.symbol ?? '')) {
            return host.accountState.positionCount;
          }
          return 0;
        }
        return host.getFilteredPositions(symFilter).length;
      }
      case BuiltinId.POS_LIST: {
        const symFilter = (named.symbol ?? pos[0]) !== undefined ? String(named.symbol ?? pos[0]).trim() : '';
        const sideRaw = named.side ?? pos[1];
        const magicArg = named.magic ?? pos[2];
        const list = host.filterBasketPositions(sideRaw ?? 'all', symFilter, magicArg);
        return host.allocateArray(
          'string',
          list.map((p) => host.normalizeTicketId(p.ticket)),
        );
      }
      case BuiltinId.POS_TICKET: {
        const idx = Math.trunc(Number(pos[0]));
        const symFilter = pos[1] !== undefined ? String(pos[1]).trim() : '';
        const list = host.getFilteredPositions(symFilter);
        return idx >= 0 && idx < list.length ? host.formatCompatTicket(list[idx].ticket) : Number.NaN;
      }
      case BuiltinId.POS_TICKET_ID: {
        const idx = Math.trunc(Number(pos[0]));
        const symFilter = pos[1] !== undefined ? String(pos[1]).trim() : '';
        const list = host.getFilteredPositions(symFilter);
        return idx >= 0 && idx < list.length ? host.normalizeTicketId(list[idx].ticket) : '';
      }
      case BuiltinId.POS_SYMBOL:
        return host.findPosition(pos[0])?.symbol ?? '';
      case BuiltinId.POS_SIDE:
        return host.findPosition(pos[0])?.side ?? '';
      case BuiltinId.POS_VOLUME:
        return host.findPosition(pos[0])?.volume ?? Number.NaN;
      case BuiltinId.POS_OPEN_PRICE:
        return host.findPosition(pos[0])?.openPrice ?? Number.NaN;
      case BuiltinId.POS_CURRENT_PRICE:
        return host.findPosition(pos[0])?.currentPrice ?? Number.NaN;
      case BuiltinId.POS_SL:
        return host.findPosition(pos[0])?.sl ?? Number.NaN;
      case BuiltinId.POS_TP:
        return host.findPosition(pos[0])?.tp ?? Number.NaN;
      case BuiltinId.POS_PROFIT:
        return host.findPosition(pos[0])?.profit ?? Number.NaN;
      case BuiltinId.POS_SWAP:
        return host.findPosition(pos[0])?.swap ?? Number.NaN;
      case BuiltinId.POS_COMMISSION:
        return host.findPosition(pos[0])?.commission ?? Number.NaN;
      case BuiltinId.POS_MAGIC:
        return host.findPosition(pos[0])?.magic ?? Number.NaN;
      case BuiltinId.POS_COMMENT:
        return host.findPosition(pos[0])?.comment ?? '';
      case BuiltinId.POS_OPEN_TIME:
        return host.findPosition(pos[0])?.openTime ?? Number.NaN;
      case BuiltinId.POS_IS_OWNED: {
        const p = host.findPosition(pos[0]);
        return p ? host.isPositionOwned(p) : false;
      }
      case BuiltinId.POS_VERSION:
        return host.accountState.snapshotVersion ?? 0;
      case BuiltinId.POS_SNAPSHOT_AGE_MS: {
        const snapMs = host.accountState.snapshotTimeMs;
        if (snapMs === undefined || !Number.isFinite(snapMs)) return 0;
        const rawCur = host.currentTickTime ?? host.currentBar.closeTime ?? host.currentBar.time;
        if (!Number.isFinite(rawCur)) return 0;
        const curMs = Math.abs(rawCur) >= 1e12 ? rawCur : rawCur * 1000;
        const refMs = Math.abs(snapMs) >= 1e12 ? snapMs : snapMs * 1000;
        return Math.max(0, curMs - refMs);
      }

      case BuiltinId.BASKET_COUNT:
        return host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]).length;
      case BuiltinId.BASKET_VOLUME: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        let sum = 0;
        for (const p of list) sum += p.volume;
        return sum;
      }
      case BuiltinId.BASKET_PROFIT: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        let sum = 0;
        for (const p of list) sum += p.profit;
        return sum;
      }
      case BuiltinId.BASKET_NET_PROFIT: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        let sum = 0;
        for (const p of list) sum += p.profit + p.swap + p.commission;
        return sum;
      }
      case BuiltinId.BASKET_AVG_PRICE: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        let notional = 0;
        let vol = 0;
        for (const p of list) {
          notional += p.openPrice * p.volume;
          vol += p.volume;
        }
        return vol > 0 ? notional / vol : Number.NaN;
      }
      case BuiltinId.BASKET_HIGHEST_PRICE: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        if (list.length === 0) return Number.NaN;
        let hi = Number.NEGATIVE_INFINITY;
        for (const p of list) if (p.openPrice > hi) hi = p.openPrice;
        return hi;
      }
      case BuiltinId.BASKET_LOWEST_PRICE: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        if (list.length === 0) return Number.NaN;
        let lo = Number.POSITIVE_INFINITY;
        for (const p of list) if (p.openPrice < lo) lo = p.openPrice;
        return lo;
      }
      case BuiltinId.BASKET_GROSS_VOLUME: {
        const list = host.filterBasketPositions('all', named.symbol ?? pos[0], named.magic ?? pos[1]);
        let sum = 0;
        for (const p of list) sum += p.volume;
        return sum;
      }
      case BuiltinId.BASKET_NET_VOLUME: {
        const list = host.filterBasketPositions('all', named.symbol ?? pos[0], named.magic ?? pos[1]);
        let net = 0;
        for (const p of list) net += p.side === 'buy' ? p.volume : -p.volume;
        return net;
      }
      case BuiltinId.BASKET_OLDEST_TICKET: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        if (list.length === 0) return '';
        let best = list[0];
        for (let i = 1; i < list.length; i++) {
          if (list[i].openTime < best.openTime) best = list[i];
        }
        return host.normalizeTicketId(best.ticket);
      }
      case BuiltinId.BASKET_WORST_LOSS_TICKET: {
        const list = host.filterBasketPositions(named.side ?? pos[0], named.symbol ?? pos[1], named.magic ?? pos[2]);
        if (list.length === 0) return '';
        let worst = list[0];
        for (let i = 1; i < list.length; i++) {
          if (list[i].profit < worst.profit) worst = list[i];
        }
        return host.normalizeTicketId(worst.ticket);
      }

      case BuiltinId.ORD_TOTAL: {
        const symFilter = pos[0] !== undefined ? String(pos[0]).trim() : '';
        return host.getFilteredOrders(symFilter).length;
      }
      case BuiltinId.ORD_LIST: {
        const symFilter = (named.symbol ?? pos[0]) !== undefined ? String(named.symbol ?? pos[0]).trim() : '';
        const typeRaw = named.type ?? pos[1];
        const magicArg = named.magic ?? pos[2];
        const typeFilter = typeRaw !== undefined ? String(typeRaw).trim().toLowerCase() : '';
        const hasMagic = magicArg !== undefined && magicArg !== null && Number.isFinite(Number(magicArg));
        const magicFilter = hasMagic ? Math.trunc(Number(magicArg)) : 0;
        const list = host.getFilteredOrders(symFilter).filter((o) => {
          if (typeFilter && typeFilter !== 'all' && o.type.toLowerCase() !== typeFilter) return false;
          if (hasMagic && o.magic !== magicFilter) return false;
          return true;
        });
        return host.allocateArray(
          'string',
          list.map((o) => host.normalizeTicketId(o.ticket)),
        );
      }
      case BuiltinId.ORD_TICKET: {
        const idx = Math.trunc(Number(pos[0]));
        const symFilter = pos[1] !== undefined ? String(pos[1]).trim() : '';
        const list = host.getFilteredOrders(symFilter);
        return idx >= 0 && idx < list.length ? host.formatCompatTicket(list[idx].ticket) : Number.NaN;
      }
      case BuiltinId.ORD_TICKET_ID: {
        const idx = Math.trunc(Number(pos[0]));
        const symFilter = pos[1] !== undefined ? String(pos[1]).trim() : '';
        const list = host.getFilteredOrders(symFilter);
        return idx >= 0 && idx < list.length ? host.normalizeTicketId(list[idx].ticket) : '';
      }
      case BuiltinId.ORD_SYMBOL:
        return host.findOrder(pos[0])?.symbol ?? '';
      case BuiltinId.ORD_TYPE:
        return host.findOrder(pos[0])?.type ?? '';
      case BuiltinId.ORD_VOLUME:
        return host.findOrder(pos[0])?.volume ?? Number.NaN;
      case BuiltinId.ORD_PRICE:
        return host.findOrder(pos[0])?.price ?? Number.NaN;
      case BuiltinId.ORD_SL:
        return host.findOrder(pos[0])?.sl ?? Number.NaN;
      case BuiltinId.ORD_TP:
        return host.findOrder(pos[0])?.tp ?? Number.NaN;
      case BuiltinId.ORD_MAGIC:
        return host.findOrder(pos[0])?.magic ?? Number.NaN;
      case BuiltinId.ORD_COMMENT:
        return host.findOrder(pos[0])?.comment ?? '';
      case BuiltinId.ORD_SETUP_TIME:
        return host.findOrder(pos[0])?.setupTime ?? Number.NaN;
      case BuiltinId.ORD_EXPIRATION:
        return host.findOrder(pos[0])?.expiration ?? Number.NaN;

      case BuiltinId.ACCT_CURRENCY:
        return host.accountState.currency ?? 'USD';
      case BuiltinId.ACCT_LEVERAGE:
        return host.accountState.leverage ?? 100;
      case BuiltinId.ACCT_MARGIN_LEVEL:
        if (host.accountState.marginLevel !== undefined) return host.accountState.marginLevel;
        return host.accountState.margin > 0 ? (host.accountState.equity / host.accountState.margin) * 100 : 0;
      case BuiltinId.ACCT_STOP_OUT_LEVEL:
        return host.accountState.stopOutLevel ?? 0;
      case BuiltinId.ACCT_IS_DEMO:
        return host.accountState.isDemo !== false;
      case BuiltinId.ACCT_IS_HEDGING:
        return host.accountState.accountMode === 'hedging';
      case BuiltinId.ACCT_TRADE_ALLOWED:
        return host.accountState.tradeAllowed !== false;
      case BuiltinId.ACCT_ALGO_ALLOWED:
        return host.accountState.algoAllowed !== false;

      case BuiltinId.TRADE_EVENT_TYPE:
        return host.currentTradeEvent?.type ?? '';
      case BuiltinId.TRADE_EVENT_TICKET:
        return host.currentTradeEvent?.ticket !== undefined
          ? host.formatCompatTicket(host.currentTradeEvent.ticket)
          : Number.NaN;
      case BuiltinId.TRADE_EVENT_SYMBOL:
        return host.currentTradeEvent?.symbol ?? '';
      case BuiltinId.TRADE_EVENT_VOLUME:
        return host.currentTradeEvent?.volume ?? Number.NaN;
      case BuiltinId.TRADE_EVENT_PRICE:
        return host.currentTradeEvent?.price ?? Number.NaN;
      case BuiltinId.TRADE_EVENT_PROFIT:
        return host.currentTradeEvent?.profit ?? Number.NaN;
      case BuiltinId.TRADE_EVENT_COMMENT:
        return host.currentTradeEvent?.comment ?? '';

      case BuiltinId.TRADE_LAST_INTENT_ID:
        return host.lastIntentId;
      case BuiltinId.TRADE_RESULT_STATUS: {
        const id = String(pos[0] ?? '').trim();
        if (!id) return '';
        const res = host.executionResults.get(id);
        if (res) return res.status;
        return host.dispatchedIntentIds.has(id) ? 'intent_generated' : '';
      }
      case BuiltinId.TRADE_RESULT_TICKET: {
        const res = host.executionResults.get(String(pos[0] ?? '').trim());
        return res?.ticket !== undefined ? host.normalizeTicketId(res.ticket) : '';
      }
      case BuiltinId.TRADE_RESULT_DEAL_TICKET: {
        const res = host.executionResults.get(String(pos[0] ?? '').trim());
        return res?.dealTicket !== undefined ? host.normalizeTicketId(res.dealTicket) : '';
      }
      case BuiltinId.TRADE_RESULT_FILLED_VOLUME: {
        const res = host.executionResults.get(String(pos[0] ?? '').trim());
        return res?.filledVolume ?? 0;
      }
      case BuiltinId.TRADE_RESULT_REMAINING_VOLUME: {
        const id = String(pos[0] ?? '').trim();
        const res = host.executionResults.get(id);
        if (res?.remainingVolume !== undefined) return res.remainingVolume;
        return host.intentVolumes.get(id) ?? 0;
      }
      case BuiltinId.TRADE_RESULT_PRICE: {
        const res = host.executionResults.get(String(pos[0] ?? '').trim());
        return res?.price ?? Number.NaN;
      }
      case BuiltinId.TRADE_RESULT_REJECT_CODE: {
        const res = host.executionResults.get(String(pos[0] ?? '').trim());
        return res?.rejectCode ?? '';
      }
      case BuiltinId.TRADE_RESULT_REJECT_REASON: {
        const res = host.executionResults.get(String(pos[0] ?? '').trim());
        return res?.rejectReason ?? '';
      }
      case BuiltinId.TRADE_RESULT_LATENCY_MS: {
        const res = host.executionResults.get(String(pos[0] ?? '').trim());
        return res?.latencyMs ?? Number.NaN;
      }
      case BuiltinId.TRADE_CALC_MARGIN:
        return host.calcMarginValue(named.side ?? pos[0], named.lots ?? pos[1], named.price ?? pos[2]);
      case BuiltinId.TRADE_CALC_PROFIT:
        return host.calcProfitValue(
          named.side ?? pos[0],
          named.lots ?? pos[1],
          named.open_price ?? pos[2],
          named.close_price ?? pos[3],
        );
      case BuiltinId.TRADE_CALC_LOTS_BY_RISK:
        return host.calcLotsByRiskValue(
          named.risk ?? pos[0],
          named.sl_dist ?? named.sl_distance ?? pos[1],
          named.is_money ?? pos[2],
        );

      case BuiltinId.HIST_ORDER_TOTAL: {
        const symFilter = pos[0] !== undefined ? String(pos[0]).trim() : '';
        return host.getFilteredHistoryOrders(symFilter).length;
      }
      case BuiltinId.HIST_ORDER_TICKET: {
        const idx = Math.trunc(Number(pos[0]));
        const symFilter = pos[1] !== undefined ? String(pos[1]).trim() : '';
        const list = host.getFilteredHistoryOrders(symFilter);
        return idx >= 0 && idx < list.length ? host.normalizeTicketId(list[idx].ticket) : '';
      }
      case BuiltinId.HIST_ORDER_BY_COID: {
        const coid = String(pos[0] ?? '').trim();
        if (!coid) return '';
        const found = host.accountState.historyOrders?.find((o) => o.clientOrderId === coid);
        return found ? host.normalizeTicketId(found.ticket) : '';
      }
      case BuiltinId.HIST_ORDER_STATUS:
        return host.findHistoryOrder(pos[0])?.status ?? '';
      case BuiltinId.HIST_ORDER_FILLED_VOL:
        return host.findHistoryOrder(pos[0])?.filledVolume ?? Number.NaN;
      case BuiltinId.HIST_ORDER_REM_VOL:
        return host.findHistoryOrder(pos[0])?.remainingVolume ?? Number.NaN;
      case BuiltinId.HIST_ORDER_PRICE:
        return host.findHistoryOrder(pos[0])?.price ?? Number.NaN;
      case BuiltinId.HIST_ORDER_REJECT_CODE:
        return host.findHistoryOrder(pos[0])?.rejectCode ?? '';
      case BuiltinId.HIST_ORDER_REJECT_REASON:
        return host.findHistoryOrder(pos[0])?.rejectReason ?? '';

      case BuiltinId.HIST_DEAL_TOTAL: {
        const symFilter = pos[0] !== undefined ? String(pos[0]).trim() : '';
        return host.getFilteredHistoryDeals(symFilter).length;
      }
      case BuiltinId.HIST_DEAL_TICKET: {
        const idx = Math.trunc(Number(pos[0]));
        const symFilter = pos[1] !== undefined ? String(pos[1]).trim() : '';
        const list = host.getFilteredHistoryDeals(symFilter);
        return idx >= 0 && idx < list.length ? host.normalizeTicketId(list[idx].ticket) : '';
      }
      case BuiltinId.HIST_DEAL_SYMBOL:
        return host.findHistoryDeal(pos[0])?.symbol ?? '';
      case BuiltinId.HIST_DEAL_SIDE:
        return host.findHistoryDeal(pos[0])?.side ?? '';
      case BuiltinId.HIST_DEAL_VOLUME:
        return host.findHistoryDeal(pos[0])?.volume ?? Number.NaN;
      case BuiltinId.HIST_DEAL_PRICE:
        return host.findHistoryDeal(pos[0])?.price ?? Number.NaN;
      case BuiltinId.HIST_DEAL_PROFIT:
        return host.findHistoryDeal(pos[0])?.profit ?? Number.NaN;
      case BuiltinId.HIST_DEAL_COMMISSION:
        return host.findHistoryDeal(pos[0])?.commission ?? Number.NaN;
      case BuiltinId.HIST_DEAL_SWAP:
        return host.findHistoryDeal(pos[0])?.swap ?? Number.NaN;
      case BuiltinId.HIST_DEAL_TIME:
        return host.findHistoryDeal(pos[0])?.time ?? Number.NaN;
      case BuiltinId.HIST_DEAL_MAGIC:
        return host.findHistoryDeal(pos[0])?.magic ?? Number.NaN;

      default:
        throw new SignatureVerificationError(`Unsupported VM builtin '${fnName}'`);
    }
}
