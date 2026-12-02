// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';
import { useAppStore } from '../store/useAppStore';
import { OrderPanelDialog } from './OrderPanelDialog';

vi.mock('../hooks/useSymbolMarketStatus', () => ({
  useSymbolMarketStatus: () => ({
    symbol: 'XAUUSD',
    status: 'open',
    isOpen: true,
    isTradeBlocked: false,
    label: 'Market Open',
    loading: false,
    error: null,
    refreshedAt: 1,
  }),
}));

vi.mock('../hooks/useLiveMarketData', () => ({
  useLiveOrderBook: () => ({
    bids: [
      { price: 4173.23, volume: 30 },
      { price: 4173.22, volume: 50 },
      { price: 4173.21, volume: 100 },
      { price: 4173.19, volume: 200 },
      { price: 4173.17, volume: 300 },
      { price: 4173.16, volume: 500 },
    ],
    asks: [
      { price: 4173.77, volume: 30 },
      { price: 4173.78, volume: 50 },
      { price: 4173.79, volume: 100 },
      { price: 4173.81, volume: 200 },
      { price: 4173.84, volume: 300 },
      { price: 4173.87, volume: 500 },
    ],
    spread: 0.54,
    timestamp: Date.now(),
  }),
}));

describe('OrderPanelDialog fill policy and session-scope isolation', () => {
  beforeEach(() => {
    localStorage.setItem('lastLotSize', '0.01');
    useAppStore.getState().reset();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '1001',
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.invalid',
    });
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '1001',
    });
    useAppStore.getState().setTicks({
      XAUUSD: {
        symbol: 'XAUUSD',
        bid: 4173.23,
        ask: 4173.77,
        spread: 0.54,
        timestamp: Date.now(),
        digits: 2,
      },
      EURUSD: {
        symbol: 'EURUSD',
        bid: 1.085,
        ask: 1.0852,
        spread: 0.0002,
        timestamp: Date.now(),
        digits: 5,
      },
    });
  });

  afterEach(() => {
    cleanup();
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: '',
      serverUrl: '',
    });
    useAppStore.getState().reset();
  });

  it('enables standard market fill policies when no symbol bitmask restricts them and submits the selected policy', () => {
    const onSubmitOrder = vi.fn();
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="XAUUSD"
        currentPrice={{ bid: 4173.23, ask: 4173.77 }}
        onSubmitOrder={onSubmitOrder}
        symbols={['XAUUSD', 'EURUSD']}
      />,
    );

    const select = screen.getByLabelText('Fill policy', { selector: 'select' }) as HTMLSelectElement;
    expect(select).not.toBeDisabled();
    expect(screen.queryByRole('tab', { name: 'Book or Cancel' })).toBeNull();

    for (const name of ['Fill or Kill', 'Immediate or Cancel', 'Return'] as const) {
      expect(screen.getByRole('tab', { name })).not.toBeDisabled();
    }

    fireEvent.click(screen.getByRole('tab', { name: 'Immediate or Cancel' }));
    expect(select.value).toBe('Immediate or Cancel');

    fireEvent.click(screen.getByRole('button', { name: /buy by market/i }));
    expect(onSubmitOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'buy',
        symbol: 'XAUUSD',
        fillPolicy: 'Immediate or Cancel',
      }),
    );
  });

  it('respects symbol filling bitmask: disables unsupported options, auto-selects supported policy, and exposes Book or Cancel for bit 8', () => {
    const onSubmitOrder = vi.fn();
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="XAUUSD"
        currentPrice={{ bid: 4173.23, ask: 4173.77 }}
        onSubmitOrder={onSubmitOrder}
        symbols={['XAUUSD', 'EURUSD']}
        instruments={[
          { symbol: 'XAUUSD', digits: 2, filling_mode: 6 }, // 2(IOC) | 4(Return) -> FOK disabled
          { symbol: 'EURUSD', digits: 5, brokerSpecification: { fill_flags: 15 } }, // 1|2|4|8 -> includes BOC
        ]}
      />,
    );

    const select = screen.getByLabelText('Fill policy', { selector: 'select' }) as HTMLSelectElement;
    expect(screen.getByRole('tab', { name: 'Fill or Kill' })).toBeDisabled();
    expect(screen.getByRole('tab', { name: 'Immediate or Cancel' })).not.toBeDisabled();
    expect(screen.getByRole('tab', { name: 'Return' })).not.toBeDisabled();
    expect(select.value).toBe('Immediate or Cancel');

    fireEvent.change(screen.getByLabelText('Symbol'), { target: { value: 'EURUSD' } });
    const bocTab = screen.getByRole('tab', { name: 'Book or Cancel' });
    expect(bocTab).not.toBeDisabled();
    fireEvent.click(bocTab);

    fireEvent.click(screen.getByRole('button', { name: /sell by market/i }));
    expect(onSubmitOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'sell',
        symbol: 'EURUSD',
        fillPolicy: 'Book or Cancel',
      }),
    );
  });

  it('keeps fill policy scoped to Market Execution (pending modes show expiration instead)', () => {
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="XAUUSD"
        currentPrice={{ bid: 4173.23, ask: 4173.77 }}
        onSubmitOrder={vi.fn()}
        symbols={['XAUUSD', 'EURUSD']}
      />,
    );

    expect(screen.getByLabelText('Fill policy', { selector: 'select' })).not.toBeNull();

    fireEvent.click(screen.getByTestId('order-mode-limit'));
    expect(screen.queryByLabelText('Fill policy', { selector: 'select' })).toBeNull();
    expect(screen.getByLabelText('Expiration')).not.toBeNull();
  });

  it('resets stale symbol, order mode, SL/TP, volume, fill policy, comment, error, and submitting state on account switch and logout', async () => {
    let rejectPending!: (reason?: unknown) => void;
    const onSubmitOrder = vi.fn().mockImplementation(
      () => new Promise<void>((_res, rej) => { rejectPending = rej; }),
    );
    const onClose = vi.fn();

    render(
      <OrderPanelDialog
        isOpen
        onClose={onClose}
        symbol="XAUUSD"
        currentPrice={{ bid: 4173.23, ask: 4173.77 }}
        onSubmitOrder={onSubmitOrder}
        symbols={['XAUUSD', 'EURUSD']}
      />,
    );

    fireEvent.change(screen.getByLabelText('Symbol'), { target: { value: 'EURUSD' } });
    fireEvent.change(screen.getByLabelText('Volume'), { target: { value: '2.5' } });
    fireEvent.change(screen.getByLabelText('Stop Loss'), { target: { value: '1.0800' } });
    fireEvent.change(screen.getByLabelText('Take Profit'), { target: { value: '1.0900' } });
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'acct-1001' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Return' }));
    fireEvent.click(screen.getByRole('button', { name: /buy by market/i }));

    // While submit is in-flight for 1001, switch account to 1002.
    act(() => {
      commitBrokerAccountSessionScope({
        authenticated: true,
        accountId: '1002',
        brokerId: 'broker-a',
        serverUrl: 'https://broker-a.invalid',
      });
      useAppStore.setState({ isAuthenticated: true, accountId: '1002' });
    });

    // Late rejection from account 1001 must not surface an error or close account 1002's ticket.
    await act(async () => {
      rejectPending(new Error('Order failed: stale account 1001'));
      await Promise.resolve();
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Symbol') as HTMLSelectElement).value).toBe('XAUUSD');
    expect((screen.getByLabelText('Volume') as HTMLInputElement).value).toBe('0.01');
    expect((screen.getByLabelText('Stop Loss') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Take Profit') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Comment') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Fill policy', { selector: 'select' }) as HTMLSelectElement).value).toBe('Fill or Kill');
    expect(screen.getByRole('button', { name: /buy by market/i })).not.toBeDisabled();

    // Edit again under 1002, switch to pending mode, then log out -> drafts reset cleanly.
    fireEvent.change(screen.getByTestId('order-type-select'), { target: { value: 'Buy Limit' } });
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'acct-1002' } });
    act(() => {
      commitBrokerAccountSessionScope({
        authenticated: false,
        accountId: null,
        brokerId: 'broker-a',
        serverUrl: 'https://broker-a.invalid',
      });
      useAppStore.setState({ isAuthenticated: false, accountId: null });
    });

    expect((screen.getByTestId('order-type-select') as HTMLSelectElement).value).toBe('Market Execution');
    expect((screen.getByLabelText('Comment') as HTMLInputElement).value).toBe('');
  });
});
