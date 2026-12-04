import { create } from 'zustand';
import {
  getCommittedBrokerAccountSessionScope,
  getCommittedBrokerAccountSessionScopeKey,
} from '../../services/brokerSession';
import { candleAggregationService } from '../../services/candleAggregationService';
import { candleCache } from '../../services/candleCache';
import { chartDataService } from '../../services/chartDataService';
import { requireBarReplayAuth } from '../../services/tradingAuthGate';
import type { Candle, ChartType, Timeframe } from '../../types/chart';
import {
  getReplayBaseTimeframe,
  getReplayUnsupportedReason,
  getSupportedUpdateIntervals,
} from './aggregation';
import { REPLAY_INITIAL_FORWARD_LIMIT } from './chunkBuffer';
import { isBarReplayEnabled, isReplayTradingEnabled } from './flags';
import {
  registerReplayLiveTradingBlock,
  unregisterReplayLiveTradingBlock,
} from './liveOrderGuard';
import {
  ReplayController,
  type ReplayControllerNotice,
  type ReplayControllerState,
} from './replayController';
import { clearReplaySession, loadReplaySession, saveReplaySession } from './sessionStorage';
import {
  DEFAULT_REPLAY_INITIAL_BALANCE,
  SimulatedReplayBroker,
} from './simulatedBroker';
import {
  createDefaultReplayOverrides,
  resolveReplaySymbolSnapshot,
} from './symbolSnapshotResolver';
import type {
  ReplayBaseTimeframe,
  ReplayBrokerOverrides,
  ReplayChartSnapshot,
  ReplayDataOutput,
  ReplayHistoryFetcher,
  ReplayNotice,
  ReplayPriceQuote,
  ReplaySavedSession,
  ReplaySessionSummary,
  ReplaySpeed,
  ReplayStartMode,
  ReplayStatus,
  ReplaySymbolSnapshot,
  ReplayToolbarMode,
  ReplayUpdateInterval,
  SimulatedAccountMetrics,
  SimulatedClosedTrade,
  SimulatedPendingOrder,
  SimulatedPendingOrderType,
  SimulatedPosition,
  SimulatedSide,
} from './types';

export const REPLAY_NOTICE_SYMBOL_CHANGED = 'Bar Replay exited because the symbol changed';

export interface OpenReplayOptions {
  panelId: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  visibleRange?: { from: number; to: number } | null;
  accountScopeKey?: string;
  isSymbolAvailable?: (symbol: string) => boolean;
  fetcher?: ReplayHistoryFetcher;
  boundaryOffsetSeconds?: number;
  /** Optional bar timestamp to immediately cut & start replay at (e.g. right-click "Replay from here"). */
  initialStartTimeSec?: number;
  /** Optional rendered chart candles matching the active timeframe for instant zero-latency cut hydration. */
  initialCandlesHint?: readonly Candle[];
}

export interface ExitReplayOptions {
  saveSession?: boolean;
  showSummary?: boolean;
  exitNotice?: Omit<ReplayNotice, 'id'> | null;
}

export type SimActionResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export interface SimPlaceMarketOrderInput {
  side: SimulatedSide;
  volume: number;
  sl?: number | null;
  tp?: number | null;
}

export interface SimPlacePendingOrderInput {
  type: SimulatedPendingOrderType;
  volume: number;
  price: number;
  sl?: number | null;
  tp?: number | null;
}

export interface SimModifyPositionInput {
  positionId: string;
  sl?: number | null;
  tp?: number | null;
}

export interface SimModifyPendingOrderInput {
  orderId: string;
  price?: number;
  sl?: number | null;
  tp?: number | null;
}

export interface ReplayStoreState {
  activePanelId: string | null;
  symbol: string | null;
  timeframe: Timeframe | null;
  status: ReplayStatus;
  startMode: ReplayStartMode;
  cursorSec: number | null;
  speed: ReplaySpeed;
  updateInterval: ReplayUpdateInterval;
  autoSelectInterval: boolean;
  availableIntervals: ReplayUpdateInterval[];
  candles: Candle[];
  latestCandle: Candle | null;
  dataRevision: number;
  lastUpdateIncremental: boolean;
  notice: ReplayNotice | null;
  datePickerOpen: boolean;
  exitConfirmOpen: boolean;
  resumePromptSession: ReplaySavedSession | null;
  summaryModal: ReplaySessionSummary | null;
  settingsOpen: boolean;
  canStepBack: boolean;
  toolbarMode: ReplayToolbarMode;
  toolbarHidden: boolean;
  syncAllPanels: boolean;
  mountedPanelCount: number;
  originalSnapshot: ReplayChartSnapshot | null;

