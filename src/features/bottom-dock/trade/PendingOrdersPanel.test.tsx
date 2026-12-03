import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppStore, type Order } from '../../../store/useAppStore';
import { setToken, removeToken } from '../../../api/client';
import { PendingOrdersPanel, toPendingOrderView } from './PendingOrdersPanel';

vi.mock('../../../store/useConfirmStore', () => ({
  useConfirmStore: {
    getState: () => ({
      showConfirm: vi.fn().mockResolvedValue(true),
    }),
  },
}));

// Real backend row shape: GET /api/v2/orders/pending/{login} (handlers/pending.go:
// ticket/account_login/symbol/type/volume/price(_decimal)/price_sl/price_tp/
// sl_decimal/tp_decimal/status/time_setup/state_version/time_expiry/...).
const BACKEND_ROWS = [
  {
    ticket_text: '34671', execution_owner: 'internal_fix',
    ticket: 34671, account_login: 200313, symbol: 'BTCUSD',
    type: 'buy_limit', volume: 0.01, price: 81754.9,
    price_decimal: '81754.9', sl_decimal: null, tp_decimal: null,
    price_limit_decimal: null, status: 'pending', time_setup: 1792418000,
    state_version: '1', exact_modify_available: false,
    price_limit: null, trigger_phase: null, trigger_phase_version: null,
  },
  {
    ticket_text: '34672', execution_owner: 'internal_fix',
    ticket: 34672, account_login: 200313, symbol: 'EURUSD',
    type: 'sell_stop', volume: 0.02, price: 1.0845,
    price_decimal: '1.0845', sl_decimal: '1.0900', tp_decimal: '1.0800',
    price_sl: 1.09, price_tp: 1.08,
    price_limit_decimal: null, status: 'pending', time_setup: 1792418100,
    time_expiry: 1792504500, state_version: '2', exact_modify_available: false,
    price_limit: null, trigger_phase: null, trigger_phase_version: null,
  },
];

const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

type RuntimeConfigWindow = Window & { __RTX_RUNTIME_CONFIG__?: unknown };

