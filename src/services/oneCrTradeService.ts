/**
 * Production 1 Cr Trade Runner Service
 *
 * Powers both Top Toolbar 1 Cr trade buttons using real broker market orders:
 * - Button 1 (10 Lakh Trade Milestones): places 10,000,000 (1 Cr) trades tracked
 *   in 10 Lakh (1,000,000) trade milestones: 10 Lakh -> 20 Lakh -> ... -> 100 Lakh (1 Cr).
 * - Button 2 (1-by-1 Counter): places 10,000,000 (1 Cr) trades counting 1, 2, 3, 4 ... 1 Cr.
 */

import { tradeApi } from '../api/trade';
import { isReplayLiveTradingBlocked } from '../features/bar-replay/liveOrderGuard';
import {
  BINARY_ORDER_ACTION_PLACE_MARKET,
  BINARY_ORDER_SIDE_BUY,
  BINARY_ORDER_SIDE_SELL,
  BINARY_ORDER_SUBTYPE_MARKET,
  BinaryTcpOrderError,
  createFastBinaryClientOrderId,
  isBinaryTcpOrderEnabled,
  sendBinaryTcpOrder,
} from './binaryTcpOrderClient';
import {
  getAccessToken,
  onCommittedBrokerAccountSessionScopeChange,
} from './brokerSession';
import { isReadOnlyAccountSession } from './readOnlySession';
import { markBulkOrderBurstSettled, markBulkOrderBurstStarted } from './positionSnapshotSafety';
import { formatOrderError } from '../utils/orderError';

export const ONE_CR_TRADE_TARGET = 10_000_000;
export const TEN_LAKH_TRADE_STEP = 1_000_000;
export const ONE_CR_MILESTONE_LAKHS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;

export interface OneCrTargetPreset {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly trades: number;
}

export const ONE_CR_COUNT_TARGET_PRESETS: readonly OneCrTargetPreset[] = [
  { id: '1L', label: '1 Lakh', shortLabel: '1 Lakh', trades: 100_000 },
  { id: '5L', label: '5 Lakh', shortLabel: '5 Lakh', trades: 500_000 },
  { id: '10L', label: '10 Lakh', shortLabel: '10 Lakh', trades: 1_000_000 },
  { id: '20L', label: '20 Lakh', shortLabel: '20 Lakh', trades: 2_000_000 },
  { id: '30L', label: '30 Lakh', shortLabel: '30 Lakh', trades: 3_000_000 },
  { id: '40L', label: '40 Lakh', shortLabel: '40 Lakh', trades: 4_000_000 },
  { id: '50L', label: '50 Lakh', shortLabel: '50 Lakh', trades: 5_000_000 },
  { id: '60L', label: '60 Lakh', shortLabel: '60 Lakh', trades: 6_000_000 },
  { id: '70L', label: '70 Lakh', shortLabel: '70 Lakh', trades: 7_000_000 },
  { id: '80L', label: '80 Lakh', shortLabel: '80 Lakh', trades: 8_000_000 },
  { id: '90L', label: '90 Lakh', shortLabel: '90 Lakh', trades: 9_000_000 },
  { id: '100L', label: '100 Lakh (1 Cr)', shortLabel: '100 Lakh', trades: 10_000_000 },
] as const;

export const formatOneCrTargetLabel = (targetCount: number): string => {
  const matched = ONE_CR_COUNT_TARGET_PRESETS.find((preset) => preset.trades === targetCount);
  if (matched) return matched.label;
  if (targetCount >= 100_000 && targetCount % 100_000 === 0) {
    return `${targetCount / 100_000} Lakh`;
  }
  return targetCount.toLocaleString('en-US');
};

export const DEFAULT_ONE_CR_CONCURRENCY = 12;
export const MIN_ONE_CR_CONCURRENCY = 1;
export const MAX_ONE_CR_CONCURRENCY = 256;
export const DEFAULT_ONE_CR_MAX_CONSECUTIVE_ERRORS = 20;

const UI_NOTIFY_THROTTLE_MS = 100;
const BUSY_BACKOFF_BASE_MS = 60;
const BUSY_BACKOFF_MAX_MS = 400;
const WORKER_YIELD_INTERVAL = 8;
const WORKER_YIELD_BUDGET_MS = 12;

