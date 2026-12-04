import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';
import type { Candle } from '../../../types/chart';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import {
  clearAllReplayLiveTradingBlocks,
  isReplayLiveTradingBlocked,
} from '../liveOrderGuard';
import {
  REPLAY_NOTICE_DATA_POINT_UNAVAILABLE,
  REPLAY_NOTICE_END_OF_REPLAY,
  REPLAY_NOTICE_START_CLAMPED,
  ReplayController,
  type ReplayControllerNotice,
} from '../replayController';
import { clearReplaySession, loadReplaySession } from '../sessionStorage';
import type { ReplayBaseTimeframe, ReplayHistoryFetcher } from '../types';
import {
  REPLAY_NOTICE_SYMBOL_CHANGED,
  useReplayStore,
} from '../useReplayStore';

const makeBars = (startSec: number, count: number, stepSec = 60, startPrice = 1.1): Candle[] => {
  const bars: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    const open = Number((startPrice + i * 0.0001).toFixed(5));
    const close = Number((open + 0.0002).toFixed(5));
    bars.push({
      time: startSec + i * stepSec,
      open,
      high: Number((close + 0.0002).toFixed(5)),
      low: Number((open - 0.0002).toFixed(5)),
      close,
      volume: 10 + (i % 7),
    });
  }
  return bars;
};

