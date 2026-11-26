/* Copyright (c) 2026 Orrnn */

import { compileOrrnnSource } from '../../orrnn-editor/orrnnCompilerCore';
import { OrrnnStrategyVm } from '../../orrnn-editor/orrnnVmCore';
import type { BarInput, OrderIntentOutput, TickInput } from '../../orrnn-editor/orrnnTypes';
import type {
  VisualConnectorDelta,
  VisualFrameDelta,
  VisualReplayDeal,
  VisualReplayJournalInput,
  VisualReplayOrder,
  VisualReplayPosition,
  VisualTradeMarkerDelta,
} from '../../visual-replay/VisualReplayController';
import type {
  TesterConfig,
  TesterDealRecord,
  TesterEquityPoint,
  TesterInputEntry,
  TesterModelingMode,
  TesterOrderRecord,
  TesterReport,
  TesterTimeframe,
} from '../types';

export const DEFAULT_TESTER_STRATEGY_SOURCE = `//@orrnn=1
strategy("Orrnn EMA Cross Strategy", overlay = true, max_bars_back = 500)

let fast_len = input.int(9, title = "Fast EMA", min = 2, max = 100, step = 1)
let slow_len = input.int(21, title = "Slow EMA", min = 5, max = 300, step = 1)
let atr_len = input.int(14, title = "ATR Period", min = 2, max = 100, step = 1)
let sl_mult = input.float(2.0, title = "SL ATR Mult", min = 0.5, max = 6.0, step = 0.25)
let tp_mult = input.float(3.0, title = "TP ATR Mult", min = 0.5, max = 10.0, step = 0.25)
let lots = input.float(0.10, title = "Lots", min = 0.01, max = 10.0, step = 0.01)

let fast = ta.ema(close, fast_len)
let slow = ta.ema(close, slow_len)
let atr_v = ta.atr(atr_len)
let bull = ta.crossover(fast, slow)
let bear = ta.crossunder(fast, slow)

if is_bar_closed == 1 and !math.is_na(atr_v) and atr_v > 0 {
    if bull and position.size <= 0 {
        if position.size < 0 {
            trade.close_all(comment = "Reverse to Long")
        }
        trade.buy(lots = lots, sl = close - atr_v * sl_mult, tp = close + atr_v * tp_mult, comment = "EMA Bull")
    } elif bear and position.size >= 0 {
        if position.size > 0 {
            trade.close_all(comment = "Reverse to Short")
        }
        trade.sell(lots = lots, sl = close + atr_v * sl_mult, tp = close - atr_v * tp_mult, comment = "EMA Bear")
    }
}
`;

const TF_SECONDS: Record<TesterTimeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  M30: 1800,
  H1: 3600,
  H4: 14400,
  D1: 86400,
  W1: 604800,
  MN1: 2592000,
};

interface SimPosition {
  id: number;
  side: 'buy' | 'sell';
  lots: number;
  openPrice: number;
  openTimeMs: number;
  sl: number;
  tp: number;
  comment: string;
}

interface PendingExecution {
  intent: OrderIntentOutput;
  queuedAtTimeMs: number;
}

export interface TesterSimTick {
  readonly timeMs: number;
  readonly price: number;
  readonly bid: number;
  readonly ask: number;
  readonly isBarClosed: boolean;
}

export interface TesterReplayIndicatorPoint {
  readonly id: string;
  readonly title: string;
  readonly value: number;
  readonly color?: string;
}

export interface TesterReplayFrame {
  readonly seq: number;
  readonly barIndex: number;
  readonly timeMs: number;
  readonly bar: BarInput;
  readonly bid: number;
  readonly ask: number;
  readonly balance: number;
  readonly equity: number;
  readonly margin: number;
  readonly freeMargin: number;
  readonly floatingPnL: number;
  readonly drawdownPct: number;
  readonly positions: readonly VisualReplayPosition[];
  readonly newDeals: readonly VisualReplayDeal[];
  readonly newOrders: readonly VisualReplayOrder[];
  readonly markers: readonly VisualTradeMarkerDelta[];
  readonly connectors: readonly VisualConnectorDelta[];
  readonly indicators: readonly TesterReplayIndicatorPoint[];
  readonly journalEntries: readonly VisualReplayJournalInput[];
  readonly progress: number;
  readonly completed: boolean;
}

export interface StrategyBacktestInput {
  config: TesterConfig;
  inputs?: Record<string, TesterInputEntry>;
  rx5Bytes?: Uint8Array | null;
  source?: string;
  bars?: readonly BarInput[];
  ticks?: readonly TickInput[];
  collectReplayFrames?: boolean;
  onReplayFrame?: (frame: TesterReplayFrame) => void;
  onProgress?: (info: { completedBars: number; totalBars: number; ticksProcessed: number; phaseLabel: string }) => void;
  isCancelled?: () => boolean;
}

export interface StrategyBacktestResult {
  report: TesterReport;
  equityCurve: TesterEquityPoint[];
  deals: TesterDealRecord[];
  orders: TesterOrderRecord[];
  replayFrames?: TesterReplayFrame[];
  rx5Bytes: Uint8Array;
  rx5Sha256: string;
  scriptTitle: string;
}

function getSymbolSpec(symbol: string): {
  basePrice: number;
  point: number;
  digits: number;
  contractSize: number;
  commissionPerLot: number;
} {
  const sym = symbol.toUpperCase();
  if (sym.includes('BTC')) return { basePrice: 65000, point: 1.0, digits: 2, contractSize: 1, commissionPerLot: 10 };
  if (sym.includes('ETH')) return { basePrice: 3200, point: 0.1, digits: 2, contractSize: 1, commissionPerLot: 4 };
  if (sym.includes('XAU') || sym.includes('GOLD')) {
    return { basePrice: 2350, point: 0.01, digits: 2, contractSize: 100, commissionPerLot: 7 };
  }
  if (sym.includes('JPY')) return { basePrice: 152.0, point: 0.001, digits: 3, contractSize: 100_000, commissionPerLot: 7 };
  return { basePrice: 1.085, point: 0.00001, digits: 5, contractSize: 100_000, commissionPerLot: 7 };
}

