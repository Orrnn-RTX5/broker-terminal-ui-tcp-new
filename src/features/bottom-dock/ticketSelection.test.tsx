// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTradeHistoryRequestCache, tradeGatewayApi } from '../../api/tradeGateway';
import { getTradeWebSocketClient } from '../../api/tradeSocket';
import type { ToolboxTradePosition } from '../../hooks/useToolboxTradeData';
import { resetTerminalHistorySession } from '../../services/terminalHistory';
import { useAppStore } from '../../store/useAppStore';
import { HistoryTab } from './history/HistoryTab';
import { PendingOrdersPanel } from './trade/PendingOrdersPanel';
import { TradeTable } from './trade/TradeTable';
import { DEFAULT_TRADE_COLUMN_WIDTHS, TRADE_COLUMN_DEFS } from './trade/tradeTabModel';

const selectElementText = (element: HTMLElement): void => {
  const selection = window.getSelection();
  expect(selection).not.toBeNull();
  const range = document.createRange();
  range.selectNodeContents(element);
  selection!.removeAllRanges();
  selection!.addRange(range);
};

const clearTextSelection = (): void => {
  window.getSelection()?.removeAllRanges();
};

const expectCopyableWithNormalCursor = (cell: HTMLElement): void => {
  expect(cell).toHaveClass('rtx-cell-selectable', 'select-text', 'cursor-default');
  expect(cell).not.toHaveClass('cursor-text');
};

const expectNonCopyableCell = (cell: HTMLElement): void => {
  expect(cell).not.toHaveClass('rtx-cell-selectable');
  expect(cell).not.toHaveClass('select-text');
};

const confirmedPosition = (ticket: number): ToolboxTradePosition => ({
  id: ticket,
  ticket,
  symbol: 'XAUUSD',
  side: 'BUY',
  volume: 0.01,
  price_open: 3646.67,
  openPrice: 3646.67,
  price_current: 3638.6,
  profit: -8.07,
  hasBackendProfit: true,
  hasBackendCurrentPrice: true,
  price_sl: 0,
  price_tp: 0,
  sl: 0,
  tp: 0,
  time_create: '2026-12-04T12:19:14Z',
  time_update: '2026-12-04T12:25:00Z',
} as ToolboxTradePosition);

