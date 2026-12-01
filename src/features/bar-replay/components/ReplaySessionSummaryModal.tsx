import React, { useId, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { useCopyFeedback } from '../../../hooks/useCopyFeedback';
import { useDialogFocusScope } from '../../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../../hooks/useDraggableSheet';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import type { ReplaySessionSummary } from '../types';
import './replay-session-summary-modal.css';

export interface ReplaySessionSummaryModalProps {
  summary: ReplaySessionSummary | null;
  onClose: () => void;
}

type DeltaSign = 'profit' | 'loss' | 'flat';

const resolveDeltaSign = (delta: number): DeltaSign => {
  if (!Number.isFinite(delta) || Math.abs(delta) < 0.000001) return 'flat';
  return delta > 0 ? 'profit' : 'loss';
};

const formatSignedAmount = (amount: number, digits: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = formatAccountAmount(Math.abs(safe), digits);
  const sign = safe > 0 ? '+' : safe < 0 ? '-' : '';
  return `${sign}${formatted}`;
};

const formatUnsignedAmount = (amount: number, digits: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  return formatAccountAmount(safe, digits);
};

const formatProfitFactor = (profitFactor: number | null | undefined): string => {
  if (profitFactor === null || profitFactor === undefined || Number.isNaN(profitFactor)) return '—';
  if (!Number.isFinite(profitFactor)) return '∞';
  return profitFactor.toFixed(2);
};

const ledgerValueClassFor = (sign: DeltaSign): string => {
  if (sign === 'profit') return 'rtx-replay-summary__ledger-value rtx-replay-summary__ledger-value--profit';
  if (sign === 'loss') return 'rtx-replay-summary__ledger-value rtx-replay-summary__ledger-value--loss';
  return 'rtx-replay-summary__ledger-value';
};

const breakdownValueClassFor = (sign: DeltaSign, mutedWhenFlat = false): string => {
  if (sign === 'profit') return 'rtx-replay-summary__breakdown-value rtx-replay-summary__breakdown-value--profit';
  if (sign === 'loss') return 'rtx-replay-summary__breakdown-value rtx-replay-summary__breakdown-value--loss';
  return mutedWhenFlat
    ? 'rtx-replay-summary__breakdown-value rtx-replay-summary__breakdown-value--muted'
    : 'rtx-replay-summary__breakdown-value';
};

const ReplaySessionSummarySheet: React.FC<{
  summary: ReplaySessionSummary;
  onClose: () => void;
}> = ({ summary, onClose }) => {
  const tr = useUiTranslation();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const { copied, copy } = useCopyFeedback(1600);

  useDialogFocusScope({
    isOpen: true,
    dialogRef,
    onClose,
    initialFocusRef: closeButtonRef,
  });

  const { dragStyle, dragHandleProps } = useDraggableSheet({
    isOpen: true,
    elementRef: dialogRef,
  });

  const currency = summary.currency || 'USD';
  const currencyDigits = resolveAccountCurrencyDigits({ currency });
  const safeNetPnL = Number.isFinite(summary.netPnL) ? summary.netPnL : 0;
  const outcome = resolveDeltaSign(safeNetPnL);
  const endingBalanceOutcome = resolveDeltaSign(summary.finalBalance - summary.initialBalance);
  const equityOutcome = resolveDeltaSign(summary.finalEquity - summary.initialBalance);
  const returnPercent = summary.initialBalance > 0
    ? (safeNetPnL / summary.initialBalance) * 100
    : null;
  const clampedWinRate = Math.max(
    0,
    Math.min(100, Number.isFinite(summary.winRatePercent) ? summary.winRatePercent : 0),
  );
  const lossBarPercent = summary.totalTrades > 0
    ? Math.max(0, Math.min(100 - clampedWinRate, (summary.losingTrades / summary.totalTrades) * 100))
    : 0;
  const hasDrawdown = Number.isFinite(summary.maxDrawdown) && summary.maxDrawdown > 0;
  const balanceChanged = Math.abs(summary.finalEquity - summary.finalBalance) > 0.005;
  const hasOpenPositions = summary.openPositionsAtExit > 0;

  const realizedPnL = Number.isFinite(summary.realizedPnL)
    ? (summary.realizedPnL as number)
    : summary.finalBalance - summary.initialBalance;
  const floatingPnL = Number.isFinite(summary.floatingPnL)
    ? (summary.floatingPnL as number)
    : summary.finalEquity - summary.finalBalance;
  const totalCommission = Number.isFinite(summary.totalCommission)
    ? Math.max(0, summary.totalCommission as number)
    : 0;

  const showFloatingInMiddle = hasOpenPositions || Math.abs(floatingPnL) >= 0.005 || totalCommission <= 0;
  const profitFactorLabel = formatProfitFactor(summary.profitFactor);
  const profitFactorSign: DeltaSign = summary.profitFactor !== null
    && summary.profitFactor !== undefined
    && Number.isFinite(summary.profitFactor)
    ? (summary.profitFactor >= 1 ? 'profit' : 'loss')
    : summary.profitFactor === Number.POSITIVE_INFINITY
      ? 'profit'
      : 'flat';

  const pnlValueClass = outcome === 'profit'
    ? 'rtx-replay-summary__pnl-value rtx-replay-summary__pnl-value--profit'
    : outcome === 'loss'
      ? 'rtx-replay-summary__pnl-value rtx-replay-summary__pnl-value--loss'
      : 'rtx-replay-summary__pnl-value';

  const returnTextClass = outcome === 'profit'
    ? 'rtx-replay-summary__return-text rtx-replay-summary__return-text--profit'
    : outcome === 'loss'
      ? 'rtx-replay-summary__return-text rtx-replay-summary__return-text--loss'
      : 'rtx-replay-summary__return-text';

  const statusText = !hasOpenPositions
    ? tr('All simulated positions were closed before the replay session ended.')
    : summary.openPositionsAtExit === 1
      ? tr('1 simulated open position remained at session exit and was marked at the final replay price.')
      : tr('{{count}} simulated open positions remained at session exit and were marked at the final replay price.', {
          count: summary.openPositionsAtExit,
        });

  const clipboardSummary = useMemo(() => {
    const header = summary.timeframe
      ? `${tr('Simulated Replay Results')} — ${summary.symbol} (${summary.timeframe})`
      : `${tr('Simulated Replay Results')} — ${summary.symbol}`;
    const returnStr = returnPercent !== null
      ? ` (${returnPercent > 0 ? '+' : ''}${returnPercent.toFixed(2)}%)`
      : '';
    const lines = [
      header,
      `${tr('Net P&L')}: ${formatSignedAmount(safeNetPnL, currencyDigits)} ${currency}${returnStr}`,
      `${tr('Starting Balance')}: ${formatUnsignedAmount(summary.initialBalance, currencyDigits)} ${currency}`,
      `${tr('Ending Balance')}: ${formatUnsignedAmount(summary.finalBalance, currencyDigits)} ${currency}`,
    ];
    if (balanceChanged) {
      lines.push(`${tr('Equity')}: ${formatUnsignedAmount(summary.finalEquity, currencyDigits)} ${currency}`);
    }
    lines.push(
      `${tr('Total Trades')}: ${summary.totalTrades} (${summary.winningTrades}W / ${summary.losingTrades}L)`,
      `${tr('Win Rate')}: ${clampedWinRate.toFixed(1)}%`,
      `${tr('Max Drawdown')}: ${hasDrawdown ? '-' : ''}${formatUnsignedAmount(summary.maxDrawdown, currencyDigits)} ${currency} (${summary.maxDrawdownPercent.toFixed(2)}%)`,
      `${tr('Realized')}: ${formatSignedAmount(realizedPnL, currencyDigits)} ${currency}`,
    );
    if (showFloatingInMiddle) {
      lines.push(`${tr('Unrealized')}: ${formatSignedAmount(floatingPnL, currencyDigits)} ${currency}`);
    } else {
      lines.push(`${tr('Commission')}: -${formatUnsignedAmount(totalCommission, currencyDigits)} ${currency}`);
    }
    lines.push(`${tr('Profit Factor')}: ${profitFactorLabel}`);
    return lines.join('\n');
  }, [
    balanceChanged,
    clampedWinRate,
    currency,
    currencyDigits,
    floatingPnL,
    hasDrawdown,
    profitFactorLabel,
    realizedPnL,
    returnPercent,
    safeNetPnL,
    showFloatingInMiddle,
    summary.finalBalance,
    summary.finalEquity,
    summary.initialBalance,
    summary.losingTrades,
    summary.maxDrawdown,
    summary.maxDrawdownPercent,
    summary.symbol,
    summary.timeframe,
    summary.totalTrades,
    summary.winningTrades,
    totalCommission,
    tr,
  ]);

  const dialog = (
    <div
      className="rtx-replay-summary-backdrop"
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div
        ref={dialogRef}
        data-testid="bar-replay-summary-modal"
        data-shortcut-scope="local"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={dragStyle}
        className="rtx-action-sheet rtx-replay-summary-sheet"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header (Draggable) */}
        <div className="rtx-replay-summary__header" {...dragHandleProps}>
          <div className="rtx-replay-summary__title-group">
            <span className="rtx-replay-summary__header-icon" aria-hidden="true">
              <BarChart3 size={14} strokeWidth={1.9} />
            </span>
            <h2 id={titleId} className="rtx-replay-summary__title">
              {tr('Simulated Replay Results')}
            </h2>
          </div>

          <div className="rtx-replay-summary__header-actions">
            <span className="rtx-replay-summary__instrument">
              <span className="rtx-replay-summary__instrument-symbol">{summary.symbol}</span>
              {summary.timeframe && (
                <span className="rtx-replay-summary__instrument-tf">· {summary.timeframe}</span>
              )}
            </span>
            <span className="rtx-replay-summary__header-sep" aria-hidden="true" />
            <button
              type="button"
              onClick={onClose}
              aria-label={tr('Close')}
              title={tr('Close')}
              className="rtx-replay-summary__close-icon"
            >
              <X size={14} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Seamless Edge-to-Edge Body */}
        <div className="rtx-replay-summary__body">
          {/* Executive Headline Band: Net P&L + Account Statement Ledger */}
          <div className="rtx-replay-summary__hero">
            <div className="rtx-replay-summary__pnl-block">
              <span className="rtx-replay-summary__overline">
                {tr('Net P&L')}
              </span>
              <span className={pnlValueClass}>
                <span className="rtx-replay-summary__pnl-amount">
                  {formatSignedAmount(safeNetPnL, currencyDigits)}
                </span>
                <span className="rtx-replay-summary__currency">{currency}</span>
              </span>
              {returnPercent !== null && (
                <span className={returnTextClass}>
                  {outcome === 'profit' && <TrendingUp size={12} strokeWidth={2} aria-hidden="true" />}
                  {outcome === 'loss' && <TrendingDown size={12} strokeWidth={2} aria-hidden="true" />}
                  <span>{`${returnPercent > 0 ? '+' : ''}${returnPercent.toFixed(2)}%`}</span>
                  <span className="rtx-replay-summary__return-label">{tr('return')}</span>
                </span>
              )}
            </div>

            <div className="rtx-replay-summary__ledger">
              <div className="rtx-replay-summary__ledger-row">
                <span className="rtx-replay-summary__ledger-label">
                  {tr('Starting Balance')}
                </span>
                <span className="rtx-replay-summary__ledger-value">
                  <span>{formatUnsignedAmount(summary.initialBalance, currencyDigits)}</span>
                  <span className="rtx-replay-summary__currency rtx-replay-summary__currency--compact">{currency}</span>
                </span>
              </div>
              <div className="rtx-replay-summary__ledger-row">
                <span className="rtx-replay-summary__ledger-label">
                  {tr('Ending Balance')}
                </span>
                <span className={ledgerValueClassFor(endingBalanceOutcome)}>
                  <span>{formatUnsignedAmount(summary.finalBalance, currencyDigits)}</span>
                  <span className="rtx-replay-summary__currency rtx-replay-summary__currency--compact">{currency}</span>
                </span>
              </div>
              {balanceChanged && (
                <div className="rtx-replay-summary__ledger-row">
                  <span className="rtx-replay-summary__ledger-label">
                    {tr('Equity')}
                  </span>
                  <span className={ledgerValueClassFor(equityOutcome)}>
                    <span>{formatUnsignedAmount(summary.finalEquity, currencyDigits)}</span>
                    <span className="rtx-replay-summary__currency rtx-replay-summary__currency--compact">{currency}</span>
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Seamless 3-Column Primary KPI Strip */}
          <div className="rtx-replay-summary__metrics">
            <div className="rtx-replay-summary__metric">
              <span className="rtx-replay-summary__overline">
                {tr('Total Trades')}
              </span>
              <div className="rtx-replay-summary__metric-value">
                {summary.totalTrades}
              </div>
              <div className="rtx-replay-summary__metric-sub">
                <span className={summary.winningTrades > 0 ? 'rtx-replay-summary__count--profit' : undefined}>
                  {summary.winningTrades}
                </span>
                {' '}
                {summary.winningTrades === 1 ? tr('win') : tr('wins')}
                {' · '}
                <span className={summary.losingTrades > 0 ? 'rtx-replay-summary__count--loss' : undefined}>
                  {summary.losingTrades}
                </span>
                {' '}
                {summary.losingTrades === 1 ? tr('loss') : tr('losses')}
              </div>
            </div>

            <div className="rtx-replay-summary__metric">
              <span className="rtx-replay-summary__overline">
                {tr('Win Rate')}
              </span>
              <div className="rtx-replay-summary__metric-value">
                {clampedWinRate.toFixed(1)}%
              </div>
              <div className="rtx-replay-summary__bar-group">
                <div className="rtx-replay-summary__bar-track" aria-hidden="true">
                  {summary.totalTrades > 0 && clampedWinRate > 0 && (
                    <div
                      className="rtx-replay-summary__bar-fill--win"
                      style={{ width: `${clampedWinRate}%` }}
                    />
                  )}
                  {summary.totalTrades > 0 && lossBarPercent > 0 && (
                    <div
                      className="rtx-replay-summary__bar-fill--loss"
                      style={{ width: `${lossBarPercent}%` }}
                    />
                  )}
                </div>
                <div className="rtx-replay-summary__metric-sub rtx-replay-summary__metric-sub--mono">
                  {summary.totalTrades > 0
                    ? `${summary.winningTrades} / ${summary.totalTrades}`
                    : tr('No closed trades')}
                </div>
              </div>
            </div>

            <div className="rtx-replay-summary__metric">
              <span className="rtx-replay-summary__overline">
                {tr('Max Drawdown')}
              </span>
              <div
                className={
                  hasDrawdown
                    ? 'rtx-replay-summary__metric-value rtx-replay-summary__metric-value--loss'
                    : 'rtx-replay-summary__metric-value'
                }
              >
                <span>
                  {hasDrawdown ? '-' : ''}
                  {formatUnsignedAmount(summary.maxDrawdown, currencyDigits)}
                </span>
                <span className="rtx-replay-summary__currency rtx-replay-summary__currency--compact">{currency}</span>
              </div>
              <div className="rtx-replay-summary__metric-sub rtx-replay-summary__metric-sub--mono">
                {summary.maxDrawdownPercent.toFixed(2)}% {tr('of peak equity')}
              </div>
            </div>
          </div>

          {/* Aligned 3-Column Secondary Statement Strip */}
          <div className="rtx-replay-summary__breakdown">
            <div className="rtx-replay-summary__breakdown-cell">
              <span className="rtx-replay-summary__breakdown-label">{tr('Realized')}</span>
              <span className={breakdownValueClassFor(resolveDeltaSign(realizedPnL))}>
                {formatSignedAmount(realizedPnL, currencyDigits)}
              </span>
            </div>

            {showFloatingInMiddle ? (
              <div className="rtx-replay-summary__breakdown-cell">
                <span className="rtx-replay-summary__breakdown-label">{tr('Unrealized')}</span>
                <span className={breakdownValueClassFor(resolveDeltaSign(floatingPnL))}>
                  {formatSignedAmount(floatingPnL, currencyDigits)}
                </span>
              </div>
            ) : (
              <div className="rtx-replay-summary__breakdown-cell">
                <span className="rtx-replay-summary__breakdown-label">{tr('Commission')}</span>
                <span className="rtx-replay-summary__breakdown-value">
                  -{formatUnsignedAmount(totalCommission, currencyDigits)}
                </span>
              </div>
            )}

            <div className="rtx-replay-summary__breakdown-cell">
              <span className="rtx-replay-summary__breakdown-label">{tr('Profit Factor')}</span>
              <span className={breakdownValueClassFor(profitFactorSign, true)}>
                {profitFactorLabel}
              </span>
            </div>
          </div>

          {/* Flat Inline Session Note */}
          <div
            className={
              hasOpenPositions
                ? 'rtx-replay-summary__status rtx-replay-summary__status--warning'
                : 'rtx-replay-summary__status'
            }
          >
            {hasOpenPositions ? (
              <AlertTriangle size={14} strokeWidth={1.9} className="rtx-replay-summary__status-icon" aria-hidden="true" />
            ) : (
              <CheckCircle2 size={14} strokeWidth={1.9} className="rtx-replay-summary__status-icon" aria-hidden="true" />
            )}
            <span>{statusText}</span>
          </div>
        </div>

        {/* Footer */}
        <div className="rtx-replay-summary__footer">
          <button
            type="button"
            onClick={() => { void copy(clipboardSummary); }}
            className={
              copied
                ? 'rtx-replay-summary__copy-btn rtx-replay-summary__copy-btn--copied'
                : 'rtx-replay-summary__copy-btn'
            }
          >
            {copied ? (
              <Check size={13} strokeWidth={2.1} aria-hidden="true" />
            ) : (
              <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
            )}
            <span>{copied ? tr('Copied') : tr('Copy Summary')}</span>
          </button>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="rtx-replay-summary__close-btn"
          >
            {tr('Close')}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(dialog, document.body);
  }
  return dialog;
};

export const ReplaySessionSummaryModal: React.FC<ReplaySessionSummaryModalProps> = ({
  summary,
  onClose,
}) => {
  if (!summary) return null;
  return <ReplaySessionSummarySheet summary={summary} onClose={onClose} />;
};

export default ReplaySessionSummaryModal;
