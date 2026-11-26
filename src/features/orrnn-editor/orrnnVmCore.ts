/* Copyright (c) 2026 Orrnn */

import {
  ACCOUNT_FIELDS,
  MARKET_FIELDS,
  OBC_MAGIC,
  Op,
  type CompiledBytecodeProgram,
} from './orrnnCompilerCore';
import {
  bytesToHex,
  decodeAndVerifyRx5,
  decodeAndVerifyRx5Async,
  decodeCanonicalCbor,
  encodeCanonicalCbor,
} from './orrnnRx5Codec';
import {
  GasLimitError,
  HeapLimitError,
  HOST_MAX_GAS_PER_BAR,
  HOST_MAX_HEAP_BYTES,
  MAX_BOXES,
  MAX_COLLECTION_ELEMS,
  MAX_COLLECTIONS,
  MAX_LABELS,
  MAX_LINES,
  MAX_MARKERS,
  MAX_TA_RING_LEN,
  MAX_TABLES,
  PermissionDeniedError,
  SignatureVerificationError,
  type AccountStateInput,
  type AlertOutput,
  type BarColorOutput,
  type BarInput,
  type BgColorOutput,
  type BoxOutput,
  type FillOutput,
  type HLineOutput,
  type IOrrnnRuntime,
  type LabelOutput,
  type LineOutput,
  type LoadedScriptHandle,
  type LoadRx5Options,
  type MarkerOutput,
  type OrderIntentOutput,
  type OrrnnScriptMode,
  type PlotSeriesOutput,
  type PolylineOutput,
  type RuntimeOutputs,
  type RuntimeStepResult,
  type Rx5PlotStyle,
  type TableOutput,
  type TickInput,
} from './orrnnTypes';

// ── Ring Buffer for Series Lookback ──────────────────────────────────────────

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

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  clone(): FixedRingBuffer {
    const copy = new FixedRingBuffer(this.capacity);
    copy.buf.set(this.buf);
    copy.head = this.head;
    copy.count = this.count;
    return copy;
  }

  copyFrom(src: FixedRingBuffer): void {
    this.buf.set(src.buf);
    this.head = src.head;
    this.count = src.count;
  }

  toJSONState(): { head: number; count: number; values: number[] } {
    const values: number[] = new Array(this.count);
    for (let i = 0; i < this.count; i++) {
      values[i] = this.get(this.count - 1 - i);
    }
    return { head: this.head, count: this.count, values };
  }

  restoreFromValues(values: number[]): void {
    this.clear();
    for (let i = 0; i < values.length; i++) {
      this.push(values[i]);
    }
  }
}

// ── Heap Collection Types ────────────────────────────────────────────────────

import {
  BuiltinId,
  BUILTIN_ID_BY_NAME,
  cloneTaState,
  computeEmaStep,
  computeRmaStep,
  computeRsiStep,
  computeSmaStep,
  createTaState,
  deserializeTaState,
  executeVmBuiltin,
  fifoCapArray,
  fifoCapMap,
  measureTaStateBytes,
  serializeTaState,
  toColorArgString,
  type TaSlotState,
  type VmArray,
  type VmBuiltinHost,
  type VmMatrix,
} from './orrnnVmBuiltins';

// ── Static Bytecode Verifier (SEC-003) ───────────────────────────────────────

const MAX_VERIFIED_REGS = 4096;
const MAX_VERIFIED_VARS = 65536;
const MAX_VERIFIED_STATES = 65536;
const MAX_VERIFIED_SERIES = 16384;
const MAX_VERIFIED_INSTRUCTIONS = 2_000_000;

function assertVerifiedPc(pc: number, len: number, label: string, allowMinusOne = false): void {
  if (allowMinusOne && pc === -1) return;
  if (!Number.isInteger(pc) || pc < 0 || pc >= len) {
    throw new SignatureVerificationError(`Invalid ${label} PC ${pc}`);
  }
}

function assertVerifiedBound(val: number, cap: number, kind: string, pc: number): void {
  if (!Number.isInteger(val) || val < 0 || val >= cap) {
    throw new SignatureVerificationError(`Out-of-bounds ${kind} ${val} at pc ${pc}`);
  }
}

function assertVerifiedRegSlice(start: number, count: number, regCap: number, pc: number): void {
  if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 0 || start + count > regCap) {
    throw new SignatureVerificationError(`Out-of-bounds register slice [${start}..${start + count}) at pc ${pc}`);
  }
}

// Mode codes for static bytecode verifier (0 = unknown/disallowed)
const OP_VERIFY_MODE = new Uint8Array([
  1,  // 0: NOP
  2,  // 1: LOAD_CONST (reg a, const b)
  2,  // 2: LOAD_INPUT (reg a, const b)
  3,  // 3: LOAD_MARKET (reg a, field b 0..22)
  4,  // 4: LOAD_VAR (reg a, var b)
  5,  // 5: STORE_VAR (var a, reg b)
  6,  // 6: LOAD_STATE (reg a, state b)
  7,  // 7: STORE_STATE (state a, reg b)
  8,  // 8: SERIES_PUSH (series a, reg b)
  9,  // 9: SERIES_REF (reg a, series b, reg c)
  10, // 10: LOAD_PROP (reg a, reg b, const c)
  11, // 11: ADD (reg a, reg b, reg c)
  11, // 12: SUB
  11, // 13: MUL
  11, // 14: DIV
  11, // 15: MOD
  11, // 16: EQ
  11, // 17: NEQ
  11, // 18: LT
  11, // 19: LTE
  11, // 20: GT
  11, // 21: GTE
  11, // 22: AND
  11, // 23: OR
  12, // 24: NEG (reg a, reg b)
  12, // 25: NOT
  13, // 26: JMP (pc a)
  14, // 27: JMP_FALSE (reg a, pc b)
  15, // 28: CALL_BUILTIN (reg a, const b, ta c, slice d,e)
  16, // 29: CALL_USER (reg a, fn b, slice c,d)
  17, // 30: RET (reg a)
  1,  // 31: HALT
  12, // 32: MOV (reg a, reg b)
  11, // 33: INDEX_GET (reg a, reg b, reg c)
  11, // 34: INDEX_SET (reg a, reg b, reg c)
  18, // 35: MAKE_TUPLE (reg a, slice b,c)
  19, // 36: TUPLE_GET (reg a, reg b, idx c 0..256)
]);

function verifyAndFlattenProgram(
  program: CompiledBytecodeProgram,
  consts: unknown[],
  allowTrade: boolean,
) {
  if (!program || program.magic !== OBC_MAGIC) {
    throw new SignatureVerificationError('Invalid OBC1 bytecode magic');
  }
  if (!Array.isArray(program.instructions)) {
    throw new SignatureVerificationError('Missing bytecode instructions');
  }
  const len = program.instructions.length;
  if (len === 0 || len > MAX_VERIFIED_INSTRUCTIONS) {
    throw new SignatureVerificationError(`Invalid bytecode instruction count ${len}`);
  }
  if (!Number.isInteger(program.registerCount) || program.registerCount < 0 || program.registerCount > MAX_VERIFIED_REGS) {
    throw new SignatureVerificationError(`Invalid registerCount ${program.registerCount}`);
  }
  if (!Number.isInteger(program.varCount) || program.varCount < 0 || program.varCount > MAX_VERIFIED_VARS) {
    throw new SignatureVerificationError(`Invalid varCount ${program.varCount}`);
  }
  if (!Number.isInteger(program.stateCount) || program.stateCount < 0 || program.stateCount > MAX_VERIFIED_STATES) {
    throw new SignatureVerificationError(`Invalid stateCount ${program.stateCount}`);
  }
  if (!Array.isArray(program.seriesNames) || program.seriesNames.length > MAX_VERIFIED_SERIES) {
    throw new SignatureVerificationError('Invalid seriesNames table');
  }
  if (!Array.isArray(program.functions)) {
    throw new SignatureVerificationError('Invalid functions metadata table');
  }

  const constCount = consts.length;
  const regCap = Math.max(16, program.registerCount);
  const varCap = Math.max(8, program.varCount);
  const stateCap = program.stateCount;
  const seriesCap = program.seriesNames.length;
  const fnCap = program.functions.length;

  assertVerifiedPc(program.stateInitPc, len, 'stateInitPc');
  assertVerifiedPc(program.initPc, len, 'initPc');
  assertVerifiedPc(program.barPc, len, 'barPc');
  assertVerifiedPc(program.tickPc, len, 'tickPc');
  if (program.deinitPc !== undefined) assertVerifiedPc(program.deinitPc, len, 'deinitPc', true);
  if (program.timerPc !== undefined) assertVerifiedPc(program.timerPc, len, 'timerPc', true);
  if (program.tradePc !== undefined) assertVerifiedPc(program.tradePc, len, 'tradePc', true);

  for (let i = 0; i < fnCap; i++) {
    const fn = program.functions[i];
    if (!fn) throw new SignatureVerificationError(`Null function metadata at ${i}`);
    assertVerifiedPc(fn.entryPc, len, `function[${i}].entryPc`);
    if (!Array.isArray(fn.paramSlots)) {
      throw new SignatureVerificationError(`Invalid paramSlots at function[${i}]`);
    }
    for (const slot of fn.paramSlots) {
      if (!Number.isInteger(slot) || slot < 0 || slot >= varCap) {
        throw new SignatureVerificationError(`Out-of-bounds paramSlot ${slot} in function[${i}]`);
      }
    }
  }

  const flatCode = new Int32Array(len * 6);
  const builtinIdsByPc = new Int16Array(len);
  let maxTaSlot = -1;
  const instructions = program.instructions;

  for (let pc = 0; pc < len; pc++) {
    const ins = instructions[pc];
    if (!Array.isArray(ins) || ins.length !== 6) {
      throw new SignatureVerificationError(`Malformed instruction tuple at pc ${pc}`);
    }
    const op = ins[0];
    const a = ins[1];
    const b = ins[2];
    const c = ins[3];
    const d = ins[4];
    const e = ins[5];
    if ((op | 0) !== op || (a | 0) !== a || (b | 0) !== b || (c | 0) !== c || (d | 0) !== d || (e | 0) !== e) {
      throw new SignatureVerificationError(`Non-integer instruction operand at pc ${pc}`);
    }
    const mode = op >= 0 && op < OP_VERIFY_MODE.length ? OP_VERIFY_MODE[op] : 0;
    if (mode === 0) {
      throw new SignatureVerificationError(`Unknown or disallowed bytecode opcode ${op} at pc ${pc}`);
    }
    const base = pc * 6;
    flatCode[base] = op;
    flatCode[base + 1] = a;
    flatCode[base + 2] = b;
    flatCode[base + 3] = c;
    flatCode[base + 4] = d;
    flatCode[base + 5] = e;

    if (mode === 1) continue;
    if (mode === 5) { assertVerifiedBound(a, varCap, 'var slot', pc); assertVerifiedBound(b, regCap, 'register', pc); continue; }
    if (mode === 7) { assertVerifiedBound(a, stateCap, 'state slot', pc); assertVerifiedBound(b, regCap, 'register', pc); continue; }
    if (mode === 8) { assertVerifiedBound(a, seriesCap, 'series slot', pc); assertVerifiedBound(b, regCap, 'register', pc); continue; }
    if (mode === 13) { assertVerifiedPc(a, len, 'JMP'); continue; }
    assertVerifiedBound(a, regCap, 'register', pc);
    switch (mode) {
      case 2: assertVerifiedBound(b, constCount, 'const index', pc); break;
      case 3: if (b < 0 || b > 22) throw new SignatureVerificationError(`Invalid market field ${b} at pc ${pc}`); break;
      case 4: assertVerifiedBound(b, varCap, 'var slot', pc); break;
      case 6: assertVerifiedBound(b, stateCap, 'state slot', pc); break;
      case 9: assertVerifiedBound(b, seriesCap, 'series slot', pc); assertVerifiedBound(c, regCap, 'register', pc); break;
      case 10: assertVerifiedBound(b, regCap, 'register', pc); assertVerifiedBound(c, constCount, 'const index', pc); break;
      case 11: assertVerifiedBound(b, regCap, 'register', pc); assertVerifiedBound(c, regCap, 'register', pc); break;
      case 12: assertVerifiedBound(b, regCap, 'register', pc); break;
      case 14: assertVerifiedPc(b, len, 'JMP_FALSE'); break;
      case 15: {
        assertVerifiedBound(b, constCount, 'const index', pc);
        if (c < 0 || c > 200_000) throw new SignatureVerificationError(`Invalid TA slot ${c} at pc ${pc}`);
        assertVerifiedRegSlice(d, e, regCap, pc);
        const fnName = String(consts[b]);
        builtinIdsByPc[pc] = fnName.startsWith('trade.')
          ? (allowTrade ? BuiltinId.TRADE_CALL : BuiltinId.BLOCKED_TRADE)
          : (BUILTIN_ID_BY_NAME[fnName] ?? BuiltinId.UNKNOWN);
        if (c > maxTaSlot) maxTaSlot = c;
        break;
      }
      case 16:
        if (b < 0 || b >= fnCap) throw new SignatureVerificationError(`Out-of-bounds function slot ${b} at pc ${pc}`);
        assertVerifiedRegSlice(c, d, regCap, pc);
        break;
      case 17: break;
      case 18: assertVerifiedRegSlice(b, c, regCap, pc); break;
      case 19:
        assertVerifiedBound(b, regCap, 'register', pc);
        if (c < 0 || c > 256) throw new SignatureVerificationError(`Invalid tuple index ${c} at pc ${pc}`);
        break;
    }
  }
  return { insLen: len, flatCode, builtinIdsByPc, maxTaSlot };
}

