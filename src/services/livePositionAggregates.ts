// Per-symbol position aggregates and the O(numSymbols) live selectors built on them:
// Close In-Profit / In-Loss counts, exposure summary and per-symbol P/L.
//
// The aggregates are computed once per positions array (WeakMap cache, O(N) only when the array
// changes, never per tick). A quote update then costs O(numSymbols) (profit sums) or
// O(numSymbols * log N) (bulk-close counts), independent of the number of open trades.
//
// Account repricing is separate: the server rounds profit per position before summing.
/* eslint-disable @typescript-eslint/no-explicit-any -- positions arrive as several wire/normalized shapes (Position, ToolboxTradePosition, raw rows) */
import { useSyncExternalStore } from 'react';
import { ACCOUNT_METRICS_MAX_AGE_MS, HELD_FIELD_BIT } from './accountMetrics';
import { normalizeBrokerTimestampMs } from '../utils/brokerStreamSemantics';
import {
  resolveTradeProfit,
  readBackendPositionMargin,
  isAccountMetricStale,
  toBackendFinancialNumber,
  type TradeAccountMetricResolution,
  type TradeProfitInput,
} from '../components/BottomDock.trade';
import {
  buildExposureSummary,
  getExposureContractSize,
  parseExposureSymbol,
  type ExposureAccountInput,
  type ExposureSummary,
} from '../components/BottomDock.exposure';
import { getLiveQuote, getLiveQuoteForNormalizedSymbol, getLiveQuotesVersion, subscribeLiveQuotes } from './liveQuotes';
import {
  getLivePositionProfit,
  getSymbolConversion,
  type SymbolConversionMode,
} from './livePositionMetrics';

export interface SymbolAggregate {
  symbol: string;
  conversion: SymbolConversionMode;
  baseAsset: string | null;
  buyCount: number;
  sellCount: number;
  buyUnits: number;
  buyWeightedOpen: number;
  sellUnits: number;
  sellWeightedOpen: number;
  buyBaseUnits: number;
  sellBaseUnits: number;
  buyFallbackProfit: number;
  sellFallbackProfit: number;
  buyFallbackMissing: number;
  sellFallbackMissing: number;
  fallbackProfitable: number;
  fallbackLosing: number;
  fallbackBid: number;
  fallbackAsk: number;
  fallbackLastRate: number;
}

export interface PositionAggregates {
  totalCount: number;
  positionsMargin: number | null;
  hasMissingMargin: boolean;
  totalSwap: number;
  totalCommission: number;
  staticProfitSum: number;
  staticMissingProfitCount: number;
  staticProfitable: number;
  staticLosing: number;
  symbols: string[];
  heldSymbols: Set<string>;
  bySymbol: Map<string, SymbolAggregate>;
}

const createEmptySymbolAggregate = (symbol: string): SymbolAggregate => {
  const conv = getSymbolConversion(symbol);
  return {
    symbol,
    conversion: conv.mode,
    baseAsset: conv.base,
    buyCount: 0,
    sellCount: 0,
    buyUnits: 0,
    buyWeightedOpen: 0,
    sellUnits: 0,
    sellWeightedOpen: 0,
    buyBaseUnits: 0,
    sellBaseUnits: 0,
    buyFallbackProfit: 0,
    sellFallbackProfit: 0,
    buyFallbackMissing: 0,
    sellFallbackMissing: 0,
    fallbackProfitable: 0,
    fallbackLosing: 0,
    fallbackBid: 0,
    fallbackAsk: 0,
    fallbackLastRate: 0,
  };
};

const createEmptyAggregates = (): PositionAggregates => ({
  totalCount: 0,
  positionsMargin: 0,
  hasMissingMargin: false,
  totalSwap: 0,
  totalCommission: 0,
  staticProfitSum: 0,
  staticMissingProfitCount: 0,
  staticProfitable: 0,
  staticLosing: 0,
  symbols: [],
  heldSymbols: new Set(),
  bySymbol: new Map(),
});

const readFallbackRounded = (pos: any): number | null => {
  if (pos.hasBackendProfit === false) return null;
  return toBackendFinancialNumber(pos.profit ?? pos.unrealizedPnL ?? pos.unrealized_pl);
};

/** True when the symbol's live quote can be used for the aggregate (valid bid and ask). */
const usableQuote = (symbol: string) => {
  const q = getLiveQuote(symbol);
  return q && q.bid > 0 && q.ask > 0 ? q : null;
};

// The account frame carries the rounded sum, while position frames carry the terms
// needed to reprice one row. Keep the server frame if any row cannot be verified.
interface AccountProfitRow {
  priceScale: number;
  open: number;
  sell: boolean;
  numerator: number;
  denominator: number;
}

interface AccountProfitSymbol {
  symbol: string;
  buy: ProfitSide;
  sell: ProfitSide;
  priceScale: number;
  serverProfit: number;
  quoteSequence: number;
  quoteStamp?: unknown;
  quoteTime: number;
  bid: number;
  ask: number;
  buyProfit: number;
  sellProfit: number;
  delta: number;
}

export interface AccountProfitBook {
  symbols: AccountProfitSymbol[];
  moneyScale: number;
  baselineProfitUnits: number;
  baselineEquityUnits: number;
  expiresAt: number;
  delta: number;
  deltaMagnitude: number;
  liveFields: number;
  expired: TradeAccountMetricResolution;
  resultBaseline: TradeAccountMetricResolution;
  resultMask: number;
  resultDeltas: Float64Array;
  results: (TradeAccountMetricResolution | undefined)[];
  // Per-reprice reads of other modules are captured once here, so the hot path makes no namespace lookups.
  quoteOf: typeof getLiveQuoteForNormalizedSymbol;
  maxAgeMs: number;
  heldBits: typeof HELD_FIELD_BIT;
}

// Small books keep a 64-slot memo for the distinct prices a footer sees per flush. Large books
// see the heavy repricing, so their memos cover recent quote history. Both sizes are powers of two
// so the slot is a mask, not a modulo.
const smallPriceSlots = 64;
const largeProfitSlots = 1024;
const largeBookRows = 128;
const smallResultSlots = 32;
const largeResultSlots = 2048;

interface AccountProfitSide {
  origin: number;
  period: number;
  step: number;
  offsets: Float64Array;
  ties: (Float64Array[] | undefined)[];
  slotMask: number;
  closeTicks: Float64Array;
  closeProfits: Float64Array;
}

