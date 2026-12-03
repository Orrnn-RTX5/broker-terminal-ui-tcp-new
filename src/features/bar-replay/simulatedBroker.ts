import type { Candle } from '../../types/chart';
import {
  normalizeTradeVolume,
  resolveTradeVolumeConstraints,
  type TradeVolumeConstraints,
} from '../../utils/tradeVolume';
import { isReplayTradingWhilePausedAllowed } from './flags';
import type {
  ReplayBrokerOverrides,
  ReplayPriceQuote,
  ReplaySessionSummary,
  ReplaySymbolSnapshot,
  SimulatedAccountMetrics,
  SimulatedClosedTrade,
  SimulatedPendingOrder,
  SimulatedPendingOrderType,
  SimulatedPosition,
  SimulatedSide,
} from './types';

export const DEFAULT_REPLAY_INITIAL_BALANCE = 10_000;
export const DEFAULT_REPLAY_SPREAD_POINTS = 10;
export const DEFAULT_REPLAY_LEVERAGE = 100;

const TRADING_PAUSED_ERROR_MESSAGE = 'Simulated trading is only available while replay is playing';

const KNOWN_ASSETS = [
  'USDT',
  'USDC',
  'BTC',
  'ETH',
  'XAU',
  'XAG',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CHF',
  'CAD',
  'AUD',
  'NZD',
] as const;

type SymbolConversionMode = 'quote_account' | 'base_account' | 'cross';

