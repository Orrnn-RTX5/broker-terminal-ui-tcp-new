import { TIMEFRAME_SECONDS, type BoundaryTimeframe } from './timeframeBoundary';

export type PeriodSeparatorType = 'hour' | 'day' | 'week' | 'month' | 'year' | 'session_gap';
export type PeriodSeparatorInterval = 'auto' | 'hour' | 'day' | 'week' | 'month' | 'year';
export type ResolvedPeriodSeparatorInterval = Exclude<PeriodSeparatorInterval, 'auto'>;
export type PeriodSeparatorOffset = number | ((time: number) => number);

export const PERIOD_SEPARATOR_EXPLICIT_INTERVALS: readonly ResolvedPeriodSeparatorInterval[] = [
  'hour',
  'day',
  'week',
  'month',
  'year',
];

export const PERIOD_SEPARATOR_INTERVAL_LABELS: Record<ResolvedPeriodSeparatorInterval, string> = {
  hour: 'Every Hour',
  day: 'Every Day',
  week: 'Every Week',
  month: 'Every Month',
  year: 'Every Year',
};

export interface PeriodSeparatorCandle {
  time: number;
}

export interface PeriodSeparator {
  time: number;
  index: number;
  type: PeriodSeparatorType;
}

const DAY_SEPARATOR_TIMEFRAMES = new Set([
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30', 'H1',
]);
const WEEK_SEPARATOR_TIMEFRAMES = new Set(['H2', 'H3', 'H4', 'H6', 'H8', 'H12']);
const YEAR_SEPARATOR_TIMEFRAMES = new Set(['W1', 'MN']);
const SESSION_GAP_TIMEFRAMES = new Set([
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30', 'H1',
]);
const HOUR_VALID_TIMEFRAMES = new Set([
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30',
]);
const DAY_VALID_TIMEFRAMES = new Set([
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30',
  'H1', 'H2', 'H3', 'H4', 'H6', 'H8', 'H12',
]);
const MIN_SESSION_GAP_SECONDS = 12 * 60 * 60;

const normalizeSeparatorTimeframe = (timeframe: string): string => {
  const upper = timeframe.trim().toUpperCase();
  return upper === 'MN1' ? 'MN' : upper;
};

interface BrokerDateParts {
  year: number;
  month: number;
  date: number;
  hour: number;
  weekStartTime: number;
}

export const isValidPeriodSeparatorInterval = (value: unknown): value is PeriodSeparatorInterval => (
  value === 'auto'
  || value === 'hour'
  || value === 'day'
  || value === 'week'
  || value === 'month'
  || value === 'year'
);

export const getPeriodSeparatorTimeframeSeconds = (timeframe: string): number | null => {
  const seconds = TIMEFRAME_SECONDS[normalizeSeparatorTimeframe(timeframe) as BoundaryTimeframe];
  return Number.isFinite(seconds) ? seconds : null;
};

export const isPeriodSeparatorIntervalValidForTimeframe = (
  interval: PeriodSeparatorInterval,
  timeframe: string,
): boolean => {
  if (interval === 'auto') return true;
  const tf = normalizeSeparatorTimeframe(timeframe);
  if (getPeriodSeparatorTimeframeSeconds(tf) === null) return false;
  switch (interval) {
    case 'hour':
      return HOUR_VALID_TIMEFRAMES.has(tf);
    case 'day':
      return DAY_VALID_TIMEFRAMES.has(tf);
    case 'week':
      return tf !== 'W1' && tf !== 'MN';
    case 'month':
      return tf !== 'MN';
    case 'year':
      return true;
    default:
      return false;
  }
};

export const getDefaultPeriodSeparatorInterval = (
  timeframe: string,
): ResolvedPeriodSeparatorInterval | null => {
  const tf = normalizeSeparatorTimeframe(timeframe);
  if (DAY_SEPARATOR_TIMEFRAMES.has(tf)) return 'day';
  if (WEEK_SEPARATOR_TIMEFRAMES.has(tf)) return 'week';
  if (tf === 'D1') return 'month';
  if (YEAR_SEPARATOR_TIMEFRAMES.has(tf)) return 'year';
  return null;
};

export const resolveEffectivePeriodSeparatorInterval = (
  interval: PeriodSeparatorInterval | undefined,
  timeframe: string,
): ResolvedPeriodSeparatorInterval | null => {
  const requested = interval && isValidPeriodSeparatorInterval(interval) ? interval : 'auto';
  if (requested === 'auto') {
    return getDefaultPeriodSeparatorInterval(timeframe);
  }
  if (isPeriodSeparatorIntervalValidForTimeframe(requested, timeframe)) {
    return requested;
  }
  const startIndex = PERIOD_SEPARATOR_EXPLICIT_INTERVALS.indexOf(requested);
  for (let i = Math.max(0, startIndex + 1); i < PERIOD_SEPARATOR_EXPLICIT_INTERVALS.length; i += 1) {
    const candidate = PERIOD_SEPARATOR_EXPLICIT_INTERVALS[i];
    if (isPeriodSeparatorIntervalValidForTimeframe(candidate, timeframe)) {
      return candidate;
    }
  }
  return getDefaultPeriodSeparatorInterval(timeframe);
};

