import React, { useEffect, useId } from 'react';
import { Activity, Award, ShieldAlert, TrendingDown, TrendingUp, X } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import type { ReplaySessionSummary } from '../types';

export interface ReplaySessionSummaryModalProps {
  summary: ReplaySessionSummary | null;
  onClose: () => void;
}

const formatSignedCurrency = (amount: number, currency: string, digits: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = formatAccountAmount(Math.abs(safe), digits);
  const sign = safe > 0 ? '+' : safe < 0 ? '-' : '';
  return `${sign}${formatted} ${currency}`;
};

const formatUnsignedCurrency = (amount: number, currency: string, digits: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${formatAccountAmount(safe, digits)} ${currency}`;
};

export const ReplaySessionSummaryModal: React.FC<ReplaySessionSummaryModalProps> = ({
  summary,
  onClose,
}) => {
  const tr = useUiTranslation();
  const titleId = useId();

  useEffect(() => {
    if (!summary) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [summary, onClose]);

  if (!summary) return null;

  const currency = summary.currency || 'USD';
  const currencyDigits = resolveAccountCurrencyDigits({ currency });
  const netPositive = summary.netPnL >= 0;
  const pnlColor = netPositive ? 'var(--color-profit)' : 'var(--color-loss)';
  const ddColor = summary.maxDrawdown > 0 ? 'var(--color-loss)' : 'var(--text-secondary)';
  const balanceChanged = Math.abs(summary.finalEquity - summary.finalBalance) > 0.005;

  return (
    <div
      data-testid="bar-replay-summary-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 flex items-center justify-center p-4"
      style={{
        zIndex: 'var(--z-modal, 1050)',
        backgroundColor: 'rgba(0, 0, 0, 0.56)',
        backdropFilter: 'blur(2px)',
      }}
      onClick={onClose}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        className="w-full max-w-[540px] rounded-md overflow-hidden flex flex-col"
        style={{
          backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
          border: '1px solid var(--ctx-border, var(--border-secondary))',
          color: 'var(--ctx-text, var(--text-primary))',
          boxShadow: 'var(--shadow-xl)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderBottom: '1px solid var(--border-primary)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <Award
              className="w-4 h-4 shrink-0"
              style={{ color: 'var(--drawing-tool-accent)' }}
              aria-hidden="true"
            />
            <h2
              id={titleId}
              className="text-sm font-semibold tracking-tight truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {tr('Simulated Replay Results')}
            </h2>
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0"
              style={{
                backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.18))',
                color: 'var(--color-warning, #c9963a)',
                border: '1px solid var(--color-warning, #c9963a)',
              }}
            >
              {tr('SIMULATED — NOT PERSISTED')}
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={tr('Close')}
            title={tr('Close')}
            className="p-1 rounded transition-opacity hover:opacity-80 cursor-pointer shrink-0"
            style={{
              color: 'var(--text-secondary)',
              backgroundColor: 'transparent',
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 flex flex-col gap-3">
          {/* Symbol + Balance Progression Strip */}
          <div
            className="rounded px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
            style={{
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-primary)',
            }}
          >
            <div className="flex items-center gap-2">
              <span
                className="text-[11px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {tr('Symbol')}
              </span>
              <span
                className="text-xs font-bold font-mono px-1.5 py-0.5 rounded"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-primary)',
                }}
              >
                {summary.symbol}
              </span>
            </div>

            <div className="flex items-center gap-2 text-xs tabular-nums flex-wrap">
              <span style={{ color: 'var(--text-secondary)' }}>
                {tr('Starting → Ending Balance')}:
              </span>
              <span className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
                {formatUnsignedCurrency(summary.initialBalance, currency, currencyDigits)}
              </span>
              <span style={{ color: 'var(--text-tertiary)' }} aria-hidden="true">→</span>
              <span className="font-mono font-bold" style={{ color: pnlColor }}>
                {formatUnsignedCurrency(summary.finalBalance, currency, currencyDigits)}
              </span>
              {balanceChanged && (
                <span
                  className="text-[11px] font-mono"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  ({tr('Equity')}: {formatUnsignedCurrency(summary.finalEquity, currency, currencyDigits)})
                </span>
              )}
            </div>
          </div>

          {/* 4 Primary Stat Cards */}
          <div className="grid grid-cols-2 gap-2.5">
            {/* Total Trades */}
            <div
              className="rounded p-3 flex flex-col gap-1"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-primary)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {tr('Total Trades')}
                </span>
                <Activity className="w-3.5 h-3.5" style={{ color: 'var(--text-tertiary)' }} aria-hidden="true" />
              </div>
              <div className="text-lg font-bold font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                {summary.totalTrades}
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                {tr('{{wins}} wins · {{losses}} losses', {
                  wins: summary.winningTrades,
                  losses: summary.losingTrades,
                })}
              </div>
            </div>

            {/* Win Rate */}
            <div
              className="rounded p-3 flex flex-col gap-1"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-primary)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {tr('Win Rate')}
                </span>
                <Award className="w-3.5 h-3.5" style={{ color: 'var(--drawing-tool-accent)' }} aria-hidden="true" />
              </div>
              <div className="text-lg font-bold font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                {summary.winRatePercent.toFixed(1)}%
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                {summary.totalTrades > 0
                  ? `${summary.winningTrades} / ${summary.totalTrades}`
                  : tr('No closed trades')}
              </div>
            </div>

            {/* Net P&L */}
            <div
              className="rounded p-3 flex flex-col gap-1"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-primary)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {tr('Net P&L')}
                </span>
                {netPositive ? (
                  <TrendingUp className="w-3.5 h-3.5" style={{ color: 'var(--color-profit)' }} aria-hidden="true" />
                ) : (
                  <TrendingDown className="w-3.5 h-3.5" style={{ color: 'var(--color-loss)' }} aria-hidden="true" />
                )}
              </div>
              <div
                className="text-lg font-bold font-mono tabular-nums"
                style={{ color: pnlColor }}
              >
                {formatSignedCurrency(summary.netPnL, currency, currencyDigits)}
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                {summary.initialBalance > 0
                  ? `${netPositive ? '+' : ''}${((summary.netPnL / summary.initialBalance) * 100).toFixed(2)}% ${tr('return')}`
                  : tr('Virtual funds')}
              </div>
            </div>

            {/* Max Drawdown */}
            <div
              className="rounded p-3 flex flex-col gap-1"
              style={{
                backgroundColor: 'var(--bg-primary)',
                border: '1px solid var(--border-primary)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {tr('Max Drawdown')}
                </span>
                <TrendingDown className="w-3.5 h-3.5" style={{ color: ddColor }} aria-hidden="true" />
              </div>
              <div className="text-lg font-bold font-mono tabular-nums" style={{ color: ddColor }}>
                {summary.maxDrawdown > 0 ? '-' : ''}
                {formatUnsignedCurrency(summary.maxDrawdown, currency, currencyDigits)}
              </div>
              <div className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--text-tertiary)' }}>
                {summary.maxDrawdownPercent.toFixed(2)}% {tr('of peak equity')}
              </div>
            </div>
          </div>

          {/* Open Positions Note */}
          <div
            className="rounded px-3 py-2 flex items-start gap-2 text-xs"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              border: '1px solid var(--border-primary)',
              color: 'var(--text-secondary)',
            }}
          >
            <ShieldAlert
              className="w-4 h-4 shrink-0 mt-0.5"
              style={{ color: 'var(--color-warning, #c9963a)' }}
              aria-hidden="true"
            />
            <div className="flex flex-col gap-0.5">
              <span style={{ color: 'var(--text-primary)' }}>
                {summary.openPositionsAtExit > 0
                  ? tr('{{count}} simulated open position(s) were remaining at session exit and marked at the final replay price.', {
                      count: summary.openPositionsAtExit,
                    })
                  : tr('All simulated positions were closed before the replay session ended.')}
              </span>
              <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
                {tr('Simulated replay results use virtual funds only and are never sent to your broker or persisted.')}
              </span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-end gap-2 px-4 py-2.5"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderTop: '1px solid var(--border-primary)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded text-xs font-semibold cursor-pointer transition-opacity hover:opacity-90"
            style={{
              backgroundColor: 'var(--drawing-tool-accent)',
              color: '#ffffff',
              border: '1px solid transparent',
            }}
          >
            {tr('Close')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ReplaySessionSummaryModal;
