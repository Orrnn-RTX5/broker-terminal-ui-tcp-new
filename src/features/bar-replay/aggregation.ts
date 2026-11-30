import type { Candle, Timeframe } from '../../types/chart';
import {
  alignTimeframeBoundarySeconds,
  getTimeframePeriodSeconds,
  TIMEFRAME_SECONDS,
} from '../../utils/timeframeBoundary';
import type { ReplayBaseTimeframe, ReplayUpdateInterval } from './types';

const SUPPORTED_CHART_TYPES = new Set<string>([
  'candlestick',
  'bar',
  'line',
  'area',
  'hollow_candlestick',
  'heikin_ashi',
]);

const UNSUPPORTED_NON_TIME_CHART_TYPES = new Set<string>([
  'renko',
  'kagi',
  'point_and_figure',
  'pnf',
  'line_break',
  'range',
]);

/** Formula / spread expression detector (e.g. `AAPL/MSFT`, `XAUUSD-XAGUSD`, `100*EURUSD`). */
const FORMULA_SYMBOL_PATTERN = /[+\-*/=()\s]/;

export const UPDATE_INTERVAL_SECONDS: Readonly<Record<Exclude<ReplayUpdateInterval, 'auto'>, number>> = {
  M1: 60,
  M3: 3 * 60,
  M5: 5 * 60,
  M15: 15 * 60,
  M30: 30 * 60,
  H1: 60 * 60,
  H4: 4 * 60 * 60,
  D1: 24 * 60 * 60,
};

export const ORDERED_UPDATE_INTERVALS: readonly Exclude<ReplayUpdateInterval, 'auto'>[] = [
  'M1',
  'M3',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
  'D1',
];

export const isChartTypeSupportedForReplay = (chartType: string | null | undefined): boolean => {
  if (!chartType) return false;
  const normalized = chartType.trim().toLowerCase();
  if (UNSUPPORTED_NON_TIME_CHART_TYPES.has(normalized)) return false;
  return SUPPORTED_CHART_TYPES.has(normalized);
};

