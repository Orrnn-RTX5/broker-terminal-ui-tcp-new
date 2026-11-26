/**
 * Isolated Strategy Tester Zustand Store (STEP-15).
 *
 * Architectural invariant: NEVER imports or mutates the live trading app store
 * (positions, balance, equity, orders, or chart drawings stay 100% untouched).
 */

import { create } from 'zustand';
import {
  applySetToInputs,
  createDefaultInputEntry,
  parseRx5Manifest,
  parseSetFile,
  serializeSetFile,
  type ApplySetResult,
} from '../features/strategy-tester/services/setFileCodec';
import type {
  OptimizationProgress,
} from '../features/strategy-tester/optimization/OptimizationPanel';
import type {
  OptimizationPassResult,
} from '../features/strategy-tester/optimization/OptResultsTable';
import type {
  TesterReplayFrame,
} from '../features/strategy-tester/services/strategyTesterRunner';
import type {
  DesktopCacheStats,
  TesterConfig,
  TesterDealRecord,
  TesterEquityPoint,
  TesterInputEntry,
  TesterInputValue,
  TesterJournalEntry,
  TesterOrderRecord,
  TesterProgress,
  TesterReport,
  TesterRunStatus,
  TesterScriptManifest,
  TesterSubTabId,
} from '../features/strategy-tester/types';

export const TESTER_JOURNAL_MAX_ENTRIES = 50_000;

export function createDefaultTesterConfig(): TesterConfig {
  const today = new Date();
  const oneMonthAgo = new Date(today);
  oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);
  const fmt = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  return {
    scriptId: '',
    scriptTitle: 'No Script Selected',
    rx5Sha256: '',
    symbol: 'EURUSD',
    timeframe: 'M15',
    modelingMode: 'ohlc_1m',
    dateFrom: fmt(oneMonthAgo),
    dateTo: fmt(today),
    initialDeposit: 10_000,
    depositCurrency: 'USD',
    leverage: 100,
    marginMode: 'hedging',
    executionMode: 'market',
    delayMode: 'zero',
    fixedDelayMs: 0,
    maxRandomDelayMs: 50,
    ohlcPolicy: 'worst_case_sl_wins',
    spreadPoints: 'current',
    visualMode: false,
    useDesktopCache: true,
    desktopCacheUrl: 'http://127.0.0.1:18080',
    desktopCacheLimitGb: 20,
  };
}

export function createInitialTesterProgress(): TesterProgress {
  return {
    completedBars: 0,
    totalBars: 0,
    pct: 0,
    ticksProcessed: 0,
    elapsedMs: 0,
    etaMs: null,
    phaseLabel: 'Idle',
  };
}

export interface TesterSessionResultsPayload {
  readonly report: TesterReport;
  readonly equityCurve: readonly TesterEquityPoint[];
  readonly deals: readonly TesterDealRecord[];
  readonly orders: readonly TesterOrderRecord[];
  readonly replayFrames?: readonly TesterReplayFrame[];
}

export interface TesterSessionState {
  readonly status: TesterRunStatus;
  readonly activeTab: TesterSubTabId;
  readonly config: TesterConfig;
  readonly manifest: TesterScriptManifest | null;
  readonly rx5Bytes: Uint8Array | null;
  readonly inputs: Record<string, TesterInputEntry>;
  readonly report: TesterReport | null;
  readonly equityCurve: TesterEquityPoint[];
  readonly deals: TesterDealRecord[];
  readonly orders: TesterOrderRecord[];
  readonly replayFrames: TesterReplayFrame[];
  readonly optimizationProgress: OptimizationProgress | null;
  readonly optimizationResults: OptimizationPassResult[];
  readonly journal: TesterJournalEntry[];
  readonly visualModeActive: boolean;
  readonly progress: TesterProgress;
  readonly desktopCacheStats: DesktopCacheStats | null;
  readonly errorMessage: string | null;
  readonly journalSeq: number;
}

