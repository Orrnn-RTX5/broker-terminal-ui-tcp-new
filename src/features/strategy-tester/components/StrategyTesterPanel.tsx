import React from 'react';
import {
  Activity,
  BarChart3,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  ListOrdered,
  Play,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Square,
  Terminal,
  TrendingUp,
} from 'lucide-react';
import { useTesterSessionStore } from '../../../store/useTesterSessionStore';
import {
  exportReportToCsv,
  exportReportToHtml,
  exportReportToJson,
} from '../services/reportExporter';
import type { TesterConfig, TesterSubTabId } from '../types';
import { TesterEquityChart } from './TesterEquityChart';
import { TesterInputsTab } from './TesterInputsTab';
import { TesterJournalTab } from './TesterJournalTab';
import { TesterOverviewTab } from './TesterOverviewTab';
import { TesterSettingsTab } from './TesterSettingsTab';
import { TesterTradesTable } from './TesterTradesTable';

export interface StrategyTesterPanelProps {
  /** Optional external runner hook invoked when user clicks Start. */
  onStartRun?: (config: TesterConfig) => void | Promise<void>;
  /** Optional external cancellation hook invoked when user clicks Stop. */
  onStopRun?: () => void;
  /** Optional `.rx5` file hook forwarded from Settings/Inputs. */
  onLoadRx5File?: (bytes: Uint8Array, filename: string) => void;
  /** Optional file download override for tests or Desktop `.exe` saves. */
  onExportFile?: (content: string, filename: string, mimeType: string) => void;
  /** Optional pluggable Optimization UI slot provided by STEP-18. */
  optimizationSlot?: React.ReactNode;
}

const BASE_TABS: readonly {
  id: TesterSubTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'inputs', label: 'Inputs', icon: SlidersHorizontal },
  { id: 'overview', label: 'Overview', icon: BarChart3 },
  { id: 'graph', label: 'Graph', icon: TrendingUp },
  { id: 'trades', label: 'Deals & Orders', icon: ListOrdered },
  { id: 'journal', label: 'Journal', icon: Terminal },
];