type ProfitSide = AccountProfitSide | readonly AccountProfitRow[] | null;

const contractModes = new Set(['forex', 'forex_no_leverage', 'cfd', 'cfd_leverage', 'cfd_no_leverage', 'cfd_index']);

function moneyUnits(price: number, scale: number): number {
  const scaled = price * scale;
  const units = Math.round(scaled);
  return Number.isSafeInteger(units) && Math.abs(scaled - units) < 0.000001 ? units : NaN;
}

// Hot-path guards compare against the bound instead of calling Number.isSafeInteger.
// Every operand here is an integer-valued sum or product, so the two tests agree; NaN fails both.
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MAX_PRICE_UNITS = 2 ** 49;

function roundedPriceUnits(price: number, scale: number): number {
  const scaled = price * scale;
  // At large magnitudes a Number can no longer distinguish a price on either
  // side of the half tick. Keep the published result for those inputs.
  if (!(scaled > 0 && scaled < MAX_PRICE_UNITS)) return NaN;
  const floor = Math.floor(scaled);
  if (scaled === floor) return floor;
  return price >= (floor + 0.5) / scale ? floor + 1 : floor;
}

// Convert decimal wire values to a rational coefficient once, off the quote path.
function decimalRatio(value: number): [number, number] | null {
  const [whole, exponent = '0'] = String(value).split('e');
  const digits = (whole.split('.')[1]?.length ?? 0) - Number(exponent);
  const denominator = 10 ** Math.max(0, digits);
  const numerator = Number(whole.replace('.', '')) * 10 ** Math.max(0, Number(exponent) - (whole.split('.')[1]?.length ?? 0));
  return Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator) && numerator > 0
    ? [numerator, denominator] : null;
}

function equityUnits(equity: number | null, scale: number): number {
  if (equity === null || equity === 0) return equity ?? NaN;
  const ratio = decimalRatio(Math.abs(equity));
  if (!ratio || ratio[1] > scale) return NaN;
  const units = Math.sign(equity) * ratio[0] * (scale / ratio[1]);
  return Number.isSafeInteger(units) ? units : NaN;
}

