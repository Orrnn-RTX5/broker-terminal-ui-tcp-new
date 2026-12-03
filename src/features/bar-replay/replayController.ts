import type { Candle, Timeframe } from '../../types/chart';
import {
  aggregateBaseBarsUpToCursor,
  applyIncrementalBaseBars,
  getReplayBaseTimeframe,
  getSupportedUpdateIntervals,
  resolveUpdateIntervalSeconds,
} from './aggregation';
import {
  REPLAY_DEFAULT_WARMUP_BARS,
  ReplayChunkBuffer,
  type ReplayStepSlice,
} from './chunkBuffer';
import {
  REPLAY_SPEED_OPTIONS,
  type ReplayBaseTimeframe,
  type ReplayDataOutput,
  type ReplayHistoryFetcher,
  type ReplaySpeed,
  type ReplayStatus,
  type ReplayUpdateInterval,
} from './types';

export const REPLAY_NOTICE_START_CLAMPED =
  'Start time is earlier than available data. Jumped to the first available bar.';
export const REPLAY_NOTICE_END_OF_REPLAY = 'End of replay';
export const REPLAY_NOTICE_DATA_POINT_UNAVAILABLE = 'Data point unavailable';

const RANDOM_BAR_MIN_WARMUP_BARS = 60;
const RANDOM_BAR_MIN_LOOKAHEAD_BARS = 30;
const RANDOM_BAR_TAIL_LIMIT = 500;
const RANDOM_BAR_SNAP_LIMIT = 10;

export interface ReplayControllerState {
  symbol: string;
  timeframe: Timeframe;
  status: ReplayStatus;
  cursorSec: number | null;
  speed: ReplaySpeed;
  updateInterval: ReplayUpdateInterval;
  autoSelectInterval: boolean;
  availableIntervals: ReplayUpdateInterval[];
  canStepBack: boolean;
  errorMessage: string | null;
}

export interface ReplayControllerNotice {
  kind: 'info' | 'warning' | 'error';
  message: string;
  placement?: 'top' | 'bottom-left';
}

export interface ReplayControllerOptions {
  symbol: string;
  timeframe: Timeframe;
  fetcher: ReplayHistoryFetcher;
  speed?: ReplaySpeed;
  updateInterval?: ReplayUpdateInterval;
  autoSelectInterval?: boolean;
  boundaryOffsetSeconds?: number;
  nowSecProvider?: () => number;
  nowMsProvider?: () => number;
  randomProvider?: () => number;
  maxCachedBars?: number;
  windowSeconds?: number;
  prefetchThresholdBars?: number;
  retryDelaysMs?: readonly number[];
  maxEmptyForwardWindows?: number;
  /** Optional read-only in-memory base-bar provider for instant zero-latency cut hydration. */
  seedBarsProvider?: (symbol: string, baseTimeframe: ReplayBaseTimeframe) => readonly Candle[];
  onStateChange?: (state: ReplayControllerState) => void;
  onCandlesChange?: (output: ReplayDataOutput) => void;
  onStepBaseBars?: (stepBars: Candle[], cursorSec: number) => void;
  onNotice?: (notice: ReplayControllerNotice) => void;
}

const isAbortError = (error: unknown): boolean => (
  error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message))
);

const isValidSpeed = (speed: number): speed is ReplaySpeed => (
  (REPLAY_SPEED_OPTIONS as readonly number[]).includes(speed)
);

const pickValidInterval = (
  timeframe: Timeframe,
  requested: ReplayUpdateInterval | undefined,
  autoSelect: boolean,
): ReplayUpdateInterval => {
  const supported = getSupportedUpdateIntervals([timeframe]);
  if (timeframe === 'W1' || timeframe === 'MN') {
    return 'D1';
  }
  if (requested && supported.includes(requested)) {
    return requested;
  }
  if (autoSelect && supported.includes('auto')) {
    return 'auto';
  }
  return supported[0] ?? 'M1';
};

/**
 * Pure playback engine for Bar Replay.
 *
 * Coordinates a windowed `ReplayChunkBuffer`, deterministic incremental and full
 * aggregation, drift-compensated playback scheduling, buffering auto-resume,
 * bounded step-back, and mid-replay timeframe switching with zero live-feed or
 * React coupling.
 */
export class ReplayController {
  private readonly symbol: string;
  private timeframe: Timeframe;
  private readonly fetcher: ReplayHistoryFetcher;
  private readonly boundaryOffsetSeconds: number;
  private readonly nowSecProvider: () => number;
  private readonly nowMsProvider: () => number;
  private readonly randomProvider: () => number;
  private readonly maxCachedBars?: number;
  private readonly windowSeconds?: number;
  private readonly prefetchThresholdBars?: number;
  private readonly retryDelaysMs?: readonly number[];
  private readonly maxEmptyForwardWindows?: number;
  private readonly seedBarsProvider?: (symbol: string, baseTimeframe: ReplayBaseTimeframe) => readonly Candle[];

  private readonly onStateChange?: (state: ReplayControllerState) => void;
  private readonly onCandlesChange?: (output: ReplayDataOutput) => void;
  private readonly onStepBaseBars?: (stepBars: Candle[], cursorSec: number) => void;
  private readonly onNotice?: (notice: ReplayControllerNotice) => void;