function resolveKwKey(val: unknown): string | undefined {
  if (typeof val === 'string' && val.startsWith('__kw:')) {
    return val.slice(5);
  }
  return undefined;
}

// ── Rollback Snapshot Structure ──────────────────────────────────────────────

interface UnconfirmedSnapshot {
  states: unknown[];
  seriesBuffers: FixedRingBuffer[];
  taStateSlots: Array<TaSlotState | undefined>;
  prevBarClose: number;
  drawSeq: number;
  nextHeapId: number;
  arrays: Map<string, VmArray>;
  maps: Map<string, Map<string, unknown>>;
  matrices: Map<string, VmMatrix>;
  boxesById: Map<string, BoxOutput>;
  linesById: Map<string, LineOutput>;
  labelsById: Map<string, LabelOutput>;
  tablesById: Map<string, TableOutput>;
  polylinesById: Map<string, PolylineOutput>;
  fillsBySlot: Map<string, FillOutput>;
  bgColorsPointLens: Map<string, number>;
  barColorPointLen: number;
  plotPointLens: Array<{ slot: number; len: number; hasPointColors: boolean }>;
  markersLen: number;
  alertsLen: number;
}

interface CallSiteLayout {
  readonly argCount: number;
  readonly checkReg: number;
  readonly checkVal: string;
  readonly r0: number;
  readonly r1: number;
  readonly r2: number;
  readonly r3: number;
  readonly r4: number;
  readonly r5: number;
  readonly r6: number;
  readonly r7: number;
  readonly r8: number;
  readonly r9: number;
  readonly r10: number;
  readonly r11: number;
  readonly r12: number;
  readonly r13: number;
  readonly r14: number;
}

const PLOT_KW_SLOTS: Record<string, number> = { series: 0, x: 0, title: 1, color: 2, style: 3, linewidth: 4 };
const PLOT_POS_SLOTS = [0, 1, 2];
const PLOT_SHAPE_KW_SLOTS: Record<string, number> = { series: 0, shape: 1, style: 1, location: 2, color: 3, text: 4, size: 5 };
const PLOT_SHAPE_POS_SLOTS = [0, -1, 1];
const DRAW_BOX_KW_SLOTS: Record<string, number> = {
  id: 0, left: 1, top: 2, right: 3, bottom: 4, border_color: 5, bg_color: 6, bgcolor: 6,
  border_width: 7, text: 8, text_color: 9, textcolor: 9, text_halign: 10, text_valign: 11,
  text_size: 12, extend: 13, border_style: 14,
};
const DRAW_LINE_KW_SLOTS: Record<string, number> = {
  id: 0, x1: 1, y1: 2, x2: 3, y2: 4, color: 5, width: 6, style: 7, extend: 8,
};
const DRAW_LABEL_KW_SLOTS: Record<string, number> = {
  id: 0, x: 1, time: 1, y: 2, price: 2, text: 3, color: 4, bgcolor: 4,
  text_color: 5, textcolor: 5, style: 6, size: 7,
};
const DRAW_TABLE_KW_SLOTS: Record<string, number> = {
  id: 0, position: 1, columns: 2, rows: 3, border_color: 4, bg_color: 5, bgcolor: 5,
};
const DRAW_TABLE_CELL_KW_SLOTS: Record<string, number> = {
  id: 0, col: 1, column: 1, row: 2, text: 3, text_color: 4, textcolor: 4, bg_color: 5, bgcolor: 5,
};
const TMP_ARG_SLOTS = new Int32Array(15);
const POS_5_SLOTS = [0, 1, 2, 3, 4];
const POS_4_SLOTS = [0, 1, 2, 3];
function linearOpReadsSlot(
  emitted: Int32Array,
  plans: Array<CallSiteLayout | undefined>,
  j: number,
  slot: number,
): boolean {
  const ob = j * 6;
  const o = emitted[ob];
  if (o >= 1190) {
    const p = plans[emitted[ob + 3]]!;
    return (
      p.r0 === slot || p.r1 === slot || p.r2 === slot ||
      p.r3 === slot || p.r4 === slot || p.r5 === slot ||
      p.r6 === slot || p.r7 === slot || p.r8 === slot
    );
  }
  if (o >= 1000) {
    return emitted[ob + 2] === slot || (emitted[ob + 5] > 1 && emitted[ob + 4] === slot);
  }
  if (o === 5 || o === 7 || o === 8 || o === 10 || o === 24 || o === 25) return emitted[ob + 2] === slot;
  if (o === 9) return emitted[ob + 3] === slot;
  if (o === 3 || o === 4 || o === 6) return false;
  return emitted[ob + 2] === slot || emitted[ob + 3] === slot;
}

const EMPTY_TABLE_SENTINEL: TableOutput = {
  id: '', position: 'top_right', columns: 0, rows: 0, cells: [], paneIndex: -1,
};

export interface OrrnnVmPolicy {
  readonly allowedModes: readonly OrrnnScriptMode[];
  readonly allowTrade: boolean;
  readonly requirePlaceOrders?: boolean;
  readonly allowServerOnly?: boolean;
}

// ── OrrnnVm Implementation ───────────────────────────────────────────────────

export class OrrnnVm implements IOrrnnRuntime {
  protected readonly policy: OrrnnVmPolicy;
  private handle: LoadedScriptHandle | null = null;
  private program: CompiledBytecodeProgram | null = null;
  private insLen = 0;
  private flatCode = new Int32Array(0);
  private builtinIdsByPc = new Int16Array(0);
  private linearCode = new Int32Array(0);
  private linearPlans: Array<CallSiteLayout | undefined> = [];
  private linearConstInits: Array<{ slot: number; value: unknown }> = [];
  private linearRegCount = 0;
  private linearLen = 0;
  private linearTailCode = new Int32Array(0);
  private linearTailLen = 0;
  private linearGasCost = 0;
  private maxTaSlot = -1;
  private kwKeyByConst: Array<string | undefined> = [];
  private isFreshReset = false;
  private boxBySlot: Array<BoxOutput | undefined> = [];
  private lineBySlot: Array<LineOutput | undefined> = [];
  private labelBySlot: Array<LabelOutput | undefined> = [];
  private tableBySlot: Array<TableOutput | undefined> = [];
  private lastTableRef: TableOutput = EMPTY_TABLE_SENTINEL;
  private plotOrderSlots: number[] = [];
  private batchPlotBufs: Array<Float64Array | undefined> = [];
  private batchPlotCounts = new Int32Array(0);
  private batchPlotSlotCap = 0;
  private skipPlotObjMat = false;
  private hasBatchPlotBufs = false;
  private consts: unknown[] = [];
  private regs: unknown[] = [];
  private vars: unknown[] = [];
  private states: unknown[] = [];
  private seriesBuffers: FixedRingBuffer[] = [];
  private marketSeriesSlots: number[] = [];
  private marketSeriesFieldIds: number[] = [];
  private defaultOverlay = true;
  private defaultPaneIndex = 0;
  private taStateSlots: Array<TaSlotState | undefined> = [];
  private inputOverrides: Record<string, number | boolean | string> = {};
  private hasInputOverrides = false;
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
  private currentBar: BarInput = this.currentBarState;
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
  private prevBarClose = Number.NaN;
  private staticHeapBytes = 0;
  private heapBytes = 0;
  private maxHeapBytes = 4 * 1024 * 1024;
  private effectiveGasLimit = 250_000;
  private disposed = false;

  // VM-managed heap collections
  private nextHeapId = 0;
  private arrays = new Map<string, VmArray>();
  private maps = new Map<string, Map<string, unknown>>();
  private matrices = new Map<string, VmMatrix>();

  // Drawing and chart outputs
  private drawSeq = 0;
  private plotsBySlot: Array<PlotSeriesOutput | undefined> = [];
  private hlinesBySlot: Array<HLineOutput | undefined> = [];
  private plotsByKey = new Map<string, PlotSeriesOutput>();
  private markers: MarkerOutput[] = [];
  private hlinesByKey = new Map<string, HLineOutput>();
  private boxesById = new Map<string, BoxOutput>();
  private linesById = new Map<string, LineOutput>();
  private labelsById = new Map<string, LabelOutput>();
  private tablesById = new Map<string, TableOutput>();
  private polylinesById = new Map<string, PolylineOutput>();
  private fillsBySlot = new Map<string, FillOutput>();
  private bgColorsBySlot = new Map<string, BgColorOutput>();
  private barColorOutput: BarColorOutput | null = null;
  private alerts: AlertOutput[] = [];
  private orderIntents: OrderIntentOutput[] = [];
  private stepOrderIntents: OrderIntentOutput[] = [];

  private unconfirmedSnapshot: UnconfirmedSnapshot | null = null;

  constructor(policy: OrrnnVmPolicy) {
    this.policy = policy;
  }