export type OneCrTradeSide = 'buy' | 'sell';
export type OneCrSideMode = 'buy' | 'sell' | 'alternate';
export type OneCrRunStatus = 'idle' | 'running' | 'paused' | 'completed' | 'stopped' | 'error';
export type OneCrOrderTransport = 'binary-tcp' | 'rest';

export interface OneCrOrderRequest {
  index: number;
  symbol: string;
  side: OneCrTradeSide;
  volume: number;
  accountLogin: number;
  signal: AbortSignal;
}

export type OneCrOrderExecutor = (request: OneCrOrderRequest) => Promise<void>;

export interface OneCrTradeRunnerConfig {
  symbol: string;
  accountLogin: number;
  volume: number;
  sideMode?: OneCrSideMode;
  targetCount?: number;
  /** Trades per 10-Lakh milestone step (defaults to 1,000,000 = 10 Lakh trades). */
  milestoneStepCount?: number;
  concurrency?: number;
  maxConsecutiveErrors?: number;
  executeOrder?: OneCrOrderExecutor;
  transport?: OneCrOrderTransport;
  onSettledSync?: () => void;
}

export interface OneCrLakhMilestone {
  lakh: number;
  label: string;
  requiredTrades: number;
  state: 'pending' | 'active' | 'completed';
}

export interface OneCrTradeSnapshot {
  status: OneCrRunStatus;
  symbol: string;
  accountLogin: number;
  volume: number;
  sideMode: OneCrSideMode;
  targetCount: number;
  milestoneStepCount: number;
  concurrency: number;
  maxConsecutiveErrors: number;
  attempted: number;
  placed: number;
  failed: number;
  inFlight: number;
  consecutiveErrors: number;
  /** Completed 10-Lakh trade milestones (0, 10, 20, ..., 100). */
  completedLakhs: number;
  /** Currently active target milestone (10, 20, ..., 100) while running/paused, else null. */
  activeTargetLakh: number | null;
  /** Trades placed inside the current 10-Lakh milestone batch (0..milestoneStepCount). */
  currentBatchPlaced: number;
  milestones: OneCrLakhMilestone[];
  lastError: string | null;
  pauseReason: string | null;
  startedAtMs: number | null;
  elapsedMs: number;
  ordersPerSec: number;
  etaSeconds: number | null;
  transport: OneCrOrderTransport;
}

export interface OneCrTradeRunner {
  getSnapshot: () => OneCrTradeSnapshot;
  subscribe: (listener: (snapshot: OneCrTradeSnapshot) => void) => () => void;
  start: (config: OneCrTradeRunnerConfig) => void;
  pause: (reason?: string) => void;
  resume: () => void;
  stop: () => void;
  reset: () => void;
  dispose: () => void;
}

const clampConcurrency = (value: number | undefined): number => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_ONE_CR_CONCURRENCY;
  return Math.max(MIN_ONE_CR_CONCURRENCY, Math.min(MAX_ONE_CR_CONCURRENCY, Math.trunc(numeric)));
};

const normalizeTargetCount = (value: number | undefined): number => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 1) return ONE_CR_TRADE_TARGET;
  return Math.trunc(numeric);
};

const normalizeMilestoneStepCount = (value: number | undefined, targetCount: number): number => {
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric >= 1) return Math.trunc(numeric);
  if (targetCount === ONE_CR_TRADE_TARGET) return TEN_LAKH_TRADE_STEP;
  return Math.max(1, Math.floor(targetCount / ONE_CR_MILESTONE_LAKHS.length));
};

const normalizeMaxConsecutiveErrors = (value: number | undefined): number => {
  if (value === undefined) return DEFAULT_ONE_CR_MAX_CONSECUTIVE_ERRORS;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return DEFAULT_ONE_CR_MAX_CONSECUTIVE_ERRORS;
  return Math.trunc(numeric);
};

const resolveOrderSide = (mode: OneCrSideMode, index: number): OneCrTradeSide => {
  if (mode === 'sell') return 'sell';
  if (mode === 'alternate') return index % 2 === 0 ? 'buy' : 'sell';
  return 'buy';
};

const isAbortError = (err: unknown): boolean => {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof BinaryTcpOrderError && err.code === 'REQUEST_ABORTED') return true;
  const record = err as { name?: unknown; code?: unknown };
  return record.name === 'AbortError' || record.code === 'REQUEST_ABORTED';
};