function gcd(a: number, b: number): number {
  while (b !== 0) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

function profitUnits(row: AccountProfitRow, close: number): number {
  if (!(close > 0)) return NaN;
  const numerator = (row.sell ? row.open - close : close - row.open) * row.numerator;
  if (!Number.isSafeInteger(numerator)) return NaN;
  const abs = Math.abs(numerator);
  const remainder = abs % row.denominator;
  const units = (abs - remainder) / row.denominator + Number(remainder >= row.denominator - remainder);
  return numerator < 0 ? -units : units;
}

const maxRoundingPeriod = 1024;

type RepeatedProfitRow = { term: AccountProfitRow; count: number };
const repeatedProfitRows = new WeakMap<readonly AccountProfitRow[], RepeatedProfitRow[]>();

function prepareExactProfitSide(rows: AccountProfitRow[]) {
  const grouped = new Map<string, RepeatedProfitRow>();
  for (const term of rows) {
    const key = term.open + ':' + term.numerator + ':' + term.denominator;
    const match = grouped.get(key);
    if (match) match.count++;
    else grouped.set(key, { term, count: 1 });
  }
  if (grouped.size * 2 <= rows.length) repeatedProfitRows.set(rows, Array.from(grouped.values()));
  return rows;
}

function prepareProfitSide(rows: AccountProfitRow[]): ProfitSide {
  if (!rows.length) return null;
  const origin = rows[0].open;
  const direction = rows[0].sell ? -1 : 1;
  let period = 1;
  for (const { denominator } of rows) {
    period = period / gcd(period, denominator) * denominator;
    if (period > maxRoundingPeriod) return prepareExactProfitSide(rows);
  }
  const patterns = new Map<number, { changes: Float64Array; opens: (number[] | undefined)[] }>();
  const ties: AccountProfitSide['ties'] = [];
  // Bound dense patterns independently of the common period.
  let budget = Math.max(8192, rows.length * 32);
  let base = 0;
  let slope = 0;
  let step = 0;
  let bound = 0;
  for (const { open, numerator, denominator } of rows) {
    const signed = direction * numerator;
    const atOrigin = (origin - open) * signed;
    if (!Number.isSafeInteger(atOrigin) || !Number.isSafeInteger((origin + period - 1 - open) * signed)) return rows;
    const rawRemainder = atOrigin % denominator;
    const remainder = rawRemainder < 0 ? rawRemainder + denominator : rawRemainder;
    const shifted = remainder + Math.floor(denominator / 2);
    const rounded = (atOrigin - rawRemainder) / denominator - Number(rawRemainder < 0) + Number(shifted >= denominator);
    // Split the phase slope into an integer and a small signed remainder.
    // Only the remainder's unit crossings need to be recorded.
    const whole = Math.round(signed / denominator);
    const residual = signed - whole * denominator;
    bound += Math.abs(rounded) + period * Math.abs(signed) / denominator + period;
    if (bound > Number.MAX_SAFE_INTEGER) return rows;
    base += rounded;
    slope += whole;
    step += signed * (period / denominator);
    if (residual === 0) continue;

    const start = shifted % denominator;
    const forward = residual > 0;
    const stride = Math.abs(residual);
    // For negative slopes a crossing occurs one phase after an exact tie.
    const first = forward ? denominator - start : start + 1;
    const limit = stride * (denominator - 1);
    budget -= stride;
    if (budget < 0) return rows;
    let pattern = patterns.get(denominator);
    if (!pattern) patterns.set(denominator, pattern = { changes: new Float64Array(denominator), opens: [] });
    const { changes, opens } = pattern;
    let tie = start === 0 ? 0 : -1;
    let wrap = residual;
    for (let crossing = first; crossing <= limit; crossing += denominator) {
      const phase = Math.ceil(crossing / stride);
      changes[phase] += forward ? 1 : -1;
      wrap -= forward ? 1 : -1;
      if (forward && crossing % stride === 0) tie = phase;
      if (!forward && (crossing - 1) % stride === 0) tie = (crossing - 1) / stride;
    }
    changes[0] += wrap;
    // A negative slope can land exactly on zero at the final phase.
    if (!forward && (start - limit) % denominator === 0) tie = denominator - 1;
    if (denominator % 2 === 0 && tie >= 0) {
      (opens[tie] ??= []).push(open);
    }
  }

  // Each remainder pattern repeats after its own denominator, plus an
  // integer drift. Expand each denominator once irrespective of ticket count.
  const offsets = new Float64Array(period);
  for (let phase = 0; phase < period; phase++) offsets[phase] = base + phase * slope;
  for (const [denominator, { changes, opens: unsorted }] of patterns) {
    // Typed lists keep the reprice binary search monomorphic.
    const opens = unsorted.map(list => list && Float64Array.from(list).sort());
    if (opens[0]) (ties[0] ??= []).push(opens[0]);
    // changes[0] holds this denominator's net remainder change at the wrap.
    let offset = 0;
    for (let phase = 1; phase < period; phase++) {
      const local = phase % denominator;
      offset += changes[local];
      offsets[phase] += offset;
      const list = opens[local];
      if (list) (ties[phase] ??= []).push(list);
    }
  }
  const slots = period > 1 && rows.length >= largeBookRows ? largeProfitSlots : smallPriceSlots;
  return {
    origin, period, step, offsets, ties,
    slotMask: slots - 1,
    closeTicks: new Float64Array(slots),
    closeProfits: new Float64Array(slots),
  };
}

// Takes the quote price and rounds it to display units inline (same rule as roundedPriceUnits),
// so one call serves each side of every repricing.
function accountSideProfit(rows: ProfitSide, price: number, scale: number, sell: boolean): number {
  if (!rows) return 0;
  const scaled = price * scale;
  if (!(scaled > 0 && scaled < MAX_PRICE_UNITS)) return NaN;
  // scaled is positive here, so removing the remainder equals Math.floor without the call.
  let close = Math.floor(scaled);
  if (scaled !== close && price >= (close + 0.5) / scale) close += 1;
  if (!(close > 0)) return NaN;
  const side = rows as AccountProfitSide;
  if (side.period === undefined) return sumTicketProfits(rows as readonly AccountProfitRow[], close);
  const move = close - side.origin;
  if (side.period === 1) {
    const moveUnits = move * side.step;
    const profit = moveUnits + side.offsets[0];
    return moveUnits <= MAX_SAFE && moveUnits >= -MAX_SAFE && profit <= MAX_SAFE && profit >= -MAX_SAFE ? profit : NaN;
  }
  const slot = (close ^ (close >>> 16)) & side.slotMask;
  if (side.closeTicks[slot] === close) return side.closeProfits[slot];
  const periods = Math.floor(move / side.period);
  const phase = move - periods * side.period;
  let correction = 0;
  const lists = side.ties[phase];
  if (lists) {
    for (let i = 0; i < lists.length; i++) {
      const opens = lists[i];
      correction += sell ? lowerBound(opens, close) : opens.length - upperBound(opens, close);
    }
  }
  const moveUnits = periods * side.step;
  const profit = moveUnits + side.offsets[phase] - correction;
  if (!(moveUnits <= MAX_SAFE && moveUnits >= -MAX_SAFE && profit <= MAX_SAFE && profit >= -MAX_SAFE)) return NaN;
  side.closeTicks[slot] = close;
  side.closeProfits[slot] = profit;
  return profit;
}

function sumTicketProfits(rows: readonly AccountProfitRow[], close: number): number {
  const repeated = repeatedProfitRows.get(rows);
  let total = 0;
  if (repeated) {
    let magnitude = 0;
    for (const { term, count } of repeated) {
      const profit = profitUnits(term, close) * count;
      magnitude += Math.abs(profit);
      total += profit;
    }
    // A safe sum of magnitudes guarantees every intermediate ticket sum is exact.
    if (Number.isSafeInteger(magnitude)) return total;
    total = 0;
  }
  for (const row of rows) {
    total += profitUnits(row, close);
    if (!Number.isSafeInteger(total)) return NaN;
  }
  return total;
}

interface AccountProfitIndex {
  rows: (AccountProfitRow & { group: number })[];
  symbols: Pick<AccountProfitSymbol, 'symbol' | 'priceScale' | 'buy' | 'sell'>[];
}

interface PositionProfitSnapshot {
  currency: string;
  moneyScale: number;
  index: AccountProfitIndex | null;
  baseline: { total: number; bySymbol: number[] } | null;
}

const profitSnapshots = new WeakMap<readonly any[], PositionProfitSnapshot>();
let recentIndex: { positions: readonly any[]; snapshot: PositionProfitSnapshot } | undefined;

function sameProfitTerms(a: any, b: any): boolean {
  return a === b || Boolean(a && b && a.symbol === b.symbol && a.side === b.side
    && (a.price_open ?? a.openPrice) === (b.price_open ?? b.openPrice)
    && (a.volume ?? a.volume_lots) === (b.volume ?? b.volume_lots)
    && (a.lot_divisor ?? a.lotDivisor) === (b.lot_divisor ?? b.lotDivisor)
    && (a.profit_currency ?? a.currency_profit) === (b.profit_currency ?? b.currency_profit)
    && a.digits === b.digits && a.calc_mode === b.calc_mode
    && (a.contract_size ?? a.contractSize) === (b.contract_size ?? b.contractSize)
    && a.tick_size === b.tick_size && a.tick_value === b.tick_value);
}

function profitCoefficient(
  moneyScale: number, priceScale: number, volume: unknown, lotDivisor: unknown,
  contract: unknown, futures: boolean, tickSize: unknown,
) {
  const factors = [
    [moneyScale, priceScale],
    decimalRatio(toBackendFinancialNumber(volume) ?? NaN),
    decimalRatio(toBackendFinancialNumber(lotDivisor) ?? NaN)?.reverse(),
    decimalRatio(toBackendFinancialNumber(contract) ?? NaN),
    futures ? decimalRatio(toBackendFinancialNumber(tickSize) ?? NaN)?.reverse() : [1, 1],
  ];
  if (factors.some(factor => !factor)) return null;
  const numerators = factors.map(factor => factor![0]);
  const denominators = factors.map(factor => factor![1]);
  for (let i = 0; i < numerators.length; i++) {
    for (let j = 0; j < denominators.length; j++) {
      const divisor = gcd(numerators[i], denominators[j]);
      numerators[i] /= divisor;
      denominators[j] /= divisor;
    }
  }
  const numerator = numerators.reduce((value, factor) => value * factor, 1);
  const denominator = denominators.reduce((value, factor) => value * factor, 1);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) return null;
  return { numerator, denominator };
}

