import type { CandleHistoryCandle } from './candleHistory';
import { normalizeBrokerTimestampSeconds } from './brokerStreamSemantics';
import { readDailyChangeLastPrice } from './dailyChange';
import { resolveDailyChangePriceMode } from '../services/dailyChangePriceModeRegistry';
import { getRawQuoteSides, type SpreadMarkupQuoteTag } from './spreadMarkup';
import { getTimeframePeriodSeconds, type BoundaryTimeframe } from './timeframeBoundary';

type LiveQuote = {
  symbol: string;
  bid: number;
  ask: number;
  last?: number;
  last_price?: number;
  lastPrice?: number;
  chart_mode?: unknown;
  chartMode?: unknown;
  sourceTimestamp?: number;
} & SpreadMarkupQuoteTag;

type ChartTickQuoteLike = {
  symbol?: string;
  bid?: unknown;
  ask?: unknown;
  last?: unknown;
  last_price?: unknown;
  lastPrice?: unknown;
  chart_mode?: unknown;
  chartMode?: unknown;
} & SpreadMarkupQuoteTag;

/** Chart candle source price: raw Last when ChartMode === 'last', else raw Bid (falling back to Ask). */
export const resolveRawChartTickPrice = (
  quote: ChartTickQuoteLike | null | undefined,
  symbol: string,
): number | undefined => {
  if (!quote) return undefined;
  if (resolveDailyChangePriceMode(quote, symbol) === 'last') {
    const lastPrice = readDailyChangeLastPrice(quote);
    if (lastPrice !== undefined && Number.isFinite(lastPrice) && lastPrice > 0) return lastPrice;
  }
  const rawSides = getRawQuoteSides(quote);
  const rawBid = Number(rawSides?.bid ?? quote.bid);
  if (Number.isFinite(rawBid) && rawBid > 0) return rawBid;
  const rawAsk = Number(rawSides?.ask ?? quote.ask);
  return Number.isFinite(rawAsk) && rawAsk > 0 ? rawAsk : undefined;
};

/** Forming chart Close follows the exact raw Bid (or Last when ChartMode === 'last'); completed broker OHLC stays authoritative. */
export const resolveFormingCandleLiveClose = <T extends CandleHistoryCandle>(
  candle: T,
  quote: LiveQuote | undefined,
  symbol: string,
  timeframe: BoundaryTimeframe,
  boundaryOffsetSeconds = 0,
): T => {
  if (candle.closed === true || quote?.symbol.trim().toUpperCase() !== symbol.trim().toUpperCase()) return candle;
  const time = normalizeBrokerTimestampSeconds(quote.sourceTimestamp);
  const rawSides = getRawQuoteSides(quote);
  const isLastMode = resolveDailyChangePriceMode(quote, symbol) === 'last';
  const lastPrice = isLastMode ? readDailyChangeLastPrice(quote) : undefined;
  const rawPrice = lastPrice !== undefined && Number.isFinite(lastPrice) && lastPrice > 0
    ? lastPrice
    : rawSides?.bid;
  if (time === undefined || rawPrice === undefined || !Number.isFinite(rawPrice) || rawPrice <= 0) return candle;
  const period = getTimeframePeriodSeconds(time, timeframe, boundaryOffsetSeconds);
  if (period?.startTime !== candle.time) return candle;
  return { ...candle, close: rawPrice, high: Math.max(candle.high, rawPrice), low: Math.min(candle.low, rawPrice) };
};