  setInputOverrides(overrides: Record<string, number | boolean | string>): void {
    const nextKeys = Object.keys(overrides);
    const prevKeys = Object.keys(this.inputOverrides);
    let changed = nextKeys.length !== prevKeys.length;
    if (!changed) {
      for (let i = 0; i < nextKeys.length; i++) {
        const k = nextKeys[i];
        if (!Object.prototype.hasOwnProperty.call(this.inputOverrides, k) || this.inputOverrides[k] !== overrides[k]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.inputOverrides = { ...overrides };
      this.hasInputOverrides = nextKeys.length > 0;
      this.isFreshReset = false;
    }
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

  async loadRx5(bytes: Uint8Array, verifyKey?: Uint8Array, opts?: LoadRx5Options): Promise<LoadedScriptHandle> {
    if (this.disposed) throw new Error('VM runtime is disposed');
    const allowServerOnly = opts?.allowServerOnly ?? this.policy.allowServerOnly ?? false;
    const decoded = await decodeAndVerifyRx5Async(bytes, {
      verifyKey,
      rejectServerOnly: !allowServerOnly,
    });
    return this.initFromDecoded(decoded);
  }

  loadRx5Sync(bytes: Uint8Array, verifyKey?: Uint8Array, opts?: LoadRx5Options): LoadedScriptHandle {
    if (this.disposed) throw new Error('VM runtime is disposed');
    const allowServerOnly = opts?.allowServerOnly ?? this.policy.allowServerOnly ?? false;
    const decoded = decodeAndVerifyRx5(bytes, {
      verifyKey,
      rejectServerOnly: !allowServerOnly,
    });
    return this.initFromDecoded(decoded);
  }

  private initFromDecoded(decoded: ReturnType<typeof decodeAndVerifyRx5>): LoadedScriptHandle {
    if (!this.policy.allowedModes.includes(decoded.manifest.mode)) {
      throw new PermissionDeniedError(
        `Runtime rejects '${decoded.manifest.mode}' package (allowed: ${this.policy.allowedModes.join(', ')})`,
      );
    }
    if (this.policy.requirePlaceOrders && !decoded.manifest.permissions.place_orders) {
      throw new PermissionDeniedError('Algo runtime requires place_orders permission');
    }

    const consts = decoded.constPool.length > 0 ? decodeCanonicalCbor<unknown[]>(decoded.constPool) : [];
    if (!Array.isArray(consts)) {
      throw new SignatureVerificationError('Invalid RX5 constant pool');
    }
    const program = decodeCanonicalCbor<CompiledBytecodeProgram>(decoded.compiledPayload);
    const { insLen, flatCode, builtinIdsByPc, maxTaSlot } = verifyAndFlattenProgram(
      program,
      consts,
      this.policy.allowTrade,
    );
    const constCount = consts.length;

    const maxBarsBack = Math.max(16, Math.min(decoded.manifest.max_bars_back || 500, MAX_TA_RING_LEN));
    const maxHeap = Math.max(1, Math.min(decoded.manifest.max_heap_bytes || 4 * 1024 * 1024, HOST_MAX_HEAP_BYTES));
    const gasLimit = Math.max(1, Math.min(decoded.manifest.gas_limit_per_bar || 250_000, HOST_MAX_GAS_PER_BAR));

    const estimatedHeap =
      program.seriesNames.length * maxBarsBack * 8 +
      program.registerCount * 16 +
      program.varCount * 16 +
      program.stateCount * 16;

    if (estimatedHeap > maxHeap) {
      throw new HeapLimitError(`Required heap ${estimatedHeap} exceeds limit ${maxHeap}`);
    }

    const mktSlots: number[] = [];
    const mktFieldIds: number[] = [];
    for (let idx = 0; idx < program.seriesNames.length; idx++) {
      const name = program.seriesNames[idx];
      if (name.startsWith('__mkt_')) {
        const fid = MARKET_FIELDS[name.slice(6)];
        if (fid !== undefined) {
          mktSlots.push(idx);
          mktFieldIds.push(fid);
        }
      }
    }

    const kwKeys = new Array<string | undefined>(constCount);
    for (let i = 0; i < constCount; i++) {
      const c = consts[i];
      if (typeof c === 'string' && c.length > 5 && c.charCodeAt(0) === 95 && c.startsWith('__kw:')) {
        kwKeys[i] = c.slice(5);
      }
    }
    this.kwKeyByConst = kwKeys;
    this.maxTaSlot = maxTaSlot;
    this.program = program;
    this.insLen = insLen;
    this.flatCode = flatCode;
    this.builtinIdsByPc = builtinIdsByPc;
    this.consts = consts;
    this.buildLinearBatchPlan(program.barPc, insLen, Math.max(16, program.registerCount), flatCode, builtinIdsByPc, consts);
    const regCap = Math.max(16, program.registerCount, this.linearRegCount);
    this.regs = new Array(regCap).fill(0);
    this.vars = new Array(Math.max(8, program.varCount)).fill(0);
    this.states = new Array(Math.max(0, program.stateCount)).fill(0);
    this.seriesBuffers = program.seriesNames.map(() => new FixedRingBuffer(maxBarsBack));
    this.marketSeriesSlots = mktSlots;
    this.marketSeriesFieldIds = mktFieldIds;
    this.taStateSlots = new Array<TaSlotState | undefined>(Math.max(0, maxTaSlot + 1));
    for (let i = 0; i <= maxTaSlot; i++) {
      this.taStateSlots[i] = createTaState();
    }
    this.barIndex = -1;
    this.currentBarIndex = -1;
    this.prevBarClose = Number.NaN;
    this.staticHeapBytes = estimatedHeap;
    this.heapBytes = estimatedHeap;
    this.maxHeapBytes = maxHeap;
    this.effectiveGasLimit = gasLimit;
    this.unconfirmedSnapshot = null;
    this.defaultOverlay = decoded.manifest.overlay !== false;
    this.defaultPaneIndex = this.defaultOverlay ? 0 : 1;

    this.nextHeapId = 0;
    this.arrays.clear();
    this.maps.clear();
    this.matrices.clear();
    this.drawSeq = 0;

    this.handle = {
      id: decoded.manifest.id,
      sha256: bytesToHex(decoded.contentSha256),
      manifest: decoded.manifest,
      visualSchema: decoded.visualSchema,
    };

    this.clearOutputs();
    this.executeInitFast(program.stateInitPc, this.effectiveGasLimit);
    this.executeInitFast(program.initPc, this.effectiveGasLimit);
    if (this.arrays.size > 0 || this.maps.size > 0 || this.matrices.size > 0) {
      this.recomputeHeapBytes();
    } else {
      this.heapBytes = this.staticHeapBytes;
    }
    this.isFreshReset = true;

    return this.handle;
  }

  private executeInitFast(startPc: number, gasLimit: number): void {
    if (startPc < 0 || startPc >= this.insLen) return;
    const insLen = this.insLen;
    const flatCode = this.flatCode;
    const regs = this.regs;
    const vars = this.vars;
    const states = this.states;
    const consts = this.consts;
    let pc = startPc;
    let gas = 0;
    while (pc >= 0 && pc < insLen) {
      if (++gas > gasLimit) {
        throw new GasLimitError(`Gas limit ${gasLimit} exceeded on bar ${this.currentBarIndex}`);
      }
      const base = pc * 6;
      const op = flatCode[base];
      const a = flatCode[base + 1];
      const b = flatCode[base + 2];
      const c = flatCode[base + 3];
      pc++;
      if (op === 31) return;
      if (op === 0) continue;
      if (op === 1) {
        regs[a] = consts[b];
      } else if (op === 2) {
        const inputId = String(consts[b]);
        if (this.hasInputOverrides && Object.prototype.hasOwnProperty.call(this.inputOverrides, inputId)) {
          regs[a] = this.inputOverrides[inputId];
        }
        if ((c === 1 || this.hasInputOverrides) && typeof regs[a] === 'string') {
          const rawKey = regs[a] as string;
          const fid = MARKET_FIELDS[rawKey] ?? ACCOUNT_FIELDS[rawKey];
          if (fid !== undefined) {
            regs[a] = this.readMarketField(fid);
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

  private resetRuntimeState(): void {
    if (!this.program || !this.handle) return;
    const cap = Math.max(16, Math.min(this.handle.manifest.max_bars_back || 500, MAX_TA_RING_LEN));
    const regCap = Math.max(16, this.program.registerCount, this.linearRegCount);
    if (this.regs.length !== regCap) {
      this.regs = new Array(regCap).fill(0);
    } else {
      this.regs.fill(0);
    }
    const varCap = Math.max(8, this.program.varCount);
    if (this.vars.length !== varCap) {
      this.vars = new Array(varCap).fill(0);
    } else {
      this.vars.fill(0);
    }
    const stCap = Math.max(0, this.program.stateCount);
    if (this.states.length !== stCap) {
      this.states = new Array(stCap).fill(0);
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
    const taCount = Math.max(0, this.maxTaSlot + 1);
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
    this.nextHeapId = 0;
    this.arrays.clear();
    this.maps.clear();
    this.matrices.clear();
    this.drawSeq = 0;
    this.clearOutputs();
    this.executeInitFast(this.program.stateInitPc, this.effectiveGasLimit);
    this.executeInitFast(this.program.initPc, this.effectiveGasLimit);
    this.recomputeHeapBytes();
    this.isFreshReset = true;
  }

  private clearDrawSlotCaches(): void {
    this.boxBySlot.fill(undefined);
    this.lineBySlot.fill(undefined);
    this.labelBySlot.fill(undefined);
    this.tableBySlot.fill(undefined);
    this.lastTableRef = EMPTY_TABLE_SENTINEL;
  }

  private clearOutputs(): void {
    const slotLen = Math.max(0, this.maxTaSlot + 1);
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
    this.polylinesById.clear();
    this.fillsBySlot.clear();
    this.bgColorsBySlot.clear();
    this.barColorOutput = null;
    this.alerts = [];
    this.orderIntents = [];
    this.stepOrderIntents = [];
  }

  private recomputeHeapBytes(): void {
    let collectionElems = 0;
    let collectionCount = 0;
    let dynamicBytes = 0;

    if (this.arrays.size > 0) {
      for (const arr of this.arrays.values()) {
        collectionCount++;
        collectionElems += arr.items.length;
        dynamicBytes += 64 + arr.items.length * 16;
      }
    }
    if (this.maps.size > 0) {
      for (const map of this.maps.values()) {
        collectionCount++;
        collectionElems += map.size;
        dynamicBytes += 64 + map.size * 32;
      }
    }
    if (this.matrices.size > 0) {
      for (const mat of this.matrices.values()) {
        collectionCount++;
        collectionElems += mat.data.length;
        dynamicBytes += 64 + mat.data.length * 8;
      }
    }

    if (collectionCount > MAX_COLLECTIONS) {
      throw new HeapLimitError(`Collection count ${collectionCount} exceeds MAX_COLLECTIONS (${MAX_COLLECTIONS})`);
    }
    if (collectionElems > MAX_COLLECTION_ELEMS) {
      throw new HeapLimitError(
        `Total collection elements ${collectionElems} exceeds MAX_COLLECTION_ELEMS (${MAX_COLLECTION_ELEMS})`,
      );
    }

    let taBytes = 0;
    const slots = this.taStateSlots;
    for (let i = 0; i < slots.length; i++) {
      const st = slots[i];
      if (st && (st.ring || st.extra || st.extra2 || st.extra3)) {
        taBytes += measureTaStateBytes(st);
      }
    }

    this.heapBytes = this.staticHeapBytes + dynamicBytes + taBytes;
    if (this.heapBytes > this.maxHeapBytes) {
      throw new HeapLimitError(`VM heap ${this.heapBytes} bytes exceeds limit ${this.maxHeapBytes}`);
    }
  }

  private checkAdditionalCapacity(extraCollections: number, extraElems: number, extraBytes: number): void {
    let totalCount = extraCollections;
    let totalElems = extraElems;
    let dynamicBytes = extraBytes;

    for (const arr of this.arrays.values()) {
      totalCount++;
      totalElems += arr.items.length;
      dynamicBytes += 64 + arr.items.length * 16;
    }
    for (const map of this.maps.values()) {
      totalCount++;
      totalElems += map.size;
      dynamicBytes += 64 + map.size * 32;
    }
    for (const mat of this.matrices.values()) {
      totalCount++;
      totalElems += mat.data.length;
      dynamicBytes += 64 + mat.data.length * 8;
    }

    if (totalCount > MAX_COLLECTIONS) {
      throw new HeapLimitError(`Collection count ${totalCount} exceeds MAX_COLLECTIONS (${MAX_COLLECTIONS})`);
    }
    if (totalElems > MAX_COLLECTION_ELEMS) {
      throw new HeapLimitError(
        `Total collection elements ${totalElems} exceeds MAX_COLLECTION_ELEMS (${MAX_COLLECTION_ELEMS})`,
      );
    }

    let taBytes = 0;
    for (let i = 0; i < this.taStateSlots.length; i++) {
      taBytes += measureTaStateBytes(this.taStateSlots[i]);
    }
    const projected = this.staticHeapBytes + dynamicBytes + taBytes;
    if (projected > this.maxHeapBytes) {
      throw new HeapLimitError(`VM heap ${projected} bytes exceeds limit ${this.maxHeapBytes}`);
    }
  }

  stepBar(bar: BarInput): RuntimeStepResult {
    if (this.disposed || !this.program || !this.handle) {
      return {
        ok: false,
        gasUsed: 0,
        heapBytes: this.heapBytes,
        error: { code: 'ORR3004', severity: 'error', message: 'Runtime not loaded', line: 1, column: 1 },
      };
    }

    this.isFreshReset = false;
    if (this.hasBatchPlotBufs) this.materializeAllBatchPlots();

    const isClosed = bar.isBarClosed !== false;
    const isSameUnconfirmedBar = this.unconfirmedSnapshot !== null && this.currentBarState.time === bar.time;

    if (isSameUnconfirmedBar) {
      this.restoreInternalSnapshot(this.unconfirmedSnapshot!);
    } else if (!isClosed) {
      this.unconfirmedSnapshot = this.captureInternalSnapshot();
    } else if (this.unconfirmedSnapshot !== null) {
      this.unconfirmedSnapshot = null;
    }

    if (!isSameUnconfirmedBar) {
      this.barIndex++;
    }

    this.currentBarIndex = bar.barIndex ?? this.barIndex;
    this.setCurrentBarFromInput(bar, this.currentBarIndex);

    this.pushMarketSeries(this.currentBar);
    this.stepOrderIntents.length = 0;

    try {
      const gasUsed = this.executeFrom(this.program.barPc, this.effectiveGasLimit);
      this.recomputeHeapBytes();

      if (isClosed) {
        this.prevBarClose = bar.close;
        this.unconfirmedSnapshot = null;
      }

      return { ok: true, gasUsed, heapBytes: this.heapBytes };
    } catch (err) {
      return this.wrapRuntimeError(err);
    }
  }

  stepTick(tick: TickInput): RuntimeStepResult {
    if (this.disposed || !this.program || !this.handle) {
      return {
        ok: false,
        gasUsed: 0,
        heapBytes: this.heapBytes,
        error: { code: 'ORR3004', severity: 'error', message: 'Runtime not loaded', line: 1, column: 1 },
      };
    }

    const mid = (tick.bid + tick.ask) / 2;
    const updatedBar: BarInput = {
      time: this.currentBar.time || tick.time,
      open: this.currentBar.open || mid,
      high: this.currentBar.high ? Math.max(this.currentBar.high, mid) : mid,
      low: this.currentBar.low ? Math.min(this.currentBar.low, mid) : mid,
      close: mid,
      volume: (this.currentBar.volume || 0) + (tick.volume ?? 0),
      barIndex: this.currentBarIndex >= 0 ? this.currentBarIndex : 0,
      bid: tick.bid,
      ask: tick.ask,
      isBarClosed: false,
      isRealtime: true,
    };

    const barRes = this.stepBar(updatedBar);
    if (!barRes.ok) return barRes;

    try {
      const tickGasLimit = Math.min(50_000, this.effectiveGasLimit);
      const extraGas = this.executeFrom(this.program.tickPc, tickGasLimit);
      this.recomputeHeapBytes();
      return { ok: true, gasUsed: barRes.gasUsed + extraGas, heapBytes: this.heapBytes };
    } catch (err) {
      return this.wrapRuntimeError(err);
    }
  }

  stepTimer(): RuntimeStepResult {
    if (this.disposed || !this.program || !this.handle) {
      return {
        ok: false,
        gasUsed: 0,
        heapBytes: this.heapBytes,
        error: { code: 'ORR3004', severity: 'error', message: 'Runtime not loaded', line: 1, column: 1 },
      };
    }
    if (this.program.timerPc === undefined || this.program.timerPc < 0) {
      return { ok: true, gasUsed: 0, heapBytes: this.heapBytes };
    }
    try {
      const gasUsed = this.executeFrom(this.program.timerPc, this.effectiveGasLimit);
      this.recomputeHeapBytes();
      return { ok: true, gasUsed, heapBytes: this.heapBytes };
    } catch (err) {
      return this.wrapRuntimeError(err);
    }
  }

  stepTrade(): RuntimeStepResult {
    if (this.disposed || !this.program || !this.handle) {
      return {
        ok: false,
        gasUsed: 0,
        heapBytes: this.heapBytes,
        error: { code: 'ORR3004', severity: 'error', message: 'Runtime not loaded', line: 1, column: 1 },
      };
    }
    if (this.program.tradePc === undefined || this.program.tradePc < 0) {
      return { ok: true, gasUsed: 0, heapBytes: this.heapBytes };
    }
    try {
      const gasUsed = this.executeFrom(this.program.tradePc, this.effectiveGasLimit);
      this.recomputeHeapBytes();
      return { ok: true, gasUsed, heapBytes: this.heapBytes };
    } catch (err) {
      return this.wrapRuntimeError(err);
    }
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
    this.currentBar = st;
    this.currentBarIndex = barIdx;
  }

  executeBars(
    bars: readonly BarInput[],
    inputOverrides?: Record<string, number | boolean | string>,
  ): { stepResult: RuntimeStepResult; outputs: RuntimeOutputs; totalGasUsed: number } {
    if (this.disposed || !this.program || !this.handle) {
      return {
        stepResult: {
          ok: false,
          gasUsed: 0,
          heapBytes: 0,
          error: { code: 'ORR3004', severity: 'error', message: 'Runtime not loaded', line: 1, column: 1 },
        },
        outputs: this.getOutputs(),
        totalGasUsed: 0,
      };
    }
    if (inputOverrides) this.setInputOverrides(inputOverrides);
    if (!this.isFreshReset) {
      this.resetRuntimeState();
    } else if (this.hasBatchPlotBufs) {
      this.materializeAllBatchPlots();
    }
    this.isFreshReset = false;

    const barPc = this.program.barPc;
    const gasLimit = this.effectiveGasLimit;
    let totalGasUsed = 0;
    let lastResult: RuntimeStepResult = { ok: true, gasUsed: 0, heapBytes: this.heapBytes };

    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      if (bar.isBarClosed !== false && !this.unconfirmedSnapshot) {
        this.barIndex++;
        this.setCurrentBarFromInput(bar, bar.barIndex ?? this.barIndex);
        this.pushMarketSeries(this.currentBarState);
        this.stepOrderIntents.length = 0;
        try {
          const gasUsed = this.executeFrom(barPc, gasLimit);
          this.prevBarClose = bar.close;
          totalGasUsed += gasUsed;
          lastResult = { ok: true, gasUsed, heapBytes: this.heapBytes };
        } catch (err) {
          lastResult = this.wrapRuntimeError(err);
          totalGasUsed += gasLimit;
          break;
        }
      } else {
        lastResult = this.stepBar(bar);
        totalGasUsed += lastResult.gasUsed;
        if (!lastResult.ok) break;
      }
    }
    if (lastResult.ok) {
      try {
        this.recomputeHeapBytes();
        lastResult = { ...lastResult, heapBytes: this.heapBytes };
      } catch (err) {
        lastResult = this.wrapRuntimeError(err);
      }
    }
    return {
      stepResult: lastResult,
      outputs: this.getOutputs(),
      totalGasUsed,
    };
  }

  executePackedBars(
    packed: Float64Array,
    inputOverrides?: Record<string, number | boolean | string>,
  ): { stepResult: RuntimeStepResult; outputs: RuntimeOutputs; totalGasUsed: number } {
    if (this.disposed || !this.program || !this.handle) {
      return {
        stepResult: {
          ok: false,
          gasUsed: 0,
          heapBytes: 0,
          error: { code: 'ORR3004', severity: 'error', message: 'Runtime not loaded', line: 1, column: 1 },
        },
        outputs: this.getOutputs(),
        totalGasUsed: 0,
      };
    }
    if (inputOverrides) this.setInputOverrides(inputOverrides);
    if (!this.isFreshReset) {
      this.resetRuntimeState();
    } else if (this.hasBatchPlotBufs) {
      this.materializeAllBatchPlots();
    }
    this.isFreshReset = false;

    const barCount = Math.floor(packed.length / 8);
    const barPc = this.program.barPc;
    const gasLimit = this.effectiveGasLimit;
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
          barCursor.isBarClosed = true;
          barCursor.isRealtime = (flags & 2) !== 0;
          this.currentBar = barCursor;
          this.pushMarketSeries(barCursor);
          this.stepOrderIntents.length = 0;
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
        if (startIdx < barCount || this.arrays.size > 0 || this.maps.size > 0 || this.matrices.size > 0) {
          this.recomputeHeapBytes();
        } else {
          this.heapBytes = this.staticHeapBytes;
        }
        lastResult = { ok: true, gasUsed: lastGasUsed, heapBytes: this.heapBytes };
      }
    } catch (err) {
      lastResult = this.wrapRuntimeError(err);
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
      plots: this.plotsByKey.size > 0 ? Array.from(this.plotsByKey.values()) : [],
      markers: this.markers.length > 0 ? this.markers.slice() : [],
      hlines: this.hlinesByKey.size > 0 ? Array.from(this.hlinesByKey.values()) : [],
      boxes: this.boxesById.size > 0 ? Array.from(this.boxesById.values()) : [],
      lines: this.linesById.size > 0 ? Array.from(this.linesById.values()) : [],
      labels: this.labelsById.size > 0 ? Array.from(this.labelsById.values()) : [],
      tables: this.tablesById.size > 0 ? Array.from(this.tablesById.values()).map((t) => ({ ...t, cells: t.cells.slice() })) : [],
      polylines: this.polylinesById.size > 0 ? Array.from(this.polylinesById.values()).map((p) => ({ ...p, points: p.points.slice() })) : [],
      fills: this.fillsBySlot.size > 0 ? Array.from(this.fillsBySlot.values()) : [],
      bgColors: this.bgColorsBySlot.size > 0 ? Array.from(this.bgColorsBySlot.values()).map((b) => ({ ...b, points: b.points.slice() })) : [],
      barColors: this.barColorOutput ? [{ ...this.barColorOutput, points: this.barColorOutput.points.slice() }] : [],
      orderIntents: this.orderIntents.length > 0 ? this.orderIntents.slice() : [],
      alerts: this.alerts.length > 0 ? this.alerts.slice() : [],
    };
  }

  getStateSnapshot(): Uint8Array {
    if (this.hasBatchPlotBufs) this.materializeAllBatchPlots();
    return encodeCanonicalCbor({
      v: 2,
      barIndex: this.barIndex,
      currentBarIndex: this.currentBarIndex,
      prevBarClose: this.prevBarClose,
      drawSeq: this.drawSeq,
      nextHeapId: this.nextHeapId,
      states: this.states.map((v) => (v === undefined ? null : v)),
      series: this.seriesBuffers.map((b) => b.toJSONState().values),
      taStates: this.taStateSlots.map((s) => serializeTaState(s)),
      arrays: Array.from(this.arrays.entries()).map(([id, arr]) => [id, arr.elemType, arr.items]),
      maps: Array.from(this.maps.entries()).map(([id, m]) => [id, Array.from(m.entries())]),
      matrices: Array.from(this.matrices.entries()).map(([id, mat]) => [id, mat.rows, mat.cols, mat.data]),
      boxes: Array.from(this.boxesById.values()),
      lines: Array.from(this.linesById.values()),
      labels: Array.from(this.labelsById.values()),
      tables: Array.from(this.tablesById.values()),
      polylines: Array.from(this.polylinesById.values()),
    });
  }

  restoreStateSnapshot(snapshot: Uint8Array): void {
    const data = decodeCanonicalCbor<{
      v?: number;
      barIndex?: number;
      currentBarIndex?: number;
      prevBarClose?: number;
      drawSeq?: number;
      nextHeapId?: number;
      states?: unknown[];
      series?: number[][];
      taStates?: unknown[];
      arrays?: Array<[string, string, unknown[]]>;
      maps?: Array<[string, Array<[string, unknown]>]>;
      matrices?: Array<[string, number, number, number[]]>;
      boxes?: BoxOutput[];
      lines?: LineOutput[];
      labels?: LabelOutput[];
      tables?: TableOutput[];
      polylines?: PolylineOutput[];
    }>(snapshot);

    this.barIndex = data.barIndex ?? -1;
    this.currentBarIndex = data.currentBarIndex ?? this.barIndex;
    this.prevBarClose = data.prevBarClose ?? Number.NaN;
    if (typeof data.drawSeq === 'number') this.drawSeq = data.drawSeq;
    if (typeof data.nextHeapId === 'number') this.nextHeapId = data.nextHeapId;

    if (Array.isArray(data.states)) {
      for (let i = 0; i < Math.min(this.states.length, data.states.length); i++) {
        this.states[i] = data.states[i];
      }
    }
    if (Array.isArray(data.series)) {
      for (let i = 0; i < Math.min(this.seriesBuffers.length, data.series.length); i++) {
        this.seriesBuffers[i].restoreFromValues(data.series[i]);
      }
    }
    if (Array.isArray(data.taStates)) {
      this.taStateSlots = data.taStates.map((raw) => deserializeTaState(raw));
    }
    if (Array.isArray(data.arrays)) {
      this.arrays.clear();
      for (const [id, elemType, items] of data.arrays) {
        if (typeof id === 'string' && Array.isArray(items)) {
          this.arrays.set(id, { elemType: String(elemType ?? 'any'), items: items.slice() });
        }
      }
    }
    if (Array.isArray(data.maps)) {
      this.maps.clear();
      for (const [id, entries] of data.maps) {
        if (typeof id === 'string' && Array.isArray(entries)) {
          const m = new Map<string, unknown>();
          for (const pair of entries) {
            if (Array.isArray(pair) && pair.length >= 2) {
              m.set(String(pair[0]), pair[1]);
            }
          }
          this.maps.set(id, m);
        }
      }
    }
    if (Array.isArray(data.matrices)) {
      this.matrices.clear();
      for (const [id, rows, cols, vals] of data.matrices) {
        if (typeof id === 'string' && Array.isArray(vals)) {
          this.matrices.set(id, { rows: Number(rows), cols: Number(cols), data: vals.map((n) => Number(n)) });
        }
      }
    }
    if (Array.isArray(data.boxes)) {
      this.boxesById.clear();
      for (const b of data.boxes) if (b?.id) this.boxesById.set(b.id, { ...b });
    }
    if (Array.isArray(data.lines)) {
      this.linesById.clear();
      for (const l of data.lines) if (l?.id) this.linesById.set(l.id, { ...l });
    }
    if (Array.isArray(data.labels)) {
      this.labelsById.clear();
      for (const lb of data.labels) if (lb?.id) this.labelsById.set(lb.id, { ...lb });
    }
    if (Array.isArray(data.tables)) {
      this.tablesById.clear();
      for (const t of data.tables) if (t?.id) this.tablesById.set(t.id, { ...t, cells: t.cells ? t.cells.slice() : [] });
    }
    if (Array.isArray(data.polylines)) {
      this.polylinesById.clear();
      for (const p of data.polylines) {
        if (p?.id) this.polylinesById.set(p.id, { ...p, points: p.points ? p.points.slice() : [] });
      }
    }
    this.clearDrawSlotCaches();
    this.recomputeHeapBytes();
  }

  dispose(): void {
    if (!this.disposed && this.program && this.program.deinitPc !== undefined && this.program.deinitPc >= 0) {
      try {
        this.executeFrom(this.program.deinitPc, this.effectiveGasLimit);
      } catch {
        // Dispose runs best-effort without rethrowing hook errors
      }
    }
    this.disposed = true;
    this.clearOutputs();
    this.regs = [];
    this.vars = [];
    this.states = [];
    this.seriesBuffers = [];
    this.taStateSlots = [];
    this.arrays.clear();
    this.maps.clear();
    this.matrices.clear();
    this.unconfirmedSnapshot = null;
  }

  private wrapRuntimeError(err: unknown): RuntimeStepResult {
    const code =
      err instanceof GasLimitError
        ? 'ORR3001'
        : err instanceof HeapLimitError
          ? 'ORR3002'
          : err instanceof PermissionDeniedError
            ? 'ORR3003'
            : 'ORR3004';
    return {
      ok: false,
      gasUsed: 0,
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

  private captureInternalSnapshot(): UnconfirmedSnapshot {
    const taCopy = new Array<TaSlotState | undefined>(this.taStateSlots.length);
    for (let i = 0; i < this.taStateSlots.length; i++) {
      const st = this.taStateSlots[i];
      if (st) taCopy[i] = cloneTaState(st);
    }

    const arraysCopy = new Map<string, VmArray>();
    for (const [k, v] of this.arrays.entries()) {
      arraysCopy.set(k, { elemType: v.elemType, items: v.items.slice() });
    }
    const mapsCopy = new Map<string, Map<string, unknown>>();
    for (const [k, m] of this.maps.entries()) {
      mapsCopy.set(k, new Map(m));
    }
    const matricesCopy = new Map<string, VmMatrix>();
    for (const [k, m] of this.matrices.entries()) {
      matricesCopy.set(k, { rows: m.rows, cols: m.cols, data: m.data.slice() });
    }

    const boxesCopy = new Map<string, BoxOutput>();
    for (const [k, b] of this.boxesById.entries()) boxesCopy.set(k, { ...b });
    const linesCopy = new Map<string, LineOutput>();
    for (const [k, l] of this.linesById.entries()) linesCopy.set(k, { ...l });
    const labelsCopy = new Map<string, LabelOutput>();
    for (const [k, lb] of this.labelsById.entries()) labelsCopy.set(k, { ...lb });
    const tablesCopy = new Map<string, TableOutput>();
    for (const [k, t] of this.tablesById.entries()) {
      tablesCopy.set(k, { ...t, cells: t.cells.map((c) => ({ ...c })) });
    }
    const polysCopy = new Map<string, PolylineOutput>();
    for (const [k, p] of this.polylinesById.entries()) {
      polysCopy.set(k, { ...p, points: p.points.map((pt) => ({ ...pt })) });
    }
    const fillsCopy = new Map<string, FillOutput>();
    for (const [k, f] of this.fillsBySlot.entries()) fillsCopy.set(k, { ...f });

    const bgLens = new Map<string, number>();
    for (const [k, bg] of this.bgColorsBySlot.entries()) bgLens.set(k, bg.points.length);

    const plotLens: Array<{ slot: number; len: number; hasPointColors: boolean }> = [];
    for (let s = 0; s < this.plotsBySlot.length; s++) {
      const p = this.plotsBySlot[s];
      if (p) plotLens.push({ slot: s, len: p.points.length, hasPointColors: Boolean(p.hasPointColors) });
    }

    return {
      states: this.states.slice(),
      seriesBuffers: this.seriesBuffers.map((b) => b.clone()),
      taStateSlots: taCopy,
      prevBarClose: this.prevBarClose,
      drawSeq: this.drawSeq,
      nextHeapId: this.nextHeapId,
      arrays: arraysCopy,
      maps: mapsCopy,
      matrices: matricesCopy,
      boxesById: boxesCopy,
      linesById: linesCopy,
      labelsById: labelsCopy,
      tablesById: tablesCopy,
      polylinesById: polysCopy,
      fillsBySlot: fillsCopy,
      bgColorsPointLens: bgLens,
      barColorPointLen: this.barColorOutput ? this.barColorOutput.points.length : 0,
      plotPointLens: plotLens,
      markersLen: this.markers.length,
      alertsLen: this.alerts.length,
    };
  }

  private restoreInternalSnapshot(snap: UnconfirmedSnapshot): void {
    this.states = snap.states.slice();
    for (let i = 0; i < Math.min(this.seriesBuffers.length, snap.seriesBuffers.length); i++) {
      this.seriesBuffers[i].copyFrom(snap.seriesBuffers[i]);
    }
    const taCopy = new Array<TaSlotState | undefined>(snap.taStateSlots.length);
    for (let i = 0; i < snap.taStateSlots.length; i++) {
      const st = snap.taStateSlots[i];
      if (st) taCopy[i] = cloneTaState(st);
    }
    this.taStateSlots = taCopy;
    this.prevBarClose = snap.prevBarClose;
    this.drawSeq = snap.drawSeq;
    this.nextHeapId = snap.nextHeapId;

    this.arrays.clear();
    for (const [k, v] of snap.arrays.entries()) {
      this.arrays.set(k, { elemType: v.elemType, items: v.items.slice() });
    }
    this.maps.clear();
    for (const [k, m] of snap.maps.entries()) {
      this.maps.set(k, new Map(m));
    }
    this.matrices.clear();
    for (const [k, m] of snap.matrices.entries()) {
      this.matrices.set(k, { rows: m.rows, cols: m.cols, data: m.data.slice() });
    }

    this.boxesById.clear();
    for (const [k, b] of snap.boxesById.entries()) this.boxesById.set(k, { ...b });
    this.linesById.clear();
    for (const [k, l] of snap.linesById.entries()) this.linesById.set(k, { ...l });
    this.labelsById.clear();
    for (const [k, lb] of snap.labelsById.entries()) this.labelsById.set(k, { ...lb });
    this.tablesById.clear();
    for (const [k, t] of snap.tablesById.entries()) {
      this.tablesById.set(k, { ...t, cells: t.cells.map((c) => ({ ...c })) });
    }
    this.polylinesById.clear();
    for (const [k, p] of snap.polylinesById.entries()) {
      this.polylinesById.set(k, { ...p, points: p.points.map((pt) => ({ ...pt })) });
    }
    this.fillsBySlot.clear();
    for (const [k, f] of snap.fillsBySlot.entries()) this.fillsBySlot.set(k, { ...f });

    for (const [k, bg] of Array.from(this.bgColorsBySlot.entries())) {
      const targetLen = snap.bgColorsPointLens.get(k);
      if (targetLen === undefined) {
        this.bgColorsBySlot.delete(k);
      } else if (bg.points.length > targetLen) {
        bg.points.length = targetLen;
      }
    }
    if (this.barColorOutput) {
      if (snap.barColorPointLen === 0) {
        this.barColorOutput = null;
      } else if (this.barColorOutput.points.length > snap.barColorPointLen) {
        this.barColorOutput.points.length = snap.barColorPointLen;
      }
    }
    const snapPlotSlots = new Map<number, { len: number; hasPointColors: boolean }>();
    for (const pl of snap.plotPointLens) snapPlotSlots.set(pl.slot, pl);
    for (let s = 0; s < this.plotsBySlot.length; s++) {
      const p = this.plotsBySlot[s];
      if (!p) continue;
      const meta = snapPlotSlots.get(s);
      if (!meta) {
        this.plotsByKey.delete(p.id);
        this.plotsBySlot[s] = undefined;
      } else {
        p.points.length = meta.len;
        p.hasPointColors = meta.hasPointColors;
      }
    }
    if (this.markers.length > snap.markersLen) this.markers.length = snap.markersLen;
    if (this.alerts.length > snap.alertsLen) this.alerts.length = snap.alertsLen;
    this.clearDrawSlotCaches();
  }

  private pushMarketSeries(bar: BarInput): void {
    for (let i = 0; i < this.marketSeriesSlots.length; i++) {
      const val = this.readMarketField(this.marketSeriesFieldIds[i], bar);
      this.seriesBuffers[this.marketSeriesSlots[i]].push(val);
    }
  }

  private readMarketField(fieldId: number, bar: BarInput = this.currentBar): number {
    switch (fieldId) {
      case 0: return bar.open;
      case 1: return bar.high;
      case 2: return bar.low;
      case 3: return bar.close;
      case 4: return bar.volume;
      case 5: return bar.time;
      case 6: return bar.barIndex ?? this.currentBarIndex;
      case 7: return (bar.high + bar.low) / 2;
      case 8: return (bar.high + bar.low + bar.close) / 3;
      case 9: return (bar.open + bar.high + bar.low + bar.close) / 4;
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
        if (!this.policy.allowTrade) {
          throw new PermissionDeniedError('Account/position fields are blocked in indicator mode');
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
          default: return Number.NaN;
        }
      }
      default: return Number.NaN;
    }
  }

  private executeFrom(startPc: number, gasLimit: number): number {
    if (startPc < 0 || startPc >= this.insLen) return 0;

    let pc = startPc;
    let gas = 0;
    const insLen = this.insLen;
    const flatCode = this.flatCode;
    const builtinIds = this.builtinIdsByPc;
    const consts = this.consts;
    const regs = this.regs;
    const vars = this.vars;
    const states = this.states;
    const seriesBuffers = this.seriesBuffers;
    let callStack: Array<{ retPc: number; dstReg: number; savedVars: unknown[]; savedRegs: unknown[] }> | null = null;

    while (pc < insLen) {
      if (++gas > gasLimit) {
        throw new GasLimitError(`Gas limit ${gasLimit} exceeded on bar ${this.currentBarIndex}`);
      }
      const curPc = pc;
      const base = pc * 6;
      pc++;
      const op = flatCode[base];
      const a = flatCode[base + 1];
      const b = flatCode[base + 2];
      const c = flatCode[base + 3];
      const d = flatCode[base + 4];
      const e = flatCode[base + 5];

      switch (op) {
        case Op.NOP:
          break;
        case Op.LOAD_CONST:
          regs[a] = consts[b];
          break;
        case Op.LOAD_INPUT: {
          const inputId = String(consts[b]);
          if (this.hasInputOverrides && Object.prototype.hasOwnProperty.call(this.inputOverrides, inputId)) {
            regs[a] = this.inputOverrides[inputId];
          }
          // Resolve input.source (c === 1) or overridden market field names dynamically
          if ((c === 1 || this.hasInputOverrides) && typeof regs[a] === 'string') {
            const rawStr = regs[a] as string;
            const fid = MARKET_FIELDS[rawStr] ?? ACCOUNT_FIELDS[rawStr];
            if (fid !== undefined) {
              regs[a] = this.readMarketField(fid);
            }
          }
          break;
        }
        case Op.LOAD_MARKET:
          regs[a] = this.readMarketField(b);
          break;
        case Op.LOAD_VAR:
          regs[a] = vars[b];
          break;
        case Op.STORE_VAR:
          vars[a] = regs[b];
          break;
        case Op.LOAD_STATE:
          regs[a] = states[b];
          break;
        case Op.STORE_STATE:
          states[a] = regs[b];
          break;
        case Op.SERIES_PUSH: {
          const val = Number(regs[b]);
          const buf = seriesBuffers[a];
          if (buf) buf.push(val);
          break;
        }
        case Op.SERIES_REF: {
          const off = Math.floor(Number(regs[c]));
          regs[a] = seriesBuffers[b]?.get(off) ?? Number.NaN;
          break;
        }
        case Op.LOAD_PROP: {
          const obj = regs[b] as Record<string | number, unknown> | null | undefined;
          const prop = consts[c] as string | number;
          regs[a] = obj && typeof obj === 'object' ? obj[prop] : Number.NaN;
          break;
        }
        case Op.ADD: {
          const lv = regs[b];
          const rv = regs[c];
          regs[a] = typeof lv === 'string' || typeof rv === 'string' ? String(lv) + String(rv) : Number(lv) + Number(rv);
          break;
        }
        case Op.SUB:
          regs[a] = Number(regs[b]) - Number(regs[c]);
          break;
        case Op.MUL:
          regs[a] = Number(regs[b]) * Number(regs[c]);
          break;
        case Op.DIV: {
          const den = Number(regs[c]);
          regs[a] = den === 0 ? Number.NaN : Number(regs[b]) / den;
          break;
        }
        case Op.MOD: {
          const den = Number(regs[c]);
          regs[a] = den === 0 ? Number.NaN : Number(regs[b]) % den;
          break;
        }
        case Op.EQ:
          regs[a] = regs[b] === regs[c];
          break;
        case Op.NEQ:
          regs[a] = regs[b] !== regs[c];
          break;
        case Op.LT:
          regs[a] = Number(regs[b]) < Number(regs[c]);
          break;
        case Op.LTE:
          regs[a] = Number(regs[b]) <= Number(regs[c]);
          break;
        case Op.GT:
          regs[a] = Number(regs[b]) > Number(regs[c]);
          break;
        case Op.GTE:
          regs[a] = Number(regs[b]) >= Number(regs[c]);
          break;
        case Op.AND:
          regs[a] = Boolean(regs[b]) && Boolean(regs[c]);
          break;
        case Op.OR:
          regs[a] = Boolean(regs[b]) || Boolean(regs[c]);
          break;
        case Op.NEG:
          regs[a] = -Number(regs[b]);
          break;
        case Op.NOT:
          regs[a] = !regs[b];
          break;
        case Op.JMP:
          pc = a;
          break;
        case Op.JMP_FALSE:
          if (!regs[a]) pc = b;
          break;
        case Op.CALL_BUILTIN:
          regs[a] = this.invokeBuiltin(builtinIds[curPc], b, c, d, e);
          break;
        case Op.CALL_USER: {
          const fn = this.program!.functions[b];
          if (!fn) throw new SignatureVerificationError(`Missing function slot ${b}`);
          if (!callStack) callStack = [];
          if (callStack.length >= 64) throw new HeapLimitError('Call stack overflow');
          const savedVars = vars.slice();
          const savedRegs = regs.slice();
          for (let i = 0; i < fn.paramSlots.length; i++) {
            vars[fn.paramSlots[i]] = i < d ? regs[c + i] : 0;
          }
          callStack.push({ retPc: pc, dstReg: a, savedVars, savedRegs });
          pc = fn.entryPc;
          break;
        }
        case Op.RET: {
          const retVal = regs[a];
          const frame = callStack ? callStack.pop() : undefined;
          if (!frame) return gas;
          for (let i = 0; i < frame.savedVars.length; i++) vars[i] = frame.savedVars[i];
          for (let i = 0; i < frame.savedRegs.length; i++) regs[i] = frame.savedRegs[i];
          regs[frame.dstReg] = retVal;
          pc = frame.retPc;
          break;
        }
        case Op.HALT:
          return gas;
        case Op.MOV:
          regs[a] = regs[b];
          break;
        case Op.INDEX_GET: {
          const obj = regs[b];
          const idx = regs[c];
          if (typeof obj === 'string') {
            if (obj.startsWith('__arr:')) {
              const arr = this.arrays.get(obj);
              const i = Math.trunc(Number(idx));
              regs[a] = arr && i >= 0 && i < arr.items.length ? arr.items[i] : Number.NaN;
            } else if (obj.startsWith('__map:')) {
              const map = this.maps.get(obj);
              const k = String(idx);
              regs[a] = map && map.has(k) ? map.get(k) : Number.NaN;
            } else {
              const i = Math.trunc(Number(idx));
              regs[a] = i >= 0 && i < obj.length ? obj[i] : Number.NaN;
            }
          } else if (Array.isArray(obj)) {
            const i = Math.trunc(Number(idx));
            regs[a] = i >= 0 && i < obj.length ? obj[i] : Number.NaN;
          } else if (obj && typeof obj === 'object') {
            const rec = obj as Record<string, unknown>;
            const k = String(idx);
            regs[a] = Object.prototype.hasOwnProperty.call(rec, k) ? rec[k] : Number.NaN;
          } else {
            regs[a] = Number.NaN;
          }
          break;
        }
        case Op.INDEX_SET: {
          const obj = regs[a];
          const idx = regs[b];
          const val = regs[c];
          if (typeof obj === 'string' && obj.startsWith('__arr:')) {
            const arr = this.requireArray(obj);
            const i = Math.trunc(Number(idx));
            if (i < 0 || i >= arr.items.length) {
              throw new HeapLimitError(`Array index ${i} out of bounds [0..${arr.items.length - 1}]`);
            }
            arr.items[i] = val;
          } else if (typeof obj === 'string' && obj.startsWith('__map:')) {
            const map = this.requireMap(obj);
            const k = String(idx);
            if (!map.has(k)) {
              this.checkAdditionalCapacity(0, 1, 32);
            }
            map.set(k, val);
          } else {
            throw new HeapLimitError('Index assignment target must be a mutable array or map handle');
          }
          break;
        }
        case Op.MAKE_TUPLE: {
          regs[a] = regs.slice(b, b + c);
          break;
        }
        case Op.TUPLE_GET: {
          const tuple = regs[b];
          if (Array.isArray(tuple)) {
            regs[a] = c >= 0 && c < tuple.length ? tuple[c] : Number.NaN;
          } else if (typeof tuple === 'string' && tuple.startsWith('__arr:')) {
            const arr = this.arrays.get(tuple);
            regs[a] = arr && c >= 0 && c < arr.items.length ? arr.items[c] : Number.NaN;
          } else if (tuple && typeof tuple === 'object') {
            const rec = tuple as Record<string, unknown>;
            const k = String(c);
            regs[a] = Object.prototype.hasOwnProperty.call(rec, k) ? rec[k] : Number.NaN;
          } else {
            regs[a] = Number.NaN;
          }
          break;
        }
        default:
          throw new SignatureVerificationError(`Unknown bytecode opcode ${op}`);
      }
    }
    return gas;
  }

  private getTaState(slot: number): TaSlotState {
    let st = this.taStateSlots[slot];
    if (!st) {
      st = createTaState();
      this.taStateSlots[slot] = st;
    }
    return st;
  }

  private allocateArray(elemType: string, items: unknown[]): string {
    this.checkAdditionalCapacity(1, items.length, 64 + items.length * 16);
    const id = `__arr:${++this.nextHeapId}`;
    this.arrays.set(id, { elemType, items });
    return id;
  }

  private requireArray(handle: unknown): VmArray {
    if (typeof handle !== 'string') {
      throw new HeapLimitError(`Expected array handle, got ${typeof handle}`);
    }
    const arr = this.arrays.get(handle);
    if (!arr) {
      throw new HeapLimitError(`Invalid or freed array handle '${handle}'`);
    }
    return arr;
  }

  private allocateMap(initial?: Map<string, unknown>): string {
    const size = initial ? initial.size : 0;
    this.checkAdditionalCapacity(1, size, 64 + size * 32);
    const id = `__map:${++this.nextHeapId}`;
    this.maps.set(id, initial ? new Map(initial) : new Map());
    return id;
  }

  private requireMap(handle: unknown): Map<string, unknown> {
    if (typeof handle !== 'string') {
      throw new HeapLimitError(`Expected map handle, got ${typeof handle}`);
    }
    const m = this.maps.get(handle);
    if (!m) {
      throw new HeapLimitError(`Invalid or freed map handle '${handle}'`);
    }
    return m;
  }

  private allocateMatrix(rows: number, cols: number, data: number[]): string {
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 0 || cols < 0) {
      throw new HeapLimitError(`Invalid matrix dimensions ${rows}x${cols}`);
    }
    this.checkAdditionalCapacity(1, rows * cols, 64 + rows * cols * 8);
    const id = `__mat:${++this.nextHeapId}`;
    this.matrices.set(id, { rows, cols, data });
    return id;
  }

  private requireMatrix(handle: unknown): VmMatrix {
    if (typeof handle !== 'string') {
      throw new HeapLimitError(`Expected matrix handle, got ${typeof handle}`);
    }
    const mat = this.matrices.get(handle);
    if (!mat) {
      throw new HeapLimitError(`Invalid or freed matrix handle '${handle}'`);
    }
    return mat;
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
      if (op === 2 || op === 26 || op === 27 || op === 29 || op === 30 || op >= 33) return;
      if (op === 28) {
        const bid = builtinIdsByPc[pc];
        const supported =
          bid === BuiltinId.TA_SMA ||
          bid === BuiltinId.TA_EMA ||
          bid === BuiltinId.TA_RMA ||
          bid === BuiltinId.TA_RSI ||
          bid === BuiltinId.TA_CROSSOVER ||
          bid === BuiltinId.TA_CROSSUNDER ||
          bid === BuiltinId.PLOT ||
          bid === BuiltinId.PLOT_SHAPE ||
          bid === BuiltinId.DRAW_BOX ||
          bid === BuiltinId.DRAW_LINE ||
          bid === BuiltinId.DRAW_LABEL ||
          bid === BuiltinId.DRAW_TABLE ||
          bid === BuiltinId.DRAW_TABLE_CELL;
        if (!supported) return;
      }
    }
    if (haltPc < barPc) return;

    const regMap = new Int32Array(regCount);
    for (let r = 0; r < regCount; r++) regMap[r] = r;
    const regConstIdx = new Int32Array(regCount).fill(-1);
    let nextSsaSlot = regCount;
    const maxKeep = haltPc - barPc;
    const ssaCap = regCount + maxKeep + 4;
    const constInits: Array<{ slot: number; value: unknown }> = [];
    const constSsaFlags = new Uint8Array(ssaCap);
    const drawDstFlags = new Uint8Array(ssaCap);
    const emitted = new Int32Array(maxKeep * 6);
    const plans: Array<CallSiteLayout | undefined> = [];
    let outLen = 0;
    let hasDraw = false;
    let drawArgsOk = true;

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
        constSsaFlags[slot] = 1;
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
        const isVisualBid =
          bid === BuiltinId.PLOT ||
          bid === BuiltinId.PLOT_SHAPE ||
          bid === BuiltinId.DRAW_BOX ||
          bid === BuiltinId.DRAW_LINE ||
          bid === BuiltinId.DRAW_LABEL ||
          bid === BuiltinId.DRAW_TABLE ||
          bid === BuiltinId.DRAW_TABLE_CELL;
        if (isVisualBid) {
          let kwSlots: Record<string, number>;
          let posSlots: readonly number[];
          if (bid === BuiltinId.PLOT) {
            kwSlots = PLOT_KW_SLOTS;
            posSlots = PLOT_POS_SLOTS;
          } else if (bid === BuiltinId.PLOT_SHAPE) {
            kwSlots = PLOT_SHAPE_KW_SLOTS;
            posSlots = PLOT_SHAPE_POS_SLOTS;
          } else if (bid === BuiltinId.DRAW_BOX) {
            kwSlots = DRAW_BOX_KW_SLOTS;
            posSlots = POS_5_SLOTS;
          } else if (bid === BuiltinId.DRAW_LINE) {
            kwSlots = DRAW_LINE_KW_SLOTS;
            posSlots = POS_5_SLOTS;
          } else if (bid === BuiltinId.DRAW_LABEL) {
            kwSlots = DRAW_LABEL_KW_SLOTS;
            posSlots = POS_4_SLOTS;
          } else if (bid === BuiltinId.DRAW_TABLE) {
            kwSlots = DRAW_TABLE_KW_SLOTS;
            posSlots = POS_4_SLOTS;
          } else {
            kwSlots = DRAW_TABLE_CELL_KW_SLOTS;
            posSlots = POS_4_SLOTS;
          }
          TMP_ARG_SLOTS.fill(-1);
          let posIdx = 0;
          let firstPosNonStringDraw = false;
          const end = d + e;
          for (let idx = d; idx < end; ) {
            const cIdx = regConstIdx[idx];
            const key = idx + 1 < end && cIdx >= 0 ? this.kwKeyByConst[cIdx] : undefined;
            if (key !== undefined) {
              const slotIdx = kwSlots[key];
              if (slotIdx !== undefined) TMP_ARG_SLOTS[slotIdx] = regMap[idx + 1];
              idx += 2;
            } else {
              if (
                posIdx === 0 &&
                (bid === BuiltinId.DRAW_BOX ||
                  bid === BuiltinId.DRAW_LINE ||
                  bid === BuiltinId.DRAW_LABEL ||
                  bid === BuiltinId.DRAW_TABLE) &&
                (cIdx < 0 || typeof consts[cIdx] !== 'string')
              ) {
                firstPosNonStringDraw = true;
              }
              if (posIdx < posSlots.length && posSlots[posIdx] >= 0) {
                TMP_ARG_SLOTS[posSlots[posIdx]] = regMap[idx];
              }
              posIdx++;
              idx++;
            }
          }
          if (firstPosNonStringDraw) return;

          const plan: CallSiteLayout = {
            argCount: e,
            checkReg: -1,
            checkVal: '',
            r0: TMP_ARG_SLOTS[0], r1: TMP_ARG_SLOTS[1], r2: TMP_ARG_SLOTS[2], r3: TMP_ARG_SLOTS[3], r4: TMP_ARG_SLOTS[4],
            r5: TMP_ARG_SLOTS[5], r6: TMP_ARG_SLOTS[6], r7: TMP_ARG_SLOTS[7], r8: TMP_ARG_SLOTS[8], r9: TMP_ARG_SLOTS[9],
            r10: TMP_ARG_SLOTS[10], r11: TMP_ARG_SLOTS[11], r12: TMP_ARG_SLOTS[12], r13: TMP_ARG_SLOTS[13], r14: TMP_ARG_SLOTS[14],
          };
          const dst = nextSsaSlot++;
          regMap[a] = dst;
          regConstIdx[a] = -1;
          const planIdx = plans.length;
          plans.push(plan);
          if (bid >= BuiltinId.DRAW_BOX) {
            hasDraw = true;
            drawDstFlags[dst] = 1;
            if (plan.r0 >= 0 && !constSsaFlags[plan.r0]) drawArgsOk = false;
            else if (
              (bid === BuiltinId.DRAW_BOX || bid === BuiltinId.DRAW_LINE) &&
              !(
                (plan.r5 < 0 || constSsaFlags[plan.r5] === 1) &&
                (plan.r6 < 0 || constSsaFlags[plan.r6] === 1) &&
                (plan.r7 < 0 || constSsaFlags[plan.r7] === 1) &&
                (plan.r8 < 0 || constSsaFlags[plan.r8] === 1) &&
                (plan.r9 < 0 || constSsaFlags[plan.r9] === 1) &&
                (plan.r10 < 0 || constSsaFlags[plan.r10] === 1) &&
                (plan.r11 < 0 || constSsaFlags[plan.r11] === 1) &&
                (plan.r12 < 0 || constSsaFlags[plan.r12] === 1) &&
                (plan.r13 < 0 || constSsaFlags[plan.r13] === 1) &&
                (plan.r14 < 0 || constSsaFlags[plan.r14] === 1)
              )
            ) {
              drawArgsOk = false;
            } else if (
              bid === BuiltinId.DRAW_LABEL &&
              !(
                (plan.r3 < 0 || constSsaFlags[plan.r3] === 1) &&
                (plan.r4 < 0 || constSsaFlags[plan.r4] === 1) &&
                (plan.r5 < 0 || constSsaFlags[plan.r5] === 1) &&
                (plan.r6 < 0 || constSsaFlags[plan.r6] === 1) &&
                (plan.r7 < 0 || constSsaFlags[plan.r7] === 1)
              )
            ) {
              drawArgsOk = false;
            } else if (
              bid === BuiltinId.DRAW_TABLE &&
              !(
                (plan.r1 < 0 || constSsaFlags[plan.r1] === 1) &&
                (plan.r2 < 0 || constSsaFlags[plan.r2] === 1) &&
                (plan.r3 < 0 || constSsaFlags[plan.r3] === 1) &&
                (plan.r4 < 0 || constSsaFlags[plan.r4] === 1) &&
                (plan.r5 < 0 || constSsaFlags[plan.r5] === 1)
              )
            ) {
              drawArgsOk = false;
            } else if (
              bid === BuiltinId.DRAW_TABLE_CELL &&
              !(
                (plan.r1 < 0 || constSsaFlags[plan.r1] === 1) &&
                (plan.r2 < 0 || constSsaFlags[plan.r2] === 1) &&
                (plan.r4 < 0 || constSsaFlags[plan.r4] === 1) &&
                (plan.r5 < 0 || constSsaFlags[plan.r5] === 1)
              )
            ) {
              drawArgsOk = false;
            }
          }
          emitted[outBase] = 1000 + bid;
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
          emitted[outBase] = 1000 + bid;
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
        if (o >= 1190) {
          const p = plans[emitted[ob + 3]]!;
          if (
            (p.r0 >= 0 && drawDstFlags[p.r0] === 1) ||
            (p.r1 >= 0 && drawDstFlags[p.r1] === 1) ||
            (p.r2 >= 0 && drawDstFlags[p.r2] === 1) ||
            (p.r3 >= 0 && drawDstFlags[p.r3] === 1) ||
            (p.r4 >= 0 && drawDstFlags[p.r4] === 1) ||
            (p.r5 >= 0 && drawDstFlags[p.r5] === 1) ||
            (p.r6 >= 0 && drawDstFlags[p.r6] === 1) ||
            (p.r7 >= 0 && drawDstFlags[p.r7] === 1) ||
            (p.r8 >= 0 && drawDstFlags[p.r8] === 1)
          ) {
            drawArgsOk = false;
          }
        } else if (o >= 1000) {
          const a0 = emitted[ob + 2];
          const a1 = emitted[ob + 4];
          if ((a0 >= 0 && drawDstFlags[a0] === 1) || (emitted[ob + 5] > 1 && a1 >= 0 && drawDstFlags[a1] === 1)) {
            drawArgsOk = false;
          }
        } else if (o === 5 || o === 7 || o === 8 || o === 10 || o === 24 || o === 25) {
          const a0 = emitted[ob + 2];
          if (a0 >= 0 && drawDstFlags[a0] === 1) drawArgsOk = false;
        } else if (o === 9) {
          const a1 = emitted[ob + 3];
          if (a1 >= 0 && drawDstFlags[a1] === 1) drawArgsOk = false;
        } else if (o !== 3 && o !== 4 && o !== 6) {
          const a0 = emitted[ob + 2];
          const a1 = emitted[ob + 3];
          if ((a0 >= 0 && drawDstFlags[a0] === 1) || (a1 >= 0 && drawDstFlags[a1] === 1)) drawArgsOk = false;
        }
      }
    }

    const deferOk = hasDraw && drawArgsOk;
    if (deferOk) {
      const lastBarOnly = new Uint8Array(outLen);
      for (let k = 0; k < outLen; k++) {
        const o = emitted[k * 6];
        if (o >= 1200) lastBarOnly[k] = 1;
      }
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
          if (linearOpReadsSlot(emitted, plans, j, kDst)) {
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
    this.currentBar = barCursor;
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
          this.pushMarketSeries(barCursor);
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
            case 1011:
              regs[a] = computeEmaStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
              break;
            case 1010:
              regs[a] = computeSmaStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
              break;
            case 1012:
              regs[a] = computeRmaStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
              break;
            case 1014:
              regs[a] = computeRsiStep(taSlots[c]!, Number(regs[b]), Math.max(1, Math.floor(Number(e > 1 ? regs[d] : 14))));
              break;
            case 1023: {
              const av = Number(regs[b]);
              const bv = Number(regs[d]);
              const st = taSlots[c]!;
              const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && av > bv && st.prevA <= st.prevB;
              st.prevA = av;
              st.prevB = bv;
              regs[a] = crossed;
              break;
            }
            case 1024: {
              const av = Number(regs[b]);
              const bv = Number(regs[d]);
              const st = taSlots[c]!;
              const crossed = Number.isFinite(st.prevA) && Number.isFinite(st.prevB) && av < bv && st.prevA >= st.prevB;
              st.prevA = av;
              st.prevB = bv;
              regs[a] = crossed;
              break;
            }
            case 1190:
              regs[a] = this.invokePlotWithPlan(linearPlans[c]!, b);
              break;
            case 1192: {
              const plan = linearPlans[c]!;
              regs[a] = plan.r0 >= 0 && regs[plan.r0] ? this.invokePlotShapeWithPlan(plan, b) : false;
              break;
            }
            case 1200:
              regs[a] = this.invokeDrawBoxWithPlan(linearPlans[c]!, b);
              break;
            case 1230:
              regs[a] = this.invokeDrawLineWithPlan(linearPlans[c]!, b);
              break;
            case 1250:
              regs[a] = this.invokeDrawLabelWithPlan(linearPlans[c]!, b);
              break;
            case 1270:
              regs[a] = this.invokeDrawTableWithPlan(linearPlans[c]!, b);
              break;
            case 1273:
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
        case 1200:
          regs[a] = this.invokeDrawBoxWithPlan(linearPlans[c]!, b);
          break;
        case 1230:
          regs[a] = this.invokeDrawLineWithPlan(linearPlans[c]!, b);
          break;
        case 1250:
          regs[a] = this.invokeDrawLabelWithPlan(linearPlans[c]!, b);
          break;
        case 1270:
          regs[a] = this.invokeDrawTableWithPlan(linearPlans[c]!, b);
          break;
        case 1273:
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
      case 6: regs[a] = states[b]; break;
      case 7: states[a] = regs[b]; break;
      case 8: seriesBuffers[a]?.push(Number(regs[b])); break;
      case 10: {
        const obj = regs[b] as Record<string, unknown> | unknown[] | null;
        const prop = consts[c] as string | number;
        regs[a] = obj != null && typeof obj === 'object' ? (obj as Record<string | number, unknown>)[prop] : Number.NaN;
        break;
      }
      case 11:
        regs[a] = typeof regs[b] === 'string' || typeof regs[c] === 'string'
          ? String(regs[b] ?? '') + String(regs[c] ?? '')
          : Number(regs[b]) + Number(regs[c]);
        break;
      case 12: regs[a] = Number(regs[b]) - Number(regs[c]); break;
      case 13: regs[a] = Number(regs[b]) * Number(regs[c]); break;
      case 14: { const d = Number(regs[c]); regs[a] = d === 0 ? Number.NaN : Number(regs[b]) / d; break; }
      case 15: { const d = Number(regs[c]); regs[a] = d === 0 ? Number.NaN : Number(regs[b]) % d; break; }
      case 16: regs[a] = regs[b] === regs[c]; break;
      case 17: regs[a] = regs[b] !== regs[c]; break;
      case 18: regs[a] = Number(regs[b]) < Number(regs[c]); break;
      case 19: regs[a] = Number(regs[b]) <= Number(regs[c]); break;
      case 20: regs[a] = Number(regs[b]) > Number(regs[c]); break;
      case 21: regs[a] = Number(regs[b]) >= Number(regs[c]); break;
      case 22: regs[a] = Boolean(regs[b]) && Boolean(regs[c]); break;
      case 23: regs[a] = Boolean(regs[b]) || Boolean(regs[c]); break;
      case 24: regs[a] = -Number(regs[b]); break;
      case 25: regs[a] = !regs[b]; break;
      default: break;
    }
  }

  private invokePlotWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const value = plan.r0 >= 0 ? Number(regs[plan.r0]) : Number.NaN;
    let series = this.plotsBySlot[taSlot];
    if (!series) {
      const titleVal = plan.r1 >= 0 ? regs[plan.r1] : undefined;
      const color = plan.r2 >= 0 ? toColorArgString(regs[plan.r2]) : undefined;
      const styleVal = plan.r3 >= 0 ? regs[plan.r3] : undefined;
      const lineWidthVal = plan.r4 >= 0 ? regs[plan.r4] : undefined;
      const key = `plot:${taSlot}`;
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
      const ptColorRaw = plan.r2 >= 0 ? toColorArgString(regs[plan.r2]) : undefined;
      const ptColor = ptColorRaw !== undefined && ptColorRaw !== series.color ? ptColorRaw : undefined;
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
        return series.id;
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
    return series.id;
  }

  private invokePlotShapeWithPlan(plan: CallSiteLayout, taSlot: number): boolean {
    const regs = this.regs;
    const cond = plan.r0 >= 0 ? Boolean(regs[plan.r0]) : false;
    if (!cond) return false;
    const rawShape = plan.r1 >= 0 ? String(regs[plan.r1] ?? 'arrow_up') : 'arrow_up';
    const shape: MarkerOutput['shape'] =
      rawShape === 'arrow_up' || rawShape === 'arrowUp' || rawShape === 'shape.triangleup' || rawShape === 'triangleup'
        ? 'arrowUp'
        : rawShape === 'arrow_down' || rawShape === 'arrowDown' || rawShape === 'shape.triangledown' || rawShape === 'triangledown'
          ? 'arrowDown'
          : rawShape === 'square' || rawShape === 'shape.square'
            ? 'square'
            : 'circle';
    const rawLoc = plan.r2 >= 0 ? String(regs[plan.r2] ?? 'belowbar') : 'belowbar';
    const position: MarkerOutput['position'] =
      rawLoc === 'abovebar' || rawLoc === 'aboveBar' || rawLoc === 'location.abovebar'
        ? 'aboveBar'
        : rawLoc === 'inbar' || rawLoc === 'inBar' || rawLoc === 'location.inbar'
          ? 'inBar'
          : 'belowBar';
    const color = plan.r3 >= 0 ? toColorArgString(regs[plan.r3]) : undefined;
    const textVal = plan.r4 >= 0 ? regs[plan.r4] : undefined;
    const sizeVal = plan.r5 >= 0 ? regs[plan.r5] : undefined;
    this.markers.push({
      id: `m_${taSlot}_${this.currentBarState.time}`,
      time: this.currentBarState.time,
      position,
      shape,
      color,
      text: textVal !== undefined ? String(textVal) : undefined,
      size: sizeVal !== undefined ? Number(sizeVal) : 1,
    });
    if (this.markers.length > MAX_MARKERS) fifoCapArray(this.markers, MAX_MARKERS);
    return true;
  }

  private invokeDrawBoxWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const bar = this.currentBarState;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.boxBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : `box:${taSlot}`;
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
      if (borderColor !== undefined) existing.borderColor = borderColor;
      if (bgColor !== undefined) existing.bgColor = bgColor;
      if (borderWidth !== undefined) existing.borderWidth = borderWidth;
      if (textVal !== undefined) existing.text = typeof textVal === 'string' ? textVal : String(textVal);
      if (textColor !== undefined) existing.textColor = textColor;
      if (textHAlignVal !== undefined) existing.textHAlign = String(textHAlignVal) as BoxOutput['textHAlign'];
      if (textVAlignVal !== undefined) existing.textVAlign = String(textVAlignVal) as BoxOutput['textVAlign'];
      if (textSizeVal !== undefined) existing.textSize = String(textSizeVal) as BoxOutput['textSize'];
      if (extendVal !== undefined) existing.extend = String(extendVal) as BoxOutput['extend'];
      if (borderStyleVal !== undefined) existing.borderStyle = String(borderStyleVal) as BoxOutput['borderStyle'];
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
        borderStyle: borderStyleVal !== undefined ? String(borderStyleVal) as BoxOutput['borderStyle'] : undefined,
        extend: extendVal !== undefined ? String(extendVal) as BoxOutput['extend'] : undefined,
        text: textVal !== undefined ? String(textVal) : undefined,
        textColor,
        textHAlign: textHAlignVal !== undefined ? String(textHAlignVal) as BoxOutput['textHAlign'] : undefined,
        textVAlign: textVAlignVal !== undefined ? String(textVAlignVal) as BoxOutput['textVAlign'] : undefined,
        textSize: textSizeVal !== undefined ? String(textSizeVal) as BoxOutput['textSize'] : undefined,
        paneIndex: this.defaultPaneIndex,
      };
      this.boxBySlot[taSlot] = box;
      this.boxesById.set(id, box);
      if (this.boxesById.size > MAX_BOXES) fifoCapMap(this.boxesById, MAX_BOXES);
    }
    return id;
  }

  private invokeDrawLineWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const bar = this.currentBarState;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.lineBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : `line:${taSlot}`;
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
      if (color !== undefined) existing.color = color;
      if (widthVal !== undefined) existing.width = Number(widthVal);
      if (styleVal !== undefined) existing.style = String(styleVal) as LineOutput['style'];
      if (extendVal !== undefined) existing.extend = String(extendVal) as LineOutput['extend'];
      existing.paneIndex = this.defaultPaneIndex;
      this.lineBySlot[taSlot] = existing;
    } else {
      const line: LineOutput = {
        id, x1Time, y1Price, x2Time, y2Price, color,
        width: widthVal !== undefined ? Number(widthVal) : 1,
        style: styleVal !== undefined ? String(styleVal) as LineOutput['style'] : 'solid',
        extend: extendVal !== undefined ? String(extendVal) as LineOutput['extend'] : 'none',
        paneIndex: this.defaultPaneIndex,
      };
      this.lineBySlot[taSlot] = line;
      this.linesById.set(id, line);
      if (this.linesById.size > MAX_LINES) fifoCapMap(this.linesById, MAX_LINES);
    }
    return id;
  }

