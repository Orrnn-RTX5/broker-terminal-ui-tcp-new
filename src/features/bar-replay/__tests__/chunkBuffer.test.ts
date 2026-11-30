import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../../types/chart';
import { ReplayChunkBuffer } from '../chunkBuffer';
import type { ReplayHistoryFetcher } from '../types';

const makeM1Bars = (startSec: number, count: number, stepSec = 60): Candle[] => {
  const result: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = startSec + i * stepSec;
    const base = 1.1 + i * 0.0001;
    result.push({
      time: t,
      open: base,
      high: base + 0.0005,
      low: base - 0.0005,
      close: base + 0.0002,
      volume: 10,
    });
  }
  return result;
};

const createDatasetFetcher = (
  allBars: readonly Candle[],
  onFetch?: (opts: Parameters<ReplayHistoryFetcher['fetchCandles']>[0]) => void,
): ReplayHistoryFetcher => ({
  fetchCandles: vi.fn(async (opts) => {
    onFetch?.(opts);
    if (opts.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    let filtered = allBars.slice();
    if (opts.from !== undefined) {
      filtered = filtered.filter((b) => b.time >= opts.from!);
    }
    if (opts.to !== undefined) {
      filtered = filtered.filter((b) => b.time <= opts.to!);
    }
    if (opts.limit !== undefined && filtered.length > opts.limit) {
      if (opts.from !== undefined) {
        filtered = filtered.slice(0, opts.limit);
      } else {
        filtered = filtered.slice(filtered.length - opts.limit);
      }
    }
    return filtered.map((b) => ({ ...b }));
  }),
});

describe('ReplayChunkBuffer', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads bounded initial warmup + forward window and strictly clamps reads to cursorSec', async () => {
    const startSec = 1_700_000_000;
    const allBars = makeM1Bars(startSec, 1_200);
    const requestedCursor = startSec + 400 * 60;
    const nowSec = allBars[allBars.length - 1].time;

    const queries: Array<{ from?: number; to?: number; limit?: number }> = [];
    const fetcher = createDatasetFetcher(allBars, (q) => {
      queries.push({ from: q.from, to: q.to, limit: q.limit });
    });

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
      windowSeconds: 300 * 60, // 300 M1 bars per forward window
      prefetchThresholdBars: 50,
    });

    const initial = await buffer.loadInitialWindow(requestedCursor, 200);
    expect(initial.actualCursorSec).toBe(requestedCursor);
    expect(initial.clampedToEarliest).toBe(false);
    expect(queries.length).toBeGreaterThanOrEqual(2); // warmup + forward chunk

    // Strict cursor clamp: NEVER returns any bar > requestedCursor
    const visible = buffer.getBaseBarsUpTo(requestedCursor);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible[visible.length - 1].time).toBe(requestedCursor);
    expect(visible.every((b) => b.time <= requestedCursor)).toBe(true);

    // countBack cap honored without leaking future bars
    const last10 = buffer.getBaseBarsUpTo(requestedCursor, 10);
    expect(last10).toHaveLength(10);
    expect(last10[last10.length - 1].time).toBe(requestedCursor);

    // Forward lookahead bars are buffered in RAM but strictly hidden from getBaseBarsUpTo
    expect(buffer.getRemainingBarsAhead(requestedCursor)).toBeGreaterThan(0);
    buffer.dispose();
  });

  it('triggers proactive forward prefetch before buffer dries up', async () => {
    const startSec = 1_700_000_000;
    const allBars = makeM1Bars(startSec, 500);
    const cursor0 = startSec + 100 * 60;
    const nowSec = allBars[allBars.length - 1].time;
    const fetcher = createDatasetFetcher(allBars);

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
      windowSeconds: 60 * 60, // 60 bars per window
      prefetchThresholdBars: 20,
    });

    await buffer.loadInitialWindow(cursor0, 100);
    const initialCalls = (fetcher.fetchCandles as ReturnType<typeof vi.fn>).mock.calls.length;
    const initialLatest = buffer.getLatestBufferedTimeSec()!;

    // Advance cursor close to buffer edge (< 20 bars ahead) and invoke non-blocking prefetch
    const nearEdgeCursor = initialLatest - 10 * 60;
    buffer.prefetchForwardIfNeeded(nearEdgeCursor);

    // Wait for background prefetch fetch + ingestion to complete
    await vi.waitFor(() => {
      expect((fetcher.fetchCandles as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(initialCalls);
      expect(buffer.getLatestBufferedTimeSec()!).toBeGreaterThan(initialLatest);
    });
    buffer.dispose();
  });

  it('cancels stale in-flight requests on cancelPending and dispose', async () => {
    const signals: AbortSignal[] = [];
    const fetcher: ReplayHistoryFetcher = {
      fetchCandles: vi.fn((opts) => new Promise((_resolve, reject) => {
        if (opts.signal) {
          signals.push(opts.signal);
          opts.signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }
      })),
    };

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => 1_700_100_000,
    });

    const pendingPromise = buffer.loadInitialWindow(1_700_050_000);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    buffer.cancelPending();
    expect(signals[0].aborted).toBe(true);
    await expect(pendingPromise).rejects.toThrow();

    // Dispose also aborts any subsequent in-flight request
    const pending2 = buffer.loadInitialWindow(1_700_050_000);
    expect(signals).toHaveLength(2);
    buffer.dispose();
    expect(signals[1].aborted).toBe(true);
    await expect(pending2).rejects.toThrow();
    expect(buffer.getCachedBarCount()).toBe(0);
  });

  it('retries transient fetch failures with exponential backoff and succeeds once backend recovers', async () => {
    vi.useFakeTimers();
    const startSec = 1_700_000_000;
    const bars = makeM1Bars(startSec, 50);
    let attempts = 0;

    const fetcher: ReplayHistoryFetcher = {
      fetchCandles: vi.fn(async (opts) => {
        attempts += 1;
        // Fail first 2 warmup attempts transiently, succeed on attempt 3
        if (attempts <= 2) {
          throw new Error(`Transient HTTP 503 #${attempts}`);
        }
        return bars.filter((b) => (opts.from === undefined || b.time >= opts.from) && (opts.to === undefined || b.time <= opts.to));
      }),
    };

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => bars[bars.length - 1].time,
      retryDelaysMs: [100, 200, 400],
    });

    const loadPromise = buffer.loadInitialWindow(bars[25].time, 25);
    // Advance past 100ms + 200ms retry delays
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(200);

    const res = await loadPromise;
    expect(attempts).toBeGreaterThanOrEqual(3);
    expect(res.actualCursorSec).toBe(bars[25].time);
    buffer.dispose();
  });

  it('enforces maxCachedBars memory cap by evicting oldest bars far behind cursor', async () => {
    const startSec = 1_700_000_000;
    const allBars = makeM1Bars(startSec, 1_500);
    const nowSec = allBars[allBars.length - 1].time;
    const fetcher = createDatasetFetcher(allBars);

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
      maxCachedBars: 500, // minimum cap is 500
      windowSeconds: 300 * 60,
      prefetchThresholdBars: 200,
    });

    let cursor = startSec + 300 * 60;
    await buffer.loadInitialWindow(cursor, 300);
    expect(buffer.getCachedBarCount()).toBeLessThanOrEqual(500);

    // Advance cursor forward and load additional chunks
    for (let step = 0; step < 5; step += 1) {
      cursor += 200 * 60;
      await buffer.ensureForwardBuffer(cursor);
      expect(buffer.getCachedBarCount()).toBeLessThanOrEqual(500);
    }

    // Oldest bars far behind cursor were evicted while data around cursor stays intact
    expect(buffer.getEarliestBufferedTimeSec()!).toBeGreaterThan(startSec);
    expect(buffer.getBaseBarsUpTo(cursor).length).toBeGreaterThan(0);
    buffer.dispose();
  });

  it('bridges empty weekend/holiday market gaps across multiple windows without stalling', async () => {
    // Friday bars, then 5-day gap, then Wednesday bars
    const fridayStart = 1_700_000_000;
    const fridayBars = makeM1Bars(fridayStart, 20);
    const afterGapStart = fridayStart + 5 * 86_400; // 5 days later
    const afterGapBars = makeM1Bars(afterGapStart, 20);
    const allBars = [...fridayBars, ...afterGapBars];
    const nowSec = afterGapBars[afterGapBars.length - 1].time;
    const fetcher = createDatasetFetcher(allBars);

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
      windowSeconds: 2 * 86_400, // 2-day window -> requires bridging 2 empty windows across 5-day gap
      maxEmptyForwardWindows: 4,
      prefetchThresholdBars: 10,
    });

    const cursor = fridayBars[fridayBars.length - 1].time;
    await buffer.loadInitialWindow(cursor, 20);
    expect(buffer.getRemainingBarsAhead(cursor)).toBe(20);

    // Next step slice automatically jumps across the closed-market gap to first post-gap bar
    const slice = buffer.getNextStepSlice(cursor, 60);
    expect(slice.bars).toHaveLength(1);
    expect(slice.bars[0].time).toBe(afterGapStart);
    expect(slice.nextCursorSec).toBe(afterGapStart);
    buffer.dispose();
  });

  it('discovers earliest available bar via backward pagination and clamps overly early start requests', async () => {
    const earliestSec = 1_700_100_000;
    const allBars = makeM1Bars(earliestSec, 200);
    const nowSec = allBars[allBars.length - 1].time;
    const fetcher = createDatasetFetcher(allBars);

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
      windowSeconds: 86_400,
    });

    const discovered = await buffer.findEarliestAvailableTime(nowSec);
    expect(discovered).toBe(earliestSec);

    // Requesting a start point earlier than earliestSec clamps cleanly to earliestSec
    const loadRes = await buffer.loadInitialWindow(earliestSec - 3600, 100);
    expect(loadRes.clampedToEarliest).toBe(true);
    expect(loadRes.actualCursorSec).toBe(earliestSec);
    buffer.dispose();
  });

  it('hydrates synchronously in 0 network calls when warm seed bars cover the cut point', async () => {
    const startSec = 1_700_000_000;
    const allBars = makeM1Bars(startSec, 400);
    const cutCursor = allBars[150].time;
    const nowSec = allBars[allBars.length - 1].time;
    const fetcher = createDatasetFetcher(allBars);

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
      prefetchThresholdBars: 100,
    });

    const hydrated = buffer.tryHydrateFromSeed(cutCursor, allBars, 200);
    expect(hydrated).not.toBeNull();
    expect(hydrated?.actualCursorSec).toBe(cutCursor);
    expect(hydrated?.clampedToEarliest).toBe(false);
    // 249 bars remain ahead (>= 100 threshold) -> zero network fetches fired!
    expect(fetcher.fetchCandles).not.toHaveBeenCalled();

    const visible = buffer.getBaseBarsUpTo(cutCursor);
    expect(visible).toHaveLength(151);
    expect(visible.every((bar) => bar.time <= cutCursor)).toBe(true);
    expect(buffer.getRemainingBarsAhead(cutCursor)).toBe(249);
    buffer.dispose();
  });

  it('unlocks immediately on warmup without blocking on slow forward lookahead when awaitForwardBuffer is false', async () => {
    const startSec = 1_700_000_000;
    const allBars = makeM1Bars(startSec, 300);
    const cutCursor = allBars[120].time;
    const nowSec = allBars[allBars.length - 1].time;

    let resolveForward: ((bars: Candle[]) => void) | null = null;
    const fetcher: ReplayHistoryFetcher = {
      fetchCandles: vi.fn((opts) => {
        if (opts.from === undefined) {
          return Promise.resolve(allBars.filter((b) => b.time <= (opts.to ?? nowSec)));
        }
        return new Promise<Candle[]>((resolve) => {
          resolveForward = resolve;
        });
      }),
    };

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
      prefetchThresholdBars: 50,
    });

    // Must resolve IMMEDIATELY once warmup returns, even while forward fetch is still pending!
    const initial = await buffer.loadInitialWindow(cutCursor, 120, { awaitForwardBuffer: false });
    expect(initial.actualCursorSec).toBe(cutCursor);
    expect(resolveForward).not.toBeNull();
    expect(buffer.getBaseBarsUpTo(cutCursor)).toHaveLength(121);

    // Completing the background forward fetch seamlessly populates lookahead bars.
    resolveForward!(allBars.filter((b) => b.time > cutCursor));
    await vi.waitFor(() => {
      expect(buffer.getRemainingBarsAhead(cutCursor)).toBe(179);
    });
    buffer.dispose();
  });

  it('recovers with a bounded range query if backend ignores to-only warmup filter', async () => {
    const startSec = 1_700_000_000;
    const allBars = makeM1Bars(startSec, 300);
    const cutCursor = allBars[100].time;
    const nowSec = allBars[allBars.length - 1].time;

    const fetcher: ReplayHistoryFetcher = {
      fetchCandles: vi.fn(async (opts) => {
        // Simulate a backend that ignores `to` when `from` is omitted and returns newest bars.
        if (opts.from === undefined) {
          return allBars.slice(200);
        }
        return allBars.filter((b) => b.time >= opts.from! && (opts.to === undefined || b.time <= opts.to));
      }),
    };

    const buffer = new ReplayChunkBuffer({
      symbol: 'EURUSD',
      baseTimeframe: 'M1',
      fetcher,
      nowSecProvider: () => nowSec,
    });

    const res = await buffer.loadInitialWindow(cutCursor, 100, { awaitForwardBuffer: false });
    expect(res.actualCursorSec).toBe(cutCursor);
    expect(res.clampedToEarliest).toBe(false);
    expect(buffer.getBaseBarsUpTo(cutCursor)).toHaveLength(101);
    buffer.dispose();
  });
});