/** Deterministic 64-bit SplitMix64 step returning state + uniform float in [0, 1). */
export function splitMix64Next(state: bigint): { state: bigint; unit: number } {
  const mask64 = 0xffff_ffff_ffff_ffffn;
  const nextState = (state + 0x9e37_79b9_7f4a_7c15n) & mask64;
  let z = nextState;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & mask64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & mask64;
  z = (z ^ (z >> 31n)) & mask64;
  const top53 = Number(z >> 11n);
  return { state: nextState, unit: top53 / 9007199254740992 };
}

function hashSeed64(key: string): bigint {
  let h = 0xcbf2_9ce4_8422_2325n;
  const mask64 = 0xffff_ffff_ffff_ffffn;
  for (let i = 0; i < key.length; i++) {
    h ^= BigInt(key.charCodeAt(i));
    h = (h * 0x0100_0000_01b3n) & mask64;
  }
  return h;
}

/**
 * Generates deterministic intra-bar ticks honoring the configured MT5 modeling mode:
 * - `open_prices`: single bar-evaluation tick
 * - `ohlc_1m`: 4-tick OHLC path (`[O, L, H, C]` if bullish else `[O, H, L, C]`)
 * - `every_tick_generated`: 12-tick deterministic SplitMix64 Brownian bridge hitting both High & Low
 * - `every_tick_real`: supplied real ticks inside `[bar.time, nextBarTime)` or 16-tick SplitMix64 bridge
 */
export function buildBarTickPath(
  bar: BarInput,
  barDurationSec: number,
  mode: TesterModelingMode,
  spreadPrice: number,
  seedKey: string,
  realTicks?: readonly TickInput[],
): TesterSimTick[] {
  const halfSpread = spreadPrice * 0.5;
  const barStartMs = bar.time * 1000;
  const durationMs = Math.max(1000, barDurationSec * 1000);
  const mkTick = (offsetFrac: number, price: number, isBarClosed: boolean, bid?: number, ask?: number): TesterSimTick => ({
    timeMs: Math.round(barStartMs + Math.min(0.999, Math.max(0, offsetFrac)) * durationMs),
    price,
    bid: bid ?? (price - halfSpread),
    ask: ask ?? (price + halfSpread),
    isBarClosed,
  });

  if (mode === 'open_prices') {
    return [mkTick(0, bar.close, true, bar.bid, bar.ask)];
  }

  if (mode === 'ohlc_1m') {
    const bullish = bar.close >= bar.open;
    const prices = bullish
      ? [bar.open, bar.low, bar.high, bar.close]
      : [bar.open, bar.high, bar.low, bar.close];
    return [
      mkTick(0.0, prices[0], false),
      mkTick(0.25, prices[1], false),
      mkTick(0.5, prices[2], false),
      mkTick(0.95, prices[3], true, bar.bid, bar.ask),
    ];
  }

  if (mode === 'every_tick_real' && realTicks && realTicks.length > 0) {
    const out: TesterSimTick[] = [];
    for (let i = 0; i < realTicks.length; i++) {
      const t = realTicks[i];
      const tMs = t.time > 1_000_000_000_000 ? t.time : t.time * 1000;
      const mid = (t.bid + t.ask) * 0.5;
      out.push({
        timeMs: tMs,
        price: Number.isFinite(mid) ? mid : bar.close,
        bid: t.bid,
        ask: t.ask,
        isBarClosed: i === realTicks.length - 1,
      });
    }
    return out;
  }

  const tickCount = mode === 'every_tick_real' ? 16 : 12;
  let state = hashSeed64(`${seedKey}:${bar.time}:${bar.open}:${bar.close}`);
  const bullish = bar.close >= bar.open;
  const span = Math.max(0, bar.high - bar.low);
  const firstPivot = 2 + Math.floor(splitMix64Next(state).unit * Math.max(1, Math.floor((tickCount - 4) / 2)));
  state = splitMix64Next(state).state;
  const secondPivot = firstPivot + 2 + Math.floor(splitMix64Next(state).unit * Math.max(1, tickCount - firstPivot - 3));
  state = splitMix64Next(state).state;

  const prices: number[] = new Array(tickCount);
  prices[0] = bar.open;
  prices[tickCount - 1] = bar.close;

  const firstExtreme = bullish ? bar.low : bar.high;
  const secondExtreme = bullish ? bar.high : bar.low;
  const safeFirst = Math.max(1, Math.min(tickCount - 3, firstPivot));
  const safeSecond = Math.max(safeFirst + 1, Math.min(tickCount - 2, secondPivot));
  prices[safeFirst] = firstExtreme;
  prices[safeSecond] = secondExtreme;

  const interpolateSegment = (fromIdx: number, toIdx: number) => {
    const steps = toIdx - fromIdx;
    if (steps <= 1) return;
    const pStart = prices[fromIdx];
    const pEnd = prices[toIdx];
    for (let k = 1; k < steps; k++) {
      const r = splitMix64Next(state);
      state = r.state;
      const frac = k / steps;
      const linear = pStart + (pEnd - pStart) * frac;
      const envelope = Math.sin(Math.PI * frac);
      const jitter = (r.unit - 0.5) * span * 0.35 * envelope;
      prices[fromIdx + k] = Math.min(bar.high, Math.max(bar.low, linear + jitter));
    }
  };

  interpolateSegment(0, safeFirst);
  interpolateSegment(safeFirst, safeSecond);
  interpolateSegment(safeSecond, tickCount - 1);

  const ticks: TesterSimTick[] = [];
  for (let i = 0; i < tickCount; i++) {
    const isLast = i === tickCount - 1;
    ticks.push(
      mkTick(
        isLast ? 0.98 : i / tickCount,
        prices[i],
        isLast,
        isLast ? bar.bid : undefined,
        isLast ? bar.ask : undefined,
      ),
    );
  }
  return ticks;
}