const isBusyOrRetryableError = (err: unknown): boolean => {
  if (err instanceof BinaryTcpOrderError) {
    return err.status === 503 || err.status === 429 || err.code === 'SERVER_BUSY' || err.retryable;
  }
  if (err && typeof err === 'object') {
    const status = Number((err as { status?: unknown }).status);
    if (status === 429 || status === 503) return true;
    const message = String((err as { message?: unknown }).message ?? '').toUpperCase();
    return message.includes('SERVER_BUSY') || message.includes('RATE LIMIT') || message.includes('TOO MANY REQUESTS');
  }
  return false;
};

const sleepWithAbort = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (signal.aborted || ms <= 0) {
    resolve();
    return;
  }
  const onAbort = () => {
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, 0);
});

export const computeLakhMilestones = (
  placed: number,
  milestoneStepCount: number,
  status: OneCrRunStatus,
): {
  completedLakhs: number;
  activeTargetLakh: number | null;
  currentBatchPlaced: number;
  milestones: OneCrLakhMilestone[];
} => {
  const safeStep = Math.max(1, milestoneStepCount);
  const completedSteps = Math.min(ONE_CR_MILESTONE_LAKHS.length, Math.floor(Math.max(0, placed) / safeStep));
  const completedLakhs = completedSteps * 10;
  const isInProgress = status === 'running' || status === 'paused';
  const activeIndex = isInProgress && completedSteps < ONE_CR_MILESTONE_LAKHS.length ? completedSteps : -1;
  const activeTargetLakh = activeIndex >= 0 ? ONE_CR_MILESTONE_LAKHS[activeIndex] : null;
  const currentBatchPlaced = completedSteps >= ONE_CR_MILESTONE_LAKHS.length
    ? safeStep
    : Math.max(0, placed) - completedSteps * safeStep;

  const milestones: OneCrLakhMilestone[] = ONE_CR_MILESTONE_LAKHS.map((lakh, idx) => ({
    lakh,
    label: `${lakh} Lakh`,
    requiredTrades: (idx + 1) * safeStep,
    state: idx < completedSteps ? 'completed' : idx === activeIndex ? 'active' : 'pending',
  }));

  return {
    completedLakhs,
    activeTargetLakh,
    currentBatchPlaced,
    milestones,
  };
};

export const defaultExecuteOneCrOrder: OneCrOrderExecutor = async ({
  symbol,
  side,
  volume,
  accountLogin,
  signal,
}) => {
  if (isReplayLiveTradingBlocked()) {
    throw new Error('Live trading is disabled during Bar Replay.');
  }
  if (isReadOnlyAccountSession()) {
    throw new Error('Trading is disabled in Investor (read-only) mode.');
  }

  if (isBinaryTcpOrderEnabled()) {
    const resp = await sendBinaryTcpOrder({
      action: BINARY_ORDER_ACTION_PLACE_MARKET,
      accountLogin,
      symbol,
      side: side === 'sell' ? BINARY_ORDER_SIDE_SELL : BINARY_ORDER_SIDE_BUY,
      orderSubType: BINARY_ORDER_SUBTYPE_MARKET,
      flags: 0,
      volume,
      clientOrderId: createFastBinaryClientOrderId(),
      authToken: getAccessToken(),
      signal,
    });
    if (!resp.ok) {
      throw new BinaryTcpOrderError(resp.message || resp.errorCode || 'Order rejected', {
        status: resp.status || 400,
        code: resp.errorCode || 'ORDER_REJECTED',
        retryable: resp.status === 503 || resp.status === 429,
        clientOrderId: resp.clientOrderId,
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        response: resp,
      });
    }
    return;
  }

  await tradeApi.trading.placeOrder({
    login: accountLogin,
    account_login: accountLogin,
    symbol,
    side,
    volume,
  }, { signal });
};

const defaultSyncTerminalPositions = (): void => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('rtx:force-refresh-positions'));
};