  private invokeDrawLabelWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const bar = this.currentBarState;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.labelBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : `label:${taSlot}`;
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
      existing.text = textVal !== undefined ? String(textVal) : '';
      if (color !== undefined) existing.color = color;
      if (textColor !== undefined) existing.textColor = textColor;
      if (styleVal !== undefined) existing.style = String(styleVal) as LabelOutput['style'];
      if (sizeVal !== undefined) existing.size = String(sizeVal) as LabelOutput['size'];
      existing.paneIndex = this.defaultPaneIndex;
      this.labelBySlot[taSlot] = existing;
    } else {
      const label: LabelOutput = {
        id, time, price,
        text: textVal !== undefined ? String(textVal) : '',
        color, textColor,
        style: styleVal !== undefined ? String(styleVal) as LabelOutput['style'] : 'label_up',
        size: sizeVal !== undefined ? String(sizeVal) as LabelOutput['size'] : undefined,
        paneIndex: this.defaultPaneIndex,
      };
      this.labelBySlot[taSlot] = label;
      this.labelsById.set(id, label);
      if (this.labelsById.size > MAX_LABELS) fifoCapMap(this.labelsById, MAX_LABELS);
    }
    return id;
  }

  private invokeDrawTableWithPlan(plan: CallSiteLayout, taSlot: number): string {
    const regs = this.regs;
    const idVal = plan.r0 >= 0 ? regs[plan.r0] : undefined;
    const cached = this.tableBySlot[taSlot];
    const id = cached && idVal === cached.id ? cached.id : typeof idVal === 'string' ? idVal : 'table_0';
    const existing = cached && cached.id === id ? cached : this.tablesById.get(id);

    const posVal = plan.r1 >= 0 ? regs[plan.r1] : undefined;
    const columns = Math.max(1, Math.floor(Number(plan.r2 >= 0 ? regs[plan.r2] : 2)));
    const rows = Math.max(1, Math.floor(Number(plan.r3 >= 0 ? regs[plan.r3] : 2)));
    const borderColor = plan.r4 >= 0 ? toColorArgString(regs[plan.r4]) : undefined;
    const bgColor = plan.r5 >= 0 ? toColorArgString(regs[plan.r5]) : undefined;

    if (existing) {
      if (posVal !== undefined) existing.position = String(posVal) as TableOutput['position'];
      existing.columns = columns;
      existing.rows = rows;
      if (borderColor !== undefined) existing.borderColor = borderColor;
      if (bgColor !== undefined) existing.bgColor = bgColor;
      existing.paneIndex = this.defaultPaneIndex;
      this.tableBySlot[taSlot] = existing;
      this.lastTableRef = existing;
    } else {
      const table: TableOutput = {
        id,
        position: posVal !== undefined ? String(posVal) as TableOutput['position'] : 'top_right',
        columns, rows, borderColor, bgColor, cells: [], paneIndex: this.defaultPaneIndex,
      };
      this.tableBySlot[taSlot] = table;
      this.lastTableRef = table;
      this.tablesById.set(id, table);
      if (this.tablesById.size > MAX_TABLES) fifoCapMap(this.tablesById, MAX_TABLES);
    }
    return id;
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
          id, position: 'top_right', columns: 2, rows: 2, cells: [], paneIndex: this.defaultPaneIndex,
        };
        this.tablesById.set(id, found);
        if (this.tablesById.size > MAX_TABLES) fifoCapMap(this.tablesById, MAX_TABLES);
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
        cell.text = textVal !== undefined ? String(textVal) : '';
        if (textColor !== undefined || cell.textColor !== undefined) cell.textColor = textColor;
        if (bgColor !== undefined || cell.bgColor !== undefined) cell.bgColor = bgColor;
        return id;
      }
    }
    cells.push({
      col, row,
      text: textVal !== undefined ? String(textVal) : '',
      textColor,
      bgColor,
    });
    return id;
  }

  private unpackArgs(argStart: number, argCount: number): { pos: unknown[]; named: Record<string, unknown> } {
    const pos: unknown[] = [];
    const named: Record<string, unknown> = {};
    const regs = this.regs;
    let idx = 0;
    while (idx < argCount) {
      const val = regs[argStart + idx];
      const key = idx + 1 < argCount ? resolveKwKey(val) : undefined;
      if (key !== undefined) {
        named[key] = regs[argStart + idx + 1];
        idx += 2;
      } else {
        pos.push(val);
        idx++;
      }
    }
    return { pos, named };
  }

  private getBuiltinHost(): VmBuiltinHost {
    return this as unknown as VmBuiltinHost;
  }

  private invokeBuiltin(
    builtinId: number,
    fnConstIdx: number,
    taSlot: number,
    argStart: number,
    argCount: number,
  ): unknown {
    if (builtinId === BuiltinId.BLOCKED_TRADE) {
      throw new PermissionDeniedError(`'${String(this.consts[fnConstIdx])}' is blocked in indicator mode`);
    }
    if (builtinId === BuiltinId.LOG_NOP) {
      return null;
    }
    const fnName = String(this.consts[fnConstIdx]);
    const { pos, named } = this.unpackArgs(argStart, argCount);
    return executeVmBuiltin(this.getBuiltinHost(), builtinId, fnName, pos, named, taSlot);
  }
}

// ── Mode-Locked Runtime Subclasses ───────────────────────────────────────────

export class OrrnnIndicatorVm extends OrrnnVm {
  constructor(allowStrategyMode = false) {
    super({
      allowedModes: allowStrategyMode ? ['strategy', 'algo'] : ['indicator'],
      allowTrade: allowStrategyMode,
      allowServerOnly: false,
    });
  }
}

export class OrrnnStrategyVm extends OrrnnVm {
  constructor() {
    super({ allowedModes: ['strategy', 'algo'], allowTrade: true, allowServerOnly: false });
  }
}

export class OrrnnAlgoVm extends OrrnnVm {
  constructor() {
    super({ allowedModes: ['algo'], allowTrade: true, requirePlaceOrders: true, allowServerOnly: true });
  }
}
