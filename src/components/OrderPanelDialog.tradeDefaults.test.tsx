// @vitest-environment jsdom

// SUI-T8 consumer proof: the New Order ticket seeds its volume/deviation
// from the persisted Options trade defaults (no literals), re-seeds on
// every open (documented reset semantics), and submits the deviation.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppStore } from '../store/useAppStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { OrderPanelDialog } from './OrderPanelDialog';

vi.mock('../hooks/useSymbolMarketStatus', () => ({
  useSymbolMarketStatus: () => ({
    symbol: 'EURUSD',
    status: 'open',
    isOpen: true,
    isTradeBlocked: false,
    label: 'Market Open',
    loading: false,
    error: null,
    refreshedAt: 1,
  }),
}));

const renderTicket = (props?: { isOpen?: boolean; onSubmitOrder?: (order: unknown) => void | Promise<void> }) => {
  useAppStore.getState().reset();
  useAppStore.getState().setTicks({
    EURUSD: {
      symbol: 'EURUSD',
      bid: 1.085,
      ask: 1.0852,
      spread: 0.0002,
      timestamp: Date.now(),
      digits: 5,
    },
  });
  return render(
    <OrderPanelDialog
      isOpen={props?.isOpen ?? true}
      onClose={vi.fn()}
      symbol="EURUSD"
      currentPrice={{ bid: 1.085, ask: 1.0852 }}
      onSubmitOrder={props?.onSubmitOrder ?? vi.fn()}
    />,
  );
};

const volumeInput = (): HTMLInputElement => screen.getByLabelText('Volume') as HTMLInputElement;
const deviationInput = (): HTMLInputElement =>
  screen.getByLabelText('Deviation') as HTMLInputElement;

