import type { ApiTimeframe, FetchCandlesOptions, OHLCData } from './chartDataService';
import { chartDataService } from './chartDataService';
import { repairPriceCandle } from './chartPriceGuards';
import { normalizeCandlePageAscending } from '../utils/candleHistory';
import {
  normalizeBackendCandleTimeframeOrNull,
} from '../utils/candleApi';
import {
  getTimeframeCloseSeconds,
  getTimeframePeriodSeconds,
} from '../utils/timeframeBoundary';

export const DERIVED_M1_PAGE_SIZE = 5000;
export const DERIVED_M1_PROCESSING_CHUNK_SIZE = 1000;
const DERIVED_M1_YIELD_TIMEOUT_MS = 16;

type FetchCandlesPage = (options: FetchCandlesOptions) => Promise<OHLCData[]>;
type YieldToMainThread = (signal?: AbortSignal) => Promise<void>;
type YieldBetweenPages = (signal: AbortSignal) => Promise<void> | void;

export type DerivedBaseTimeframe = 'M1' | 'H1' | 'D1';

export interface FetchDerivedTimeframeCandlesFromM1Options {
  symbol: string;
  targetTimeframe: string;
  olderThanRaw?: number;
  signal?: AbortSignal;
  pageSize?: number;
  maxM1Pages?: number;
  targetCandleLimit?: number;
  processingChunkSize?: number;
  includeM1Candles?: boolean;
  fetchCandles?: FetchCandlesPage;
  yieldBetweenPages?: YieldBetweenPages;
  yieldToMainThread?: YieldToMainThread;
}

export interface FetchDerivedTimeframeCandlesFromBaseOptions extends FetchDerivedTimeframeCandlesFromM1Options {
  baseTimeframe?: DerivedBaseTimeframe;
}

export interface FetchDerivedTimeframeCandlesFromM1Result {
  candles: OHLCData[];
  /** Deduplicated M1 rows used for aggregation, sorted oldest first. */
  m1Candles: OHLCData[];
  pagesFetched: number;
  m1CandlesFetched: number;
  requestedTo: number | null;
  targetTimeframe: ApiTimeframe | null;
  reachedBeginning: boolean;
  aborted: boolean;
}

interface IdleDeadlineLike {
  didTimeout: boolean;
  timeRemaining: () => number;
}

