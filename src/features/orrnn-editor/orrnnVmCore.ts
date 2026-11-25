/* Copyright (c) 2026 Orrnn */

import {
  MARKET_FIELDS,
  OBC_MAGIC,
  Op,
  type CompiledBytecodeProgram,
} from './orrnnCompilerCore';
import {
  bytesToHex,
  decodeAndVerifyRx5,
  decodeCanonicalCbor,
} from './orrnnRx5Codec';
import {
  GasLimitError,
  HeapLimitError,
  PermissionDeniedError,
  SignatureVerificationError,
  type AccountStateInput,
  type AlertOutput,
  type BarInput,
  type BoxOutput,
  type HLineOutput,
  type IOrrnnRuntime,
  type LabelOutput,
  type LineOutput,
  type LoadedScriptHandle,
  type MarkerOutput,
  type OrderIntentOutput,
  type PlotSeriesOutput,
  type RuntimeOutputs,
  type RuntimeStepResult,
  type Rx5Manifest,
  type Rx5PlotStyle,
  type Rx5VisualSchema,
  type TableOutput,
  type TickInput,
} from './orrnnTypes';

class FixedRingBuffer {
  private readonly buf: Float64Array;
  private head = 0;
  private count = 0;

  constructor(readonly capacity: number) {
    this.buf = new Float64Array(capacity);
  }

  push(val: number): void {
    this.buf[this.head] = val;
    const next = this.head + 1;
    this.head = next >= this.capacity ? 0 : next;
    if (this.count < this.capacity) this.count++;
  }

  overwriteLatest(val: number): void {
    if (this.count === 0) {
      this.push(val);
      return;
    }
    const idx = this.head === 0 ? this.capacity - 1 : this.head - 1;
    this.buf[idx] = val;
  }

  get(offset: number): number {
    if (offset < 0 || offset >= this.count) return Number.NaN;
    let idx = this.head - 1 - offset;
    if (idx < 0) idx += this.capacity;
    return this.buf[idx];
  }

  length(): number {
    return this.count;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  cloneInto(target: FixedRingBuffer): void {
    target.buf.set(this.buf);
    target.head = this.head;
    target.count = this.count;
  }
}

const enum BuiltinId {
  UNKNOWN = 0,
  BLOCKED_TRADE = 1,
  TA_SMA = 2,
  TA_EMA = 3,
  TA_RMA = 4,
  TA_WMA = 5,
  TA_RSI = 6,
  TA_TR = 7,
  TA_ATR = 8,
  TA_STDEV = 9,
  TA_MACD = 10,
  TA_BB = 11,
  TA_STOCH = 12,
  TA_HIGHEST = 13,
  TA_LOWEST = 14,
  TA_CROSSOVER = 15,
  TA_CROSSUNDER = 16,
  TA_CROSS = 17,
  TA_VWAP = 18,
  MATH_ABS = 19,
  MATH_MAX = 20,
  MATH_MIN = 21,
  MATH_SQRT = 22,
  MATH_POW = 23,
  MATH_LOG = 24,
  MATH_EXP = 25,
  MATH_ROUND = 26,
  MATH_FLOOR = 27,
  MATH_CEIL = 28,
  MATH_SIN = 29,
  MATH_COS = 30,
  MATH_CLAMP = 31,
  MATH_IS_NA = 32,
  MATH_NZ = 33,
  COLOR_NEW = 34,
  PLOT = 35,
  HLINE = 36,
  PLOT_SHAPE = 37,
  DRAW_BOX = 38,
  DRAW_LINE = 39,
  DRAW_LABEL = 40,
  DRAW_TABLE = 41,
  DRAW_TABLE_CELL = 42,
  ALERT = 43,
  LOG_NOP = 44,
  TRADE_CALL = 45,
  COLOR_RGB = 46,
}

const BUILTIN_ID_BY_NAME: Record<string, BuiltinId> = {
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
  'math.abs': BuiltinId.MATH_ABS,
  'math.max': BuiltinId.MATH_MAX,
  'math.min': BuiltinId.MATH_MIN,
  'math.sqrt': BuiltinId.MATH_SQRT,
  'math.pow': BuiltinId.MATH_POW,
  'math.log': BuiltinId.MATH_LOG,
  'math.exp': BuiltinId.MATH_EXP,
  'math.round': BuiltinId.MATH_ROUND,
  'math.floor': BuiltinId.MATH_FLOOR,
  'math.ceil': BuiltinId.MATH_CEIL,
  'math.sin': BuiltinId.MATH_SIN,
  'math.cos': BuiltinId.MATH_COS,
  'math.clamp': BuiltinId.MATH_CLAMP,
  'math.is_na': BuiltinId.MATH_IS_NA,
  na: BuiltinId.MATH_IS_NA,
  'math.nz': BuiltinId.MATH_NZ,
  nz: BuiltinId.MATH_NZ,
  'color.new': BuiltinId.COLOR_NEW,
  'color.rgb': BuiltinId.COLOR_RGB,
  plot: BuiltinId.PLOT,
  hline: BuiltinId.HLINE,
  plot_shape: BuiltinId.PLOT_SHAPE,
  'draw.box': BuiltinId.DRAW_BOX,
  'draw.line': BuiltinId.DRAW_LINE,
  'draw.label': BuiltinId.DRAW_LABEL,
  'draw.table': BuiltinId.DRAW_TABLE,
  'draw.table_cell': BuiltinId.DRAW_TABLE_CELL,
  alert: BuiltinId.ALERT,
  'log.info': BuiltinId.LOG_NOP,
  'log.warn': BuiltinId.LOG_NOP,
  'log.error': BuiltinId.LOG_NOP,
};

interface TaSlotState {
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
  extra?: TaSlotState;
  extra2?: TaSlotState;
}

function createTaState(): TaSlotState {
  return {
    ring: undefined,
    ringHead: 0,
    ringCount: 0,
    sum: 0,
    ema: Number.NaN,
    ema2: Number.NaN,
    rma: Number.NaN,
    avgGain: Number.NaN,
    avgLoss: Number.NaN,
    prevVal: Number.NaN,
    prevA: Number.NaN,
    prevB: Number.NaN,
    cumPV: 0,
    cumVol: 0,
    extra: undefined,
    extra2: undefined,
  };
}

function cloneTaState(src: TaSlotState): TaSlotState {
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
    extra: src.extra ? cloneTaState(src.extra) : undefined,
    extra2: src.extra2 ? cloneTaState(src.extra2) : undefined,
  };
}