  simQuote: ReplayPriceQuote | null;
  simSymbolSnapshot: ReplaySymbolSnapshot | null;
  simOverrides: ReplayBrokerOverrides;
  simMetrics: SimulatedAccountMetrics | null;
  simPositions: SimulatedPosition[];
  simPendingOrders: SimulatedPendingOrder[];
  simClosedTrades: SimulatedClosedTrade[];
  simRevision: number;

  openReplay: (options: OpenReplayOptions) => void;
  continueSavedSession: () => Promise<void>;
  startNewSession: () => void;
  enterSelectionMode: () => void;
  selectBarTime: (timeSec: number, chartCandlesHint?: readonly Candle[]) => Promise<void>;
  selectDateTime: (timeSec: number) => Promise<void>;
  selectFirstAvailableDay: () => Promise<void>;
  selectRandomBar: () => Promise<void>;
  play: () => void;
  pause: () => void;
  togglePlayPause: () => void;
  stepForward: () => Promise<boolean>;
  stepBack: () => Promise<boolean>;
  setSpeed: (speed: ReplaySpeed) => void;
  setUpdateInterval: (interval: ReplayUpdateInterval) => void;
  setAutoSelectInterval: (auto: boolean) => void;
  switchTimeframe: (nextTimeframe: Timeframe) => Promise<boolean>;
  handleSymbolChanged: (nextSymbol: string) => void;
  jumpToRealtime: () => void;
  requestExitReplay: () => void;
  cancelExitReplay: () => void;
  confirmExitReplay: (saveReplay: boolean) => void;
  exitReplay: (options?: ExitReplayOptions) => void;
  setDatePickerOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setToolbarMode: (mode: ReplayToolbarMode) => void;
  toggleToolbarMode: () => void;
  setToolbarHidden: (hidden: boolean) => void;
  toggleToolbarHidden: () => void;
  setSyncAllPanels: (sync: boolean) => void;
  toggleSyncAllPanels: () => void;
  registerChartPanel: (panelId: string) => void;
  unregisterChartPanel: (panelId: string) => void;
  showNotice: (notice: Omit<ReplayNotice, 'id'>) => void;
  dismissNotice: () => void;
  dismissSummaryModal: () => void;
  loadEarlierReplayHistory: (beforeSec: number) => Promise<Candle[]>;

  simPlaceMarketOrder: (params: SimPlaceMarketOrderInput) => SimActionResult<SimulatedPosition>;
  simPlacePendingOrder: (params: SimPlacePendingOrderInput) => SimActionResult<SimulatedPendingOrder>;
  simModifyPosition: (
    input: string | SimModifyPositionInput,
    patch?: { sl?: number | null; tp?: number | null },
  ) => SimActionResult<SimulatedPosition>;
  simClosePosition: (
    input: string | { positionId: string; volume?: number },
    volumeOrOptions?: number | { volume?: number },
  ) => SimActionResult<SimulatedClosedTrade>;
  simCloseAllPositions: () => SimActionResult<SimulatedClosedTrade[]>;
  simModifyPendingOrder: (
    input: string | SimModifyPendingOrderInput,
    patch?: { price?: number; sl?: number | null; tp?: number | null },
  ) => SimActionResult<SimulatedPendingOrder>;
  simCancelPendingOrder: (input: string | { orderId: string }) => SimActionResult<boolean>;
  simUpdateOverrides: (overrides: Partial<ReplayBrokerOverrides>) => SimActionResult<ReplayBrokerOverrides>;
  simResetAccount: (overrides?: Partial<ReplayBrokerOverrides>) => SimActionResult<SimulatedAccountMetrics>;
}

/**
 * Default read-only history fetcher for Bar Replay.
 * Wraps `chartDataService.fetchCandles` directly and returns defensive copies
 * so live `candleCache` and `candleAggregationService` are never mutated.
 */
export const createDefaultReplayHistoryFetcher = (): ReplayHistoryFetcher => ({
  fetchCandles: async (options) => {
    const raw = await chartDataService.fetchCandles({
      symbol: options.symbol,
      timeframe: options.timeframe,
      count: options.limit,
      from: options.from,
      to: options.to,
      signal: options.signal,
    });
    if (!Array.isArray(raw)) return [];
    return raw.map((bar) => ({
      time: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      ...(bar.tickVolume !== undefined ? { tickVolume: bar.tickVolume } : {}),
      ...(bar.realVolume !== undefined ? { realVolume: bar.realVolume } : {}),
      ...(bar.closed !== undefined ? { closed: bar.closed } : {}),
    }));
  },
});

const defaultReplayHistoryFetcher = createDefaultReplayHistoryFetcher();

const TOOLBAR_MODE_STORAGE_KEY = 'rtx5.barReplay.toolbarMode';

const readSavedToolbarMode = (): ReplayToolbarMode => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'docked';
    const raw = window.localStorage.getItem(TOOLBAR_MODE_STORAGE_KEY);
    return raw === 'floating' ? 'floating' : 'docked';
  } catch {
    return 'docked';
  }
};