  private status: ReplayStatus = 'idle';
  private cursorSec: number | null = null;
  private speed: ReplaySpeed;
  private autoSelectInterval: boolean;
  private updateInterval: ReplayUpdateInterval;
  private errorMessage: string | null = null;

  private buffer: ReplayChunkBuffer | null = null;
  private probeBuffer: ReplayChunkBuffer | null = null;
  private probeAbortControllers = new Set<AbortController>();
  private candles: Candle[] = [];

  private playbackTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTickDueMs = 0;
  private resumeAfterBuffering = false;
  private sessionEpoch = 0;
  private disposed = false;

  constructor(options: ReplayControllerOptions) {
    this.symbol = options.symbol;
    this.timeframe = options.timeframe;
    this.fetcher = options.fetcher;
    this.boundaryOffsetSeconds = options.boundaryOffsetSeconds ?? 0;
    this.nowSecProvider = options.nowSecProvider ?? (() => Math.floor(Date.now() / 1000));
    this.nowMsProvider = options.nowMsProvider ?? (() => Date.now());
    this.randomProvider = options.randomProvider ?? (() => Math.random());
    this.maxCachedBars = options.maxCachedBars;
    this.windowSeconds = options.windowSeconds;
    this.prefetchThresholdBars = options.prefetchThresholdBars;
    this.retryDelaysMs = options.retryDelaysMs;
    this.maxEmptyForwardWindows = options.maxEmptyForwardWindows;
    this.seedBarsProvider = options.seedBarsProvider;

    this.onStateChange = options.onStateChange;
    this.onCandlesChange = options.onCandlesChange;
    this.onStepBaseBars = options.onStepBaseBars;
    this.onNotice = options.onNotice;

    this.speed = options.speed !== undefined && isValidSpeed(options.speed) ? options.speed : 1;
    this.autoSelectInterval = options.autoSelectInterval ?? (
      options.updateInterval === undefined || options.updateInterval === 'auto'
    );
    this.updateInterval = pickValidInterval(
      this.timeframe,
      options.updateInterval,
      this.autoSelectInterval,
    );
  }

  getState(): ReplayControllerState {
    return {
      symbol: this.symbol,
      timeframe: this.timeframe,
      status: this.status,
      cursorSec: this.cursorSec,
      speed: this.speed,
      updateInterval: this.updateInterval,
      autoSelectInterval: this.autoSelectInterval,
      availableIntervals: getSupportedUpdateIntervals([this.timeframe]),
      canStepBack: this.computeCanStepBack(),
      errorMessage: this.errorMessage,
    };
  }

  getCandles(): Candle[] {
    return this.candles.slice();
  }

  getBaseTimeframe(): ReplayBaseTimeframe {
    return this.buffer?.baseTimeframe ?? getReplayBaseTimeframe(this.timeframe);
  }

  getBaseBarsSnapshot(): Candle[] {
    return this.buffer ? this.buffer.getAllBufferedBarsSnapshot() : [];
  }

  getCursorSec(): number | null {
    return this.cursorSec;
  }

  getStatus(): ReplayStatus {
    return this.status;
  }

  getTimeframe(): Timeframe {
    return this.timeframe;
  }

  getSpeed(): ReplaySpeed {
    return this.speed;
  }

  getUpdateInterval(): ReplayUpdateInterval {
    return this.updateInterval;
  }

  getAutoSelectInterval(): boolean {
    return this.autoSelectInterval;
  }

  enterSelectionMode(): void {
    if (this.disposed) return;
    this.stopTimer();
    this.resumeAfterBuffering = false;
    this.errorMessage = null;
    this.status = 'selecting';
    this.emitState();
  }

