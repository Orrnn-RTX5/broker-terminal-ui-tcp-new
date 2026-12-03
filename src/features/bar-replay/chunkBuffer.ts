import type { Candle } from '../../types/chart';
import { clampCandlesToCursor } from './aggregation';
import type { ReplayBaseTimeframe, ReplayHistoryFetcher } from './types';

/** Hard per-symbol cap on cached base bars in memory (~2 MB at 25,000 bars). */
export const REPLAY_MAX_CACHED_BASE_BARS_PER_SYMBOL = 25_000;

export const REPLAY_M1_WINDOW_SECONDS = 3 * 24 * 60 * 60; // 3 days (<= 4,320 M1 bars)
export const REPLAY_D1_WINDOW_SECONDS = 365 * 24 * 60 * 60; // 1 year (<= 365 D1 bars)
export const REPLAY_PREFETCH_THRESHOLD_BARS = 240;
export const REPLAY_DEFAULT_WARMUP_BARS = 500;
export const REPLAY_MAX_FETCH_LIMIT = 5000;
export const REPLAY_INITIAL_FORWARD_LIMIT = 1500;
export const REPLAY_BACKGROUND_FORWARD_LIMIT = 3000;
export const REPLAY_DEFAULT_RETRY_DELAYS_MS = [250, 500, 1000] as const;

export interface ReplayInitialLoadOptions {
  /** When false, starts forward lookahead prefetch in the background instead of blocking initial readiness. */
  awaitForwardBuffer?: boolean;
  /** Optional read-only in-memory base bars to try hydrating synchronously before hitting the network. */
  seedBars?: readonly Candle[];
}

export interface ReplayChunkBufferOptions {
  symbol: string;
  baseTimeframe: ReplayBaseTimeframe;
  fetcher: ReplayHistoryFetcher;
  nowSecProvider?: () => number;
  maxCachedBars?: number;
  windowSeconds?: number;
  prefetchThresholdBars?: number;
  retryDelaysMs?: readonly number[];
  /** Maximum empty forward windows to bridge over market holidays/weekends before declaring end of data. */
  maxEmptyForwardWindows?: number;
}

export interface ReplayInitialLoadResult {
  actualCursorSec: number;
  clampedToEarliest: boolean;
  earliestTimeSec: number;
  latestBufferedTimeSec: number;
  reachedDataEnd: boolean;
}

export interface ReplayStepSlice {
  bars: Candle[];
  nextCursorSec: number;
  needsBuffering: boolean;
  reachedDataEnd: boolean;
}

const isAbortError = (error: unknown): boolean => (
  error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message))
);

const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
};