export interface TesterSessionActions {
  setActiveTab: (tab: TesterSubTabId) => void;
  updateConfig: (patch: Partial<TesterConfig>) => void;
  loadManifest: (manifest: TesterScriptManifest) => void;
  setRx5Bytes: (bytes: Uint8Array | null) => void;
  importRx5ManifestBytes: (bytes: Uint8Array) => TesterScriptManifest;
  setInputValue: (id: string, value: TesterInputValue) => void;
  updateInputRange: (
    id: string,
    patch: Partial<Pick<TesterInputEntry, 'start' | 'step' | 'stop' | 'optimize'>>,
  ) => void;
  resetInputsToDefaults: () => void;
  importSetText: (rawText: string) => ApplySetResult;
  exportSetText: () => string;
  setStatus: (status: TesterRunStatus, errorMessage?: string | null) => void;
  setProgress: (patch: Partial<TesterProgress>) => void;
  setVisualModeActive: (active: boolean) => void;
  setReplayFrames: (frames: readonly TesterReplayFrame[]) => void;
  setOptimizationProgress: (progress: OptimizationProgress | null) => void;
  setOptimizationResults: (results: readonly OptimizationPassResult[]) => void;
  setResults: (payload: TesterSessionResultsPayload) => void;
  appendJournal: (entry: Omit<TesterJournalEntry, 'id' | 'seq'> & { id?: string }) => void;
  clearJournal: () => void;
  setDesktopCacheStats: (stats: DesktopCacheStats | null) => void;
  resetSession: () => void;
}

export type TesterSessionStore = TesterSessionState & TesterSessionActions;

function buildInputsFromManifest(manifest: TesterScriptManifest): Record<string, TesterInputEntry> {
  const map: Record<string, TesterInputEntry> = {};
  for (const def of manifest.inputs) {
    map[def.id] = createDefaultInputEntry(def);
  }
  return map;
}

