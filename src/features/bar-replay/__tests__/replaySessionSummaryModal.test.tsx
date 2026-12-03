import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ReplayDatePickerModal } from '../components/ReplayDatePickerModal';
import { ReplayResumeModal } from '../components/ReplayResumeModal';
import { ReplaySessionSummaryModal } from '../components/ReplaySessionSummaryModal';
import type { ReplaySessionSummary } from '../types';

const makeSummary = (overrides: Partial<ReplaySessionSummary> = {}): ReplaySessionSummary => ({
  symbol: 'AUS200',
  timeframe: 'M1',
  currency: 'USD',
  initialBalance: 10000,
  finalBalance: 10000.04,
  finalEquity: 10000.04,
  totalTrades: 2,
  winningTrades: 2,
  losingTrades: 0,
  winRatePercent: 100,
  netPnL: 0.04,
  realizedPnL: 0.04,
  floatingPnL: 0,
  grossProfit: 0.04,
  grossLoss: 0,
  profitFactor: Number.POSITIVE_INFINITY,
  totalCommission: 0,
  maxDrawdown: 0.02,
  maxDrawdownPercent: 0,
  openPositionsAtExit: 0,
  ...overrides,
});

describe('ReplaySessionSummaryModal', () => {
  it('renders nothing when summary is null', () => {
    const { container } = render(
      <ReplaySessionSummaryModal summary={null} onClose={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('bar-replay-summary-modal')).not.toBeInTheDocument();
  });

  it('omits SIMULATED — NOT PERSISTED and Virtual Funds Only and renders executive statement metrics', () => {
    render(<ReplaySessionSummaryModal summary={makeSummary()} onClose={vi.fn()} />);

    const dialog = screen.getByTestId('bar-replay-summary-modal');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('role', 'dialog');
    expect(dialog).toHaveClass('rtx-action-sheet', 'rtx-replay-summary-sheet');

    const backdrop = dialog.parentElement;
    expect(backdrop).toHaveClass('rtx-replay-summary-backdrop');
    expect(backdrop?.style.backdropFilter ?? '').toBe('');
    expect(backdrop?.style.backgroundColor ?? '').toBe('');

    expect(dialog.textContent).not.toMatch(/NOT PERSISTED/i);
    expect(dialog.textContent).not.toMatch(/Virtual Funds Only/i);
    expect(screen.getByText('Simulated Replay Results')).toBeInTheDocument();
    expect(screen.getByText('AUS200')).toBeInTheDocument();
    expect(screen.getByText('· M1')).toBeInTheDocument();
    expect(screen.getAllByText('+0.04').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('100.0%')).toBeInTheDocument();
    expect(screen.getByText('-0.02')).toBeInTheDocument();
    expect(screen.getByText('∞')).toBeInTheDocument();
  });

  it('keeps backdrop unblurred, sections seamless with zero inter-box gaps, and marked areas without box fills', () => {
    const cssPath = resolve(
      process.cwd(),
      'src/features/bar-replay/components/replay-session-summary-modal.css',
    );
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toMatch(/\.rtx-replay-summary-backdrop\s*\{[^}]*background:\s*transparent;/);
    expect(css).toMatch(/\.rtx-replay-summary-backdrop\s*\{[^}]*backdrop-filter:\s*none;/);
    expect(css).not.toMatch(/backdrop-filter:\s*blur\(/);
    expect(css).toMatch(/\.rtx-replay-summary__body\s*\{[^}]*padding:\s*0;[^}]*gap:\s*0;/);
    expect(css).toMatch(/\.rtx-replay-summary__return-text\s*\{[^}]*background:\s*transparent;/);
    expect(css).toMatch(/\.rtx-replay-summary__status\s*\{[^}]*background:\s*transparent;/);
    expect(css).toMatch(/\.rtx-replay-summary__status--warning\s*\{[^}]*background:\s*transparent;/);
    expect(css).toMatch(/\.rtx-replay-summary__footer\s*\{[^}]*justify-content:\s*flex-end;/);
  });

  it('colors ending balance and equity independently, formats breakdown, and handles singular/plural open positions', () => {
    const { rerender } = render(
      <ReplaySessionSummaryModal
        summary={makeSummary({
          symbol: 'BTCUSD',
          timeframe: 'M1',
          initialBalance: 10000,
          finalBalance: 10000,
          finalEquity: 9999.86,
          totalTrades: 0,
          winningTrades: 0,
          losingTrades: 0,
          winRatePercent: 0,
          netPnL: -0.14,
          realizedPnL: 0,
          floatingPnL: -0.14,
          profitFactor: null,
          maxDrawdown: 0.49,
          openPositionsAtExit: 1,
        })}
        onClose={vi.fn()}
      />,
    );

    const endingBalanceEl = screen.getByText('Ending Balance').nextElementSibling;
    const equityEl = screen.getByText('Equity').nextElementSibling;
    expect(endingBalanceEl).not.toHaveClass('rtx-replay-summary__ledger-value--loss');
    expect(equityEl).toHaveClass('rtx-replay-summary__ledger-value--loss');
    expect(screen.getByText('Realized')).toBeInTheDocument();
    expect(screen.getByText('Unrealized')).toBeInTheDocument();
    expect(screen.getByText('Profit Factor').nextElementSibling).toHaveTextContent('—');
    expect(
      screen.getByText('1 simulated open position remained at session exit and was marked at the final replay price.'),
    ).toBeInTheDocument();

    rerender(
      <ReplaySessionSummaryModal
        summary={makeSummary({
          finalBalance: 9980,
          finalEquity: 9965.5,
          netPnL: -34.5,
          profitFactor: 1.85,
          openPositionsAtExit: 2,
        })}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('1.85')).toBeInTheDocument();
    expect(
      screen.getByText('2 simulated open positions remained at session exit and were marked at the final replay price.'),
    ).toBeInTheDocument();
  });

  it('omits the Copy Summary action from the footer', () => {
    render(<ReplaySessionSummaryModal summary={makeSummary({ symbol: 'EURUSD', timeframe: 'M5', profitFactor: 2.35 })} onClose={vi.fn()} />);

    expect(screen.queryByRole('button', { name: /Copy Summary/i })).not.toBeInTheDocument();
  });

  it('closes on Escape, close button clicks, and backdrop click without closing on sheet body click', () => {
    const onClose = vi.fn();
    render(<ReplaySessionSummaryModal summary={makeSummary()} onClose={onClose} />);

    const dialog = screen.getByTestId('bar-replay-summary-modal');
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    expect(closeButtons).toHaveLength(2);
    fireEvent.click(closeButtons[0]);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(closeButtons[1]);
    expect(onClose).toHaveBeenCalledTimes(3);

    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it('keeps Resume and Date Picker replay action sheets on a transparent, unblurred backdrop', () => {
    const cssPath = resolve(
      process.cwd(),
      'src/features/bar-replay/components/replay-trading-tab.css',
    );
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toMatch(/\.rtx-replay-modal-backdrop\s*\{[^}]*background:\s*transparent;/);
    expect(css).toMatch(/\.rtx-replay-modal-backdrop\s*\{[^}]*backdrop-filter:\s*none;/);
    expect(css).not.toMatch(/backdrop-filter:\s*blur\(/);

    render(
      <>
        <ReplayResumeModal
          session={{
            version: 1,
            symbol: 'XAUUSD',
            timeframe: 'M1',
            cursorSec: 1_700_000_400,
            status: 'paused',
            speed: 1,
            updateInterval: 'auto',
            autoSelectInterval: true,
            savedAtMs: Date.now(),
          }}
          onContinue={vi.fn()}
          onStartNew={vi.fn()}
          onCancel={vi.fn()}
        />
        <ReplayDatePickerModal
          open
          initialTimeSec={1_700_000_400}
          onSelectDate={vi.fn()}
          onSelectFirstAvailable={vi.fn()}
          onClose={vi.fn()}
        />
      </>,
    );

    for (const testId of ['bar-replay-resume-modal', 'bar-replay-date-picker-modal']) {
      const backdrop = screen.getByTestId(testId).parentElement;
      expect(backdrop).toHaveClass('rtx-replay-modal-backdrop');
      expect(backdrop?.style.backgroundColor ?? '').toBe('');
      expect(backdrop?.style.backdropFilter ?? '').toBe('');
    }
  });
});