const toPositiveFinite = (value: unknown): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const toNonNegativeFinite = (value: unknown): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const roundMoney = (value: number): number => {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const normalizeAssetCode = (value: unknown): string => (
  String(value ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
);

const parseSymbolPair = (symbol: string): { base: string; quote: string } | null => {
  const normalized = normalizeAssetCode(symbol);
  if (!normalized) return null;

  for (const base of KNOWN_ASSETS) {
    if (!normalized.startsWith(base)) continue;
    const remainder = normalized.slice(base.length);
    for (const quote of KNOWN_ASSETS) {
      if (remainder.startsWith(quote)) {
        return { base, quote };
      }
    }
  }

  if (normalized.length >= 6) {
    return {
      base: normalized.slice(0, 3),
      quote: normalized.slice(3, 6),
    };
  }

  return null;
};

const isCurrencyEquivalent = (currency: string, accountCurrency: string): boolean => {
  if (currency === accountCurrency) return true;
  if (accountCurrency === 'USD' && (currency === 'USDT' || currency === 'USDC')) {
    return true;
  }
  return false;
};

const resolveSymbolConversionMode = (
  symbol: string,
  accountCurrency: string,
): SymbolConversionMode => {
  const pair = parseSymbolPair(symbol);
  if (!pair) return 'quote_account';
  if (isCurrencyEquivalent(pair.quote, accountCurrency)) return 'quote_account';
  if (isCurrencyEquivalent(pair.base, accountCurrency)) return 'base_account';
  return 'cross';
};

const sideForPendingOrderType = (type: SimulatedPendingOrderType): SimulatedSide => (
  type === 'BUY_LIMIT' || type === 'BUY_STOP' ? 'BUY' : 'SELL'
);

const sanitizeSnapshot = (raw: ReplaySymbolSnapshot): ReplaySymbolSnapshot => {
  const digits = Number.isInteger(raw.digits) && raw.digits >= 0 && raw.digits <= 12
    ? raw.digits
    : 5;
  const fallbackTickSize = Number((10 ** -digits).toFixed(digits));
  const constraints = resolveTradeVolumeConstraints({
    minVolume: raw.minVolume,
    maxVolume: raw.maxVolume,
    volumeStep: raw.volumeStep,
  });
  const accountCurrency = String(raw.accountCurrency || 'USD').trim().toUpperCase() || 'USD';

  return {
    symbol: String(raw.symbol || '').trim() || 'UNKNOWN',
    digits,
    tickSize: toPositiveFinite(raw.tickSize) ?? fallbackTickSize,
    contractSize: toPositiveFinite(raw.contractSize) ?? 100_000,
    minVolume: constraints.min,
    maxVolume: constraints.max,
    volumeStep: constraints.step,
    stopsLevel: toNonNegativeFinite(raw.stopsLevel) ?? 0,
    spreadPoints: toNonNegativeFinite(raw.spreadPoints) ?? DEFAULT_REPLAY_SPREAD_POINTS,
    commissionPerLot: toNonNegativeFinite(raw.commissionPerLot) ?? 0,
    leverage: toPositiveFinite(raw.leverage) ?? DEFAULT_REPLAY_LEVERAGE,
    accountCurrency,
    lotDivisor: toPositiveFinite(raw.lotDivisor) ?? 1,
    quoteToAccountRate: toPositiveFinite(raw.quoteToAccountRate),
  };
};

const sanitizeOverrides = (
  base: ReplayBrokerOverrides,
  next?: Partial<ReplayBrokerOverrides>,
): ReplayBrokerOverrides => {
  const merged: ReplayBrokerOverrides = { ...base };
  if (!next) return merged;

  if ('initialBalance' in next && next.initialBalance !== undefined) {
    const valid = toPositiveFinite(next.initialBalance);
    if (valid === undefined) {
      throw new Error('Initial balance must be a positive number');
    }
    merged.initialBalance = roundMoney(valid);
  }

  if ('leverageOverride' in next) {
    if (next.leverageOverride === null || next.leverageOverride === undefined) {
      merged.leverageOverride = null;
    } else {
      const valid = toPositiveFinite(next.leverageOverride);
      if (valid === undefined) {
        throw new Error('Leverage override must be a positive number');
      }
      merged.leverageOverride = valid;
    }
  }

  if ('spreadPointsOverride' in next) {
    if (next.spreadPointsOverride === null || next.spreadPointsOverride === undefined) {
      merged.spreadPointsOverride = null;
    } else {
      const valid = toNonNegativeFinite(next.spreadPointsOverride);
      if (valid === undefined) {
        throw new Error('Spread override must be a non-negative number');
      }
      merged.spreadPointsOverride = valid;
    }
  }

  if ('commissionPerLotOverride' in next) {
    if (next.commissionPerLotOverride === null || next.commissionPerLotOverride === undefined) {
      merged.commissionPerLotOverride = null;
    } else {
      const valid = toNonNegativeFinite(next.commissionPerLotOverride);
      if (valid === undefined) {
        throw new Error('Commission override must be a non-negative number');
      }
      merged.commissionPerLotOverride = valid;
    }
  }

  return merged;
};

/**
 * Pure in-memory simulated broker for Bar Replay paper trading.
 *
 * Isolation guarantee:
 * - Zero network calls, zero `localStorage` access, never touches live stores or order gateways.
 *
 * Execution & fill rules:
 * 1. Quote model:
 *    - Historical replay candles represent Bid OHLC prices.
 *    - `effectiveSpread = effectiveSpreadPoints * 10^-digits`.
 *    - `bid = bar.close`, `ask = bar.close + effectiveSpread`.
 *    - Ask bar extremes are shifted uniformly: `askOpen = bar.open + effectiveSpread`,
 *      `askHigh = bar.high + effectiveSpread`, `askLow = bar.low + effectiveSpread`.
 *
 * 2. Market orders:
 *    - Fill immediately at the current replay quote (`BUY` at `ask`, `SELL` at `bid`).
 *    - Opening commission (`volume * effectiveCommissionPerLot`) is debited from `balance`
 *      immediately upon fill, matching RTX5/MT5 accounting.
 *    - On close (manual, SL, TP, or `session_end`), gross price P&L is credited to `balance`,
 *      while `closedTrade.realizedPnL` records net P&L (`grossPnL - proportionalCommission`).
 *
 * 3. Pending orders (evaluated on each stepped base bar `[bar.low, bar.high]`):
 *    - `BUY_LIMIT`: fills if `askLow <= price` (gap open `askOpen <= price` fills at `askOpen`, else `price`).
 *    - `SELL_LIMIT`: fills if `bar.high >= price` (gap open `bar.open >= price` fills at `bar.open`, else `price`).
 *    - `BUY_STOP`: fills if `askHigh >= price` (gap open `askOpen >= price` fills at `askOpen`, else `price`).
 *    - `SELL_STOP`: fills if `bar.low <= price` (gap open `bar.open <= price` fills at `bar.open`, else `price`).
 *    - Newly filled pending orders are not evaluated for SL/TP on the same bar they trigger,
 *      avoiding false intrabar path assumptions when OHLC sequence is unknown.
 *
 * 4. SL/TP evaluation (evaluated on pre-existing open positions on every stepped base bar):
 *    - `BUY` (closes on Bid): SL touched if `bar.low <= sl`, TP touched if `bar.high >= tp`.
 *    - `SELL` (closes on Ask): SL touched if `askHigh >= sl`, TP touched if `askLow <= tp`.
 *    - **Conservative tie-break:** if BOTH SL and TP are touched inside the same bar,
 *      SL is assumed hit first and closes the position at `sl`.
 *
 * 5. Only-while-playing rule:
 *    - When `REPLAY_ALLOW_TRADING_WHILE_PAUSED` is `false`, manual order placement,
 *      modification, closing, and cancellation require `isPlaying: true` (except
 *      `reason === 'session_end'` cleanup on replay exit).
 */
export class SimulatedReplayBroker {
  private readonly symbolSnapshot: ReplaySymbolSnapshot;
  private readonly volumeConstraints: TradeVolumeConstraints;
  private readonly conversionMode: SymbolConversionMode;
  private readonly pointSize: number;

  private overrides: ReplayBrokerOverrides;
  private balance: number;
  private quote: ReplayPriceQuote | null = null;
  private positions: SimulatedPosition[] = [];
  private pendingOrders: SimulatedPendingOrder[] = [];
  private closedTrades: SimulatedClosedTrade[] = [];
  private peakEquity: number;
  private maxDrawdown = 0;
  private maxDrawdownPercent = 0;
  private nextSeq = 1;

  constructor(
    symbolSnapshot: ReplaySymbolSnapshot,
    overrides?: Partial<ReplayBrokerOverrides>,
  ) {
    this.symbolSnapshot = sanitizeSnapshot(symbolSnapshot);
    this.volumeConstraints = resolveTradeVolumeConstraints({
      minVolume: this.symbolSnapshot.minVolume,
      maxVolume: this.symbolSnapshot.maxVolume,
      volumeStep: this.symbolSnapshot.volumeStep,
    });
    this.conversionMode = resolveSymbolConversionMode(
      this.symbolSnapshot.symbol,
      this.symbolSnapshot.accountCurrency,
    );
    this.pointSize = 10 ** -this.symbolSnapshot.digits;

    this.overrides = sanitizeOverrides(
      {
        initialBalance: DEFAULT_REPLAY_INITIAL_BALANCE,
        leverageOverride: null,
        spreadPointsOverride: null,
        commissionPerLotOverride: null,
      },
      overrides,
    );
    this.balance = this.overrides.initialBalance;
    this.peakEquity = this.overrides.initialBalance;
  }

  getOverrides(): ReplayBrokerOverrides {
    return { ...this.overrides };
  }

  getSymbolSnapshot(): ReplaySymbolSnapshot {
    return { ...this.symbolSnapshot };
  }

  getEffectiveSpreadPoints(): number {
    return this.overrides.spreadPointsOverride ?? this.symbolSnapshot.spreadPoints;
  }

  getEffectiveLeverage(): number {
    return this.overrides.leverageOverride ?? this.symbolSnapshot.leverage;
  }

  getEffectiveCommissionPerLot(): number {
    return this.overrides.commissionPerLotOverride ?? this.symbolSnapshot.commissionPerLot;
  }

  getQuote(): ReplayPriceQuote | null {
    return this.quote ? { ...this.quote } : null;
  }

  getPositions(): SimulatedPosition[] {
    return this.positions.map((position) => ({ ...position }));
  }

  getPendingOrders(): SimulatedPendingOrder[] {
    return this.pendingOrders.map((order) => ({ ...order }));
  }

  getClosedTrades(): SimulatedClosedTrade[] {
    return this.closedTrades.map((trade) => ({ ...trade }));
  }

  getMetrics(): SimulatedAccountMetrics {
    const margin = roundMoney(
      this.positions.reduce((sum, position) => sum + position.margin, 0),
    );
    const floatingPnL = roundMoney(
      this.positions.reduce((sum, position) => sum + position.unrealizedPnL, 0),
    );
    const realizedPnL = roundMoney(
      this.closedTrades.reduce((sum, trade) => sum + trade.realizedPnL, 0),
    );
    const balance = roundMoney(this.balance);
    const equity = roundMoney(this.balance + floatingPnL);
    const freeMargin = roundMoney(equity - margin);
    const marginLevel = margin > 0 ? roundMoney((equity / margin) * 100) : null;

    return {
      currency: this.symbolSnapshot.accountCurrency,
      initialBalance: this.overrides.initialBalance,
      balance,
      equity,
      margin,
      freeMargin,
      marginLevel,
      floatingPnL,
      realizedPnL,
      peakEquity: roundMoney(this.peakEquity),
      maxDrawdown: roundMoney(this.maxDrawdown),
      maxDrawdownPercent: roundMoney(this.maxDrawdownPercent),
    };
  }

  updateOverrides(next: Partial<ReplayBrokerOverrides>): void {
    const previousInitialBalance = this.overrides.initialBalance;
    this.overrides = sanitizeOverrides(this.overrides, next);

    const hasNoActivity = this.positions.length === 0 && this.closedTrades.length === 0;
    if (hasNoActivity && this.overrides.initialBalance !== previousInitialBalance) {
      this.balance = this.overrides.initialBalance;
      this.peakEquity = this.overrides.initialBalance;
      this.maxDrawdown = 0;
      this.maxDrawdownPercent = 0;
    }

    if (this.quote !== null) {
      const spreadPoints = this.getEffectiveSpreadPoints();
      const spread = spreadPoints * this.pointSize;
      this.quote = {
        ...this.quote,
        ask: this.roundPrice(this.quote.bid + spread),
        spreadPoints,
      };
    }

    for (const position of this.positions) {
      position.margin = this.computeMargin(position.volume, position.openPrice);
    }

    this.revaluePositions();
    this.updateDrawdown();
  }

  resetAccount(overrides?: Partial<ReplayBrokerOverrides>): void {
    if (overrides) {
      this.overrides = sanitizeOverrides(this.overrides, overrides);
    }
    this.balance = this.overrides.initialBalance;
    this.positions = [];
    this.pendingOrders = [];
    this.closedTrades = [];
    this.peakEquity = this.overrides.initialBalance;
    this.maxDrawdown = 0;
    this.maxDrawdownPercent = 0;

    if (this.quote !== null) {
      const spreadPoints = this.getEffectiveSpreadPoints();
      const spread = spreadPoints * this.pointSize;
      this.quote = {
        ...this.quote,
        ask: this.roundPrice(this.quote.bid + spread),
        spreadPoints,
      };
    }
  }

  /**
   * Seeds the initial replay quote from the starting bar without triggering
   * historical fills or SL/TP evaluations.
   */
  seedPrice(bar: Candle): void {
    const spreadPoints = this.getEffectiveSpreadPoints();
    const spread = spreadPoints * this.pointSize;
    const bid = this.roundPrice(bar.close);
    const ask = this.roundPrice(bar.close + spread);

    this.quote = {
      bid,
      ask,
      spreadPoints,
      timeSec: bar.time,
    };
    this.revaluePositions();
    this.updateDrawdown();
  }

  /**
   * Advances simulated broker state by one stepped base bar:
   * 1. Evaluates SL/TP on pre-existing open positions (conservative tie-break: SL wins).
   * 2. Evaluates pending orders for touch/gap fills (margin-checked).
   * 3. Marks all remaining open positions to market at end-of-bar Bid/Ask and updates drawdown.
   */
  syncFromBar(bar: Candle): {
    filledOrders: SimulatedPendingOrder[];
    closedBySlTp: SimulatedClosedTrade[];
  } {
    const spreadPoints = this.getEffectiveSpreadPoints();
    const spread = spreadPoints * this.pointSize;
    const bid = this.roundPrice(bar.close);
    const ask = this.roundPrice(bar.close + spread);
    const askOpen = this.roundPrice(bar.open + spread);
    const askHigh = this.roundPrice(bar.high + spread);
    const askLow = this.roundPrice(bar.low + spread);

    this.quote = {
      bid,
      ask,
      spreadPoints,
      timeSec: bar.time,
    };

    const closedBySlTp: SimulatedClosedTrade[] = [];
    const survivingPositions: SimulatedPosition[] = [];

    // Step 1: Evaluate SL/TP on positions open prior to this bar.
    for (const position of this.positions) {
      const slHit = position.sl !== null && (
        position.side === 'BUY'
          ? bar.low <= position.sl
          : askHigh >= position.sl
      );
      const tpHit = position.tp !== null && (
        position.side === 'BUY'
          ? bar.high >= position.tp
          : askLow <= position.tp
      );

      // Conservative tie-break: if both SL and TP are touched within one bar, SL wins.
      if (slHit && position.sl !== null) {
        const closed = this.finalizePositionClose(
          position,
          position.volume,
          position.sl,
          bar.time,
          'sl',
        );
        closedBySlTp.push(closed);
      } else if (tpHit && position.tp !== null) {
        const closed = this.finalizePositionClose(
          position,
          position.volume,
          position.tp,
          bar.time,
          'tp',
        );
        closedBySlTp.push(closed);
      } else {
        survivingPositions.push(position);
      }
    }

    this.positions = survivingPositions;
    this.revaluePositions();
    if (closedBySlTp.length > 0) {
      this.updateDrawdown();
    }

    // Step 2: Evaluate pending orders against the bar's [low, high] / [askLow, askHigh] range.
    const filledOrders: SimulatedPendingOrder[] = [];
    const remainingPending: SimulatedPendingOrder[] = [];

    for (const order of this.pendingOrders) {
      const fillPrice = this.resolvePendingFillPrice(order, bar, askOpen, askHigh, askLow);
      if (fillPrice === null) {
        remainingPending.push(order);
        continue;
      }

      const requiredMargin = this.computeMargin(order.volume, fillPrice);
      const metrics = this.getMetrics();
      if (metrics.freeMargin < requiredMargin) {
        remainingPending.push(order);
        continue;
      }

      const commission = this.computeCommission(order.volume);
      this.balance = roundMoney(this.balance - commission);
      const currentPrice = order.side === 'BUY' ? bid : ask;
      const newPosition: SimulatedPosition = {
        id: `sim-pos-${this.nextSeq++}`,
        symbol: this.symbolSnapshot.symbol,
        side: order.side,
        volume: order.volume,
        openPrice: fillPrice,
        currentPrice,
        openTimeSec: bar.time,
        sl: order.sl,
        tp: order.tp,
        commission,
        unrealizedPnL: this.computePnL(order.side, fillPrice, currentPrice, order.volume),
        margin: requiredMargin,
        digits: this.symbolSnapshot.digits,
        contractSize: this.symbolSnapshot.contractSize,
      };
      this.positions.push(newPosition);
      filledOrders.push({ ...order });
    }

    this.pendingOrders = remainingPending;

    // Step 3: Mark all open positions to market at bar close and update drawdown tracking.
    this.revaluePositions();
    this.updateDrawdown();

    return {
      filledOrders,
      closedBySlTp: closedBySlTp.map((trade) => ({ ...trade })),
    };
  }

  placeMarketOrder(params: {
    side: SimulatedSide;
    volume: number;
    sl?: number | null;
    tp?: number | null;
    isPlaying: boolean;
  }): SimulatedPosition {
    this.assertTradingAllowed(params.isPlaying);
    const quote = this.requireQuote();
    const volume = this.validateAndNormalizeVolume(params.volume);
    const sl = this.normalizeOptionalPrice(params.sl);
    const tp = this.normalizeOptionalPrice(params.tp);
    this.validateSlTpOrdering(params.side, sl, tp);

    const openPrice = params.side === 'BUY' ? quote.ask : quote.bid;
    const currentPrice = params.side === 'BUY' ? quote.bid : quote.ask;
    const requiredMargin = this.computeMargin(volume, openPrice);
    const metrics = this.getMetrics();
    if (metrics.freeMargin < requiredMargin) {
      throw new Error('Insufficient free margin for simulated order');
    }

    // Debit opening commission immediately from balance (RTX5/MT5 convention).
    const commission = this.computeCommission(volume);
    this.balance = roundMoney(this.balance - commission);

    const position: SimulatedPosition = {
      id: `sim-pos-${this.nextSeq++}`,
      symbol: this.symbolSnapshot.symbol,
      side: params.side,
      volume,
      openPrice,
      currentPrice,
      openTimeSec: quote.timeSec,
      sl,
      tp,
      commission,
      unrealizedPnL: this.computePnL(params.side, openPrice, currentPrice, volume),
      margin: requiredMargin,
      digits: this.symbolSnapshot.digits,
      contractSize: this.symbolSnapshot.contractSize,
    };

    this.positions.push(position);
    this.updateDrawdown();
    return { ...position };
  }

  placePendingOrder(params: {
    type: SimulatedPendingOrderType;
    volume: number;
    price: number;
    sl?: number | null;
    tp?: number | null;
    isPlaying: boolean;
  }): SimulatedPendingOrder {
    this.assertTradingAllowed(params.isPlaying);
    const volume = this.validateAndNormalizeVolume(params.volume);
    const validPrice = toPositiveFinite(params.price);
    if (validPrice === undefined) {
      throw new Error('Pending order price must be a positive number');
    }
    const price = this.roundPrice(validPrice);
    const side = sideForPendingOrderType(params.type);
    const sl = this.normalizeOptionalPrice(params.sl);
    const tp = this.normalizeOptionalPrice(params.tp);
    this.validateSlTpOrdering(side, sl, tp);

    const order: SimulatedPendingOrder = {
      id: `sim-ord-${this.nextSeq++}`,
      symbol: this.symbolSnapshot.symbol,
      type: params.type,
      side,
      volume,
      price,
      sl,
      tp,
      createdTimeSec: this.quote?.timeSec ?? 0,
      digits: this.symbolSnapshot.digits,
    };

    this.pendingOrders.push(order);
    return { ...order };
  }

  modifyPosition(
    positionId: string,
    params: { sl?: number | null; tp?: number | null; isPlaying: boolean },
  ): SimulatedPosition {
    this.assertTradingAllowed(params.isPlaying);
    const position = this.positions.find((candidate) => candidate.id === positionId);
    if (!position) {
      throw new Error(`Simulated position not found: ${positionId}`);
    }

    const nextSl = params.sl !== undefined ? this.normalizeOptionalPrice(params.sl) : position.sl;
    const nextTp = params.tp !== undefined ? this.normalizeOptionalPrice(params.tp) : position.tp;
    this.validateSlTpOrdering(position.side, nextSl, nextTp);

    position.sl = nextSl;
    position.tp = nextTp;
    return { ...position };
  }

  closePosition(
    positionId: string,
    params: { volume?: number; isPlaying: boolean; reason?: 'manual' | 'session_end' },
  ): SimulatedClosedTrade {
    const reason = params.reason ?? 'manual';
    if (reason !== 'session_end') {
      this.assertTradingAllowed(params.isPlaying);
    }

    const quote = this.requireQuote();
    const index = this.positions.findIndex((candidate) => candidate.id === positionId);
    if (index === -1) {
      throw new Error(`Simulated position not found: ${positionId}`);
    }

    const position = this.positions[index];
    const tolerance = 1 / (10 ** (this.volumeConstraints.precision + 2));
    let closeVolume = position.volume;
    let isFullClose = true;

    if (params.volume !== undefined) {
      if (!Number.isFinite(params.volume) || params.volume <= 0) {
        throw new Error('Close volume must be a positive number');
      }
      if (params.volume >= position.volume - tolerance) {
        closeVolume = position.volume;
        isFullClose = true;
      } else {
        const normalizedClose = this.validateAndNormalizeVolume(params.volume);
        if (normalizedClose >= position.volume - tolerance) {
          closeVolume = position.volume;
          isFullClose = true;
        } else {
          const remainingVolume = Number(
            (position.volume - normalizedClose).toFixed(this.volumeConstraints.precision),
          );
          if (remainingVolume < this.volumeConstraints.min - tolerance) {
            throw new Error(
              `Remaining volume ${remainingVolume} would be below minimum ${this.volumeConstraints.min}`,
            );
          }
          closeVolume = normalizedClose;
          isFullClose = false;
        }
      }
    }

    const closePrice = position.side === 'BUY' ? quote.bid : quote.ask;
    const closedTrade = this.finalizePositionClose(
      position,
      closeVolume,
      closePrice,
      quote.timeSec,
      reason,
      isFullClose,
    );

    if (isFullClose) {
      this.positions.splice(index, 1);
    } else {
      position.volume = Number(
        (position.volume - closeVolume).toFixed(this.volumeConstraints.precision),
      );
      position.commission = roundMoney(Math.max(0, position.commission - closedTrade.commission));
      position.margin = this.computeMargin(position.volume, position.openPrice);
      position.currentPrice = closePrice;
      position.unrealizedPnL = this.computePnL(
        position.side,
        position.openPrice,
        closePrice,
        position.volume,
      );
    }

    this.updateDrawdown();
    return { ...closedTrade };
  }

  closeAllPositions(params: {
    isPlaying: boolean;
    reason?: 'manual' | 'session_end';
  }): SimulatedClosedTrade[] {
    const reason = params.reason ?? 'manual';
    if (reason !== 'session_end') {
      this.assertTradingAllowed(params.isPlaying);
    }
    if (this.positions.length === 0) return [];

    const ids = this.positions.map((position) => position.id);
    return ids.map((positionId) => this.closePosition(positionId, {
      isPlaying: params.isPlaying,
      reason,
    }));
  }

  modifyPendingOrder(
    orderId: string,
    params: { price?: number; sl?: number | null; tp?: number | null; isPlaying: boolean },
  ): SimulatedPendingOrder {
    this.assertTradingAllowed(params.isPlaying);
    const order = this.pendingOrders.find((candidate) => candidate.id === orderId);
    if (!order) {
      throw new Error(`Simulated pending order not found: ${orderId}`);
    }

    let nextPrice = order.price;
    if (params.price !== undefined) {
      const validPrice = toPositiveFinite(params.price);
      if (validPrice === undefined) {
        throw new Error('Pending order price must be a positive number');
      }
      nextPrice = this.roundPrice(validPrice);
    }

    const nextSl = params.sl !== undefined ? this.normalizeOptionalPrice(params.sl) : order.sl;
    const nextTp = params.tp !== undefined ? this.normalizeOptionalPrice(params.tp) : order.tp;
    this.validateSlTpOrdering(order.side, nextSl, nextTp);

    order.price = nextPrice;
    order.sl = nextSl;
    order.tp = nextTp;
    return { ...order };
  }

  cancelPendingOrder(orderId: string, params: { isPlaying: boolean }): boolean {
    this.assertTradingAllowed(params.isPlaying);
    const index = this.pendingOrders.findIndex((candidate) => candidate.id === orderId);
    if (index === -1) return false;
    this.pendingOrders.splice(index, 1);
    return true;
  }

  buildSessionSummary(): ReplaySessionSummary {
    const metrics = this.getMetrics();
    const totalTrades = this.closedTrades.length;
    const winningTrades = this.closedTrades.filter((trade) => trade.realizedPnL > 0).length;
    const losingTrades = this.closedTrades.filter((trade) => trade.realizedPnL < 0).length;
    const winRatePercent = totalTrades > 0
      ? roundMoney((winningTrades / totalTrades) * 100)
      : 0;
    const grossProfit = roundMoney(
      this.closedTrades.reduce((sum, trade) => sum + (trade.realizedPnL > 0 ? trade.realizedPnL : 0), 0),
    );
    const grossLoss = roundMoney(
      this.closedTrades.reduce((sum, trade) => sum + (trade.realizedPnL < 0 ? Math.abs(trade.realizedPnL) : 0), 0),
    );
    const profitFactor = grossLoss > 0
      ? roundMoney(grossProfit / grossLoss)
      : grossProfit > 0
        ? Number.POSITIVE_INFINITY
        : null;
    const totalCommission = roundMoney(
      this.closedTrades.reduce((sum, trade) => sum + (Number.isFinite(trade.commission) ? trade.commission : 0), 0)
      + this.positions.reduce((sum, pos) => sum + (Number.isFinite(pos.commission) ? pos.commission : 0), 0),
    );
    const netPnL = roundMoney(metrics.equity - metrics.initialBalance);

    return {
      symbol: this.symbolSnapshot.symbol,
      currency: metrics.currency,
      initialBalance: metrics.initialBalance,
      finalBalance: metrics.balance,
      finalEquity: metrics.equity,
      totalTrades,
      winningTrades,
      losingTrades,
      winRatePercent,
      netPnL,
      realizedPnL: metrics.realizedPnL,
      floatingPnL: metrics.floatingPnL,
      grossProfit,
      grossLoss,
      profitFactor,
      totalCommission,
      maxDrawdown: metrics.maxDrawdown,
      maxDrawdownPercent: metrics.maxDrawdownPercent,
      openPositionsAtExit: this.positions.length,
    };
  }

  private assertTradingAllowed(isPlaying: boolean): void {
    if (!isReplayTradingWhilePausedAllowed() && !isPlaying) {
      throw new Error(TRADING_PAUSED_ERROR_MESSAGE);
    }
  }

  private requireQuote(): ReplayPriceQuote {
    if (!this.quote) {
      throw new Error('No replay price quote available');
    }
    return this.quote;
  }

  private roundPrice(price: number): number {
    return Number(price.toFixed(this.symbolSnapshot.digits));
  }

  private normalizeOptionalPrice(value: number | null | undefined): number | null {
    if (value === null || value === undefined) return null;
    const valid = toPositiveFinite(value);
    if (valid === undefined) {
      throw new Error('SL/TP price must be a positive number');
    }
    return this.roundPrice(valid);
  }

  private validateSlTpOrdering(
    side: SimulatedSide,
    sl: number | null,
    tp: number | null,
  ): void {
    if (sl === null || tp === null) return;
    if (side === 'BUY' && sl >= tp) {
      throw new Error('Stop Loss must be below Take Profit for BUY orders');
    }
    if (side === 'SELL' && sl <= tp) {
      throw new Error('Stop Loss must be above Take Profit for SELL orders');
    }
  }

  private validateAndNormalizeVolume(rawVolume: number): number {
    if (!Number.isFinite(rawVolume) || rawVolume <= 0) {
      throw new Error('Order volume must be a positive number');
    }
    const tolerance = 1 / (10 ** (this.volumeConstraints.precision + 2));
    if (rawVolume < this.volumeConstraints.min - tolerance) {
      throw new Error(
        `Order volume ${rawVolume} is below minimum ${this.volumeConstraints.min}`,
      );
    }
    if (
      this.volumeConstraints.max !== undefined
      && rawVolume > this.volumeConstraints.max + tolerance
    ) {
      throw new Error(
        `Order volume ${rawVolume} exceeds maximum ${this.volumeConstraints.max}`,
      );
    }

    const normalized = normalizeTradeVolume(rawVolume, this.volumeConstraints);
    if (normalized < this.volumeConstraints.min - tolerance) {
      throw new Error(
        `Order volume ${rawVolume} is below minimum ${this.volumeConstraints.min}`,
      );
    }
    return normalized;
  }

  private computeCommission(volume: number): number {
    return roundMoney(volume * this.getEffectiveCommissionPerLot());
  }

  private computePnL(
    side: SimulatedSide,
    openPrice: number,
    closePrice: number,
    volume: number,
  ): number {
    const direction = side === 'BUY' ? 1 : -1;
    const raw = (
      (closePrice - openPrice)
      * direction
      * volume
      * this.symbolSnapshot.contractSize
    ) / this.symbolSnapshot.lotDivisor;

    if (!Number.isFinite(raw)) return 0;

    if (this.conversionMode === 'base_account') {
      return closePrice > 0 ? roundMoney(raw / closePrice) : 0;
    }

    if (this.conversionMode === 'cross') {
      const rate = this.symbolSnapshot.quoteToAccountRate ?? 1;
      return roundMoney(raw * rate);
    }

    return roundMoney(raw);
  }

  private computeMargin(volume: number, openPrice: number): number {
    const leverage = this.getEffectiveLeverage();
    if (!Number.isFinite(leverage) || leverage <= 0) return 0;

    let conversion = 1;
    if (this.conversionMode === 'base_account') {
      conversion = openPrice > 0 ? 1 / openPrice : 0;
    } else if (this.conversionMode === 'cross') {
      conversion = this.symbolSnapshot.quoteToAccountRate ?? 1;
    }

    const margin = (
      volume
      * this.symbolSnapshot.contractSize
      * openPrice
      * conversion
    ) / (this.symbolSnapshot.lotDivisor * leverage);

    return Number.isFinite(margin) ? roundMoney(margin) : 0;
  }

  private resolvePendingFillPrice(
    order: SimulatedPendingOrder,
    bar: Candle,
    askOpen: number,
    askHigh: number,
    askLow: number,
  ): number | null {
    switch (order.type) {
      case 'BUY_LIMIT':
        if (askLow > order.price) return null;
        return askOpen <= order.price ? askOpen : order.price;
      case 'SELL_LIMIT':
        if (bar.high < order.price) return null;
        return bar.open >= order.price ? this.roundPrice(bar.open) : order.price;
      case 'BUY_STOP':
        if (askHigh < order.price) return null;
        return askOpen >= order.price ? askOpen : order.price;
      case 'SELL_STOP':
        if (bar.low > order.price) return null;
        return bar.open <= order.price ? this.roundPrice(bar.open) : order.price;
    }
  }

  private finalizePositionClose(
    position: SimulatedPosition,
    closeVolume: number,
    closePrice: number,
    closeTimeSec: number,
    closeReason: SimulatedClosedTrade['closeReason'],
    isFullClose = true,
  ): SimulatedClosedTrade {
    const roundedClosePrice = this.roundPrice(closePrice);
    const grossPnL = this.computePnL(
      position.side,
      position.openPrice,
      roundedClosePrice,
      closeVolume,
    );
    const tradeCommission = isFullClose
      ? roundMoney(position.commission)
      : roundMoney(position.commission * (closeVolume / position.volume));
    const realizedPnL = roundMoney(grossPnL - tradeCommission);

    // Opening commission was already debited on open; closing settles gross price P&L into balance.
    this.balance = roundMoney(this.balance + grossPnL);

    const closedTrade: SimulatedClosedTrade = {
      id: `sim-trd-${this.nextSeq++}`,
      positionId: position.id,
      symbol: position.symbol,
      side: position.side,
      volume: closeVolume,
      openPrice: position.openPrice,
      closePrice: roundedClosePrice,
      openTimeSec: position.openTimeSec,
      closeTimeSec,
      closeReason,
      commission: tradeCommission,
      realizedPnL,
      digits: position.digits,
    };

    this.closedTrades.push(closedTrade);
    return closedTrade;
  }

  private revaluePositions(): void {
    if (!this.quote) return;
    for (const position of this.positions) {
      const currentPrice = position.side === 'BUY' ? this.quote.bid : this.quote.ask;
      position.currentPrice = currentPrice;
      position.unrealizedPnL = this.computePnL(
        position.side,
        position.openPrice,
        currentPrice,
        position.volume,
      );
    }
  }

  private updateDrawdown(): void {
    const floatingPnL = this.positions.reduce(
      (sum, position) => sum + position.unrealizedPnL,
      0,
    );
    const equity = roundMoney(this.balance + floatingPnL);

    if (equity > this.peakEquity) {
      this.peakEquity = equity;
    }

    const drawdown = Math.max(0, this.peakEquity - equity);
    if (drawdown > this.maxDrawdown) {
      this.maxDrawdown = roundMoney(drawdown);
    }

    const drawdownPercent = this.peakEquity > 0
      ? (drawdown / this.peakEquity) * 100
      : 0;
    if (drawdownPercent > this.maxDrawdownPercent) {
      this.maxDrawdownPercent = roundMoney(drawdownPercent);
    }
  }
}