  async startAtTime(
    requestedTimeSec: number,
    warmupBars: number = REPLAY_DEFAULT_WARMUP_BARS,
    extraSeedBars?: readonly Candle[],
  ): Promise<{ actualCursorSec: number; clampedToEarliest: boolean }> {
    if (this.disposed) {
      return { actualCursorSec: Math.floor(requestedTimeSec), clampedToEarliest: false };
    }

    this.stopTimer();
    this.resumeAfterBuffering = false;
    this.cancelProbeWork();
    const epoch = ++this.sessionEpoch;
    this.errorMessage = null;

    const baseTimeframe = getReplayBaseTimeframe(this.timeframe);
    const previousBuffer = this.buffer;
    const carriedBars = previousBuffer && previousBuffer.baseTimeframe === baseTimeframe
      ? previousBuffer.getAllBufferedBarsSnapshot()
      : [];
    const providerSeed = this.seedBarsProvider?.(this.symbol, baseTimeframe) ?? [];
    const combinedSeedBars: Candle[] = [];
    if (carriedBars.length > 0) combinedSeedBars.push(...carriedBars);
    if (providerSeed.length > 0) combinedSeedBars.push(...providerSeed);
    if (extraSeedBars && extraSeedBars.length > 0) combinedSeedBars.push(...extraSeedBars);

    const nextBuffer = this.createBuffer(baseTimeframe);
    this.buffer = nextBuffer;
    previousBuffer?.dispose();

    // Fast path: hydrate synchronously from warm in-memory base bars (< 2 ms)
    // without flashing 'buffering' or disabling the Play button.
    const seededResult = combinedSeedBars.length > 0
      ? nextBuffer.tryHydrateFromSeed(requestedTimeSec, combinedSeedBars, warmupBars)
      : null;

    if (seededResult) {
      this.cursorSec = seededResult.actualCursorSec;
      const baseBars = nextBuffer.getBaseBarsUpTo(this.cursorSec);
      this.candles = aggregateBaseBarsUpToCursor(
        baseBars,
        this.timeframe,
        this.cursorSec,
        this.boundaryOffsetSeconds,
      );
      this.status = 'paused';
      this.errorMessage = null;

      this.emitCandles(false);
      this.emitState();

      return {
        actualCursorSec: seededResult.actualCursorSec,
        clampedToEarliest: seededResult.clampedToEarliest,
      };
    }

    this.status = 'buffering';
    this.emitState();

    try {
      // Cold path: unlock Play as soon as warmup arrives while forward bars prefetch in background.
      const result = await nextBuffer.loadInitialWindow(requestedTimeSec, warmupBars, {
        awaitForwardBuffer: false,
      });
      if (this.disposed || epoch !== this.sessionEpoch) {
        if (this.buffer !== nextBuffer) {
          nextBuffer.dispose();
        }
        return { actualCursorSec: result.actualCursorSec, clampedToEarliest: result.clampedToEarliest };
      }

      this.cursorSec = result.actualCursorSec;
      const baseBars = nextBuffer.getBaseBarsUpTo(this.cursorSec);
      this.candles = aggregateBaseBarsUpToCursor(
        baseBars,
        this.timeframe,
        this.cursorSec,
        this.boundaryOffsetSeconds,
      );
      this.status = 'paused';
      this.errorMessage = null;

      this.emitCandles(false);
      this.emitState();

      if (result.clampedToEarliest) {
        this.emitNotice({
          kind: 'info',
          message: REPLAY_NOTICE_START_CLAMPED,
          placement: 'top',
        });
      }

      return {
        actualCursorSec: result.actualCursorSec,
        clampedToEarliest: result.clampedToEarliest,
      };
    } catch (error) {
      if (this.disposed || epoch !== this.sessionEpoch || isAbortError(error)) {
        return {
          actualCursorSec: this.cursorSec ?? Math.floor(requestedTimeSec),
          clampedToEarliest: false,
        };
      }
      const message = error instanceof Error ? error.message : 'Failed to load replay history';
      this.status = 'error';
      this.errorMessage = message;
      this.emitState();
      this.emitNotice({ kind: 'error', message, placement: 'top' });
      throw error;
    }
  }

  async startAtFirstAvailable(): Promise<number | null> {
    if (this.disposed) return null;

    this.stopTimer();
    this.resumeAfterBuffering = false;
    this.cancelProbeWork();
    const epoch = ++this.sessionEpoch;
    this.errorMessage = null;
    this.status = 'buffering';
    this.emitState();

    const baseTimeframe = getReplayBaseTimeframe(this.timeframe);
    const probe = this.createBuffer(baseTimeframe);
    this.probeBuffer = probe;

    try {
      const earliest = await probe.findEarliestAvailableTime(this.nowSecProvider());
      if (this.probeBuffer === probe) {
        this.probeBuffer = null;
      }
      probe.dispose();

      if (this.disposed || epoch !== this.sessionEpoch) {
        return null;
      }
      if (earliest === null) {
        const message = 'No historical data available for this symbol';
        this.status = 'error';
        this.errorMessage = message;
        this.emitState();
        this.emitNotice({ kind: 'error', message, placement: 'top' });
        return null;
      }

      const result = await this.startAtTime(earliest);
      return result.actualCursorSec;
    } catch (error) {
      if (this.probeBuffer === probe) {
        this.probeBuffer = null;
      }
      probe.dispose();
      if (this.disposed || epoch !== this.sessionEpoch || isAbortError(error)) {
        return null;
      }
      const message = error instanceof Error ? error.message : 'Failed to discover earliest available bar';
      this.status = 'error';
      this.errorMessage = message;
      this.emitState();
      this.emitNotice({ kind: 'error', message, placement: 'top' });
      return null;
    }
  }

