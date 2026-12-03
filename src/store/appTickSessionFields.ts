import { getCanonicalTickTimestamp } from '../utils/liveTickSemantics';
import type { QuoteTradingStatus } from '../utils/quoteTradingStatus';

type DailyChangeTimedTick = {
  timestamp: number;
  sourceTimestamp?: number;
  dailyChange?: number;
  dailyChangeSourceTimestamp?: number;
};

type LastTimedTick = {
  timestamp: number;
  sourceTimestamp?: number;
  last?: number;
  lastSourceTimestamp?: number;
};

type TradingStatusTimedTick = {
  timestamp: number;
  sourceTimestamp?: number;
  tradingStatus?: QuoteTradingStatus;
};

type SessionRangeAndAnchorsTick = {
  timestamp: number;
  sourceTimestamp?: number;
  open?: number;
  close?: number;
  high?: number;
  low?: number;
  high24h?: number;
  low24h?: number;
  bidHigh?: number;
  bidLow?: number;
  askHigh?: number;
  askLow?: number;
};

const readPositiveSessionNumber = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
);

const maxPositive = (...values: unknown[]): number | undefined => {
  let best: number | undefined;
  for (const raw of values) {
    const value = readPositiveSessionNumber(raw);
    if (value !== undefined && (best === undefined || value > best)) best = value;
  }
  return best;
};

const minPositive = (...values: unknown[]): number | undefined => {
  let best: number | undefined;
  for (const raw of values) {
    const value = readPositiveSessionNumber(raw);
    if (value !== undefined && (best === undefined || value < best)) best = value;
  }
  return best;
};

const UTC_QUOTE_DAY_MS = 24 * 60 * 60 * 1_000;

/** Returns the broker event that owns the tick's Daily Change value. */
export const getDailyChangeAuthorityTimestamp = (tick: DailyChangeTimedTick): number | null => {
  if (typeof tick.dailyChange !== 'number' || !Number.isFinite(tick.dailyChange)) return null;
  if (
    typeof tick.dailyChangeSourceTimestamp === 'number'
    && Number.isFinite(tick.dailyChangeSourceTimestamp)
    && tick.dailyChangeSourceTimestamp > 0
  ) {
    return tick.dailyChangeSourceTimestamp;
  }
  const timestamp = getCanonicalTickTimestamp(tick);
  return timestamp !== null && timestamp > 0 ? timestamp : null;
};

const belongsToSelectedQuoteDay = (
  authorityTimestamp: number | null,
  selected: DailyChangeTimedTick,
): authorityTimestamp is number => {
  const selectedTimestamp = getCanonicalTickTimestamp(selected);
  return authorityTimestamp !== null
    && selectedTimestamp !== null
    && selectedTimestamp > 0
    && Math.floor(authorityTimestamp / UTC_QUOTE_DAY_MS)
      === Math.floor(selectedTimestamp / UTC_QUOTE_DAY_MS);
};

/**
 * Sparse quotes omit optional metadata. Preserve Daily Change only while the
 * selected quote remains in the same inferred UTC quote day; broker/account
 * changes clear the owning stores through resetLiveMarketDataSession.
 */
export const retainSameQuoteDayDailyChange = <T extends DailyChangeTimedTick>(
  candidate: DailyChangeTimedTick | undefined,
  selected: T,
): T => {
  const selectedAuthority = getDailyChangeAuthorityTimestamp(selected);
  const candidateAuthority = candidate ? getDailyChangeAuthorityTimestamp(candidate) : null;
  const selectedIsUsable = belongsToSelectedQuoteDay(selectedAuthority, selected);
  const candidateIsUsable = candidate !== undefined
    && belongsToSelectedQuoteDay(candidateAuthority, selected);

  const useCandidate = candidateIsUsable
    && (!selectedIsUsable || candidateAuthority > selectedAuthority);
  const chosen = useCandidate ? candidate : selectedIsUsable ? selected : undefined;
  const chosenAuthority = useCandidate ? candidateAuthority : selectedIsUsable ? selectedAuthority : null;

  if (chosen && chosenAuthority !== null) {
    if (
      selected.dailyChange === chosen.dailyChange
      && selected.dailyChangeSourceTimestamp === chosenAuthority
    ) return selected;
    return {
      ...selected,
      dailyChange: chosen.dailyChange,
      dailyChangeSourceTimestamp: chosenAuthority,
    };
  }

  if (selected.dailyChange === undefined && selected.dailyChangeSourceTimestamp === undefined) {
    return selected;
  }
  const withoutDailyChange = { ...selected };
  delete withoutDailyChange.dailyChange;
  delete withoutDailyChange.dailyChangeSourceTimestamp;
  return withoutDailyChange;
};

/** Returns the broker event that owns the tick's exchange Last value. */
export const getLastAuthorityTimestamp = (tick: LastTimedTick): number | null => {
  if (typeof tick.last !== 'number' || !Number.isFinite(tick.last) || tick.last <= 0) return null;
  if (
    typeof tick.lastSourceTimestamp === 'number'
    && Number.isFinite(tick.lastSourceTimestamp)
    && tick.lastSourceTimestamp > 0
  ) {
    return tick.lastSourceTimestamp;
  }
  const timestamp = getCanonicalTickTimestamp(tick);
  return timestamp !== null && timestamp > 0 ? timestamp : null;
};

