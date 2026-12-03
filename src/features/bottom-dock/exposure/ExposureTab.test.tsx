import '@testing-library/jest-dom';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_METRICS_MAX_AGE_MS } from '../../../services/accountMetrics';
import { ExposureTab } from './ExposureTab';

describe('ExposureTab', () => {
  it('uses the full tab width and reports an empty exposure honestly', () => {
    const { container } = render(
      <ExposureTab positions={[]} account={null} formatMoney={(value) => String(value ?? '—')} />,
    );

    expect(screen.getByText('No active asset exposure')).toBeInTheDocument();
    expect(screen.getByText('Assets')).toBeInTheDocument();
    expect(container.querySelector('.rtx-exposure-tab > .flex.min-w-0.flex-1.flex-col')).toBeInTheDocument();
    expect(container).not.toHaveTextContent('Long Positions');
  });

  it('renders the extracted exposure model without changing asset semantics', () => {
    render(
      <ExposureTab
        positions={[{
          symbol: 'XAUUSD',
          side: 'BUY',
          volume: 0.01,
          currentPrice: 2000,
          contractSize: 100,
        }]}
        account={{
          balance: 10000,
          equity: 10000,
          margin: 20,
          freeMargin: 9980,
          currency: 'USD',
        }}
        formatMoney={(value) => Number(value ?? 0).toFixed(2)}
      />,
    );

    expect(screen.getByText('XAU')).toBeInTheDocument();
    expect(screen.getAllByText('USD')).toHaveLength(2);
    expect(screen.getByText('1.00')).toBeInTheDocument();
  });

  it('shows the account-currency cash leg as the unavailable placeholder when the account is not valued', () => {
    render(
      <ExposureTab
        positions={[{ symbol: 'EURUSD', side: 'BUY', volume: 1, currentPrice: 1.1, contractSize: 100000 }]}
        account={{
          balance: 5000,
          equity: 5000,
          margin: 0,
          freeMargin: 0,
          currency: 'USD',
          leverage: 100,
          hasBackendFreeMargin: false,
          metricsMarginUnavailable: true,
        }}
        formatMoney={(value) => Number(value ?? 0).toFixed(2)}
      />,
    );

    const cashLeg = screen.getByTestId('exposure-cash-leg-unavailable');
    expect(cashLeg).toHaveTextContent('USD');
    expect(cashLeg.textContent).toContain('—');
    expect(cashLeg.textContent).not.toContain('0.00');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('never flashes — after >10s idle with a fresh account, retains quiet backend values past maxAge, and rejects future stamps >5s ahead until clock catches up', () => {
    vi.useFakeTimers();
    const t0 = 1_788_250_000_000;
    vi.setSystemTime(t0);
    const formatMoney = (value: number | undefined | null) => (
      typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—'
    );

    const { container, rerender } = render(
      <ExposureTab positions={[]} account={null} formatMoney={formatMoney} />,
    );

    // Simulate >10s idle while inactive under RetainedLazyFeature (account === null).
    act(() => {
      vi.advanceTimersByTime(10_500);
    });
    const arrivedAt = Date.now();
    const freshAccount = {
      balance: 10_000,
      equity: 10_250,
      margin: 200,
      freeMargin: 10_050,
      marginLevel: 5125,
      currency: 'USD',
      hasBackendBalance: true,
      hasBackendEquity: true,
      hasBackendMargin: true,
      hasBackendFreeMargin: true,
      hasBackendMarginLevel: true,
      metricUpdatedAt: {
        balance: arrivedAt,
        equity: arrivedAt,
        margin: arrivedAt,
        freeMargin: arrivedAt,
        marginLevel: arrivedAt,
      },
    };

    rerender(<ExposureTab positions={[]} account={freshAccount} formatMoney={formatMoney} />);
    const metricValues = () => Array.from(
      container.querySelectorAll('.rtx-exposure-account-value'),
    ).map((node) => node.textContent);
    expect(metricValues()).toEqual(['10000.00', '10000.00', '0.00', '10000.00', '—']);

    // Quiet account retains valid backend values past ACCOUNT_METRICS_MAX_AGE_MS.
    act(() => {
      vi.advanceTimersByTime(ACCOUNT_METRICS_MAX_AGE_MS + 1_500);
    });
    expect(metricValues()).toEqual(['10000.00', '10000.00', '0.00', '10000.00', '—']);

    // Bogus future stamp (> Date.now() + 5_000) is rejected until the 1s clock catches up.
    const bogusFuture = Date.now() + 8_000;
    rerender(
      <ExposureTab
        positions={[]}
        account={{
          ...freshAccount,
          metricUpdatedAt: {
            balance: bogusFuture,
            equity: bogusFuture,
            margin: bogusFuture,
            freeMargin: bogusFuture,
            marginLevel: bogusFuture,
          },
        }}
        formatMoney={formatMoney}
      />,
    );
    expect(metricValues()).toEqual(['—', '—', '—', '—', '—']);

    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(metricValues()).toEqual(['10000.00', '10000.00', '0.00', '10000.00', '—']);

    // Explicit backend stale status hides metrics immediately.
    rerender(
      <ExposureTab
        positions={[]}
        account={{ ...freshAccount, metricsStatus: 'stale' } as never}
        formatMoney={formatMoney}
      />,
    );
    expect(metricValues()).toEqual(['—', '—', '—', '—', '—']);
  });
});
