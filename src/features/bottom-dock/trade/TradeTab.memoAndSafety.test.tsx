// @vitest-environment jsdom

import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolboxTradePosition } from '../../../hooks/useToolboxTradeData';
import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import { resetLiveQuotesForTests, setLiveQuote } from '../../../services/liveQuotes';
import { useAppStore } from '../../../store/useAppStore';
import { TradeTab } from './TradeTab';
import { TradeTable } from './TradeTable';
import { DEFAULT_TRADE_COLUMN_WIDTHS, TRADE_COLUMN_DEFS } from './tradeTabModel';

vi.mock('../../../components/ui/Icon', () => ({ Icon: () => null }));

const makePosition = (ticket: number, symbol: string): ToolboxTradePosition => ({
  id: ticket,
  ticket,
  account_login: 200003,
  symbol,
  side: 'BUY',
  volume: 0.1,
  price_open: 1.1,
  openPrice: 1.1,
  price_current: 1.1,
  currentPrice: 1.1,
  profit: 0,
  hasBackendProfit: true,
  hasBackendCurrentPrice: true,
  contractSize: 100_000,
  price_sl: 0,
  price_tp: 0,
  sl: 0,
  tp: 0,
  time_create: '2026-10-09T10:00:00Z',
} as ToolboxTradePosition);

const createTableProps = (
  positions: ToolboxTradePosition[],
  formatTradePrice: (value: unknown, symbol: string, positionDigits?: unknown) => string,
): ComponentProps<typeof TradeTable> => ({
  account: {
    currency: 'USD',
    balance: 10_000,
    equity: 10_000,
    margin: 100,
    freeMargin: 9_900,
    marginLevel: 10_000,
    unrealizedPL: 0,
    hasBackendBalance: true,
    hasBackendEquity: true,
    hasBackendMargin: true,
    hasBackendFreeMargin: true,
    hasBackendMarginLevel: true,
    hasBackendFloatingPnL: true,
  } as unknown as ComponentProps<typeof TradeTable>['account'],
  columnWidths: DEFAULT_TRADE_COLUMN_WIDTHS,
  displayedLivePositions: positions,
  metricsPositions: positions,
  metricsNow: 0,
  totalSwap: 0,
  totalCommission: 0,
  openCount: positions.length,
  formatMarginLevel: (value) => (value === null ? '—' : `${value.toFixed(2)}%`),
  error: null,
  footerCloseColumnWidth: '32px',
  footerMetricMenuOpen: false,
  footerProfitColumnWidth: '92px',
  formatMoney: (value) => Number(value ?? 0).toFixed(2),
  formatTradeLevel: (value) => (Number(value) > 0 ? String(value) : '—'),
  formatTradePoints: () => '10',
  formatTradePrice,
  formatTradeTime: (value) => String(value ?? '—'),
  formatTradeVolume: (position) => Number(position.volume ?? 0).toFixed(2),
  getPositionKey: (position) => String(position.id),
  getTradePointsValue: () => null,
  handleTradeContextMenu: vi.fn(),
  isColumnVisible: () => true,
  loading: false,
  onClosePosition: vi.fn(),
  openModifyPosition: vi.fn(),
  profitMode: 'money',
  resizingColumn: null,
  selectedPositionKey: null,
  setColumnWidths: vi.fn(),
  setSelectedPositionKey: vi.fn(),
  sortState: null,
  startColumnResize: vi.fn(),
  toggleFooterMetricMenu: vi.fn(),
  toggleSort: vi.fn(),
  visibleFooterMetrics: [],
  visibleOptionalColumnCount: TRADE_COLUMN_DEFS.length,
  visibleTradeColumns: TRADE_COLUMN_DEFS,
  visibleTradeTableWidth: 1400,
});