describe('OrderPanelDialog Options trade defaults (SUI-T8)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useAppStore.getState().reset();
    useSettingsStore.getState().resetToDefaults();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    useAppStore.getState().reset();
    useSettingsStore.getState().resetToDefaults();
    vi.restoreAllMocks();
  });

  it('seeds volume and deviation from the configured defaults in default mode', () => {
    useSettingsStore.getState().updateTradeSettings({
      defaultVolumeMode: 'default',
      defaultVolume: 2.5,
      defaultDeviationMode: 'default',
      defaultDeviation: 7,
    });

    renderTicket();

    expect(volumeInput().value).toBe('2.5');
    expect(deviationInput().value).toBe('7');
  });

  it('prefers the ticket last lot size in last-used volume mode', () => {
    localStorage.setItem('lastLotSize', '1.5');
    useSettingsStore.getState().updateTradeSettings({
      defaultVolumeMode: 'last-used',
      defaultVolume: 2.5,
    });

    renderTicket();

    expect(volumeInput().value).toBe('1.5');
  });

  it('falls back to the store defaults when last-used/configured values are missing or invalid', () => {
    useSettingsStore.getState().updateTradeSettings({
      defaultVolumeMode: 'default',
      defaultVolume: 0,
      defaultDeviationMode: 'default',
      defaultDeviation: -1,
    });

    renderTicket();

    // Fallbacks derive from the store's own defaults — never literals.
    expect(volumeInput().value).toBe('0.01');
    expect(deviationInput().value).toBe('0');
  });

  it('re-seeds from the store on reopen after edits made while closed', () => {
    useSettingsStore.getState().updateTradeSettings({
      defaultVolumeMode: 'default',
      defaultVolume: 2.5,
      defaultDeviationMode: 'default',
      defaultDeviation: 7,
    });
    const onSubmitOrder = vi.fn();
    const { rerender } = renderTicket({ onSubmitOrder });
    expect(volumeInput().value).toBe('2.5');

    // Trader edits the draft, then closes the ticket.
    fireEvent.change(volumeInput(), { target: { value: '9.99' } });
    rerender(
      <OrderPanelDialog
        isOpen={false}
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
      />,
    );

    // Options change while the ticket is closed.
    act(() => {
      useSettingsStore.getState().updateTradeSettings({ defaultVolume: 0.5, defaultDeviation: 3 });
    });

    rerender(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
      />,
    );

    expect(volumeInput().value).toBe('0.5');
    expect(deviationInput().value).toBe('3');
  });

  it('does not clobber drafts edited while the dialog is open', () => {
    useSettingsStore.getState().updateTradeSettings({
      defaultVolumeMode: 'default',
      defaultVolume: 2.5,
      defaultDeviationMode: 'default',
      defaultDeviation: 7,
    });
    renderTicket();
    fireEvent.change(volumeInput(), { target: { value: '9.99' } });

    act(() => {
      useSettingsStore.getState().updateTradeSettings({ defaultVolume: 0.75, defaultDeviation: 4 });
    });

    expect(volumeInput().value).toBe('9.99');
    expect(deviationInput().value).toBe('7');
  });

  it('submits the store-seeded deviation with market orders', () => {
    useSettingsStore.getState().updateTradeSettings({
      defaultVolumeMode: 'default',
      defaultVolume: 0.25,
      defaultDeviationMode: 'default',
      defaultDeviation: 5,
    });
    const onSubmitOrder = vi.fn();
    renderTicket({ onSubmitOrder });

    fireEvent.click(screen.getByRole('button', { name: /buy by market/i }));

    expect(onSubmitOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'buy',
        symbol: 'EURUSD',
        volume: 0.25,
        deviation: 5,
      }),
    );
  });

  it('rejects <= 0 / NaN volumes explicitly without falling back to 0.01 and respects symbol volume bounds', () => {
    const onSubmitOrder = vi.fn();
    useAppStore.getState().reset();
    useAppStore.getState().setTicks({
      EURUSD: { symbol: 'EURUSD', bid: 1.085, ask: 1.0852, spread: 0.0002, timestamp: Date.now(), digits: 5 },
    });
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        instruments={[{ symbol: 'EURUSD', digits: 5, minVolume: 0.1, maxVolume: 1.0, volumeStep: 0.1 }]}
      />,
    );

    // 0 must never silently submit 0.01 (even after blur)
    fireEvent.change(volumeInput(), { target: { value: '0' } });
    fireEvent.blur(volumeInput());
    expect(volumeInput().value).toBe('0');
    expect(screen.getByRole('button', { name: /buy by market/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /buy by market/i }));
    expect(onSubmitOrder).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/greater than 0/i);

    // Dynamic symbol maxVolume & volumeStep enforced
    fireEvent.change(volumeInput(), { target: { value: '1.5' } });
    expect(screen.getByRole('button', { name: /buy by market/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /buy by market/i }));
    expect(onSubmitOrder).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/cannot exceed 1/i);

    // Spinner steps by symbol volumeStep (0.1) respecting minVolume (0.1)
    fireEvent.change(volumeInput(), { target: { value: '0.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Increase volume' }));
    expect(volumeInput().value).toBe('0.2');
    fireEvent.click(screen.getByRole('button', { name: /buy by market/i }));
    expect(onSubmitOrder).toHaveBeenCalledWith(expect.objectContaining({ volume: 0.2 }));
  });

  it('closes on Escape, clears stale SL/TP/price across Market/Pending and symbol switch, and enforces Stop-Limit geometry', () => {
    const onClose = vi.fn();
    const onSubmitOrder = vi.fn();
    useAppStore.getState().reset();
    useAppStore.getState().setTicks({
      EURUSD: { symbol: 'EURUSD', bid: 1.085, ask: 1.0852, spread: 0.0002, timestamp: Date.now(), digits: 5 },
      XAUUSD: { symbol: 'XAUUSD', bid: 2500.1, ask: 2500.4, spread: 0.3, timestamp: Date.now(), digits: 2 },
    });
    render(
      <OrderPanelDialog
        isOpen
        onClose={onClose}
        symbol="EURUSD"
        symbols={['EURUSD', 'XAUUSD']}
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
      />,
    );

    const slInput = () => screen.getByLabelText('Stop Loss') as HTMLInputElement;
    const tpInput = () => screen.getByLabelText('Take Profit') as HTMLInputElement;

    // Enter SL/TP in Market mode, then switch to Pending -> SL/TP cleared
    fireEvent.change(slInput(), { target: { value: '1.08' } });
    fireEvent.change(tpInput(), { target: { value: '1.09' } });
    fireEvent.change(screen.getByTestId('order-type-select'), { target: { value: 'Buy Stop Limit' } });
    expect(slInput().value).toBe('');
    expect(tpInput().value).toBe('');

    // Stop-Limit geometry: Buy Stop Limit requires limit < trigger
    const priceInput = screen.getByLabelText('Price') as HTMLInputElement;
    const stopLimitInput = screen.getByLabelText('Stop Limit price') as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: '1.09000' } });
    fireEvent.change(stopLimitInput, { target: { value: '1.09100' } }); // invalid >= trigger
    const buyBtn = screen.getByRole('button', { name: 'Buy' });
    expect(buyBtn).toBeDisabled();

    fireEvent.change(stopLimitInput, { target: { value: '1.08900' } }); // valid < trigger
    expect(buyBtn).not.toBeDisabled();

    // Symbol switch clears stale SL/TP and pending price
    fireEvent.change(slInput(), { target: { value: '1.07' } });
    fireEvent.change(screen.getByLabelText('Symbol'), { target: { value: 'XAUUSD' } });
    expect(slInput().value).toBe('');

    // Comment enforces 31-character limit
    const commentInput = screen.getByLabelText('Comment') as HTMLInputElement;
    expect(commentInput.maxLength).toBe(31);
    fireEvent.change(commentInput, { target: { value: '1234567890123456789012345678901234567890' } });
    expect(commentInput.value).toHaveLength(31);
    expect(commentInput.value).toBe('1234567890123456789012345678901');

    // Escape closes dialog
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('persists last-used deviation after market order submission and respects default mode override (BUG-0152 T1734)', async () => {
    const onSubmitOrder = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderTicket({ onSubmitOrder });
    expect(deviationInput().value).toBe('0');

    fireEvent.change(deviationInput(), { target: { value: '15' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /buy by market/i }));
    });
    expect(onSubmitOrder).toHaveBeenCalledWith(expect.objectContaining({ deviation: 15 }));
    expect(localStorage.getItem('lastDeviationPoints')).toBe('15');

    // Close and reopen in default 'last-used' mode: restored to '15' (never reset to '0')
    rerender(
      <OrderPanelDialog
        isOpen={false}
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
      />,
    );
    rerender(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
      />,
    );
    expect(deviationInput().value).toBe('15');

    // Options explicit 'default' mode overrides stored last-used deviation
    act(() => {
      useSettingsStore.getState().updateTradeSettings({ defaultDeviationMode: 'default', defaultDeviation: 4 });
    });
    rerender(
      <OrderPanelDialog
        isOpen={false}
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
      />,
    );
    rerender(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
      />,
    );
    expect(deviationInput().value).toBe('4');
  });
});
