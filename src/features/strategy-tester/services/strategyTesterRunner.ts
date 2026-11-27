/* Copyright (c) 2026 Orrnn */

import { compileOrrnnSource } from '../../orrnn-editor/orrnnCompilerCore';
import { OrrnnStrategyVm } from '../../orrnn-editor/orrnnVmCore';
import type {
  BarInput,
  HistoryDealSnapshot,
  HistoryOrderSnapshot,
  OrderExecutionStatus,
  OrderIntentOutput,
  PendingOrderSnapshot,
  PendingOrderType,
  PositionSnapshot,
  SymbolInfoInput,
  TickInput,
  TradeEventInput,
} from '../../orrnn-editor/orrnnTypes';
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
  symbol: string;
  side: 'buy' | 'sell';
  lots: number;
  openPrice: number;
  openTimeMs: number;
  sl: number;
  tp: number;
  magic: number;
  swap: number;
  commission: number;
  comment: string;
}

interface SimPendingOrder {
  ticket: number;
  symbol: string;
  type: PendingOrderType;
  volume: number;
  price: number;
  stopLimitPrice?: number;
  sl: number;
  tp: number;
  magic: number;
  comment: string;
  setupTime: number;
  expiration: number;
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
  symbolInfo?: SymbolInfoInput;
  secondarySeries?: ReadonlyArray<{ symbol: string; timeframe: string; bars: readonly BarInput[] }>;
  secondaryTicks?: ReadonlyArray<{ symbol: string; tick: TickInput }>;
  timerIntervalSec?: number;
  accountMode?: 'netting' | 'hedging';
  isDemo?: boolean;
  botId?: string;
  botMagic?: number;
  tradeAllowed?: boolean;
  algoAllowed?: boolean;
  initialPositions?: readonly PositionSnapshot[];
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

    const handle = await vm.loadRx5(rx5Bytes, undefined, { allowServerOnly: false });
    scriptTitle = handle.manifest.title || scriptTitle;

    const botId = req.botId ?? `tester:${handle.id || config.symbol}`;
    const botMagic = req.botMagic;
    const defaultBotMagic = botMagic ?? 0;
    const tradeAllowed = req.tradeAllowed ?? true;
    const algoAllowed = req.algoAllowed ?? true;
    vm.setBotIdentity({ botId, botMagic: defaultBotMagic });

    const accountMode: 'netting' | 'hedging' = req.accountMode ?? config.marginMode ?? 'hedging';
    const isDemo = req.isDemo ?? true;
    const depositCurrency = config.depositCurrency || 'USD';
    const leverage = Math.max(1, config.leverage || 100);
    const rawSymUpper = config.symbol.toUpperCase();
    const inferredBase = rawSymUpper.length >= 6 ? rawSymUpper.slice(0, 3) : rawSymUpper;
    const inferredQuote = rawSymUpper.length >= 6 ? rawSymUpper.slice(3, 6) : depositCurrency;

    vm.setSymbolInfo({
      symbol: config.symbol,
      baseCurrency: inferredBase,
      quoteCurrency: inferredQuote,
      tickSize: spec.point,
      contractSize: spec.contractSize,
      digits: spec.digits,
      minLot: 0.01,
      maxLot: 100,
      lotStep: 0.01,
      spread: spreadPrice,
      ...req.symbolInfo,
    });
    vm.setTimeframe(config.timeframe);

    const loadedSymbols = new Set<string>([rawSymUpper]);
    if (req.secondarySeries) {
      for (const sec of req.secondarySeries) {
        vm.setSecondarySeries(sec.symbol, sec.timeframe, sec.bars);
        if (sec.symbol.trim()) {
          loadedSymbols.add(sec.symbol.trim().toUpperCase());
        }
      }
    }
    if (req.secondaryTicks) {
      for (const st of req.secondaryTicks) {
        vm.setSecondaryTick(st.symbol, st.tick);
        if (st.symbol.trim()) {
          loadedSymbols.add(st.symbol.trim().toUpperCase());
        }
      }
    }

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
    const positions: SimPosition[] = (req.initialPositions ?? []).map((p) => {
      const parsedId = Number(p.ticket);
      const id = Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : ++nextPosId;
      if (id > nextPosId) nextPosId = id;
      return {
        id,
        symbol: p.symbol,
        side: p.side,
        lots: p.volume,
        openPrice: p.openPrice,
        openTimeMs: (p.openTime ?? 0) * 1000,
        sl: p.sl ?? 0,
        tp: p.tp ?? 0,
        magic: p.magic ?? 0,
        swap: p.swap ?? 0,
        commission: p.commission ?? 0,
        comment: p.comment ?? '',
      };
    });
    const pendingOrders: SimPendingOrder[] = [];
    const pendingQueue: PendingExecution[] = [];
    const deals: TesterDealRecord[] = [];
    const orders: TesterOrderRecord[] = [];
    const historyOrders: HistoryOrderSnapshot[] = [];
    const historyDeals: HistoryDealSnapshot[] = [];
    const equityCurve: TesterEquityPoint[] = [];
    let snapshotVersion = 0;
    let lastSnapshotTimeMs = bars[0]?.time ? bars[0].time * 1000 : Date.now();