/** Preserve a real exchange Last only inside the selected quote's UTC day. */
export const retainSameQuoteDayLast = <T extends LastTimedTick>(
  candidate: LastTimedTick | undefined,
  selected: T,
): T => {
  const selectedAuthority = getLastAuthorityTimestamp(selected);
  const candidateAuthority = candidate ? getLastAuthorityTimestamp(candidate) : null;
  const selectedIsUsable = belongsToSelectedQuoteDay(selectedAuthority, selected);
  const candidateIsUsable = candidate !== undefined
    && belongsToSelectedQuoteDay(candidateAuthority, selected);
  const useCandidate = candidateIsUsable
    && (!selectedIsUsable || candidateAuthority > selectedAuthority);
  const chosen = useCandidate ? candidate : selectedIsUsable ? selected : undefined;
  const chosenAuthority = useCandidate ? candidateAuthority : selectedIsUsable ? selectedAuthority : null;

  if (chosen && chosenAuthority !== null) {
    if (selected.last === chosen.last && selected.lastSourceTimestamp === chosenAuthority) return selected;
    return {
      ...selected,
      last: chosen.last,
      lastSourceTimestamp: chosenAuthority,
    };
  }

  if (selected.last === undefined && selected.lastSourceTimestamp === undefined) return selected;
  const withoutLast = { ...selected };
  delete withoutLast.last;
  delete withoutLast.lastSourceTimestamp;
  return withoutLast;
};

export const retainSameQuoteDayTradingStatus = <T extends TradingStatusTimedTick>(
  candidate: TradingStatusTimedTick | undefined,
  selected: T,
): T => {
  if (selected.tradingStatus !== undefined || candidate?.tradingStatus === undefined) {
    return selected;
  }
  const candidateAuthority = getCanonicalTickTimestamp(candidate);
  if (!belongsToSelectedQuoteDay(candidateAuthority, selected)) {
    return selected;
  }
  return {
    ...selected,
    tradingStatus: candidate.tradingStatus,
    ...(selected.sourceTimestamp === undefined && candidate.sourceTimestamp !== undefined
      ? { sourceTimestamp: candidate.sourceTimestamp }
      : {}),
  };
};

export const retainSameQuoteDaySessionRangeAndAnchors = <T extends SessionRangeAndAnchorsTick>(
  candidate: SessionRangeAndAnchorsTick | undefined,
  selected: T,
): T => {
  if (!candidate) return selected;
  if (candidate.sourceTimestamp !== undefined && !belongsToSelectedQuoteDay(candidate.sourceTimestamp, selected)) {
    return selected;
  }
  const candidateTimestamp = getCanonicalTickTimestamp(candidate);
  if (candidateTimestamp !== null && !belongsToSelectedQuoteDay(candidateTimestamp, selected)) {
    return selected;
  }

  const nextOpen = readPositiveSessionNumber(selected.open) ?? readPositiveSessionNumber(candidate.open);
  const nextClose = readPositiveSessionNumber(selected.close) ?? readPositiveSessionNumber(candidate.close);
  const nextHigh = maxPositive(selected.high, candidate.high);
  const nextLow = minPositive(selected.low, candidate.low);
  const nextHigh24h = maxPositive(selected.high24h, candidate.high24h);
  const nextLow24h = minPositive(selected.low24h, candidate.low24h);
  const hasBidHigh = readPositiveSessionNumber(selected.bidHigh) !== undefined || readPositiveSessionNumber(candidate.bidHigh) !== undefined;
  const hasBidLow = readPositiveSessionNumber(selected.bidLow) !== undefined || readPositiveSessionNumber(candidate.bidLow) !== undefined;
  const nextBidHigh = hasBidHigh ? maxPositive(selected.bidHigh, candidate.bidHigh, candidate.high, selected.high) : undefined;
  const nextBidLow = hasBidLow ? minPositive(selected.bidLow, candidate.bidLow, candidate.low, selected.low) : undefined;
  const nextAskHigh = maxPositive(selected.askHigh, candidate.askHigh);
  const nextAskLow = minPositive(selected.askLow, candidate.askLow);

  if (
    nextOpen === selected.open
    && nextClose === selected.close
    && nextHigh === selected.high
    && nextLow === selected.low
    && nextHigh24h === selected.high24h
    && nextLow24h === selected.low24h
    && nextBidHigh === selected.bidHigh
    && nextBidLow === selected.bidLow
    && nextAskHigh === selected.askHigh
    && nextAskLow === selected.askLow
  ) {
    return selected;
  }

  return {
    ...selected,
    ...(nextOpen !== undefined ? { open: nextOpen } : {}),
    ...(nextClose !== undefined ? { close: nextClose } : {}),
    ...(nextHigh !== undefined ? { high: nextHigh } : {}),
    ...(nextLow !== undefined ? { low: nextLow } : {}),
    ...(nextHigh24h !== undefined ? { high24h: nextHigh24h } : {}),
    ...(nextLow24h !== undefined ? { low24h: nextLow24h } : {}),
    ...(nextBidHigh !== undefined ? { bidHigh: nextBidHigh } : {}),
    ...(nextBidLow !== undefined ? { bidLow: nextBidLow } : {}),
    ...(nextAskHigh !== undefined ? { askHigh: nextAskHigh } : {}),
    ...(nextAskLow !== undefined ? { askLow: nextAskLow } : {}),
  };
};

export const retainSameQuoteDayDisplayFields = <
  T extends DailyChangeTimedTick & LastTimedTick & TradingStatusTimedTick & SessionRangeAndAnchorsTick,
>(
  candidate: (DailyChangeTimedTick & LastTimedTick & TradingStatusTimedTick & SessionRangeAndAnchorsTick) | undefined,
  selected: T,
): T => retainSameQuoteDaySessionRangeAndAnchors(
  candidate,
  retainSameQuoteDayTradingStatus(
    candidate,
    retainSameQuoteDayLast(candidate, retainSameQuoteDayDailyChange(candidate, selected)),
  ),
);