const createIdleSnapshot = (): OneCrTradeSnapshot => {
  const milestoneInfo = computeLakhMilestones(0, TEN_LAKH_TRADE_STEP, 'idle');
  return {
    status: 'idle',
    symbol: '',
    accountLogin: 0,
    volume: 0.01,
    sideMode: 'buy',
    targetCount: ONE_CR_TRADE_TARGET,
    milestoneStepCount: TEN_LAKH_TRADE_STEP,
    concurrency: DEFAULT_ONE_CR_CONCURRENCY,
    maxConsecutiveErrors: DEFAULT_ONE_CR_MAX_CONSECUTIVE_ERRORS,
    attempted: 0,
    placed: 0,
    failed: 0,
    inFlight: 0,
    consecutiveErrors: 0,
    ...milestoneInfo,
    lastError: null,
    pauseReason: null,
    startedAtMs: null,
    elapsedMs: 0,
    ordersPerSec: 0,
    etaSeconds: null,
    transport: isBinaryTcpOrderEnabled() ? 'binary-tcp' : 'rest',
  };
};

/**
 * High-throughput concurrent 1 Cr (10,000,000) trade runner.
 * Tracks both exact 1-by-1 trade count (1, 2, 3, 4 ... 1 Cr) AND
 * 10-Lakh trade milestones (10 Lakh -> 20 Lakh -> ... -> 100 Lakh trades).
 */
