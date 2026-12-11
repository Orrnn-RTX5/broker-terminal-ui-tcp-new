// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TradeTab } from './TradeTab';
import {
  TRADE_AUTO_ARRANGE_STORAGE_KEY,
  TRADE_COLUMN_STORAGE_KEY,
  TRADE_GRID_STORAGE_KEY,
  TRADE_SHOW_MILLISECONDS_STORAGE_KEY,
  TRADE_VOLUME_MODE_STORAGE_KEY,
} from './tradeTabModel';
import { useAppStore } from '../../../store/useAppStore';
import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from '../../../services/dailyChangePriceModeRegistry';
import { resetLiveQuotesForTests, setLiveQuote } from '../../../services/liveQuotes';

const formatMoney = (value: number | null | undefined) => (
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—'
);

const makePosition = (overrides: Record<string, unknown> = {}) => ({
  id: 5001,
  ticket: 5001,
  account_login: 200003,
  symbol: 'EURUSD',
  side: 'BUY',
  volume: 0.25,
  openPrice: 1.1,
  price_open: 1.1,
  currentPrice: 1.122,
  price_current: 1.122,
  hasBackendCurrentPrice: true,
  profit: 55,
  unrealizedPnL: 55,
  hasBackendProfit: true,
  openTime: '2026-04-17T07:10:35.091Z',
  time_create: '2026-04-17T07:10:35.091Z',
  time_update: '2026-04-17T07:15:40.456Z',
  sl: 0,
  price_sl: 0,
  tp: 0,
  price_tp: 0,
  swap: 0,
  commission: -1.5,
  ...overrides,
});

const openTradeContextMenu = (container: HTMLElement) => {
  const target = container.querySelector('.rtx-trade-row') ?? container.querySelector('.rtx-trade-tab')!;
  fireEvent.contextMenu(target);
};

