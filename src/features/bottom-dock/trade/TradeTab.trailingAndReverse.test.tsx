// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TradeTab } from './TradeTab';
import { api } from '../../../services/api';
import { useAppStore } from '../../../store/useAppStore';
import { commitBrokerAccountSessionScope } from '../../../services/brokerSession';
import { CHART_POSITION_ACTION_EVENT, type ChartPositionActionDetail } from '../../../utils/chartTradeControls';
import { ORDER_FEEDBACK_EVENT } from '../../../contracts/terminalEvents';

const makePosition = (overrides: Record<string, unknown> = {}) => ({
  id: 2001,
  ticket: 2001,
  symbol: 'EURUSD',
  side: 'BUY',
  volume: 0.15,
  openPrice: 1.1,
  price_open: 1.1,
  price_current: 1.11,
  currentPrice: 1.11,
  hasBackendCurrentPrice: true,
  profit: 15,
  unrealizedPnL: 15,
  hasBackendProfit: true,
  openTime: '2026-09-21T10:00:00.000Z',
  time_create: '2026-09-21T10:00:00.000Z',
  sl: 0,
  tp: 0,
  swap: 0,
  commission: 0,
  ...overrides,
});

const renderTradeTab = (
  positions: Record<string, unknown>[] = [],
  account: Record<string, unknown> | null = null,
) => render(
  <TradeTab
    positions={positions as never}
    account={account as never}
    onClosePosition={vi.fn()}
    onModifyPosition={vi.fn()}
    formatMoney={(value) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—')}
    loading={false}
    error={null}
  />,
);

const openRowMenu = (ticketText: string) => {
  const row = screen.getByText(ticketText).closest('tr');
  expect(row).not.toBeNull();
  fireEvent.contextMenu(row!, { clientX: 120, clientY: 140 });
  return screen.getByRole('menu');
};

const openEmptyMenu = (container: HTMLElement) => {
  const tradeTab = container.querySelector('.rtx-trade-tab');
  expect(tradeTab).not.toBeNull();
  fireEvent.contextMenu(tradeTab!, { clientX: 120, clientY: 140 });
  return screen.getByRole('menu');
};

describe('TradeTab Trailing Stop Custom..., Reverse Position, and toFixed guards', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '777001',
      brokerId: 'Fixture',
      serverUrl: 'https://broker.example',
    });
    useAppStore.setState({ accountId: '777001', selectedSymbol: 'EURUSD', positions: [] });
  });

  afterEach(() => {
    cleanup();
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    useAppStore.setState({ accountId: null, selectedSymbol: '', positions: [] });
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('disables Trailing Stop cleanly when positions are empty or no target/active trail is available', () => {
    const { container, rerender } = renderTradeTab([]);
    const emptyMenu = openEmptyMenu(container);
    const trailingItem = within(emptyMenu).getByRole('menuitem', { name: 'Trailing Stop' });
    expect(trailingItem).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(trailingItem);
    expect(screen.queryByRole('menuitem', { name: 'Custom...' })).toBeNull();

    // Positions exist without trailing stop, right-clicking empty space keeps Trailing Stop disabled
    fireEvent.keyDown(document, { key: 'Escape' });
    rerender(
      <TradeTab
        positions={[makePosition() as never]}
        account={null}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        formatMoney={(value) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—')}
        loading={false}
        error={null}
      />,
    );
    const noTrailEmptyMenu = openEmptyMenu(container);
    expect(within(noTrailEmptyMenu).getByRole('menuitem', { name: 'Trailing Stop' })).toHaveAttribute('aria-disabled', 'true');

    // Position has an active trailing stop: empty-space menu enables Trailing Stop -> Delete All, disables Custom...
    fireEvent.keyDown(document, { key: 'Escape' });
    rerender(
      <TradeTab
        positions={[makePosition({ trailing_stop: 55 }) as never]}
        account={null}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        formatMoney={(value) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—')}
        loading={false}
        error={null}
      />,
    );
    const withTrailEmptyMenu = openEmptyMenu(container);
    const enabledTrailing = within(withTrailEmptyMenu).getByRole('menuitem', { name: 'Trailing Stop' });
    expect(enabledTrailing).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(enabledTrailing);
    expect(screen.getByRole('menuitem', { name: 'Delete All' })).toHaveAttribute('aria-disabled', 'false');
    expect(screen.getByRole('menuitem', { name: 'Custom...' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('validates and applies Trailing Stop Custom... points, handles failures, and closes on scope change', async () => {
    const modifySpy = vi.spyOn(api.positions, 'modifyPosition').mockResolvedValue({} as never);
    const refreshEvents: Event[] = [];
    const onRefresh = (e: Event) => refreshEvents.push(e);
    window.addEventListener('rtx:force-refresh-positions', onRefresh);

    try {
      renderTradeTab([makePosition({ id: 2001, trailing_stop: 120 })]);
      const menu = openRowMenu('2001');
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Trailing Stop' }));

      const customItem = await screen.findByRole('menuitem', { name: 'Custom...' });
      expect(customItem).toHaveAttribute('aria-disabled', 'false');
      expect(customItem).toHaveClass('is-checked');
      fireEvent.click(customItem);

      const dialog = await screen.findByRole('dialog', { name: 'Custom Trailing Stop' });
      const input = within(dialog).getByLabelText('Trailing Stop (points)') as HTMLInputElement;
      expect(input.value).toBe('120');

      // Invalid values must be rejected without hitting the API
      for (const bad of ['', '0', '-5', '12.5', '100001']) {
        fireEvent.change(input, { target: { value: bad } });
        fireEvent.submit(dialog);
        expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
        expect(modifySpy).not.toHaveBeenCalled();
      }

      // Valid integer submits trailing_stop and refreshes positions
      fireEvent.change(input, { target: { value: '250' } });
      fireEvent.submit(dialog);
      await waitFor(() => expect(modifySpy).toHaveBeenCalledWith(2001, { trailing_stop: 250, trailing_step: 0 }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Custom Trailing Stop' })).toBeNull());
      expect(refreshEvents).toHaveLength(1);

      // Failure keeps dialog open with alert and publishes order feedback
      modifySpy.mockRejectedValueOnce(new Error('Trailing stop rejected'));
      const feedbackEvents: Event[] = [];
      const onFeedback = (e: Event) => feedbackEvents.push(e);
      window.addEventListener(ORDER_FEEDBACK_EVENT, onFeedback);
      try {
        const menu2 = openRowMenu('2001');
        fireEvent.click(within(menu2).getByRole('menuitem', { name: 'Trailing Stop' }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Custom...' }));
        const dialog2 = await screen.findByRole('dialog', { name: 'Custom Trailing Stop' });
        fireEvent.change(within(dialog2).getByLabelText('Trailing Stop (points)'), { target: { value: '300' } });
        fireEvent.submit(dialog2);

        expect(await within(dialog2).findByRole('alert')).toHaveTextContent('Trailing stop rejected');
        expect(feedbackEvents.length).toBeGreaterThanOrEqual(1);
      } finally {
        window.removeEventListener(ORDER_FEEDBACK_EVENT, onFeedback);
      }

      // Scope change closes the Custom Trailing Stop dialog cleanly
      act(() => {
        commitBrokerAccountSessionScope({
          authenticated: true,
          accountId: '888002',
          brokerId: 'Fixture',
          serverUrl: 'https://broker.example',
        });
      });
      expect(screen.queryByRole('dialog', { name: 'Custom Trailing Stop' })).toBeNull();
    } finally {
      window.removeEventListener('rtx:force-refresh-positions', onRefresh);
    }
  });

  it('guards Reverse Position on valid ticket, symbol, side, volume, and live position state', () => {
    const dispatched: ChartPositionActionDetail[] = [];
    const onAction = (e: Event) => dispatched.push((e as CustomEvent<ChartPositionActionDetail>).detail);
    window.addEventListener(CHART_POSITION_ACTION_EVENT, onAction);

    try {
      const { container, rerender } = renderTradeTab([makePosition({ id: 2001, symbol: 'EURUSD', side: 'BUY', volume: 0.25 })]);

      // Empty-area menu disables Reverse Position
      const emptyMenu = openEmptyMenu(container);
      const disabledReverse = within(emptyMenu).getByRole('menuitem', { name: 'Reverse Position' });
      expect(disabledReverse).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(disabledReverse);
      expect(dispatched).toEqual([]);

      // Valid open row enables Reverse Position and dispatches reverse action with ticket + symbol
      const validMenu = openRowMenu('2001');
      const reverseItem = within(validMenu).getByRole('menuitem', { name: 'Reverse Position' });
      expect(reverseItem).toHaveAttribute('aria-disabled', 'false');
      fireEvent.click(reverseItem);
      expect(dispatched).toEqual([{ action: 'reverse', ticket: 2001, symbol: 'EURUSD' }]);

      // Invalid volume / side / symbol disables Reverse Position
      for (const badOverrides of [
        { id: 2002, ticket: 2002, volume: 0 },
        { id: 2003, ticket: 2003, volume: Number.NaN },
        { id: 2004, ticket: 2004, side: 'HOLD' },
        { id: 2005, ticket: 2005, symbol: '-' },
      ]) {
        rerender(
          <TradeTab
            positions={[makePosition(badOverrides) as never]}
            account={null}
            onClosePosition={vi.fn()}
            onModifyPosition={vi.fn()}
            formatMoney={(value) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—')}
            loading={false}
            error={null}
          />,
        );
        const badMenu = openRowMenu(String(badOverrides.ticket));
        const badReverse = within(badMenu).getByRole('menuitem', { name: 'Reverse Position' });
        expect(badReverse).toHaveAttribute('aria-disabled', 'true');
        fireEvent.click(badReverse);
      }
      expect(dispatched).toHaveLength(1);

      // Position disappears while menu is open -> Reverse Position becomes disabled and will not dispatch
      rerender(
        <TradeTab
          positions={[makePosition({ id: 2006, ticket: 2006, symbol: 'GBPUSD', side: 'SELL', volume: 0.1 }) as never]}
          account={null}
          onClosePosition={vi.fn()}
          onModifyPosition={vi.fn()}
          formatMoney={(value) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—')}
          loading={false}
          error={null}
        />,
      );
      const staleMenu = openRowMenu('2006');
      rerender(
        <TradeTab
          positions={[]}
          account={null}
          onClosePosition={vi.fn()}
          onModifyPosition={vi.fn()}
          formatMoney={(value) => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—')}
          loading={false}
          error={null}
        />,
      );
      const staleReverse = within(staleMenu).getByRole('menuitem', { name: 'Reverse Position' });
      expect(staleReverse).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(staleReverse);
      expect(dispatched).toHaveLength(1);
    } finally {
      window.removeEventListener(CHART_POSITION_ACTION_EVENT, onAction);
    }
  });

  it('guards toFixed against NaN, Infinity, and undefined volume or margin level values', () => {
    const { container } = renderTradeTab(
      [
        makePosition({ id: 3001, ticket: 3001, volume: Number.NaN }),
        makePosition({ id: 3002, ticket: 3002, volume: Infinity }),
        makePosition({ id: 3003, ticket: 3003, volume: undefined }),
      ],
      {
        balance: 1000,
        equity: 1000,
        margin: 100,
        freeMargin: 900,
        marginLevel: Number.NaN,
        hasBackendBalance: true,
        hasBackendEquity: true,
        hasBackendMargin: true,
        hasBackendFreeMargin: true,
      },
    );

    expect(screen.getAllByTitle('Volume: 0.00 lots')).toHaveLength(3);
    expect(container.textContent).not.toContain('NaN');
    expect(container.textContent).not.toContain('Infinity');
  });
});