const persistToolbarMode = (mode: ReplayToolbarMode): void => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(TOOLBAR_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage quota/privacy failures safely.
  }
};

// Isolated non-reactive runtime instances (discarded completely on replay exit).
let activeController: ReplayController | null = null;
let activeBroker: SimulatedReplayBroker | null = null;
let activeAccountScopeKey = 'anonymous';
let activeFetcher: ReplayHistoryFetcher = defaultReplayHistoryFetcher;
let activeUseProductionWarmCache = true;
let activeBoundaryOffsetSeconds = 0;
let nextNoticeId = 1;
const mountedChartPanels = new Set<string>();

/** Read-only snapshot of primary controller's buffered base bars for zero-fetch multi-chart sync. */
export const getActiveReplayBaseBarsSnapshot = (): Candle[] => (
  activeController ? activeController.getBaseBarsSnapshot() : []
);

export const getActiveReplayBaseTimeframe = (): ReplayBaseTimeframe | null => (
  activeController ? activeController.getBaseTimeframe() : null
);

export const getActiveReplayFetcher = (): ReplayHistoryFetcher => activeFetcher;

export const getActiveReplayBoundaryOffsetSeconds = (): number => activeBoundaryOffsetSeconds;

interface ReplayPrewarmSlot {
  symbol: string;
  baseTimeframe: ReplayBaseTimeframe;
  bars: Candle[];
  controller: AbortController | null;
  promise: Promise<void> | null;
}

let activePrewarm: ReplayPrewarmSlot | null = null;

const cancelActivePrewarm = (): void => {
  if (!activePrewarm) return;
  activePrewarm.controller?.abort();
  activePrewarm = null;
};

const normalizeWarmSymbol = (symbol: string): string => symbol.trim().toUpperCase();

/**
 * Read-only defensive snapshot of already-loaded in-memory base bars (`M1` or `D1`)
 * from RTX5's session `candleCache`, `candleAggregationService`, and isolated replay
 * selection prewarm buffer. Never mutates live chart caches.
 */
const readWarmBaseBars = (symbol: string, baseTimeframe: ReplayBaseTimeframe): Candle[] => {
  const normalizedSymbol = normalizeWarmSymbol(symbol);
  if (!normalizedSymbol) return [];

  const collected: Candle[] = [];

  try {
    const scope = chartDataService.getCandleCacheScope();
    const cached = candleCache.getLatestForSymbolTimeframe(scope, symbol, baseTimeframe);
    if (cached && cached.candles.length > 0) {
      for (let i = 0; i < cached.candles.length; i += 1) {
        const bar = cached.candles[i];
        collected.push({
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          ...(bar.tickVolume !== undefined ? { tickVolume: bar.tickVolume } : {}),
          ...(bar.realVolume !== undefined ? { realVolume: bar.realVolume } : {}),
          ...(bar.closed !== undefined ? { closed: bar.closed } : {}),
        });
      }
    }
  } catch {
    // Ignore cache lookup errors safely.
  }

  try {
    const hydrated = candleAggregationService.getCandlesForHydration(
      symbol,
      baseTimeframe,
      activeBoundaryOffsetSeconds,
    );
    if (hydrated.length > 0) {
      for (let i = 0; i < hydrated.length; i += 1) {
        const bar = hydrated[i];
        collected.push({
          time: bar.time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          ...(bar.isComplete !== undefined ? { closed: bar.isComplete } : {}),
        });
      }
    }
  } catch {
    // Ignore aggregator lookup errors safely.
  }

  if (
    activePrewarm
    && activePrewarm.symbol === normalizedSymbol
    && activePrewarm.baseTimeframe === baseTimeframe
    && activePrewarm.bars.length > 0
  ) {
    for (let i = 0; i < activePrewarm.bars.length; i += 1) {
      collected.push({ ...activePrewarm.bars[i] });
    }
  }

  return collected;
};

/**
 * Starts a single lightweight cancellable background warm-up fetch of the base
 * timeframe while the trader is aiming the scissors cut line on a cold symbol.
 * No-ops immediately if session caches already hold warm base bars.
 */