export const useTesterSessionStore = create<TesterSessionStore>()((set, get) => ({
  status: 'idle',
  activeTab: 'settings',
  config: createDefaultTesterConfig(),
  manifest: null,
  rx5Bytes: null,
  inputs: {},
  report: null,
  equityCurve: [],
  deals: [],
  orders: [],
  replayFrames: [],
  optimizationProgress: null,
  optimizationResults: [],
  journal: [],
  visualModeActive: false,
  progress: createInitialTesterProgress(),
  desktopCacheStats: null,
  errorMessage: null,
  journalSeq: 0,

  setActiveTab: (activeTab) => set({ activeTab }),

  updateConfig: (patch) =>
    set((state) => {
      const nextDesktopLimit =
        patch.desktopCacheLimitGb !== undefined
          ? Math.max(20, Math.min(50, Math.trunc(patch.desktopCacheLimitGb)))
          : state.config.desktopCacheLimitGb;
      return {
        config: {
          ...state.config,
          ...patch,
          desktopCacheLimitGb: nextDesktopLimit,
        },
      };
    }),

  loadManifest: (manifest) =>
    set((state) => ({
      manifest,
      inputs: buildInputsFromManifest(manifest),
      config: {
        ...state.config,
        scriptId: manifest.id,
        scriptTitle: manifest.title,
      },
      errorMessage: null,
    })),

  setRx5Bytes: (rx5Bytes) => set({ rx5Bytes }),

  importRx5ManifestBytes: (bytes) => {
    const manifest = parseRx5Manifest(bytes);
    set({ rx5Bytes: bytes });
    get().loadManifest(manifest);
    get().appendJournal({
      timeMs: Date.now(),
      level: 'info',
      source: 'Manifest',
      message: `Loaded .rx5 manifest "${manifest.title}" v${manifest.version} (${manifest.inputs.length} inputs)`,
    });
    return manifest;
  },

  setInputValue: (id, value) =>
    set((state) => {
      const existing = state.inputs[id];
      if (!existing) return state;
      return {
        inputs: {
          ...state.inputs,
          [id]: { ...existing, value },
        },
      };
    }),

  updateInputRange: (id, patch) =>
    set((state) => {
      const existing = state.inputs[id];
      if (!existing) return state;
      return {
        inputs: {
          ...state.inputs,
          [id]: {
            ...existing,
            ...patch,
            optimize: existing.def.optimizable
              ? Boolean(patch.optimize ?? existing.optimize)
              : false,
          },
        },
      };
    }),

  resetInputsToDefaults: () =>
    set((state) => {
      if (!state.manifest) {
        const reset: Record<string, TesterInputEntry> = {};
        for (const [key, entry] of Object.entries(state.inputs)) {
          reset[key] = createDefaultInputEntry(entry.def);
        }
        return { inputs: reset };
      }
      return { inputs: buildInputsFromManifest(state.manifest) };
    }),

  importSetText: (rawText) => {
    const parsed = parseSetFile(rawText);
    const result = applySetToInputs(get().inputs, parsed);
    set({ inputs: result.nextInputs });
    get().appendJournal({
      timeMs: Date.now(),
      level: result.warnings.length > 0 ? 'warn' : 'info',
      source: 'Inputs',
      message: `Imported .set parameters (${result.appliedCount} applied${result.unknownKeys.length > 0 ? `, ${result.unknownKeys.length} ignored` : ''})`,
    });
    return result;
  },

  exportSetText: () => {
    const state = get();
    return serializeSetFile(state.inputs, {
      scriptTitle: state.config.scriptTitle,
      symbol: state.config.symbol,
      timeframe: state.config.timeframe,
    });
  },

  setStatus: (status, errorMessage = null) =>
    set((state) => ({
      status,
      errorMessage: errorMessage ?? null,
      visualModeActive:
        status === 'running' || status === 'downloading' || status === 'paused'
          ? state.config.visualMode
          : false,
    })),

  setProgress: (patch) =>
    set((state) => {
      const totalBars = patch.totalBars ?? state.progress.totalBars;
      const completedBars = patch.completedBars ?? state.progress.completedBars;
      const computedPct =
        patch.pct !== undefined
          ? patch.pct
          : totalBars > 0
            ? Math.min(100, Math.max(0, (completedBars / totalBars) * 100))
            : state.progress.pct;
      return {
        progress: {
          ...state.progress,
          ...patch,
          pct: computedPct,
        },
      };
    }),

  setVisualModeActive: (visualModeActive) => set({ visualModeActive }),

  setReplayFrames: (frames) => set({ replayFrames: [...frames] }),

  setOptimizationProgress: (optimizationProgress) => set({ optimizationProgress }),

  setOptimizationResults: (results) => set({ optimizationResults: [...results] }),

  setResults: ({ report, equityCurve, deals, orders, replayFrames }) =>
    set((state) => ({
      report,
      equityCurve: [...equityCurve],
      deals: [...deals],
      orders: [...orders],
      replayFrames: replayFrames ? [...replayFrames] : state.replayFrames,
      status: 'completed',
      visualModeActive: false,
      errorMessage: null,
    })),

  appendJournal: (entry) =>
    set((state) => {
      const nextSeq = state.journalSeq + 1;
      const item: TesterJournalEntry = {
        id: entry.id ?? `tester-log-${nextSeq}`,
        seq: nextSeq,
        timeMs: entry.timeMs,
        level: entry.level,
        source: entry.source,
        message: entry.message,
      };
      const combined =
        state.journal.length >= TESTER_JOURNAL_MAX_ENTRIES
          ? [...state.journal.slice(state.journal.length - TESTER_JOURNAL_MAX_ENTRIES + 1), item]
          : [...state.journal, item];
      return {
        journal: combined,
        journalSeq: nextSeq,
      };
    }),

  clearJournal: () => set({ journal: [] }),

  setDesktopCacheStats: (desktopCacheStats) => set({ desktopCacheStats }),

  resetSession: () =>
    set({
      status: 'idle',
      report: null,
      equityCurve: [],
      deals: [],
      orders: [],
      replayFrames: [],
      optimizationProgress: null,
      optimizationResults: [],
      journal: [],
      journalSeq: 0,
      visualModeActive: false,
      progress: createInitialTesterProgress(),
      errorMessage: null,
    }),
}));