  async startAtRandomBar(): Promise<number | null> {
    if (this.disposed) return null;

    this.stopTimer();
    this.resumeAfterBuffering = false;
    this.cancelProbeWork();
    const epoch = ++this.sessionEpoch;
    this.errorMessage = null;
    this.status = 'buffering';
    this.emitState();

    const baseTimeframe = getReplayBaseTimeframe(this.timeframe);
    const baseStepSec = baseTimeframe === 'D1' ? 86_400 : 60;
    const nowSec = this.nowSecProvider();
    const probe = this.createBuffer(baseTimeframe);
    this.probeBuffer = probe;

    try {
      const earliest = await probe.findEarliestAvailableTime(nowSec);
      if (this.probeBuffer === probe) {
        this.probeBuffer = null;
      }
      probe.dispose();

      if (this.disposed || epoch !== this.sessionEpoch) {
        return null;
      }
      if (earliest === null) {
        const message = 'No historical data available for this symbol';
        this.status = 'error';
        this.errorMessage = message;
        this.emitState();
        this.emitNotice({ kind: 'error', message, placement: 'top' });
        return null;
      }

      const tailRaw = await this.fetchProbeCandles(baseTimeframe, {
        to: nowSec,
        limit: RANDOM_BAR_TAIL_LIMIT,
      });
      if (this.disposed || epoch !== this.sessionEpoch) {
        return null;
      }

      const tail = tailRaw
        .filter((bar) => bar && Number.isFinite(bar.time) && bar.time <= nowSec)
        .sort((a, b) => a.time - b.time);

      const previousCursorSec = this.cursorSec;
      const latestTimeSec = tail.length > 0 ? tail[tail.length - 1].time : nowSec;
      const rand = Math.min(0.999999999, Math.max(0, this.randomProvider()));

      let selectedTimeSec: number;

      // When the full history fits inside the tail fetch, pick directly by bar index
      // so market gaps never distort the 60-bar warmup / 30-bar lookahead guarantee.
      if (tail.length > 0 && tail[0].time <= earliest) {
        if (tail.length > RANDOM_BAR_MIN_WARMUP_BARS + RANDOM_BAR_MIN_LOOKAHEAD_BARS) {
          const minIdx = RANDOM_BAR_MIN_WARMUP_BARS;
          const maxIdx = tail.length - 1 - RANDOM_BAR_MIN_LOOKAHEAD_BARS;
          let pickedIdx = minIdx + Math.floor(rand * (maxIdx - minIdx + 1));
          if (previousCursorSec !== null && tail[pickedIdx].time === previousCursorSec && maxIdx > minIdx) {
            pickedIdx = pickedIdx < maxIdx ? pickedIdx + 1 : pickedIdx - 1;
          }
          selectedTimeSec = tail[pickedIdx].time;
        } else {
          const minIdx = Math.min(tail.length - 1, Math.floor(tail.length * 0.5));
          const maxIdx = Math.max(minIdx, tail.length - 1 - Math.floor(tail.length * 0.25));
          let pickedIdx = minIdx + Math.floor(rand * (maxIdx - minIdx + 1));
          if (previousCursorSec !== null && tail[pickedIdx].time === previousCursorSec && maxIdx > minIdx) {
            pickedIdx = pickedIdx < maxIdx ? pickedIdx + 1 : pickedIdx - 1;
          }
          selectedTimeSec = tail[pickedIdx].time;
        }
      } else {
        const chartStepSec = resolveUpdateIntervalSeconds('auto', this.timeframe);
        const totalSpanSec = Math.max(0, latestTimeSec - earliest);
        const desiredWarmupSec = Math.max(
          RANDOM_BAR_MIN_WARMUP_BARS * baseStepSec,
          Math.min(chartStepSec * 15, Math.floor(totalSpanSec * 0.2)),
        );
        const desiredLookaheadSec = Math.max(
          RANDOM_BAR_MIN_LOOKAHEAD_BARS * baseStepSec,
          Math.min(chartStepSec * 10, Math.floor(totalSpanSec * 0.15)),
        );
        const minTarget = earliest + desiredWarmupSec;
        const maxTarget = latestTimeSec - desiredLookaheadSec;

        if (minTarget <= maxTarget) {
          let rawTarget = Math.floor(minTarget + rand * (maxTarget - minTarget));
          if (
            previousCursorSec !== null
            && Math.abs(rawTarget - previousCursorSec) < Math.max(baseStepSec, chartStepSec)
            && maxTarget - minTarget >= chartStepSec * 2
          ) {
            const shifted = rawTarget + chartStepSec;
            rawTarget = shifted <= maxTarget ? shifted : Math.max(minTarget, rawTarget - chartStepSec);
          }
          selectedTimeSec = await this.snapTimestampToBar(
            baseTimeframe,
            rawTarget,
            minTarget,
            maxTarget,
            tail,
          );
          if (this.disposed || epoch !== this.sessionEpoch) {
            return null;
          }
        } else if (tail.length > 0) {
          const pickedIdx = Math.floor(rand * tail.length);
          selectedTimeSec = tail[pickedIdx].time;
        } else {
          selectedTimeSec = Math.floor(earliest + rand * Math.max(0, latestTimeSec - earliest));
        }
      }

      const result = await this.startAtTime(selectedTimeSec);
      return result.actualCursorSec;
    } catch (error) {
      if (this.probeBuffer === probe) {
        this.probeBuffer = null;
      }
      probe.dispose();
      if (this.disposed || epoch !== this.sessionEpoch || isAbortError(error)) {
        return null;
      }
      const message = error instanceof Error ? error.message : 'Failed to choose random bar';
      this.status = 'error';
      this.errorMessage = message;
      this.emitState();
      this.emitNotice({ kind: 'error', message, placement: 'top' });
      return null;
    }
  }

  play(): void {
    if (this.disposed) return;
    if (!this.buffer || this.cursorSec === null) return;
    if (this.status === 'playing' || this.status === 'ended') return;

    this.errorMessage = null;
    this.buffer.clearLastError();
    this.resumeAfterBuffering = true;
    this.status = 'playing';
    this.emitState();

    // Begin proactive prefetch immediately if recovering from an error or low buffer.
    this.prefetchAhead();

    const stepMs = this.getStepDelayMs();
    this.nextTickDueMs = this.nowMsProvider() + stepMs;
    this.scheduleTimerFor(Math.max(0, Math.round(stepMs)));
  }