function buildProfitIndex(positions: readonly any[], currency: string, moneyScale: number): AccountProfitIndex | null {
  const groups = new Map<string, { index: number; priceScale: number; buys: AccountProfitRow[]; sells: AccountProfitRow[] }>();
  const rows: AccountProfitIndex['rows'] = [];
  const coefficients = new Map<unknown, {
    numerator: number; denominator: number; priceScale: number; lotDivisor: unknown;
    contract: unknown; tickSize: unknown; mode: string;
  }>();
  for (const row of positions) {
    if (!row) return null;
    const profitCurrency = String(row.profit_currency ?? row.currency_profit ?? '').trim().toUpperCase();
    // The approved FX pair, side-specific rate and quote provenance are not on the
    // terminal position frame. Same-currency conversion is exactly one.
    if (profitCurrency !== currency) return null;
    const mode = String(row.calc_mode ?? '').toLowerCase();
    if (!contractModes.has(mode) && mode !== 'futures') return null;
    const digits = toBackendFinancialNumber(row.digits);
    if (digits === null || !Number.isInteger(digits) || digits < 0 || digits > 8) return null;
    const priceScale = 10 ** digits;
    const symbol = String(row.symbol ?? '').trim().toUpperCase();
    const side = String(row.side ?? '').toUpperCase();
    const open = roundedPriceUnits(toBackendFinancialNumber(row.price_open ?? row.openPrice) ?? NaN, priceScale);
    if (!symbol || (side !== 'BUY' && side !== 'SELL') || !Number.isSafeInteger(open) || open <= 0) return null;
    const volume = row.volume ?? row.volume_lots;
    const lotDivisor = row.lot_divisor ?? row.lotDivisor;
    const contract = mode === 'futures' ? row.tick_value : row.contract_size ?? row.contractSize;
    const tickSize = mode === 'futures' ? row.tick_size : undefined;
    let coefficient = coefficients.get(volume);
    if (!coefficient || coefficient.priceScale !== priceScale || coefficient.lotDivisor !== lotDivisor
      || coefficient.contract !== contract || coefficient.tickSize !== tickSize || coefficient.mode !== mode) {
      const ratio = profitCoefficient(moneyScale, priceScale, volume, lotDivisor, contract, mode === 'futures', tickSize);
      if (!ratio) return null;
      coefficient = { ...ratio, priceScale, lotDivisor, contract, tickSize, mode };
      coefficients.set(volume, coefficient);
    }
    const { numerator, denominator } = coefficient;
    let group = groups.get(symbol);
    if (!group) {
      group = { index: groups.size, priceScale, buys: [], sells: [] };
      groups.set(symbol, group);
    }
    if (group.priceScale !== priceScale) return null;
    const term = { priceScale, open, sell: side === 'SELL', numerator, denominator, group: group.index };
    rows.push(term);
    (term.sell ? group.sells : group.buys).push(term);
  }
  const symbols = Array.from(groups, ([symbol, { priceScale, buys, sells }]) => ({
    symbol, priceScale, buy: prepareProfitSide(buys), sell: prepareProfitSide(sells),
  }));
  return { rows, symbols };
}

function verifyPositionProfits(positions: readonly any[], index: AccountProfitIndex, moneyScale: number) {
  const bySymbol = new Array<number>(index.symbols.length).fill(0);
  let total = 0;
  for (let i = 0; i < positions.length; i++) {
    const row = positions[i];
    if (row.hasBackendCurrentPrice === false || row.has_backend_current_price === false
      || row.hasBackendProfit === false || row.has_backend_profit === false || row.pnl_available === false) return null;
    const term = index.rows[i];
    const mark = toBackendFinancialNumber(row.price_current ?? row.currentPrice);
    const reported = toBackendFinancialNumber(row.profit ?? row.unrealizedPnL);
    if (mark === null || reported === null) return null;
    const serverProfit = moneyUnits(reported, moneyScale);
    if (profitUnits(term, roundedPriceUnits(mark, term.priceScale)) !== serverProfit) return null;
    total += serverProfit;
    bySymbol[term.group] += serverProfit;
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(bySymbol[term.group])) return null;
  }
  return { total, bySymbol };
}

export function prepareAccountProfitBook(
  metrics: TradeAccountMetricResolution,
  positions: readonly any[],
  currency: string | undefined,
  digits: number,
): AccountProfitBook | null {
  const code = currency?.trim().toUpperCase();
  if (!code || !Number.isInteger(digits) || digits < 0 || digits > 8
    || metrics.envelopeStale || isAccountMetricStale(metrics, 'unrealizedPL')
    || metrics.floatingPnL === null || !positions.length) return null;
  const moneyScale = 10 ** digits;
  let snapshot = profitSnapshots.get(positions);
  if (snapshot?.currency !== code || snapshot.moneyScale !== moneyScale) {
    // The store keeps row order across mark-only publications. Reuse the
    // structural index and validate the new server marks against it.
    const previous = recentIndex;
    const index = previous?.snapshot.currency === code && previous.snapshot.moneyScale === moneyScale
      && previous.positions.length === positions.length && previous.positions.every((row, i) => sameProfitTerms(row, positions[i]))
      ? previous.snapshot.index : buildProfitIndex(positions, code, moneyScale);
    snapshot = { currency: code, moneyScale, index, baseline: index && verifyPositionProfits(positions, index, moneyScale) };
    profitSnapshots.set(positions, snapshot);
  }
  if (snapshot.index && recentIndex?.snapshot !== snapshot) recentIndex = { positions, snapshot };
  const { index, baseline } = snapshot;
  if (!index || !baseline || baseline.total !== moneyUnits(metrics.floatingPnL, moneyScale)) return null;
  const resultSlots = positions.length >= largeBookRows ? largeResultSlots : smallResultSlots;
  const symbols = index.symbols.map((group, i): AccountProfitSymbol => ({
    ...group, serverProfit: baseline.bySymbol[i], quoteSequence: 0, quoteTime: NaN,
    bid: 0, ask: 0, buyProfit: 0, sellProfit: 0, delta: 0,
  }));
  const staleFields = (metrics.staleFields ?? 0)
    | HELD_FIELD_BIT.equity | HELD_FIELD_BIT.freeMargin | HELD_FIELD_BIT.marginLevel | HELD_FIELD_BIT.unrealizedPL;
  let liveFields = 0;
  if (metrics.equity !== null && !isAccountMetricStale(metrics, 'equity')) {
    liveFields |= HELD_FIELD_BIT.equity;
    if (metrics.margin !== null && !isAccountMetricStale(metrics, 'margin')) {
      const blocked = (metrics.staleFields ?? 0) | (metrics.unavailableFields ?? 0);
      liveFields |= (HELD_FIELD_BIT.freeMargin | HELD_FIELD_BIT.marginLevel) & ~blocked;
    }
  }
  return {
    symbols, moneyScale, expiresAt: Infinity, delta: 0, deltaMagnitude: 0,
    baselineProfitUnits: baseline.total, baselineEquityUnits: equityUnits(metrics.equity, moneyScale),
    liveFields, expired: { ...metrics, staleFields },
    resultBaseline: metrics, resultMask: (resultSlots >>> 1) - 1, resultDeltas: new Float64Array(resultSlots),
    results: new Array(resultSlots), quoteOf: getLiveQuoteForNormalizedSymbol, maxAgeMs: ACCOUNT_METRICS_MAX_AGE_MS,
    heldBits: HELD_FIELD_BIT,
  };
}