/** Binary search: index of first bar with `time > targetSec` (upper bound). */
const upperBoundTime = (bars: readonly Candle[], targetSec: number): number => {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time <= targetSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

/** Binary search: index of first bar with `time >= targetSec` (lower bound). */
const lowerBoundTime = (bars: readonly Candle[], targetSec: number): number => {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time < targetSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

const mergeAscendingUnique = (existing: readonly Candle[], incoming: readonly Candle[]): Candle[] => {
  if (incoming.length === 0) return existing.slice();
  const byTime = new Map<number, Candle>();
  for (let i = 0; i < existing.length; i += 1) {
    const bar = existing[i];
    if (bar && Number.isFinite(bar.time)) byTime.set(bar.time, bar);
  }
  for (let i = 0; i < incoming.length; i += 1) {
    const bar = incoming[i];
    if (
      bar
      && Number.isFinite(bar.time)
      && Number.isFinite(bar.open)
      && Number.isFinite(bar.high)
      && Number.isFinite(bar.low)
      && Number.isFinite(bar.close)
    ) {
      byTime.set(bar.time, { ...bar });
    }
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
};

/**
 * Windowed, bounded-memory base-bar buffer for Bar Replay.
 *
 * Guarantees:
 * - Never loads massive multi-year M1 history in a single call.
 * - Strictly clamps every chart-facing read to `<= cursorSec` (zero future leak).
 * - Evicts old chunks beyond `maxCachedBars` (default 25,000 bars/symbol).
 * - Prefetches ahead before buffer exhaustion, cancels stale requests, and retries transient failures.
 */
export class ReplayChunkBuffer {
  readonly symbol: string;
  readonly baseTimeframe: ReplayBaseTimeframe;
  readonly maxCachedBars: number;

  private readonly fetcher: ReplayHistoryFetcher;
  private readonly nowSecProvider: () => number;
  private readonly windowSeconds: number;
  private readonly prefetchThresholdBars: number;
  private readonly retryDelaysMs: readonly number[];
  private readonly maxEmptyForwardWindows: number;

  private bars: Candle[] = [];
  private loadedFromSec: number | null = null;
  private loadedToSec: number | null = null;
  private reachedDataEnd = false;
  private reachedDataStart = false;
  private earliestKnownTimeSec: number | null = null;
  private lastError: Error | null = null;

  private activeControllers = new Set<AbortController>();
  private inFlightForward: Promise<{ reachedDataEnd: boolean }> | null = null;
  private disposed = false;

  constructor(options: ReplayChunkBufferOptions) {
    this.symbol = options.symbol;
    this.baseTimeframe = options.baseTimeframe;
    this.fetcher = options.fetcher;
    this.nowSecProvider = options.nowSecProvider ?? (() => Math.floor(Date.now() / 1000));
    this.maxCachedBars = Math.max(500, options.maxCachedBars ?? REPLAY_MAX_CACHED_BASE_BARS_PER_SYMBOL);
    this.windowSeconds = options.windowSeconds ?? (
      options.baseTimeframe === 'D1' ? REPLAY_D1_WINDOW_SECONDS : REPLAY_M1_WINDOW_SECONDS
    );
    this.prefetchThresholdBars = Math.max(10, options.prefetchThresholdBars ?? REPLAY_PREFETCH_THRESHOLD_BARS);
    this.retryDelaysMs = options.retryDelaysMs ?? REPLAY_DEFAULT_RETRY_DELAYS_MS;
    this.maxEmptyForwardWindows = Math.max(1, options.maxEmptyForwardWindows ?? 3);
  }

  getCachedBarCount(): number {
    return this.bars.length;
  }

  /** Read-only defensive clone of all currently buffered base bars (for instant re-cut reuse). */
  getAllBufferedBarsSnapshot(): Candle[] {
    return this.bars.map((bar) => ({ ...bar }));
  }

  getEarliestBufferedTimeSec(): number | null {
    return this.bars.length > 0 ? this.bars[0].time : null;
  }

  getLatestBufferedTimeSec(): number | null {
    return this.bars.length > 0 ? this.bars[this.bars.length - 1].time : null;
  }

  isAtDataEnd(): boolean {
    return this.reachedDataEnd;
  }

  getLastError(): Error | null {
    return this.lastError;
  }

  clearLastError(): void {
    this.lastError = null;
  }

  /** Returns strictly bars with `time <= cursorSec`, optionally capped to latest `countBack`. */
  getBaseBarsUpTo(cursorSec: number, countBack?: number): Candle[] {
    if (this.bars.length === 0 || !Number.isFinite(cursorSec)) return [];
    const endIdx = upperBoundTime(this.bars, cursorSec);
    if (endIdx <= 0) return [];
    const startIdx = countBack !== undefined && Number.isFinite(countBack) && countBack > 0
      ? Math.max(0, endIdx - Math.floor(countBack))
      : 0;
    return clampCandlesToCursor(this.bars.slice(startIdx, endIdx), cursorSec, countBack);
  }

  /** Number of buffered base bars strictly after `cursorSec`. */
  getRemainingBarsAhead(cursorSec: number): number {
    if (this.bars.length === 0) return 0;
    const idx = upperBoundTime(this.bars, cursorSec);
    return Math.max(0, this.bars.length - idx);
  }

  /** True if buffer has at least one base bar at or before `targetSec`. */
  hasDataAtOrBefore(targetSec: number): boolean {
    if (this.bars.length === 0) return false;
    return this.bars[0].time <= targetSec;
  }

  /**
   * Computes the base bars to play for a single replay step of `stepSeconds`.
   * Handles weekend/holiday market gaps by advancing to the next real bar when
   * no bars exist inside `(cursorSec, cursorSec + stepSeconds]` but later bars exist.
   */
  getNextStepSlice(cursorSec: number, stepSeconds: number): ReplayStepSlice {
    const startIdx = upperBoundTime(this.bars, cursorSec);
    if (startIdx >= this.bars.length) {
      return {
        bars: [],
        nextCursorSec: cursorSec,
        needsBuffering: !this.reachedDataEnd,
        reachedDataEnd: this.reachedDataEnd,
      };
    }

    const nominalTarget = cursorSec + Math.max(60, stepSeconds);
    const firstNextBar = this.bars[startIdx];

    // If the next real bar lies past a closed-market gap (e.g. weekend), snap the
    // step target to that bar's step bucket so playback never stalls on empty gaps.
    const effectiveTarget = firstNextBar.time > nominalTarget
      ? firstNextBar.time + Math.max(0, stepSeconds - (this.baseTimeframe === 'D1' ? 86_400 : 60))
      : nominalTarget;

    const endIdx = upperBoundTime(this.bars, effectiveTarget);
    const stepBars = this.bars.slice(startIdx, Math.max(startIdx + 1, endIdx));
    const lastPlayed = stepBars[stepBars.length - 1];
    const nextCursorSec = lastPlayed ? lastPlayed.time : cursorSec;
    const remainingAhead = this.bars.length - Math.max(startIdx + 1, endIdx);

    return {
      bars: stepBars.map((bar) => ({ ...bar })),
      nextCursorSec,
      needsBuffering: remainingAhead === 0 && !this.reachedDataEnd,
      reachedDataEnd: remainingAhead === 0 && this.reachedDataEnd,
    };
  }

  /**
   * Attempts a zero-latency synchronous hydration from read-only in-memory base
   * bars (e.g. previous replay buffer or warm session `candleCache`) when they
   * already cover `requestedCursorSec` with adequate warmup history.
   *
   * Never marks `reachedDataEnd` from seed alone and automatically starts a
   * non-blocking background forward prefetch whenever lookahead is low.
   */
  tryHydrateFromSeed(
    requestedCursorSec: number,
    seedBars: readonly Candle[],
    warmupBars: number = REPLAY_DEFAULT_WARMUP_BARS,
  ): ReplayInitialLoadResult | null {
    if (this.disposed || seedBars.length === 0 || !Number.isFinite(requestedCursorSec)) {
      return null;
    }

    const nowSec = this.nowSecProvider();
    const clampedRequest = Math.min(Math.floor(requestedCursorSec), nowSec);
    const sorted = mergeAscendingUnique([], seedBars);
    if (sorted.length === 0) return null;

    const endIdx = upperBoundTime(sorted, clampedRequest);
    if (endIdx <= 0) return null;

    const latestBefore = sorted[endIdx - 1];
    const newestSeed = sorted[sorted.length - 1];
    const straddlesCut = sorted[0].time <= clampedRequest && newestSeed.time >= clampedRequest;
    const maxRightEdgeLagSec = this.baseTimeframe === 'D1' ? 4 * 86_400 : 15 * 60;
    const coversRightEdge = (
      sorted[0].time <= clampedRequest
      && (clampedRequest - latestBefore.time) <= maxRightEdgeLagSec
    );
    if (!straddlesCut && !coversRightEdge) {
      return null;
    }

    const minWarmupNeeded = Math.min(
      Math.max(1, Math.floor(warmupBars)),
      this.baseTimeframe === 'D1' ? 15 : 60,
    );
    if (endIdx < minWarmupNeeded) {
      return null;
    }

    this.cancelPending();
    this.bars = [];
    this.loadedFromSec = null;
    this.loadedToSec = null;
    this.reachedDataEnd = false;
    this.reachedDataStart = false;
    this.lastError = null;

    const actualCursorSec = latestBefore.time;
    this.ingestBars(sorted, actualCursorSec);
    this.prefetchForwardIfNeeded(actualCursorSec);

    return {
      actualCursorSec,
      clampedToEarliest: false,
      earliestTimeSec: this.bars[0].time,
      latestBufferedTimeSec: this.bars[this.bars.length - 1].time,
      reachedDataEnd: this.reachedDataEnd,
    };
  }

  /**
   * Loads the initial warmup history ending at `requestedCursorSec` plus
   * forward lookahead. When `options.awaitForwardBuffer === false`, returns as
   * soon as warmup is ready so the Play button unlocks immediately while
   * forward bars stream in the background.
   */
  async loadInitialWindow(
    requestedCursorSec: number,
    warmupBars: number = REPLAY_DEFAULT_WARMUP_BARS,
    options?: ReplayInitialLoadOptions,
  ): Promise<ReplayInitialLoadResult> {
    const awaitForward = options?.awaitForwardBuffer !== false;

    if (options?.seedBars && options.seedBars.length > 0) {
      const hydrated = this.tryHydrateFromSeed(requestedCursorSec, options.seedBars, warmupBars);
      if (hydrated) {
        if (awaitForward) {
          await this.ensureForwardBuffer(hydrated.actualCursorSec);
        }
        return {
          ...hydrated,
          earliestTimeSec: this.bars[0].time,
          latestBufferedTimeSec: this.bars[this.bars.length - 1].time,
          reachedDataEnd: this.reachedDataEnd,
        };
      }
    }

    this.cancelPending();
    this.bars = [];
    this.loadedFromSec = null;
    this.loadedToSec = null;
    this.reachedDataEnd = false;
    this.reachedDataStart = false;
    this.lastError = null;

    const nowSec = this.nowSecProvider();
    const clampedRequest = Math.min(Math.floor(requestedCursorSec), nowSec);
    const warmupLimit = Math.min(REPLAY_MAX_FETCH_LIMIT, Math.max(warmupBars, 200));

    // 1. Fetch warmup history ending at requestedCursorSec.
    let warmup = await this.fetchWithRetry({
      to: clampedRequest,
      limit: warmupLimit,
    });
    let warmupBefore = warmup.filter((bar) => bar && Number.isFinite(bar.time) && bar.time <= clampedRequest);

    // Some broker endpoints ignore `to` unless `from` is also supplied; retry once with a bounded range.
    if (warmup.length > 0 && warmupBefore.length === 0) {
      const baseStepSec = this.baseTimeframe === 'D1' ? 86_400 : 60;
      const rangeFrom = Math.max(0, clampedRequest - Math.max(warmupLimit, 500) * baseStepSec * 2);
      const ranged = await this.fetchWithRetry({
        from: rangeFrom,
        to: clampedRequest,
        limit: warmupLimit,
      });
      warmup = [...ranged, ...warmup];
      warmupBefore = ranged.filter((bar) => bar && Number.isFinite(bar.time) && bar.time <= clampedRequest);
    }

    let clampedToEarliest = false;
    let actualCursorSec: number;

    if (warmupBefore.length > 0) {
      warmupBefore.sort((a, b) => a.time - b.time);
      actualCursorSec = warmupBefore[warmupBefore.length - 1].time;
      this.ingestBars(warmup, actualCursorSec);
    } else {
      // Requested cursor is earlier than available data (or inside an early gap).
      // Probe forward from requestedCursorSec to find the first available bar.
      const forwardProbe = await this.fetchForwardFrom(clampedRequest, nowSec);
      if (forwardProbe.length > 0) {
        this.ingestBars(forwardProbe, forwardProbe[0].time);
        actualCursorSec = this.bars[0].time;
        clampedToEarliest = actualCursorSec > clampedRequest;
        this.reachedDataStart = true;
        this.earliestKnownTimeSec = actualCursorSec;
      } else {
        // Fallback: fetch latest available bars without `to` constraint.
        const latest = await this.fetchWithRetry({
          limit: warmupLimit,
        });
        if (latest.length === 0) {
          throw new Error('No historical data available for this symbol');
        }
        this.ingestBars(latest, latest[0].time);
        actualCursorSec = this.bars[0].time;
        clampedToEarliest = true;
        this.reachedDataStart = true;
        this.earliestKnownTimeSec = actualCursorSec;
      }
    }

    // 2. Load forward lookahead window (blocking only when explicitly requested).
    if (awaitForward) {
      await this.ensureForwardBuffer(actualCursorSec);
    } else {
      this.prefetchForwardIfNeeded(actualCursorSec);
    }

    return {
      actualCursorSec,
      clampedToEarliest,
      earliestTimeSec: this.bars[0].time,
      latestBufferedTimeSec: this.bars[this.bars.length - 1].time,
      reachedDataEnd: this.reachedDataEnd,
    };
  }

  /**
   * Probes backwards in bounded windows to discover the earliest available bar
   * for "Select the first available day" and "Random bar" range bounds.
   */
  async findEarliestAvailableTime(
    referenceSec: number = this.nowSecProvider(),
    maxProbes = 12,
  ): Promise<number | null> {
    if (this.earliestKnownTimeSec !== null) {
      return this.earliestKnownTimeSec;
    }

    let cursorTo = Math.floor(referenceSec);
    let earliest: number | null = this.getEarliestBufferedTimeSec();
    if (earliest !== null) {
      cursorTo = Math.min(cursorTo, earliest - 1);
    }

    for (let probe = 0; probe < maxProbes; probe += 1) {
      if (this.disposed) return earliest;
      const page = await this.fetchWithRetry({
        to: cursorTo,
        limit: REPLAY_MAX_FETCH_LIMIT,
      });
      if (page.length === 0) {
        this.reachedDataStart = true;
        break;
      }
      const sorted = page.slice().sort((a, b) => a.time - b.time);
      const firstBar = sorted[0];
      if (!firstBar || (earliest !== null && firstBar.time >= earliest)) {
        this.reachedDataStart = true;
        break;
      }
      earliest = firstBar.time;
      if (sorted.length < REPLAY_MAX_FETCH_LIMIT) {
        this.reachedDataStart = true;
        break;
      }
      cursorTo = firstBar.time - 1;
    }

    if (earliest !== null) {
      this.earliestKnownTimeSec = earliest;
    }
    return earliest;
  }

  /**
   * Ensures at least `minAheadBars` (default `prefetchThresholdBars`) bars are buffered
   * ahead of `cursorSec` (or marks `reachedDataEnd = true` when live wall-clock / backend end is reached).
   */
  async ensureForwardBuffer(
    cursorSec: number,
    minAheadBars?: number,
  ): Promise<{ reachedDataEnd: boolean }> {
    if (this.disposed || this.reachedDataEnd) {
      return { reachedDataEnd: this.reachedDataEnd };
    }
    const targetAhead = this.resolveTargetAheadBars(minAheadBars);
    if (this.getRemainingBarsAhead(cursorSec) >= targetAhead) {
      return { reachedDataEnd: false };
    }
    if (this.inFlightForward) {
      return this.inFlightForward;
    }

    const task = (async () => {
      try {
        const nowSec = this.nowSecProvider();
        const latestBuffered = this.getLatestBufferedTimeSec();
        let windowStart = Math.max(
          cursorSec + 1,
          (latestBuffered ?? cursorSec) + 1,
          (this.loadedToSec ?? cursorSec) + 1,
        );

        if (windowStart > nowSec) {
          this.reachedDataEnd = true;
          return { reachedDataEnd: true };
        }

        const initialRemaining = this.getRemainingBarsAhead(cursorSec);
        const fetchLimit = initialRemaining === 0 && targetAhead <= this.prefetchThresholdBars
          ? REPLAY_INITIAL_FORWARD_LIMIT
          : Math.min(REPLAY_MAX_FETCH_LIMIT, Math.max(REPLAY_BACKGROUND_FORWARD_LIMIT, targetAhead));

        let emptyWindows = 0;
        let nonEmptyChunks = 0;
        const maxChunksPerCall = targetAhead > this.prefetchThresholdBars ? 3 : 1;

        while (
          !this.disposed
          && windowStart <= nowSec
          && emptyWindows < this.maxEmptyForwardWindows
          && nonEmptyChunks < maxChunksPerCall
        ) {
          const windowEnd = Math.min(nowSec, windowStart + this.windowSeconds);
          const fetched = await this.fetchWithRetry({
            from: windowStart,
            to: windowEnd,
            limit: fetchLimit,
          });

          const strictlyNew = fetched.filter((bar) => bar.time >= windowStart && bar.time <= nowSec);
          this.loadedToSec = Math.max(this.loadedToSec ?? windowEnd, windowEnd);

          if (strictlyNew.length > 0) {
            this.ingestBars(strictlyNew, cursorSec);
            nonEmptyChunks += 1;
            emptyWindows = 0;
            if (windowEnd >= nowSec) {
              if (strictlyNew.length < fetchLimit && this.getRemainingBarsAhead(cursorSec) < targetAhead) {
                this.reachedDataEnd = true;
              }
              return { reachedDataEnd: this.reachedDataEnd };
            }
            if (this.getRemainingBarsAhead(cursorSec) >= targetAhead) {
              return { reachedDataEnd: this.reachedDataEnd };
            }
            const nextLatest = this.getLatestBufferedTimeSec();
            windowStart = Math.max(windowEnd + 1, (nextLatest ?? windowEnd) + 1);
            continue;
          }

          emptyWindows += 1;
          windowStart = windowEnd + 1;
        }

        if (windowStart > nowSec || emptyWindows >= this.maxEmptyForwardWindows) {
          this.reachedDataEnd = true;
        }
        return { reachedDataEnd: this.reachedDataEnd };
      } catch (error) {
        if (!isAbortError(error)) {
          this.lastError = error instanceof Error ? error : new Error(String(error));
        }
        throw error;
      } finally {
        this.inFlightForward = null;
      }
    })();

    this.inFlightForward = task;
    return task;
  }

  /** Non-blocking background prefetch; swallows errors safely into `lastError` (no unhandled rejections). */
  prefetchForwardIfNeeded(
    cursorSec: number,
    onError?: (error: Error) => void,
    minAheadBars?: number,
  ): void {
    if (this.disposed || this.reachedDataEnd || this.inFlightForward) return;
    const targetAhead = this.resolveTargetAheadBars(minAheadBars);
    if (this.getRemainingBarsAhead(cursorSec) >= targetAhead) return;

    void this.ensureForwardBuffer(cursorSec, targetAhead).catch((error) => {
      if (isAbortError(error)) return;
      const err = error instanceof Error ? error : new Error(String(error));
      this.lastError = err;
      onError?.(err);
    });
  }

  private resolveTargetAheadBars(minAheadBars?: number): number {
    const requested = typeof minAheadBars === 'number' && Number.isFinite(minAheadBars) && minAheadBars > 0
      ? Math.floor(minAheadBars)
      : this.prefetchThresholdBars;
    const maxSafeAhead = Math.max(this.prefetchThresholdBars, Math.floor(this.maxCachedBars * 0.4));
    return Math.min(maxSafeAhead, Math.max(this.prefetchThresholdBars, requested));
  }

  /**
   * Loads earlier base bars strictly before `beforeSec` (for left-scroll during replay).
   * Guaranteed to never return bars past `cursorSec`.
   */
  async loadEarlierHistory(beforeSec: number, cursorSec: number): Promise<Candle[]> {
    if (this.disposed || this.reachedDataStart) {
      return this.getBaseBarsUpTo(cursorSec);
    }
    const targetTo = Math.min(Math.floor(beforeSec) - 1, Math.floor(cursorSec));
    if (targetTo <= 0) return this.getBaseBarsUpTo(cursorSec);

    const fetched = await this.fetchWithRetry({
      to: targetTo,
      limit: REPLAY_MAX_FETCH_LIMIT,
    });
    const older = fetched.filter((bar) => bar.time <= targetTo);
    if (older.length === 0) {
      this.reachedDataStart = true;
      return this.getBaseBarsUpTo(cursorSec);
    }
    this.ingestBars(older, cursorSec);
    return this.getBaseBarsUpTo(cursorSec);
  }

  cancelPending(): void {
    for (const controller of this.activeControllers) {
      controller.abort();
    }
    this.activeControllers.clear();
    this.inFlightForward = null;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPending();
    this.bars = [];
  }

  private async fetchForwardFrom(startSec: number, nowSec: number): Promise<Candle[]> {
    const firstTo = Math.min(nowSec, startSec + this.windowSeconds);
    const firstBatch = await this.fetchWithRetry({
      from: startSec,
      to: firstTo,
      limit: REPLAY_INITIAL_FORWARD_LIMIT,
    });
    const firstValid = firstBatch.filter((bar) => bar.time >= startSec && bar.time <= nowSec);
    if (firstValid.length > 0) return firstValid;

    // If the first bounded window was empty and more time remains up to nowSec,
    // probe the remaining span in ONE bounded request instead of chaining multiple empty windows.
    if (firstTo < nowSec) {
      const spanBatch = await this.fetchWithRetry({
        from: firstTo + 1,
        to: nowSec,
        limit: REPLAY_INITIAL_FORWARD_LIMIT,
      });
      const spanValid = spanBatch.filter((bar) => bar.time >= startSec && bar.time <= nowSec);
      if (spanValid.length > 0) return spanValid;
    }

    return [];
  }

  private async fetchWithRetry(query: {
    from?: number;
    to?: number;
    limit?: number;
  }): Promise<Candle[]> {
    const controller = new AbortController();
    this.activeControllers.add(controller);

    try {
      const maxAttempts = this.retryDelaysMs.length + 1;
      let lastErr: unknown = null;

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (this.disposed || controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        try {
          const result = await this.fetcher.fetchCandles({
            symbol: this.symbol,
            timeframe: this.baseTimeframe,
            from: query.from,
            to: query.to,
            limit: query.limit,
            signal: controller.signal,
          });
          return Array.isArray(result) ? result : [];
        } catch (error) {
          if (isAbortError(error) || this.disposed) {
            throw error;
          }
          lastErr = error;
          const delayMs = this.retryDelaysMs[attempt];
          if (delayMs === undefined) break;
          await sleepWithAbort(delayMs, controller.signal);
        }
      }

      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'History fetch failed'));
    } finally {
      this.activeControllers.delete(controller);
    }
  }

  private ingestBars(incoming: readonly Candle[], activeCursorSec: number): void {
    const merged = mergeAscendingUnique(this.bars, incoming);
    this.bars = this.evictToMemoryCap(merged, activeCursorSec);
    if (this.bars.length > 0) {
      this.loadedFromSec = this.bars[0].time;
      this.loadedToSec = Math.max(this.loadedToSec ?? this.bars[this.bars.length - 1].time, this.bars[this.bars.length - 1].time);
    }
  }

  /**
   * Enforces `maxCachedBars` cap by evicting oldest bars far behind the cursor
   * first (preserving active lookahead + recent warmup history around cursor).
   */
  private evictToMemoryCap(sortedBars: Candle[], activeCursorSec: number): Candle[] {
    if (sortedBars.length <= this.maxCachedBars) {
      return sortedBars;
    }
    const cursorIdx = lowerBoundTime(sortedBars, activeCursorSec);
    const keepBehind = Math.min(cursorIdx, Math.floor(this.maxCachedBars * 0.7));
    let startIdx = Math.max(0, cursorIdx - keepBehind);
    let endIdx = startIdx + this.maxCachedBars;
    if (endIdx > sortedBars.length) {
      endIdx = sortedBars.length;
      startIdx = Math.max(0, endIdx - this.maxCachedBars);
    }
    return sortedBars.slice(startIdx, endIdx);
  }
}