  pause(): void {
    if (this.disposed) return;
    this.stopTimer();
    this.resumeAfterBuffering = false;
    if (
      this.status === 'playing'
      || this.status === 'buffering'
      || (this.status === 'selecting' && this.cursorSec !== null)
    ) {
      this.status = 'paused';
      this.emitState();
    }
  }

  togglePlayPause(): void {
    if (this.status === 'playing' || (this.status === 'buffering' && this.resumeAfterBuffering)) {
      this.pause();
    } else {
      this.play();
    }
  }

  async stepForward(): Promise<boolean> {
    if (this.disposed || !this.buffer || this.cursorSec === null) return false;
    if (this.status === 'buffering') return false;

    this.stopTimer();
    this.resumeAfterBuffering = false;
    this.errorMessage = null;
    this.buffer.clearLastError();

    const stepSeconds = resolveUpdateIntervalSeconds(this.updateInterval, this.timeframe);
    const slice = this.buffer.getNextStepSlice(this.cursorSec, stepSeconds);

    if (slice.bars.length > 0) {
      this.applyStepSlice(slice, false);
      return true;
    }
    if (slice.reachedDataEnd) {
      this.transitionToEnded();
      return false;
    }

    return this.bufferAndApplyStep(false);
  }

  async stepBack(): Promise<boolean> {
    if (this.disposed || !this.buffer || this.cursorSec === null) return false;
    if (this.status === 'buffering') return false;

    this.stopTimer();
    this.resumeAfterBuffering = false;

    const prevBars = this.buffer.getBaseBarsUpTo(this.cursorSec - 1);
    if (prevBars.length === 0) {
      return false;
    }

    const stepSeconds = resolveUpdateIntervalSeconds(this.updateInterval, this.timeframe);
    const nominalTarget = this.cursorSec - stepSeconds;

    let targetCursorSec = prevBars[0].time;
    for (let i = prevBars.length - 1; i >= 0; i -= 1) {
      if (prevBars[i].time <= nominalTarget) {
        targetCursorSec = prevBars[i].time;
        break;
      }
    }

    this.cursorSec = targetCursorSec;
    const baseBars = this.buffer.getBaseBarsUpTo(this.cursorSec);
    this.candles = aggregateBaseBarsUpToCursor(
      baseBars,
      this.timeframe,
      this.cursorSec,
      this.boundaryOffsetSeconds,
    );
    this.status = 'paused';
    this.errorMessage = null;

    this.emitCandles(false);
    this.emitState();
    return true;
  }

  setSpeed(speed: ReplaySpeed): void {
    if (this.disposed || !isValidSpeed(speed)) return;
    if (this.speed === speed) return;
    this.speed = speed;

    if (this.status === 'playing') {
      this.stopTimer();
      this.prefetchAhead();
      const stepMs = this.getStepDelayMs();
      this.nextTickDueMs = this.nowMsProvider() + stepMs;
      this.scheduleTimerFor(Math.max(0, Math.round(stepMs)));
    }
    this.emitState();
  }

  setUpdateInterval(interval: ReplayUpdateInterval): void {
    if (this.disposed) return;
    const supported = getSupportedUpdateIntervals([this.timeframe]);
    if (!supported.includes(interval)) return;

    this.updateInterval = interval;
    if (interval === 'auto') {
      this.autoSelectInterval = true;
    } else if (this.timeframe !== 'W1' && this.timeframe !== 'MN') {
      this.autoSelectInterval = false;
    }
    this.emitState();
  }

  setAutoSelectInterval(auto: boolean): void {
    if (this.disposed) return;
    this.autoSelectInterval = auto;
    const supported = getSupportedUpdateIntervals([this.timeframe]);

    if (auto) {
      this.updateInterval = supported.includes('auto') ? 'auto' : (supported[0] ?? 'D1');
    } else if (this.updateInterval === 'auto') {
      const concrete = supported.filter((item): item is Exclude<ReplayUpdateInterval, 'auto'> => item !== 'auto');
      const matchingChart = concrete.find((item) => item === this.timeframe);
      this.updateInterval = matchingChart ?? concrete[concrete.length - 1] ?? 'M1';
    }
    this.emitState();
  }