function updateAccountProfitDelta(
  book: AccountProfitBook,
  afterSequence: number,
  now: number,
): number {
  book.expiresAt = Infinity;
  const ordered = book.deltaMagnitude === Infinity;
  let orderedDelta = 0;
  let orderedMagnitude = 0;
  const symbols = book.symbols;
  const count = symbols.length;
  for (let i = 0; i < count; i++) {
    const group = symbols[i];
    const quote = book.quoteOf(group.symbol);
    let next = group.delta;
    if (!quote || quote.seq <= afterSequence || !(quote.bid > 0 && quote.ask > 0)) {
      group.bid = 0;
      group.ask = 0;
      next = 0;
    } else {
      if (group.quoteSequence !== quote.seq) {
        const stamp = quote.timestamp;
        // A repeated stamp keeps the time already read from it.
        if (stamp !== group.quoteStamp) {
          group.quoteTime = (typeof stamp === 'number' && stamp >= 100_000_000_000 && stamp < 100_000_000_000_000
            ? Math.floor(stamp) : normalizeBrokerTimestampMs(stamp)) ?? NaN;
          group.quoteStamp = stamp;
        }
        group.quoteSequence = quote.seq;
      }
      const source = group.quoteTime;
      const expiresAt = source + book.maxAgeMs;
      if (!(expiresAt > now && source <= now + 5000)) {
        book.expiresAt = Infinity;
        return Infinity;
      }
      if (expiresAt < book.expiresAt) book.expiresAt = expiresAt;
      const { bid, ask } = quote;
      if (group.bid !== bid || group.ask !== ask) {
        // A repeated price is answered from the side memo here, without a call. Everything else
        // (first sight, ticket-by-ticket sides, invalid prices) goes through accountSideProfit.
        const scale = group.priceScale;
        let buy = group.buyProfit;
        const buySide = group.buy as AccountProfitSide | null;
        if (buySide && group.bid !== bid) {
          const scaled = bid * scale;
          let close = scaled > 0 && scaled < MAX_PRICE_UNITS ? Math.floor(scaled) : NaN;
          if (close < scaled && bid >= (close + 0.5) / scale) close += 1;
          const slot = (close ^ (close >>> 16)) & buySide.slotMask;
          buy = close > 0 && buySide.closeTicks !== undefined && buySide.closeTicks[slot] === close
            ? buySide.closeProfits[slot] : accountSideProfit(buySide, bid, scale, false);
        }
        let sell = group.sellProfit;
        const sellSide = group.sell as AccountProfitSide | null;
        if (sellSide && group.ask !== ask) {
          const scaled = ask * scale;
          let close = scaled > 0 && scaled < MAX_PRICE_UNITS ? Math.floor(scaled) : NaN;
          if (close < scaled && ask >= (close + 0.5) / scale) close += 1;
          const slot = (close ^ (close >>> 16)) & sellSide.slotMask;
          sell = close > 0 && sellSide.closeTicks !== undefined && sellSide.closeTicks[slot] === close
            ? sellSide.closeProfits[slot] : accountSideProfit(sellSide, ask, scale, true);
        }
        const profit = buy + sell;
        next = profit - group.serverProfit;
        if (!(profit <= MAX_SAFE && profit >= -MAX_SAFE && next <= MAX_SAFE && next >= -MAX_SAFE)) return NaN;
        group.bid = bid;
        group.ask = ask;
        group.buyProfit = buy;
        group.sellProfit = sell;
      }
    }
    if (ordered) {
      group.delta = next;
      orderedDelta += next;
      orderedMagnitude += next < 0 ? -next : next;
      if (!(orderedDelta <= MAX_SAFE && orderedDelta >= -MAX_SAFE)) return NaN;
    } else if (next !== group.delta) {
      if (count === 1) {
        // One group is the whole total: the running sum and magnitude are its own.
        group.delta = next;
        book.delta = next;
        book.deltaMagnitude = next < 0 ? -next : next;
        continue;
      }
      const prior = group.delta;
      group.delta = next;
      const magnitude = book.deltaMagnitude - (prior < 0 ? -prior : prior) + (next < 0 ? -next : next);
      if (!(magnitude <= MAX_SAFE && magnitude >= -MAX_SAFE)) {
        // Large offsetting positions can still have a safe ordered sum.
        // Preserve the original evaluation order whenever a prefix could overflow.
        book.deltaMagnitude = Infinity;
        return updateAccountProfitDelta(book, afterSequence, now);
      }
      book.deltaMagnitude = magnitude;
      book.delta = book.delta - prior + next;
    }
  }
  if (ordered) {
    book.delta = orderedDelta;
    if (Number.isSafeInteger(orderedMagnitude)) book.deltaMagnitude = orderedMagnitude;
  }
  return book.delta;
}

