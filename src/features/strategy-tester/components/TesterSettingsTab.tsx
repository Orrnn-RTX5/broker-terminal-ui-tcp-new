import React, { useRef, useState } from 'react';
import {
  Cpu,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import {
  fetchDesktopCacheStats,
  updateDesktopCacheLimitGb,
} from '../services/desktopCacheBridge';
import type {
  TesterExecutionDelayMode,
  TesterExecutionMode,
  TesterMarginMode,
  TesterModelingMode,
  TesterOhlcPolicy,
  TesterTimeframe,
} from '../types';

const TIMEFRAMES: readonly TesterTimeframe[] = [
  'M1',
  'M5',
  'M15',
  'M30',
  'H1',
  'H4',
  'D1',
  'W1',
  'MN1',
];

const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD'] as const;
const LEVERAGES = [1, 10, 20, 30, 50, 100, 200, 500, 1000] as const;

const MODELING_MODES: readonly { value: TesterModelingMode; label: string; hint: string }[] = [
  { value: 'open_prices', label: 'Open Prices Only', hint: 'Fastest coarse bar-open evaluation' },
  { value: 'ohlc_1m', label: '1 Minute OHLC', hint: 'Canonical [O,H,L,C] / [O,L,H,C] Bid-M1 path' },
  { value: 'every_tick_generated', label: 'Every Tick (Generated)', hint: 'Deterministic SplitMix64 Brownian bridge' },
  { value: 'every_tick_real', label: 'Every Tick Based on Real Ticks', hint: 'RTXV4C4 historical Bid/Ask stream' },
];

export interface TesterSettingsTabProps {
  onLoadRx5File?: (bytes: Uint8Array, filename: string) => void;
}

export const TesterSettingsTab: React.FC<TesterSettingsTabProps> = ({ onLoadRx5File }) => {
  const config = useTesterSessionStore((s) => s.config);
  const manifest = useTesterSessionStore((s) => s.manifest);
  const status = useTesterSessionStore((s) => s.status);
  const desktopCacheStats = useTesterSessionStore((s) => s.desktopCacheStats);
  const updateConfig = useTesterSessionStore((s) => s.updateConfig);
  const importRx5ManifestBytes = useTesterSessionStore((s) => s.importRx5ManifestBytes);
  const setDesktopCacheStats = useTesterSessionStore((s) => s.setDesktopCacheStats);
  const appendJournal = useTesterSessionStore((s) => s.appendJournal);

  const rx5FileRef = useRef<HTMLInputElement>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);

  const isRunning = status === 'running' || status === 'downloading';

  const handleRx5Upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setManifestError(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      importRx5ManifestBytes(buf);
      onLoadRx5File?.(buf, file.name);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to parse .rx5 manifest';
      setManifestError(message);
      appendJournal({
        timeMs: Date.now(),
        level: 'error',
        source: 'Manifest',
        message,
      });
    }
  };

  const handleRefreshCacheStats = async () => {
    setCacheBusy(true);
    setCacheError(null);
    try {
      const stats = await fetchDesktopCacheStats(config.desktopCacheUrl, false);
      setDesktopCacheStats(stats);
    } catch (err) {
      setCacheError(err instanceof Error ? err.message : 'Desktop cache unavailable');
    } finally {
      setCacheBusy(false);
    }
  };

  const handleApplyCacheLimit = async () => {
    setCacheBusy(true);
    setCacheError(null);
    try {
      const res = await updateDesktopCacheLimitGb(config.desktopCacheUrl, config.desktopCacheLimitGb);
      setDesktopCacheStats(res.stats);
    } catch (err) {
      setCacheError(err instanceof Error ? err.message : 'Failed to update cache budget');
    } finally {
      setCacheBusy(false);
    }
  };

  const fieldCls =
    'h-7 w-full rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-primary)] px-2 text-[12px] text-[var(--text-primary)] font-sans outline-none focus:border-[var(--color-info)] disabled:opacity-50';
  const labelCls = 'block text-[11px] font-medium text-[var(--text-secondary)] mb-1';
  const cardCls =
    'rounded-[var(--radius-md)] border border-[var(--border-primary)] bg-[var(--bg-tertiary)] p-3 space-y-2.5';

  return (
    <div className="h-full overflow-auto bg-[var(--bg-secondary)] p-3 text-[12px] text-[var(--text-primary)] font-sans">
      <input
        ref={rx5FileRef}
        type="file"
        accept=".rx5"
        aria-label="Load compiled .rx5 package"
        className="hidden"
        onChange={(e) => void handleRx5Upload(e)}
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 max-w-6xl">
        {/* Script & Market Data */}
        <section className={cardCls} aria-label="Script and Market Settings">
          <div className="flex items-center justify-between border-b border-[var(--border-primary)] pb-1.5">
            <span className="text-[11px] uppercase tracking-wider font-semibold text-[var(--text-secondary)]">
              Script &amp; Symbol
            </span>
            <div className="flex items-center gap-1.5">
              {manifest?.gpuCompatible && (
                <span className="badge badge-profit inline-flex items-center gap-1">
                  <Cpu className="h-3 w-3" aria-hidden="true" />
                  GPU Ready
                </span>
              )}
              <button
                type="button"
                disabled={isRunning}
                onClick={() => rx5FileRef.current?.click()}
                className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--border-tertiary)] disabled:opacity-50"
              >
                <FolderOpen className="h-3 w-3" aria-hidden="true" />
                Load .rx5
              </button>
            </div>
          </div>

          {manifestError && (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-[var(--color-loss)] bg-[var(--color-loss-dimmer)] px-2.5 py-1.5 text-[11px] text-[var(--color-loss)]"
            >
              {manifestError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="sm:col-span-2">
              <label htmlFor="tester-script-title" className={labelCls}>
                Expert / Strategy (.rx5)
              </label>
              <input
                id="tester-script-title"
                type="text"
                value={config.scriptTitle}
                disabled={isRunning}
                onChange={(e) => updateConfig({ scriptTitle: e.target.value })}
                className={fieldCls}
              />
            </div>

            <div>
              <label htmlFor="tester-symbol" className={labelCls}>
                Symbol
              </label>
              <input
                id="tester-symbol"
                type="text"
                value={config.symbol}
                disabled={isRunning}
                onChange={(e) => updateConfig({ symbol: e.target.value.toUpperCase() })}
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="tester-timeframe" className={labelCls}>
                Timeframe
              </label>
              <select
                id="tester-timeframe"
                value={config.timeframe}
                disabled={isRunning}
                onChange={(e) => updateConfig({ timeframe: e.target.value as TesterTimeframe })}
                className={fieldCls}
              >
                {TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tester-date-from" className={labelCls}>
                Date From
              </label>
              <input
                id="tester-date-from"
                type="date"
                value={config.dateFrom}
                disabled={isRunning}
                onChange={(e) => updateConfig({ dateFrom: e.target.value })}
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="tester-date-to" className={labelCls}>
                Date To
              </label>
              <input
                id="tester-date-to"
                type="date"
                value={config.dateTo}
                disabled={isRunning}
                onChange={(e) => updateConfig({ dateTo: e.target.value })}
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="tester-modeling-mode" className={labelCls}>
                Tick Modeling Mode
              </label>
              <select
                id="tester-modeling-mode"
                value={config.modelingMode}
                disabled={isRunning}
                onChange={(e) => updateConfig({ modelingMode: e.target.value as TesterModelingMode })}
                className={fieldCls}
              >
                {MODELING_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-[var(--text-tertiary)]">
                {MODELING_MODES.find((m) => m.value === config.modelingMode)?.hint}
              </p>
            </div>
          </div>
        </section>

        {/* Deposit, Execution & Ambiguity Policy */}
        <section className={cardCls} aria-label="Account and Execution Settings">
          <div className="flex items-center justify-between border-b border-[var(--border-primary)] pb-1.5">
            <span className="text-[11px] uppercase tracking-wider font-semibold text-[var(--text-secondary)]">
              Account &amp; Execution Realism
            </span>
            <span className="text-[11px] text-[var(--text-tertiary)] font-mono">
              10^18 Fixed-Point Parity
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label htmlFor="tester-deposit" className={labelCls}>
                Initial Deposit
              </label>
              <input
                id="tester-deposit"
                type="number"
                min={1}
                step={100}
                value={config.initialDeposit}
                disabled={isRunning}
                onChange={(e) =>
                  updateConfig({ initialDeposit: Math.max(1, Number(e.target.value) || 0) })
                }
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="tester-currency" className={labelCls}>
                Currency
              </label>
              <select
                id="tester-currency"
                value={config.depositCurrency}
                disabled={isRunning}
                onChange={(e) => updateConfig({ depositCurrency: e.target.value })}
                className={fieldCls}
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tester-leverage" className={labelCls}>
                Leverage
              </label>
              <select
                id="tester-leverage"
                value={config.leverage}
                disabled={isRunning}
                onChange={(e) => updateConfig({ leverage: Number(e.target.value) || 100 })}
                className={`${fieldCls} font-mono`}
              >
                {LEVERAGES.map((lev) => (
                  <option key={lev} value={lev}>
                    1:{lev}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tester-margin-mode" className={labelCls}>
                Margin Accounting
              </label>
              <select
                id="tester-margin-mode"
                value={config.marginMode}
                disabled={isRunning}
                onChange={(e) => updateConfig({ marginMode: e.target.value as TesterMarginMode })}
                className={fieldCls}
              >
                <option value="hedging">Hedging</option>
                <option value="netting">Netting</option>
              </select>
            </div>

            <div>
              <label htmlFor="tester-execution-mode" className={labelCls}>
                Execution Mode
              </label>
              <select
                id="tester-execution-mode"
                value={config.executionMode}
                disabled={isRunning}
                onChange={(e) => updateConfig({ executionMode: e.target.value as TesterExecutionMode })}
                className={fieldCls}
              >
                <option value="market">Market Execution</option>
                <option value="instant_requote">Instant (Requote 10004)</option>
              </select>
            </div>

            <div>
              <label htmlFor="tester-spread-mode" className={labelCls}>
                Spread (Points)
              </label>
              <input
                id="tester-spread-mode"
                type="text"
                value={config.spreadPoints === 'current' ? 'current' : String(config.spreadPoints)}
                disabled={isRunning}
                placeholder="current or integer"
                onChange={(e) => {
                  const raw = e.target.value.trim().toLowerCase();
                  if (!raw || raw === 'current') {
                    updateConfig({ spreadPoints: 'current' });
                  } else {
                    const n = Number(raw);
                    if (Number.isFinite(n) && n >= 0) updateConfig({ spreadPoints: Math.trunc(n) });
                  }
                }}
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="tester-delay-mode" className={labelCls}>
                Execution Delay
              </label>
              <select
                id="tester-delay-mode"
                value={config.delayMode}
                disabled={isRunning}
                onChange={(e) => updateConfig({ delayMode: e.target.value as TesterExecutionDelayMode })}
                className={fieldCls}
              >
                <option value="zero">Zero Latency (0 ms)</option>
                <option value="fixed">Fixed Delay (ms)</option>
                <option value="random">Random Delay (ms)</option>
              </select>
            </div>

            {config.delayMode === 'fixed' && (
              <div>
                <label htmlFor="tester-fixed-delay" className={labelCls}>
                  Fixed Delay (ms)
                </label>
                <input
                  id="tester-fixed-delay"
                  type="number"
                  min={0}
                  max={60000}
                  value={config.fixedDelayMs}
                  disabled={isRunning}
                  onChange={(e) =>
                    updateConfig({ fixedDelayMs: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })
                  }
                  className={`${fieldCls} font-mono`}
                />
              </div>
            )}

            {config.delayMode === 'random' && (
              <div>
                <label htmlFor="tester-random-delay" className={labelCls}>
                  Max Random Delay (ms)
                </label>
                <input
                  id="tester-random-delay"
                  type="number"
                  min={1}
                  max={60000}
                  value={config.maxRandomDelayMs}
                  disabled={isRunning}
                  onChange={(e) =>
                    updateConfig({ maxRandomDelayMs: Math.max(1, Math.trunc(Number(e.target.value) || 50)) })
                  }
                  className={`${fieldCls} font-mono`}
                />
              </div>
            )}

            <div className={config.delayMode === 'zero' ? 'sm:col-span-2' : ''}>
              <label htmlFor="tester-ohlc-policy" className={labelCls}>
                Intra-Bar SL/TP Ambiguity
              </label>
              <select
                id="tester-ohlc-policy"
                value={config.ohlcPolicy}
                disabled={isRunning}
                onChange={(e) => updateConfig({ ohlcPolicy: e.target.value as TesterOhlcPolicy })}
                className={fieldCls}
              >
                <option value="worst_case_sl_wins">Worst-Case Conservative (SL Wins)</option>
                <option value="best_case_tp_wins">Optimistic (TP Wins)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-primary)]">
            <label className="inline-flex items-center gap-2 cursor-pointer select-none text-[12px] text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={config.visualMode}
                disabled={isRunning}
                onChange={(e) => updateConfig({ visualMode: e.target.checked })}
                className="h-3.5 w-3.5 accent-[var(--color-info)]"
              />
              <span>Visual Mode (60 FPS Isolated Replay)</span>
            </label>

            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
              <ShieldAlert className="h-3.5 w-3.5 text-[var(--color-warning)]" aria-hidden="true" />
              Isolated session — never mutates live positions or balance
            </span>
          </div>
        </section>

        {/* Desktop clientcore Local Disk Cache Bridge */}
        <section className={`${cardCls} lg:col-span-2`} aria-label="Desktop Disk Cache Bridge">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-primary)] pb-1.5">
            <div className="flex items-center gap-2">
              <HardDrive className="h-3.5 w-3.5 text-[var(--color-info)]" aria-hidden="true" />
              <span className="text-[11px] uppercase tracking-wider font-semibold text-[var(--text-secondary)]">
                Desktop Local Disk Cache (`clientcore` 127.0.0.1)
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={cacheBusy}
                onClick={() => void handleRefreshCacheStats()}
                className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--border-tertiary)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${cacheBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh Stats
              </button>
              <button
                type="button"
                disabled={cacheBusy || !config.useDesktopCache}
                onClick={() => void handleApplyCacheLimit()}
                className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] text-[var(--text-primary)] hover:border-[var(--border-tertiary)] disabled:opacity-50"
              >
                Apply Budget
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
            <label className="inline-flex items-center gap-2 h-7 cursor-pointer select-none text-[12px]">
              <input
                type="checkbox"
                checked={config.useDesktopCache}
                disabled={isRunning}
                onChange={(e) => updateConfig({ useDesktopCache: e.target.checked })}
                className="h-3.5 w-3.5 accent-[var(--color-info)]"
              />
              <span>Use Loopback Disk Cache</span>
            </label>

            <div className="sm:col-span-2">
              <label htmlFor="tester-cache-url" className={labelCls}>
                Loopback Cache Endpoint
              </label>
              <input
                id="tester-cache-url"
                type="text"
                value={config.desktopCacheUrl}
                disabled={!config.useDesktopCache || isRunning}
                onChange={(e) => updateConfig({ desktopCacheUrl: e.target.value })}
                className={`${fieldCls} font-mono`}
              />
            </div>

            <div>
              <label htmlFor="tester-cache-limit" className={labelCls}>
                LRU Limit (20–50 GB)
              </label>
              <input
                id="tester-cache-limit"
                type="number"
                min={20}
                max={50}
                value={config.desktopCacheLimitGb}
                disabled={!config.useDesktopCache || isRunning}
                onChange={(e) =>
                  updateConfig({ desktopCacheLimitGb: Number(e.target.value) || 20 })
                }
                className={`${fieldCls} font-mono`}
              />
            </div>
          </div>

          {cacheError && (
            <div className="text-[11px] text-[var(--text-tertiary)]">
              Loopback cache offline ({cacheError}); web OPFS / IndexedDB fallback remains active.
            </div>
          )}

          {desktopCacheStats && (
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-secondary)] font-mono">
              <span>Dir: {desktopCacheStats.dir}</span>
              <span>
                Used: {(desktopCacheStats.used_bytes / (1024 * 1024 * 1024)).toFixed(2)} /{' '}
                {(desktopCacheStats.max_bytes / (1024 * 1024 * 1024)).toFixed(0)} GiB
              </span>
              <span>Chunks: {desktopCacheStats.entry_count}</span>
              <span>Hits/Misses: {desktopCacheStats.hits}/{desktopCacheStats.misses}</span>
              <span>Evictions: {desktopCacheStats.evictions}</span>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