const createTradeTableProps = (
  positions: ToolboxTradePosition[],
): ComponentProps<typeof TradeTable> => ({
  account: {
    currency: 'USD',
    balance: 183720.4,
    equity: 183616.95,
    margin: 474.05,
    freeMargin: 183142.9,
    marginLevel: 38733.67,
    unrealizedPL: -103.45,
  } as unknown as ComponentProps<typeof TradeTable>['account'],
  columnWidths: DEFAULT_TRADE_COLUMN_WIDTHS,
  displayedLivePositions: positions,
  metricsPositions: positions.filter((position) => !position.placementState),
  metricsNow: 0,
  totalSwap: 0,
  totalCommission: 0,
  openCount: positions.length,
  formatMarginLevel: (value) => String(value),
  error: null,
  footerCloseColumnWidth: '32px',
  footerMetricMenuOpen: false,
  footerProfitColumnWidth: '92px',
  formatMoney: (value) => Number(value ?? 0).toFixed(2),
  formatTradeLevel: (value) => (Number(value) > 0 ? String(value) : '-'),
  formatTradePoints: () => '10',
  formatTradePrice: (value) => String(value),
  formatTradeTime: (value) => String(value ?? '-'),
  formatTradeVolume: (position) => position.volume,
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

describe('Symbol, Ticket, and Time text selection across bottom-dock tables', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearTextSelection();
    resetTerminalHistorySession();
    clearTradeHistoryRequestCache();
    useAppStore.getState().reset();
  });

  afterEach(() => {
    clearTextSelection();
    cleanup();
    useAppStore.getState().reset();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('enables selection with normal cursor only on Symbol, Ticket, and Time cells in TradeTable', () => {
    const props = createTradeTableProps([confirmedPosition(39125918)]);
    const view = render(<TradeTable {...props} />);
    const row = view.container.querySelector('tbody tr.rtx-trade-row') as HTMLTableRowElement;
    const cells = Array.from(row.querySelectorAll('td'));
    const symbolCell = within(row).getByTitle('Symbol: XAUUSD');
    const ticketCell = within(row).getByTitle('Ticket: 39125918');
    const openTimeCell = within(row).getByTitle('Open time: 2026-12-04T12:19:14Z');
    const updateTimeCell = within(row).getByTitle('Last update: 2026-12-04T12:25:00Z');
    const volumeCell = within(row).getByTitle('Volume: 0.01 lots');

    const copyableSet = new Set([symbolCell, ticketCell, openTimeCell, updateTimeCell]);
    for (const cell of copyableSet) {
      expectCopyableWithNormalCursor(cell);
    }
    for (const cell of cells) {
      if (copyableSet.has(cell)) continue;
      expectNonCopyableCell(cell);
    }

    // Double-clicking Symbol, Ticket, or Time cells must not open Modify Position.
    for (const cell of copyableSet) {
      fireEvent.doubleClick(cell);
    }
    expect(props.openModifyPosition).not.toHaveBeenCalled();

    // Double-clicking non-copyable cells still opens Modify Position.
    fireEvent.doubleClick(volumeCell);
    expect(props.openModifyPosition).toHaveBeenCalledTimes(1);

    // Right-clicking with selected text inside Symbol/Ticket/Time leaves native Copy unblocked.
    for (const cell of [symbolCell, ticketCell, openTimeCell]) {
      selectElementText(cell);
      fireEvent.contextMenu(cell);
    }
    expect(props.handleTradeContextMenu).not.toHaveBeenCalled();

    // Right-clicking without active text selection still opens the custom Trade context menu.
    clearTextSelection();
    fireEvent.contextMenu(ticketCell);
    expect(props.handleTradeContextMenu).toHaveBeenCalledTimes(1);
  });

  it('does not mark provisional pending-placement cells as selectable', () => {
    const provisional = {
      ...confirmedPosition(-1001),
      placementState: 'processing',
      clientOrderId: 'order-1',
    } as ToolboxTradePosition;
    const props = createTradeTableProps([provisional]);
    const view = render(<TradeTable {...props} />);
    const row = view.container.querySelector('tbody tr.rtx-trade-row') as HTMLTableRowElement;
    for (const cell of Array.from(row.querySelectorAll('td'))) {
      expectNonCopyableCell(cell);
    }
  });

  it('enables selection with normal cursor only on Ticket, Symbol, and populated Expiry cells in PendingOrdersPanel', () => {
    act(() => {
      useAppStore.setState({
        orders: [
          {
            ticket: 34671,
            symbol: 'XAUUSD',
            type: 'BUY_LIMIT',
            side: 'BUY',
            volume: 0.01,
            price: 3600,
            sl: 0,
            tp: 0,
            expiry: 1796400000,
            status: 'PENDING',
          } as never,
          {
            ticket: 34672,
            symbol: 'EURUSD',
            type: 'SELL_LIMIT',
            side: 'SELL',
            volume: 0.05,
            price: 1.09,
            sl: 0,
            tp: 0,
            expiry: 0,
            status: 'PENDING',
          } as never,
        ],
      });
    });

    const onModify = vi.fn();
    const onParentContextMenu = vi.fn();
    render(
      <div onContextMenu={onParentContextMenu}>
        <PendingOrdersPanel onModifyOrder={onModify} onCancelOrder={vi.fn()} />
      </div>,
    );

    const rowWithExpiry = screen.getByText('34671').closest('tr')!;
    const cellsWithExpiry = Array.from(rowWithExpiry.querySelectorAll('td'));
    const ticketCell = cellsWithExpiry[0];
    const symbolCell = cellsWithExpiry[1];
    const typeCell = cellsWithExpiry[2];
    const expiryCell = cellsWithExpiry[9];

    expectCopyableWithNormalCursor(ticketCell);
    expectCopyableWithNormalCursor(symbolCell);
    expectCopyableWithNormalCursor(expiryCell);
    expectNonCopyableCell(typeCell);

    const rowWithoutExpiry = screen.getByText('34672').closest('tr')!;
    const emptyExpiryCell = Array.from(rowWithoutExpiry.querySelectorAll('td'))[9];
    expectNonCopyableCell(emptyExpiryCell);

    fireEvent.doubleClick(ticketCell);
    fireEvent.doubleClick(symbolCell);
    fireEvent.doubleClick(expiryCell);
    expect(onModify).not.toHaveBeenCalled();

    fireEvent.doubleClick(typeCell);
    expect(onModify).toHaveBeenCalledTimes(1);

    selectElementText(symbolCell);
    fireEvent.contextMenu(symbolCell);
    expect(onParentContextMenu).not.toHaveBeenCalled();

    clearTextSelection();
    fireEvent.contextMenu(symbolCell);
    expect(onParentContextMenu).toHaveBeenCalledTimes(1);
  });

  it('enables selection with normal cursor only on Open Time, Symbol, Ticket, and Close Time in HistoryTab', async () => {
    useAppStore.setState({
      accountId: '200034',
      account: {
        balance: 10000,
        equity: 10000,
        margin: 0,
        freeMargin: 10000,
        unrealizedPL: 0,
        marginLevel: 0,
        currency: 'USD',
        leverage: 100,
        hasBackendBalance: true,
      },
    });
    vi.spyOn(tradeGatewayApi, 'getHistoryDataSet').mockResolvedValue({
      positions: [
        {
          id: 99125001,
          positionId: 99125001,
          dealTicket: 99125001,
          symbol: 'XAUUSD',
          side: 'buy',
          type: 'entry_out',
          volume: 0.01,
          openPrice: 3640,
          closePrice: 3645,
          profit: 5,
          openTime: '2026-12-04T10:00:00Z',
          closeTime: '2026-12-04T11:00:00Z',
          historySource: 'position',
        } as never,
      ],
      deals: [],
      orders: [],
      errors: { positions: null, deals: null, orders: null },
    });
    vi.spyOn(tradeGatewayApi, 'getBalanceHistory').mockResolvedValue([
      {
        id: 'BAL-5001',
        type: 'deposit',
        amount: 1000,
        time: Math.floor(Date.parse('2026-12-04T09:00:00Z') / 1000),
        status: 'COMPLETED',
        comment: 'Initial deposit',
      } as never,
    ]);
    vi.spyOn(getTradeWebSocketClient(), 'subscribe').mockImplementation(() => () => {});

    render(<HistoryTab active formatMoney={(v) => Number(v ?? 0).toFixed(2)} />);

    const tradeTicketCell = await waitFor(() => screen.getByTitle('Ticket: 99125001'));
    const tradeRow = tradeTicketCell.closest('tr')!;
    const openTimeCell = within(tradeRow).getByTitle(/^Open time:/);
    const symbolCell = within(tradeRow).getByTitle('Symbol: XAUUSD');
    const closeTimeCell = within(tradeRow).getByTitle(/^Close time:/);
    const profitCell = within(tradeRow).getByTitle(/^Profit:/);

    expectCopyableWithNormalCursor(openTimeCell);
    expectCopyableWithNormalCursor(symbolCell);
    expectCopyableWithNormalCursor(tradeTicketCell);
    expectCopyableWithNormalCursor(closeTimeCell);
    expectNonCopyableCell(profitCell);

    const balanceTicketCell = await waitFor(() => screen.getByTitle('Ticket: BAL-5001'));
    const balanceRow = balanceTicketCell.closest('tr')!;
    const balanceCells = Array.from(balanceRow.querySelectorAll('td'));
    expectCopyableWithNormalCursor(balanceCells[0]); // Time
    expectNonCopyableCell(balanceCells[1]); // Placeholder Symbol (—)
    expectCopyableWithNormalCursor(balanceTicketCell); // Ticket

    // Right-clicking selected history text allows browser Copy instead of opening custom context menu.
    selectElementText(openTimeCell);
    fireEvent.contextMenu(openTimeCell);
    expect(screen.queryByRole('menu')).toBeNull();

    // Right-clicking without selection still opens History context menu.
    clearTextSelection();
    fireEvent.contextMenu(openTimeCell);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('defines explicit vendor-prefixed user-select: text and normal cursor: default CSS for .rtx-cell-selectable', () => {
    const indexCss = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    expect(indexCss).toMatch(/\.rtx-cell-selectable\s*\{[^}]*user-select:\s*text;[^}]*-webkit-user-select:\s*text;[^}]*cursor:\s*default;/);
    expect(indexCss).not.toMatch(/\.rtx-cell-selectable[^{]*\{[^}]*cursor:\s*text;/);
  });
});