type IdleCallbackLike = (deadline: IdleDeadlineLike) => void;
type GlobalWithIdleCallback = typeof globalThis & {
  requestIdleCallback?: (callback: IdleCallbackLike, options?: { timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

interface DerivedBucket {
  candle: OHLCData;
  firstM1Time: number;
  lastM1Time: number;
}

interface M1AggregationState {
  buckets: Map<number, DerivedBucket>;
  seenM1Times: Set<number>;
  m1CandlesByTime: Map<number, OHLCData>;
  retainM1Candles: boolean;
  oldestM1Time: number | null;
  m1CandlesFetched: number;
}

interface AccumulateM1PageResult {
  aborted: boolean;
}

const emptyDerivedResult = (
  requestedTo: number | null,
  targetTimeframe: ApiTimeframe | null,
  aborted = false,
): FetchDerivedTimeframeCandlesFromM1Result => ({
  candles: [],
  m1Candles: [],
  pagesFetched: 0,
  m1CandlesFetched: 0,
  requestedTo,
  targetTimeframe,
  reachedBeginning: false,
  aborted,
});

const normalizeTimeframe = (timeframe: string): ApiTimeframe | null => (
  normalizeBackendCandleTimeframeOrNull(timeframe)
);

const isFiniteNumber = (value: unknown): value is number => (
  typeof value === 'number' && Number.isFinite(value)
);

const finiteVolume = (value: unknown): number => (
  isFiniteNumber(value) ? value : 0
);

const sumOptionalVolume = (left: unknown, right: unknown): number | undefined => {
  const hasLeft = isFiniteNumber(left);
  const hasRight = isFiniteNumber(right);
  if (!hasLeft && !hasRight) return undefined;
  return (hasLeft ? left : 0) + (hasRight ? right : 0);
};

const getOldestTime = (candles: readonly OHLCData[]): number | null => {
  const oldest = candles[0]?.time;
  return isFiniteNumber(oldest) ? oldest : null;
};

const getNewestTime = (candles: readonly OHLCData[]): number | null => {
  const newest = candles[candles.length - 1]?.time;
  return isFiniteNumber(newest) ? newest : null;
};

const isAbortError = (error: unknown, signal?: AbortSignal): boolean => (
  signal?.aborted === true
  || (
    typeof error === 'object'
    && error !== null
    && 'name' in error
    && String((error as { name?: unknown }).name) === 'AbortError'
  )
);

const toPositiveInteger = (value: number | undefined, fallback: number): number => {
  const candidate = value ?? fallback;
  return Number.isFinite(candidate) && candidate > 0 ? Math.floor(candidate) : 0;
};

const createM1AggregationState = (retainM1Candles = false): M1AggregationState => ({
  buckets: new Map<number, DerivedBucket>(),
  seenM1Times: new Set<number>(),
  m1CandlesByTime: new Map<number, OHLCData>(),
  retainM1Candles,
  oldestM1Time: null,
  m1CandlesFetched: 0,
});

const defaultYieldToMainThread: YieldToMainThread = (signal) => (
  new Promise(resolve => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    const globalWithIdle = globalThis as GlobalWithIdleCallback;
    let settled = false;
    let idleHandle: number | null = null;
    let timeoutHandle: ReturnType<typeof globalThis.setTimeout> | null = null;

    const settle = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', handleAbort);
      resolve();
    };

    const handleAbort = () => {
      if (idleHandle !== null && globalWithIdle.cancelIdleCallback) {
        globalWithIdle.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle !== null) {
        globalThis.clearTimeout(timeoutHandle);
      }
      settle();
    };

    signal?.addEventListener('abort', handleAbort, { once: true });

    if (globalWithIdle.requestIdleCallback) {
      idleHandle = globalWithIdle.requestIdleCallback(
        () => settle(),
        { timeout: DERIVED_M1_YIELD_TIMEOUT_MS },
      );
      return;
    }

    timeoutHandle = globalThis.setTimeout(() => settle(), 0);
  })
);

const upsertM1CandleIntoBucket = (
  state: M1AggregationState,
  candle: OHLCData,
  targetTf: ApiTimeframe,
): void => {
  const bucketTime = getTimeframePeriodSeconds(candle.time, targetTf)?.startTime;
  if (bucketTime === undefined) return;
  const existing = state.buckets.get(bucketTime);
  const volume = finiteVolume(candle.volume);

  if (!existing) {
    const next: OHLCData = {
      time: bucketTime,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume,
    };
    if (isFiniteNumber(candle.tickVolume)) next.tickVolume = candle.tickVolume;
    if (isFiniteNumber(candle.realVolume)) next.realVolume = candle.realVolume;
    state.buckets.set(bucketTime, {
      candle: next,
      firstM1Time: candle.time,
      lastM1Time: candle.time,
    });
    return;
  }

  existing.candle.high = Math.max(existing.candle.high, candle.high);
  existing.candle.low = Math.min(existing.candle.low, candle.low);
  existing.candle.volume += volume;

  if (candle.time < existing.firstM1Time) {
    existing.firstM1Time = candle.time;
    existing.candle.open = candle.open;
  }

  if (candle.time > existing.lastM1Time) {
    existing.lastM1Time = candle.time;
    existing.candle.close = candle.close;
  }

  const nextTickVolume = sumOptionalVolume(existing.candle.tickVolume, candle.tickVolume);
  if (nextTickVolume !== undefined) existing.candle.tickVolume = nextTickVolume;

  const nextRealVolume = sumOptionalVolume(existing.candle.realVolume, candle.realVolume);
  if (nextRealVolume !== undefined) existing.candle.realVolume = nextRealVolume;
};

const accumulateM1Page = async (
  state: M1AggregationState,
  m1CandlesAscending: readonly OHLCData[],
  targetTf: ApiTimeframe,
  signal: AbortSignal | undefined,
  yieldToMainThread: YieldToMainThread,
  processingChunkSize: number,
): Promise<AccumulateM1PageResult> => {
  for (let index = 0; index < m1CandlesAscending.length; index += 1) {
    if (signal?.aborted) return { aborted: true };

    const candle = m1CandlesAscending[index];
    if (state.seenM1Times.has(candle.time)) continue;

    state.seenM1Times.add(candle.time);
    if (state.retainM1Candles) {
      state.m1CandlesByTime.set(candle.time, { ...candle });
    }
    state.oldestM1Time = state.oldestM1Time === null
      ? candle.time
      : Math.min(state.oldestM1Time, candle.time);
    state.m1CandlesFetched += 1;
    upsertM1CandleIntoBucket(state, candle, targetTf);

    if ((index + 1) % processingChunkSize === 0) {
      await yieldToMainThread(signal);
      if (signal?.aborted) return { aborted: true };
    }
  }

  return { aborted: false };
};

const isBucketCoveredForResult = (
  bucket: DerivedBucket,
  targetTf: ApiTimeframe,
  coveredFromInclusive: number | null,
  coveredToInclusive: number | null,
  olderThanRaw?: number,
): boolean => {
  const hasCursor = isFiniteNumber(olderThanRaw);
  const bucketStart = bucket.candle.time;
  if (!hasCursor) {
    // Initial/current-period derivation must include the bucket's real first M1,
    // not merely the newest page fragment (especially important for W1/MN).
    return coveredFromInclusive !== null && coveredFromInclusive <= bucketStart;
  }

  const bucketEnd = getTimeframeCloseSeconds(bucketStart, targetTf);
  return (
    bucketStart < olderThanRaw &&
    bucketEnd <= olderThanRaw &&
    coveredFromInclusive !== null &&
    coveredFromInclusive <= bucketStart &&
    coveredToInclusive !== null &&
    coveredToInclusive >= bucketEnd - 1
  );
};

const countDerivedCandlesForCoverage = (
  state: M1AggregationState,
  targetTf: ApiTimeframe,
  coveredFromInclusive: number | null,
  coveredToInclusive: number | null,
  olderThanRaw?: number,
): number => {
  let count = 0;
  for (const bucket of state.buckets.values()) {
    if (isBucketCoveredForResult(bucket, targetTf, coveredFromInclusive, coveredToInclusive, olderThanRaw)) {
      count += 1;
    }
  }
  return count;
};

const getDerivedCandlesForCoverage = (
  state: M1AggregationState,
  targetTf: ApiTimeframe,
  coveredFromInclusive: number | null,
  coveredToInclusive: number | null,
  targetCandleLimit: number,
  olderThanRaw?: number,
): OHLCData[] => {
  const candles = Array.from(state.buckets.values())
    .filter(bucket => isBucketCoveredForResult(bucket, targetTf, coveredFromInclusive, coveredToInclusive, olderThanRaw))
    .map(bucket => ({ ...bucket.candle }))
    .sort((left, right) => left.time - right.time);

  if (targetCandleLimit <= 0 || candles.length <= targetCandleLimit) return candles;
  return candles.slice(candles.length - targetCandleLimit);
};

export const isM1DerivedFallbackTimeframe = (timeframe: string): boolean => {
  const normalized = normalizeTimeframe(timeframe);
  return normalized !== null && normalized !== 'M1';
};

/** 2-hour+ and calendar frames span multiple days, beyond one bounded M1 page. */
export const prefersNativeTimeframeHistory = (timeframe: string): boolean => {
  const normalized = normalizeTimeframe(timeframe);
  return (
    normalized === 'H2'
    || normalized === 'H3'
    || normalized === 'H4'
    || normalized === 'H6'
    || normalized === 'H8'
    || normalized === 'H12'
    || normalized === 'D1'
    || normalized === 'W1'
    || normalized === 'MN'
  );
};

export const getPreferredAggregationBaseTimeframe = (
  targetTimeframe: string,
): DerivedBaseTimeframe | null => {
  const normalized = normalizeTimeframe(targetTimeframe);
  if (!normalized || normalized === 'M1') return null;
  switch (normalized) {
    case 'H2':
    case 'H3':
    case 'H4':
    case 'H6':
    case 'H8':
    case 'H12':
    case 'D1':
      return 'H1';
    case 'W1':
    case 'MN':
      return 'D1';
    default:
      return 'M1';
  }
};

export const getDerivedM1MaxPages = (targetTimeframe: string): number => {
  const normalized = normalizeTimeframe(targetTimeframe);
  switch (normalized) {
    case 'D1':
      return 3;
    case 'W1':
      return 4;
    case 'MN':
      return 10;
    case 'M2':
    case 'M3':
    case 'M4':
    case 'M5':
    case 'M6':
    case 'M10':
    case 'M12':
    case 'M15':
    case 'M20':
    case 'M30':
    case 'H1':
    case 'H2':
    case 'H3':
    case 'H4':
    case 'H6':
    case 'H8':
    case 'H12':
      return 2;
    default:
      return 0;
  }
};

export const getDerivedM1InitialTargetCandleLimit = (targetTimeframe: string): number => {
  const normalized = normalizeTimeframe(targetTimeframe);
  switch (normalized) {
    case 'W1':
      return 2;
    case 'MN':
      return 1;
    case 'M2':
    case 'M3':
    case 'M4':
    case 'M5':
    case 'M6':
    case 'M10':
    case 'M12':
    case 'M15':
    case 'M20':
    case 'M30':
    case 'H1':
    case 'H2':
    case 'H3':
    case 'H4':
    case 'H6':
    case 'H8':
    case 'H12':
      return 30;
    case 'D1':
      return 10;
    default:
      return 0;
  }
};

export const aggregateCandlesToTimeframe = (
  sourceCandles: readonly OHLCData[],
  targetTimeframe: string,
  boundaryOffsetSeconds = 0,
): OHLCData[] => {
  const targetTf = normalizeTimeframe(targetTimeframe);
  if (!targetTf) return [];
  if (targetTf === 'M1') return normalizeCandlePageAscending(sourceCandles);

  const buckets = new Map<number, OHLCData>();
  for (const candle of normalizeCandlePageAscending(sourceCandles)) {
    const bucketTime = getTimeframePeriodSeconds(candle.time, targetTf, boundaryOffsetSeconds)?.startTime;
    if (bucketTime === undefined) continue;
    const existing = buckets.get(bucketTime);
    const volume = finiteVolume(candle.volume);

    if (!existing) {
      const repaired = repairPriceCandle({
        time: bucketTime,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume,
      });
      if (!repaired) continue;
      const next: OHLCData = repaired;
      if (isFiniteNumber(candle.tickVolume)) next.tickVolume = candle.tickVolume;
      if (isFiniteNumber(candle.realVolume)) next.realVolume = candle.realVolume;
      buckets.set(bucketTime, next);
      continue;
    }

    existing.high = Math.max(existing.high, candle.high);
    existing.low = Math.min(existing.low, candle.low);
    existing.close = candle.close;
    existing.volume += volume;
    const repairedExisting = repairPriceCandle(existing);
    if (repairedExisting) {
      existing.high = repairedExisting.high;
      existing.low = repairedExisting.low;
      existing.open = repairedExisting.open;
      existing.close = repairedExisting.close;
    }

    const nextTickVolume = sumOptionalVolume(existing.tickVolume, candle.tickVolume);
    if (nextTickVolume !== undefined) existing.tickVolume = nextTickVolume;

    const nextRealVolume = sumOptionalVolume(existing.realVolume, candle.realVolume);
    if (nextRealVolume !== undefined) existing.realVolume = nextRealVolume;
  }

  return normalizeCandlePageAscending(Array.from(buckets.values()));
};

export const aggregateM1CandlesToTimeframe = aggregateCandlesToTimeframe;

const getDefaultBasePageSize = (baseTimeframe: DerivedBaseTimeframe): number => {
  switch (baseTimeframe) {
    case 'D1':
      return 500;
    case 'H1':
      return 1500;
    default:
      return DERIVED_M1_PAGE_SIZE;
  }
};

export const fetchDerivedTimeframeCandlesFromBase = async ({
  symbol,
  targetTimeframe,
  baseTimeframe = 'M1',
  olderThanRaw,
  signal,
  pageSize = getDefaultBasePageSize(baseTimeframe),
  maxM1Pages = getDerivedM1MaxPages(targetTimeframe),
  targetCandleLimit,
  processingChunkSize = DERIVED_M1_PROCESSING_CHUNK_SIZE,
  includeM1Candles = false,
  fetchCandles = chartDataService.fetchCandles.bind(chartDataService),
  yieldBetweenPages,
  yieldToMainThread = defaultYieldToMainThread,
}: FetchDerivedTimeframeCandlesFromBaseOptions): Promise<FetchDerivedTimeframeCandlesFromM1Result> => {
  const targetTf = normalizeTimeframe(targetTimeframe);
  const requestedTo = isFiniteNumber(olderThanRaw) ? Math.floor(olderThanRaw) - 1 : null;
  const normalizedPageSize = toPositiveInteger(pageSize, getDefaultBasePageSize(baseTimeframe));
  const normalizedMaxPages = toPositiveInteger(maxM1Pages, getDerivedM1MaxPages(targetTimeframe));
  const normalizedProcessingChunkSize = Math.max(1, toPositiveInteger(
    processingChunkSize,
    DERIVED_M1_PROCESSING_CHUNK_SIZE,
  ));
  const normalizedTargetCandleLimit = toPositiveInteger(
    targetCandleLimit,
    requestedTo === null ? getDerivedM1InitialTargetCandleLimit(targetTimeframe) : 0,
  );
  const targetCandlesToStop = requestedTo === null ? normalizedTargetCandleLimit : 1;

  if (!targetTf || targetTf === baseTimeframe || normalizedMaxPages <= 0 || normalizedPageSize <= 0) {
    return emptyDerivedResult(requestedTo, targetTf);
  }
  if (requestedTo !== null && requestedTo < 0) {
    return emptyDerivedResult(requestedTo, targetTf);
  }
  if (signal?.aborted) {
    return emptyDerivedResult(requestedTo, targetTf, true);
  }

  let cursorTo = requestedTo;
  let pagesFetched = 0;
  let reachedBeginning = false;
  let previousOldestTime: number | null = null;
  let coveredFromInclusive: number | null = null;
  let coveredToInclusive: number | null = requestedTo;
  const aggregationState = createM1AggregationState(includeM1Candles);

  const buildResult = (aborted: boolean): FetchDerivedTimeframeCandlesFromM1Result => ({
    candles: aborted
      ? []
      : getDerivedCandlesForCoverage(
        aggregationState,
        targetTf,
        coveredFromInclusive,
        coveredToInclusive,
        normalizedTargetCandleLimit,
        olderThanRaw,
      ),
    m1Candles: aborted
      ? []
      : normalizeCandlePageAscending(Array.from(aggregationState.m1CandlesByTime.values())),
    pagesFetched,
    m1CandlesFetched: aggregationState.m1CandlesFetched,
    requestedTo,
    targetTimeframe: targetTf,
    reachedBeginning,
    aborted,
  });

  for (let pageIndex = 0; pageIndex < normalizedMaxPages; pageIndex += 1) {
    if (signal?.aborted) {
      return buildResult(true);
    }

    const request: FetchCandlesOptions = {
      symbol,
      timeframe: baseTimeframe,
      count: normalizedPageSize,
      signal,
    };
    if (cursorTo !== null) request.to = cursorTo;

    let page: OHLCData[];
    try {
      page = normalizeCandlePageAscending(await fetchCandles(request));
    } catch (error) {
      if (isAbortError(error, signal)) {
        return buildResult(true);
      }
      throw error;
    }
    pagesFetched += 1;
    if (coveredToInclusive === null) {
      coveredToInclusive = getNewestTime(page);
    }

    if (signal?.aborted) {
      return buildResult(true);
    }

    if (page.length === 0) {
      reachedBeginning = true;
      break;
    }

    const pageOldestTime = getOldestTime(page);
    if (pageOldestTime !== null) {
      coveredFromInclusive = coveredFromInclusive === null
        ? pageOldestTime
        : Math.min(coveredFromInclusive, pageOldestTime);
    }
    const pageCandlesBeforeCursor = isFiniteNumber(olderThanRaw)
      ? page.filter(candle => candle.time < olderThanRaw)
      : page;

    const accumulateResult = await accumulateM1Page(
      aggregationState,
      pageCandlesBeforeCursor,
      targetTf,
      signal,
      yieldToMainThread,
      normalizedProcessingChunkSize,
    );

    if (accumulateResult.aborted) {
      return buildResult(true);
    }

    const derivedCandleCount = countDerivedCandlesForCoverage(
      aggregationState,
      targetTf,
      coveredFromInclusive,
      coveredToInclusive,
      olderThanRaw,
    );
    if (targetCandlesToStop > 0 && derivedCandleCount >= targetCandlesToStop) {
      return buildResult(false);
    }

    if (pageOldestTime === null || (previousOldestTime !== null && pageOldestTime >= previousOldestTime)) {
      reachedBeginning = true;
      break;
    }

    previousOldestTime = pageOldestTime;
    cursorTo = Math.floor(pageOldestTime) - 1;
    if (cursorTo < 0) {
      reachedBeginning = true;
      break;
    }

    if (pageIndex < normalizedMaxPages - 1 && yieldBetweenPages) {
      await yieldBetweenPages(signal ?? new AbortController().signal);
      if (signal?.aborted) return buildResult(true);
    }
  }

  return buildResult(signal?.aborted ?? false);
};

export const fetchDerivedTimeframeCandlesFromM1 = (
  options: FetchDerivedTimeframeCandlesFromM1Options,
): Promise<FetchDerivedTimeframeCandlesFromM1Result> => (
  fetchDerivedTimeframeCandlesFromBase({ ...options, baseTimeframe: 'M1' })
);
