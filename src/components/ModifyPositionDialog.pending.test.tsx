import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markQuoteFeedActivity, clearQuoteFeedActivity } from '../store/quoteFeedActivity';
import type { Position } from '../store/useAppStore';

import { ModifyPositionDialog } from './ModifyPositionDialog';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';

// Live feed quotes for these symbols are stamped as alive (the SL/TP local check needs a feed stamp).
beforeEach(() => {
    clearQuoteFeedActivity();
    markQuoteFeedActivity('BTCUSD', Date.now());
});


const mocks = vi.hoisted(() => ({
  modifyPendingOrder: vi.fn(),
  getPendingOrders: vi.fn(),
  setOrders: vi.fn(),
  setPositions: vi.fn(),
  positions: [] as Position[],
  tick: {
    symbol: 'BTCUSD', bid: 81754.9, ask: 81755.1, spread: 2,
    timestamp: 1_797_341_377_000,
  },
}));

vi.mock('../store/useMarketDataStore', () => ({
  useCurrentTick: () => mocks.tick,
}));

vi.mock('../store/useAppStore', () => ({
  // Shared Market Watch tick source (useTick / resolveTickFromLookup).
  useTick: () => mocks.tick,
  resolveTickFromLookup: () => mocks.tick,
  useAppStore: {
    getState: () => ({
      ticks: mocks.tick ? { [mocks.tick.symbol]: mocks.tick } : {},
      tickLookup: {},
      positions: mocks.positions,
      accountId: '200313',
      setPositions: mocks.setPositions,
      setOrders: mocks.setOrders,
    }),
  },
}));

vi.mock('../services/api', () => ({
  default: {
    orders: {
      modifyPendingOrder: mocks.modifyPendingOrder,
      getPendingOrders: mocks.getPendingOrders,
    },
    positions: {
      closePosition: vi.fn(),
      modifyPosition: vi.fn(),
    },
  },
}));

const pendingPosition = {
  id: 34671,
  symbol: 'BTCUSD',
  side: 'BUY' as const,
  volume: 0.01,
  openPrice: 81754.9,
  sl: 0,
  tp: 0,
};