export const shouldEmitSessionGapSeparatorsForInterval = (
  interval: PeriodSeparatorInterval | undefined,
  timeframe: string,
): boolean => {
  const effective = resolveEffectivePeriodSeparatorInterval(interval, timeframe);
  return effective === 'hour' || effective === 'day';
};

const resolveOffsetSeconds = (time: number, offsetSeconds: PeriodSeparatorOffset): number => {
  const resolved = typeof offsetSeconds === 'function' ? offsetSeconds(time) : offsetSeconds;
  return Number.isFinite(resolved) ? resolved : 0;
};

const getBrokerDateParts = (time: number, offsetSeconds: PeriodSeparatorOffset): BrokerDateParts => {
  const date = new Date((time + resolveOffsetSeconds(time, offsetSeconds)) * 1000);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth(),
    date: date.getUTCDate(),
    hour: date.getUTCHours(),
    // Weeks start on Monday, including across month/year boundaries.
    weekStartTime: Date.UTC(
      date.getUTCFullYear(), date.getUTCMonth(),
      date.getUTCDate() - (date.getUTCDay() + 6) % 7,
    ) / 1000,
  };
};

const isDifferentHour = (prev: BrokerDateParts, curr: BrokerDateParts): boolean => (
  prev.year !== curr.year || prev.month !== curr.month || prev.date !== curr.date || prev.hour !== curr.hour
);

const isDifferentDate = (prev: BrokerDateParts, curr: BrokerDateParts): boolean => (
  prev.year !== curr.year || prev.month !== curr.month || prev.date !== curr.date
);

const isDifferentMonth = (prev: BrokerDateParts, curr: BrokerDateParts): boolean => (
  prev.year !== curr.year || prev.month !== curr.month
);

const isDifferentYear = (prev: BrokerDateParts, curr: BrokerDateParts): boolean => (
  prev.year !== curr.year
);

export const getPeriodSeparators = (
  candles: readonly PeriodSeparatorCandle[],
  timeframe: string,
  brokerOffsetSeconds: PeriodSeparatorOffset = 0,
  interval: PeriodSeparatorInterval = 'auto',
): PeriodSeparator[] => {
  const normalizedTimeframe = normalizeSeparatorTimeframe(timeframe);
  const expectedGapSeconds = getPeriodSeparatorTimeframeSeconds(normalizedTimeframe);
  const effectiveInterval = resolveEffectivePeriodSeparatorInterval(interval, normalizedTimeframe);
  const allowSessionGaps = shouldEmitSessionGapSeparatorsForInterval(interval, normalizedTimeframe);
  const separators: PeriodSeparator[] = [];

  for (let index = 1; index < candles.length; index += 1) {
    const previous = candles[index - 1];
    const current = candles[index];
    if (!Number.isFinite(previous.time) || !Number.isFinite(current.time)) continue;

    const actualGapSeconds = current.time - previous.time;
    if (
      allowSessionGaps &&
      expectedGapSeconds &&
      SESSION_GAP_TIMEFRAMES.has(normalizedTimeframe) &&
      actualGapSeconds > expectedGapSeconds * 3 &&
      actualGapSeconds >= MIN_SESSION_GAP_SECONDS
    ) {
      separators.push({ time: current.time, index, type: 'session_gap' });
      continue;
    }

    if (!effectiveInterval) continue;

    const previousDate = getBrokerDateParts(previous.time, brokerOffsetSeconds);
    const currentDate = getBrokerDateParts(current.time, brokerOffsetSeconds);

    if (effectiveInterval === 'hour') {
      if (isDifferentHour(previousDate, currentDate)) {
        separators.push({ time: current.time, index, type: 'hour' });
      }
      continue;
    }

    if (effectiveInterval === 'day') {
      if (isDifferentDate(previousDate, currentDate)) {
        separators.push({ time: current.time, index, type: 'day' });
      }
      continue;
    }

    if (effectiveInterval === 'week') {
      if (previousDate.weekStartTime !== currentDate.weekStartTime) {
        separators.push({ time: current.time, index, type: 'week' });
      }
      continue;
    }

    if (effectiveInterval === 'month') {
      if (isDifferentMonth(previousDate, currentDate)) {
        separators.push({ time: current.time, index, type: 'month' });
      }
      continue;
    }

    if (effectiveInterval === 'year' && isDifferentYear(previousDate, currentDate)) {
      separators.push({ time: current.time, index, type: 'year' });
    }
  }

  return separators;
};