  async switchTimeframe(nextTimeframe: Timeframe): Promise<boolean> {
    if (this.disposed) return false;
    if (nextTimeframe === this.timeframe) return true;

    // Before a start bar is chosen, simply switch resolution & reconcile intervals.
    if (this.cursorSec === null || !this.buffer) {
      this.timeframe = nextTimeframe;
      this.reconcileUpdateIntervalForTimeframe(nextTimeframe);
      this.emitState();
      return true;
    }

    const currentBase = getReplayBaseTimeframe(this.timeframe);
    const nextBase = getReplayBaseTimeframe(nextTimeframe);

    // Same base resolution (e.g. M1..D1 <-> M1..D1, or W1 <-> MN): zero fetch, rebuild in-place.
    if (currentBase === nextBase) {
      this.timeframe = nextTimeframe;
      this.reconcileUpdateIntervalForTimeframe(nextTimeframe);
      const baseBars = this.buffer.getBaseBarsUpTo(this.cursorSec);
      this.candles = aggregateBaseBarsUpToCursor(
        baseBars,
        nextTimeframe,
        this.cursorSec,
        this.boundaryOffsetSeconds,
      );
      this.emitCandles(false);
      this.emitState();
      return true;
    }

    // Switching across base resolutions (D1 <-> M1): probe & load new base buffer at exact cursor.
    const wasPlaying = this.status === 'playing' || (this.status === 'buffering' && this.resumeAfterBuffering);
    const prevStatus = this.status;
    const prevBuffer = this.buffer;
    const cursor = this.cursorSec;
    const epoch = this.sessionEpoch;

    this.stopTimer();
    this.cancelProbeWork();

    const candidateBuffer = this.createBuffer(nextBase);
    this.probeBuffer = candidateBuffer;

    try {
      const seedBars = this.seedBarsProvider?.(this.symbol, nextBase);
      const loadResult = await candidateBuffer.loadInitialWindow(cursor, REPLAY_DEFAULT_WARMUP_BARS, {
        awaitForwardBuffer: false,
        seedBars,
      });
      if (this.probeBuffer === candidateBuffer) {
        this.probeBuffer = null;
      }

      if (this.disposed || epoch !== this.sessionEpoch) {
        candidateBuffer.dispose();
        return false;
      }

      const unavailableAtCursor = loadResult.clampedToEarliest || !candidateBuffer.hasDataAtOrBefore(cursor);
      if (unavailableAtCursor) {
        candidateBuffer.dispose();
        this.restoreAfterFailedTimeframeSwitch(prevStatus, wasPlaying);
        this.emitNotice({
          kind: 'warning',
          message: REPLAY_NOTICE_DATA_POINT_UNAVAILABLE,
          placement: 'bottom-left',
        });
        return false;
      }

      // Commit the new timeframe and base buffer cleanly at the exact same cursor.
      this.buffer = candidateBuffer;
      prevBuffer.dispose();
      this.timeframe = nextTimeframe;
      this.reconcileUpdateIntervalForTimeframe(nextTimeframe);

      const baseBars = candidateBuffer.getBaseBarsUpTo(cursor);
      this.candles = aggregateBaseBarsUpToCursor(
        baseBars,
        nextTimeframe,
        cursor,
        this.boundaryOffsetSeconds,
      );

      if (wasPlaying) {
        this.resumeAfterBuffering = true;
        this.status = 'playing';
      } else if (prevStatus === 'ended' && candidateBuffer.getRemainingBarsAhead(cursor) > 0) {
        this.status = 'paused';
      } else {
        this.status = prevStatus === 'buffering' ? 'paused' : prevStatus;
      }

      this.emitCandles(false);
      this.emitState();

      if (this.status === 'playing') {
        const stepMs = this.getStepDelayMs();
        this.nextTickDueMs = this.nowMsProvider() + stepMs;
        this.scheduleTimerFor(Math.max(0, Math.round(stepMs)));
      }
      return true;
    } catch (error) {
      if (this.probeBuffer === candidateBuffer) {
        this.probeBuffer = null;
      }
      candidateBuffer.dispose();

      if (this.disposed || epoch !== this.sessionEpoch || isAbortError(error)) {
        return false;
      }

      this.restoreAfterFailedTimeframeSwitch(prevStatus, wasPlaying);
      this.emitNotice({
        kind: 'warning',
        message: REPLAY_NOTICE_DATA_POINT_UNAVAILABLE,
        placement: 'bottom-left',
      });
      return false;
    }
  }