    let markBid = bars[0]?.open ?? spec.basePrice;
    let markAsk = markBid + spreadPrice;
    let markMid = (markBid + markAsk) * 0.5;
    const timerIntervalSec = Math.max(1, req.timerIntervalSec ?? tfSec);
    let lastTimerSec: number | null = null;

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
      let m = 0;
      for (const p of positions) {
        m += (p.lots * spec.contractSize * mid) / leverage;
      }
      return m;
    };

    const pushHistoryOrder = (entry: HistoryOrderSnapshot) => {
      historyOrders.push(entry);
      if (historyOrders.length > 10_000) historyOrders.shift();
    };

    const pushHistoryDeal = (entry: HistoryDealSnapshot) => {
      historyDeals.push(entry);
      if (historyDeals.length > 10_000) historyDeals.shift();
    };

    const recordIntentRes = (
      intent: OrderIntentOutput,
      status: OrderExecutionStatus,
      timeMs: number,
      extra?: {
        ticket?: string | number;
        dealTicket?: string | number;
        filledVol?: number;
        remVol?: number;
        price?: number;
        code?: string;
        reason?: string;
      },
    ) => {
      if (!intent.intentId) return;
      vm.recordExecutionResult({
        intentId: intent.intentId,
        status,
        ticket: extra?.ticket,
        dealTicket: extra?.dealTicket,
        filledVolume: extra?.filledVol,
        remainingVolume: extra?.remVol,
        price: extra?.price,
        rejectCode: extra?.code,
        rejectReason: extra?.reason,
        updatedTimeMs: timeMs,
      });
    };

    const matchTicket = (numericTicket: number, intent: OrderIntentOutput): boolean => {
      const targetStr = intent.ticketId?.trim() || (intent.ticket !== undefined ? String(intent.ticket) : '');
      return targetStr !== '' && String(numericTicket) === targetStr;
    };

    const isOwnedByBot = (magicNum: number): boolean => {
      if (botMagic === undefined) return true;
      return magicNum === botMagic;
    };

    const syncVmAccountState = (bid: number, ask: number, mid: number) => {
      snapshotVersion += 1;
      const openPnl = calcUnrealizedPnl(bid, ask);
      const equity = balance + openPnl;
      const usedMargin = calcUsedMargin(mid);
      const freeMargin = equity - usedMargin;
      let netPosSize = 0;
      let weightedEntry = 0;
      let absLots = 0;
      const posSnapshots: PositionSnapshot[] = new Array(positions.length);
      for (let i = 0; i < positions.length; i++) {
        const p = positions[i];
        netPosSize += p.side === 'buy' ? p.lots : -p.lots;
        weightedEntry += p.openPrice * p.lots;
        absLots += p.lots;
        const curPx = p.side === 'buy' ? bid : ask;
        const diff = p.side === 'buy' ? curPx - p.openPrice : p.openPrice - curPx;
        posSnapshots[i] = {
          ticket: p.id,
          symbol: p.symbol,
          side: p.side,
          volume: p.lots,
          openPrice: p.openPrice,
          currentPrice: curPx,
          sl: p.sl,
          tp: p.tp,
          profit: diff * p.lots * spec.contractSize,
          swap: p.swap,
          commission: p.commission,
          magic: p.magic,
          comment: p.comment,
          openTime: Math.floor(p.openTimeMs / 1000),
          botId,
        };
      }
      const ordSnapshots: PendingOrderSnapshot[] = new Array(pendingOrders.length);
      for (let i = 0; i < pendingOrders.length; i++) {
        const o = pendingOrders[i];
        ordSnapshots[i] = { ...o, botId };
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
        positions: posSnapshots,
        orders: ordSnapshots,
        historyOrders,
        historyDeals,
        currency: depositCurrency,
        leverage,
        marginLevel: usedMargin > 0 ? (equity / usedMargin) * 100 : 0,
        accountMode,
        isDemo,
        botId,
        botMagic: defaultBotMagic,
        snapshotVersion,
        snapshotTimeMs: lastSnapshotTimeMs,
        tradeAllowed,
        algoAllowed,
      });
    };

    const emitTradeEvent = (evt: TradeEventInput, timeMs: number) => {
      lastSnapshotTimeMs = timeMs;
      syncVmAccountState(markBid, markAsk, markMid);
      const tRes = vm.stepTrade(evt);
      if (!tRes.ok) {
        throw new Error(tRes.error ? `${tRes.error.code}: ${tRes.error.message}` : 'Strategy trade handler error');
      }
      for (const nextIntent of vm.drainOrderIntents()) {
        pendingQueue.push({ intent: nextIntent, queuedAtTimeMs: timeMs });
      }
    };

    const closePosition = (
      pos: SimPosition,
      exitPrice: number,
      exitTimeMs: number,
      comment: string,
      requestedVol?: number,
      intent?: OrderIntentOutput,
    ): { closedLots: number; orderRem: number; orderTicket: number; dealTicket: number } => {
      const volToClose =
        requestedVol !== undefined && Number.isFinite(requestedVol) && requestedVol > 0
          ? Math.min(pos.lots, requestedVol)
          : pos.lots;
      const isPartial = volToClose < pos.lots - 1e-9;
      if (isPartial) {
        pos.lots = Number((pos.lots - volToClose).toFixed(8));
      }
      const orderRem = requestedVol !== undefined ? Math.max(0, requestedVol - volToClose) : 0;

      const diff = pos.side === 'buy' ? exitPrice - pos.openPrice : pos.openPrice - exitPrice;
      const comm = spec.commissionPerLot * volToClose * 0.5;
      const grossPnl = diff * volToClose * spec.contractSize;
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
        symbol: pos.symbol,
        type: closeType,
        state: 'filled',
        volume: volToClose,
        filledVolume: volToClose,
        price: exitPrice,
        sl: pos.sl,
        tp: pos.tp,
        fillTimeMs: exitTimeMs,
        comment,
      });
      pushHistoryOrder({
        ticket: orderTicket,
        ...(intent?.intentId ? { clientOrderId: intent.intentId } : {}),
        symbol: pos.symbol,
        status: 'filled',
        filledVolume: volToClose,
        remainingVolume: orderRem,
        price: exitPrice,
        magic: pos.magic,
        time: Math.floor(exitTimeMs / 1000),
      });
      deals.push({
        id: `deal-${dealTicket}`,
        ticket: dealTicket,
        orderTicket,
        positionId: pos.id,
        timeMs: exitTimeMs,
        symbol: pos.symbol,
        type: closeType,
        direction: 'out',
        volume: volToClose,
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
      pushHistoryDeal({
        ticket: dealTicket,
        orderTicket: pos.id,
        symbol: pos.symbol,
        side: closeType,
        volume: volToClose,
        price: exitPrice,
        profit: netPnl,
        commission: -comm,
        swap: 0,
        time: Math.floor(exitTimeMs / 1000),
        magic: pos.magic,
        comment,
      });

      if (emitReplay) {
        const sideLabel = pos.side === 'buy' ? 'BUY' : 'SELL';
        frameOrders.push({
          ticket: orderTicket,
          openTime: exitTimeMs,
          closeTime: exitTimeMs,
          symbol: pos.symbol,
          type: closeType,
          volumeRequested: volToClose,
          volumeFilled: volToClose,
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
          symbol: pos.symbol,
          type: closeType,
          direction: 'out',
          volume: volToClose,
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
          symbol: pos.symbol,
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
          message: `Closed #${pos.id} ${sideLabel} ${volToClose.toFixed(2)} ${pos.symbol} @ ${exitPrice.toFixed(spec.digits)} (${comment}) PnL ${netPnl.toFixed(2)}`,
        });
      }

      if (intent) {
        recordIntentRes(intent, 'filled', exitTimeMs, {
          ticket: pos.id,
          dealTicket,
          filledVol: volToClose,
          remVol: orderRem,
          price: exitPrice,
        });
      }

      emitTradeEvent(
        {
          type: 'close',
          ...(intent?.intentId ? { intentId: intent.intentId } : {}),
          dealTicket,
          ticket: pos.id,
          symbol: pos.symbol,
          volume: volToClose,
          price: exitPrice,
          profit: netPnl,
          comment,
        },
        exitTimeMs,
      );

      return { closedLots: volToClose, orderRem, orderTicket, dealTicket };
    };

    const openPosition = (
      side: 'buy' | 'sell',
      lots: number,
      fillPrice: number,
      sl: number,
      tp: number,
      timeMs: number,
      comment: string,
      symbol = config.symbol,
      magic = 0,
      intent?: OrderIntentOutput,
    ) => {
      const safeLots = Math.max(0.01, Math.min(100, Number.isFinite(lots) && lots > 0 ? lots : 0.01));
      const comm = spec.commissionPerLot * safeLots * 0.5;
      balance -= comm;
      totalCommission += comm;

      if (accountMode === 'netting') {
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
        symbol,
        side,
        lots: safeLots,
        openPrice: fillPrice,
        openTimeMs: timeMs,
        sl: safeSl,
        tp: safeTp,
        magic,
        swap: 0,
        commission: -comm,
        comment,
      });
      orders.push({
        id: `ord-${orderTicket}`,
        ticket: orderTicket,
        timeMs,
        symbol,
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
      pushHistoryOrder({
        ticket: orderTicket,
        ...(intent?.intentId ? { clientOrderId: intent.intentId } : {}),
        symbol,
        status: 'filled',
        filledVolume: safeLots,
        remainingVolume: 0,
        price: fillPrice,
        magic,
        time: Math.floor(timeMs / 1000),
      });
      deals.push({
        id: `deal-${dealTicket}`,
        ticket: dealTicket,
        orderTicket,
        positionId: posId,
        timeMs,
        symbol,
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
      pushHistoryDeal({
        ticket: dealTicket,
        orderTicket: posId,
        symbol,
        side,
        volume: safeLots,
        price: fillPrice,
        profit: 0,
        commission: -comm,
        swap: 0,
        time: Math.floor(timeMs / 1000),
        magic,
        comment,
      });

      if (emitReplay) {
        const sideLabel = side === 'buy' ? 'BUY' : 'SELL';
        frameOrders.push({
          ticket: orderTicket,
          openTime: timeMs,
          closeTime: timeMs,
          symbol,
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
          symbol,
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
          message: `Opened #${posId} ${sideLabel} ${safeLots.toFixed(2)} ${symbol} @ ${fillPrice.toFixed(spec.digits)} (${comment})`,
        });
      }

      if (intent) {
        recordIntentRes(intent, 'filled', timeMs, {
          ticket: posId,
          dealTicket,
          filledVol: safeLots,
          remVol: 0,
          price: fillPrice,
        });
      }

      emitTradeEvent(
        {
          type: 'fill',
          ...(intent?.intentId ? { intentId: intent.intentId } : {}),
          dealTicket,
          ticket: posId,
          symbol,
          volume: safeLots,
          price: fillPrice,
          profit: 0,
          comment,
        },
        timeMs,
      );
    };

    const placePendingOrder = (
      orderType: PendingOrderType,
      intent: OrderIntentOutput,
      bidPx: number,
      askPx: number,
      execTimeMs: number,
    ) => {
      const ticket = ++nextTicket;
      const sym = intent.symbol || config.symbol;
      const vol = Math.max(0.01, Math.min(100, intent.volume!));
      const price = intent.price ?? (orderType.startsWith('buy') ? askPx : bidPx);
      const sl = Number.isFinite(intent.sl) ? intent.sl! : 0;
      const tp = Number.isFinite(intent.tp) ? intent.tp! : 0;
      const magic = Math.trunc(intent.magic ?? defaultBotMagic);
      const expiration = Math.trunc(intent.expiration ?? 0);
      const comment = intent.comment || orderType;
      const setupTime = Math.floor(execTimeMs / 1000);
      pendingOrders.push({
        ticket,
        symbol: sym,
        type: orderType,
        volume: vol,
        price,
        stopLimitPrice: intent.stopLimitPrice,
        sl,
        tp,
        magic,
        comment,
        setupTime,
        expiration,
      });
      orders.push({
        id: `ord-${ticket}`,
        ticket,
        timeMs: execTimeMs,
        symbol: sym,
        type: orderType,
        state: 'placed',
        volume: vol,
        filledVolume: 0,
        price,
        sl,
        tp,
        comment,
      });
      pushHistoryOrder({
        ticket,
        ...(intent.intentId ? { clientOrderId: intent.intentId } : {}),
        symbol: sym,
        status: 'accepted',
        filledVolume: 0,
        remainingVolume: vol,
        price,
        magic,
        time: setupTime,
      });
      if (emitReplay) {
        frameOrders.push({
          ticket,
          openTime: execTimeMs,
          symbol: sym,
          type: orderType,
          volumeRequested: vol,
          volumeFilled: 0,
          price,
          sl,
          tp,
          state: 'placed',
          comment,
          digits: spec.digits,
        });
      }
      recordIntentRes(intent, 'accepted', execTimeMs, {
        ticket,
        filledVol: 0,
        remVol: vol,
        price,
      });
    };

    const drainQueuedAtPrice = (bidPx: number, askPx: number, execTimeMs: number) => {
      while (pendingQueue.length > 0) {
        const queued = pendingQueue.shift()!;
        const intent = queued.intent;
        const intentSym = intent.symbol || config.symbol;
        const intentMagic = Math.trunc(intent.magic ?? defaultBotMagic);

        if (!tradeAllowed) {
          recordIntentRes(intent, 'rejected', execTimeMs, {
            code: 'TRADE_DISABLED',
            reason: 'Trading disabled',
          });
          emitTradeEvent(
            {
              type: 'reject',
              ...(intent.intentId ? { intentId: intent.intentId } : {}),
              symbol: intentSym,
              volume: intent.volume ?? 0,
              comment: 'trade_disabled',
            },
            execTimeMs,
          );
          continue;
        }

        const requiresVol =
          intent.action === 'buy'
          || intent.action === 'sell'
          || intent.action === 'buy_limit'
          || intent.action === 'sell_limit'
          || intent.action === 'buy_stop'
          || intent.action === 'sell_stop'
          || intent.action === 'buy_stop_limit'
          || intent.action === 'sell_stop_limit'
          || intent.action === 'close_partial';

        if (requiresVol && (intent.volume === undefined || !Number.isFinite(intent.volume) || intent.volume <= 0)) {
          const rejTicket = ++nextTicket;
          const rejType: TesterOrderRecord['type'] =
            intent.action === 'sell' || intent.action.startsWith('sell') ? 'sell' : 'buy';
          orders.push({
            id: `ord-${rejTicket}`,
            ticket: rejTicket,
            timeMs: execTimeMs,
            symbol: intentSym,
            type: rejType,
            state: 'rejected',
            volume: 0,
            filledVolume: 0,
            price: intent.price ?? 0,
            sl: intent.sl ?? 0,
            tp: intent.tp ?? 0,
            comment: 'INVALID_VOLUME',
          });
          pushHistoryOrder({
            ticket: rejTicket,
            ...(intent.intentId ? { clientOrderId: intent.intentId } : {}),
            symbol: intentSym,
            status: 'rejected',
            filledVolume: 0,
            remainingVolume: 0,
            price: intent.price ?? 0,
            rejectCode: 'INVALID_VOLUME',
            rejectReason: 'Invalid non-positive or NaN volume',
            magic: intentMagic,
            time: Math.floor(execTimeMs / 1000),
          });
          recordIntentRes(intent, 'rejected', execTimeMs, {
            ticket: rejTicket,
            code: 'INVALID_VOLUME',
            reason: 'Invalid non-positive or NaN volume',
          });
          emitTradeEvent(
            {
              type: 'reject',
              ...(intent.intentId ? { intentId: intent.intentId } : {}),
              ticket: rejTicket,
              symbol: intentSym,
              volume: 0,
              comment: 'invalid_volume',
            },
            execTimeMs,
          );
          continue;
        }

        if (intent.action === 'close_all') {
          let closedCount = 0;
          for (let i = positions.length - 1; i >= 0; i--) {
            const p = positions[i];
            if (intent.symbol && p.symbol !== intentSym) continue;
            if (intent.scope !== 'all' && !isOwnedByBot(p.magic)) continue;
            positions.splice(i, 1);
            const px = p.side === 'buy' ? bidPx : askPx;
            closePosition(p, px, execTimeMs, intent.comment || 'Strategy Exit', undefined, intent);
            closedCount++;
          }
          recordIntentRes(intent, 'filled', execTimeMs, { filledVol: closedCount });
        } else if (intent.action === 'close_side') {
          const targetSide = intent.side;
          let closedCount = 0;
          for (let i = positions.length - 1; i >= 0; i--) {
            const p = positions[i];
            if (intent.symbol && p.symbol !== intentSym) continue;
            if (targetSide && p.side !== targetSide) continue;
            if (intent.magic !== undefined && p.magic !== intent.magic) continue;
            if (intent.scope !== 'all' && !isOwnedByBot(p.magic)) continue;
            positions.splice(i, 1);
            const px = p.side === 'buy' ? bidPx : askPx;
            closePosition(p, px, execTimeMs, intent.comment || 'Strategy Exit', undefined, intent);
            closedCount++;
          }
          recordIntentRes(intent, closedCount > 0 ? 'filled' : 'rejected', execTimeMs, {
            filledVol: closedCount > 0 ? closedCount : undefined,
            code: closedCount > 0 ? undefined : 'NOT_FOUND',
            reason: closedCount > 0 ? undefined : 'Close side positions not found',
          });
        } else if (intent.action === 'close_by') {
          const t1 = intent.ticketId?.trim() || (intent.ticket !== undefined ? String(intent.ticket) : '');
          const t2 = intent.counterTicketId?.trim() || '';
          const i1 = positions.findIndex((p) => String(p.id) === t1);
          const i2 = positions.findIndex((p) => String(p.id) === t2);
          if (
            i1 >= 0
            && i2 >= 0
            && i1 !== i2
            && positions[i1].symbol === positions[i2].symbol
            && positions[i1].side !== positions[i2].side
          ) {
            const p1 = positions[i1];
            const p2 = positions[i2];
            const minVol = Math.min(p1.lots, p2.lots);
            const px1 = p1.side === 'buy' ? bidPx : askPx;
            const px2 = p2.side === 'buy' ? bidPx : askPx;
            if (i1 > i2) {
              if (minVol >= p1.lots - 1e-9) positions.splice(i1, 1);
              if (minVol >= p2.lots - 1e-9) positions.splice(i2, 1);
              closePosition(p1, px1, execTimeMs, intent.comment || 'Close By', minVol, intent);
              closePosition(p2, px2, execTimeMs, intent.comment || 'Close By', minVol);
            } else {
              if (minVol >= p2.lots - 1e-9) positions.splice(i2, 1);
              if (minVol >= p1.lots - 1e-9) positions.splice(i1, 1);
              closePosition(p2, px2, execTimeMs, intent.comment || 'Close By', minVol, intent);
              closePosition(p1, px1, execTimeMs, intent.comment || 'Close By', minVol);
            }
          } else {
            recordIntentRes(intent, 'rejected', execTimeMs, {
              code: 'INVALID_CLOSE_BY',
              reason: 'Compatible opposing tickets not found',
            });
          }
        } else if (intent.action === 'close' || intent.action === 'close_partial') {
          const idx = (intent.ticketId !== undefined || intent.ticket !== undefined)
            ? positions.findIndex((p) => matchTicket(p.id, intent))
            : positions.findIndex((p) => p.symbol === intentSym && (intent.scope === 'all' || isOwnedByBot(p.magic)));
          if (idx >= 0) {
            const p = positions[idx];
            const reqVol = intent.volume !== undefined && Number.isFinite(intent.volume) && intent.volume > 0
              ? intent.volume
              : p.lots;
            const isFull = reqVol >= p.lots - 1e-9;
            if (isFull) {
              positions.splice(idx, 1);
            }
            const px = p.side === 'buy' ? bidPx : askPx;
            closePosition(p, px, execTimeMs, intent.comment || 'Strategy Exit', reqVol, intent);
          } else {
            recordIntentRes(intent, 'rejected', execTimeMs, {
              code: 'NOT_FOUND',
              reason: 'Close target position not found',
            });
          }
        } else if (intent.action === 'buy') {
          openPosition('buy', intent.volume!, askPx, intent.sl ?? 0, intent.tp ?? 0, execTimeMs, intent.comment || 'Buy', intentSym, intentMagic, intent);
        } else if (intent.action === 'sell') {
          openPosition('sell', intent.volume!, bidPx, intent.sl ?? 0, intent.tp ?? 0, execTimeMs, intent.comment || 'Sell', intentSym, intentMagic, intent);
        } else if (
          intent.action === 'buy_limit' ||
          intent.action === 'sell_limit' ||
          intent.action === 'buy_stop' ||
          intent.action === 'sell_stop' ||
          intent.action === 'buy_stop_limit' ||
          intent.action === 'sell_stop_limit'
        ) {
          if (intent.price === undefined || !Number.isFinite(intent.price) || intent.price <= 0) {
            recordIntentRes(intent, 'rejected', execTimeMs, {
              code: 'INVALID_PRICE',
              reason: 'Missing valid pending order price',
            });
            emitTradeEvent(
              {
                type: 'reject',
                ...(intent.intentId ? { intentId: intent.intentId } : {}),
                symbol: intentSym,
                volume: intent.volume ?? 0,
                comment: 'invalid_price',
              },
              execTimeMs,
            );
            continue;
          }
          placePendingOrder(intent.action, intent, bidPx, askPx, execTimeMs);
        } else if (intent.action === 'modify') {
          if (intent.ticketId !== undefined || intent.ticket !== undefined) {
            const p = positions.find((pos) => matchTicket(pos.id, intent));
            if (p) {
              if (intent.sl !== undefined) p.sl = intent.sl;
              if (intent.tp !== undefined) p.tp = intent.tp;
              recordIntentRes(intent, 'filled', execTimeMs, { ticket: p.id });
              emitTradeEvent(
                {
                  type: 'modify',
                  ...(intent.intentId ? { intentId: intent.intentId } : {}),
                  ticket: p.id,
                  symbol: p.symbol,
                  volume: p.lots,
                  price: p.openPrice,
                  comment: intent.comment,
                },
                execTimeMs,
              );
            } else {
              const o = pendingOrders.find((ord) => matchTicket(ord.ticket, intent));
              if (o) {
                if (intent.price !== undefined) o.price = intent.price;
                if (intent.stopLimitPrice !== undefined) o.stopLimitPrice = intent.stopLimitPrice;
                if (intent.sl !== undefined) o.sl = intent.sl;
                if (intent.tp !== undefined) o.tp = intent.tp;
                if (intent.expiration !== undefined) o.expiration = Math.trunc(intent.expiration);
                recordIntentRes(intent, 'filled', execTimeMs, { ticket: o.ticket });
                emitTradeEvent(
                  {
                    type: 'modify',
                    ...(intent.intentId ? { intentId: intent.intentId } : {}),
                    ticket: o.ticket,
                    symbol: o.symbol,
                    volume: o.volume,
                    price: o.price,
                    comment: intent.comment,
                  },
                  execTimeMs,
                );
              } else {
                recordIntentRes(intent, 'rejected', execTimeMs, {
                  code: 'NOT_FOUND',
                  reason: 'Modify target ticket not found',
                });
              }
            }
          } else if (positions.length > 0) {
            let modified = false;
            for (const p of positions) {
              if (intent.symbol && p.symbol !== intentSym) continue;
              if (intent.scope !== 'all' && !isOwnedByBot(p.magic)) continue;
              if (intent.sl !== undefined) p.sl = intent.sl;
              if (intent.tp !== undefined) p.tp = intent.tp;
              if (!modified) {
                recordIntentRes(intent, 'filled', execTimeMs, { ticket: p.id });
                modified = true;
              }
              emitTradeEvent(
                {
                  type: 'modify',
                  ...(intent.intentId ? { intentId: intent.intentId } : {}),
                  ticket: p.id,
                  symbol: p.symbol,
                  volume: p.lots,
                  price: p.openPrice,
                  comment: intent.comment,
                },
                execTimeMs,
              );
            }
          }
        } else if (intent.action === 'cancel') {
          const idx = (intent.ticketId !== undefined || intent.ticket !== undefined)
            ? pendingOrders.findIndex((o) => matchTicket(o.ticket, intent))
            : pendingOrders.findIndex((o) => (!intent.symbol || o.symbol === intent.symbol) && (intent.scope === 'all' || isOwnedByBot(o.magic)));
          if (idx >= 0) {
            const o = pendingOrders.splice(idx, 1)[0];
            orders.push({
              id: `ord-${++nextTicket}`,
              ticket: o.ticket,
              timeMs: execTimeMs,
              symbol: o.symbol,
              type: o.type,
              state: 'canceled',
              volume: o.volume,
              filledVolume: 0,
              price: o.price,
              sl: o.sl,
              tp: o.tp,
              comment: intent.comment || o.comment,
            });
            pushHistoryOrder({
              ticket: o.ticket,
              ...(intent.intentId ? { clientOrderId: intent.intentId } : {}),
              symbol: o.symbol,
              status: 'canceled',
              filledVolume: 0,
              remainingVolume: o.volume,
              price: o.price,
              magic: o.magic,
              time: Math.floor(execTimeMs / 1000),
            });
            recordIntentRes(intent, 'canceled', execTimeMs, { ticket: o.ticket });
            emitTradeEvent(
              {
                type: 'cancel',
                ...(intent.intentId ? { intentId: intent.intentId } : {}),
                ticket: o.ticket,
                symbol: o.symbol,
                volume: o.volume,
                price: o.price,
                comment: intent.comment || 'Canceled',
              },
              execTimeMs,
            );
          } else {
            recordIntentRes(intent, 'rejected', execTimeMs, {
              code: 'NOT_FOUND',
              reason: 'Pending order not found',
            });
          }
        } else if (intent.action === 'cancel_all') {
          for (let i = pendingOrders.length - 1; i >= 0; i--) {
            const o = pendingOrders[i];
            if (intent.symbol && o.symbol !== intentSym) continue;
            if (intent.scope !== 'all' && !isOwnedByBot(o.magic)) continue;
            pendingOrders.splice(i, 1);
            orders.push({
              id: `ord-${++nextTicket}`,
              ticket: o.ticket,
              timeMs: execTimeMs,
              symbol: o.symbol,
              type: o.type,
              state: 'canceled',
              volume: o.volume,
              filledVolume: 0,
              price: o.price,
              sl: o.sl,
              tp: o.tp,
              comment: intent.comment || o.comment,
            });
            pushHistoryOrder({
              ticket: o.ticket,
              ...(intent.intentId ? { clientOrderId: intent.intentId } : {}),
              symbol: o.symbol,
              status: 'canceled',
              filledVolume: 0,
              remainingVolume: o.volume,
              price: o.price,
              magic: o.magic,
              time: Math.floor(execTimeMs / 1000),
            });
            emitTradeEvent(
              {
                type: 'cancel',
                ...(intent.intentId ? { intentId: intent.intentId } : {}),
                ticket: o.ticket,
                symbol: o.symbol,
                volume: o.volume,
                price: o.price,
                comment: intent.comment || 'Canceled',
              },
              execTimeMs,
            );
          }
          recordIntentRes(intent, 'canceled', execTimeMs);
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
        const tickSec = Math.floor(tick.timeMs / 1000);
        markBid = tickBid;
        markAsk = tickAsk;
        markMid = tickMid;
        runningHigh = Math.max(runningHigh, tickMid);
        runningLow = Math.min(runningLow, tickMid);
        lastSnapshotTimeMs = tick.timeMs;

        // 1. Zero-lookahead execution of previously queued intents on tick/bar open
        drainQueuedAtPrice(tickBid, tickAsk, tick.timeMs);

        // 2. Intra-bar pending order expiration / trigger checks
        for (let oIdx = pendingOrders.length - 1; oIdx >= 0; oIdx--) {
          const o = pendingOrders[oIdx];
          if (o.expiration > 0 && tickSec >= o.expiration) {
            pendingOrders.splice(oIdx, 1);
            orders.push({
              id: `ord-${++nextTicket}`,
              ticket: o.ticket,
              timeMs: tick.timeMs,
              symbol: o.symbol,
              type: o.type,
              state: 'expired',
              volume: o.volume,
              filledVolume: 0,
              price: o.price,
              sl: o.sl,
              tp: o.tp,
              comment: o.comment,
            });
            pushHistoryOrder({
              ticket: o.ticket,
              symbol: o.symbol,
              status: 'expired',
              filledVolume: 0,
              remainingVolume: o.volume,
              price: o.price,
              magic: o.magic,
              time: Math.floor(tick.timeMs / 1000),
            });
            emitTradeEvent(
              { type: 'cancel', ticket: o.ticket, symbol: o.symbol, volume: o.volume, price: o.price, comment: 'Expired' },
              tick.timeMs,
            );
            continue;
          }

          const openPricesMode = config.modelingMode === 'open_prices';
          if (o.type === 'buy_stop_limit') {
            const stopTriggered = openPricesMode ? bar.high >= o.price : tickAsk >= o.price;
            if (stopTriggered) {
              o.type = 'buy_limit';
              o.price = o.stopLimitPrice ?? o.price;
              emitTradeEvent(
                { type: 'modify', ticket: o.ticket, symbol: o.symbol, volume: o.volume, price: o.price, comment: o.comment },
                tick.timeMs,
              );
              continue;
            }
          } else if (o.type === 'sell_stop_limit') {
            const stopTriggered = openPricesMode ? bar.low <= o.price : tickBid <= o.price;
            if (stopTriggered) {
              o.type = 'sell_limit';
              o.price = o.stopLimitPrice ?? o.price;
              emitTradeEvent(
                { type: 'modify', ticket: o.ticket, symbol: o.symbol, volume: o.volume, price: o.price, comment: o.comment },
                tick.timeMs,
              );
              continue;
            }
          }

          let fillSide: 'buy' | 'sell' | null = null;
          let fillPrice = 0;
          if (o.type === 'buy_limit') {
            if (openPricesMode ? bar.low <= o.price : tickAsk <= o.price) {
              fillSide = 'buy';
              fillPrice = openPricesMode ? Math.min(bar.open, o.price) : tickAsk;
            }
          } else if (o.type === 'sell_limit') {
            if (openPricesMode ? bar.high >= o.price : tickBid >= o.price) {
              fillSide = 'sell';
              fillPrice = openPricesMode ? Math.max(bar.open, o.price) : tickBid;
            }
          } else if (o.type === 'buy_stop') {
            if (openPricesMode ? bar.high >= o.price : tickAsk >= o.price) {
              fillSide = 'buy';
              fillPrice = openPricesMode ? Math.max(bar.open, o.price) : tickAsk;
            }
          } else if (o.type === 'sell_stop') {
            if (openPricesMode ? bar.low <= o.price : tickBid <= o.price) {
              fillSide = 'sell';
              fillPrice = openPricesMode ? Math.min(bar.open, o.price) : tickBid;
            }
          }

          if (fillSide) {
            pendingOrders.splice(oIdx, 1);
            openPosition(fillSide, o.volume, fillPrice, o.sl, o.tp, tick.timeMs, o.comment, o.symbol, o.magic);
          }
        }

        // 2b. Intra-bar SL / TP check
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

        // 3. Update full M4 account, position, and pending order state visible to OrrnnScript
        lastSnapshotTimeMs = tick.timeMs;
        syncVmAccountState(tickBid, tickAsk, tickMid);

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

        if (lastTimerSec === null || tickSec - lastTimerSec >= timerIntervalSec) {
          lastTimerSec = tickSec;
          syncVmAccountState(tickBid, tickAsk, tickMid);
          const timerRes = vm.stepTimer(tickSec);
          if (!timerRes.ok) {
            throw new Error(timerRes.error ? `${timerRes.error.code}: ${timerRes.error.message}` : `Strategy timer error at bar ${i}`);
          }
          for (const intent of vm.drainOrderIntents()) {
            pendingQueue.push({ intent, queuedAtTimeMs: tick.timeMs });
          }
        }
        ticksProcessed++;
      }

      // Close out remaining equity/drawdown state on bar close
      const closeBid = bar.bid ?? (bar.close - spreadPrice * 0.5);
      const closeAsk = bar.ask ?? (bar.close + spreadPrice * 0.5);
      markBid = closeBid;
      markAsk = closeAsk;
      markMid = bar.close;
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
      markBid = lastBid;
      markAsk = lastAsk;
      markMid = lastBar.close;
      while (positions.length > 0) {
        const p = positions.pop()!;
        closePosition(p, p.side === 'buy' ? lastBid : lastAsk, lastTimeMs, 'End of Test');
      }
    }
    syncVmAccountState(markBid, markAsk, markMid);
    const deinitRes = vm.stepDeinit();
    if (!deinitRes.ok) {
      throw new Error(deinitRes.error ? `${deinitRes.error.code}: ${deinitRes.error.message}` : 'Strategy deinit error');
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
      symbolsCount: Math.max(1, loadedSymbols.size),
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