/** Deterministic synthetic historical OHLCV bar generator used when offline / no history provided. */
export function buildDeterministicTesterBars(config: TesterConfig, maxBars = 400): BarInput[] {
  const tfSec = TF_SECONDS[config.timeframe] ?? 900;
  const fromMs = Date.parse(config.dateFrom) || Date.now() - 30 * 86400 * 1000;
  const toMs = Date.parse(config.dateTo) || Date.now();
  const spanBars = Math.max(60, Math.min(maxBars, Math.floor(Math.max(1, (toMs - fromMs) / 1000) / tfSec)));
  const startSec = Math.floor(fromMs / 1000);
  const spec = getSymbolSpec(config.symbol);

  let seed = hashSeed64(`${config.symbol}:${config.timeframe}:${config.dateFrom}`);
  const nextRand = () => {
    const step = splitMix64Next(seed);
    seed = step.state;
    return step.unit;
  };

  const bars: BarInput[] = [];
  let price = spec.basePrice;
  const stepScale = spec.basePrice * 0.0018;
  const spread = (typeof config.spreadPoints === 'number' ? config.spreadPoints : 12) * spec.point;

  for (let i = 0; i < spanBars; i++) {
    const wave = Math.sin(i * 0.14) * stepScale * 0.9 + Math.cos(i * 0.045) * stepScale * 0.6;
    const noise = (nextRand() - 0.5) * stepScale * 1.4;
    const open = price;
    const close = Math.max(spec.point * 10, open + wave + noise);
    const wickUp = Math.abs(nextRand()) * stepScale * 0.8;
    const wickDn = Math.abs(nextRand()) * stepScale * 0.8;
    const high = Math.max(open, close) + wickUp;
    const low = Math.max(spec.point * 5, Math.min(open, close) - wickDn);
    bars.push({
      time: startSec + i * tfSec,
      open,
      high,
      low,
      close,
      volume: 100 + Math.floor(nextRand() * 450),
      barIndex: i,
      bid: close - spread * 0.5,
      ask: close + spread * 0.5,
      isBarClosed: true,
      isRealtime: false,
    });
    price = close;
  }
  return bars;
}

/** Error function approximation (Abramowitz & Stegun 7.1.26) for Z-score confidence %. */
function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t);
  return sign * (1 - poly * Math.exp(-ax * ax));
}

export interface ComputedTesterStats {
  lrCorrelation: number;
  lrStandardError: number;
  zScore: number;
  zScoreConfidencePct: number;
  sharpeRatio: number;
  sortinoRatio: number;
}

export function computeStrategyStatistics(
  equityCurve: readonly TesterEquityPoint[],
  closedTradeProfits: readonly number[],
  winStreaks: number,
  lossStreaks: number,
): ComputedTesterStats {
  // 1. OLS linear regression on equity curve (x = 0..n-1, y = equity)
  let lrCorrelation = 0;
  let lrStandardError = 0;
  const n = equityCurve.length;
  if (n >= 3) {
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < n; i++) {
      sumX += i;
      sumY += equityCurve[i].equity;
    }
    const meanX = sumX / n;
    const meanY = sumY / n;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      const dx = i - meanX;
      const dy = equityCurve[i].equity - meanY;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    if (sxx > 0 && syy > 0) {
      lrCorrelation = Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
      const slope = sxy / sxx;
      const intercept = meanY - slope * meanX;
      let sse = 0;
      for (let i = 0; i < n; i++) {
        const err = equityCurve[i].equity - (slope * i + intercept);
        sse += err * err;
      }
      lrStandardError = Math.sqrt(Math.max(0, sse) / (n - 2));
    }
  }

  // 2. MT5 Wald-Wolfowitz Z-Score & Confidence %
  let zScore = 0;
  let zScoreConfidencePct = 0;
  let wins = 0;
  let losses = 0;
  for (let i = 0; i < closedTradeProfits.length; i++) {
    if (closedTradeProfits[i] >= 0) wins++;
    else losses++;
  }
  const totalTrades = wins + losses;
  const runs = winStreaks + lossStreaks;
  if (totalTrades >= 2 && wins > 0 && losses > 0 && runs > 0) {
    const p = 2 * wins * losses;
    if (p > totalTrades) {
      const denom = Math.sqrt((p * (p - totalTrades)) / (totalTrades - 1));
      if (denom > 0) {
        zScore = (totalTrades * (runs - 0.5) - p) / denom;
        zScoreConfidencePct = Math.max(0, Math.min(99.99, erfApprox(Math.abs(zScore) / Math.SQRT2) * 100));
      }
    }
  }

  // 3. Sharpe & Sortino ratios over bar-to-bar equity returns
  const returns: number[] = [];
  for (let i = 1; i < n; i++) {
    const prev = equityCurve[i - 1].equity;
    if (prev > 0) returns.push((equityCurve[i].equity - prev) / prev);
  }
  const meanRet = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
  const varRet = returns.length > 1
    ? returns.reduce((a, r) => a + (r - meanRet) * (r - meanRet), 0) / (returns.length - 1)
    : 0;
  const sharpeRatio = varRet > 0 ? (meanRet / Math.sqrt(varRet)) * Math.sqrt(252) : 0;

  const downsideSqSum = returns.reduce((acc, r) => (r < 0 ? acc + r * r : acc), 0);
  const downsideDev = returns.length > 0 ? Math.sqrt(downsideSqSum / returns.length) : 0;
  const sortinoRatio = downsideDev > 0
    ? (meanRet / downsideDev) * Math.sqrt(252)
    : meanRet > 0
      ? 99.99
      : 0;

  return {
    lrCorrelation,
    lrStandardError,
    zScore,
    zScoreConfidencePct,
    sharpeRatio,
    sortinoRatio,
  };
}