describe('ModifyPositionDialog pending-order', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.positions = [];
    mocks.modifyPendingOrder.mockResolvedValue({ ticket: 34671 });
    mocks.getPendingOrders.mockResolvedValue([]);
    localStorage.clear();
    sessionStorage.clear();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '200313',
      brokerId: 'broker-a',
      serverUrl: 'https://broker.example',
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('edits price/SL/TP/expiry and sends identity without comment or trailing fields', async () => {
    render(
      <ModifyPositionDialog
        isOpen
        onClose={() => {}}
        position={pendingPosition}
        kind="pending-order"
      />,
    );

    expect(screen.getByText('Modify Pending Order')).toBeTruthy();

    const priceInput = document.getElementById('modify-position-34671-price') as HTMLInputElement;
    const expiryInput = document.getElementById('modify-position-34671-expiry') as HTMLInputElement;
    expect(priceInput).toBeTruthy();
    expect(expiryInput).toBeTruthy();

    fireEvent.change(priceInput, { target: { value: '81700.5' } });
    fireEvent.change(expiryInput, { target: { value: '2030-01-01T12:00' } });

    const slInput = document.getElementById('modify-position-34671-sl') as HTMLInputElement;
    fireEvent.change(slInput, { target: { value: '81600' } });

    fireEvent.click(screen.getByRole('button', { name: /modify #34671/i }));

    await waitFor(() => {
      expect(mocks.modifyPendingOrder).toHaveBeenCalledTimes(1);
    });
    const [ticket, payload] = mocks.modifyPendingOrder.mock.calls[0] as [number, Record<string, unknown>];
    expect(ticket).toBe(34671);
    expect(payload.price).toBe(81700.5);
    expect(payload.price_sl).toBe(81600);
    // Identity UUID is attached by the API normalizer (covered in
    // endpoints.pending-order.test.ts), not by the dialog.
    expect(payload.comment).toBeUndefined();
    expect(payload.trailing_stop).toBeUndefined();
    expect(payload.trailing_step).toBeUndefined();
    expect(payload.time_in_force).toBe('GTD');
    expect(payload.expiry).toBe(Math.floor(Date.parse('2030-01-01T12:00') / 1000));
  });

  it('refreshes the pending list from the backend after modify', async () => {
    mocks.getPendingOrders.mockResolvedValue([{ ticket: 34671, symbol: 'BTCUSD' }]);
    render(
      <ModifyPositionDialog
        isOpen
        onClose={() => {}}
        position={pendingPosition}
        kind="pending-order"
      />,
    );

    const submit = screen.getByRole('button', { name: /modify #34671/i });
    expect(submit).toBeDisabled();

    const priceInput = document.getElementById('modify-position-34671-price') as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: '81700.5' } });
    expect(submit).not.toBeDisabled();

    fireEvent.click(submit);

    await waitFor(() => {
      expect(mocks.getPendingOrders).toHaveBeenCalledWith(200313);
    });
    expect(mocks.setOrders).toHaveBeenCalledTimes(1);
  });

  it('enforces SL/TP, StopsLevel, and TickSize validation on pending-order modify', async () => {
    render(
      <ModifyPositionDialog
        isOpen
        onClose={() => {}}
        position={{
          ...pendingPosition,
          orderType: 'buy_limit',
          stopsLevel: 10,
          digits: 1,
          tickSize: 0.5,
        } as unknown as typeof pendingPosition}
        kind="pending-order"
      />,
    );

    const priceInput = document.getElementById('modify-position-34671-price') as HTMLInputElement;
    const slInput = document.getElementById('modify-position-34671-sl') as HTMLInputElement;
    const tpInput = document.getElementById('modify-position-34671-tp') as HTMLInputElement;

    // Off tick-grid price (step 0.5 at digits 1): 81700.3 is invalid
    fireEvent.change(priceInput, { target: { value: '81700.3' } });
    fireEvent.click(screen.getByRole('button', { name: /modify #34671/i }));
    await waitFor(() => {
      expect(screen.getByText(/price grid/i)).toBeTruthy();
    });
    expect(mocks.modifyPendingOrder).not.toHaveBeenCalled();

    // On-grid price violating StopsLevel (10 * 0.5 = 5.0 below Ask 81755.1 -> must be < 81750.1)
    fireEvent.change(priceInput, { target: { value: '81752.0' } });
    fireEvent.click(screen.getByRole('button', { name: /modify #34671/i }));
    await waitFor(() => {
      expect(screen.getByText(/Buy Limit price must be below Ask/i)).toBeTruthy();
    });
    expect(mocks.modifyPendingOrder).not.toHaveBeenCalled();

    // Valid price, but SL too close to entry (< 5.0 away)
    fireEvent.change(priceInput, { target: { value: '81700.0' } });
    fireEvent.change(slInput, { target: { value: '81698.0' } });
    fireEvent.change(tpInput, { target: { value: '81720.0' } });
    fireEvent.click(screen.getByRole('button', { name: /modify #34671/i }));
    await waitFor(() => {
      expect(screen.getByText(/Stop Loss must be below order price/i)).toBeTruthy();
    });
    expect(mocks.modifyPendingOrder).not.toHaveBeenCalled();
  });

  it('omits SL/TP points inputs and renders direct SL/TP price fields for pending orders', () => {
    render(
      <ModifyPositionDialog
        isOpen
        onClose={() => {}}
        position={{
          ...pendingPosition,
          digits: 1,
          openPrice: 81700.0,
          tp: 81710.0,
          sl: 81690.0,
        }}
        kind="pending-order"
      />,
    );

    expect(document.getElementById('modify-position-34671-sl-points')).toBeNull();
    expect(document.getElementById('modify-position-34671-tp-points')).toBeNull();
    expect((document.getElementById('modify-position-34671-sl') as HTMLInputElement).value).toBe('81690.0');
    expect((document.getElementById('modify-position-34671-tp') as HTMLInputElement).value).toBe('81710.0');
  });

  it('requires a positive price for pending modify', async () => {
    render(
      <ModifyPositionDialog
        isOpen
        onClose={() => {}}
        position={pendingPosition}
        kind="pending-order"
      />,
    );

    const priceInput = document.getElementById('modify-position-34671-price') as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /modify #34671/i }));

    await waitFor(() => {
      expect(screen.getByText('Enter a valid order price')).toBeTruthy();
    });
    expect(mocks.modifyPendingOrder).not.toHaveBeenCalled();
  });

  it('disables submit when Buy Limit price >= Ask and re-enables once corrected (T2013)', () => {
    render(
      <ModifyPositionDialog
        isOpen
        onClose={() => {}}
        position={{
          ...pendingPosition,
          orderType: 'buy_limit',
          stopsLevel: 10,
          digits: 1,
          tickSize: 0.5,
        } as unknown as typeof pendingPosition}
        kind="pending-order"
      />,
    );

    const priceInput = document.getElementById('modify-position-34671-price') as HTMLInputElement;
    const submitButton = screen.getByRole('button', { name: /modify #34671/i }) as HTMLButtonElement;

    // Ask is 81755.1: entering 81755.5 (>= Ask) must show error immediately and disable submit.
    fireEvent.change(priceInput, { target: { value: '81755.5' } });
    expect(screen.getByText(/Buy Limit price must be below Ask/i)).toBeTruthy();
    expect(submitButton.disabled).toBe(true);

    fireEvent.click(submitButton);
    expect(mocks.modifyPendingOrder).not.toHaveBeenCalled();

    // Correcting price to 81700.0 (< Ask - StopsLevel) clears error and re-enables submit.
    fireEvent.change(priceInput, { target: { value: '81700.0' } });
    expect(screen.queryByText(/Buy Limit price must be below Ask/i)).toBeNull();
    expect(submitButton.disabled).toBe(false);
  });

  it.each([
    ['sell_limit', 'SELL', '81754.0', /Sell Limit price must be above Bid/i],
    ['buy_stop', 'BUY', '81754.5', /Buy Stop price must be above Ask/i],
    ['sell_stop', 'SELL', '81756.0', /Sell Stop price must be below Bid/i],
  ] as const)(
    'disables submit and shows inline error immediately for %s bound violations (T2014-T2016)',
    (orderType, side, badPrice, expectedPattern) => {
      render(
        <ModifyPositionDialog
          isOpen
          onClose={() => {}}
          position={{
            ...pendingPosition,
            side,
            orderType,
            stopsLevel: 0,
            digits: 1,
            tickSize: 0.5,
          } as unknown as typeof pendingPosition}
          kind="pending-order"
        />,
      );

      const priceInput = document.getElementById('modify-position-34671-price') as HTMLInputElement;
      const submitButton = screen.getByRole('button', { name: /modify #34671/i }) as HTMLButtonElement;
      fireEvent.change(priceInput, { target: { value: badPrice } });
      expect(screen.getByText(expectedPattern)).toBeTruthy();
      expect(submitButton.disabled).toBe(true);
    },
  );

  it('sends time_in_force GTC with expiry=0 when reverting a Specified expiry to GTC (T1807)', async () => {
    const futureExpirySec = Math.floor(Date.now() / 1000) + 3600;
    render(
      <ModifyPositionDialog
        isOpen
        onClose={() => {}}
        position={{
          ...pendingPosition,
          orderType: 'buy_limit',
          openPrice: 81700.0,
          timeInForce: 'GTD',
          expiry: futureExpirySec,
          digits: 1,
          tickSize: 0.5,
        } as unknown as typeof pendingPosition}
        kind="pending-order"
      />,
    );

    const expirySelect = screen.getByLabelText(/Expiration mode/i) as HTMLSelectElement;
    fireEvent.change(expirySelect, { target: { value: 'GTC' } });
    fireEvent.click(screen.getByRole('button', { name: /modify #34671/i }));

    await waitFor(() => {
      expect(mocks.modifyPendingOrder).toHaveBeenCalledWith(34671, expect.objectContaining({
        time_in_force: 'GTC',
        expiry: 0,
      }));
    });
  });
});