const pad2 = (value: number) => String(value).padStart(2, '0');
const pad3 = (value: number) => String(value).padStart(3, '0');
const expectedLocalTimestamp = (iso: string, withMs: boolean) => {
  const d = new Date(iso);
  const base = `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  return withMs ? `${base}.${pad3(d.getMilliseconds())}` : base;
};

describe('TradeTab HistoryTab parity features', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetLiveQuotesForTests();
    resetDailyChangePriceModeRegistryForTests();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '200003',
      brokerId: 'tradex',
      serverUrl: 'https://tradex.example',
    });
    useAppStore.setState({ accountId: '200003', ticks: {}, positions: [], orders: [], symbols: [] });
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    resetLiveQuotesForTests();
    resetDailyChangePriceModeRegistryForTests();
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    useAppStore.setState({ accountId: null, ticks: {}, positions: [], orders: [], symbols: [] });
    vi.restoreAllMocks();
  });

  it('toggles Volumes -> Amounts, resolves contractSize from position or catalog, falls back to — when unknown, and persists', () => {
    registerDailyChangePriceModes([
      {
        symbol: 'EURUSD',
        digits: 5,
        tickSize: 0.00001,
        contractSize: 100_000,
      },
    ]);

    const { container } = render(
      <TradeTab
        positions={[
          makePosition({ id: 5001, ticket: 5001, symbol: 'EURUSD', volume: 0.25 }) as never,
          makePosition({ id: 5002, ticket: 5002, symbol: 'GBPUSD', volume: 0.5, contract_size: 100_000 }) as never,
          makePosition({ id: 5003, ticket: 5003, symbol: 'UNKNOWN', volume: 1 }) as never,
          makePosition({ id: 5004, ticket: 5004, symbol: 'USDJPY', volume: 0.1 }) as never,
        ]}
        account={null}
        instrumentCatalog={[
          { symbol: 'USDJPY', brokerSpecification: { contract_size: 100_000 } },
        ]}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        formatMoney={formatMoney}
        loading={false}
        error={null}
      />,
    );

    openTradeContextMenu(container);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Volumes' }));
    const amountsItem = screen.getByRole('menuitem', { name: 'Amounts' });
    expect(amountsItem).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(amountsItem);

    expect(localStorage.getItem(TRADE_VOLUME_MODE_STORAGE_KEY)).toBe('amounts');
    expect(amountsItem.querySelector('svg')).not.toBeNull();
    expect(within(container.querySelector('thead')!).getByText('Amount')).toBeInTheDocument();
    expect(screen.getByTitle('Amount: 25 000')).toHaveTextContent('25 000');
    expect(screen.getByTitle('Amount: 50 000')).toHaveTextContent('50 000');
    expect(screen.getByTitle('Amount: —')).toHaveTextContent('—');
    expect(screen.getByTitle('Amount: 10 000')).toHaveTextContent('10 000');
  });

  it('toggles Show Milliseconds, formats Time and Time Update with .mmm, and persists', () => {
    const openIso = '2026-04-17T07:10:35.091Z';
    const updateIso = '2026-04-17T07:15:40.456Z';
    const { container } = render(
      <TradeTab
        positions={[makePosition({ openTime: openIso, time_create: openIso, time_update: updateIso }) as never]}
        account={null}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        formatMoney={formatMoney}
        loading={false}
        error={null}
      />,
    );

    openTradeContextMenu(container);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Columns' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Time Update' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show Milliseconds' }));

    expect(localStorage.getItem(TRADE_SHOW_MILLISECONDS_STORAGE_KEY)).toBe('true');
    const expectedOpenMs = expectedLocalTimestamp(openIso, true);
    const expectedUpdateMs = expectedLocalTimestamp(updateIso, true);
    expect(screen.getByTitle(`Open time: ${expectedOpenMs}`)).toHaveTextContent(expectedOpenMs);
    expect(screen.getByTitle(`Last update: ${expectedUpdateMs}`)).toHaveTextContent(expectedUpdateMs);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Show Milliseconds' }));
    expect(localStorage.getItem(TRADE_SHOW_MILLISECONDS_STORAGE_KEY)).toBe('false');
    const expectedOpen = expectedLocalTimestamp(openIso, false);
    expect(screen.getByTitle(`Open time: ${expectedOpen}`)).toHaveTextContent(expectedOpen);
  });

  it('wires Auto Arrange and Grid via context menu, keyboard shortcuts A/G, table attributes, layout, and gridlines', () => {
    const { container } = render(
      <TradeTab
        positions={[makePosition() as never]}
        account={null}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        formatMoney={formatMoney}
        loading={false}
        error={null}
      />,
    );

    const headerTable = container.querySelector('table.rtx-trade-header-table') as HTMLTableElement;
    const table = container.querySelector('.rtx-trade-scroll table.rtx-trade-table') as HTMLTableElement;
    const footer = container.querySelector('.rtx-trade-footer') as HTMLElement;
    expect(headerTable).toHaveAttribute('data-auto-arrange', 'true');
    expect(table).toHaveAttribute('data-auto-arrange', 'true');
    expect(table).toHaveAttribute('data-grid', 'true');
    expect(headerTable.style.tableLayout).toBe('fixed');
    expect(table.style.tableLayout).toBe('fixed');
    expect(table.querySelector('colgroup col')?.getAttribute('style')).toContain('%');
    expect(footer).toHaveAttribute('data-grid', 'true');
    expect(container.querySelector('tbody td')?.className).toContain('border-r');

    openTradeContextMenu(container);
    const autoArrangeItem = screen.getByRole('menuitem', { name: /Auto Arrange/i });
    const gridItem = screen.getByRole('menuitem', { name: /Grid/i });
    expect(autoArrangeItem.querySelector('svg')).not.toBeNull();
    expect(gridItem.querySelector('svg')).not.toBeNull();

    fireEvent.click(autoArrangeItem);
    fireEvent.click(gridItem);

    expect(localStorage.getItem(TRADE_AUTO_ARRANGE_STORAGE_KEY)).toBe('false');
    expect(localStorage.getItem(TRADE_GRID_STORAGE_KEY)).toBe('false');
    expect(headerTable).toHaveAttribute('data-auto-arrange', 'false');
    expect(table).toHaveAttribute('data-auto-arrange', 'false');
    expect(table).toHaveAttribute('data-grid', 'false');
    expect(headerTable.style.tableLayout).toBe('fixed');
    expect(table.style.tableLayout).toBe('fixed');
    expect(table.querySelector('colgroup col')?.getAttribute('style')).toContain('px');
    expect(footer).toHaveAttribute('data-grid', 'false');
    expect(container.querySelector('tbody td')?.className).not.toContain('border-r');
    expect(container.querySelector('thead th')?.className).not.toContain('border-r');

    // Keeps Deposit, Withdrawal, and Register as Signal disabled
    expect(screen.getByRole('menuitem', { name: 'Deposit' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Withdrawal' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Register as Signal' })).toHaveAttribute('aria-disabled', 'true');

    // Close context menu before testing keyboard shortcuts A and G on focused TradeTab
    fireEvent.keyDown(window, { key: 'Escape' });
    const tabRoot = container.querySelector('.rtx-trade-tab') as HTMLElement;
    fireEvent.keyDown(tabRoot, { key: 'a' });
    fireEvent.keyDown(tabRoot, { key: 'g' });
    expect(headerTable).toHaveAttribute('data-auto-arrange', 'true');
    expect(table).toHaveAttribute('data-auto-arrange', 'true');
    expect(table).toHaveAttribute('data-grid', 'true');
    expect(table.style.tableLayout).toBe('fixed');
    expect(table.querySelector('colgroup col')?.getAttribute('style')).toContain('%');
  });

  it('enables Market Value, Change %, and Magic Number columns (default hidden), renders live updates, and includes them in exports', async () => {
    vi.useFakeTimers();
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const capturedBlobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      if (blob instanceof Blob) capturedBlobs.push(blob);
      return 'blob:trade-report-test';
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      const { container } = render(
        <TradeTab
          positions={[
            makePosition({
              id: 5010,
              ticket: 5010,
              symbol: 'EURUSD',
              side: 'BUY',
              volume: 0.5,
              openPrice: 1.0,
              price_open: 1.0,
              currentPrice: 1.05,
              price_current: 1.05,
              contractSize: 100_000,
              magic_number: 778899,
            }) as never,
            makePosition({
              id: 5011,
              ticket: 5011,
              symbol: 'GBPUSD',
              side: 'BUY',
              volume: 1,
              openPrice: 1.2,
              price_open: 1.2,
              currentPrice: 1.14,
              price_current: 1.14,
              contractSize: 100_000,
              magic: 123,
            }) as never,
            makePosition({
              id: 5012,
              ticket: 5012,
              symbol: 'XAUUSD',
              side: 'BUY',
              volume: 1,
              openPrice: 2000,
              price_open: 2000,
              hasBackendCurrentPrice: false,
            }) as never,
          ]}
          account={null}
          onClosePosition={vi.fn()}
          onModifyPosition={vi.fn()}
          formatMoney={formatMoney}
          loading={false}
          error={null}
        />,
      );

      // Default hidden
      const thead = container.querySelector('thead')!;
      expect(within(thead).queryByText('Market Value')).toBeNull();
      expect(within(thead).queryByText('Change %')).toBeNull();
      expect(within(thead).queryByText('Magic Number')).toBeNull();

      // Enable via Columns menu
      openTradeContextMenu(container);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Columns' }));
      const marketValueItem = screen.getByRole('menuitem', { name: 'Market Value' });
      const changePercentItem = screen.getByRole('menuitem', { name: 'Change %' });
      const magicNumberItem = screen.getByRole('menuitem', { name: 'Magic Number' });
      expect(marketValueItem).not.toHaveAttribute('aria-disabled', 'true');
      expect(changePercentItem).not.toHaveAttribute('aria-disabled', 'true');
      expect(magicNumberItem).not.toHaveAttribute('aria-disabled', 'true');

      fireEvent.click(marketValueItem);
      fireEvent.click(changePercentItem);
      fireEvent.click(magicNumberItem);

      const savedCols = JSON.parse(localStorage.getItem(TRADE_COLUMN_STORAGE_KEY) ?? '{}');
      expect(savedCols.marketValue).toBe(true);
      expect(savedCols.changePercent).toBe(true);
      expect(savedCols.magicNumber).toBe(true);

      expect(within(thead).getByText('Market Value')).toBeInTheDocument();
      expect(within(thead).getByText('Change %')).toBeInTheDocument();
      expect(within(thead).getByText('Magic Number')).toBeInTheDocument();

      // Row 5010: 1.05 * 0.5 * 100_000 = 52 500.00, +5.00 %, magic 778899
      expect(screen.getByTitle('Market Value: 52 500.00')).toHaveTextContent('52 500.00');
      const posChange = screen.getByTitle('Change %: 5.00 %');
      expect(posChange).toHaveTextContent('5.00 %');
      expect(posChange.className).toContain('text-profit');
      expect(screen.getByTitle('Magic Number: 778899')).toHaveTextContent('778899');

      // Row 5011: 1.14 * 1 * 100_000 = 114 000.00, -5.00 %, magic 123
      expect(screen.getByTitle('Market Value: 114 000.00')).toHaveTextContent('114 000.00');
      const negChange = screen.getByTitle('Change %: -5.00 %');
      expect(negChange).toHaveTextContent('-5.00 %');
      expect(negChange.className).toContain('text-loss');
      expect(screen.getByTitle('Magic Number: 123')).toHaveTextContent('123');

      // Row 5012: missing contractSize & no live currentPrice -> — and magic '-'
      expect(screen.getByTitle('Magic Number: -')).toHaveTextContent('-');

      // Live quote update refreshes Market Value and Change %
      act(() => {
        setLiveQuote({ symbol: 'EURUSD', bid: 1.1, ask: 1.1002 });
        vi.advanceTimersByTime(150);
      });
      expect(screen.getByTitle('Market Value: 55 000.00')).toHaveTextContent('55 000.00');
      expect(screen.getByTitle('Change %: 10.00 %')).toHaveTextContent('10.00 %');

      // Export HTML includes Market Value, Change %, Magic Number
      fireEvent.click(screen.getByRole('menuitem', { name: 'Report' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'HTML (Internet Explorer)' }));
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(capturedBlobs).toHaveLength(1);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      clickSpy.mockRestore();
      vi.useRealTimers();
    }
    const htmlReport = await capturedBlobs[0].text();
    expect(htmlReport).toContain('<th>Market Value</th>');
    expect(htmlReport).toContain('<th>Change %</th>');
    expect(htmlReport).toContain('<th>Magic Number</th>');
    expect(htmlReport).toContain('55 000.00');
    expect(htmlReport).toContain('10.00 %');
    expect(htmlReport).toContain('778899');
  });
});