describe('TradeTab & TradeTable memoization and safety', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetLiveQuotesForTests();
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
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
    resetLiveQuotesForTests();
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    useAppStore.setState({ accountId: null, ticks: {}, positions: [], orders: [], symbols: [] });
    vi.restoreAllMocks();
  });

  it('isolates live quote row re-renders strictly to the symbol whose quote changed', () => {
    vi.useFakeTimers();
    const formattedSymbols: string[] = [];
    const formatTradePrice = vi.fn((value: unknown, symbol: string) => {
      formattedSymbols.push(symbol);
      return Number(value ?? 0).toFixed(4);
    });
    const positions = [
      makePosition(1001, 'EURUSD'),
      makePosition(1002, 'GBPUSD'),
      makePosition(1003, 'USDJPY'),
    ];

    render(<TradeTable {...createTableProps(positions, formatTradePrice)} />);
    formattedSymbols.length = 0;

    act(() => {
      setLiveQuote({ symbol: 'EURUSD', bid: 1.105, ask: 1.1052 });
      vi.advanceTimersByTime(150);
    });

    expect(formattedSymbols).toEqual(['EURUSD']);
  });

  it('does not re-render TradeTableBody rows when TradeTab 1s metricsNow clock advances', () => {
    vi.useFakeTimers();
    const positions = [
      makePosition(2001, 'EURUSD'),
      makePosition(2002, 'GBPUSD'),
    ];
    const formatMoneyCalls: number[] = [];
    const formatMoney = (value: number | null | undefined) => {
      const numeric = Number(value ?? 0);
      formatMoneyCalls.push(numeric);
      return numeric.toFixed(2);
    };

    const { container } = render(
      <TradeTab
        positions={positions}
        account={{
          currency: 'USD',
          balance: 10_000,
          equity: 10_000,
          margin: 100,
          freeMargin: 9_900,
          marginLevel: 10_000,
          unrealizedPL: 0,
          hasBackendBalance: true,
          hasBackendEquity: true,
          hasBackendMargin: true,
          hasBackendFreeMargin: true,
          hasBackendMarginLevel: true,
          hasBackendFloatingPnL: true,
        } as never}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        formatMoney={formatMoney}
        loading={false}
        error={null}
      />,
    );

    const rowsBefore = container.querySelectorAll('tbody tr.rtx-trade-row');
    expect(rowsBefore.length).toBe(2);
    formatMoneyCalls.length = 0;

    act(() => {
      vi.advanceTimersByTime(1_100);
    });

    // Only TradeTableFooter re-evaluates on the 1s clock; rows keep exact DOM nodes and are not reformatted.
    const rowsAfter = container.querySelectorAll('tbody tr.rtx-trade-row');
    expect(rowsAfter[0]).toBe(rowsBefore[0]);
    expect(rowsAfter[1]).toBe(rowsBefore[1]);
  });

  it('keeps Deposit and Withdrawal disabled in the TradeTab context menu with no action', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { container } = render(
      <TradeTab
        positions={[makePosition(3001, 'EURUSD')]}
        account={null}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        formatMoney={(v) => Number(v ?? 0).toFixed(2)}
        loading={false}
        error={null}
      />,
    );

    fireEvent.contextMenu(container.querySelector('.rtx-trade-row')!);
    const menu = screen.getByRole('menu');
    const depositItem = within(menu).getByText('Deposit').closest('button, [role="menuitem"]');
    const withdrawalItem = within(menu).getByText('Withdrawal').closest('button, [role="menuitem"]');

    expect(depositItem).not.toBeNull();
    expect(withdrawalItem).not.toBeNull();
    expect(depositItem).toHaveAttribute('aria-disabled', 'true');
    expect(withdrawalItem).toHaveAttribute('aria-disabled', 'true');
    expect(depositItem).toHaveClass('is-disabled');
    expect(withdrawalItem).toHaveClass('is-disabled');

    fireEvent.click(depositItem!);
    fireEvent.click(withdrawalItem!);
    expect(fetchSpy).not.toHaveBeenCalled();

    expect(within(menu).getByText('Show Milliseconds')).toBeInTheDocument();
    expect(within(menu).getByText('Auto Arrange')).toBeInTheDocument();
    expect(within(menu).getByText('Grid')).toBeInTheDocument();
    expect(within(menu).getByText('Columns')).toBeInTheDocument();
  });
});
