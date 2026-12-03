import type { Candle, ChartType, Timeframe } from '../../types/chart';

export type ReplayStatus =
  | 'idle'
  | 'selecting'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'error';

export type ReplaySpeed = 0.1 | 0.25 | 0.5 | 1 | 2 | 3 | 5 | 10 | 30;

export const REPLAY_SPEED_OPTIONS: readonly ReplaySpeed[] = [0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 30];

export type ReplayToolbarMode = 'docked' | 'floating';

export type ReplayUpdateInterval =
  | 'auto'
  | 'M1'
  | 'M3'
  | 'M5'
  | 'M15'
  | 'M30'
  | 'H1'
  | 'H4'
  | 'D1';

export type ReplayStartMode =
  | 'bar'
  | 'date'
  | 'first-available'
  | 'random';

export type ReplayBaseTimeframe = 'M1' | 'D1';

export interface ReplaySavedSession {
  version: 1;
  symbol: string;
  timeframe: Timeframe;
  cursorSec: number;
  status: 'paused' | 'ready';
  speed: ReplaySpeed;
  updateInterval: ReplayUpdateInterval;
  autoSelectInterval: boolean;
  savedAtMs: number;
}

export interface ReplayNotice {
  id: number;
  kind: 'info' | 'warning' | 'error';
  message: string;
  placement?: 'top' | 'bottom-left';
}

export interface ReplaySymbolSnapshot {
  symbol: string;
  digits: number;
  tickSize: number;
  contractSize: number;
  minVolume: number;
  maxVolume: number | undefined;
  volumeStep: number;
  stopsLevel: number;
  /** Inherited broker spread in points (e.g. 20 points on 5-digit EURUSD = 0.00020). */
  spreadPoints: number;
  /** Inherited commission per 1.00 standard lot (in account currency). */
  commissionPerLot: number;
  /** Inherited account leverage (e.g. 100 for 1:100). */
  leverage: number;
  accountCurrency: string;
  lotDivisor: number;
  /** Optional FX rate to convert quote currency to account currency for crosses. */
  quoteToAccountRate?: number;
}

export interface ReplayBrokerOverrides {
  /** Initial simulated balance in account currency (default 10,000). */
  initialBalance: number;
  /** Optional leverage override; null inherits account leverage. */
  leverageOverride: number | null;
  /** Optional spread override in points; null inherits live/spec spread. */
  spreadPointsOverride: number | null;
  /** Optional commission override per standard lot; null inherits spec commission. */
  commissionPerLotOverride: number | null;
}

export type SimulatedSide = 'BUY' | 'SELL';

export type SimulatedPendingOrderType =
  | 'BUY_LIMIT'
  | 'SELL_LIMIT'
  | 'BUY_STOP'
  | 'SELL_STOP';

export interface SimulatedPosition {
  id: string;
  symbol: string;
  side: SimulatedSide;
  volume: number;
  openPrice: number;
  currentPrice: number;
  openTimeSec: number;
  sl: number | null;
  tp: number | null;
  commission: number;
  unrealizedPnL: number;
  margin: number;
  digits: number;
  contractSize: number;
}

export interface SimulatedPendingOrder {
  id: string;
  symbol: string;
  type: SimulatedPendingOrderType;
  side: SimulatedSide;
  volume: number;
  price: number;
  sl: number | null;
  tp: number | null;
  createdTimeSec: number;
  digits: number;
}

export interface SimulatedClosedTrade {
  id: string;
  positionId: string;
  symbol: string;
  side: SimulatedSide;
  volume: number;
  openPrice: number;
  closePrice: number;
  openTimeSec: number;
  closeTimeSec: number;
  closeReason: 'manual' | 'sl' | 'tp' | 'session_end';
  commission: number;
  realizedPnL: number;
  digits: number;
}

export interface SimulatedAccountMetrics {
  currency: string;
  initialBalance: number;
  balance: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevel: number | null;
  floatingPnL: number;
  realizedPnL: number;
  peakEquity: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
}

export interface ReplaySessionSummary {
  symbol: string;
  timeframe?: Timeframe;
  currency: string;
  initialBalance: number;
  finalBalance: number;
  finalEquity: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePercent: number;
  netPnL: number;
  realizedPnL?: number;
  floatingPnL?: number;
  grossProfit?: number;
  grossLoss?: number;
  profitFactor?: number | null;
  totalCommission?: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  openPositionsAtExit: number;
}

export interface ReplayPriceQuote {
  bid: number;
  ask: number;
  spreadPoints: number;
  timeSec: number;
}

export interface ReplayHistoryFetcher {
  fetchCandles: (options: {
    symbol: string;
    timeframe: ReplayBaseTimeframe | Timeframe;
    from?: number;
    to?: number;
    limit?: number;
    signal?: AbortSignal;
  }) => Promise<Candle[]>;
}

export interface ReplayChartSnapshot {
  panelId: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  visibleRange: { from: number; to: number } | null;
}

export interface ReplayDataOutput {
  candles: Candle[];
  latestCandle: Candle | null;
  cursorSec: number;
  incremental: boolean;
}