const prewarmBaseHistoryForSelection = (symbol: string, timeframe: Timeframe): void => {
  if (!activeUseProductionWarmCache) return;
  const normalizedSymbol = normalizeWarmSymbol(symbol);
  if (!normalizedSymbol) return;
  const baseTimeframe = getReplayBaseTimeframe(timeframe);

  if (
    activePrewarm
    && activePrewarm.symbol === normalizedSymbol
    && activePrewarm.baseTimeframe === baseTimeframe
    && (activePrewarm.bars.length > 0 || activePrewarm.promise !== null)
  ) {
    return;
  }

  if (readWarmBaseBars(symbol, baseTimeframe).length >= 200) {
    return;
  }

  cancelActivePrewarm();
  const abortController = new AbortController();
  const slot: ReplayPrewarmSlot = {
    symbol: normalizedSymbol,
    baseTimeframe,
    bars: [],
    controller: abortController,
    promise: null,
  };
  activePrewarm = slot;

  slot.promise = activeFetcher
    .fetchCandles({
      symbol,
      timeframe: baseTimeframe,
      limit: REPLAY_INITIAL_FORWARD_LIMIT,
      signal: abortController.signal,
    })
    .then((bars) => {
      if (activePrewarm !== slot || abortController.signal.aborted) return;
      slot.bars = Array.isArray(bars) ? bars.map((bar) => ({ ...bar })) : [];
    })
    .catch(() => {
      // Background prewarm failures are silent; cut path will fetch normally if needed.
    })
    .finally(() => {
      if (activePrewarm === slot) {
        slot.controller = null;
        slot.promise = null;
      }
    });
};

const createIdleBrokerFields = () => ({
  simQuote: null as ReplayPriceQuote | null,
  simSymbolSnapshot: null as ReplaySymbolSnapshot | null,
  simOverrides: createDefaultReplayOverrides(DEFAULT_REPLAY_INITIAL_BALANCE),
  simMetrics: null as SimulatedAccountMetrics | null,
  simPositions: [] as SimulatedPosition[],
  simPendingOrders: [] as SimulatedPendingOrder[],
  simClosedTrades: [] as SimulatedClosedTrade[],
  simRevision: 0,
});

const readBrokerSnapshot = (broker: SimulatedReplayBroker | null, prevRevision: number) => {
  if (!broker) {
    return createIdleBrokerFields();
  }
  return {
    simQuote: broker.getQuote(),
    simSymbolSnapshot: broker.getSymbolSnapshot(),
    simOverrides: broker.getOverrides(),
    simMetrics: broker.getMetrics(),
    simPositions: broker.getPositions(),
    simPendingOrders: broker.getPendingOrders(),
    simClosedTrades: broker.getClosedTrades(),
    simRevision: prevRevision + 1,
  };
};

const createNotice = (notice: ReplayControllerNotice): ReplayNotice => ({
  id: nextNoticeId++,
  kind: notice.kind,
  message: notice.message,
  placement: notice.placement,
});

const resolveDefaultAccountScopeKey = (): string => {
  try {
    return getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope()) || 'anonymous';
  } catch {
    return 'anonymous';
  }
};