export const isSymbolSupportedForReplay = (symbol: string | null | undefined): boolean => {
  if (!symbol) return false;
  const trimmed = symbol.trim();
  if (!trimmed || trimmed.length > 32) return false;
  if (FORMULA_SYMBOL_PATTERN.test(trimmed)) return false;
  return /^[A-Za-z0-9._#]+$/.test(trimmed);
};

export const isTimeframeSupportedForReplay = (timeframe: string | null | undefined): timeframe is Timeframe => {
  if (!timeframe) return false;
  return Object.prototype.hasOwnProperty.call(TIMEFRAME_SECONDS, timeframe);
};

export const getReplayUnsupportedReason = (params: {
  symbol?: string | null;
  chartType?: string | null;
  timeframe?: string | null;
}): string | null => {
  if (!isSymbolSupportedForReplay(params.symbol)) {
    return 'Bar Replay is unavailable for spread or formula symbols';
  }
  if (!isChartTypeSupportedForReplay(params.chartType)) {
    return 'Bar Replay is unavailable for this chart type';
  }
  if (!isTimeframeSupportedForReplay(params.timeframe)) {
    return 'Bar Replay is unavailable for this resolution';
  }
  return null;
};

/**
 * Choose base candle resolution for replay.
 * Backend provides M1 as the finest bar resolution (no 1s or tick bars).
 * Weekly (`W1`) and Monthly (`MN`) charts play strictly in `D1` steps.
 */
export const getReplayBaseTimeframe = (chartTimeframe: Timeframe): ReplayBaseTimeframe => {
  if (chartTimeframe === 'W1' || chartTimeframe === 'MN') {
    return 'D1';
  }
  return 'M1';
};

/**
 * Returns valid update intervals for one or more chart timeframes.
 * - Intraday and daily charts allow intervals down to `M1` that evenly divide every chart resolution.
 * - Weekly and monthly charts play in `D1` steps only.
 * - `'auto'` ("Same as chart") is always included when single-chart or all charts share compatible steps.
 */
export const getSupportedUpdateIntervals = (
  chartTimeframes: readonly Timeframe[],
): ReplayUpdateInterval[] => {
  if (chartTimeframes.length === 0) return ['auto', 'M1'];

  const hasWeeklyOrMonthly = chartTimeframes.some((tf) => tf === 'W1' || tf === 'MN');
  if (hasWeeklyOrMonthly) {
    return ['D1'];
  }

  const tfSecondsList = chartTimeframes.map((tf) => TIMEFRAME_SECONDS[tf]);
  const minTfSec = Math.min(...tfSecondsList);

  const validConcrete = ORDERED_UPDATE_INTERVALS.filter((interval) => {
    const sec = UPDATE_INTERVAL_SECONDS[interval];
    if (sec > minTfSec) return false;
    return tfSecondsList.every((tfSec) => tfSec % sec === 0);
  });

  return ['auto', ...(validConcrete.length > 0 ? validConcrete : ['M1' as const])];
};

export const resolveUpdateIntervalSeconds = (
  interval: ReplayUpdateInterval,
  chartTimeframe: Timeframe,
): number => {
  if (chartTimeframe === 'W1' || chartTimeframe === 'MN') {
    return UPDATE_INTERVAL_SECONDS.D1;
  }
  if (interval === 'auto') {
    return TIMEFRAME_SECONDS[chartTimeframe];
  }
  const candidate = UPDATE_INTERVAL_SECONDS[interval];
  const chartSec = TIMEFRAME_SECONDS[chartTimeframe];
  if (candidate > chartSec || chartSec % candidate !== 0) {
    return chartSec;
  }
  return candidate;
};

export const formatUpdateIntervalLabel = (
  interval: ReplayUpdateInterval,
  chartTimeframe: Timeframe,
): string => {
  if (chartTimeframe === 'W1' || chartTimeframe === 'MN') return '1D';
  const effective: Exclude<ReplayUpdateInterval, 'auto'> = interval === 'auto'
    ? (chartTimeframe as Exclude<ReplayUpdateInterval, 'auto'>)
    : interval;
  switch (effective) {
    case 'M1': return '1m';
    case 'M3': return '3m';
    case 'M5': return '5m';
    case 'M15': return '15m';
    case 'M30': return '30m';
    case 'H1': return '1h';
    case 'H4': return '4h';
    case 'D1': return '1D';
    default: return effective;
  }
};

/**
 * Strictly clamp candles so NO bar after `cursorSec` can ever escape.
 * Optional `countBack` returns the latest `countBack` bars at or before `cursorSec`.
 */
export const clampCandlesToCursor = (
  candles: readonly Candle[],
  cursorSec: number,
  countBack?: number,
): Candle[] => {
  if (!Number.isFinite(cursorSec) || candles.length === 0) return [];

  const filtered: Candle[] = [];
  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    if (
      bar
      && Number.isFinite(bar.time)
      && bar.time <= cursorSec
      && Number.isFinite(bar.open)
      && Number.isFinite(bar.high)
      && Number.isFinite(bar.low)
      && Number.isFinite(bar.close)
    ) {
      filtered.push({ ...bar });
    }
  }

  filtered.sort((a, b) => a.time - b.time);

  // Deduplicate identical timestamps (keep latest entry).
  const deduped: Candle[] = [];
  for (let i = 0; i < filtered.length; i += 1) {
    const bar = filtered[i];
    if (deduped.length > 0 && deduped[deduped.length - 1].time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }

  if (countBack !== undefined && Number.isFinite(countBack) && countBack > 0 && deduped.length > countBack) {
    return deduped.slice(deduped.length - Math.floor(countBack));
  }
  return deduped;
};

const finiteVolume = (value: number | undefined): number => (
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
);

const repairCandleOhlc = (candle: Candle): Candle => {
  const high = Math.max(candle.open, candle.high, candle.low, candle.close);
  const low = Math.min(candle.open, candle.high, candle.low, candle.close);
  return {
    ...candle,
    high,
    low,
  };
};

/**
 * Aggregates ascending base bars (`M1` or `D1`) up to `cursorSec` (inclusive)
 * into `targetTimeframe`, reusing exact codebase boundary alignment (`W1` UTC
 * Monday 00:00, `MN` 1st of UTC month 00:00, fixed UTC boundaries for `M1..D1`).
 *
 * Guarantees zero future leak: any base bar with `time > cursorSec` is dropped.
 */
export const aggregateBaseBarsUpToCursor = (
  baseBars: readonly Candle[],
  targetTimeframe: Timeframe,
  cursorSec: number,
  boundaryOffsetSeconds = 0,
): Candle[] => {
  const clamped = clampCandlesToCursor(baseBars, cursorSec);
  if (clamped.length === 0) return [];

  if (targetTimeframe === 'M1') {
    return clamped.map((bar) => repairCandleOhlc({
      ...bar,
      closed: bar.time < cursorSec,
    }));
  }

  const buckets = new Map<number, Candle>();
  for (let i = 0; i < clamped.length; i += 1) {
    const bar = clamped[i];
    const period = getTimeframePeriodSeconds(bar.time, targetTimeframe, boundaryOffsetSeconds);
    if (!period) continue;
    const bucketTime = period.startTime;
    const existing = buckets.get(bucketTime);
    const vol = finiteVolume(bar.volume);

    if (!existing) {
      buckets.set(bucketTime, repairCandleOhlc({
        time: bucketTime,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: vol,
        ...(bar.tickVolume !== undefined ? { tickVolume: finiteVolume(bar.tickVolume) } : {}),
        ...(bar.realVolume !== undefined ? { realVolume: finiteVolume(bar.realVolume) } : {}),
        closed: period.closeTime <= cursorSec,
      }));
    } else {
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume = finiteVolume(existing.volume) + vol;
      if (bar.tickVolume !== undefined) {
        existing.tickVolume = finiteVolume(existing.tickVolume) + finiteVolume(bar.tickVolume);
      }
      if (bar.realVolume !== undefined) {
        existing.realVolume = finiteVolume(existing.realVolume) + finiteVolume(bar.realVolume);
      }
      existing.closed = period.closeTime <= cursorSec;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
};

/**
 * O(k) incremental aggregation for a single replay step (typically k = 1..60 base bars).
 * Keeps step latency well under 1 ms even on long series.
 */
export const applyIncrementalBaseBars = (
  existingChartBars: readonly Candle[],
  stepBaseBars: readonly Candle[],
  targetTimeframe: Timeframe,
  cursorSec: number,
  boundaryOffsetSeconds = 0,
): { candles: Candle[]; changedBars: Candle[]; appended: boolean } => {
  const validStepBars = clampCandlesToCursor(stepBaseBars, cursorSec);
  if (validStepBars.length === 0) {
    return { candles: [...existingChartBars], changedBars: [], appended: false };
  }

  const nextCandles = existingChartBars.slice();
  const changedByTime = new Map<number, Candle>();
  let appended = false;

  for (let i = 0; i < validStepBars.length; i += 1) {
    const bar = validStepBars[i];
    const bucketTime = alignTimeframeBoundarySeconds(
      bar.time,
      targetTimeframe,
      TIMEFRAME_SECONDS[targetTimeframe],
      boundaryOffsetSeconds,
    );
    const period = getTimeframePeriodSeconds(bar.time, targetTimeframe, boundaryOffsetSeconds);
    const isClosed = period ? period.closeTime <= cursorSec : bar.time < cursorSec;
    const vol = finiteVolume(bar.volume);

    const lastIdx = nextCandles.length - 1;
    const lastBar = lastIdx >= 0 ? nextCandles[lastIdx] : null;

    if (lastBar && lastBar.time === bucketTime) {
      const merged = repairCandleOhlc({
        ...lastBar,
        high: Math.max(lastBar.high, bar.high),
        low: Math.min(lastBar.low, bar.low),
        close: bar.close,
        volume: finiteVolume(lastBar.volume) + vol,
        ...(bar.tickVolume !== undefined
          ? { tickVolume: finiteVolume(lastBar.tickVolume) + finiteVolume(bar.tickVolume) }
          : {}),
        ...(bar.realVolume !== undefined
          ? { realVolume: finiteVolume(lastBar.realVolume) + finiteVolume(bar.realVolume) }
          : {}),
        closed: isClosed,
      });
      nextCandles[lastIdx] = merged;
      changedByTime.set(bucketTime, merged);
    } else if (!lastBar || bucketTime > lastBar.time) {
      if (lastBar) {
        nextCandles[lastIdx] = { ...lastBar, closed: true };
      }
      const created = repairCandleOhlc({
        time: bucketTime,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: vol,
        ...(bar.tickVolume !== undefined ? { tickVolume: finiteVolume(bar.tickVolume) } : {}),
        ...(bar.realVolume !== undefined ? { realVolume: finiteVolume(bar.realVolume) } : {}),
        closed: isClosed,
      });
      nextCandles.push(created);
      changedByTime.set(bucketTime, created);
      appended = true;
    }
  }

  return {
    candles: nextCandles,
    changedBars: Array.from(changedByTime.values()).sort((a, b) => a.time - b.time),
    appended,
  };
};