export function createOneCrTradeRunner(): OneCrTradeRunner {
  let state: OneCrTradeSnapshot = createIdleSnapshot();
  const listeners = new Set<(snapshot: OneCrTradeSnapshot) => void>();

  let runGeneration = 0;
  let nextClaimIndex = 0;
  let activeWorkers = 0;
  let accumulatedElapsedMs = 0;
  let segmentStartedAtMs: number | null = null;
  let abortController: AbortController | null = null;
  let activeExecutor: OneCrOrderExecutor = defaultExecuteOneCrOrder;
  let activeSyncCallback: () => void = defaultSyncTerminalPositions;
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;
  let dirtyForNotify = false;
  let disposed = false;
  let burstActive = false;
  let unsubscribeSession: (() => void) | null = null;

  const acquireBurstLock = () => {
    if (burstActive) return;
    burstActive = true;
    markBulkOrderBurstStarted();
  };

  const releaseBurstLock = () => {
    if (!burstActive) return;
    burstActive = false;
    markBulkOrderBurstSettled();
  };

  const detachSessionGuard = () => {
    if (unsubscribeSession) {
      unsubscribeSession();
      unsubscribeSession = null;
    }
  };

  const attachSessionGuard = () => {
    if (unsubscribeSession) return;
    unsubscribeSession = onCommittedBrokerAccountSessionScopeChange(() => {
      if (state.status === 'running' || state.status === 'paused') {
        stop();
      }
    });
  };

  const computeSnapshot = (): OneCrTradeSnapshot => {
    const liveSegmentMs = state.status === 'running' && segmentStartedAtMs !== null
      ? Math.max(0, Date.now() - segmentStartedAtMs)
      : 0;
    const elapsedMs = accumulatedElapsedMs + liveSegmentMs;
    const elapsedSec = elapsedMs / 1000;
    const ordersPerSec = elapsedSec > 0.05 ? state.attempted / elapsedSec : 0;
    const remaining = Math.max(0, state.targetCount - state.attempted);
    const etaSeconds = state.status === 'running' && ordersPerSec > 0 && remaining > 0
      ? remaining / ordersPerSec
      : null;
    const milestoneInfo = computeLakhMilestones(state.placed, state.milestoneStepCount, state.status);

    return {
      ...state,
      ...milestoneInfo,
      elapsedMs,
      ordersPerSec,
      etaSeconds,
    };
  };

  let cachedSnapshot: OneCrTradeSnapshot = computeSnapshot();

  const emitNow = () => {
    if (notifyTimer !== null) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    dirtyForNotify = false;
    cachedSnapshot = computeSnapshot();
    listeners.forEach((listener) => {
      try {
        listener(cachedSnapshot);
      } catch {
        // Ignore subscriber render errors.
      }
    });
  };

  const scheduleEmit = () => {
    dirtyForNotify = true;
    if (notifyTimer !== null) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      if (dirtyForNotify && !disposed) {
        emitNow();
      }
    }, UI_NOTIFY_THROTTLE_MS);
  };

  const freezeElapsed = () => {
    if (segmentStartedAtMs !== null) {
      accumulatedElapsedMs += Math.max(0, Date.now() - segmentStartedAtMs);
      segmentStartedAtMs = null;
    }
  };

  const launchWorkers = (generation: number) => {
    if (!abortController || abortController.signal.aborted) {
      abortController = new AbortController();
    }
    const controller = abortController;
    if (segmentStartedAtMs === null) {
      segmentStartedAtMs = Date.now();
    }
    const { symbol, accountLogin, volume, sideMode, targetCount, concurrency, maxConsecutiveErrors } = state;

    let busyBackoffMs = 0;

    const finishSegmentIfDrained = () => {
      if (generation !== runGeneration) return;
      if (activeWorkers > 0) return;

      freezeElapsed();
      releaseBurstLock();
      if (state.status === 'running' && nextClaimIndex >= targetCount) {
        detachSessionGuard();
        state = {
          ...state,
          status: 'completed',
          inFlight: 0,
        };
      } else {
        state = {
          ...state,
          inFlight: 0,
        };
      }
      emitNow();
      if (state.placed > 0) {
        try {
          activeSyncCallback();
        } catch {
          // Non-fatal UI refresh error.
        }
      }
    };

    const runWorker = async () => {
      activeWorkers += 1;
      let localProcessed = 0;
      let lastYieldAt = Date.now();
      try {
        while (
          !disposed
          && generation === runGeneration
          && state.status === 'running'
          && !controller.signal.aborted
        ) {
          if (nextClaimIndex >= targetCount) break;
          const orderIndex = nextClaimIndex;
          nextClaimIndex += 1;

          const side = resolveOrderSide(sideMode, orderIndex);
          state.inFlight += 1;
          scheduleEmit();

          try {
            await activeExecutor({
              index: orderIndex,
              symbol,
              side,
              volume,
              accountLogin,
              signal: controller.signal,
            });
            if (generation !== runGeneration) return;
            state.inFlight = Math.max(0, state.inFlight - 1);
            state.attempted += 1;
            state.placed += 1;
            state.consecutiveErrors = 0;
            busyBackoffMs = 0;
          } catch (err: unknown) {
            if (generation !== runGeneration) return;
            state.inFlight = Math.max(0, state.inFlight - 1);

            if (controller.signal.aborted || isAbortError(err)) {
              break;
            }

            state.attempted += 1;
            state.failed += 1;
            state.consecutiveErrors += 1;
            state.lastError = formatOrderError(err);

            if (maxConsecutiveErrors > 0 && state.consecutiveErrors >= maxConsecutiveErrors) {
              state.status = 'paused';
              state.pauseReason = `Auto-paused after ${state.consecutiveErrors} consecutive errors: ${state.lastError}`;
              emitNow();
              break;
            }

            if (isBusyOrRetryableError(err)) {
              busyBackoffMs = busyBackoffMs === 0
                ? BUSY_BACKOFF_BASE_MS
                : Math.min(BUSY_BACKOFF_MAX_MS, busyBackoffMs * 2);
              await sleepWithAbort(busyBackoffMs, controller.signal);
            }
          }

          scheduleEmit();

          localProcessed += 1;
          const now = Date.now();
          if (localProcessed % WORKER_YIELD_INTERVAL === 0 || now - lastYieldAt >= WORKER_YIELD_BUDGET_MS) {
            lastYieldAt = now;
            await yieldToEventLoop();
          }
        }
      } finally {
        if (generation === runGeneration) {
          activeWorkers = Math.max(0, activeWorkers - 1);
          finishSegmentIfDrained();
        }
      }
    };

    const remaining = Math.max(0, targetCount - nextClaimIndex);
    const targetWorkers = Math.min(concurrency, remaining);
    const workersToSpawn = Math.max(0, targetWorkers - activeWorkers);
    if (workersToSpawn === 0 && activeWorkers === 0) {
      finishSegmentIfDrained();
      return;
    }

    for (let i = 0; i < workersToSpawn; i += 1) {
      void runWorker();
    }
  };

  const stop = () => {
    detachSessionGuard();
    releaseBurstLock();
    if (state.status !== 'running' && state.status !== 'paused') return;
    runGeneration += 1;
    activeWorkers = 0;
    freezeElapsed();
    const hadPlaced = state.placed > 0;
    const prevController = abortController;
    abortController = null;
    state = {
      ...state,
      status: 'stopped',
      inFlight: 0,
      pauseReason: null,
    };
    prevController?.abort();
    emitNow();
    if (hadPlaced) {
      try {
        activeSyncCallback();
      } catch {
        // Non-fatal UI refresh error.
      }
    }
  };

  const pause = (reason?: string) => {
    if (state.status !== 'running') return;
    freezeElapsed();
    releaseBurstLock();
    state = {
      ...state,
      status: 'paused',
      pauseReason: reason ?? null,
    };
    emitNow();
    if (state.placed > 0) {
      try {
        activeSyncCallback();
      } catch {
        // Non-fatal UI refresh error.
      }
    }
  };

  const resume = () => {
    if (disposed || state.status !== 'paused') return;
    if (nextClaimIndex >= state.targetCount && activeWorkers === 0) {
      detachSessionGuard();
      state = { ...state, status: 'completed', pauseReason: null };
      emitNow();
      return;
    }
    state = {
      ...state,
      status: 'running',
      consecutiveErrors: 0,
      pauseReason: null,
    };
    emitNow();
    attachSessionGuard();
    acquireBurstLock();
    launchWorkers(runGeneration);
  };

  const start = (config: OneCrTradeRunnerConfig) => {
    if (disposed) return;
    const trimmedSymbol = String(config.symbol || '').trim();
    const numericLogin = Number(config.accountLogin);
    const numericVolume = Number(config.volume);

    if (!trimmedSymbol) {
      state = { ...createIdleSnapshot(), status: 'error', lastError: 'Select a chart symbol first.' };
      emitNow();
      return;
    }
    if (!Number.isFinite(numericLogin) || numericLogin <= 0) {
      state = { ...createIdleSnapshot(), symbol: trimmedSymbol, status: 'error', lastError: 'Please sign in to a trading account first.' };
      emitNow();
      return;
    }
    if (!Number.isFinite(numericVolume) || numericVolume <= 0) {
      state = { ...createIdleSnapshot(), symbol: trimmedSymbol, accountLogin: numericLogin, status: 'error', lastError: 'Volume must be greater than zero.' };
      emitNow();
      return;
    }

    runGeneration += 1;
    activeWorkers = 0;
    abortController?.abort();
    abortController = null;

    nextClaimIndex = 0;
    accumulatedElapsedMs = 0;
    segmentStartedAtMs = null;
    activeExecutor = config.executeOrder ?? defaultExecuteOneCrOrder;
    activeSyncCallback = config.onSettledSync ?? defaultSyncTerminalPositions;

    const targetCount = normalizeTargetCount(config.targetCount);
    const milestoneStepCount = normalizeMilestoneStepCount(config.milestoneStepCount, targetCount);
    const transport: OneCrOrderTransport = config.transport
      ?? (isBinaryTcpOrderEnabled() ? 'binary-tcp' : 'rest');

    state = {
      ...createIdleSnapshot(),
      status: 'running',
      symbol: trimmedSymbol,
      accountLogin: numericLogin,
      volume: numericVolume,
      sideMode: config.sideMode ?? 'buy',
      targetCount,
      milestoneStepCount,
      concurrency: clampConcurrency(config.concurrency),
      maxConsecutiveErrors: normalizeMaxConsecutiveErrors(config.maxConsecutiveErrors),
      startedAtMs: Date.now(),
      transport,
    };

    emitNow();
    attachSessionGuard();
    acquireBurstLock();
    launchWorkers(runGeneration);
  };

  const reset = () => {
    detachSessionGuard();
    releaseBurstLock();
    runGeneration += 1;
    activeWorkers = 0;
    abortController?.abort();
    abortController = null;
    nextClaimIndex = 0;
    accumulatedElapsedMs = 0;
    segmentStartedAtMs = null;
    state = createIdleSnapshot();
    emitNow();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    runGeneration += 1;
    activeWorkers = 0;
    abortController?.abort();
    abortController = null;
    if (notifyTimer !== null) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    detachSessionGuard();
    releaseBurstLock();
    listeners.clear();
  };

  return {
    getSnapshot: () => cachedSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    pause,
    resume,
    stop,
    reset,
    dispose,
  };
}