/** Converts a `TesterReplayFrame` into a compact TypedArray `VisualFrameDelta` for `VisualReplayController`. */
export function toVisualFrameDelta(frame: TesterReplayFrame, currency = 'USD'): VisualFrameDelta {
  const barSec = frame.bar.time > 1_000_000_000_000 ? Math.floor(frame.bar.time / 1000) : frame.bar.time;
  const bars = new Float64Array([
    barSec,
    frame.bar.open,
    frame.bar.high,
    frame.bar.low,
    frame.bar.close,
    frame.bar.volume ?? 0,
  ]);

  const marginLevel = frame.margin > 0 ? (frame.equity / frame.margin) * 100 : 0;

  return {
    seq: frame.seq,
    replayTimeMs: frame.timeMs,
    bid: frame.bid,
    ask: frame.ask,
    bars,
    account: {
      balance: frame.balance,
      equity: frame.equity,
      margin: frame.margin,
      freeMargin: frame.freeMargin,
      marginLevel,
      floatingPnL: frame.floatingPnL,
      currency,
      currencyDigits: 2,
    },
    positions: frame.positions,
    deals: frame.newDeals.length > 0 ? frame.newDeals : undefined,
    orders: frame.newOrders.length > 0 ? frame.newOrders : undefined,
    markers: frame.markers.length > 0 ? frame.markers : undefined,
    connectors: frame.connectors.length > 0 ? frame.connectors : undefined,
    journalEntries: frame.journalEntries.length > 0 ? frame.journalEntries : undefined,
    progress: frame.progress,
    completed: frame.completed,
  };
}

