// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExposureTab } from './ExposureTab';
import { normalizeAccountMetrics } from '../../../services/accountMetrics';
import type { Account } from '../../../store/useAppStore';
import { resetLiveQuotesForTests, setLiveQuote } from '../../../services/liveQuotes';

const now = 1_789_558_200_000;
const older = '17895582000000000001';
const newer = '17895582000000000002';
const scoped = { now, scope: 'acct-1' };

const frame = (overrides: Record<string, unknown>) => ({
  balance: 1000000, credit: 0, equity: 999251.6, used_margin: 5000, free_margin: 994251.6,
  margin_level: 19985.03, floating_pnl: 0, ...overrides,
});

const formatMoney = (value: number | undefined | null) => (
  value === null || value === undefined ? '—' : value.toFixed(2)
);

describe('ExposureTab held figures', () => {
  afterEach(() => {
    cleanup();
    resetLiveQuotesForTests();
    vi.useRealTimers();
  });

  it.each(['valid', 'stale', 'zero', 'missing'])('retains the unmarked EUR leg with %s account data', mode => {
    const valid = normalizeAccountMetrics(frame({ publication_token: older, used_margin: 4200, free_margin: 96800 }), null, scoped);
    const stale = normalizeAccountMetrics({ publication_token: newer, status: 'stale' }, valid, scoped);
    const account = mode === 'stale' ? stale : mode === 'valid' ? valid : normalizeAccountMetrics(
      mode === 'zero' ? { used_margin: 0, free_margin: 96800 } : {}, null, scoped,
    );
    const positions = [
      { symbol: 'EURUSD', side: 'BUY', volume: 1, contractSize: 100000, openPrice: 1.2, currentPrice: 0, hasBackendCurrentPrice: false },
      { symbol: 'GBPUSD', side: 'BUY', volume: 1, contractSize: 100000, openPrice: 1.2, currentPrice: 1.2 },
    ];
    setLiveQuote({ symbol: 'EURUSD', bid: 1.2, ask: 1.2001 });
    const { container } = render(<ExposureTab positions={positions} formatMoney={formatMoney} account={account} />);
    const rows = Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr'), row => [
      row.cells[0].textContent?.slice(-3), row.cells[3].textContent, row.dataset.metricsStale,
    ]);
    const allocation = mode === 'zero' || mode === 'missing' ? '\u2014' : '2100.00';
    const staleFlag = mode === 'stale' ? 'true' : undefined;
    expect(rows).toEqual([
      ['USD', mode === 'missing' ? '\u2014' : '96800.00', staleFlag],
      ['EUR', allocation, staleFlag],
      ['GBP', allocation, staleFlag],
    ]);
  });

  it('holds the last displayed asset rows across a stale position update and resumes on recovery', () => {
    const fresh = normalizeAccountMetrics(frame({ publication_token: older, used_margin: 4200, free_margin: 96800 }), null, scoped);
    const stale = normalizeAccountMetrics({ publication_token: newer, status: 'stale' }, fresh, scoped);
    const recovered = normalizeAccountMetrics(frame({ publication_token: '17895582000000000003', used_margin: 4200, free_margin: 96800 }), stale, scoped);
    const eur = { symbol: 'EURUSD', side: 'BUY', volume: 1, contractSize: 100000, openPrice: 1.2, currentPrice: 0, hasBackendCurrentPrice: false };
    const gbp = { symbol: 'GBPUSD', side: 'BUY', volume: 1, contractSize: 100000, currentPrice: 1.2 };
    setLiveQuote({ symbol: 'EURUSD', bid: 2.4, ask: 2.4001 });
    const { container, rerender } = render(<ExposureTab positions={[eur, gbp]} formatMoney={formatMoney} account={fresh} />);
    const rows = () => Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr'), row => [
      row.cells[0].textContent?.slice(-3), row.cells[2].textContent, row.cells[3].textContent, row.dataset.metricsStale,
    ]);
    expect(rows()).toEqual([
      ['USD', '1.00000', '96800.00', undefined],
      ['EUR', '2.40000', '2800.00', undefined],
      ['GBP', '1.20000', '1400.00', undefined],
    ]);
    rerender(<ExposureTab active={false} positions={[]} formatMoney={formatMoney} account={null} />);
    rerender(<ExposureTab positions={[gbp]} formatMoney={formatMoney} account={stale} />);
    expect(rows()).toEqual([
      ['USD', '1.00000', '96800.00', 'true'],
      ['EUR', '2.40000', '2800.00', 'true'],
      ['GBP', '1.20000', '1400.00', 'true'],
    ]);
    rerender(<ExposureTab positions={[gbp]} formatMoney={formatMoney} account={recovered} />);
    expect(rows()).toEqual([
      ['USD', '1.00000', '96800.00', undefined],
      ['GBP', '1.20000', '4200.00', undefined],
    ]);
  });

  it('drops the previous asset snapshot when the active account is cleared', () => {
    const fresh = normalizeAccountMetrics(frame({ publication_token: older }), null, { now });
    const stale = normalizeAccountMetrics({ publication_token: newer, status: 'stale' }, null, { now });
    const positions = [{ symbol: 'EURUSD', side: 'BUY', volume: 1, contractSize: 100000, price_current: 1.1 }];
    const { container, rerender } = render(<ExposureTab positions={positions} formatMoney={formatMoney} account={fresh} />);
    expect(container.querySelector('tbody')?.textContent).toContain('EUR');
    rerender(<ExposureTab positions={[]} formatMoney={formatMoney} account={null} />);
    rerender(<ExposureTab positions={[]} formatMoney={formatMoney} account={stale} />);
    expect(container.querySelector('tbody')?.textContent).not.toContain('EUR');
  });

  it('scales a fresh cash row with held assets and honors fresh zero margin when only cash is held', () => {
    const fresh = normalizeAccountMetrics(frame({ used_margin: 4000, free_margin: 100 }), null, scoped);
    const positions = [{ symbol: 'EURUSD', side: 'BUY', volume: 1, contractSize: 100000, price_current: 1.1 }];
    const { container, rerender } = render(<ExposureTab positions={positions} formatMoney={formatMoney} account={fresh} />);
    const widths = () => Array.from(container.querySelectorAll<HTMLElement>('.rtx-exposure-graph-fill'), bar => bar.style.width);
    expect(widths()).toEqual(['2.5%', '100%']);
    const heldMargin = { ...fresh, hasBackendMargin: false, freeMargin: 200 };
    rerender(<ExposureTab positions={[]} formatMoney={formatMoney} account={heldMargin} />);
    expect(widths()).toEqual(['5%', '100%']);
    const heldCashOnly = { ...fresh, hasBackendFreeMargin: false };
    rerender(<ExposureTab positions={[]} formatMoney={formatMoney} account={heldCashOnly} />);
    expect(widths()).toEqual(['2.5%', '100%']);
    const heldCash = { ...fresh, margin: 0, hasBackendFreeMargin: false };
    rerender(<ExposureTab positions={positions} formatMoney={formatMoney} account={heldCash} />);
    expect(widths()).toEqual(['100%']);
    expect(container.querySelector('tbody tr:last-child td:nth-child(4)')?.textContent).toBe('\u2014');
  });

  it('keeps the held asset allocations and signed cash unchanged when one of two assets moves', async () => {
    vi.useFakeTimers();
    const valid = normalizeAccountMetrics(frame({ publication_token: older, free_margin: -25 }), null, scoped);
    const stale = normalizeAccountMetrics({ publication_token: newer, status: 'stale' }, valid, scoped);
    const positions = [
      { symbol: 'EURUSD', side: 'BUY', volume: 1, contractSize: 100000, price_current: 1 },
      { symbol: 'GBPUSD', side: 'BUY', volume: 1, contractSize: 100000, price_current: 1 },
    ];
    const { container, rerender } = render(<ExposureTab positions={positions} formatMoney={formatMoney} account={valid} />);
    rerender(<ExposureTab positions={positions} formatMoney={formatMoney} account={stale} />);
    const values = () => Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr'),
      row => [row.cells[3].textContent, row.getAttribute('data-metrics-stale')]);
    expect(values()).toEqual([['-25.00', 'true'], ['2500.00', 'true'], ['2500.00', 'true']]);
    await act(async () => {
      setLiveQuote({ symbol: 'EURUSD', bid: 2, ask: 2.01 });
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(values()).toEqual([['-25.00', 'true'], ['2500.00', 'true'], ['2500.00', 'true']]);
  });

  it('greys the account bar and the cash row, and both read the held free margin', () => {
    const valid = normalizeAccountMetrics(frame({ publication_token: older }), null, scoped);
    const stale = normalizeAccountMetrics(frame({ publication_token: newer, status: 'stale' }), valid, scoped);
    const { container } = render(<ExposureTab positions={[]} formatMoney={formatMoney} account={stale as Account} />);
    // Balance, equity, margin, free margin and level in the account bar.
    expect(container.querySelectorAll('.rtx-exposure-account-bar [data-metrics-stale="true"]')).toHaveLength(5);
    // The cash leg row (USD) is held too, and shows the held free margin.
    const cashRow = container.querySelector('tr[data-metrics-stale="true"]');
    expect(cashRow).not.toBeNull();
    expect(cashRow?.textContent).toContain('994251.60');
    expect(container.querySelector('.rtx-exposure-account-bar')?.textContent).toContain('994251.60');
  });

  it('greys every margin-derived exposure row, the non-cash rows included, while the margin figures are held', () => {
    const valid = normalizeAccountMetrics(frame({ publication_token: older }), null, scoped);
    const stale = normalizeAccountMetrics(frame({ publication_token: newer, status: 'stale' }), valid, scoped);
    const positions = [{ symbol: 'EURUSD', side: 'BUY', volume: 1, contractSize: 100000, price_current: 1.1 }];
    const { container } = render(<ExposureTab positions={positions} formatMoney={formatMoney} account={stale as Account} />);
    const rows = Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr'));
    // The USD cash row and the EUR (non-cash) row.
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const positionRow = rows.find((row) => row.textContent?.includes('EUR'));
    expect(positionRow?.cells[3]?.textContent).toBe('5000.00');
    for (const row of rows) expect(row.getAttribute('data-metrics-stale')).toBe('true');
  });

  it('shows "—" before the first server value and greys nothing', () => {
    const first = normalizeAccountMetrics({}, null, scoped);
    const { container } = render(<ExposureTab positions={[]} formatMoney={formatMoney} account={first as Account} />);
    expect(container.querySelectorAll('[data-metrics-stale]')).toHaveLength(0);
    const values = Array.from(container.querySelectorAll('.rtx-exposure-account-bar .rtx-exposure-account-value'))
      .map((node) => node.textContent);
    expect(values).toEqual(['—', '—', '—', '—', '—']);
  });

  it('greys the cash placeholder when margin is held and free margin has never been available', () => {
    const valid = normalizeAccountMetrics(frame({ publication_token: older, free_margin: null }), null, scoped);
    const stale = normalizeAccountMetrics(frame({ publication_token: newer, status: 'stale' }), valid, scoped);
    const { getByTestId } = render(<ExposureTab positions={[]} formatMoney={formatMoney} account={stale} />);
    const cashRow = getByTestId('exposure-cash-leg-unavailable');
    expect(cashRow.getAttribute('data-metrics-stale')).toBe('true');
    expect(cashRow.classList.contains('italic')).toBe(true);
    expect(cashRow.textContent).toContain('—');
  });

  it('a margin-unavailable answer greys only the margin figures and keeps balance and equity fresh', () => {
    const valid = normalizeAccountMetrics(frame({ publication_token: older }), null, scoped);
    const unavailable = normalizeAccountMetrics(
      frame({ publication_token: newer, available: false, reason: 'margin_unavailable' }),
      valid,
      scoped,
    );
    const { container } = render(<ExposureTab positions={[]} formatMoney={formatMoney} account={unavailable as Account} />);
    expect(container.querySelectorAll('.rtx-exposure-account-bar [data-metrics-stale="true"]')).toHaveLength(3);
    // The cash row is held too, with the held free margin, consistent with the account bar.
    const cashRow = container.querySelector('tr[data-metrics-stale="true"]');
    expect(cashRow).not.toBeNull();
    expect(cashRow?.textContent).toContain('994251.60');
    expect(container.querySelector('.rtx-exposure-account-bar')?.textContent).toContain('1000000.00');
  });
});