function pushTaRing(st: TaSlotState, len: number, val: number): number {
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

function readTaRingAt(st: TaSlotState, offset: number): number {
  if (!st.ring || offset < 0 || offset >= st.ringCount) return Number.NaN;
  const len = st.ring.length;
  const idx = (st.ringHead - 1 - offset + len) % len;
  return st.ring[idx];
}

function computeEmaStep(st: TaSlotState, src: number, len: number): number {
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

function computeRmaStep(st: TaSlotState, src: number, len: number): number {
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

function computeSmaStep(st: TaSlotState, src: number, len: number): number {
  if (!Number.isFinite(src) || len <= 0) return Number.NaN;
  const count = pushTaRing(st, len, src);
  if (count < len) return Number.NaN;
  return st.sum / len;
}

function computeWmaStep(st: TaSlotState, src: number, len: number): number {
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

function computeRsiStep(st: TaSlotState, src: number, len: number): number {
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

function computeStdevStep(st: TaSlotState, src: number, len: number): { mean: number; stdev: number } {
  if (!Number.isFinite(src) || len <= 0) return { mean: Number.NaN, stdev: Number.NaN };
  const count = pushTaRing(st, len, src);
  if (count < len) return { mean: Number.NaN, stdev: Number.NaN };
  const mean = st.sum / len;
  let sq = 0;
  for (let i = 0; i < len; i++) {
    const d = readTaRingAt(st, i) - mean;
    sq += d * d;
  }
  return { mean, stdev: Math.sqrt(sq / len) };
}

function computeTrueRange(high: number, low: number, prevClose: number): number {
  if (!Number.isFinite(prevClose)) return high - low;
  return Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
}

function verifyBytecodeHeader(program: CompiledBytecodeProgram): number {
  if (!program || program.magic !== OBC_MAGIC) {
    throw new SignatureVerificationError('Invalid OBC1 bytecode magic');
  }
  const len = program.instructions.length;
  if (len === 0) {
    throw new SignatureVerificationError('Empty bytecode instruction stream');
  }
  const checkPc = (pc: number, label: string) => {
    if (!Number.isInteger(pc) || pc < 0 || pc >= len) {
      throw new SignatureVerificationError(`Invalid ${label} PC ${pc}`);
    }
  };
  checkPc(program.stateInitPc, 'stateInitPc');
  checkPc(program.initPc, 'initPc');
  checkPc(program.barPc, 'barPc');
  checkPc(program.tickPc, 'tickPc');
  return len;
}

const KW_KEY_CACHE = new Map<string, string>();

function resolveKwKey(val: unknown): string | undefined {
  if (typeof val !== 'string' || val.length <= 5 || val.charCodeAt(0) !== 95) return undefined;
  let cached = KW_KEY_CACHE.get(val);
  if (cached !== undefined) return cached;
  if (!val.startsWith('__kw:')) return undefined;
  cached = val.slice(5);
  KW_KEY_CACHE.set(val, cached);
  return cached;
}

function toColorArgString(val: unknown): string | undefined {
  if (val === undefined) return undefined;
  if (val === null || (typeof val === 'number' && Number.isNaN(val))) {
    return 'token:transparent';
  }
  return typeof val === 'string' ? val : String(val);
}

function channelsToHslColor(
  rRaw: number,
  gRaw: number,
  bRaw: number,
  transpRaw?: number,
): string {
  const clampChan = (v: number): number =>
    Number.isFinite(v) ? Math.max(0, Math.min(255, v)) / 255 : 0;
  const r = clampChan(rRaw);
  const g = clampChan(gRaw);
  const b = clampChan(bRaw);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  const hDeg = Math.round(((h % 360) + 360) % 360);
  const sPct = Math.round(Math.max(0, Math.min(1, s)) * 100);
  const lPct = Math.round(Math.max(0, Math.min(1, l)) * 100);
  const base = `hsl(${hDeg}, ${sPct}%, ${lPct}%)`;
  if (transpRaw === undefined || !Number.isFinite(transpRaw)) return base;
  const transp = Math.max(0, Math.min(100, transpRaw));
  const alpha = Math.round(100 - transp) / 100;
  if (alpha <= 0) return 'token:transparent';
  return `${base}@${alpha}`;
}

interface CallSiteLayout {
  readonly argCount: number;
  readonly checkReg: number;
  readonly checkVal: string;
  // Slot register indices (-1 = unset)
  readonly r0: number; // value / cond / id
  readonly r1: number; // title / shape / left / x1 / time / position / col
  readonly r2: number; // color / location / top / y1 / price / columns / row
  readonly r3: number; // style / text / right / x2 / text / rows / text
  readonly r4: number; // linewidth / size / bottom / y2 / color / border_color / text_color
  readonly r5: number; // border_color / width / text_color / bg_color / bg_color
  readonly r6: number; // bg_color / style / style
  readonly r7: number; // border_width / extend / size
  readonly r8: number; // text
  readonly r9: number; // box text_color
  readonly r10: number; // box text_halign
  readonly r11: number; // box text_valign
  readonly r12: number; // box text_size
  readonly r13: number; // box extend
  readonly r14: number; // box border_style
}

const PLOT_KW_SLOTS: Record<string, number> = { series: 0, x: 0, title: 1, color: 2, style: 3, linewidth: 4 };
const PLOT_POS_SLOTS = [0, 1, 2];
const PLOT_SHAPE_KW_SLOTS: Record<string, number> = { series: 0, shape: 1, location: 2, color: 3, text: 4, size: 5 };
const PLOT_SHAPE_POS_SLOTS = [0, -1, 1];
const DRAW_BOX_KW_SLOTS: Record<string, number> = {
  id: 0,
  left: 1,
  top: 2,
  right: 3,
  bottom: 4,
  border_color: 5,
  bg_color: 6,
  bgcolor: 6,
  border_width: 7,
  text: 8,
  text_color: 9,
  textcolor: 9,
  text_halign: 10,
  text_valign: 11,
  text_size: 12,
  extend: 13,
  border_style: 14,
};
const DRAW_LINE_KW_SLOTS: Record<string, number> = {
  id: 0, x1: 1, y1: 2, x2: 3, y2: 4, color: 5, width: 6, style: 7, extend: 8,
};
const DRAW_LABEL_KW_SLOTS: Record<string, number> = {
  id: 0,
  time: 1,
  price: 2,
  text: 3,
  color: 4,
  bgcolor: 4,
  text_color: 5,
  textcolor: 5,
  style: 6,
  size: 7,
};
const DRAW_TABLE_KW_SLOTS: Record<string, number> = {
  id: 0, position: 1, columns: 2, rows: 3, border_color: 4, bg_color: 5,
};
const DRAW_TABLE_CELL_KW_SLOTS: Record<string, number> = {
  id: 0, col: 1, row: 2, text: 3, text_color: 4, bg_color: 5,
};
const POS_5_SLOTS = [0, 1, 2, 3, 4];
const POS_4_SLOTS = [0, 1, 2, 3];

function throwGasLimit(gasLimit: number, pc: number): never {
  throw new GasLimitError(`Gas limit (${gasLimit}) exceeded at pc ${pc}`);
}

function throwHeapLimit(msg: string): never {
  throw new HeapLimitError(msg);
}

function throwSignatureError(msg: string): never {
  throw new SignatureVerificationError(msg);
}

function throwPermissionDenied(msg: string): never {
  throw new PermissionDeniedError(msg);
}

function lookupMarketFieldId(name: string): number | undefined {
  return MARKET_FIELDS[name];
}

const EMPTY_TABLE_SENTINEL: TableOutput = {
  id: '',
  position: 'top_right',
  columns: 0,
  rows: 0,
  borderColor: undefined,
  bgColor: undefined,
  cells: [],
  paneIndex: 0,
};

export class OrrnnIndicatorVm implements IOrrnnRuntime {
  protected readonly allowStrategyMode: boolean;
  private accountState: AccountStateInput = {
    balance: 0,
    equity: 0,
    freeMargin: 0,
    margin: 0,
    positionSize: 0,
    positionAvgPrice: 0,
    positionPnl: 0,
    positionCount: 0,
  };
  private orderIntents: OrderIntentOutput[] = [];
  private stepOrderIntents: OrderIntentOutput[] = [];
  private handle: LoadedScriptHandle | null = null;

  constructor(allowStrategyMode = false) {
    this.allowStrategyMode = allowStrategyMode;
  }

  setAccountState(state: Partial<AccountStateInput>): void {
    this.accountState = { ...this.accountState, ...state };
  }

  drainOrderIntents(): OrderIntentOutput[] {
    if (this.stepOrderIntents.length === 0) return [];
    const out = this.stepOrderIntents.slice();
    this.stepOrderIntents.length = 0;
    return out;
  }
  private program: CompiledBytecodeProgram | null = null;
  private insLen = 0;
  private flatCode = new Int32Array(0);
  private builtinIdsByPc = new Int16Array(0);
  private callLayoutsByPc: Array<CallSiteLayout | undefined> = [];
  private linearCode = new Int32Array(0);
  private linearPlans: Array<CallSiteLayout | undefined> = [];
  private linearConstInits: Array<{ slot: number; value: unknown }> = [];
  private linearRegCount = 0;
  private linearLen = 0;
  private linearTailCode = new Int32Array(0);
  private linearTailLen = 0;
  private linearGasCost = 0;
  private linearDeferDraws = false;
  private maxTaSlot = -1;
  private consts: unknown[] = [];
  private kwKeyByConst: Array<string | undefined> = [];
  private regs: unknown[] = [];
  private vars: unknown[] = [];
  private states: unknown[] = [];
  private seriesBuffers: FixedRingBuffer[] = [];
  private marketSeriesSlots = new Int32Array(0);
  private marketSeriesFieldIds = new Int32Array(0);
  private defaultOverlay = true;
  private defaultPaneIndex = 0;
  private taStateSlots: Array<TaSlotState | undefined> = [];
  private inputOverrides: Record<string, number | boolean | string> = {};
  private hasInputOverrides = false;
  private isFreshReset = false;
  private barIndex = -1;
  private currentBarIndex = -1;
  private readonly currentBarState: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    barIndex: number;
    bid: number | undefined;
    ask: number | undefined;
    isBarClosed: boolean;
    isRealtime: boolean;
  } = {
    time: 0,
    open: 0,
    high: 0,
    low: 0,
    close: 0,
    volume: 0,
    barIndex: 0,
    bid: undefined,
    ask: undefined,
    isBarClosed: true,
    isRealtime: false,
  };
  private readonly currentBar: BarInput = this.currentBarState;
  private prevBarClose = Number.NaN;
  private heapBytes = 0;
  private disposed = false;

  // Reusable scratch buffers for zero-alloc fallback builtin unpacking
  private readonly scratchPos: unknown[] = [];
  private readonly scratchNamed: Record<string, unknown> = {};
  private readonly scratchNamedKeys: string[] = [];

  // Per-run visual accumulators
  private plotsBySlot: Array<PlotSeriesOutput | undefined> = [];
  private hlinesBySlot: Array<HLineOutput | undefined> = [];
  private boxBySlot: Array<BoxOutput | undefined> = [];
  private lineBySlot: Array<LineOutput | undefined> = [];
  private labelBySlot: Array<LabelOutput | undefined> = [];
  private tableBySlot: Array<TableOutput | undefined> = [];
  private lastTableRef: TableOutput = EMPTY_TABLE_SENTINEL;
  private plotsByKey = new Map<string, PlotSeriesOutput>();
  private markers: MarkerOutput[] = [];
  private hlinesByKey = new Map<string, HLineOutput>();
  private boxesById = new Map<string, BoxOutput>();
  private linesById = new Map<string, LineOutput>();
  private labelsById = new Map<string, LabelOutput>();
  private tablesById = new Map<string, TableOutput>();
  private alerts: AlertOutput[] = [];
  private plotOrderSlots: number[] = [];
  private batchPlotBufs: Array<Float64Array | undefined> = [];
  private batchPlotCounts = new Int32Array(0);
  private batchPlotSlotCap = 0;
  private skipPlotObjMat = false;
  private hasBatchPlotBufs = false;
  private unconfirmedSnapshot: {
    states: unknown[];
    taStateSlots: Array<TaSlotState | undefined>;
    prevBarClose: number;
  } | null = null;

  setInputOverrides(overrides: Record<string, number | boolean | string>): void {
    this.inputOverrides = { ...overrides };
    this.hasInputOverrides = Object.keys(this.inputOverrides).length > 0;
    this.isFreshReset = false;
  }

  async loadRx5(bytes: Uint8Array): Promise<LoadedScriptHandle> {
    return this.loadRx5Sync(bytes);
  }

  loadRx5Sync(bytes: Uint8Array): LoadedScriptHandle {
    if (this.disposed) throw new Error('VM runtime is disposed');
    const decoded = decodeAndVerifyRx5(bytes);
    if (!this.allowStrategyMode && decoded.manifest.mode !== 'indicator') {
      throw new PermissionDeniedError(`Indicator worker rejects '${decoded.manifest.mode}' package`);
    }
    if (this.allowStrategyMode && decoded.manifest.mode !== 'strategy' && decoded.manifest.mode !== 'algo') {
      throw new PermissionDeniedError(`Strategy runtime rejects '${decoded.manifest.mode}' package`);
    }

    const consts = decoded.constPool.length > 0 ? decodeCanonicalCbor<unknown[]>(decoded.constPool) : [];
    const program = decodeCanonicalCbor<CompiledBytecodeProgram>(decoded.compiledPayload);
    const insLen = verifyBytecodeHeader(program);
    const constCount = consts.length;

    const maxBarsBack = Math.max(16, decoded.manifest.max_bars_back || 500);
    const estimatedHeap =
      (program.seriesNames.length * maxBarsBack * 8) +
      (program.registerCount * 16) +
      (program.varCount * 16) +
      (program.stateCount * 16);

    if (estimatedHeap > decoded.manifest.max_heap_bytes) {
      throw new HeapLimitError(`Required heap ${estimatedHeap} exceeds limit ${decoded.manifest.max_heap_bytes}`);
    }

    const flatCode = new Int32Array(insLen * 6);
    const builtinIdsByPc = new Int16Array(insLen);
    let maxTaSlot = -1;

    const opCallBuiltin = Op.CALL_BUILTIN;
    const opJmp = Op.JMP;
    const opJmpFalse = Op.JMP_FALSE;
    const opLoadConst = Op.LOAD_CONST;
    for (let pc = 0; pc < insLen; pc++) {
      const ins = program.instructions[pc];
      const base = pc * 6;
      const op = ins[0];
      const a = ins[1];
      const b = ins[2];
      if (op === opJmp && (a < 0 || a >= insLen)) {
        throw new SignatureVerificationError(`Out-of-bounds JMP target ${a} at pc ${pc}`);
      }
      if (op === opJmpFalse && (b < 0 || b >= insLen)) {
        throw new SignatureVerificationError(`Out-of-bounds JMP_FALSE target ${b} at pc ${pc}`);
      }
      if (op === opLoadConst && (b < 0 || b >= constCount)) {
        throw new SignatureVerificationError(`Out-of-bounds const index ${b} at pc ${pc}`);
      }
      flatCode[base] = op;
      flatCode[base + 1] = a;
      flatCode[base + 2] = b;
      flatCode[base + 3] = ins[3];
      flatCode[base + 4] = ins[4];
      flatCode[base + 5] = ins[5];
      if (op === opCallBuiltin) {
        const fnName = String(consts[b]);
        if (fnName.startsWith('trade.')) {
          builtinIdsByPc[pc] = this.allowStrategyMode ? BuiltinId.TRADE_CALL : BuiltinId.BLOCKED_TRADE;
        } else {
          builtinIdsByPc[pc] = BUILTIN_ID_BY_NAME[fnName] ?? BuiltinId.UNKNOWN;
        }
        if (ins[3] > maxTaSlot) maxTaSlot = ins[3];
      }
    }

    const mktSlots: number[] = [];
    const mktFieldIds: number[] = [];
    for (let idx = 0; idx < program.seriesNames.length; idx++) {
      const name = program.seriesNames[idx];
      if (name.startsWith('__mkt_')) {
        const fieldId = MARKET_FIELDS[name.slice(6)];
        if (fieldId !== undefined) {
          mktSlots.push(idx);
          mktFieldIds.push(fieldId);
        }
      }
    }

    this.handle = {
      id: decoded.manifest.id,
      sha256: bytesToHex(decoded.contentSha256),
      manifest: decoded.manifest,
      visualSchema: decoded.visualSchema,
    };
    this.defaultOverlay = decoded.manifest.overlay !== false;
    this.defaultPaneIndex = this.defaultOverlay ? 0 : 1;
    this.program = program;
    this.insLen = insLen;
    this.flatCode = flatCode;
    this.builtinIdsByPc = builtinIdsByPc;
    this.maxTaSlot = maxTaSlot;
    this.marketSeriesSlots = Int32Array.from(mktSlots);
    this.marketSeriesFieldIds = Int32Array.from(mktFieldIds);
    this.consts = consts;
    const kwKeys = new Array<string | undefined>(constCount);
    for (let i = 0; i < constCount; i++) {
      const c = consts[i];
      if (typeof c === 'string' && c.length > 5 && c.charCodeAt(0) === 95 && c.startsWith('__kw:')) {
        kwKeys[i] = c.slice(5);
      }
    }
    this.kwKeyByConst = kwKeys;
    this.buildLinearBatchPlan(program.barPc, insLen, program.registerCount, flatCode, builtinIdsByPc, consts);
    this.callLayoutsByPc = this.linearLen > 0 ? [] : new Array(insLen).fill(undefined);
    this.heapBytes = estimatedHeap;
    this.resetRuntimeState();

    return this.handle;
  }

  private buildLinearBatchPlan(
    barPc: number,
    insLen: number,
    regCount: number,
    flatCode: Int32Array,
    builtinIdsByPc: Int16Array,
    consts: unknown[],
  ): void {
    this.linearLen = 0;
    this.linearTailLen = 0;
    this.linearGasCost = 0;
    this.linearDeferDraws = false;
    this.linearRegCount = 0;
    this.linearConstInits = [];
    this.linearPlans = [];
    if (barPc < 0 || barPc >= insLen) return;

    let haltPc = -1;
    for (let pc = barPc; pc < insLen; pc++) {
      const op = flatCode[pc * 6];
      if (op === 31) {
        haltPc = pc;
        break;
      }
      // Straight-line fast SSA mode: reject control flow (26..30 except 28) and LOAD_INPUT (2)
      if (op === 2 || op === 26 || op === 27 || op === 29 || op === 30) return;
      if (op === 28) {
        const bid = builtinIdsByPc[pc];
        const supported =
          bid === 2 || bid === 3 || bid === 4 || bid === 6 ||
          bid === 15 || bid === 16 ||
          (bid >= 35 && bid <= 42 && bid !== 36);
        if (!supported) return;
      }
    }
    if (haltPc < barPc) return;

    const regMap = new Int32Array(regCount);
    for (let r = 0; r < regCount; r++) regMap[r] = r;
    const regConstIdx = new Int32Array(regCount).fill(-1);
    let nextSsaSlot = regCount;
    const maxKeep = haltPc - barPc;
    const constInits: Array<{ slot: number; value: unknown }> = [];
    const constSsaSlots = new Set<number>();
    const emitted = new Int32Array(maxKeep * 6);
    const plans: Array<CallSiteLayout | undefined> = [];
    let outLen = 0;
    let hasDraw = false;
    let drawArgsOk = true;
    const drawDsts = new Set<number>();
    const isConstOrUnset = (r: number): boolean => r < 0 || constSsaSlots.has(r);

    for (let pc = barPc; pc < haltPc; pc++) {
      const base = pc * 6;
      const op = flatCode[base];
      const a = flatCode[base + 1];
      const b = flatCode[base + 2];
      const c = flatCode[base + 3];
      const d = flatCode[base + 4];
      const e = flatCode[base + 5];

      if (op === 1) {
        const slot = nextSsaSlot++;
        constInits.push({ slot, value: consts[b] });
        constSsaSlots.add(slot);
        regMap[a] = slot;
        regConstIdx[a] = b;
        continue;
      }
      if (op === 32) {
        regMap[a] = regMap[b];
        regConstIdx[a] = regConstIdx[b];
        continue;
      }
      if (op === 0) continue;

      const outBase = outLen * 6;
      if (op === 28) {
        const bid = builtinIdsByPc[pc];
        if (bid >= 35) {
          const kwMeta: [Record<string, number>, readonly number[]] =
            bid === 35
              ? [PLOT_KW_SLOTS, PLOT_POS_SLOTS]
              : bid === 37
                ? [PLOT_SHAPE_KW_SLOTS, PLOT_SHAPE_POS_SLOTS]
                : bid === 38
                  ? [DRAW_BOX_KW_SLOTS, POS_5_SLOTS]
                  : bid === 39
                    ? [DRAW_LINE_KW_SLOTS, POS_5_SLOTS]
                    : bid === 40
                      ? [DRAW_LABEL_KW_SLOTS, POS_4_SLOTS]
                      : bid === 41
                        ? [DRAW_TABLE_KW_SLOTS, POS_4_SLOTS]
                        : [DRAW_TABLE_CELL_KW_SLOTS, POS_4_SLOTS];
          const [kwSlots, posSlots] = kwMeta;
          const out = [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
          let posIdx = 0;
          const end = d + e;
          for (let idx = d; idx < end; ) {
            const cIdx = regConstIdx[idx];
            const key = idx + 1 < end && cIdx >= 0 ? this.kwKeyByConst[cIdx] : undefined;
            if (key !== undefined) {
              const slotIdx = kwSlots[key];
              if (slotIdx !== undefined) out[slotIdx] = regMap[idx + 1];
              idx += 2;
            } else {
              if (posIdx < posSlots.length && posSlots[posIdx] >= 0) {
                out[posSlots[posIdx]] = regMap[idx];
              }
              posIdx++;
              idx++;
            }
          }
          const plan: CallSiteLayout = {
            argCount: e,
            checkReg: -1,
            checkVal: '',
            r0: out[0],
            r1: out[1],
            r2: out[2],
            r3: out[3],
            r4: out[4],
            r5: out[5],
            r6: out[6],
            r7: out[7],
            r8: out[8],
            r9: out[9],
            r10: out[10],
            r11: out[11],
            r12: out[12],
            r13: out[13],
            r14: out[14],
          };
          const dst = nextSsaSlot++;
          regMap[a] = dst;
          regConstIdx[a] = -1;
          const planIdx = plans.length;
          plans.push(plan);
          if (bid >= 38 && bid <= 42) {
            hasDraw = true;
            drawDsts.add(dst);
            if (!isConstOrUnset(plan.r0)) drawArgsOk = false;
            else if (
              (bid === 38 || bid === 39) &&
              !(
                isConstOrUnset(plan.r5) &&
                isConstOrUnset(plan.r6) &&
                isConstOrUnset(plan.r7) &&
                isConstOrUnset(plan.r8) &&
                isConstOrUnset(plan.r9) &&
                isConstOrUnset(plan.r10) &&
                isConstOrUnset(plan.r11) &&
                isConstOrUnset(plan.r12) &&
                isConstOrUnset(plan.r13) &&
                isConstOrUnset(plan.r14)
              )
            ) {
              drawArgsOk = false;
            } else if (
              bid === 40 &&
              !(
                isConstOrUnset(plan.r3) &&
                isConstOrUnset(plan.r4) &&
                isConstOrUnset(plan.r5) &&
                isConstOrUnset(plan.r6) &&
                isConstOrUnset(plan.r7)
              )
            ) {
              drawArgsOk = false;
            } else if (bid === 41 && !(isConstOrUnset(plan.r1) && isConstOrUnset(plan.r2) && isConstOrUnset(plan.r3) && isConstOrUnset(plan.r4) && isConstOrUnset(plan.r5))) drawArgsOk = false;
            else if (bid === 42 && !(isConstOrUnset(plan.r1) && isConstOrUnset(plan.r2) && isConstOrUnset(plan.r4) && isConstOrUnset(plan.r5))) drawArgsOk = false;
          }
          emitted[outBase] = 100 + bid;
          emitted[outBase + 1] = dst;
          emitted[outBase + 2] = c;
          emitted[outBase + 3] = planIdx;
          outLen++;
        } else {
          const arg0 = regMap[d];
          const arg1 = e > 1 ? regMap[d + 1] : -1;
          const dst = nextSsaSlot++;
          regMap[a] = dst;
          regConstIdx[a] = -1;
          emitted[outBase] = 100 + bid;
          emitted[outBase + 1] = dst;
          emitted[outBase + 2] = arg0;
          emitted[outBase + 3] = c;
          emitted[outBase + 4] = arg1;
          emitted[outBase + 5] = e;
          outLen++;
        }
        continue;
      }

      if (op === 5 || op === 7 || op === 8) {
        emitted[outBase] = op;
        emitted[outBase + 1] = a;
        emitted[outBase + 2] = regMap[b];
        emitted[outBase + 3] = c;
        emitted[outBase + 4] = d;
        emitted[outBase + 5] = e;
        outLen++;
        continue;
      }

      if (op === 9) {
        const offSlot = regMap[c];
        const dst = nextSsaSlot++;
        regMap[a] = dst;
        regConstIdx[a] = -1;
        emitted[outBase] = 9;
        emitted[outBase + 1] = dst;
        emitted[outBase + 2] = b;
        emitted[outBase + 3] = offSlot;
        outLen++;
        continue;
      }

      if (op === 3 || op === 4 || op === 6) {
        const dst = nextSsaSlot++;
        regMap[a] = dst;
        regConstIdx[a] = -1;
        emitted[outBase] = op;
        emitted[outBase + 1] = dst;
        emitted[outBase + 2] = b;
        emitted[outBase + 3] = c;
        emitted[outBase + 4] = d;
        emitted[outBase + 5] = e;
        outLen++;
        continue;
      }

      const mb = regMap[b];
      const mc = op === 10 || op === 24 || op === 25 ? c : regMap[c];
      const dst = nextSsaSlot++;
      regMap[a] = dst;
      regConstIdx[a] = -1;
      emitted[outBase] = op;
      emitted[outBase + 1] = dst;
      emitted[outBase + 2] = mb;
      emitted[outBase + 3] = mc;
      emitted[outBase + 4] = d;
      emitted[outBase + 5] = e;
      outLen++;
    }

    if (hasDraw && drawArgsOk) {
      for (let k = 0; k < outLen && drawArgsOk; k++) {
        const ob = k * 6;
        const o = emitted[ob];
        if (o >= 135) {
          const p = plans[emitted[ob + 3]]!;
          if (
            drawDsts.has(p.r0) || drawDsts.has(p.r1) || drawDsts.has(p.r2) ||
            drawDsts.has(p.r3) || drawDsts.has(p.r4) || drawDsts.has(p.r5) ||
            drawDsts.has(p.r6) || drawDsts.has(p.r7) || drawDsts.has(p.r8)
          ) {
            drawArgsOk = false;
          }
        } else if (o >= 100) {
          if (drawDsts.has(emitted[ob + 2]) || (emitted[ob + 5] > 1 && drawDsts.has(emitted[ob + 4]))) {
            drawArgsOk = false;
          }
        } else if (o === 5 || o === 7 || o === 8 || o === 10 || o === 24 || o === 25) {
          if (drawDsts.has(emitted[ob + 2])) drawArgsOk = false;
        } else if (o === 9) {
          if (drawDsts.has(emitted[ob + 3])) drawArgsOk = false;
        } else if (o !== 3 && o !== 4 && o !== 6) {
          if (drawDsts.has(emitted[ob + 2]) || drawDsts.has(emitted[ob + 3])) drawArgsOk = false;
        }
      }
    }

    const deferOk = hasDraw && drawArgsOk;
    if (deferOk) {
      const lastBarOnly = new Uint8Array(outLen);
      for (let k = 0; k < outLen; k++) {
        const o = emitted[k * 6];
        if (o >= 138 && o <= 142) lastBarOnly[k] = 1;
      }
      const opReadsSlot = (j: number, slot: number): boolean => {
        const ob = j * 6;
        const o = emitted[ob];
        if (o >= 135) {
          const p = plans[emitted[ob + 3]]!;
          return (
            p.r0 === slot || p.r1 === slot || p.r2 === slot ||
            p.r3 === slot || p.r4 === slot || p.r5 === slot ||
            p.r6 === slot || p.r7 === slot || p.r8 === slot
          );
        }
        if (o >= 100) {
          return emitted[ob + 2] === slot || (emitted[ob + 5] > 1 && emitted[ob + 4] === slot);
        }
        if (o === 5 || o === 7 || o === 8 || o === 10 || o === 24 || o === 25) return emitted[ob + 2] === slot;
        if (o === 9) return emitted[ob + 3] === slot;
        if (o === 3 || o === 4 || o === 6) return false;
        return emitted[ob + 2] === slot || emitted[ob + 3] === slot;
      };
      for (let k = outLen - 1; k >= 0; k--) {
        if (lastBarOnly[k]) continue;
        const kb = k * 6;
        const ko = emitted[kb];
        const isPure = ko === 3 || ko === 4 || ko === 6 || ko === 9 || (ko >= 10 && ko <= 25);
        if (!isPure) continue;
        const kDst = emitted[kb + 1];
        const varSlot = ko === 4 ? emitted[kb + 2] : -1;
        const stateSlot = ko === 6 ? emitted[kb + 2] : -1;
        let blocked = false;
        for (let j = k + 1; j < outLen; j++) {
          if (lastBarOnly[j]) continue;
          if (opReadsSlot(j, kDst)) {
            blocked = true;
            break;
          }
          const jo = emitted[j * 6];
          if (varSlot >= 0 && jo === 5 && emitted[j * 6 + 1] === varSlot) {
            blocked = true;
            break;
          }
          if (stateSlot >= 0 && jo === 7 && emitted[j * 6 + 1] === stateSlot) {
            blocked = true;
            break;
          }
        }
        if (!blocked) lastBarOnly[k] = 1;
      }

      let mainLen = 0;
      let tailLen = 0;
      for (let k = 0; k < outLen; k++) {
        if (lastBarOnly[k]) tailLen++;
        else mainLen++;
      }
      const mainCode = new Int32Array(mainLen * 6);
      const tailCode = new Int32Array(tailLen * 6);
      let mi = 0;
      let ti = 0;
      for (let k = 0; k < outLen; k++) {
        const kb = k * 6;
        if (lastBarOnly[k]) {
          tailCode.set(emitted.subarray(kb, kb + 6), ti * 6);
          ti++;
        } else {
          mainCode.set(emitted.subarray(kb, kb + 6), mi * 6);
          mi++;
        }
      }
      this.linearCode = mainCode;
      this.linearLen = mainLen;
      this.linearTailCode = tailCode;
      this.linearTailLen = tailLen;
    } else {
      this.linearCode = emitted;
      this.linearLen = outLen;
      this.linearTailCode = new Int32Array(0);
      this.linearTailLen = 0;
    }
    this.linearPlans = plans;
    this.linearConstInits = constInits;
    this.linearRegCount = nextSsaSlot;
    this.linearGasCost = haltPc - barPc + 1;
    this.linearDeferDraws = deferOk;
  }

  resetRuntimeState(): void {
    if (!this.program || !this.handle) return;
    const cap = Math.max(16, this.handle.manifest.max_bars_back || 500);
    const regSize = Math.max(this.program.registerCount, this.linearRegCount);
    if (this.regs.length !== regSize) {
      this.regs = new Array(regSize).fill(0);
    } else {
      this.regs.fill(0);
    }
    if (this.vars.length !== this.program.varCount) {
      this.vars = new Array(this.program.varCount).fill(0);
    } else {
      this.vars.fill(0);
    }
    if (this.states.length !== this.program.stateCount) {
      this.states = new Array(this.program.stateCount).fill(0);
    } else {
      this.states.fill(0);
    }
    if (
      this.seriesBuffers.length === this.program.seriesNames.length &&
      (this.seriesBuffers.length === 0 || this.seriesBuffers[0].capacity === cap)
    ) {
      for (let i = 0; i < this.seriesBuffers.length; i++) {
        this.seriesBuffers[i].clear();
      }
    } else {
      this.seriesBuffers = this.program.seriesNames.map(() => new FixedRingBuffer(cap));
    }
    const taCount = this.maxTaSlot + 1;
    if (this.taStateSlots.length !== taCount) {
      this.taStateSlots = new Array<TaSlotState>(taCount);
    }
    for (let i = 0; i < taCount; i++) {
      this.taStateSlots[i] = createTaState();
    }
    this.barIndex = -1;
    this.currentBarIndex = -1;
    this.prevBarClose = Number.NaN;
    this.unconfirmedSnapshot = null;
    this.clearOutputs();

    const gasLimit = this.handle.manifest.gas_limit_per_bar;
    this.executeInitFast(this.program.stateInitPc, gasLimit);
    this.executeInitFast(this.program.initPc, gasLimit);
    this.isFreshReset = true;
  }

  private executeInitFast(startPc: number, gasLimit: number): void {
    const insLen = this.insLen;
    const flatCode = this.flatCode;
    const regs = this.regs;
    const vars = this.vars;
    const states = this.states;
    const consts = this.consts;
    let pc = startPc;
    let gas = 0;
    while (pc >= 0 && pc < insLen) {
      if (++gas > gasLimit) throwGasLimit(gasLimit, pc);
      const base = pc * 6;
      const op = flatCode[base];
      const a = flatCode[base + 1];
      const b = flatCode[base + 2];
      pc++;
      if (op === 31) return;
      if (op === 0) continue;
      if (op === 1) {
        regs[a] = consts[b];
      } else if (op === 2) {
        if (this.hasInputOverrides) {
          const inputId = String(consts[b]);
          if (Object.prototype.hasOwnProperty.call(this.inputOverrides, inputId)) {
            const ov = this.inputOverrides[inputId];
            if (typeof ov === 'string') {
              const fid = lookupMarketFieldId(ov);
              regs[a] = fid !== undefined ? this.readMarketField(fid) : ov;
            } else {
              regs[a] = ov;
            }
          }
        }
      } else if (op === 4) {
        regs[a] = vars[b];
      } else if (op === 5) {
        vars[a] = regs[b];
      } else if (op === 6) {
        regs[a] = states[b];
      } else if (op === 7) {
        states[a] = regs[b];
      } else if (op === 32) {
        regs[a] = regs[b];
      } else {
        this.executeFrom(pc - 1, Math.max(1, gasLimit - gas + 1));
        return;
      }
    }
  }

  clearOutputs(): void {
    const slotLen = this.maxTaSlot + 1;
    this.plotsBySlot = new Array(slotLen).fill(undefined);
    this.hlinesBySlot = new Array(slotLen).fill(undefined);
    this.boxBySlot = new Array(slotLen).fill(undefined);
    this.lineBySlot = new Array(slotLen).fill(undefined);
    this.labelBySlot = new Array(slotLen).fill(undefined);
    this.tableBySlot = new Array(slotLen).fill(undefined);
    this.lastTableRef = EMPTY_TABLE_SENTINEL;
    this.plotsByKey.clear();
    this.plotOrderSlots = [];
    this.batchPlotBufs = new Array(slotLen).fill(undefined);
    this.batchPlotCounts = new Int32Array(slotLen);
    this.hasBatchPlotBufs = false;
    this.markers = [];
    this.hlinesByKey.clear();
    this.boxesById.clear();
    this.linesById.clear();
    this.labelsById.clear();
    this.tablesById.clear();
    this.alerts = [];
    this.orderIntents = [];
    this.stepOrderIntents = [];
  }

  private setCurrentBarFromInput(bar: BarInput, barIdx: number): void {
    const st = this.currentBarState;
    st.time = bar.time;
    st.open = bar.open;
    st.high = bar.high;
    st.low = bar.low;
    st.close = bar.close;
    st.volume = bar.volume;
    st.barIndex = barIdx;
    st.bid = bar.bid;
    st.ask = bar.ask;
    st.isBarClosed = bar.isBarClosed !== false;
    st.isRealtime = Boolean(bar.isRealtime);
    this.currentBarIndex = barIdx;
  }

  stepBar(bar: BarInput): RuntimeStepResult {
    if (!this.program || !this.handle) {
      return {
        ok: false,
        gasUsed: 0,
        heapBytes: 0,
        error: { code: 'ORR3004', severity: 'error', message: 'No .rx5 package loaded', line: 1, column: 1 },
      };
    }

    this.isFreshReset = false;
    this.stepOrderIntents.length = 0;
    if (this.hasBatchPlotBufs) this.materializeAllBatchPlots();
    const isClosed = bar.isBarClosed !== false;
    if (isClosed) {
      if (this.unconfirmedSnapshot) {
        this.restoreInternalSnapshot(this.unconfirmedSnapshot);
        this.unconfirmedSnapshot = null;
      }
      this.barIndex++;
      this.setCurrentBarFromInput(bar, bar.barIndex ?? this.barIndex);
      this.pushMarketSeries(this.currentBarState, false);
    } else {
      if (!this.unconfirmedSnapshot) {
        this.unconfirmedSnapshot = this.captureInternalSnapshot();
        this.barIndex++;
        this.setCurrentBarFromInput(bar, bar.barIndex ?? this.barIndex);
        this.pushMarketSeries(this.currentBarState, false);
      } else {
        this.restoreInternalSnapshot(this.unconfirmedSnapshot);
        this.setCurrentBarFromInput(bar, bar.barIndex ?? this.barIndex);
        this.pushMarketSeries(this.currentBarState, true);
      }
    }

    try {
      const gasUsed = this.executeFrom(this.program.barPc, this.handle.manifest.gas_limit_per_bar);
      if (isClosed) {
        this.prevBarClose = bar.close;
      }
      return { ok: true, gasUsed, heapBytes: this.heapBytes };
    } catch (err) {
      const code = err instanceof GasLimitError
        ? 'ORR3001'
        : err instanceof HeapLimitError
          ? 'ORR3002'
          : err instanceof PermissionDeniedError
            ? 'ORR3003'
            : 'ORR3004';
      return {
        ok: false,
        gasUsed: this.handle.manifest.gas_limit_per_bar,
        heapBytes: this.heapBytes,
        error: {
          code,
          severity: 'error',
          message: err instanceof Error ? err.message : String(err),
          line: 1,
          column: 1,
        },
      };
    }
  }

  stepTick(tick: TickInput): RuntimeStepResult {
    const bar: BarInput = {
      ...this.currentBar,
      time: tick.time || this.currentBar.time,
      close: tick.bid,
      high: Math.max(this.currentBar.high || tick.bid, tick.bid),
      low: this.currentBar.low > 0 ? Math.min(this.currentBar.low, tick.bid) : tick.bid,
      bid: tick.bid,
      ask: tick.ask,
      isBarClosed: false,
      isRealtime: true,
    };
    const res = this.stepBar(bar);
    if (!res.ok || !this.program || !this.handle) return res;
    try {
      const extraGas = this.executeFrom(this.program.tickPc, Math.max(50_000, this.handle.manifest.gas_limit_per_bar - res.gasUsed));
      return { ok: true, gasUsed: res.gasUsed + extraGas, heapBytes: this.heapBytes };
    } catch (err) {
      return {
        ok: false,
        gasUsed: this.handle.manifest.gas_limit_per_bar,
        heapBytes: this.heapBytes,
        error: {
          code: err instanceof GasLimitError ? 'ORR3001' : 'ORR3004',
          severity: 'error',
          message: err instanceof Error ? err.message : String(err),
          line: 1,
          column: 1,
        },
      };
    }
  }

  executeBars(
    bars: readonly BarInput[],
    inputOverrides?: Record<string, number | boolean | string>,
  ): { stepResult: RuntimeStepResult; outputs: RuntimeOutputs; totalGasUsed: number } {
    if (!this.program || !this.handle) {
      return {
        stepResult: {
          ok: false,
          gasUsed: 0,
          heapBytes: 0,
          error: { code: 'ORR3004', severity: 'error', message: 'No .rx5 package loaded', line: 1, column: 1 },
        },
        outputs: this.getOutputs(),
        totalGasUsed: 0,
      };
    }
    if (inputOverrides) {
      this.setInputOverrides(inputOverrides);
    }
    if (!this.isFreshReset) {
      this.resetRuntimeState();
    } else if (this.hasBatchPlotBufs) {
      this.materializeAllBatchPlots();
    }
    this.isFreshReset = false;

    const barPc = this.program.barPc;
    const gasLimit = this.handle.manifest.gas_limit_per_bar;
    let totalGasUsed = 0;
    let lastResult: RuntimeStepResult = { ok: true, gasUsed: 0, heapBytes: this.heapBytes };
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      if (bar.isBarClosed !== false && !this.unconfirmedSnapshot) {
        this.barIndex++;
        this.setCurrentBarFromInput(bar, bar.barIndex ?? this.barIndex);
        this.pushMarketSeries(this.currentBarState, false);
        try {
          const gasUsed = this.executeFrom(barPc, gasLimit);
          this.prevBarClose = bar.close;
          totalGasUsed += gasUsed;
          lastResult = { ok: true, gasUsed, heapBytes: this.heapBytes };
        } catch (err) {
          const code = err instanceof GasLimitError
            ? 'ORR3001'
            : err instanceof HeapLimitError
              ? 'ORR3002'
              : err instanceof PermissionDeniedError
                ? 'ORR3003'
                : 'ORR3004';
          lastResult = {
            ok: false,
            gasUsed: gasLimit,
            heapBytes: this.heapBytes,
            error: {
              code,
              severity: 'error',
              message: err instanceof Error ? err.message : String(err),
              line: 1,
              column: 1,
            },
          };
          totalGasUsed += gasLimit;
          break;
        }
      } else {
        lastResult = this.stepBar(bar);
        totalGasUsed += lastResult.gasUsed;
        if (!lastResult.ok) break;
      }
    }
    return {
      stepResult: lastResult,
      outputs: this.getOutputs(),
      totalGasUsed,
    };
  }

  /**
   * Executes packed `[time, open, high, low, close, volume, barIndex, flags]` bars
   * received via zero-copy Transferable `Float64Array` from worker host.
   */
  executePackedBars(
    packed: Float64Array,
    inputOverrides?: Record<string, number | boolean | string>,
  ): { stepResult: RuntimeStepResult; outputs: RuntimeOutputs; totalGasUsed: number } {
    if (!this.program || !this.handle) {
      return {
        stepResult: {
          ok: false,
          gasUsed: 0,
          heapBytes: 0,
          error: { code: 'ORR3004', severity: 'error', message: 'No .rx5 package loaded', line: 1, column: 1 },
        },
        outputs: this.getOutputs(),
        totalGasUsed: 0,
      };
    }
    if (inputOverrides) {
      this.setInputOverrides(inputOverrides);
    }
    if (!this.isFreshReset) {
      this.resetRuntimeState();
    } else if (this.hasBatchPlotBufs) {
      this.materializeAllBatchPlots();
    }
    this.isFreshReset = false;

    const barCount = Math.floor(packed.length / 8);
    const barPc = this.program.barPc;
    const gasLimit = this.handle.manifest.gas_limit_per_bar;
    let totalGasUsed = 0;
    let lastGasUsed = 0;
    let lastResult: RuntimeStepResult = { ok: true, gasUsed: 0, heapBytes: this.heapBytes };

    const barCursor = this.currentBarState;
    barCursor.bid = undefined;
    barCursor.ask = undefined;
    barCursor.isBarClosed = true;

    try {
      let startIdx = 0;
      if ((this.linearLen > 0 || this.linearTailLen > 0) && !this.unconfirmedSnapshot && this.linearGasCost <= gasLimit) {
        let allClosed = true;
        for (let i = 0; i < barCount; i++) {
          if ((packed[i * 8 + 7] & 1) === 0) {
            allClosed = false;
            break;
          }
        }
        if (allClosed && barCount > 0) {
          this.executePackedLinearBars(packed, barCount);
          lastGasUsed = this.linearGasCost;
          totalGasUsed = this.linearGasCost * barCount;
          startIdx = barCount;
        }
      }
      for (let i = startIdx; i < barCount; i++) {
        const off = i * 8;
        const flags = packed[off + 7];
        const isClosed = (flags & 1) !== 0;
        if (isClosed && !this.unconfirmedSnapshot) {
          barCursor.time = packed[off];
          barCursor.open = packed[off + 1];
          barCursor.high = packed[off + 2];
          barCursor.low = packed[off + 3];
          barCursor.close = packed[off + 4];
          barCursor.volume = packed[off + 5];
          const bIdx = packed[off + 6];
          this.barIndex++;
          this.currentBarIndex = Number.isFinite(bIdx) ? bIdx : this.barIndex;
          barCursor.barIndex = this.currentBarIndex;
          barCursor.isRealtime = (flags & 2) !== 0;
          this.pushMarketSeries(barCursor, false);
          lastGasUsed = this.executeFrom(barPc, gasLimit);
          this.prevBarClose = barCursor.close;
          totalGasUsed += lastGasUsed;
        } else {
          lastResult = this.stepBar({
            time: packed[off],
            open: packed[off + 1],
            high: packed[off + 2],
            low: packed[off + 3],
            close: packed[off + 4],
            volume: packed[off + 5],
            barIndex: Number.isFinite(packed[off + 6]) ? packed[off + 6] : undefined,
            isBarClosed: isClosed,
            isRealtime: (flags & 2) !== 0,
          });
          totalGasUsed += lastResult.gasUsed;
          if (!lastResult.ok) break;
        }
      }
      if (lastResult.ok) {
        lastResult = { ok: true, gasUsed: lastGasUsed, heapBytes: this.heapBytes };
      }
    } catch (err) {
      const code = err instanceof GasLimitError
        ? 'ORR3001'
        : err instanceof HeapLimitError
          ? 'ORR3002'
          : err instanceof PermissionDeniedError
            ? 'ORR3003'
            : 'ORR3004';
      lastResult = {
        ok: false,
        gasUsed: gasLimit,
        heapBytes: this.heapBytes,
        error: {
          code,
          severity: 'error',
          message: err instanceof Error ? err.message : String(err),
          line: 1,
          column: 1,
        },
      };
      totalGasUsed += gasLimit;
    }

    if (!this.skipPlotObjMat && this.hasBatchPlotBufs) {
      this.materializeAllBatchPlots();
    }
    return {
      stepResult: lastResult,
      outputs: this.getOutputs(),
      totalGasUsed,
    };
  }

  executePackedBarsForPort(
    packed: Float64Array,
    inputOverrides?: Record<string, number | boolean | string>,
  ): {
    stepResult: RuntimeStepResult;
    outputs: RuntimeOutputs;
    totalGasUsed: number;
    packedPlots: Array<{ plotIndex: number; data: Float64Array }>;
  } {
    this.skipPlotObjMat = true;
    try {
      const exec = this.executePackedBars(packed, inputOverrides);
      const packedPlots: Array<{ plotIndex: number; data: Float64Array }> = [];
      if (this.hasBatchPlotBufs) {
        for (let i = 0; i < this.plotOrderSlots.length; i++) {
          const taSlot = this.plotOrderSlots[i];
          const cnt = this.batchPlotCounts[taSlot];
          if (cnt > 0) {
            const buf = this.batchPlotBufs[taSlot]!;
            packedPlots.push({
              plotIndex: i,
              data: cnt * 2 === buf.length ? buf.slice() : buf.slice(0, cnt * 2),
            });
          }
        }
      }
      return { ...exec, packedPlots };
    } finally {
      this.skipPlotObjMat = false;
    }
  }

  private materializeBatchPlot(taSlot: number): void {
    const cnt = this.batchPlotCounts[taSlot];
    if (cnt <= 0) return;
    const series = this.plotsBySlot[taSlot];
    const buf = this.batchPlotBufs[taSlot];
    this.batchPlotCounts[taSlot] = 0;
    if (!series || !buf) return;
    const pts = series.points;
    for (let j = 0; j < cnt; j++) {
      pts.push({ time: buf[j * 2], value: buf[j * 2 + 1] });
    }
  }

  private materializeAllBatchPlots(): void {
    for (let i = 0; i < this.plotOrderSlots.length; i++) {
      this.materializeBatchPlot(this.plotOrderSlots[i]);
    }
    this.hasBatchPlotBufs = false;
  }

  getOutputs(): RuntimeOutputs {
    if (!this.skipPlotObjMat && this.hasBatchPlotBufs) {
      this.materializeAllBatchPlots();
    }
    return {
      plots: this.plotsByKey.size === 0 ? [] : Array.from(this.plotsByKey.values()),
      markers: this.markers.length === 0 ? [] : this.markers.slice(),
      hlines: this.hlinesByKey.size === 0 ? [] : Array.from(this.hlinesByKey.values()),
      boxes: this.boxesById.size === 0 ? [] : Array.from(this.boxesById.values()),
      lines: this.linesById.size === 0 ? [] : Array.from(this.linesById.values()),
      labels: this.labelsById.size === 0 ? [] : Array.from(this.labelsById.values()),
      tables: this.tablesById.size === 0 ? [] : Array.from(this.tablesById.values()),
      orderIntents: this.orderIntents.length === 0 ? [] : this.orderIntents.slice(),
      alerts: this.alerts.length === 0 ? [] : this.alerts.slice(),
    };
  }

  getStateSnapshot(): Uint8Array {
    return new TextEncoder().encode(
      JSON.stringify({
        barIndex: this.barIndex,
        states: this.states,
        prevBarClose: this.prevBarClose,
      }),
    );
  }

  restoreStateSnapshot(snapshot: Uint8Array): void {
    const parsed = JSON.parse(new TextDecoder().decode(snapshot)) as {
      barIndex: number;
      states: unknown[];
      prevBarClose: number;
    };
    this.barIndex = parsed.barIndex;
    this.currentBarIndex = parsed.barIndex;
    this.states = Array.isArray(parsed.states) ? parsed.states : [];
    this.prevBarClose = parsed.prevBarClose;
    this.isFreshReset = false;
  }

  dispose(): void {
    this.disposed = true;
    this.clearOutputs();
    this.seriesBuffers = [];
    this.taStateSlots = [];
  }

  private captureInternalSnapshot() {
    const taCopy = new Array<TaSlotState | undefined>(this.taStateSlots.length);
    for (let i = 0; i < this.taStateSlots.length; i++) {
      const st = this.taStateSlots[i];
      if (st) taCopy[i] = cloneTaState(st);
    }
    return {
      states: this.states.slice(),
      taStateSlots: taCopy,
      prevBarClose: this.prevBarClose,
    };
  }

  private restoreInternalSnapshot(snap: {
    states: unknown[];
    taStateSlots: Array<TaSlotState | undefined>;
    prevBarClose: number;
  }): void {
    this.states = snap.states.slice();
    const taCopy = new Array<TaSlotState | undefined>(snap.taStateSlots.length);
    for (let i = 0; i < snap.taStateSlots.length; i++) {
      const st = snap.taStateSlots[i];
      if (st) taCopy[i] = cloneTaState(st);
    }
    this.taStateSlots = taCopy;
    this.prevBarClose = snap.prevBarClose;
  }

  private executePackedLinearBars(packed: Float64Array, barCount: number): void {
    const linearCode = this.linearCode;
    const linearPlans = this.linearPlans;
    const linearLen = this.linearLen;
    const regs = this.regs;
    const vars = this.vars;
    const states = this.states;
    const consts = this.consts;
    const seriesBuffers = this.seriesBuffers;
    const taSlots = this.taStateSlots;
    const barCursor = this.currentBarState;
    this.batchPlotSlotCap = barCount;
    try {

    const constInits = this.linearConstInits;
    for (let i = 0; i < constInits.length; i++) {
      const init = constInits[i];
      regs[init.slot] = init.value;
    }

    const mktSlots = this.marketSeriesSlots;
    const mktFieldIds = this.marketSeriesFieldIds;
    const mktCount = mktSlots.length;
    const mktBuf0 = mktCount === 1 ? seriesBuffers[mktSlots[0]] : undefined;
    const mktFid0 = mktCount === 1 ? mktFieldIds[0] : -1;

    for (let i = 0; i < barCount; i++) {
      const off = i * 8;
      const flags = packed[off + 7];
      barCursor.time = packed[off];
      barCursor.open = packed[off + 1];
      barCursor.high = packed[off + 2];
      barCursor.low = packed[off + 3];
      barCursor.close = packed[off + 4];
      barCursor.volume = packed[off + 5];
      const bIdx = packed[off + 6];
      this.barIndex++;
      this.currentBarIndex = Number.isFinite(bIdx) ? bIdx : this.barIndex;
      barCursor.barIndex = this.currentBarIndex;
      barCursor.isRealtime = (flags & 2) !== 0;
      if (mktCount === 1 && mktBuf0) {
        mktBuf0.push(mktFid0 === 5 ? barCursor.time : mktFid0 === 3 ? barCursor.close : this.readMarketField(mktFid0, barCursor));
      } else if (mktCount > 1) {
        this.pushMarketSeries(barCursor, false);
      }

      for (let k = 0; k < linearLen; k++) {
        const base = k * 6;
        const op = linearCode[base];
        const a = linearCode[base + 1];
        const b = linearCode[base + 2];
        const c = linearCode[base + 3];
        const d = linearCode[base + 4];
        const e = linearCode[base + 5];

        switch (op) {
          case 3:
            regs[a] =
              b === 3
                ? barCursor.close
                : b === 1
                  ? barCursor.high
                  : b === 2
                    ? barCursor.low
                    : b === 0
                      ? barCursor.open
                      : b === 6
                        ? barCursor.barIndex
                        : b === 5
                          ? barCursor.time
                          : b === 4
                            ? barCursor.volume
                            : this.readMarketField(b, barCursor);
            break;
          case 4:
            regs[a] = vars[b];
            break;
          case 5:
            vars[a] = regs[b];
            break;
          case 9:
            regs[a] = seriesBuffers[b]?.get(Math.floor(Number(regs[c]))) ?? Number.NaN;
            break;
          case 103:
            regs[a] = computeEmaStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
            break;
          case 102:
            regs[a] = computeSmaStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
            break;
          case 104:
            regs[a] = computeRmaStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
            break;
          case 106:
            regs[a] = computeRsiStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
            break;
          case 115: {
            const av = Number(regs[b]);
            const bv = Number(regs[d]);
            const st = taSlots[c]!;
            const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && av > bv && st.prevA <= st.prevB;
            st.prevA = av;
            st.prevB = bv;
            regs[a] = crossed;
            break;
          }
          case 116: {
            const av = Number(regs[b]);
            const bv = Number(regs[d]);
            const st = taSlots[c]!;
            const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && av < bv && st.prevA >= st.prevB;
            st.prevA = av;
            st.prevB = bv;
            regs[a] = crossed;
            break;
          }
          case 135:
            regs[a] = this.invokePlotWithPlan(linearPlans[c]!, b);
            break;
          case 137: {
            const plan = linearPlans[c]!;
            regs[a] = plan.r0 >= 0 && regs[plan.r0] ? this.invokePlotShapeWithPlan(plan, b) : false;
            break;
          }
          case 138:
            regs[a] = this.invokeDrawBoxWithPlan(linearPlans[c]!, b);
            break;
          case 139:
            regs[a] = this.invokeDrawLineWithPlan(linearPlans[c]!, b);
            break;
          case 140:
            regs[a] = this.invokeDrawLabelWithPlan(linearPlans[c]!, b);
            break;
          case 141:
            regs[a] = this.invokeDrawTableWithPlan(linearPlans[c]!, b);
            break;
          case 142:
            regs[a] = this.invokeDrawTableCellWithPlan(linearPlans[c]!);
            break;
          default:
            this.executeScalarOp(op, a, b, c, regs, states, consts, seriesBuffers);
            break;
        }
      }
    }
    if (barCount > 0) {
      if (this.linearTailLen > 0) {
        this.executeLinearTailOps(
          this.linearTailCode,
          this.linearTailLen,
          linearPlans,
          regs,
          vars,
          states,
          consts,
          seriesBuffers,
          barCursor,
        );
      }
      this.prevBarClose = barCursor.close;
    }
    } finally {
      this.batchPlotSlotCap = 0;
    }
  }

  private executeLinearTailOps(
    tailCode: Int32Array,
    tailLen: number,
    linearPlans: Array<CallSiteLayout | undefined>,
    regs: unknown[],
    vars: unknown[],
    states: unknown[],
    consts: unknown[],
    seriesBuffers: FixedRingBuffer[],
    barCursor: typeof this.currentBarState,
  ): void {
    for (let k = 0; k < tailLen; k++) {
      const base = k * 6;
      const op = tailCode[base];
      const a = tailCode[base + 1];
      const b = tailCode[base + 2];
      const c = tailCode[base + 3];
      switch (op) {
        case 3:
          regs[a] = this.readMarketField(b, barCursor);
          break;
        case 4:
          regs[a] = vars[b];
          break;
        case 6:
          regs[a] = states[b];
          break;
        case 9:
          regs[a] = seriesBuffers[b]?.get(Math.floor(Number(regs[c]))) ?? Number.NaN;
          break;
        case 138:
          regs[a] = this.invokeDrawBoxWithPlan(linearPlans[c]!, b);
          break;
        case 139:
          regs[a] = this.invokeDrawLineWithPlan(linearPlans[c]!, b);
          break;
        case 140:
          regs[a] = this.invokeDrawLabelWithPlan(linearPlans[c]!, b);
          break;
        case 141:
          regs[a] = this.invokeDrawTableWithPlan(linearPlans[c]!, b);
          break;
        case 142:
          regs[a] = this.invokeDrawTableCellWithPlan(linearPlans[c]!);
          break;
        default:
          this.executeScalarOp(op, a, b, c, regs, states, consts, seriesBuffers);
          break;
      }
    }
  }

  private executeScalarOp(
    op: number,
    a: number,
    b: number,
    c: number,
    regs: unknown[],
    states: unknown[],
    consts: unknown[],
    seriesBuffers: FixedRingBuffer[],
  ): void {
    switch (op) {
      case 6:
        regs[a] = states[b];
        break;
      case 7:
        states[a] = regs[b];
        break;
      case 8:
        seriesBuffers[a]?.push(Number(regs[b]));
        break;
      case 10: {
        const obj = regs[b] as Record<string, unknown> | unknown[] | null;
        const prop = consts[c] as string | number;
        regs[a] = obj != null && typeof obj === 'object' ? (obj as Record<string | number, unknown>)[prop] : Number.NaN;
        break;
      }
      case 11:
        regs[a] = typeof regs[b] === 'string' || typeof regs[c] === 'string'
          ? `${String(regs[b] ?? '')}${String(regs[c] ?? '')}`
          : Number(regs[b]) + Number(regs[c]);
        break;
      case 12:
        regs[a] = Number(regs[b]) - Number(regs[c]);
        break;
      case 13:
        regs[a] = Number(regs[b]) * Number(regs[c]);
        break;
      case 14: {
        const denom = Number(regs[c]);
        regs[a] = denom === 0 ? Number.NaN : Number(regs[b]) / denom;
        break;
      }
      case 15: {
        const denom = Number(regs[c]);
        regs[a] = denom === 0 ? Number.NaN : Number(regs[b]) % denom;
        break;
      }
      case 16:
        regs[a] = regs[b] === regs[c];
        break;
      case 17:
        regs[a] = regs[b] !== regs[c];
        break;
      case 18:
        regs[a] = Number(regs[b]) < Number(regs[c]);
        break;
      case 19:
        regs[a] = Number(regs[b]) <= Number(regs[c]);
        break;
      case 20:
        regs[a] = Number(regs[b]) > Number(regs[c]);
        break;
      case 21:
        regs[a] = Number(regs[b]) >= Number(regs[c]);
        break;
      case 22:
        regs[a] = Boolean(regs[b]) && Boolean(regs[c]);
        break;
      case 23:
        regs[a] = Boolean(regs[b]) || Boolean(regs[c]);
        break;
      case 24:
        regs[a] = -Number(regs[b]);
        break;
      case 25:
        regs[a] = !Boolean(regs[b]);
        break;
      default:
        break;
    }
  }

  private pushMarketSeries(bar: BarInput, overwrite: boolean): void {
    const slots = this.marketSeriesSlots;
    const fields = this.marketSeriesFieldIds;
    const bufs = this.seriesBuffers;
    for (let i = 0; i < slots.length; i++) {
      const fid = fields[i];
      const val =
        fid === 3
          ? bar.close
          : fid === 5
            ? bar.time
            : fid === 1
              ? bar.high
              : fid === 2
                ? bar.low
                : fid === 0
                  ? bar.open
                  : fid === 4
                    ? bar.volume
                    : this.readMarketField(fid, bar);
      const buf = bufs[slots[i]];
      if (buf) {
        if (overwrite) buf.overwriteLatest(val);
        else buf.push(val);
      }
    }
  }

  private readMarketField(fieldId: number, bar = this.currentBar): number {
    switch (fieldId) {
      case 0: return bar.open;
      case 1: return bar.high;
      case 2: return bar.low;
      case 3: return bar.close;
      case 4: return bar.volume;
      case 5: return bar.time;
      case 6: return bar.barIndex ?? this.currentBarIndex;
      case 7: return (bar.high + bar.low) * 0.5;
      case 8: return (bar.high + bar.low + bar.close) / 3;
      case 9: return (bar.open + bar.high + bar.low + bar.close) * 0.25;
      case 10: return bar.bid ?? bar.close;
      case 11: return bar.ask ?? bar.close;
      case 12: return (bar.ask ?? bar.close) - (bar.bid ?? bar.close);
      case 13: return bar.isBarClosed === false ? 0 : 1;
      case 14: return bar.isRealtime ? 1 : 0;
      case 15:
      case 16:
      case 17:
      case 18:
      case 19:
      case 20:
      case 21:
      case 22: {
        if (!this.allowStrategyMode) {
          throwPermissionDenied('Account/position fields are blocked in indicator worker');
        }
        switch (fieldId) {
          case 15: return this.accountState.balance;
          case 16: return this.accountState.equity;
          case 17: return this.accountState.freeMargin;
          case 18: return this.accountState.margin;
          case 19: return this.accountState.positionSize;
          case 20: return this.accountState.positionAvgPrice;
          case 21: return this.accountState.positionPnl;
          case 22: return this.accountState.positionCount;
        }
      }
      default: return Number.NaN;
    }
  }

  private executeFrom(startPc: number, gasLimit: number): number {
    const insLen = this.insLen;
    const flatCode = this.flatCode;
    const builtinIds = this.builtinIdsByPc;
    const regs = this.regs;
    const vars = this.vars;
    const states = this.states;
    const consts = this.consts;
    const seriesBuffers = this.seriesBuffers;
    let callStack: Array<{ retPc: number; dstReg: number; savedVars: unknown[]; savedRegs: unknown[] }> | null = null;

    let pc = startPc;
    let gas = 0;

    while (pc >= 0 && pc < insLen) {
      if (++gas > gasLimit) {
        throwGasLimit(gasLimit, pc);
      }
      const curPc = pc++;
      const base = curPc * 6;
      const op = flatCode[base];
      const a = flatCode[base + 1];
      const b = flatCode[base + 2];
      const c = flatCode[base + 3];
      const d = flatCode[base + 4];
      const e = flatCode[base + 5];

      // Literal opcode numbers allow V8 to emit an O(1) jump table even under Vite SSR transforms.
      switch (op) {
        case 0: // Op.NOP
          break;
        case 1: // Op.LOAD_CONST
          regs[a] = consts[b];
          break;
        case 2: { // Op.LOAD_INPUT
          const inputId = String(consts[b]);
          if (this.hasInputOverrides && Object.prototype.hasOwnProperty.call(this.inputOverrides, inputId)) {
            regs[a] = this.inputOverrides[inputId];
          }
          if ((c === 1 || this.hasInputOverrides) && typeof regs[a] === 'string') {
            const fid = lookupMarketFieldId(regs[a] as string);
            if (fid !== undefined) {
              regs[a] = this.readMarketField(fid);
            }
          }
          break;
        }
        case 3: { // Op.LOAD_MARKET
          const bar = this.currentBar;
          regs[a] =
            b === 3
              ? bar.close
              : b === 1
                ? bar.high
                : b === 2
                  ? bar.low
                  : b === 0
                    ? bar.open
                    : b === 5
                      ? bar.time
                      : b === 4
                        ? bar.volume
                        : this.readMarketField(b, bar);
          break;
        }
        case 4: // Op.LOAD_VAR
          regs[a] = vars[b];
          break;
        case 5: // Op.STORE_VAR
          vars[a] = regs[b];
          break;
        case 9: { // Op.SERIES_REF
          const off = Math.floor(Number(regs[c]));
          regs[a] = seriesBuffers[b]?.get(off) ?? Number.NaN;
          break;
        }
        case 32: // Op.MOV
          regs[a] = regs[b];
          break;
        case 26: // Op.JMP
          pc = a;
          break;
        case 27: // Op.JMP_FALSE
          if (!Boolean(regs[a])) pc = b;
          break;
        case 28: { // Op.CALL_BUILTIN
          regs[a] = this.invokeBuiltinFast(curPc, builtinIds[curPc], b, c, d, e);
          break;
        }
        case 29: { // Op.CALL_USER
          const fn = this.program!.functions[b];
          if (!fn) throwSignatureError(`Missing function slot ${b}`);
          if (!callStack) callStack = [];
          if (callStack.length >= 64) throwHeapLimit('Call stack overflow');
          const savedVars = vars.slice();
          const savedRegs = regs.slice();
          for (let i = 0; i < fn.paramSlots.length; i++) {
            vars[fn.paramSlots[i]] = i < d ? regs[c + i] : 0;
          }
          callStack.push({ retPc: pc, dstReg: a, savedVars, savedRegs });
          pc = fn.entryPc;
          break;
        }
        case 30: { // Op.RET
          const retVal = regs[a];
          const frame = callStack ? callStack.pop() : undefined;
          if (!frame) return gas;
          for (let i = 0; i < frame.savedVars.length; i++) vars[i] = frame.savedVars[i];
          for (let i = 0; i < frame.savedRegs.length; i++) regs[i] = frame.savedRegs[i];
          regs[frame.dstReg] = retVal;
          pc = frame.retPc;
          break;
        }
        case 31: // Op.HALT
          return gas;
        default:
          if ((op >= 6 && op <= 8) || (op >= 10 && op <= 25)) {
            this.executeScalarOp(op, a, b, c, regs, states, consts, seriesBuffers);
            break;
          }
          throwSignatureError(`Unknown bytecode opcode ${op}`);
      }
    }
    return gas;
  }

  private unpackArgsScratch(argStart: number, argCount: number): {
    pos: unknown[];
    named: Record<string, unknown>;
  } {
    const pos = this.scratchPos;
    const named = this.scratchNamed;
    const namedKeys = this.scratchNamedKeys;
    for (let i = 0; i < namedKeys.length; i++) {
      named[namedKeys[i]] = undefined;
    }
    namedKeys.length = 0;
    pos.length = 0;

    const regs = this.regs;
    let idx = 0;
    while (idx < argCount) {
      const val = regs[argStart + idx];
      const key = idx + 1 < argCount ? resolveKwKey(val) : undefined;
      if (key !== undefined) {
        named[key] = regs[argStart + idx + 1];
        namedKeys.push(key);
        idx += 2;
      } else {
        pos.push(val);
        idx++;
      }
    }
    return { pos, named };
  }

  private getTaState(slot: number): TaSlotState {
    let st = this.taStateSlots[slot];
    if (!st) {
      st = createTaState();
      this.taStateSlots[slot] = st;
    }
    return st;
  }

  private invokeBuiltinFast(
    curPc: number,
    builtinId: number,
    fnConstIdx: number,
    taSlot: number,
    argStart: number,
    argCount: number,
  ): unknown {
    if (builtinId === BuiltinId.BLOCKED_TRADE) {
      throwPermissionDenied(`'${String(this.consts[fnConstIdx])}' is blocked in indicator worker`);
    }

    const regs = this.regs;
    switch (builtinId) {
      case 2: // TA_SMA
        return computeSmaStep(this.getTaState(taSlot), Number(regs[argStart]), Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 14))));
      case 3: // TA_EMA
        return computeEmaStep(this.getTaState(taSlot), Number(regs[argStart]), Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 14))));
      case 4: // TA_RMA
        return computeRmaStep(this.getTaState(taSlot), Number(regs[argStart]), Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 14))));
      case 5: // TA_WMA
        return computeWmaStep(this.getTaState(taSlot), Number(regs[argStart]), Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 14))));
      case 6: // TA_RSI
        return computeRsiStep(this.getTaState(taSlot), Number(regs[argStart]), Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 14))));
      case 7: // TA_TR
        return computeTrueRange(this.currentBar.high, this.currentBar.low, this.prevBarClose);
      case 8: { // TA_ATR
        const len = Math.max(1, Math.floor(Number(argCount > 0 ? regs[argStart] : 14)));
        const tr = computeTrueRange(this.currentBar.high, this.currentBar.low, this.prevBarClose);
        return computeRmaStep(this.getTaState(taSlot), tr, len);
      }
      case 9: // TA_STDEV
        return computeStdevStep(this.getTaState(taSlot), Number(regs[argStart]), Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 20)))).stdev;
      case 15: { // TA_CROSSOVER
        const a = Number(regs[argStart]);
        const b = Number(regs[argStart + 1]);
        const st = this.getTaState(taSlot);
        const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && a > b && st.prevA <= st.prevB;
        st.prevA = a;
        st.prevB = b;
        return crossed;
      }
      case 16: { // TA_CROSSUNDER
        const a = Number(regs[argStart]);
        const b = Number(regs[argStart + 1]);
        const st = this.getTaState(taSlot);
        const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && a < b && st.prevA >= st.prevB;
        st.prevA = a;
        st.prevB = b;
        return crossed;
      }
      case 17: { // TA_CROSS
        const a = Number(regs[argStart]);
        const b = Number(regs[argStart + 1]);
        const st = this.getTaState(taSlot);
        const crossed =
          Number.isFinite(st.prevA) &&
          Number.isFinite(st.prevB) &&
          ((a > b && st.prevA <= st.prevB) || (a < b && st.prevA >= st.prevB));
        st.prevA = a;
        st.prevB = b;
        return crossed;
      }
      case 13: { // TA_HIGHEST
        const src = Number(regs[argStart]);
        const len = Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 14)));
        const st = this.getTaState(taSlot);
        const cnt = pushTaRing(st, len, src);
        if (cnt < len) return Number.NaN;
        let maxV = -Infinity;
        for (let i = 0; i < len; i++) maxV = Math.max(maxV, readTaRingAt(st, i));
        return maxV;
      }
      case 14: { // TA_LOWEST
        const src = Number(regs[argStart]);
        const len = Math.max(1, Math.floor(Number(argCount > 1 ? regs[argStart + 1] : 14)));
        const st = this.getTaState(taSlot);
        const cnt = pushTaRing(st, len, src);
        if (cnt < len) return Number.NaN;
        let minV = Infinity;
        for (let i = 0; i < len; i++) minV = Math.min(minV, readTaRingAt(st, i));
        return minV;
      }
      case 18: { // TA_VWAP
        const st = this.getTaState(taSlot);
        const typical = (this.currentBar.high + this.currentBar.low + this.currentBar.close) / 3;
        const vol = Math.max(0, this.currentBar.volume || 1);
        st.cumPV += typical * vol;
        st.cumVol += vol;
        return st.cumVol > 0 ? st.cumPV / st.cumVol : typical;
      }
      case 19: return Math.abs(Number(regs[argStart]));
      case 20: return Math.max(Number(regs[argStart]), Number(regs[argStart + 1]));
      case 21: return Math.min(Number(regs[argStart]), Number(regs[argStart + 1]));
      case 22: return Math.sqrt(Number(regs[argStart]));
      case 23: return Math.pow(Number(regs[argStart]), Number(regs[argStart + 1]));
      case 24: return Math.log(Number(regs[argStart]));
      case 25: return Math.exp(Number(regs[argStart]));
      case 26: return Math.round(Number(regs[argStart]));
      case 27: return Math.floor(Number(regs[argStart]));
      case 28: return Math.ceil(Number(regs[argStart]));
      case 29: return Math.sin(Number(regs[argStart]));
      case 30: return Math.cos(Number(regs[argStart]));
      case 31: return Math.min(Number(regs[argStart + 2]), Math.max(Number(regs[argStart + 1]), Number(regs[argStart])));
      case 32: return Number.isNaN(Number(regs[argStart]));
      case 33: {
        const v = Number(regs[argStart]);
        return Number.isFinite(v) ? v : Number(argCount > 1 ? regs[argStart + 1] : 0);
      }
      case 34: { // COLOR_NEW
        const base = toColorArgString(regs[argStart]) ?? 'token:info';
        if (
          base === 'token:transparent' ||
          base === 'transparent' ||
          base === 'none' ||
          base === 'na'
        ) {
          return 'token:transparent';
        }
        if (argCount < 2) return base;
        const rawTransp = Number(regs[argStart + 1]);
        if (!Number.isFinite(rawTransp)) return base;
        const transp = Math.max(0, Math.min(100, rawTransp));
        const alpha = Math.round(100 - transp) / 100;
        const sep = base.indexOf('@');
        const cleanBase = sep >= 0 ? base.slice(0, sep) : base;
        return `${cleanBase}@${alpha}`;
      }
      case 46: { // COLOR_RGB
        return channelsToHslColor(
          Number(regs[argStart]),
          Number(regs[argStart + 1]),
          Number(regs[argStart + 2]),
          argCount > 3 ? Number(regs[argStart + 3]) : undefined,
        );
      }
      case 44:
        return null;
      case 35: // PLOT
        return this.invokePlotFast(curPc, taSlot, argStart, argCount);
      case 37: // PLOT_SHAPE
        return this.invokePlotShapeFast(curPc, taSlot, argStart, argCount);
      case 38: // DRAW_BOX
        return this.invokeDrawBoxFast(curPc, taSlot, argStart, argCount);
      case 39: // DRAW_LINE
        return this.invokeDrawLineFast(curPc, taSlot, argStart, argCount);
      case 40: // DRAW_LABEL
        return this.invokeDrawLabelFast(curPc, taSlot, argStart, argCount);
      case 41: // DRAW_TABLE
        return this.invokeDrawTableFast(curPc, taSlot, argStart, argCount);
      case 42: // DRAW_TABLE_CELL
        return this.invokeDrawTableCellFast(curPc, argStart, argCount);
      default:
        break;
    }

    const { pos, named } = this.unpackArgsScratch(argStart, argCount);
    const isOverlay = this.handle?.manifest.overlay !== false;
    const paneIndex = isOverlay ? 0 : 1;

    switch (builtinId) {
      case 10: { // TA_MACD
        const src = Number(pos[0]);
        const fastLen = Math.max(1, Math.floor(Number(pos[1] ?? 12)));
        const slowLen = Math.max(1, Math.floor(Number(pos[2] ?? 26)));
        const sigLen = Math.max(1, Math.floor(Number(pos[3] ?? 9)));
        const st = this.getTaState(taSlot);
        if (!st.extra) st.extra = createTaState();
        if (!st.extra2) st.extra2 = createTaState();
        const fast = computeEmaStep(st, src, fastLen);
        const slow = computeEmaStep(st.extra, src, slowLen);
        const macd = Number.isFinite(fast) && Number.isFinite(slow) ? fast - slow : Number.NaN;
        const signal = Number.isFinite(macd) ? computeEmaStep(st.extra2, macd, sigLen) : Number.NaN;
        const hist = Number.isFinite(macd) && Number.isFinite(signal) ? macd - signal : Number.NaN;
        return { 0: macd, 1: signal, 2: hist, macd, signal, hist };
      }
      case 11: { // TA_BB
        const src = Number(pos[0]);
        const len = Math.max(1, Math.floor(Number(pos[1] ?? 20)));
        const mult = Number(pos[2] ?? 2);
        const { mean, stdev } = computeStdevStep(this.getTaState(taSlot), src, len);
        const upper = Number.isFinite(mean) && Number.isFinite(stdev) ? mean + mult * stdev : Number.NaN;
        const lower = Number.isFinite(mean) && Number.isFinite(stdev) ? mean - mult * stdev : Number.NaN;
        return { 0: mean, 1: upper, 2: lower, middle: mean, upper, lower };
      }
      case 12: { // TA_STOCH
        const h = Number(pos[0] ?? this.currentBar.high);
        const l = Number(pos[1] ?? this.currentBar.low);
        const c = Number(pos[2] ?? this.currentBar.close);
        const kLen = Math.max(1, Math.floor(Number(pos[3] ?? 14)));
        const dLen = Math.max(1, Math.floor(Number(pos[4] ?? 3)));
        const st = this.getTaState(taSlot);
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

      case 36: { // HLINE
        const price = Number(named.price ?? pos[0]);
        let hl = this.hlinesBySlot[taSlot];
        if (!hl) {
          const id = `hline_${taSlot}`;
          hl = {
            id,
            title: String(named.title ?? pos[1] ?? `Level ${taSlot + 1}`),
            price,
            color: named.color !== undefined ? String(named.color) : undefined,
            lineStyle: (named.linestyle ? String(named.linestyle) : 'dashed') as HLineOutput['lineStyle'],
            lineWidth: Number(named.linewidth ?? 1),
            paneIndex,
          };
          this.hlinesBySlot[taSlot] = hl;
          this.hlinesByKey.set(id, hl);
        } else {
          hl.price = price;
        }
        return price;
      }

      case 43: { // ALERT
        const title = String(named.title ?? pos[0] ?? 'Orrnn Alert');
        const message = String(named.message ?? pos[1] ?? title);
        this.alerts.push({ id: `al_${taSlot}_${this.currentBar.time}`, title, message, time: this.currentBar.time });
        return true;
      }

      case 45: { // TRADE_CALL (strategy/algo mode only)
        if (!this.allowStrategyMode) {
          throwPermissionDenied(`'${String(this.consts[fnConstIdx])}' is blocked in indicator worker`);
        }
        const fnName = String(this.consts[fnConstIdx]);
        const action = fnName.startsWith('trade.') ? fnName.slice(6) : fnName;
        const isPending = action === 'buy_limit' || action === 'sell_limit' || action === 'buy_stop' || action === 'sell_stop';
        const isExit = action === 'close' || action === 'close_all';
        const optNum = (v: unknown): number | undefined => {
          if (v === undefined || v === null) return undefined;
          const n = Number(v);
          return Number.isFinite(n) ? n : undefined;
        };
        const volume = optNum(named.lots ?? named.volume ?? named.qty ?? (action !== 'modify' && action !== 'cancel' && action !== 'cancel_all' && action !== 'close_all' ? pos[0] : undefined));
        const price = optNum(named.price ?? (isPending ? pos[1] : undefined));
        const sl = optNum(named.sl ?? (isPending ? pos[2] : action === 'buy' || action === 'sell' ? pos[1] : action === 'modify' ? pos[0] : undefined));
        const tp = optNum(named.tp ?? (isPending ? pos[3] : action === 'buy' || action === 'sell' ? pos[2] : action === 'modify' ? pos[1] : undefined));
        const ticket = optNum(named.ticket ?? (action === 'cancel' ? pos[0] : undefined));
        const intent: OrderIntentOutput = {
          action,
          symbol: named.symbol !== undefined ? String(named.symbol) : undefined,
          volume,
          price,
          sl,
          tp,
          ticket,
          comment: named.comment !== undefined ? String(named.comment) : undefined,
          reduceOnly: isExit ? true : undefined,
          barTime: this.currentBar.time,
          barIndex: this.currentBarIndex,
        };
        this.orderIntents.push(intent);
        this.stepOrderIntents.push(intent);
        return true;
      }

      default:
        return Number.NaN;
    }
  }

  private buildCallLayout(
    curPc: number,
    argStart: number,
    argCount: number,
    kwSlots: Record<string, number>,
    posSlots: readonly number[],
  ): CallSiteLayout {
    const regs = this.regs;
    const end = argStart + argCount;
    const out = [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
    let posIdx = 0;
    let checkReg = -1;
    let checkVal = '';
    for (let idx = argStart; idx < end; ) {
      const val = regs[idx];
      const key = idx + 1 < end ? resolveKwKey(val) : undefined;
      if (key !== undefined) {
        if (checkReg < 0) {
          checkReg = idx;
          checkVal = val as string;
        }
        const slotIdx = kwSlots[key];
        if (slotIdx !== undefined) out[slotIdx] = idx + 1;
        idx += 2;
      } else {
        if (posIdx < posSlots.length) {
          const slotIdx = posSlots[posIdx];
          if (slotIdx >= 0) out[slotIdx] = idx;
        }
        posIdx++;
        idx++;
      }
    }
    const plan: CallSiteLayout = {
      argCount,
      checkReg,
      checkVal,
      r0: out[0],
      r1: out[1],
      r2: out[2],
      r3: out[3],
      r4: out[4],
      r5: out[5],
      r6: out[6],
      r7: out[7],
      r8: out[8],
      r9: out[9],
      r10: out[10],
      r11: out[11],
      r12: out[12],
      r13: out[13],
      r14: out[14],
    };
    while (this.callLayoutsByPc.length <= curPc) this.callLayoutsByPc.push(undefined);
    this.callLayoutsByPc[curPc] = plan;
    return plan;
  }

  private resolvePlan(
    curPc: number,
    argStart: number,
    argCount: number,
    kwSlots: Record<string, number>,
    posSlots: readonly number[],
  ): CallSiteLayout {
    const regs = this.regs;
    const plan = this.callLayoutsByPc[curPc];
    if (plan && plan.argCount === argCount && (plan.checkReg < 0 || regs[plan.checkReg] === plan.checkVal)) {
      return plan;
    }
    return this.buildCallLayout(curPc, argStart, argCount, kwSlots, posSlots);
  }

  private invokePlotFast(curPc: number, taSlot: number, argStart: number, argCount: number): number {
    return this.invokePlotWithPlan(this.resolvePlan(curPc, argStart, argCount, PLOT_KW_SLOTS, PLOT_POS_SLOTS), taSlot);
  }

  private invokePlotWithPlan(plan: CallSiteLayout, taSlot: number): number {
    const regs = this.regs;

    const value = plan.r0 >= 0 ? Number(regs[plan.r0]) : Number.NaN;
    let series = this.plotsBySlot[taSlot];
    if (!series) {
      const titleVal = plan.r1 >= 0 ? regs[plan.r1] : undefined;
      const colorVal = plan.r2 >= 0 ? regs[plan.r2] : undefined;
      const styleVal = plan.r3 >= 0 ? regs[plan.r3] : undefined;
      const lineWidthVal = plan.r4 >= 0 ? regs[plan.r4] : undefined;
      const color = colorVal !== undefined ? (typeof colorVal === 'string' ? colorVal : String(colorVal)) : undefined;
      const key = `plot_${taSlot}`;
      series = {
        id: key,
        title: typeof titleVal === 'string' ? titleVal : String(titleVal ?? `Plot ${taSlot + 1}`),
        style: (typeof styleVal === 'string' ? styleVal : String(styleVal ?? 'line')) as Rx5PlotStyle,
        color,
        lineWidth: Number(lineWidthVal ?? 2),
        overlay: this.defaultOverlay,
        paneIndex: this.defaultPaneIndex,
        hasPointColors: false,
        points: [],
      };
      this.plotsBySlot[taSlot] = series;
      this.plotsByKey.set(key, series);
      this.plotOrderSlots.push(taSlot);
    }
    if (Number.isFinite(value)) {
      const colorVal = plan.r2 >= 0 ? regs[plan.r2] : undefined;
      const ptColor =
        colorVal !== undefined && colorVal !== series.color
          ? typeof colorVal === 'string'
            ? colorVal
            : String(colorVal)
          : undefined;
      const t = this.currentBarState.time;
      if (this.skipPlotObjMat && this.batchPlotSlotCap > 0 && !series.hasPointColors && ptColor === undefined) {
        let buf = this.batchPlotBufs[taSlot];
        if (!buf) {
          buf = new Float64Array(this.batchPlotSlotCap * 2);
          this.batchPlotBufs[taSlot] = buf;
        }
        const cnt = this.batchPlotCounts[taSlot];
        if (cnt > 0 && buf[(cnt - 1) * 2] === t) {
          buf[(cnt - 1) * 2 + 1] = value;
        } else if (cnt < this.batchPlotSlotCap) {
          buf[cnt * 2] = t;
          buf[cnt * 2 + 1] = value;
          this.batchPlotCounts[taSlot] = cnt + 1;
          this.hasBatchPlotBufs = true;
        } else {
          this.materializeBatchPlot(taSlot);
          series.points.push({ time: t, value });
        }
        return value;
      }
      if (ptColor !== undefined) {
        if (!series.hasPointColors && this.batchPlotCounts[taSlot] > 0) {
          this.materializeBatchPlot(taSlot);
        }
        series.hasPointColors = true;
      }
      const pts = series.points;
      const len = pts.length;
      if (len > 0 && pts[len - 1].time === t) {
        const last = pts[len - 1];
        last.value = value;
        if (ptColor !== undefined || last.color !== undefined) last.color = ptColor;
      } else {
        pts.push(ptColor !== undefined ? { time: t, value, color: ptColor } : { time: t, value });
      }
    }
    return value;
  }

  private invokePlotShapeFast(curPc: number, taSlot: number, argStart: number, argCount: number): boolean {
    return this.invokePlotShapeWithPlan(
      this.resolvePlan(curPc, argStart, argCount, PLOT_SHAPE_KW_SLOTS, PLOT_SHAPE_POS_SLOTS),
      taSlot,
    );
  }

  private invokePlotShapeWithPlan(plan: CallSiteLayout, taSlot: number): boolean {
    const regs = this.regs;

    const cond = plan.r0 >= 0 ? Boolean(regs[plan.r0]) : false;
    if (!cond) return false;
    const rawShape = plan.r1 >= 0 ? String(regs[plan.r1] ?? 'arrow_up') : 'arrow_up';
    const shape: MarkerOutput['shape'] =
      rawShape === 'arrow_up' || rawShape === 'arrowUp'
        ? 'arrowUp'
        : rawShape === 'arrow_down' || rawShape === 'arrowDown'
          ? 'arrowDown'
          : rawShape === 'square'
            ? 'square'
            : 'circle';
    const rawLoc = plan.r2 >= 0 ? String(regs[plan.r2] ?? 'belowbar') : 'belowbar';
    const position: MarkerOutput['position'] =
      rawLoc === 'abovebar' || rawLoc === 'aboveBar'
        ? 'aboveBar'
        : rawLoc === 'inbar' || rawLoc === 'inBar'
          ? 'inBar'
          : 'belowBar';
    const colorVal = plan.r3 >= 0 ? regs[plan.r3] : undefined;
    const textVal = plan.r4 >= 0 ? regs[plan.r4] : undefined;
    const sizeVal = plan.r5 >= 0 ? regs[plan.r5] : undefined;
    this.markers.push({
      id: `m_${taSlot}_${this.currentBar.time}`,
      time: this.currentBar.time,
      position,
      shape,
      color: colorVal !== undefined ? String(colorVal) : undefined,
      text: textVal !== undefined ? String(textVal) : undefined,
      size: sizeVal !== undefined ? Number(sizeVal) : 1,
    });
    return true;
  }

  private invokeDrawBoxFast(curPc: number, taSlot: number, argStart: number, argCount: number): string {
    return this.invokeDrawBoxWithPlan(
      this.resolvePlan(curPc, argStart, argCount, DRAW_BOX_KW_SLOTS, POS_5_SLOTS),
      taSlot,
    );
  }

  private invokeDrawBoxWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const bar = this.currentBarState;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.boxBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : idVal !== undefined ? String(idVal) : `box_${taSlot}`;
    const existing = cached && cached.id === id ? cached : this.boxesById.get(id);

    const leftTime = plan.r1 >= 0 ? Number(regs[plan.r1]) : bar.time;
    const topPrice = plan.r2 >= 0 ? Number(regs[plan.r2]) : bar.high;
    const rightTime = plan.r3 >= 0 ? Number(regs[plan.r3]) : bar.time;
    const bottomPrice = plan.r4 >= 0 ? Number(regs[plan.r4]) : bar.low;
    const borderColor = plan.r5 >= 0 ? toColorArgString(regs[plan.r5]) : undefined;
    const bgColor = plan.r6 >= 0 ? toColorArgString(regs[plan.r6]) : undefined;
    const rawBorderWidth = plan.r7 >= 0 ? Number(regs[plan.r7]) : undefined;
    const borderWidth = rawBorderWidth !== undefined && Number.isFinite(rawBorderWidth) ? Math.max(0, rawBorderWidth) : undefined;
    const textVal = plan.r8 >= 0 ? regs[plan.r8] : undefined;
    const textColor = plan.r9 >= 0 ? toColorArgString(regs[plan.r9]) : undefined;
    const textHAlignVal = plan.r10 >= 0 ? regs[plan.r10] : undefined;
    const textVAlignVal = plan.r11 >= 0 ? regs[plan.r11] : undefined;
    const textSizeVal = plan.r12 >= 0 ? regs[plan.r12] : undefined;
    const extendVal = plan.r13 >= 0 ? regs[plan.r13] : undefined;
    const borderStyleVal = plan.r14 >= 0 ? regs[plan.r14] : undefined;

    if (existing) {
      existing.leftTime = leftTime;
      existing.rightTime = rightTime;
      existing.topPrice = topPrice;
      existing.bottomPrice = bottomPrice;
      if (borderColor !== undefined && borderColor !== existing.borderColor) {
        existing.borderColor = borderColor;
      }
      if (bgColor !== undefined && bgColor !== existing.bgColor) {
        existing.bgColor = bgColor;
      }
      if (borderWidth !== undefined) existing.borderWidth = borderWidth;
      if (textVal !== undefined && textVal !== existing.text) {
        existing.text = typeof textVal === 'string' ? textVal : String(textVal);
      }
      if (textColor !== undefined && textColor !== existing.textColor) {
        existing.textColor = textColor;
      }
      if (textHAlignVal !== undefined) {
        existing.textHAlign = (typeof textHAlignVal === 'string' ? textHAlignVal : String(textHAlignVal)) as BoxOutput['textHAlign'];
      }
      if (textVAlignVal !== undefined) {
        existing.textVAlign = (typeof textVAlignVal === 'string' ? textVAlignVal : String(textVAlignVal)) as BoxOutput['textVAlign'];
      }
      if (textSizeVal !== undefined) {
        existing.textSize = (typeof textSizeVal === 'string' ? textSizeVal : String(textSizeVal)) as BoxOutput['textSize'];
      }
      if (extendVal !== undefined) {
        existing.extend = (typeof extendVal === 'string' ? extendVal : String(extendVal)) as BoxOutput['extend'];
      }
      if (borderStyleVal !== undefined) {
        existing.borderStyle = (typeof borderStyleVal === 'string' ? borderStyleVal : String(borderStyleVal)) as BoxOutput['borderStyle'];
      }
      existing.paneIndex = this.defaultPaneIndex;
      this.boxBySlot[taSlot] = existing;
    } else {
      const box: BoxOutput = {
        id,
        leftTime,
        rightTime,
        topPrice,
        bottomPrice,
        borderColor,
        bgColor,
        borderWidth: borderWidth ?? 1,
        borderStyle: borderStyleVal !== undefined ? (typeof borderStyleVal === 'string' ? borderStyleVal : String(borderStyleVal)) as BoxOutput['borderStyle'] : undefined,
        extend: extendVal !== undefined ? (typeof extendVal === 'string' ? extendVal : String(extendVal)) as BoxOutput['extend'] : undefined,
        text: textVal !== undefined ? (typeof textVal === 'string' ? textVal : String(textVal)) : undefined,
        textColor,
        textHAlign: textHAlignVal !== undefined ? (typeof textHAlignVal === 'string' ? textHAlignVal : String(textHAlignVal)) as BoxOutput['textHAlign'] : undefined,
        textVAlign: textVAlignVal !== undefined ? (typeof textVAlignVal === 'string' ? textVAlignVal : String(textVAlignVal)) as BoxOutput['textVAlign'] : undefined,
        textSize: textSizeVal !== undefined ? (typeof textSizeVal === 'string' ? textSizeVal : String(textSizeVal)) as BoxOutput['textSize'] : undefined,
        paneIndex: this.defaultPaneIndex,
      };
      this.boxBySlot[taSlot] = box;
      this.boxesById.set(id, box);
    }
    return id;
  }

  private invokeDrawLineFast(curPc: number, taSlot: number, argStart: number, argCount: number): string {
    return this.invokeDrawLineWithPlan(
      this.resolvePlan(curPc, argStart, argCount, DRAW_LINE_KW_SLOTS, POS_5_SLOTS),
      taSlot,
    );
  }

  private invokeDrawLineWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const bar = this.currentBarState;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.lineBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : idVal !== undefined ? String(idVal) : `line_${taSlot}`;
    const existing = cached && cached.id === id ? cached : this.linesById.get(id);

    const x1Time = plan.r1 >= 0 ? Number(regs[plan.r1]) : bar.time;
    const y1Price = plan.r2 >= 0 ? Number(regs[plan.r2]) : bar.close;
    const x2Time = plan.r3 >= 0 ? Number(regs[plan.r3]) : bar.time;
    const y2Price = plan.r4 >= 0 ? Number(regs[plan.r4]) : bar.close;
    const color = plan.r5 >= 0 ? toColorArgString(regs[plan.r5]) : undefined;
    const widthVal = plan.r6 >= 0 ? regs[plan.r6] : undefined;
    const styleVal = plan.r7 >= 0 ? regs[plan.r7] : undefined;
    const extendVal = plan.r8 >= 0 ? regs[plan.r8] : undefined;

    if (existing) {
      existing.x1Time = x1Time;
      existing.y1Price = y1Price;
      existing.x2Time = x2Time;
      existing.y2Price = y2Price;
      if (color !== undefined && color !== existing.color) {
        existing.color = color;
      }
      if (widthVal !== undefined) existing.width = Number(widthVal);
      if (styleVal !== undefined && styleVal !== existing.style) {
        existing.style = (typeof styleVal === 'string' ? styleVal : String(styleVal)) as LineOutput['style'];
      }
      if (extendVal !== undefined && extendVal !== existing.extend) {
        existing.extend = (typeof extendVal === 'string' ? extendVal : String(extendVal)) as LineOutput['extend'];
      }
      existing.paneIndex = this.defaultPaneIndex;
      this.lineBySlot[taSlot] = existing;
    } else {
      const line: LineOutput = {
        id,
        x1Time,
        y1Price,
        x2Time,
        y2Price,
        color,
        width: widthVal !== undefined ? Number(widthVal) : 1,
        style: (styleVal !== undefined ? (typeof styleVal === 'string' ? styleVal : String(styleVal)) : 'solid') as LineOutput['style'],
        extend: (extendVal !== undefined ? (typeof extendVal === 'string' ? extendVal : String(extendVal)) : 'none') as LineOutput['extend'],
        paneIndex: this.defaultPaneIndex,
      };
      this.lineBySlot[taSlot] = line;
      this.linesById.set(id, line);
    }
    return id;
  }

  private invokeDrawLabelFast(curPc: number, taSlot: number, argStart: number, argCount: number): string {
    return this.invokeDrawLabelWithPlan(
      this.resolvePlan(curPc, argStart, argCount, DRAW_LABEL_KW_SLOTS, POS_4_SLOTS),
      taSlot,
    );
  }

  private invokeDrawLabelWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const bar = this.currentBarState;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.labelBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : idVal !== undefined ? String(idVal) : `label_${taSlot}`;
    const existing = cached && cached.id === id ? cached : this.labelsById.get(id);

    const time = plan.r1 >= 0 ? Number(regs[plan.r1]) : bar.time;
    const price = plan.r2 >= 0 ? Number(regs[plan.r2]) : bar.close;
    const textVal = plan.r3 >= 0 ? regs[plan.r3] : undefined;
    const color = plan.r4 >= 0 ? toColorArgString(regs[plan.r4]) : undefined;
    const textColor = plan.r5 >= 0 ? toColorArgString(regs[plan.r5]) : undefined;
    const styleVal = plan.r6 >= 0 ? regs[plan.r6] : undefined;
    const sizeVal = plan.r7 >= 0 ? regs[plan.r7] : undefined;

    if (existing) {
      existing.time = time;
      existing.price = price;
      if (textVal !== existing.text) existing.text = typeof textVal === 'string' ? textVal : textVal !== undefined ? String(textVal) : '';
      if (color !== undefined && color !== existing.color) {
        existing.color = color;
      }
      if (textColor !== undefined && textColor !== existing.textColor) {
        existing.textColor = textColor;
      }
      if (styleVal !== undefined && styleVal !== existing.style) {
        existing.style = (typeof styleVal === 'string' ? styleVal : String(styleVal)) as LabelOutput['style'];
      }
      if (sizeVal !== undefined) {
        existing.size = (typeof sizeVal === 'string' ? sizeVal : String(sizeVal)) as LabelOutput['size'];
      }
      existing.paneIndex = this.defaultPaneIndex;
      this.labelBySlot[taSlot] = existing;
    } else {
      const label: LabelOutput = {
        id,
        time,
        price,
        text: typeof textVal === 'string' ? textVal : textVal !== undefined ? String(textVal) : '',
        color,
        textColor,
        style: (styleVal !== undefined ? (typeof styleVal === 'string' ? styleVal : String(styleVal)) : 'label_up') as LabelOutput['style'],
        size: sizeVal !== undefined ? (typeof sizeVal === 'string' ? sizeVal : String(sizeVal)) as LabelOutput['size'] : undefined,
        paneIndex: this.defaultPaneIndex,
      };
      this.labelBySlot[taSlot] = label;
      this.labelsById.set(id, label);
    }
    return id;
  }

  private invokeDrawTableFast(curPc: number, taSlot: number, argStart: number, argCount: number): string {
    return this.invokeDrawTableWithPlan(
      this.resolvePlan(curPc, argStart, argCount, DRAW_TABLE_KW_SLOTS, POS_4_SLOTS),
      taSlot,
    );
  }

  private invokeDrawTableWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.tableBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : idVal !== undefined ? String(idVal) : 'table_0';
    const existing = cached && cached.id === id ? cached : this.tablesById.get(id);

    const posVal = plan.r1 >= 0 ? regs[plan.r1] : undefined;
    const columns = Math.max(1, Math.floor(Number(plan.r2 >= 0 ? regs[plan.r2] : 2)));
    const rows = Math.max(1, Math.floor(Number(plan.r3 >= 0 ? regs[plan.r3] : 2)));
    const borderColor = plan.r4 >= 0 ? toColorArgString(regs[plan.r4]) : undefined;
    const bgColor = plan.r5 >= 0 ? toColorArgString(regs[plan.r5]) : undefined;

    if (existing) {
      if (posVal !== existing.position) {
        existing.position = (typeof posVal === 'string' ? posVal : posVal !== undefined ? String(posVal) : 'top_right') as TableOutput['position'];
      }
      existing.columns = columns;
      existing.rows = rows;
      if (borderColor !== undefined && borderColor !== existing.borderColor) {
        existing.borderColor = borderColor;
      }
      if (bgColor !== undefined && bgColor !== existing.bgColor) {
        existing.bgColor = bgColor;
      }
      existing.paneIndex = this.defaultPaneIndex;
      this.tableBySlot[taSlot] = existing;
      this.lastTableRef = existing;
    } else {
      const table: TableOutput = {
        id,
        position: (typeof posVal === 'string' ? posVal : posVal !== undefined ? String(posVal) : 'top_right') as TableOutput['position'],
        columns,
        rows,
        borderColor,
        bgColor,
        cells: [],
        paneIndex: this.defaultPaneIndex,
      };
      this.tableBySlot[taSlot] = table;
      this.lastTableRef = table;
      this.tablesById.set(id, table);
    }
    return id;
  }

  private invokeDrawTableCellFast(curPc: number, argStart: number, argCount: number): string {
    return this.invokeDrawTableCellWithPlan(
      this.resolvePlan(curPc, argStart, argCount, DRAW_TABLE_CELL_KW_SLOTS, POS_4_SLOTS),
    );
  }

  private invokeDrawTableCellWithPlan(plan: CallSiteLayout): string {
    const regs = this.regs;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    let table = this.lastTableRef;
    const id = table !== EMPTY_TABLE_SENTINEL && idVal === table.id ? table.id : typeof idVal === 'string' ? idVal : idVal !== undefined ? String(idVal) : 'table_0';
    if (table === EMPTY_TABLE_SENTINEL || table.id !== id) {
      let found = this.tablesById.get(id);
      if (!found) {
        found = {
          id,
          position: 'top_right',
          columns: 2,
          rows: 2,
          borderColor: undefined,
          bgColor: undefined,
          cells: [],
          paneIndex: this.defaultPaneIndex,
        };
        this.tablesById.set(id, found);
      }
      table = found;
      this.lastTableRef = table;
    }

    const col = Math.max(0, Math.floor(Number(plan.r1 >= 0 ? regs[plan.r1] : 0)));
    const row = Math.max(0, Math.floor(Number(plan.r2 >= 0 ? regs[plan.r2] : 0)));
    if (col + 1 > table.columns) table.columns = col + 1;
    if (row + 1 > table.rows) table.rows = row + 1;

    const textVal = plan.r3 >= 0 ? regs[plan.r3] : undefined;
    const textColor = plan.r4 >= 0 ? toColorArgString(regs[plan.r4]) : undefined;
    const bgColor = plan.r5 >= 0 ? toColorArgString(regs[plan.r5]) : undefined;
    const cells = table.cells;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (cell.col === col && cell.row === row) {
        if (textVal !== cell.text) cell.text = typeof textVal === 'string' ? textVal : textVal !== undefined ? String(textVal) : '';
        if (textColor !== cell.textColor) cell.textColor = textColor;
        if (bgColor !== cell.bgColor) cell.bgColor = bgColor;
        return id;
      }
    }
    cells.push({
      col,
      row,
      text: typeof textVal === 'string' ? textVal : textVal !== undefined ? String(textVal) : '',
      textColor,
      bgColor,
    });
    return id;
  }
}

export class OrrnnStrategyVm extends OrrnnIndicatorVm {
  constructor() {
    super(true);
  }
}