export const useReplayStore = create<ReplayStoreState>((set, get) => {
  const syncBrokerToStore = () => {
    set((prev) => readBrokerSnapshot(activeBroker, prev.simRevision));
  };

  const buildController = (params: {
    symbol: string;
    timeframe: Timeframe;
    speed?: ReplaySpeed;
    updateInterval?: ReplayUpdateInterval;
    autoSelectInterval?: boolean;
  }): ReplayController => {
    const controller = new ReplayController({
      symbol: params.symbol,
      timeframe: params.timeframe,
      fetcher: activeFetcher,
      speed: params.speed,
      updateInterval: params.updateInterval,
      autoSelectInterval: params.autoSelectInterval,
      boundaryOffsetSeconds: activeBoundaryOffsetSeconds,
      seedBarsProvider: activeUseProductionWarmCache ? readWarmBaseBars : undefined,
      onStateChange: (controllerState: ReplayControllerState) => {
        if (activeController !== controller) return;
        set({
          symbol: controllerState.symbol,
          timeframe: controllerState.timeframe,
          status: controllerState.status,
          cursorSec: controllerState.cursorSec,
          speed: controllerState.speed,
          updateInterval: controllerState.updateInterval,
          autoSelectInterval: controllerState.autoSelectInterval,
          availableIntervals: controllerState.availableIntervals,
          canStepBack: controllerState.canStepBack,
        });
      },
      onCandlesChange: (output: ReplayDataOutput) => {
        if (activeController !== controller) return;
        if (!output.incremental && output.latestCandle && activeBroker) {
          activeBroker.seedPrice(output.latestCandle);
        }
        set((prev) => ({
          candles: output.candles,
          latestCandle: output.latestCandle,
          cursorSec: output.cursorSec,
          dataRevision: prev.dataRevision + 1,
          lastUpdateIncremental: output.incremental,
          ...(!output.incremental && activeBroker
            ? readBrokerSnapshot(activeBroker, prev.simRevision)
            : {}),
        }));
      },
      onStepBaseBars: (stepBars: Candle[]) => {
        if (activeController !== controller || !activeBroker || stepBars.length === 0) return;
        for (let i = 0; i < stepBars.length; i += 1) {
          activeBroker.syncFromBar(stepBars[i]);
        }
        syncBrokerToStore();
      },
      onNotice: (controllerNotice: ReplayControllerNotice) => {
        if (activeController !== controller) return;
        set({ notice: createNotice(controllerNotice) });
      },
    });
    return controller;
  };

  const initFreshBroker = (symbol: string): SimulatedReplayBroker => {
    const snapshot = resolveReplaySymbolSnapshot(symbol);
    const overrides = createDefaultReplayOverrides(DEFAULT_REPLAY_INITIAL_BALANCE);
    return new SimulatedReplayBroker(snapshot, overrides);
  };

  const runSimMutation = <T>(
    fn: (broker: SimulatedReplayBroker, isPlaying: boolean) => T,
    options?: { allowWhileNotFrozen?: boolean },
  ): SimActionResult<T> => {
    if (!isReplayTradingEnabled()) {
      return { ok: false, error: 'Simulated replay trading is disabled' };
    }
    const state = get();
    if (!activeBroker || state.status === 'idle') {
      return { ok: false, error: 'Simulated replay broker is not active' };
    }
    if (
      !options?.allowWhileNotFrozen
      && (state.status === 'selecting' || state.status === 'buffering' || state.status === 'error' || state.status === 'ended')
    ) {
      return { ok: false, error: 'Select a replay start bar before trading' };
    }
    try {
      const data = fn(activeBroker, state.status === 'playing');
      syncBrokerToStore();
      return { ok: true, data };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Simulated order failed';
      return { ok: false, error: message };
    }
  };

  return {
    activePanelId: null,
    symbol: null,
    timeframe: null,
    status: 'idle',
    startMode: 'bar',
    cursorSec: null,
    speed: 1,
    updateInterval: 'auto',
    autoSelectInterval: true,
    availableIntervals: ['auto', 'M1'],
    candles: [],
    latestCandle: null,
    dataRevision: 0,
    lastUpdateIncremental: false,
    notice: null,
    datePickerOpen: false,
    exitConfirmOpen: false,
    resumePromptSession: null,
    summaryModal: null,
    settingsOpen: false,
    canStepBack: false,
    toolbarMode: readSavedToolbarMode(),
    toolbarHidden: false,
    syncAllPanels: true,
    mountedPanelCount: 0,
    originalSnapshot: null,

    ...createIdleBrokerFields(),

    openReplay: (options) => {
      if (!isBarReplayEnabled()) return;
      if (!requireBarReplayAuth(options.symbol)) return;

      const unsupported = getReplayUnsupportedReason({
        symbol: options.symbol,
        chartType: options.chartType,
        timeframe: options.timeframe,
      });
      if (unsupported) {
        set({
          notice: createNotice({
            kind: 'warning',
            message: unsupported,
            placement: 'top',
          }),
        });
        return;
      }

      // Cleanly tear down any existing session before opening a new one.
      if (get().status !== 'idle' || activeController) {
        get().exitReplay({ saveSession: true, showSummary: false });
      }

      activeAccountScopeKey = options.accountScopeKey || resolveDefaultAccountScopeKey();
      activeFetcher = options.fetcher ?? defaultReplayHistoryFetcher;
      activeUseProductionWarmCache = !options.fetcher;
      activeBoundaryOffsetSeconds = options.boundaryOffsetSeconds ?? 0;

      // Tier-1 hard transport kill-switch engaged immediately before any replay UI mounts.
      registerReplayLiveTradingBlock(options.panelId);

      activeBroker = initFreshBroker(options.symbol);
      const controller = buildController({
        symbol: options.symbol,
        timeframe: options.timeframe,
      });
      activeController = controller;

      const hasExplicitStart = (
        typeof options.initialStartTimeSec === 'number'
        && Number.isFinite(options.initialStartTimeSec)
        && options.initialStartTimeSec > 0
      );

      const savedSession = hasExplicitStart
        ? null
        : loadReplaySession(activeAccountScopeKey, {
            isSymbolAvailable: options.isSymbolAvailable,
          });

      const controllerState = controller.getState();
      const snapshot: ReplayChartSnapshot = {
        panelId: options.panelId,
        symbol: options.symbol,
        timeframe: options.timeframe,
        chartType: options.chartType,
        visibleRange: options.visibleRange ?? null,
      };

      set((prev) => ({
        activePanelId: options.panelId,
        symbol: controllerState.symbol,
        timeframe: controllerState.timeframe,
        status: 'selecting',
        startMode: 'bar',
        cursorSec: null,
        speed: controllerState.speed,
        updateInterval: controllerState.updateInterval,
        autoSelectInterval: controllerState.autoSelectInterval,
        availableIntervals: controllerState.availableIntervals,
        candles: [],
        latestCandle: null,
        dataRevision: 0,
        lastUpdateIncremental: false,
        notice: null,
        datePickerOpen: false,
        exitConfirmOpen: false,
        resumePromptSession: savedSession,
        summaryModal: null,
        settingsOpen: false,
        toolbarHidden: false,
        canStepBack: false,
        originalSnapshot: snapshot,
        ...readBrokerSnapshot(activeBroker, prev.simRevision),
      }));

      if (hasExplicitStart && options.initialStartTimeSec !== undefined) {
        void get().selectBarTime(options.initialStartTimeSec, options.initialCandlesHint);
      } else if (!savedSession) {
        controller.enterSelectionMode();
        prewarmBaseHistoryForSelection(options.symbol, options.timeframe);
      }
    },

    continueSavedSession: async () => {
      const saved = get().resumePromptSession;
      if (!saved) return;

      set({ resumePromptSession: null, datePickerOpen: false, notice: null });

      // Rebuild controller & broker to match the saved session's symbol, timeframe, speed, and interval.
      const prevController = activeController;
      activeController = null;
      prevController?.dispose();

      activeBroker = initFreshBroker(saved.symbol);
      const controller = buildController({
        symbol: saved.symbol,
        timeframe: saved.timeframe,
        speed: saved.speed,
        updateInterval: saved.updateInterval,
        autoSelectInterval: saved.autoSelectInterval,
      });
      activeController = controller;

      const initialState = controller.getState();
      set((prev) => ({
        symbol: initialState.symbol,
        timeframe: initialState.timeframe,
        speed: initialState.speed,
        updateInterval: initialState.updateInterval,
        autoSelectInterval: initialState.autoSelectInterval,
        availableIntervals: initialState.availableIntervals,
        ...readBrokerSnapshot(activeBroker, prev.simRevision),
      }));

      try {
        await controller.startAtTime(saved.cursorSec);
      } catch {
        // ReplayController already transitioned state to 'error' and emitted notice.
      }
    },

    startNewSession: () => {
      set({ resumePromptSession: null, datePickerOpen: false, notice: null, startMode: 'bar' });
      activeController?.enterSelectionMode();
      const state = get();
      if (state.symbol && state.timeframe) {
        prewarmBaseHistoryForSelection(state.symbol, state.timeframe);
      }
    },

    enterSelectionMode: () => {
      set({ resumePromptSession: null, datePickerOpen: false, startMode: 'bar' });
      activeController?.enterSelectionMode();
      const state = get();
      if (state.symbol && state.timeframe) {
        prewarmBaseHistoryForSelection(state.symbol, state.timeframe);
      }
    },

    selectBarTime: async (timeSec, chartCandlesHint) => {
      const controller = activeController;
      if (!controller) return;
      set({ datePickerOpen: false, resumePromptSession: null, startMode: 'bar' });

      const state = get();
      const baseTf = state.timeframe ? getReplayBaseTimeframe(state.timeframe) : null;
      // When the active chart is already on the base timeframe (e.g. M1), its rendered
      // candles are exact 1:1 base bars — clone defensively for instant 0ms hydration.
      const matchingChartSeed = (
        activeUseProductionWarmCache
        && baseTf !== null
        && state.timeframe === baseTf
        && chartCandlesHint
        && chartCandlesHint.length > 0
      )
        ? chartCandlesHint.map((bar) => ({ ...bar }))
        : undefined;

      // If a selection-mode prewarm request is already in-flight for this symbol/base
      // and the chosen cut point is recent, reuse it instead of opening a duplicate fetch.
      if (
        activeUseProductionWarmCache
        && state.symbol
        && baseTf !== null
        && !matchingChartSeed
        && activePrewarm?.promise
      ) {
        const samePrewarm = (
          activePrewarm.symbol === normalizeWarmSymbol(state.symbol)
          && activePrewarm.baseTimeframe === baseTf
        );
        const nowSec = Math.floor(Date.now() / 1000);
        const recentWindowSec = baseTf === 'D1' ? 3 * 365 * 86_400 : 12 * 3600;
        const isRecentCut = nowSec - timeSec <= recentWindowSec;
        if (samePrewarm && isRecentCut && readWarmBaseBars(state.symbol, baseTf).length < 60) {
          set({ status: 'buffering' });
          await activePrewarm.promise;
          if (activeController !== controller || controller.getStatus() === 'idle') return;
        } else if (samePrewarm && !isRecentCut) {
          cancelActivePrewarm();
        }
      }

      try {
        await controller.startAtTime(timeSec, undefined, matchingChartSeed);
      } catch {
        // Error state & notice already emitted by ReplayController.
      }
    },

    selectDateTime: async (timeSec) => {
      const controller = activeController;
      if (!controller) return;
      set({ datePickerOpen: false, resumePromptSession: null, startMode: 'date' });
      try {
        await controller.startAtTime(timeSec);
      } catch {
        // Error state & notice already emitted by ReplayController.
      }
    },

    selectFirstAvailableDay: async () => {
      const controller = activeController;
      if (!controller) return;
      set({ datePickerOpen: false, resumePromptSession: null, startMode: 'first-available' });
      await controller.startAtFirstAvailable();
    },

    selectRandomBar: async () => {
      const controller = activeController;
      if (!controller) return;
      set({ datePickerOpen: false, resumePromptSession: null, startMode: 'random' });
      await controller.startAtRandomBar();
    },

    play: () => {
      activeController?.play();
    },

    pause: () => {
      activeController?.pause();
    },

    togglePlayPause: () => {
      activeController?.togglePlayPause();
    },

    stepForward: async () => {
      if (!activeController) return false;
      return activeController.stepForward();
    },

    stepBack: async () => {
      if (!activeController) return false;
      return activeController.stepBack();
    },

    setSpeed: (speed) => {
      activeController?.setSpeed(speed);
    },

    setUpdateInterval: (interval) => {
      activeController?.setUpdateInterval(interval);
    },

    setAutoSelectInterval: (auto) => {
      activeController?.setAutoSelectInterval(auto);
    },

    switchTimeframe: async (nextTimeframe) => {
      if (!activeController) return false;
      return activeController.switchTimeframe(nextTimeframe);
    },

    handleSymbolChanged: (nextSymbol) => {
      const state = get();
      if (state.status === 'idle') return;
      const currentSym = (state.symbol ?? '').trim().toUpperCase();
      const incomingSym = (nextSymbol ?? '').trim().toUpperCase();
      if (!incomingSym || currentSym === incomingSym) return;

      get().exitReplay({
        saveSession: true,
        showSummary: true,
        exitNotice: {
          kind: 'info',
          message: REPLAY_NOTICE_SYMBOL_CHANGED,
          placement: 'top',
        },
      });
    },

    jumpToRealtime: () => {
      get().exitReplay({ saveSession: true, showSummary: true });
    },

    requestExitReplay: () => {
      const state = get();
      if (state.status === 'idle') return;
      if (state.resumePromptSession) {
        get().exitReplay({ saveSession: false, showSummary: false });
        return;
      }
      if (state.status === 'playing') {
        activeController?.pause();
      }
      set({
        exitConfirmOpen: true,
        datePickerOpen: false,
      });
    },

    cancelExitReplay: () => {
      if (!get().exitConfirmOpen) return;
      set({ exitConfirmOpen: false });
    },

    confirmExitReplay: (saveReplay) => {
      if (!saveReplay) {
        clearReplaySession(activeAccountScopeKey);
      }
      get().exitReplay({ saveSession: saveReplay, showSummary: true });
    },

    exitReplay: (options) => {
      const state = get();
      const panelId = state.activePanelId;
      const shouldSave = options?.saveSession !== false;
      const shouldShowSummary = options?.showSummary !== false;

      // 1. Auto-save replay cursor/settings (never chart style or simulated trades).
      if (
        shouldSave
        && state.symbol
        && state.timeframe
        && state.cursorSec !== null
        && Number.isFinite(state.cursorSec)
      ) {
        saveReplaySession(activeAccountScopeKey, {
          symbol: state.symbol,
          timeframe: state.timeframe,
          cursorSec: state.cursorSec,
          status: 'paused',
          speed: state.speed,
          updateInterval: state.updateInterval,
          autoSelectInterval: state.autoSelectInterval,
        });
      }

      // 2. Capture summary modal if simulated trading activity occurred during this session.
      let summary: ReplaySessionSummary | null = null;
      if (shouldShowSummary && activeBroker) {
        const hasActivity = (
          activeBroker.getClosedTrades().length > 0
          || activeBroker.getPositions().length > 0
        );
        if (hasActivity) {
          const baseSummary = activeBroker.buildSessionSummary();
          summary = state.timeframe
            ? { ...baseSummary, timeframe: state.timeframe }
            : baseSummary;
        }
      }

      // 3. Stop controller, abort in-flight fetches & prewarm, clear buffers, and discard simulated broker.
      cancelActivePrewarm();
      const controllerToDispose = activeController;
      activeController = null;
      controllerToDispose?.dispose();
      activeBroker = null;

      // 4. Unblock live order transport kill-switch for this panel.
      if (panelId) {
        unregisterReplayLiveTradingBlock(panelId);
      }

      const nextNotice = options?.exitNotice ? createNotice(options.exitNotice) : null;

      set((prev) => ({
        activePanelId: null,
        symbol: null,
        timeframe: null,
        status: 'idle',
        startMode: 'bar',
        cursorSec: null,
        speed: 1,
        updateInterval: 'auto',
        autoSelectInterval: true,
        availableIntervals: getSupportedUpdateIntervals([]),
        candles: [],
        latestCandle: null,
        dataRevision: 0,
        lastUpdateIncremental: false,
        notice: nextNotice,
        datePickerOpen: false,
        exitConfirmOpen: false,
        resumePromptSession: null,
        summaryModal: summary ?? (state.status === 'idle' ? prev.summaryModal : null),
        settingsOpen: false,
        toolbarHidden: false,
        canStepBack: false,
        originalSnapshot: null,
        ...createIdleBrokerFields(),
      }));
    },

    setDatePickerOpen: (open) => {
      set({ datePickerOpen: open });
    },

    setSettingsOpen: (open) => {
      set({ settingsOpen: open });
    },

    setToolbarMode: (mode) => {
      persistToolbarMode(mode);
      set({ toolbarMode: mode });
    },

    toggleToolbarMode: () => {
      const next: ReplayToolbarMode = get().toolbarMode === 'floating' ? 'docked' : 'floating';
      persistToolbarMode(next);
      set({ toolbarMode: next });
    },

    setToolbarHidden: (hidden) => {
      set({ toolbarHidden: hidden });
    },

    toggleToolbarHidden: () => {
      set((prev) => ({ toolbarHidden: !prev.toolbarHidden }));
    },

    setSyncAllPanels: (sync) => {
      set({ syncAllPanels: sync });
    },

    toggleSyncAllPanels: () => {
      set((prev) => ({ syncAllPanels: !prev.syncAllPanels }));
    },

    registerChartPanel: (panelId) => {
      if (!panelId) return;
      if (mountedChartPanels.has(panelId)) return;
      mountedChartPanels.add(panelId);
      set({ mountedPanelCount: mountedChartPanels.size });
    },

    unregisterChartPanel: (panelId) => {
      if (!panelId || !mountedChartPanels.delete(panelId)) return;
      set({ mountedPanelCount: mountedChartPanels.size });
    },

    showNotice: (notice) => {
      set({ notice: createNotice(notice) });
    },

    dismissNotice: () => {
      set({ notice: null });
    },

    dismissSummaryModal: () => {
      set({ summaryModal: null });
    },

    loadEarlierReplayHistory: async (beforeSec) => {
      if (!activeController) return [];
      return activeController.loadEarlierHistory(beforeSec);
    },

    simPlaceMarketOrder: (params) => runSimMutation((broker, isPlaying) => broker.placeMarketOrder({
      side: params.side,
      volume: params.volume,
      sl: params.sl,
      tp: params.tp,
      isPlaying,
    })),

    simPlacePendingOrder: (params) => runSimMutation((broker, isPlaying) => broker.placePendingOrder({
      type: params.type,
      volume: params.volume,
      price: params.price,
      sl: params.sl,
      tp: params.tp,
      isPlaying,
    })),

    simModifyPosition: (input, patch) => {
      const positionId = typeof input === 'string' ? input : input.positionId;
      const sl = typeof input === 'string' ? patch?.sl : input.sl;
      const tp = typeof input === 'string' ? patch?.tp : input.tp;
      return runSimMutation((broker, isPlaying) => broker.modifyPosition(positionId, {
        sl,
        tp,
        isPlaying,
      }));
    },

    simClosePosition: (input, volumeOrOptions) => {
      const positionId = typeof input === 'string' ? input : input.positionId;
      const volume = typeof input === 'string'
        ? (typeof volumeOrOptions === 'number' ? volumeOrOptions : volumeOrOptions?.volume)
        : input.volume;
      return runSimMutation((broker, isPlaying) => broker.closePosition(positionId, {
        volume,
        isPlaying,
        reason: 'manual',
      }));
    },

    simCloseAllPositions: () => runSimMutation((broker, isPlaying) => broker.closeAllPositions({
      isPlaying,
      reason: 'manual',
    })),

    simModifyPendingOrder: (input, patch) => {
      const orderId = typeof input === 'string' ? input : input.orderId;
      const price = typeof input === 'string' ? patch?.price : input.price;
      const sl = typeof input === 'string' ? patch?.sl : input.sl;
      const tp = typeof input === 'string' ? patch?.tp : input.tp;
      return runSimMutation((broker, isPlaying) => broker.modifyPendingOrder(orderId, {
        price,
        sl,
        tp,
        isPlaying,
      }));
    },

    simCancelPendingOrder: (input) => {
      const orderId = typeof input === 'string' ? input : input.orderId;
      return runSimMutation((broker, isPlaying) => broker.cancelPendingOrder(orderId, {
        isPlaying,
      }));
    },

    simUpdateOverrides: (overrides) => runSimMutation(
      (broker) => {
        broker.updateOverrides(overrides);
        return broker.getOverrides();
      },
      { allowWhileNotFrozen: true },
    ),

    simResetAccount: (overrides) => runSimMutation(
      (broker) => {
        broker.resetAccount(overrides);
        return broker.getMetrics();
      },
      { allowWhileNotFrozen: true },
    ),
  };
});