const createMultiTfFetcher = (datasets: Partial<Record<ReplayBaseTimeframe, readonly Candle[]>>): ReplayHistoryFetcher => ({
  fetchCandles: vi.fn(async (opts) => {
    if (opts.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const tfKey: ReplayBaseTimeframe = opts.timeframe === 'D1' ? 'D1' : 'M1';
    const source = datasets[tfKey] ?? [];
    let filtered = source.slice();
    if (opts.from !== undefined) {
      filtered = filtered.filter((b) => b.time >= opts.from!);
    }
    if (opts.to !== undefined) {
      filtered = filtered.filter((b) => b.time <= opts.to!);
    }
    if (opts.limit !== undefined && filtered.length > opts.limit) {
      filtered = opts.from !== undefined
        ? filtered.slice(0, opts.limit)
        : filtered.slice(filtered.length - opts.limit);
    }
    return filtered.map((b) => ({ ...b }));
  }),
});

describe('ReplayController', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('drives the full state machine with play, pause, togglePlayPause, stepForward, stepBack, and end-of-replay', async () => {
    vi.useFakeTimers();
    const startSec = 1_700_000_000;
    const m1Bars = makeBars(startSec, 15, 60);
    const nowSec = m1Bars[m1Bars.length - 1].time;
    const fetcher = createMultiTfFetcher({ M1: m1Bars });

    const notices: ReplayControllerNotice[] = [];
    const steppedBarTimes: number[] = [];
    const statuses: string[] = [];

    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'M5',
      updateInterval: 'M1',
      autoSelectInterval: false,
      speed: 2, // 500ms per step
      fetcher,
      nowSecProvider: () => nowSec,
      onStateChange: (st) => statuses.push(st.status),
      onStepBaseBars: (bars) => steppedBarTimes.push(...bars.map((b) => b.time)),
      onNotice: (n) => notices.push(n),
    });

    expect(controller.getStatus()).toBe('idle');

    controller.enterSelectionMode();
    expect(controller.getStatus()).toBe('selecting');

    // Start at bar index 10 (5 bars remaining ahead: indices 11..14 => 4 bars)
    const startCursor = m1Bars[10].time;
    const started = await controller.startAtTime(startCursor, 11);
    expect(started.actualCursorSec).toBe(startCursor);
    expect(started.clampedToEarliest).toBe(false);
    expect(controller.getStatus()).toBe('paused');
    expect(controller.getState().canStepBack).toBe(true);
    // Strict cursor clamp
    expect(controller.getCandles().every((c) => c.time <= startCursor)).toBe(true);

    // Manual stepForward advances by 1 M1 bar (bar 11) and notifies broker callback
    const stepped = await controller.stepForward();
    expect(stepped).toBe(true);
    expect(controller.getCursorSec()).toBe(m1Bars[11].time);
    expect(steppedBarTimes).toEqual([m1Bars[11].time]);
    expect(controller.getStatus()).toBe('paused');

    // Manual stepBack rewinds cleanly to bar 10
    const rewound = await controller.stepBack();
    expect(rewound).toBe(true);
    expect(controller.getCursorSec()).toBe(m1Bars[10].time);

    // Play at 2x (500ms per step): 2 ticks = 1000ms -> advances to bar 11 then bar 12
    controller.togglePlayPause();
    expect(controller.getStatus()).toBe('playing');
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.getCursorSec()).toBe(m1Bars[12].time);

    // Pause via togglePlayPause
    controller.togglePlayPause();
    expect(controller.getStatus()).toBe('paused');
    await vi.advanceTimersByTimeAsync(2000);
    expect(controller.getCursorSec()).toBe(m1Bars[12].time); // frozen while paused

    // Resume play until end of data (bars 13 and 14)
    controller.play();
    await vi.advanceTimersByTimeAsync(1000);
    expect(controller.getCursorSec()).toBe(m1Bars[14].time);
    expect(controller.getStatus()).toBe('ended');
    expect(notices.some((n) => n.message === REPLAY_NOTICE_END_OF_REPLAY)).toBe(true);

    // Stepping back from earliest buffered bar eventually disables stepBack
    for (let i = 0; i < 20; i += 1) {
      const ok = await controller.stepBack();
      if (!ok) break;
    }
    expect(controller.getCursorSec()).toBe(m1Bars[0].time);
    expect(controller.getState().canStepBack).toBe(false);
    expect(await controller.stepBack()).toBe(false);

    controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(statuses).toContain('selecting');
    expect(statuses).toContain('playing');
    expect(statuses).toContain('ended');
  });

  it('keeps speed and updateInterval strictly independent and reschedules mid-playback speed changes immediately', async () => {
    vi.useFakeTimers();
    const startSec = 1_700_000_000;
    const m1Bars = makeBars(startSec, 120, 60);
    const nowSec = m1Bars[m1Bars.length - 1].time;
    const fetcher = createMultiTfFetcher({ M1: m1Bars });

    const stepSizes: number[] = [];
    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'H1',
      speed: 1, // 1000ms per step
      updateInterval: 'M5', // 5 M1 bars per step
      autoSelectInterval: false,
      fetcher,
      nowSecProvider: () => nowSec,
      onStepBaseBars: (bars) => stepSizes.push(bars.length),
    });

    await controller.startAtTime(m1Bars[10].time, 11);
    controller.play();

    // At 1x (1000ms), 1 step advances 5 M1 bars
    await vi.advanceTimersByTimeAsync(1000);
    expect(stepSizes).toEqual([5]);
    expect(controller.getCursorSec()).toBe(m1Bars[15].time);

    // Change speed mid-playback to 10x (100ms/step) without changing updateInterval (still M5)
    controller.setSpeed(10);
    await vi.advanceTimersByTimeAsync(300); // 3 steps of 5 M1 bars = 15 M1 bars
    expect(stepSizes).toEqual([5, 5, 5, 5]);
    expect(controller.getCursorSec()).toBe(m1Bars[30].time);

    // Change updateInterval to M15 while still at 10x (100ms/step)
    controller.setUpdateInterval('M15');
    await vi.advanceTimersByTimeAsync(100);
    expect(stepSizes[stepSizes.length - 1]).toBe(15);
    expect(controller.getCursorSec()).toBe(m1Bars[45].time);

    // Auto-select interval restores 'auto' (H1 = 60 M1 bars per step)
    controller.setAutoSelectInterval(true);
    expect(controller.getUpdateInterval()).toBe('auto');
    await vi.advanceTimersByTimeAsync(100);
    expect(stepSizes[stepSizes.length - 1]).toBe(60);

    controller.dispose();
  });

  it('transitions to buffering when forward chunk is slow and resumes playing seamlessly upon arrival', async () => {
    vi.useFakeTimers();
    const startSec = 1_700_000_000;
    const chunk1 = makeBars(startSec, 12, 60); // 0..11
    const chunk2 = makeBars(startSec + 12 * 60, 10, 60); // 12..21
    const nowSec = chunk2[chunk2.length - 1].time;

    let releaseChunk2: (() => void) | null = null;
    let delayNextChunk2 = true;
    const fetcher: ReplayHistoryFetcher = {
      fetchCandles: vi.fn((opts) => {
        // Warmup request (no `from`)
        if (opts.from === undefined) {
          return Promise.resolve(chunk1.filter((b) => opts.to === undefined || b.time <= opts.to));
        }
        // First forward window covers up to chunk1 end (windowSeconds = 60s)
        if (opts.from <= chunk1[chunk1.length - 1].time) {
          return Promise.resolve(
            chunk1.filter((b) => b.time >= opts.from! && (opts.to === undefined || b.time <= opts.to)),
          );
        }
        // Delay the first chunk2 request to exercise buffering -> auto-resume, then serve remaining chunk2 bars normally
        if (delayNextChunk2) {
          delayNextChunk2 = false;
          return new Promise<Candle[]>((resolve) => {
            releaseChunk2 = () => resolve(chunk2.filter((b) => b.time >= opts.from!));
          });
        }
        return Promise.resolve(
          chunk2.filter((b) => b.time >= opts.from! && (opts.to === undefined || b.time <= opts.to)),
        );
      }),
    };

    const statuses: string[] = [];
    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'M1',
      speed: 2, // 500ms/step
      fetcher,
      nowSecProvider: () => nowSec,
      windowSeconds: 60, // 1 minute per chunk so chunk1's forward window stops strictly before chunk2
      prefetchThresholdBars: 10,
      onStateChange: (s) => statuses.push(s.status),
    });

    // Start at bar 10 -> initial forward window loads bar 11 (only 1 bar ahead)
    await controller.startAtTime(chunk1[10].time, 11);
    controller.play();

    // Tick 1 at 500ms plays bar 11 (and triggers background prefetch for chunk2 which stays pending)
    await vi.advanceTimersByTimeAsync(500);
    expect(controller.getCursorSec()).toBe(chunk1[11].time);

    // Tick 2 at 1000ms hits empty buffer -> transitions to 'buffering'
    await vi.advanceTimersByTimeAsync(500);
    expect(controller.getStatus()).toBe('buffering');
    expect(releaseChunk2).not.toBeNull();

    // Release delayed chunk2 -> automatically plays bar 12 and resumes 'playing'!
    releaseChunk2!();
    await Promise.resolve();
    await Promise.resolve();
    await vi.waitFor(() => {
      expect(controller.getStatus()).toBe('playing');
    });
    expect(controller.getCursorSec()).toBe(chunk2[0].time);

    // Next tick continues seamlessly at 2x
    await vi.advanceTimersByTimeAsync(500);
    expect(controller.getCursorSec()).toBe(chunk2[1].time);
    expect(statuses).toContain('buffering');

    controller.dispose();
  });

  it('recovers cleanly from fetch errors with zero unhandled rejections', async () => {
    vi.useFakeTimers();
    const startSec = 1_700_000_000;
    const chunk1 = makeBars(startSec, 11, 60); // 0..10
    const chunk2 = makeBars(startSec + 11 * 60, 10, 60); // 11..20
    const nowSec = chunk2[chunk2.length - 1].time;

    let failForward = true;
    const fetcher: ReplayHistoryFetcher = {
      fetchCandles: vi.fn(async (opts) => {
        if (opts.from === undefined) {
          return chunk1.filter((b) => opts.to === undefined || b.time <= opts.to);
        }
        if (opts.from <= chunk1[chunk1.length - 1].time) {
          return chunk1.filter((b) => b.time >= opts.from! && (opts.to === undefined || b.time <= opts.to));
        }
        if (failForward) {
          throw new Error('Upstream history outage');
        }
        return chunk2.filter((b) => b.time >= opts.from! && (opts.to === undefined || b.time <= opts.to));
      }),
    };

    const notices: ReplayControllerNotice[] = [];
    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'M1',
      speed: 2,
      fetcher,
      nowSecProvider: () => nowSec,
      windowSeconds: 60,
      prefetchThresholdBars: 10,
      retryDelaysMs: [], // no retry delay for immediate error test
      onNotice: (n) => notices.push(n),
    });

    // Start at bar 9 -> bar 10 loads from chunk1 (1 bar ahead), chunk2 fails
    await controller.startAtTime(chunk1[9].time, 10);
    controller.play();

    // Tick 1 plays bar 10
    await vi.advanceTimersByTimeAsync(500);
    expect(controller.getCursorSec()).toBe(chunk1[10].time);

    // Tick 2 hits empty buffer -> tries chunk2 -> fails cleanly into 'error'
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => {
      expect(controller.getStatus()).toBe('error');
    });
    expect(controller.getState().errorMessage).toContain('Upstream history outage');
    expect(notices.some((n) => n.kind === 'error')).toBe(true);

    // Backend recovers -> calling play() clears error and resumes cleanly!
    failForward = false;
    controller.play();
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => {
      expect(controller.getCursorSec()).toBe(chunk2[0].time);
    });
    expect(controller.getStatus()).toBe('playing');

    controller.dispose();
  });

  it('switches timeframes seamlessly at exact cursor and emits bottom-left "Data point unavailable" when M1 history is missing', async () => {
    const dayStart = Math.floor(Date.parse('2024-01-01T00:00:00Z') / 1000);
    // D1 history spans 60 days from 2024-01-01
    const d1Bars = makeBars(dayStart, 60, 86_400, 1.05);
    // M1 history only exists for the LAST 10 days (starting day 50)
    const m1AvailableStart = dayStart + 50 * 86_400;
    const m1Bars = makeBars(m1AvailableStart, 600, 60, 1.1);
    const nowSec = d1Bars[d1Bars.length - 1].time;

    const fetcher = createMultiTfFetcher({ D1: d1Bars, M1: m1Bars });
    const notices: ReplayControllerNotice[] = [];

    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'W1',
      fetcher,
      nowSecProvider: () => nowSec,
      onNotice: (n) => notices.push(n),
    });

    // Start W1 replay at day 10 (where M1 history does NOT exist!)
    const earlyCursor = d1Bars[10].time;
    await controller.startAtTime(earlyCursor, 11);
    expect(controller.getTimeframe()).toBe('W1');
    expect(controller.getUpdateInterval()).toBe('D1');

    // Attempt to switch W1 -> H1 at earlyCursor -> M1 unavailable!
    const switchedDownFail = await controller.switchTimeframe('H1');
    expect(switchedDownFail).toBe(false);
    expect(controller.getTimeframe()).toBe('W1'); // preserved!
    expect(controller.getCursorSec()).toBe(earlyCursor); // preserved!
    expect(notices).toContainEqual({
      kind: 'warning',
      message: REPLAY_NOTICE_DATA_POINT_UNAVAILABLE,
      placement: 'bottom-left',
    });

    // Same-base switch W1 -> MN succeeds immediately at exact same cursor
    const switchedToMn = await controller.switchTimeframe('MN');
    expect(switchedToMn).toBe(true);
    expect(controller.getTimeframe()).toBe('MN');
    expect(controller.getCursorSec()).toBe(earlyCursor);

    // Move to day 50 where both D1 and M1 data exist, then switch MN -> H1 -> M5 at exact cursor
    const lateDayCursor = d1Bars[50].time;
    const lateStart = await controller.startAtTime(lateDayCursor, 60);
    expect(lateStart.actualCursorSec).toBe(lateDayCursor);
    const switchedToH1 = await controller.switchTimeframe('H1');
    expect(switchedToH1).toBe(true);
    expect(controller.getTimeframe()).toBe('H1');
    expect(controller.getCursorSec()).toBe(lateDayCursor);

    // Same-base M1 switch H1 -> M5 rebuilds cleanly from buffer without extra network fetch
    const callsBefore = (fetcher.fetchCandles as ReturnType<typeof vi.fn>).mock.calls.length;
    const switchedToM5 = await controller.switchTimeframe('M5');
    expect(switchedToM5).toBe(true);
    expect(controller.getTimeframe()).toBe('M5');
    expect(controller.getCursorSec()).toBe(lateDayCursor);
    expect((fetcher.fetchCandles as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);

    controller.dispose();
  });

  it('supports all start modes: select date, start too early clamp, first available, and random bar', async () => {
    const startSec = 1_700_000_000;
    const m1Bars = makeBars(startSec, 200, 60);
    const nowSec = m1Bars[m1Bars.length - 1].time;
    const fetcher = createMultiTfFetcher({ M1: m1Bars });
    const notices: ReplayControllerNotice[] = [];

    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'M5',
      fetcher,
      nowSecProvider: () => nowSec,
      randomProvider: () => 0.5,
      onNotice: (n) => notices.push(n),
    });

    // 1. Start earlier than available data -> clamps to earliest bar with notice
    const earlyRes = await controller.startAtTime(startSec - 7200);
    expect(earlyRes.clampedToEarliest).toBe(true);
    expect(earlyRes.actualCursorSec).toBe(startSec);
    expect(notices.some((n) => n.message === REPLAY_NOTICE_START_CLAMPED)).toBe(true);

    // 2. Start at first available
    const firstCursor = await controller.startAtFirstAvailable();
    expect(firstCursor).toBe(startSec);
    expect(controller.getStatus()).toBe('paused');

    // 3. Start at random bar -> guaranteed >= 60 warmup bars before & >= 30 bars ahead
    const randomCursor = await controller.startAtRandomBar();
    expect(randomCursor).not.toBeNull();
    const pickedIdx = m1Bars.findIndex((b) => b.time === randomCursor);
    expect(pickedIdx).toBeGreaterThanOrEqual(60);
    expect(m1Bars.length - 1 - pickedIdx).toBeGreaterThanOrEqual(30);

    // 4. loadEarlierHistory stays strictly <= cursorSec
    const earlier = await controller.loadEarlierHistory(m1Bars[5].time);
    expect(earlier.every((c) => c.time <= randomCursor!)).toBe(true);

    controller.dispose();
  });

  it('completes 50 start/play/exit cycles with zero leaked timers or residual state', async () => {
    vi.useFakeTimers();
    const startSec = 1_700_000_000;
    const m1Bars = makeBars(startSec, 100, 60);
    const nowSec = m1Bars[m1Bars.length - 1].time;
    const fetcher = createMultiTfFetcher({ M1: m1Bars });

    for (let cycle = 0; cycle < 50; cycle += 1) {
      const controller = new ReplayController({
        symbol: 'EURUSD',
        timeframe: 'M5',
        speed: 10,
        fetcher,
        nowSecProvider: () => nowSec,
      });

      controller.enterSelectionMode();
      await controller.startAtTime(m1Bars[20 + (cycle % 30)].time, 20);
      controller.play();
      await vi.advanceTimersByTimeAsync(250);
      controller.dispose();

      expect(vi.getTimerCount()).toBe(0);
      expect(controller.getCandles()).toEqual([]);
      expect(controller.getCursorSec()).toBeNull();
      expect(controller.getStatus()).toBe('idle');
    }

    expect(vi.getTimerCount()).toBe(0);
  });

  it('cuts instantly without entering buffering when warm seed bars cover the cut point, and reuses buffer on re-cut', async () => {
    const startSec = 1_700_000_000;
    const m1Bars = makeBars(startSec, 400, 60);
    const nowSec = m1Bars[m1Bars.length - 1].time;
    const fetcher = createMultiTfFetcher({ M1: m1Bars });
    const statuses: string[] = [];

    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'M5',
      fetcher,
      nowSecProvider: () => nowSec,
      prefetchThresholdBars: 50,
      seedBarsProvider: () => m1Bars,
      onStateChange: (s) => statuses.push(s.status),
    });

    controller.enterSelectionMode();
    const cut1 = await controller.startAtTime(m1Bars[150].time);
    expect(cut1.actualCursorSec).toBe(m1Bars[150].time);
    expect(controller.getStatus()).toBe('paused');
    expect(statuses).not.toContain('buffering');
    expect(fetcher.fetchCandles).not.toHaveBeenCalled();

    // Re-cutting to another bar on the same symbol/base also hits warm buffer with 0 fetches
    const cut2 = await controller.startAtTime(m1Bars[220].time);
    expect(cut2.actualCursorSec).toBe(m1Bars[220].time);
    expect(controller.getStatus()).toBe('paused');
    expect(statuses).not.toContain('buffering');
    expect(fetcher.fetchCandles).not.toHaveBeenCalled();

    controller.dispose();
  });

  it('unlocks Play immediately after cold warmup without waiting on a slow forward chunk', async () => {
    const startSec = 1_700_000_000;
    const m1Bars = makeBars(startSec, 200, 60);
    const cutCursor = m1Bars[100].time;
    const nowSec = m1Bars[m1Bars.length - 1].time;

    let releaseForward: (() => void) | null = null;
    const fetcher: ReplayHistoryFetcher = {
      fetchCandles: vi.fn((opts) => {
        if (opts.from === undefined) {
          return Promise.resolve(m1Bars.filter((b) => b.time <= (opts.to ?? nowSec)));
        }
        return new Promise<Candle[]>((resolve) => {
          releaseForward = () => resolve(m1Bars.filter((b) => b.time >= opts.from! && b.time <= (opts.to ?? nowSec)));
        });
      }),
    };

    const controller = new ReplayController({
      symbol: 'EURUSD',
      timeframe: 'M5',
      fetcher,
      nowSecProvider: () => nowSec,
    });

    controller.enterSelectionMode();
    const res = await controller.startAtTime(cutCursor, 100);
    // Play button is IMMEDIATELY ready ('paused') while forward chunk is still in flight!
    expect(res.actualCursorSec).toBe(cutCursor);
    expect(controller.getStatus()).toBe('paused');
    expect(releaseForward).not.toBeNull();

    releaseForward!();
    await Promise.resolve();
    controller.dispose();
  });
});