export const StrategyTesterPanel: React.FC<StrategyTesterPanelProps> = ({
  onStartRun,
  onStopRun,
  onLoadRx5File,
  onExportFile,
  optimizationSlot,
}) => {
  const status = useTesterSessionStore((s) => s.status);
  const activeTab = useTesterSessionStore((s) => s.activeTab);
  const config = useTesterSessionStore((s) => s.config);
  const inputs = useTesterSessionStore((s) => s.inputs);
  const report = useTesterSessionStore((s) => s.report);
  const equityCurve = useTesterSessionStore((s) => s.equityCurve);
  const deals = useTesterSessionStore((s) => s.deals);
  const orders = useTesterSessionStore((s) => s.orders);
  const progress = useTesterSessionStore((s) => s.progress);
  const errorMessage = useTesterSessionStore((s) => s.errorMessage);
  const setActiveTab = useTesterSessionStore((s) => s.setActiveTab);
  const setStatus = useTesterSessionStore((s) => s.setStatus);
  const setProgress = useTesterSessionStore((s) => s.setProgress);
  const appendJournal = useTesterSessionStore((s) => s.appendJournal);
  const resetSession = useTesterSessionStore((s) => s.resetSession);

  const isRunning = status === 'running' || status === 'downloading';

  const tabs = optimizationSlot
    ? [...BASE_TABS, { id: 'optimization' as const, label: 'Optimization', icon: Activity }]
    : BASE_TABS;

  const triggerDownload = (content: string, filename: string, mimeType: string) => {
    if (onExportFile) {
      onExportFile(content, filename, mimeType);
      return;
    }
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const handleStart = () => {
    setStatus('running');
    setProgress({ pct: 0, phaseLabel: 'Starting isolated backtest…' });
    appendJournal({
      timeMs: Date.now(),
      level: 'info',
      source: 'Tester',
      message: `Started ${config.scriptTitle} on ${config.symbol} ${config.timeframe} (${config.modelingMode})`,
    });
    void onStartRun?.(config);
  };

  const handleStop = () => {
    onStopRun?.();
    setStatus('cancelled');
    setProgress({ phaseLabel: 'Cancelled' });
    appendJournal({
      timeMs: Date.now(),
      level: 'warn',
      source: 'Tester',
      message: 'Backtest cancelled by user',
    });
  };

  const safePrefix = (config.scriptTitle || 'strategy-report')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-');

  const statusBadgeClass =
    status === 'completed'
      ? 'badge badge-profit'
      : status === 'error'
        ? 'badge badge-loss'
        : 'badge badge-neutral';

  return (
    <div className="rtx-strategy-tester h-full flex flex-col bg-[var(--bg-secondary)] text-[var(--text-primary)] font-sans overflow-hidden">
      {/* Top Action & Progress Strip */}
      <header className="shrink-0 flex flex-wrap items-center gap-2 border-b border-[var(--border-primary)] bg-[var(--bg-tertiary)] px-3 py-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[12px] font-semibold truncate">{config.scriptTitle}</span>
          <span className="text-[11px] font-mono text-[var(--text-secondary)]">
            {config.symbol} · {config.timeframe}
          </span>
          <span className={statusBadgeClass} data-testid="tester-status-badge">
            {status}
          </span>
        </div>

        {/* Progress Bar */}
        <div className="flex items-center gap-2 flex-1 min-w-[140px] max-w-[260px]">
          <div className="progress-bar flex-1" role="progressbar" aria-valuenow={Math.round(progress.pct)} aria-valuemin={0} aria-valuemax={100}>
            <div
              className={`progress-bar-fill ${status === 'error' ? 'danger' : status === 'completed' ? 'success' : ''}`}
              style={{ width: `${Math.min(100, Math.max(0, progress.pct))}%` }}
            />
          </div>
          <span className="text-[11px] font-mono text-[var(--text-secondary)] w-10 text-right">
            {Math.round(progress.pct)}%
          </span>
        </div>

        {/* Controls & Export Actions */}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {!isRunning ? (
            <button
              type="button"
              onClick={handleStart}
              className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-profit)] bg-[var(--color-profit-dim)] px-2.5 text-[12px] font-medium text-[var(--color-profit)] hover:opacity-90"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Start
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--color-loss)] bg-[var(--color-loss-dim)] px-2.5 text-[12px] font-medium text-[var(--color-loss)] hover:opacity-90"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              Stop
            </button>
          )}

          <button
            type="button"
            disabled={isRunning}
            onClick={resetSession}
            title="Reset backtest results"
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset
          </button>

          <button
            type="button"
            disabled={!report}
            onClick={() =>
              report &&
              triggerDownload(
                exportReportToHtml(report, equityCurve, deals),
                `${safePrefix}.html`,
                'text/html;charset=utf-8',
              )
            }
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] text-[var(--text-primary)] disabled:opacity-40"
          >
            <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
            HTML
          </button>

          <button
            type="button"
            disabled={!report}
            onClick={() =>
              report &&
              triggerDownload(
                exportReportToCsv(report, deals),
                `${safePrefix}.csv`,
                'text/csv;charset=utf-8',
              )
            }
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] text-[var(--text-primary)] disabled:opacity-40"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
            CSV
          </button>

          <button
            type="button"
            disabled={!report}
            onClick={() =>
              report &&
              triggerDownload(
                exportReportToJson({ config, inputs, report, equityCurve, deals, orders }),
                `${safePrefix}.json`,
                'application/json;charset=utf-8',
              )
            }
            className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-secondary)] bg-[var(--bg-quaternary)] px-2 text-[11px] text-[var(--text-primary)] disabled:opacity-40"
          >
            <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
            JSON
          </button>
        </div>
      </header>

      {errorMessage && (
        <div
          role="alert"
          className="shrink-0 border-b border-[var(--color-loss)] bg-[var(--color-loss-dimmer)] px-3 py-1 text-[11px] text-[var(--color-loss)]"
        >
          {errorMessage}
        </div>
      )}

      {/* Sub-tab Strip */}
      <nav
        className="rtx-trade-view-bar shrink-0 flex items-center px-1"
        role="tablist"
        aria-label="Strategy Tester sections"
      >
        {tabs.map((tab) => {
          const TabIcon = tab.icon;
          const isSelected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setActiveTab(tab.id)}
              className="rtx-trade-subtab-btn gap-1.5"
            >
              <TabIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Active Sub-Tab Body */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {activeTab === 'settings' && <TesterSettingsTab onLoadRx5File={onLoadRx5File} />}
        {activeTab === 'inputs' && <TesterInputsTab />}
        {activeTab === 'overview' && <TesterOverviewTab />}
        {activeTab === 'graph' && <TesterEquityChart />}
        {activeTab === 'trades' && <TesterTradesTable />}
        {activeTab === 'journal' && <TesterJournalTab />}
        {activeTab === 'optimization' && optimizationSlot}
      </main>
    </div>
  );
};