  async loadEarlierHistory(beforeSec: number): Promise<Candle[]> {
    if (this.disposed || !this.buffer || this.cursorSec === null) {
      return this.candles.slice();
    }

    const epoch = this.sessionEpoch;
    const cursor = this.cursorSec;
    const activeBuffer = this.buffer;

    try {
      const baseBars = await activeBuffer.loadEarlierHistory(beforeSec, cursor);
      if (this.disposed || epoch !== this.sessionEpoch || this.buffer !== activeBuffer) {
        return this.candles.slice();
      }

      this.candles = aggregateBaseBarsUpToCursor(
        baseBars,
        this.timeframe,
        cursor,
        this.boundaryOffsetSeconds,
      );
      this.emitCandles(false);
      this.emitState();
      return this.candles.slice();
    } catch (error) {
      if (this.disposed || epoch !== this.sessionEpoch || isAbortError(error)) {
        return this.candles.slice();
      }
      const message = error instanceof Error ? error.message : 'Failed to load earlier replay history';
      this.emitNotice({ kind: 'warning', message, placement: 'top' });
      return this.candles.slice();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.sessionEpoch += 1;
    this.stopTimer();
    this.resumeAfterBuffering = false;
    this.cancelProbeWork();
    this.buffer?.dispose();
    this.buffer = null;
    this.candles = [];
    this.cursorSec = null;
    this.status = 'idle';
    this.errorMessage = null;
  }

  private createBuffer(baseTimeframe: ReplayBaseTimeframe): ReplayChunkBuffer {
    return new ReplayChunkBuffer({
      symbol: this.symbol,
      baseTimeframe,
      fetcher: this.fetcher,
      nowSecProvider: this.nowSecProvider,
      maxCachedBars: this.maxCachedBars,
      windowSeconds: this.windowSeconds,
      prefetchThresholdBars: this.prefetchThresholdBars,
      retryDelaysMs: this.retryDelaysMs,
      maxEmptyForwardWindows: this.maxEmptyForwardWindows,
    });
  }

  private getStepDelayMs(): number {
    return 1000 / this.speed;
  }

  private stopTimer(): void {
    if (this.playbackTimer !== null) {
      clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  private scheduleTimerFor(delayMs: number): void {
    this.stopTimer();
    if (this.disposed || this.status !== 'playing') return;
    this.playbackTimer = setTimeout(() => {
      this.playbackTimer = null;
      this.handlePlaybackTick();
    }, Math.max(0, delayMs));
  }

  private scheduleDriftCompensatedNextTick(): void {
    if (this.disposed || this.status !== 'playing') return;
    const stepMs = this.getStepDelayMs();
    const now = this.nowMsProvider();
    this.nextTickDueMs += stepMs;

    // Prevent burst catch-up spirals if the browser tab was throttled or paused.
    if (now - this.nextTickDueMs > stepMs * 2) {
      this.nextTickDueMs = now + stepMs;
    }

    const delay = Math.max(0, Math.round(this.nextTickDueMs - now));
    this.scheduleTimerFor(delay);
  }

  private handlePlaybackTick(): void {
    if (this.disposed || this.status !== 'playing' || !this.buffer || this.cursorSec === null) {
      this.stopTimer();
      return;
    }

    const stepSeconds = resolveUpdateIntervalSeconds(this.updateInterval, this.timeframe);
    const slice = this.buffer.getNextStepSlice(this.cursorSec, stepSeconds);

    if (slice.bars.length > 0) {
      this.applyStepSlice(slice, true);
      if (this.status === 'playing' && !this.disposed) {
        this.scheduleDriftCompensatedNextTick();
      }
      return;
    }

    if (slice.reachedDataEnd) {
      this.transitionToEnded();
      return;
    }

    void this.bufferAndApplyStep(true);
  }

  private async bufferAndApplyStep(fromPlaybackTimer: boolean): Promise<boolean> {
    if (this.disposed || !this.buffer || this.cursorSec === null) return false;

    const epoch = this.sessionEpoch;
    const activeBuffer = this.buffer;
    const cursor = this.cursorSec;

    this.stopTimer();
    this.resumeAfterBuffering = fromPlaybackTimer;
    this.status = 'buffering';
    this.emitState();

    try {
      await activeBuffer.ensureForwardBuffer(cursor);
    } catch (error) {
      if (this.disposed || epoch !== this.sessionEpoch || isAbortError(error)) {
        return false;
      }
      this.resumeAfterBuffering = false;
      const message = error instanceof Error ? error.message : 'Failed to load replay data';
      this.status = 'error';
      this.errorMessage = message;
      this.emitState();
      this.emitNotice({ kind: 'error', message, placement: 'top' });
      return false;
    }

    if (this.disposed || epoch !== this.sessionEpoch || this.buffer !== activeBuffer) {
      return false;
    }
    // User explicitly paused or switched mode while chunk was loading.
    if (this.status !== 'buffering') {
      return false;
    }

    const stepSeconds = resolveUpdateIntervalSeconds(this.updateInterval, this.timeframe);
    const slice = activeBuffer.getNextStepSlice(cursor, stepSeconds);

    if (slice.bars.length === 0) {
      if (activeBuffer.isAtDataEnd()) {
        this.transitionToEnded();
        return false;
      }
      this.status = this.resumeAfterBuffering ? 'playing' : 'paused';
      this.emitState();
      return false;
    }

    this.applyStepSlice(slice, fromPlaybackTimer);

    const postStepStatus = this.status as ReplayStatus;
    if (postStepStatus === 'playing' && !this.disposed) {
      const stepMs = this.getStepDelayMs();
      this.nextTickDueMs = this.nowMsProvider() + stepMs;
      this.scheduleTimerFor(Math.max(0, Math.round(stepMs)));
    }
    return true;
  }

  private applyStepSlice(slice: ReplayStepSlice, fromPlaybackTimer: boolean): void {
    this.cursorSec = slice.nextCursorSec;
    const { candles, changedBars } = applyIncrementalBaseBars(
      this.candles,
      slice.bars,
      this.timeframe,
      this.cursorSec,
      this.boundaryOffsetSeconds,
    );
    this.candles = candles;

    this.onStepBaseBars?.(slice.bars, this.cursorSec);
    const latestCandle = changedBars[changedBars.length - 1]
      ?? this.candles[this.candles.length - 1]
      ?? null;
    this.onCandlesChange?.({
      candles: this.candles,
      latestCandle,
      cursorSec: this.cursorSec,
      incremental: true,
    });

    if (slice.reachedDataEnd) {
      this.transitionToEnded();
      return;
    }

    if (fromPlaybackTimer && this.resumeAfterBuffering) {
      this.status = 'playing';
    } else {
      this.stopTimer();
      this.resumeAfterBuffering = false;
      this.status = 'paused';
    }

    this.emitState();
    this.prefetchAhead();
  }

  private transitionToEnded(): void {
    this.stopTimer();
    this.resumeAfterBuffering = false;
    this.status = 'ended';
    this.emitState();
    this.emitNotice({
      kind: 'info',
      message: REPLAY_NOTICE_END_OF_REPLAY,
      placement: 'top',
    });
  }

  private prefetchAhead(): void {
    if (this.disposed || !this.buffer || this.cursorSec === null) return;
    const stepSeconds = resolveUpdateIntervalSeconds(this.updateInterval, this.timeframe);
    const baseStepSec = this.buffer.baseTimeframe === 'D1' ? 86_400 : 60;
    const baseBarsPerStep = Math.max(1, Math.round(stepSeconds / baseStepSec));
    // Scale lookahead proactively for high-speed playback (up to 30x) and higher
    // timeframes so fast replay stays fluid without repeated buffering stalls.
    const desiredAheadBars = this.speed >= 5
      ? Math.ceil(this.speed * 4 * baseBarsPerStep)
      : undefined;
    this.buffer.prefetchForwardIfNeeded(this.cursorSec, undefined, desiredAheadBars);
  }

  private restoreAfterFailedTimeframeSwitch(prevStatus: ReplayStatus, wasPlaying: boolean): void {
    if (wasPlaying) {
      this.resumeAfterBuffering = true;
      this.status = 'playing';
      this.emitState();
      const stepMs = this.getStepDelayMs();
      this.nextTickDueMs = this.nowMsProvider() + stepMs;
      this.scheduleTimerFor(Math.max(0, Math.round(stepMs)));
      return;
    }
    this.status = prevStatus === 'buffering' ? 'paused' : prevStatus;
    this.emitState();
  }

  private reconcileUpdateIntervalForTimeframe(nextTimeframe: Timeframe): void {
    const supported = getSupportedUpdateIntervals([nextTimeframe]);
    if (nextTimeframe === 'W1' || nextTimeframe === 'MN') {
      this.updateInterval = 'D1';
      return;
    }
    if (this.autoSelectInterval) {
      this.updateInterval = supported.includes('auto') ? 'auto' : (supported[0] ?? 'M1');
      return;
    }
    if (!supported.includes(this.updateInterval)) {
      this.updateInterval = supported.includes('auto') ? 'auto' : (supported[0] ?? 'M1');
    }
  }

  private computeCanStepBack(): boolean {
    if (!this.buffer || this.cursorSec === null) return false;
    const earliest = this.buffer.getEarliestBufferedTimeSec();
    return earliest !== null && earliest < this.cursorSec;
  }

  private async snapTimestampToBar(
    baseTimeframe: ReplayBaseTimeframe,
    rawTarget: number,
    minTarget: number,
    maxTarget: number,
    fallbackTail: readonly Candle[],
  ): Promise<number> {
    const before = await this.fetchProbeCandles(baseTimeframe, {
      to: rawTarget,
      limit: RANDOM_BAR_SNAP_LIMIT,
    });
    const validBefore = before
      .filter((bar) => bar && Number.isFinite(bar.time) && bar.time <= rawTarget)
      .sort((a, b) => a.time - b.time);

    const lastBefore = validBefore[validBefore.length - 1];
    if (lastBefore && lastBefore.time >= minTarget) {
      return lastBefore.time;
    }

    const forward = await this.fetchProbeCandles(baseTimeframe, {
      from: rawTarget,
      to: maxTarget,
      limit: RANDOM_BAR_SNAP_LIMIT,
    });
    const validForward = forward
      .filter((bar) => bar && Number.isFinite(bar.time) && bar.time >= rawTarget && bar.time <= maxTarget)
      .sort((a, b) => a.time - b.time);

    if (validForward.length > 0) {
      return validForward[0].time;
    }
    if (lastBefore) {
      return lastBefore.time;
    }
    if (fallbackTail.length > 0) {
      return fallbackTail[0].time;
    }
    return rawTarget;
  }

  private async fetchProbeCandles(
    baseTimeframe: ReplayBaseTimeframe,
    query: { from?: number; to?: number; limit?: number },
  ): Promise<Candle[]> {
    const controller = new AbortController();
    this.probeAbortControllers.add(controller);
    try {
      const result = await this.fetcher.fetchCandles({
        symbol: this.symbol,
        timeframe: baseTimeframe,
        from: query.from,
        to: query.to,
        limit: query.limit,
        signal: controller.signal,
      });
      return Array.isArray(result) ? result : [];
    } finally {
      this.probeAbortControllers.delete(controller);
    }
  }

  private cancelProbeWork(): void {
    this.probeBuffer?.dispose();
    this.probeBuffer = null;
    for (const controller of this.probeAbortControllers) {
      controller.abort();
    }
    this.probeAbortControllers.clear();
  }

  private emitState(): void {
    if (this.disposed) return;
    this.onStateChange?.(this.getState());
  }

  private emitCandles(incremental: boolean): void {
    if (this.disposed || this.cursorSec === null) return;
    this.onCandlesChange?.({
      candles: this.candles,
      latestCandle: this.candles[this.candles.length - 1] ?? null,
      cursorSec: this.cursorSec,
      incremental,
    });
  }

  private emitNotice(notice: ReplayControllerNotice): void {
    if (this.disposed) return;
    this.onNotice?.(notice);
  }
}