export const computeLiveAccountMetricsFromAggregates = (
  metrics: TradeAccountMetricResolution,
  book: AccountProfitBook | null,
  afterSequence: number,
  now: number,
  previous = metrics,
): TradeAccountMetricResolution => {
  if (!book || metrics.envelopeStale || metrics.floatingPnL === null) return metrics;
  const delta = updateAccountProfitDelta(book, afterSequence, now);
  if (delta === Infinity) return book.expired;
  if (Number.isNaN(delta)) return metrics;
  if (delta === 0) return metrics;
  // An unchanged book can revisit an earlier rounded total. Reuse the
  // immutable display snapshot after checking the current quote deadlines.
  if (book.resultBaseline !== metrics) {
    if (moneyUnits(metrics.floatingPnL, book.moneyScale) !== book.baselineProfitUnits) return metrics;
    book.resultBaseline = metrics;
    book.baselineEquityUnits = equityUnits(metrics.equity, book.moneyScale);
    book.results.fill(undefined);
  }
  // Two ways per set. A multiplicative mix spreads nearby deltas over the sets, so a few
  // repeated prices never evict each other from a single direct-mapped slot.
  const { results, resultDeltas } = book;
  const way = (Math.imul((delta | 0) ^ Math.floor(delta / 4294967296), 0x9e3779b1) >>> 16 & book.resultMask) << 1;
  let cached: TradeAccountMetricResolution | undefined;
  if (results[way] !== undefined && resultDeltas[way] === delta) cached = results[way];
  else if (results[way + 1] !== undefined && resultDeltas[way + 1] === delta) cached = results[way + 1];
  if (cached !== undefined) {
    if (previous !== book.expired && previous.floatingPnL === cached.floatingPnL && previous.equity === cached.equity) return previous;
    return cached;
  }
  const { moneyScale, liveFields } = book;
  const floatingPnL = (book.baselineProfitUnits + delta) / moneyScale;
  let equity = metrics.equity;
  if (liveFields & book.heldBits.equity) {
    const projectedUnits = book.baselineEquityUnits + delta;
    equity = Number.isNaN(projectedUnits) ? equity! + delta / moneyScale : projectedUnits / moneyScale;
  }
  if (previous !== book.expired && previous.floatingPnL === floatingPnL && previous.equity === equity) return previous;
  const result = materializeLiveAccountMetrics(metrics, liveFields, equity, floatingPnL, book.heldBits);
  // The newest result takes the first way; the previous first way moves to the second.
  results[way + 1] = results[way];
  resultDeltas[way + 1] = resultDeltas[way];
  results[way] = result;
  resultDeltas[way] = delta;
  return result;
};

function materializeLiveAccountMetrics(
  metrics: TradeAccountMetricResolution,
  liveFields: number,
  equity: number | null,
  floatingPnL: number,
  bits: typeof HELD_FIELD_BIT,
): TradeAccountMetricResolution {
  const deriveMargin = equity !== metrics.equity;
  const freeMargin = deriveMargin && (liveFields & bits.freeMargin)
    ? equity! - metrics.margin! : metrics.freeMargin;
  const marginLevel = deriveMargin && (liveFields & bits.marginLevel)
    ? metrics.margin! > 0 ? equity! / metrics.margin! * 100 : null : metrics.marginLevel;
  return {
    balance: metrics.balance, credit: metrics.credit, equity, margin: metrics.margin, freeMargin, marginLevel,
    floatingPnL, unrealizedPL: floatingPnL,
    equitySource: equity === metrics.equity ? metrics.equitySource : 'live',
    freeMarginSource: freeMargin === metrics.freeMargin ? metrics.freeMarginSource : 'live',
    marginLevelSource: marginLevel === metrics.marginLevel ? metrics.marginLevelSource : 'live',
    warnings: metrics.warnings, marginUnavailable: metrics.marginUnavailable, envelopeStale: metrics.envelopeStale,
    staleFields: metrics.staleFields, unavailableFields: metrics.unavailableFields,
  };
}