describe('useReplayStore orchestration', () => {
  const scopeKey = 'vitest:replay-store-scope';

  beforeEach(() => {
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '100001',
      authToken: 'test-jwt',
      tokenExpiresAt: null,
    });
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    useReplayStore.getState().dismissSummaryModal();
    useReplayStore.getState().dismissNotice();
    clearReplaySession(scopeKey);
    clearAllReplayLiveTradingBlocks();
    __setBarReplayFlagOverridesForTests(null);
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('coordinates liveOrderGuard, simulated trading, auto-save, resume prompt, summary modal, and symbol-change exit', async () => {
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    clearReplaySession(scopeKey);

    const startSec = 1_700_000_000;
    const m1Bars = makeBars(startSec, 80, 60, 1.1);
    const fetcher = createMultiTfFetcher({ M1: m1Bars });

    // 1. Open replay with no saved session -> enters selecting & engages liveOrderGuard immediately
    useReplayStore.getState().openReplay({
      panelId: 'chart-1',
      symbol: 'EURUSD',
      timeframe: 'M5',
      chartType: 'candlestick',
      accountScopeKey: scopeKey,
      fetcher,
    });

    expect(isReplayLiveTradingBlocked()).toBe(true);
    expect(useReplayStore.getState().status).toBe('selecting');
    expect(useReplayStore.getState().resumePromptSession).toBeNull();

    // 2. Select bar -> seeds simulated broker quote -> play -> place simulated market order -> step -> exit
    await useReplayStore.getState().selectBarTime(m1Bars[30].time);
    expect(useReplayStore.getState().status).toBe('paused');
    expect(useReplayStore.getState().simQuote).not.toBeNull();

    // Trading while paused succeeds by default for bar-by-bar backtesting
    const pausedOrder = useReplayStore.getState().simPlaceMarketOrder({ side: 'BUY', volume: 0.1 });
    expect(pausedOrder.ok).toBe(true);
    expect(useReplayStore.getState().simPositions).toHaveLength(1);

    // Step forward evaluates open position while paused
    await useReplayStore.getState().stepForward();
    const cursorBeforeExit = useReplayStore.getState().cursorSec;
    expect(cursorBeforeExit).not.toBeNull();

    // Exit saves session, shows summary modal, discards simulated broker, and unblocks liveOrderGuard
    useReplayStore.getState().exitReplay({ saveSession: true, showSummary: true });
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(useReplayStore.getState().status).toBe('idle');
    expect(useReplayStore.getState().simPositions).toEqual([]);
    expect(useReplayStore.getState().simMetrics).toBeNull();
    expect(useReplayStore.getState().summaryModal).not.toBeNull();
    expect(useReplayStore.getState().summaryModal?.openPositionsAtExit).toBe(1);

    const saved = loadReplaySession(scopeKey);
    expect(saved).not.toBeNull();
    expect(saved?.cursorSec).toBe(cursorBeforeExit);

    // 3. Re-opening replay detects saved session and shows resume prompt -> Continue restores cursor
    useReplayStore.getState().openReplay({
      panelId: 'chart-1',
      symbol: 'EURUSD',
      timeframe: 'M5',
      chartType: 'candlestick',
      accountScopeKey: scopeKey,
      fetcher,
    });
    expect(useReplayStore.getState().resumePromptSession?.cursorSec).toBe(cursorBeforeExit);

    await useReplayStore.getState().continueSavedSession();
    expect(useReplayStore.getState().resumePromptSession).toBeNull();
    expect(useReplayStore.getState().cursorSec).toBe(cursorBeforeExit);

    // 4. Symbol change exits replay cleanly with short notice and unblocks liveOrderGuard
    useReplayStore.getState().handleSymbolChanged('GBPUSD');
    expect(useReplayStore.getState().status).toBe('idle');
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(useReplayStore.getState().notice?.message).toBe(REPLAY_NOTICE_SYMBOL_CHANGED);
  });
});