export async function runStrategyBacktest(req: StrategyBacktestInput): Promise<StrategyBacktestResult> {
  const startPerf = performance.now();
  const { config } = req;

  let rx5Bytes = req.rx5Bytes ?? null;
  let rx5Sha256 = config.rx5Sha256 || '';
  let scriptTitle = config.scriptTitle || 'Orrnn Strategy';

  if (!rx5Bytes || rx5Bytes.length === 0) {
    const compiled = compileOrrnnSource(req.source ?? DEFAULT_TESTER_STRATEGY_SOURCE);
    if (!compiled.ok || !compiled.rx5Bytes || !compiled.manifest) {
      const diag = compiled.diagnostics[0];
      throw new Error(diag ? `${diag.code}: ${diag.message}` : 'Failed to compile strategy script');
    }
    rx5Bytes = compiled.rx5Bytes;
    rx5Sha256 = compiled.rx5Sha256 ?? '';
    scriptTitle = compiled.manifest.title;
  }

  const bars = req.bars && req.bars.length > 0 ? req.bars : buildDeterministicTesterBars(config);
  const tfSec = TF_SECONDS[config.timeframe] ?? 900;
  const spec = getSymbolSpec(config.symbol);
  const spreadPrice = (typeof config.spreadPoints === 'number' ? config.spreadPoints : 12) * spec.point;
  const emitReplay = Boolean(config.visualMode || req.collectReplayFrames || req.onReplayFrame);
  const replayFrames: TesterReplayFrame[] | undefined = (config.visualMode || req.collectReplayFrames) ? [] : undefined;

  // Bucket real ticks by bar timestamp if provided
  let realTicksCursor = 0;
  const sortedRealTicks = req.ticks && req.ticks.length > 0
    ? [...req.ticks].sort((a, b) => a.time - b.time)
    : undefined;

  const vm = new OrrnnStrategyVm();
  try {
    if (req.inputs) {
      const overrides: Record<string, number | boolean | string> = {};
      for (const [k, entry] of Object.entries(req.inputs)) {
        overrides[k] = entry.value;
      }
      vm.setInputOverrides(overrides);
    }

    const handle = await vm.loadRx5(rx5Bytes);
    scriptTitle = handle.manifest.title || scriptTitle;

    let balance = Math.max(100, config.initialDeposit || 10_000);
    const initialDeposit = balance;
    let peakBalance = balance;
    let peakEquity = balance;
    let balanceDdMax = 0;
    let balanceDdMaxPct = 0;
    let balanceDdRelAbs = 0;
    let balanceDdRelPct = 0;
    let balanceDdAbs = 0;
    let equityDdMax = 0;
    let equityDdMaxPct = 0;
    let equityDdRelAbs = 0;
    let equityDdRelPct = 0;
    let equityDdAbs = 0;
    let marginLevelMinPct = Number.POSITIVE_INFINITY;

    let nextTicket = 1000;
    let nextPosId = 5000;
    let replaySeq = 0;
    const positions: SimPosition[] = [];
    const pendingQueue: PendingExecution[] = [];
    const deals: TesterDealRecord[] = [];
    const orders: TesterOrderRecord[] = [];
    const equityCurve: TesterEquityPoint[] = [];

    const closedTradeProfits: number[] = [];
    const holdingTimesSec: number[] = [];
    let longTradesTotal = 0;
    let longTradesWon = 0;
    let shortTradesTotal = 0;
    let shortTradesWon = 0;
    let totalCommission = 0;
    let ticksProcessed = 0;

    let frameDeals: VisualReplayDeal[] = [];
    let frameOrders: VisualReplayOrder[] = [];
    let frameMarkers: VisualTradeMarkerDelta[] = [];
    let frameConnectors: VisualConnectorDelta[] = [];
    let frameJournal: VisualReplayJournalInput[] = [];

    const calcUnrealizedPnl = (bid: number, ask: number): number => {
      let pnl = 0;
      for (const p of positions) {
        const exitPx = p.side === 'buy' ? bid : ask;
        const diff = p.side === 'buy' ? exitPx - p.openPrice : p.openPrice - exitPx;
        pnl += diff * p.lots * spec.contractSize;
      }
      return pnl;
    };

    const calcUsedMargin = (mid: number): number => {
      const lev = Math.max(1, config.leverage || 100);
      let m = 0;
      for (const p of positions) {
        m += (p.lots * spec.contractSize * mid) / lev;
      }
      return m;
    };

    const closePosition = (pos: SimPosition, exitPrice: number, exitTimeMs: number, comment: string) => {
      const diff = pos.side === 'buy' ? exitPrice - pos.openPrice : pos.openPrice - exitPrice;
      const comm = spec.commissionPerLot * pos.lots * 0.5;
      const grossPnl = diff * pos.lots * spec.contractSize;
      const netPnl = grossPnl - comm;
      balance += netPnl;
      totalCommission += comm;

      closedTradeProfits.push(netPnl);
      holdingTimesSec.push(Math.max(0, Math.round((exitTimeMs - pos.openTimeMs) / 1000)));
      if (pos.side === 'buy') {
        longTradesTotal++;
        if (netPnl > 0) longTradesWon++;
      } else {
        shortTradesTotal++;
        if (netPnl > 0) shortTradesWon++;
      }

      const orderTicket = ++nextTicket;
      const dealTicket = ++nextTicket;
      const closeType = pos.side === 'buy' ? 'sell' : 'buy';
      orders.push({
        id: `ord-${orderTicket}`,
        ticket: orderTicket,
        timeMs: exitTimeMs,
        symbol: config.symbol,
        type: closeType,
        state: 'filled',
        volume: pos.lots,
        filledVolume: pos.lots,
        price: exitPrice,
        sl: pos.sl,
        tp: pos.tp,
        fillTimeMs: exitTimeMs,
        comment,
      });
      deals.push({
        id: `deal-${dealTicket}`,
        ticket: dealTicket,
        orderTicket,
        positionId: pos.id,
        timeMs: exitTimeMs,
        symbol: config.symbol,
        type: closeType,
        direction: 'out',
        volume: pos.lots,
        price: exitPrice,
        sl: pos.sl,
        tp: pos.tp,
        commission: -comm,
        swap: 0,
        fee: 0,
        profit: netPnl,
        balance,
        comment,
      });

      if (emitReplay) {
        const sideLabel = pos.side === 'buy' ? 'BUY' : 'SELL';
        frameOrders.push({
          ticket: orderTicket,
          openTime: exitTimeMs,
          closeTime: exitTimeMs,
          symbol: config.symbol,
          type: closeType,
          volumeRequested: pos.lots,
          volumeFilled: pos.lots,
          price: exitPrice,
          sl: pos.sl,
          tp: pos.tp,
          state: 'filled',
          comment,
          digits: spec.digits,
        });
        frameDeals.push({
          ticket: dealTicket,
          orderTicket,
          positionId: pos.id,
          time: exitTimeMs,
          symbol: config.symbol,
          type: closeType,
          direction: 'out',
          volume: pos.lots,
          price: exitPrice,
          sl: pos.sl,
          tp: pos.tp,
          commission: -comm,
          swap: 0,
          fee: 0,
          profit: netPnl,
          comment,
          digits: spec.digits,
        });
        frameMarkers.push({
          id: `mk-out-${dealTicket}`,
          time: exitTimeMs,
          side: sideLabel,
          lifecycle: 'close',
          price: exitPrice,
          ticket: pos.id,
          text: `${comment} (${netPnl >= 0 ? '+' : ''}${netPnl.toFixed(2)})`,
        });
        frameConnectors.push({
          id: `conn-${pos.id}-${dealTicket}`,
          ticket: pos.id,
          symbol: config.symbol,
          side: sideLabel,
          entryTime: pos.openTimeMs,
          entryPrice: pos.openPrice,
          exitTime: exitTimeMs,
          exitPrice,
          profit: netPnl,
        });
        frameJournal.push({
          time: exitTimeMs,
          level: 'trade',
          source: 'Simulator',
          message: `Closed #${pos.id} ${sideLabel} ${pos.lots.toFixed(2)} ${config.symbol} @ ${exitPrice.toFixed(spec.digits)} (${comment}) PnL ${netPnl.toFixed(2)}`,
        });
      }
    };

    const openPosition = (
      side: 'buy' | 'sell',
      lots: number,
      fillPrice: number,
      sl: number,
      tp: number,
      timeMs: number,
      comment: string,
    ) => {
      const safeLots = Math.max(0.01, Math.min(100, Number.isFinite(lots) && lots > 0 ? lots : 0.1));
      const comm = spec.commissionPerLot * safeLots * 0.5;
      balance -= comm;
      totalCommission += comm;

      if (config.marginMode === 'netting') {
        for (let i = positions.length - 1; i >= 0; i--) {
          if (positions[i].side !== side) {
            const existing = positions.splice(i, 1)[0];
            closePosition(existing, fillPrice, timeMs, 'Netting Close');
          }
        }
      }

      const posId = ++nextPosId;
      const orderTicket = ++nextTicket;
      const dealTicket = ++nextTicket;
      const safeSl = Number.isFinite(sl) ? sl : 0;
      const safeTp = Number.isFinite(tp) ? tp : 0;
      positions.push({
        id: posId,
        side,
        lots: safeLots,
        openPrice: fillPrice,
        openTimeMs: timeMs,
        sl: safeSl,
        tp: safeTp,
        comment,
      });
      orders.push({
        id: `ord-${orderTicket}`,
        ticket: orderTicket,
        timeMs,
        symbol: config.symbol,
        type: side,
        state: 'filled',
        volume: safeLots,
        filledVolume: safeLots,
        price: fillPrice,
        sl: safeSl,
        tp: safeTp,
        fillTimeMs: timeMs,
        comment,
      });
      deals.push({
        id: `deal-${dealTicket}`,
        ticket: dealTicket,
        orderTicket,
        positionId: posId,
        timeMs,
        symbol: config.symbol,
        type: side,
        direction: 'in',
        volume: safeLots,
        price: fillPrice,
        sl: safeSl,
        tp: safeTp,
        commission: -comm,
        swap: 0,
        fee: 0,
        profit: 0,
        balance,
        comment,
      });

      if (emitReplay) {
        const sideLabel = side === 'buy' ? 'BUY' : 'SELL';
        frameOrders.push({
          ticket: orderTicket,
          openTime: timeMs,
          closeTime: timeMs,
          symbol: config.symbol,
          type: side,
          volumeRequested: safeLots,
          volumeFilled: safeLots,
          price: fillPrice,
          sl: safeSl,
          tp: safeTp,
          state: 'filled',
          comment,
          digits: spec.digits,
        });
        frameDeals.push({
          ticket: dealTicket,
          orderTicket,
          positionId: posId,
          time: timeMs,
          symbol: config.symbol,
          type: side,
          direction: 'in',
          volume: safeLots,
          price: fillPrice,
          sl: safeSl,
          tp: safeTp,
          commission: -comm,
          swap: 0,
          fee: 0,
          profit: 0,
          comment,
          digits: spec.digits,
        });
        frameMarkers.push({
          id: `mk-in-${dealTicket}`,
          time: timeMs,
          side: sideLabel,
          lifecycle: 'open',
          price: fillPrice,
          ticket: posId,
          text: `${sideLabel} ${safeLots.toFixed(2)}`,
        });
        frameJournal.push({
          time: timeMs,
          level: 'trade',
          source: 'Simulator',
          message: `Opened #${posId} ${sideLabel} ${safeLots.toFixed(2)} ${config.symbol} @ ${fillPrice.toFixed(spec.digits)} (${comment})`,
        });
      }
    };

    const drainQueuedAtPrice = (bidPx: number, askPx: number, execTimeMs: number) => {
      while (pendingQueue.length > 0) {
        const queued = pendingQueue.shift()!;
        const intent = queued.intent;
        if (intent.action === 'close_all' || intent.action === 'close') {
          while (positions.length > 0) {
            const p = positions.pop()!;
            const px = p.side === 'buy' ? bidPx : askPx;
            closePosition(p, px, execTimeMs, intent.comment || 'Strategy Exit');
          }
        } else if (intent.action === 'buy') {
          openPosition('buy', intent.volume ?? 0.1, askPx, intent.sl ?? 0, intent.tp ?? 0, execTimeMs, intent.comment || 'Buy');
        } else if (intent.action === 'sell') {
          openPosition('sell', intent.volume ?? 0.1, bidPx, intent.sl ?? 0, intent.tp ?? 0, execTimeMs, intent.comment || 'Sell');
        } else if (intent.action === 'modify') {
          for (const p of positions) {
            if (intent.sl !== undefined) p.sl = intent.sl;
            if (intent.tp !== undefined) p.tp = intent.tp;
          }
        }
      }
    };

    for (let i = 0; i < bars.length; i++) {
      if (req.isCancelled?.()) {
        break;
      }
      const bar = bars[i];
      const barTimeMs = bar.time * 1000;
      const nextBarSec = i + 1 < bars.length ? bars[i + 1].time : bar.time + tfSec;

      let barRealTicks: TickInput[] | undefined;
      if (sortedRealTicks && config.modelingMode === 'every_tick_real') {
        barRealTicks = [];
        while (realTicksCursor < sortedRealTicks.length) {
          const rt = sortedRealTicks[realTicksCursor];
          const rtSec = rt.time > 1_000_000_000_000 ? rt.time / 1000 : rt.time;
          if (rtSec < bar.time) {
            realTicksCursor++;
            continue;
          }
          if (rtSec >= nextBarSec) break;
          barRealTicks.push(rt);
          realTicksCursor++;
        }
      }

      const tickPath = buildBarTickPath(
        bar,
        tfSec,
        config.modelingMode,
        spreadPrice,
        `${config.symbol}:${config.timeframe}`,
        barRealTicks,
      );

      let runningHigh = bar.open;
      let runningLow = bar.open;

      for (let tIdx = 0; tIdx < tickPath.length; tIdx++) {
        const tick = tickPath[tIdx];
        const tickMid = tick.price;
        const tickBid = tick.bid;
        const tickAsk = tick.ask;
        runningHigh = Math.max(runningHigh, tickMid);
        runningLow = Math.min(runningLow, tickMid);

        // 1. Zero-lookahead execution of previously queued intents on tick/bar open
        drainQueuedAtPrice(tickBid, tickAsk, tick.timeMs);

        // 2. Intra-bar SL / TP check
        for (let pIdx = positions.length - 1; pIdx >= 0; pIdx--) {
          const p = positions[pIdx];
          if (config.modelingMode === 'open_prices') {
            const hitSl = p.sl > 0 && (p.side === 'buy' ? bar.low <= p.sl : bar.high >= p.sl);
            const hitTp = p.tp > 0 && (p.side === 'buy' ? bar.high >= p.tp : bar.low <= p.tp);
            if (hitSl && hitTp) {
              const slWins = config.ohlcPolicy !== 'best_case_tp_wins';
              positions.splice(pIdx, 1);
              closePosition(p, slWins ? p.sl : p.tp, tick.timeMs, slWins ? 'Stop Loss' : 'Take Profit');
            } else if (hitSl) {
              positions.splice(pIdx, 1);
              closePosition(p, p.sl, tick.timeMs, 'Stop Loss');
            } else if (hitTp) {
              positions.splice(pIdx, 1);
              closePosition(p, p.tp, tick.timeMs, 'Take Profit');
            }
          } else {
            const hitSl = p.sl > 0 && (p.side === 'buy' ? tickMid <= p.sl : tickMid >= p.sl);
            const hitTp = p.tp > 0 && (p.side === 'buy' ? tickMid >= p.tp : tickMid <= p.tp);
            if (hitSl && hitTp) {
              const slWins = config.ohlcPolicy !== 'best_case_tp_wins';
              positions.splice(pIdx, 1);
              closePosition(p, slWins ? p.sl : p.tp, tick.timeMs, slWins ? 'Stop Loss' : 'Take Profit');
            } else if (hitSl) {
              positions.splice(pIdx, 1);
              closePosition(p, p.sl, tick.timeMs, 'Stop Loss');
            } else if (hitTp) {
              positions.splice(pIdx, 1);
              closePosition(p, p.tp, tick.timeMs, 'Take Profit');
            }
          }
        }

        // 3. Update account & position state visible to OrrnnScript account.* / position.*
        const openPnl = calcUnrealizedPnl(tickBid, tickAsk);
        const equity = balance + openPnl;
        const usedMargin = calcUsedMargin(tickMid);
        const freeMargin = equity - usedMargin;
        let netPosSize = 0;
        let weightedEntry = 0;
        let absLots = 0;
        for (const p of positions) {
          netPosSize += p.side === 'buy' ? p.lots : -p.lots;
          weightedEntry += p.openPrice * p.lots;
          absLots += p.lots;
        }
        vm.setAccountState({
          balance,
          equity,
          freeMargin,
          margin: usedMargin,
          positionSize: netPosSize,
          positionAvgPrice: absLots > 0 ? weightedEntry / absLots : 0,
          positionPnl: openPnl,
          positionCount: positions.length,
        });

        // 4. Step OBC1 bytecode VM for this tick (full bar OHLC on final tick)
        const stepInput: BarInput = tick.isBarClosed
          ? {
              ...bar,
              barIndex: i,
              bid: tickBid,
              ask: tickAsk,
              isBarClosed: true,
              isRealtime: false,
            }
          : {
              time: bar.time,
              open: bar.open,
              high: runningHigh,
              low: runningLow,
              close: tickMid,
              volume: bar.volume,
              barIndex: i,
              bid: tickBid,
              ask: tickAsk,
              isBarClosed: false,
              isRealtime: true,
            };

        const stepRes = vm.stepBar(stepInput);
        if (!stepRes.ok) {
          throw new Error(stepRes.error ? `${stepRes.error.code}: ${stepRes.error.message}` : `Strategy VM error at bar ${i}`);
        }

        for (const intent of vm.drainOrderIntents()) {
          pendingQueue.push({ intent, queuedAtTimeMs: tick.timeMs });
        }
        ticksProcessed++;
      }

      // Close out remaining equity/drawdown state on bar close
      const closeBid = bar.bid ?? (bar.close - spreadPrice * 0.5);
      const closeAsk = bar.ask ?? (bar.close + spreadPrice * 0.5);
      if (i === bars.length - 1 && positions.length > 0) {
        while (positions.length > 0) {
          const p = positions.pop()!;
          closePosition(p, p.side === 'buy' ? closeBid : closeAsk, barTimeMs, 'End of Test');
        }
      }
      const openPnl = calcUnrealizedPnl(closeBid, closeAsk);
      const equity = balance + openPnl;
      const usedMargin = calcUsedMargin(bar.close);
      const freeMargin = equity - usedMargin;

      if (balance > peakBalance) peakBalance = balance;
      if (equity > peakEquity) peakEquity = equity;

      const balDd = peakBalance - balance;
      const balDdPct = peakBalance > 0 ? (balDd / peakBalance) * 100 : 0;
      if (balDd > balanceDdMax) {
        balanceDdMax = balDd;
        balanceDdMaxPct = balDdPct;
      }
      if (balDdPct > balanceDdRelPct) {
        balanceDdRelPct = balDdPct;
        balanceDdRelAbs = balDd;
      }
      balanceDdAbs = Math.max(balanceDdAbs, initialDeposit - balance);

      const eqDd = peakEquity - equity;
      const eqDdPct = peakEquity > 0 ? (eqDd / peakEquity) * 100 : 0;
      if (eqDd > equityDdMax) {
        equityDdMax = eqDd;
        equityDdMaxPct = eqDdPct;
      }
      if (eqDdPct > equityDdRelPct) {
        equityDdRelPct = eqDdPct;
        equityDdRelAbs = eqDd;
      }
      equityDdAbs = Math.max(equityDdAbs, initialDeposit - equity);

      if (usedMargin > 0) {
        marginLevelMinPct = Math.min(marginLevelMinPct, (equity / usedMargin) * 100);
      }

      equityCurve.push({
        timeMs: barTimeMs,
        barIndex: i,
        balance,
        equity,
        drawdownAbs: eqDd,
        drawdownPct: eqDdPct,
      });

      if (emitReplay) {
        const outputs = vm.getOutputs();
        const indicators: TesterReplayIndicatorPoint[] = [];
        for (const plot of outputs.plots) {
          const pts = plot.points;
          if (pts.length > 0 && pts[pts.length - 1].time === bar.time) {
            indicators.push({
              id: plot.id,
              title: plot.title,
              value: pts[pts.length - 1].value,
              color: plot.color,
            });
          }
        }
        const replayPositions: VisualReplayPosition[] = positions.map((p) => {
          const curPx = p.side === 'buy' ? closeBid : closeAsk;
          const diff = p.side === 'buy' ? curPx - p.openPrice : p.openPrice - curPx;
          return {
            ticket: p.id,
            symbol: config.symbol,
            side: p.side === 'buy' ? 'BUY' : 'SELL',
            volume: p.lots,
            openTime: p.openTimeMs,
            openPrice: p.openPrice,
            currentPrice: curPx,
            sl: p.sl,
            tp: p.tp,
            swap: 0,
            commission: -(spec.commissionPerLot * p.lots * 0.5),
            profit: diff * p.lots * spec.contractSize,
            comment: p.comment,
            digits: spec.digits,
          };
        });
        const frame: TesterReplayFrame = {
          seq: ++replaySeq,
          barIndex: i,
          timeMs: barTimeMs,
          bar: { ...bar, barIndex: i },
          bid: closeBid,
          ask: closeAsk,
          balance,
          equity,
          margin: usedMargin,
          freeMargin,
          floatingPnL: openPnl,
          drawdownPct: eqDdPct,
          positions: replayPositions,
          newDeals: frameDeals,
          newOrders: frameOrders,
          markers: frameMarkers,
          connectors: frameConnectors,
          indicators,
          journalEntries: frameJournal,
          progress: bars.length > 0 ? (i + 1) / bars.length : 1,
          completed: i === bars.length - 1,
        };
        frameDeals = [];
        frameOrders = [];
        frameMarkers = [];
        frameConnectors = [];
        frameJournal = [];
        replayFrames?.push(frame);
        req.onReplayFrame?.(frame);
      }

      if (req.onProgress && (i % 25 === 0 || i === bars.length - 1)) {
        req.onProgress({
          completedBars: i + 1,
          totalBars: bars.length,
          ticksProcessed,
          phaseLabel: i === bars.length - 1 ? 'Finalizing report' : 'Simulating bars',
        });
      }
    }

    // Close any open positions at final bar close if loop exited early (e.g. cancelled)
    if (bars.length > 0 && positions.length > 0) {
      const lastBar = bars[bars.length - 1];
      const lastTimeMs = lastBar.time * 1000;
      const lastBid = lastBar.bid ?? (lastBar.close - spreadPrice * 0.5);
      const lastAsk = lastBar.ask ?? (lastBar.close + spreadPrice * 0.5);
      while (positions.length > 0) {
        const p = positions.pop()!;
        closePosition(p, p.side === 'buy' ? lastBid : lastAsk, lastTimeMs, 'End of Test');
      }
    }

    // Aggregate MT5-grade statistics
    const totalNetProfit = balance - initialDeposit;
    let grossProfit = 0;
    let grossLoss = 0;
    let profitTradesCount = 0;
    let lossTradesCount = 0;
    let largestProfitTrade = 0;
    let largestLossTrade = 0;
    let curWinCount = 0;
    let curWinAmt = 0;
    let curLossCount = 0;
    let curLossAmt = 0;
    let maxConsecutiveWinsCount = 0;
    let maxConsecutiveWinsAmount = 0;
    let maxConsecutiveLossesCount = 0;
    let maxConsecutiveLossesAmount = 0;
    let winStreaks = 0;
    let lossStreaks = 0;

    for (const pnl of closedTradeProfits) {
      if (pnl >= 0) {
        grossProfit += pnl;
        profitTradesCount++;
        if (pnl > largestProfitTrade) largestProfitTrade = pnl;
        if (curWinCount === 0) winStreaks++;
        curWinCount++;
        curWinAmt += pnl;
        curLossCount = 0;
        curLossAmt = 0;
        if (curWinCount > maxConsecutiveWinsCount) maxConsecutiveWinsCount = curWinCount;
        if (curWinAmt > maxConsecutiveWinsAmount) maxConsecutiveWinsAmount = curWinAmt;
      } else {
        grossLoss += pnl;
        lossTradesCount++;
        if (pnl < largestLossTrade) largestLossTrade = pnl;
        if (curLossCount === 0) lossStreaks++;
        curLossCount++;
        curLossAmt += pnl;
        curWinCount = 0;
        curWinAmt = 0;
        if (curLossCount > maxConsecutiveLossesCount) maxConsecutiveLossesCount = curLossCount;
        if (curLossAmt < maxConsecutiveLossesAmount) maxConsecutiveLossesAmount = curLossAmt;
      }
    }

    const totalTrades = closedTradeProfits.length;
    const profitFactor = grossLoss < 0 ? grossProfit / Math.abs(grossLoss) : grossProfit > 0 ? 99.99 : 0;
    const expectedPayoff = totalTrades > 0 ? totalNetProfit / totalTrades : 0;
    const recoveryFactor = equityDdMax > 0 ? totalNetProfit / equityDdMax : totalNetProfit > 0 ? 99.99 : 0;

    const stats = computeStrategyStatistics(equityCurve, closedTradeProfits, winStreaks, lossStreaks);

    const minHold = holdingTimesSec.length > 0 ? Math.min(...holdingTimesSec) : 0;
    const maxHold = holdingTimesSec.length > 0 ? Math.max(...holdingTimesSec) : 0;
    const avgHold = holdingTimesSec.length > 0 ? holdingTimesSec.reduce((a, b) => a + b, 0) / holdingTimesSec.length : 0;

    const elapsedMs = Math.max(1, Math.round(performance.now() - startPerf));

    const report: TesterReport = {
      scriptTitle,
      symbol: config.symbol,
      timeframe: config.timeframe,
      modelingMode: config.modelingMode,
      dateFrom: config.dateFrom,
      dateTo: config.dateTo,
      depositCurrency: config.depositCurrency || 'USD',
      initialDeposit,
      leverage: config.leverage || 100,
      marginMode: config.marginMode,
      ohlcPolicy: config.ohlcPolicy,
      historyQualityPct: 100,
      barsCount: bars.length,
      ticksCount: ticksProcessed,
      symbolsCount: 1,
      totalNetProfit,
      grossProfit,
      grossLoss,
      balanceDrawdownAbs: balanceDdAbs,
      balanceDrawdownMax: balanceDdMax,
      balanceDrawdownMaxPct: balanceDdMaxPct,
      balanceDrawdownRelPct: balanceDdRelPct,
      balanceDrawdownRelAbs: balanceDdRelAbs,
      equityDrawdownAbs: equityDdAbs,
      equityDrawdownMax: equityDdMax,
      equityDrawdownMaxPct: equityDdMaxPct,
      equityDrawdownRelPct: equityDdRelPct,
      equityDrawdownRelAbs: equityDdRelAbs,
      profitFactor,
      expectedPayoff,
      recoveryFactor,
      sharpeRatio: stats.sharpeRatio,
      sortinoRatio: stats.sortinoRatio,
      ahpr: totalTrades > 0 ? 1 + totalNetProfit / (initialDeposit * totalTrades) : 1,
      ghpr: totalTrades > 0 && balance > 0 ? Math.pow(balance / initialDeposit, 1 / totalTrades) : 1,
      lrCorrelation: stats.lrCorrelation,
      lrStandardError: stats.lrStandardError,
      zScore: stats.zScore,
      zScoreConfidencePct: stats.zScoreConfidencePct,
      marginLevelMinPct: Number.isFinite(marginLevelMinPct) ? marginLevelMinPct : 0,
      totalTrades,
      totalDeals: deals.length,
      totalOrders: orders.length,
      shortTradesTotal,
      shortTradesWon,
      longTradesTotal,
      longTradesWon,
      profitTradesCount,
      lossTradesCount,
      largestProfitTrade,
      largestLossTrade,
      averageProfitTrade: profitTradesCount > 0 ? grossProfit / profitTradesCount : 0,
      averageLossTrade: lossTradesCount > 0 ? grossLoss / lossTradesCount : 0,
      maxConsecutiveWinsCount,
      maxConsecutiveWinsAmount,
      maxConsecutiveLossesCount,
      maxConsecutiveLossesAmount,
      avgConsecutiveWins: winStreaks > 0 ? profitTradesCount / winStreaks : 0,
      avgConsecutiveLosses: lossStreaks > 0 ? lossTradesCount / lossStreaks : 0,
      minHoldingTimeSec: minHold,
      maxHoldingTimeSec: maxHold,
      avgHoldingTimeSec: avgHold,
      totalCommission: -totalCommission,
      totalSwap: 0,
      totalFee: 0,
      stopsLevelPoints: 0,
      freezeLevelPoints: 0,
      freezeLevelLiveParityWarning: false,
      elapsedMs,
    };

    return {
      report,
      equityCurve,
      deals,
      orders,
      replayFrames,
      rx5Bytes,
      rx5Sha256,
      scriptTitle,
    };
  } finally {
    vm.dispose();
  }
}