// Binary-search helpers on ascending Float64Array.
const upperBound = (arr: ArrayLike<number>, x: number): number => {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

const lowerBound = (arr: ArrayLike<number>, x: number): number => {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

interface SideSortedIndex {
  opens: Float64Array;
  units: Float64Array;
  minUnit: number;
}

interface SymbolSortedIndex {
  symbol: string;
  conversion: SymbolConversionMode;
  buy: SideSortedIndex | null;
  sell: SideSortedIndex | null;
  fallbackProfitable: number;
  fallbackLosing: number;
}

const buildSideIndexFromPairs = (opens: number[], units: number[]): SideSortedIndex | null => {
  const len = opens.length;
  if (len === 0) return null;
  const order = new Int32Array(len);
  for (let i = 0; i < len; i += 1) order[i] = i;
  order.sort((a, b) => opens[a] - opens[b]);
  const sOpens = new Float64Array(len);
  const sUnits = new Float64Array(len);
  let minUnit = Number.POSITIVE_INFINITY;
  for (let i = 0; i < len; i += 1) {
    const idx = order[i];
    sOpens[i] = opens[idx];
    const u = units[idx];
    sUnits[i] = u;
    if (u < minUnit) minUnit = u;
  }
  return { opens: sOpens, units: sUnits, minUnit };
};

// Per-symbol bulk-close counts are written here and read straight after each call, so the
// per-symbol loop allocates no result object.
let bulkProfitable = 0;
let bulkLosing = 0;

const countSymbolBulkClose = (entry: SymbolSortedIndex): void => {
  if (entry.conversion === 'static') {
    bulkProfitable = entry.fallbackProfitable;
    bulkLosing = entry.fallbackLosing;
    return;
  }
  // The index stores normalized symbols, so the quote is read without normalizing again.
  const q = getLiveQuoteForNormalizedSymbol(entry.symbol);
  if (!q || !(q.bid > 0 && q.ask > 0)) {
    bulkProfitable = entry.fallbackProfitable;
    bulkLosing = entry.fallbackLosing;
    return;
  }
  const isBaseUsd = entry.conversion === 'base_usd';
  let profitable = 0;
  let losing = 0;

  if (entry.buy && entry.buy.minUnit > 0) {
    const b = entry.buy;
    const denom = isBaseUsd ? q.bid : 1;
    const eps = (0.005 * denom) / b.minUnit;
    const bProfEnd = upperBound(b.opens, q.bid - eps - 1e-12);
    const bLossStart = upperBound(b.opens, q.bid + eps + 1e-12);
    profitable += bProfEnd;
    losing += b.opens.length - bLossStart;
    for (let k = bProfEnd; k < bLossStart; k += 1) {
      const r = Math.round((((q.bid - b.opens[k]) * b.units[k]) / denom) * 100) / 100;
      if (r > 0) profitable += 1;
      else if (r < 0) losing += 1;
    }
  }

  if (entry.sell && entry.sell.minUnit > 0) {
    const s = entry.sell;
    const denom = isBaseUsd ? q.ask : 1;
    const eps = (0.005 * denom) / s.minUnit;
    const sLossEnd = lowerBound(s.opens, q.ask - eps - 1e-12);
    const sProfStart = lowerBound(s.opens, q.ask + eps + 1e-12);
    losing += sLossEnd;
    profitable += s.opens.length - sProfStart;
    for (let k = sLossEnd; k < sProfStart; k += 1) {
      const r = Math.round((((s.opens[k] - q.ask) * s.units[k]) / denom) * 100) / 100;
      if (r > 0) profitable += 1;
      else if (r < 0) losing += 1;
    }
  }

  bulkProfitable = profitable;
  bulkLosing = losing;
};

const arrayAggCache = new WeakMap<object, PositionAggregates>();
const arraySortedIndexCache = new WeakMap<object, SymbolSortedIndex[]>();

export const getPositionAggregatesForArray = (positions: readonly any[]): PositionAggregates => {
  const cached = arrayAggCache.get(positions);
  if (cached) return cached;

  const agg = createEmptyAggregates();
  agg.totalCount = positions.length;
  let marginSum = 0;
  let missingMargin = false;
  let swapSum = 0;
  let commSum = 0;

  for (let i = 0; i < positions.length; i += 1) {
    const pos = positions[i];
    if (!pos) continue;
    const sym = String(pos.symbol ?? '').trim().toUpperCase();
    const openPrice = Number(pos.price_open ?? pos.open_price ?? pos.openPrice ?? 0);
    const volume = Math.abs(Number(pos.volume ?? pos.quantity ?? 0));
    const curPrice = Number(pos.price_current ?? pos.current_price ?? pos.currentPrice ?? 0);
    const explicitCs = toBackendFinancialNumber(pos.contractSize ?? pos.contract_size);
    const contractSize = explicitCs ?? getExposureContractSize(pos);
    const lotDivRaw = Number(pos.lot_divisor ?? pos.lotDivisor ?? 1);
    const lotDivisor = Number.isFinite(lotDivRaw) && lotDivRaw > 0 ? lotDivRaw : 1;
    const isSell = String(pos.side ?? '').toUpperCase() === 'SELL';
    const posMargin = readBackendPositionMargin(pos);

    if (posMargin === null) {
      missingMargin = true;
    } else {
      marginSum += posMargin;
    }
    swapSum += Number(pos.swap ?? pos.storage ?? 0) || 0;
    commSum += Number(pos.commission ?? 0) || 0;

    const resolvedFallback = resolveTradeProfit(pos as TradeProfitInput).value;
    const roundedFallback = readFallbackRounded(pos) ?? resolvedFallback;
    const conv = getSymbolConversion(sym);

    let sAgg = sym ? agg.bySymbol.get(sym) : undefined;
    if (sym && !sAgg) {
      sAgg = createEmptySymbolAggregate(sym);
      agg.bySymbol.set(sym, sAgg);
      agg.heldSymbols.add(sym);
      agg.symbols.push(sym);
    }

    if (sAgg && conv.mode !== 'static' && openPrice > 0 && volume > 0 && contractSize && contractSize > 0) {
      const u = (volume * contractSize) / lotDivisor;
      const baseU = volume * contractSize;
      if (roundedFallback !== null) {
        if (roundedFallback > 0) sAgg.fallbackProfitable += 1;
        else if (roundedFallback < 0) sAgg.fallbackLosing += 1;
      }
      if (isSell) {
        sAgg.sellCount += 1;
        sAgg.sellUnits += u;
        sAgg.sellWeightedOpen += u * openPrice;
        sAgg.sellBaseUnits += baseU;
        if (curPrice > 0) sAgg.fallbackAsk = curPrice;
        if (resolvedFallback === null) sAgg.sellFallbackMissing += 1;
        else sAgg.sellFallbackProfit += resolvedFallback;
      } else {
        sAgg.buyCount += 1;
        sAgg.buyUnits += u;
        sAgg.buyWeightedOpen += u * openPrice;
        sAgg.buyBaseUnits += baseU;
        if (curPrice > 0) sAgg.fallbackBid = curPrice;
        if (resolvedFallback === null) sAgg.buyFallbackMissing += 1;
        else sAgg.buyFallbackProfit += resolvedFallback;
      }
      if (curPrice > 0) sAgg.fallbackLastRate = curPrice;
    } else {
      if (resolvedFallback === null) {
        agg.staticMissingProfitCount += 1;
      } else {
        agg.staticProfitSum += resolvedFallback;
      }
      if (roundedFallback !== null) {
        if (roundedFallback > 0) agg.staticProfitable += 1;
        else if (roundedFallback < 0) agg.staticLosing += 1;
      }
    }
  }

  agg.hasMissingMargin = missingMargin;
  agg.positionsMargin = missingMargin ? null : marginSum;
  agg.totalSwap = swapSum;
  agg.totalCommission = commSum;
  arrayAggCache.set(positions, agg);
  return agg;
};

const getSortedIndexForArray = (positions: readonly any[]): SymbolSortedIndex[] => {
  const cached = arraySortedIndexCache.get(positions);
  if (cached) return cached;

  const bySym = new Map<string, {
    conversion: SymbolConversionMode;
    buyOpens: number[];
    buyUnits: number[];
    sellOpens: number[];
    sellUnits: number[];
    fbProf: number;
    fbLoss: number;
  }>();

  for (let i = 0; i < positions.length; i += 1) {
    const pos = positions[i];
    if (!pos) continue;
    const sym = String(pos.symbol ?? '').trim().toUpperCase();
    if (!sym) continue;
    let bucket = bySym.get(sym);
    if (!bucket) {
      bucket = {
        conversion: getSymbolConversion(sym).mode,
        buyOpens: [],
        buyUnits: [],
        sellOpens: [],
        sellUnits: [],
        fbProf: 0,
        fbLoss: 0,
      };
      bySym.set(sym, bucket);
    }
    if (bucket.conversion !== 'static') {
      const openPrice = Number(pos.price_open ?? pos.open_price ?? pos.openPrice ?? 0);
      const volume = Math.abs(Number(pos.volume ?? pos.quantity ?? 0));
      const explicitCs = toBackendFinancialNumber(pos.contractSize ?? pos.contract_size);
      const contractSize = explicitCs ?? getExposureContractSize(pos);
      const lotDivRaw = Number(pos.lot_divisor ?? pos.lotDivisor ?? 1);
      const lotDivisor = Number.isFinite(lotDivRaw) && lotDivRaw > 0 ? lotDivRaw : 1;
      if (openPrice > 0 && volume > 0 && contractSize && contractSize > 0) {
        // Fallback counts only for positions that are in this live index; positions that
        // cannot be priced live are counted once, as static, by getPositionAggregatesForArray.
        // Same fallback rule as the aggregate (rounded backend profit, else resolved profit).
        const fb = readFallbackRounded(pos) ?? resolveTradeProfit(pos as TradeProfitInput).value;
        if (fb !== null) {
          if (fb > 0) bucket.fbProf += 1;
          else if (fb < 0) bucket.fbLoss += 1;
        }
        const u = (volume * contractSize) / lotDivisor;
        if (String(pos.side ?? '').toUpperCase() === 'SELL') {
          bucket.sellOpens.push(openPrice);
          bucket.sellUnits.push(u);
        } else {
          bucket.buyOpens.push(openPrice);
          bucket.buyUnits.push(u);
        }
      }
    }
  }

  const out: SymbolSortedIndex[] = [];
  for (const [symbol, bucket] of bySym) {
    if (bucket.conversion === 'static') continue;
    out.push({
      symbol,
      conversion: bucket.conversion,
      buy: buildSideIndexFromPairs(bucket.buyOpens, bucket.buyUnits),
      sell: buildSideIndexFromPairs(bucket.sellOpens, bucket.sellUnits),
      fallbackProfitable: bucket.fbProf,
      fallbackLosing: bucket.fbLoss,
    });
  }
  arraySortedIndexCache.set(positions, out);
  return out;
};

// One positions array is priced at a time on the live path, so its index is also kept in a
// single slot: a repeat call costs one identity check instead of two WeakMap lookups.
interface BulkIndex {
  agg: PositionAggregates;
  entries: SymbolSortedIndex[];
}
const bulkIndexes = new WeakMap<object, BulkIndex>();
let lastBulkSource: readonly any[] | undefined;
let lastBulkIndex: BulkIndex | undefined;

const bulkIndexFor = (source: readonly any[]): BulkIndex => {
  if (source === lastBulkSource && lastBulkIndex) return lastBulkIndex;
  let index = bulkIndexes.get(source);
  if (!index) {
    index = { agg: getPositionAggregatesForArray(source), entries: getSortedIndexForArray(source) };
    bulkIndexes.set(source, index);
  }
  lastBulkSource = source;
  lastBulkIndex = index;
  return index;
};

export const getLiveBulkCloseCounts = (
  source: readonly any[] | null | undefined,
): { all: number; profitable: number; losing: number } => {
  if (!source || source.length === 0) return { all: 0, profitable: 0, losing: 0 };
  const index = bulkIndexFor(source);
  const entries = index.entries;
  let profitable = index.agg.staticProfitable;
  let losing = index.agg.staticLosing;
  for (let i = 0; i < entries.length; i += 1) {
    countSymbolBulkClose(entries[i]);
    profitable += bulkProfitable;
    losing += bulkLosing;
  }
  return { all: source.length, profitable, losing };
};

const noopSubscribe = () => () => {};
const zeroSnapshot = () => 0;

export const useLiveBulkCloseCounts = (
  source: readonly any[] | null | undefined,
): { all: number; profitable: number; losing: number } => {
  const active = Boolean(source && source.length > 0);
  useSyncExternalStore(
    active ? subscribeLiveQuotes : noopSubscribe,
    active ? getLiveQuotesVersion : zeroSnapshot,
    zeroSnapshot,
  );
  return getLiveBulkCloseCounts(source);
};

export const buildExposureSummaryFromAggregates = (
  agg: PositionAggregates,
  account?: ExposureAccountInput | null,
): ExposureSummary => {
  // O(numSymbols) exposure summary from the per-symbol aggregates.
  const synthPositions: any[] = [];
  for (const symAgg of agg.bySymbol.values()) {
    const parsed = parseExposureSymbol(symAgg.symbol);
    if (!parsed) continue;
    const q = usableQuote(symAgg.symbol);
    if (symAgg.buyBaseUnits > 0) {
      const rate = q ? q.bid : (symAgg.fallbackBid || symAgg.fallbackLastRate || 1);
      if (rate > 0) {
        synthPositions.push({
          symbol: symAgg.symbol,
          side: 'BUY',
          volume: symAgg.buyBaseUnits,
          contractSize: 1,
          currentPrice: rate,
          price_current: rate,
          current_price: rate,
        });
      }
    }
    if (symAgg.sellBaseUnits > 0) {
      const rate = q ? q.ask : (symAgg.fallbackAsk || symAgg.fallbackLastRate || 1);
      if (rate > 0) {
        synthPositions.push({
          symbol: symAgg.symbol,
          side: 'SELL',
          volume: symAgg.sellBaseUnits,
          contractSize: 1,
          currentPrice: rate,
          price_current: rate,
          current_price: rate,
        });
      }
    }
  }
  return buildExposureSummary(synthPositions, account);
};

export const getLiveSymbolPnLFromSource = (
  source: readonly any[],
  symbol: string,
): { count: number; totalPnL: number } => {
  const upper = String(symbol ?? '').trim().toUpperCase();
  if (!upper) return { count: 0, totalPnL: 0 };
  let count = 0;
  let totalPnL = 0;
  for (let i = 0; i < source.length; i += 1) {
    const p = source[i];
    if (String(p?.symbol ?? '').trim().toUpperCase() !== upper) continue;
    count += 1;
    totalPnL += getLivePositionProfit(p) ?? (Number(p?.unrealizedPnL ?? p?.profit ?? 0) || 0);
  }
  return { count, totalPnL };
};