describe('PendingOrdersPanel (real store + backend shapes)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse([])));
    localStorage.clear();
    sessionStorage.clear();
    removeToken();
    setToken('test-access-token');
    (window as RuntimeConfigWindow).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', API_HOST: 'https://broker.example', WS_HOST: 'wss://broker.example',
      BROKER_ID: 'Fixture', DEFAULT_MT5_SERVER: 'Fixture-Live',
    };
    localStorage.setItem('server_url', 'https://broker.example');
    localStorage.setItem('broker_id', 'Fixture');
    act(() => {
      useAppStore.getState().setOrders(BACKEND_ROWS as unknown as Order[]);
      useAppStore.setState({ accountId: '200313' });
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    removeToken();
    delete (window as RuntimeConfigWindow).__RTX_RUNTIME_CONFIG__;
    act(() => {
      useAppStore.getState().setOrders([]);
    });
  });

  it('maps backend rows to views without mirrored logic', () => {
    const view = toPendingOrderView(BACKEND_ROWS[0] as unknown as Record<string, unknown>);
    expect(view).toMatchObject({
      ticket: 34671, symbol: 'BTCUSD', orderType: 'buy_limit', side: 'BUY',
      volume: 0.01, price: 81754.9, sl: 0, tp: 0, status: 'pending',
    });
    const sell = toPendingOrderView(BACKEND_ROWS[1] as unknown as Record<string, unknown>);
    expect(sell).toMatchObject({ ticket: 34672, side: 'SELL', sl: 1.09, tp: 1.08, expiry: 1792504500 });
    expect(toPendingOrderView({})).toBeNull();
  });

  it('lists live pending orders with modify/cancel actions', () => {
    const onModify = vi.fn();
    const onCancel = vi.fn();
    render(<PendingOrdersPanel onModifyOrder={onModify} onCancelOrder={onCancel} />);

    expect(screen.getByText('34671')).toBeTruthy();
    expect(screen.getByText('34672')).toBeTruthy();
    expect(screen.getByText('BUY LIMIT')).toBeTruthy();
    expect(screen.getByText('SELL STOP')).toBeTruthy();
    expect(screen.queryByText('buy_limit')).toBeNull();
    expect(screen.queryByText('sell_stop')).toBeNull();

    const row = screen.getByText('34671').closest('tr')!;
    fireEvent.click(row.querySelectorAll('button')[0]);
    expect(onModify).toHaveBeenCalledTimes(1);
    expect(onModify.mock.calls[0][0]).toMatchObject({ ticket: 34671, symbol: 'BTCUSD', side: 'BUY' });

    fireEvent.click(row.querySelectorAll('button')[1]);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(34671);
  });

  it('cancel-all cancels each resting order then refreshes from the backend', async () => {
    const onModify = vi.fn();
    const onCancel = vi.fn().mockResolvedValue(undefined);

    render(<PendingOrdersPanel onModifyOrder={onModify} onCancelOrder={onCancel} />);
    fireEvent.click(screen.getByText('Cancel All'));

    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledTimes(2);
    });
    expect(onCancel).toHaveBeenNthCalledWith(1, 34671);
    expect(onCancel).toHaveBeenNthCalledWith(2, 34672);
    // Refresh: the panel re-reads the list and replaces store rows.
    await waitFor(() => {
      expect(useAppStore.getState().orders).toEqual([]);
    });
  });

  it('single-row cancel refreshes from the backend and surfaces failures', async () => {
    const onModify = vi.fn();
    const onCancel = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(<PendingOrdersPanel onModifyOrder={onModify} onCancelOrder={onCancel} />);
    const row = screen.getByText('34671').closest('tr')!;
    fireEvent.click(row.querySelectorAll('button')[1]);

    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledWith(34671);
    });
    await waitFor(() => {
      expect(useAppStore.getState().orders).toEqual([]);
    });

    // A failing cancel shows a user-visible error and keeps the row.
    act(() => {
      useAppStore.getState().setOrders(BACKEND_ROWS as unknown as Order[]);
    });
    onCancel.mockRejectedValueOnce(new Error('broker refused cancel'));
    rerender(<PendingOrdersPanel onModifyOrder={onModify} onCancelOrder={onCancel} />);
    fireEvent.click(screen.getByText('34672').closest('tr')!.querySelectorAll('button')[1]);

    await waitFor(() => {
      expect(screen.getByText('broker refused cancel')).toBeTruthy();
    });
    expect(useAppStore.getState().orders).toHaveLength(2);
  });

  it('bulk cancel delegates once to the wired bulk handler (no per-ticket loop)', async () => {
    const onModify = vi.fn();
    const onCancel = vi.fn();
    const onCancelBulk = vi.fn().mockResolvedValue(undefined);

    render(
      <PendingOrdersPanel
        onModifyOrder={onModify}
        onCancelOrder={onCancel}
        onCancelBulkOrders={onCancelBulk}
      />,
    );
    fireEvent.click(screen.getByText('Cancel All'));

    await waitFor(() => {
      expect(onCancelBulk).toHaveBeenCalledTimes(1);
    });
    expect(onCancelBulk).toHaveBeenCalledWith([34671, 34672]);
    // No per-ticket fallback, no panel-local confirm path taken.
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('fallback bulk loop uses the no-confirm core, never the confirming single path', async () => {
    const onModify = vi.fn();
    const onCancel = vi.fn().mockResolvedValue(undefined);
    const onCancelNoConfirm = vi.fn().mockResolvedValue(undefined);

    render(
      <PendingOrdersPanel
        onModifyOrder={onModify}
        onCancelOrder={onCancel}
        onCancelOrderWithoutConfirm={onCancelNoConfirm}
      />,
    );
    fireEvent.click(screen.getByText('Cancel All'));

    await waitFor(() => {
      expect(onCancelNoConfirm).toHaveBeenCalledTimes(2);
    });
    expect(onCancelNoConfirm).toHaveBeenNthCalledWith(1, 34671);
    expect(onCancelNoConfirm).toHaveBeenNthCalledWith(2, 34672);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('shows the empty state when no pendings rest', () => {
    act(() => {
      useAppStore.getState().setOrders([]);
    });
    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={vi.fn()} />);
    expect(screen.getByText('No pending orders')).toBeTruthy();
  });

  it('portals segmented bulk actions into headerActionsHost and disables side actions when empty', () => {
    act(() => {
      useAppStore.getState().setOrders([BACKEND_ROWS[0]] as unknown as Order[]);
    });
    const host = document.createElement('div');
    document.body.appendChild(host);

    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={vi.fn()} headerActionsHost={host} />);

    const cancelBuysBtn = host.querySelector('.rtx-pending-bulk-btn--buy') as HTMLButtonElement | null;
    const cancelSellsBtn = host.querySelector('.rtx-pending-bulk-btn--sell') as HTMLButtonElement | null;
    const cancelAllBtn = host.querySelector('.rtx-pending-bulk-btn--all') as HTMLButtonElement | null;

    expect(cancelBuysBtn).not.toBeNull();
    expect(cancelBuysBtn?.disabled).toBe(false);
    expect(cancelSellsBtn).not.toBeNull();
    expect(cancelSellsBtn?.disabled).toBe(true);
    expect(cancelAllBtn).not.toBeNull();
    expect(cancelAllBtn?.disabled).toBe(false);

    host.remove();
  });

  it('formats underscored pending order types with spaces for display', () => {
    act(() => {
      useAppStore.getState().setOrders([
        { ...BACKEND_ROWS[0], ticket: 34673, type: 'SELL_LIMIT' },
        { ...BACKEND_ROWS[1], ticket: 34674, type: 'SELL_STOP_LIMIT' },
      ] as never);
    });
    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={vi.fn()} />);

    expect(screen.getByText('SELL LIMIT')).toBeTruthy();
    expect(screen.getByText('SELL STOP LIMIT')).toBeTruthy();
    expect(screen.queryByText('SELL_LIMIT')).toBeNull();
    expect(screen.queryByText('SELL_STOP_LIMIT')).toBeNull();
  });

  it('uses neutral button background without red fill on Cancel All and Cancel row buttons', () => {
    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={vi.fn()} />);

    const cancelAllBtn = document.querySelector('.rtx-pending-bulk-btn--all') as HTMLButtonElement | null;
    const cancelRowBtn = document.querySelector('.rtx-pending-row-btn--cancel') as HTMLButtonElement | null;

    expect(cancelAllBtn).not.toBeNull();
    expect(cancelAllBtn?.className).toContain('bg-zinc-800/75');
    expect(cancelAllBtn?.className).toContain('border-zinc-700/80');
    expect(cancelAllBtn?.className).not.toContain('bg-[#ff5858]/15');
    expect(cancelAllBtn?.className).not.toContain('border-[#ff5858]/50');

    expect(cancelRowBtn).not.toBeNull();
    expect(cancelRowBtn?.className).toContain('bg-zinc-800/80');
    expect(cancelRowBtn?.className).toContain('border-zinc-600/60');
    expect(cancelRowBtn?.className).not.toContain('bg-[#ff5858]/15');
    expect(cancelRowBtn?.className).not.toContain('border-[#ff5858]/50');
  });

  it('per-row Cancel stops row selection propagation and awaits confirm before invoking cancel for that ticket', async () => {
    const onCancel = vi.fn().mockImplementation(async (ticket: number) => {
      const ok = await Promise.resolve(ticket === 34671);
      if (!ok) return;
    });
    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={onCancel} />);

    const row = screen.getByText('34671').closest('tr')!;
    const cancelBtn = row.querySelector('button.rtx-pending-row-btn--cancel') as HTMLButtonElement;
    expect(cancelBtn.dataset.ticket).toBe('34671');
    expect(row.getAttribute('aria-selected')).toBe('false');

    fireEvent.click(cancelBtn);

    expect(row.getAttribute('aria-selected')).toBe('false');
    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledTimes(1);
    });
    expect(onCancel).toHaveBeenCalledWith(34671);
  });

  it('renders Current Price column using live market Ask for BUY and Bid for SELL', () => {
    act(() => {
      useAppStore.setState({
        ticks: {
          BTCUSD: { symbol: 'BTCUSD', bid: 81750.0, ask: 81752.5, spread: 2.5, timestamp: 1 },
          EURUSD: { symbol: 'EURUSD', bid: 1.0840, ask: 1.0842, spread: 2, timestamp: 1, digits: 4 },
        },
      });
    });

    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={vi.fn()} />);

    expect(screen.getByText('Current Price')).toBeTruthy();
    const buyRow = screen.getByText('34671').closest('tr')!;
    const sellRow = screen.getByText('34672').closest('tr')!;
    expect(buyRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('81752.5');
    expect(sellRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('1.0840');
  });

  it('opens modify pending order on row double-click while stopping double-click on action cells (T1777)', () => {
    const onModify = vi.fn();
    render(<PendingOrdersPanel onModifyOrder={onModify} onCancelOrder={vi.fn()} />);

    const row = screen.getByText('34671').closest('tr')!;
    fireEvent.doubleClick(row);
    expect(row.getAttribute('aria-selected')).toBe('true');
    expect(onModify).toHaveBeenCalledTimes(1);
    expect(onModify).toHaveBeenCalledWith(expect.objectContaining({ ticket: 34671, symbol: 'BTCUSD' }));

    onModify.mockClear();
    const cancelCell = row.querySelector('button.rtx-pending-row-btn--cancel')!.closest('td')!;
    fireEvent.doubleClick(cancelCell);
    expect(onModify).not.toHaveBeenCalled();
  });

  it('updates Current Price for the matching symbol tick without disturbing unrelated rows (W3-9c)', () => {
    act(() => {
      useAppStore.setState({
        ticks: {
          BTCUSD: { symbol: 'BTCUSD', bid: 81750.0, ask: 81752.5, spread: 2.5, timestamp: 1 },
          EURUSD: { symbol: 'EURUSD', bid: 1.0840, ask: 1.0842, spread: 2, timestamp: 1, digits: 4 },
        },
      });
    });

    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={vi.fn()} />);

    const buyRow = screen.getByText('34671').closest('tr')!;
    const sellRow = screen.getByText('34672').closest('tr')!;
    expect(buyRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('81752.5');
    expect(sellRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('1.0840');

    act(() => {
      useAppStore.getState().setTicks({
        ...useAppStore.getState().ticks,
        GBPUSD: { symbol: 'GBPUSD', bid: 1.2500, ask: 1.2502, spread: 2, timestamp: 2, digits: 4 },
      });
    });
    expect(buyRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('81752.5');
    expect(sellRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('1.0840');

    act(() => {
      useAppStore.getState().setTicks({
        ...useAppStore.getState().ticks,
        EURUSD: { symbol: 'EURUSD', bid: 1.0845, ask: 1.0847, spread: 2, timestamp: 3, digits: 4 },
      });
    });
    expect(buyRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('81752.5');
    expect(sellRow.querySelector('.rtx-pending-cell--current-price')?.textContent).toBe('1.0845');
  });

  it('disables Modify, Cancel, bulk cancel, and row double-click when readOnly is true (Wave UI-9)', () => {
    const onModify = vi.fn();
    const onCancel = vi.fn();
    render(<PendingOrdersPanel readOnly onModifyOrder={onModify} onCancelOrder={onCancel} />);

    const row = screen.getByText('34671').closest('tr')!;
    fireEvent.doubleClick(row);
    expect(onModify).not.toHaveBeenCalled();

    const modifyBtn = row.querySelector('button.rtx-pending-row-btn--modify') as HTMLButtonElement;
    const cancelBtn = row.querySelector('button.rtx-pending-row-btn--cancel') as HTMLButtonElement;
    const cancelAllBtn = document.querySelector('.rtx-pending-bulk-btn--all') as HTMLButtonElement;
    expect(modifyBtn).toBeDisabled();
    expect(cancelBtn).toBeDisabled();
    expect(cancelAllBtn).toBeDisabled();

    fireEvent.click(cancelBtn);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('formats pending order expiry in MT5 YYYY.MM.DD HH:MM:SS format (BUG-0156)', () => {
    render(<PendingOrdersPanel onModifyOrder={vi.fn()} onCancelOrder={vi.fn()} />);

    const expectedDate = new Date(1792504500 * 1000);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const expectedText = `${expectedDate.getFullYear()}.${pad2(expectedDate.getMonth() + 1)}.${pad2(expectedDate.getDate())} ${pad2(expectedDate.getHours())}:${pad2(expectedDate.getMinutes())}:${pad2(expectedDate.getSeconds())}`;

    const gtcRow = screen.getByText('34671').closest('tr')!;
    const datedRow = screen.getByText('34672').closest('tr')!;
    expect(datedRow.textContent).toContain(expectedText);
    expect(datedRow.textContent).not.toMatch(/\b(AM|PM)\b/);
    expect(gtcRow.querySelectorAll('td')[9]?.textContent).toBe('—');
  });
});
