// @vitest-environment jsdom

// SUI-T10 side preselection (ITEM 2): the order dialog should preselect the
// side implied by the chart entry point via an optional `initialSide` prop.
// Written FIRST against a06f0b36: these fail on base (no `initialSide` prop,
// no `data-side` / `aria-pressed` preselection) and pass once the dialog
// defaults its Buy/Sell submit path to the provided side.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppStore } from '../store/useAppStore';
import { OrderPanelDialog, resolveOrderPanelSide } from './OrderPanelDialog';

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

vi.mock('../hooks/useLiveMarketData', () => ({
  useLiveOrderBook: () => null,
}));

const setupTick = () => {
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
};

describe('OrderPanelDialog initialSide preselection (SUI-T10)', () => {
  beforeEach(() => {
    localStorage.setItem('lastLotSize', '0.01');
    setupTick();
  });

  afterEach(() => {
    cleanup();
    useAppStore.getState().reset();
  });

  it('preselects the BUY submit path when initialSide="BUY"', () => {
    const onSubmitOrder = vi.fn();
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        initialSide="BUY"
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('data-side')).toBe('buy');

    const buyButton = screen.getByRole<HTMLButtonElement>('button', { name: /buy by market/i });
    const sellButton = screen.getByRole<HTMLButtonElement>('button', { name: /sell by market/i });
    expect(buyButton.getAttribute('aria-pressed')).toBe('true');
    expect(sellButton.getAttribute('aria-pressed')).toBe('false');

    // Both choices stay functional.
    expect(buyButton.disabled).toBe(false);
    expect(sellButton.disabled).toBe(false);

    fireEvent.click(buyButton);
    expect(onSubmitOrder).toHaveBeenCalledWith(expect.objectContaining({ type: 'buy' }));
  });

  it('preselects the SELL submit path when initialSide="SELL"', () => {
    const onSubmitOrder = vi.fn();
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        initialSide="SELL"
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('data-side')).toBe('sell');

    const buyButton = screen.getByRole<HTMLButtonElement>('button', { name: /buy by market/i });
    const sellButton = screen.getByRole<HTMLButtonElement>('button', { name: /sell by market/i });
    expect(sellButton.getAttribute('aria-pressed')).toBe('true');
    expect(buyButton.getAttribute('aria-pressed')).toBe('false');

    expect(buyButton.disabled).toBe(false);
    expect(sellButton.disabled).toBe(false);

    fireEvent.click(sellButton);
    expect(onSubmitOrder).toHaveBeenCalledWith(expect.objectContaining({ type: 'sell' }));
  });

  it('keeps both choices functional so the user can switch from the preselected side', () => {
    const onSubmitOrder = vi.fn();
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        initialSide="BUY"
      />,
    );

    // Preselected BUY, but pressing Sell still submits the sell path.
    fireEvent.click(screen.getByRole('button', { name: /sell by market/i }));
    expect(onSubmitOrder).toHaveBeenCalledWith(expect.objectContaining({ type: 'sell' }));
  });

  it('ignores invalid initialSide values fail-closed (default flow)', () => {
    const onSubmitOrder = vi.fn();
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={onSubmitOrder}
        initialSide={'SIDEWAYS' as unknown as 'BUY'}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('data-side')).toBeNull();

    const buyButton = screen.getByRole<HTMLButtonElement>('button', { name: /buy by market/i });
    const sellButton = screen.getByRole<HTMLButtonElement>('button', { name: /sell by market/i });
    expect(buyButton.getAttribute('aria-pressed')).toBe('false');
    expect(sellButton.getAttribute('aria-pressed')).toBe('false');
    expect(buyButton.disabled).toBe(false);
    expect(sellButton.disabled).toBe(false);

    fireEvent.click(buyButton);
    expect(onSubmitOrder).toHaveBeenCalledWith(expect.objectContaining({ type: 'buy' }));
  });

  it('leaves behavior unchanged when initialSide is absent', () => {
    render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="EURUSD"
        currentPrice={{ bid: 1.085, ask: 1.0852 }}
        onSubmitOrder={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('data-side')).toBeNull();

    const buyButton = screen.getByRole<HTMLButtonElement>('button', { name: /buy by market/i });
    const sellButton = screen.getByRole<HTMLButtonElement>('button', { name: /sell by market/i });
    expect(buyButton.getAttribute('aria-pressed')).toBe('false');
    expect(sellButton.getAttribute('aria-pressed')).toBe('false');
    expect(buyButton.disabled).toBe(false);
    expect(sellButton.disabled).toBe(false);
  });
});

describe('resolveOrderPanelSide draft plumbing (ds-16)', () => {
  it('passes through exact BUY/SELL sides for dialog preselect', () => {
    expect(resolveOrderPanelSide('BUY')).toBe('BUY');
    expect(resolveOrderPanelSide('sell')).toBe('SELL');
    expect(resolveOrderPanelSide('  Buy  ')).toBe('BUY');
  });

  it('fails closed to undefined for anything else (dialog default flow)', () => {
    expect(resolveOrderPanelSide(undefined)).toBeUndefined();
    expect(resolveOrderPanelSide(null)).toBeUndefined();
    expect(resolveOrderPanelSide('')).toBeUndefined();
    expect(resolveOrderPanelSide('SIDEWAYS')).toBeUndefined();
    expect(resolveOrderPanelSide(42)).toBeUndefined();
  });

  it('prefills Stop Loss, Take Profit, and Volume from DOM initialSl/initialTp/initialVolume and initialSlPoints fallback (T1767)', () => {
    const view = render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="BTCUSD"
        currentPrice={{ bid: 81754.9, ask: 81755.1 }}
        initialSide="BUY"
        initialVolume={0.02}
        initialSl={81735.1}
        initialTp={81775.1}
        instruments={[{ symbol: 'BTCUSD', digits: 2 }]}
        onSubmitOrder={vi.fn()}
      />,
    );

    const slInput = document.getElementById('new-order-BTCUSD-stop-loss') as HTMLInputElement;
    const tpInput = document.getElementById('new-order-BTCUSD-take-profit') as HTMLInputElement;
    expect(slInput.value).toBe('81735.10');
    expect(tpInput.value).toBe('81775.10');

    view.rerender(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="BTCUSD"
        currentPrice={{ bid: 81754.9, ask: 81755.1 }}
        initialSide="SELL"
        initialSlPoints={2000}
        initialTpPoints={2000}
        instruments={[{ symbol: 'BTCUSD', digits: 2 }]}
        onSubmitOrder={vi.fn()}
      />,
    );
    expect(slInput.value).toBe('81774.90');
    expect(tpInput.value).toBe('81734.90');
  });

  it('does not overwrite user-edited or cleared Volume, Stop Loss, or Take Profit on live quote ticks and re-seeds on reopen (T1767)', () => {
    const onSubmit = vi.fn();
    const view = render(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="BTCUSD"
        currentPrice={{ bid: 81754.9, ask: 81755.1 }}
        initialSide="BUY"
        initialVolume={0.02}
        initialSlPoints={2000}
        initialTpPoints={2000}
        instruments={[{ symbol: 'BTCUSD', digits: 2 }]}
        onSubmitOrder={onSubmit}
      />,
    );

    const volumeInput = document.getElementById('new-order-BTCUSD-volume') as HTMLInputElement;
    const slInput = document.getElementById('new-order-BTCUSD-stop-loss') as HTMLInputElement;
    const tpInput = document.getElementById('new-order-BTCUSD-take-profit') as HTMLInputElement;
    expect(volumeInput.value).toBe('0.02');
    expect(slInput.value).toBe('81735.10');
    expect(tpInput.value).toBe('81775.10');

    // Live quote tick before edits must also leave the initial prefill stable.
    view.rerender(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="BTCUSD"
        currentPrice={{ bid: 81760.0, ask: 81760.2 }}
        initialSide="BUY"
        initialVolume={0.02}
        initialSlPoints={2000}
        initialTpPoints={2000}
        instruments={[{ symbol: 'BTCUSD', digits: 2 }]}
        onSubmitOrder={onSubmit}
      />,
    );
    expect(slInput.value).toBe('81735.10');
    expect(tpInput.value).toBe('81775.10');

    // User manually edits Volume & SL and clears TP.
    fireEvent.change(volumeInput, { target: { value: '0.05' } });
    fireEvent.change(slInput, { target: { value: '81600.00' } });
    fireEvent.change(tpInput, { target: { value: '' } });

    // Subsequent live quote ticks must never clobber Volume, SL, or cleared TP.
    view.rerender(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="BTCUSD"
        currentPrice={{ bid: 81810.0, ask: 81810.2 }}
        initialSide="BUY"
        initialVolume={0.02}
        initialSlPoints={2000}
        initialTpPoints={2000}
        instruments={[{ symbol: 'BTCUSD', digits: 2 }]}
        onSubmitOrder={onSubmit}
      />,
    );
    expect(volumeInput.value).toBe('0.05');
    expect(slInput.value).toBe('81600.00');
    expect(tpInput.value).toBe('');

    // Closing and reopening clears edit guards and applies the new prefill fresh.
    view.rerender(
      <OrderPanelDialog
        isOpen={false}
        onClose={vi.fn()}
        symbol="BTCUSD"
        currentPrice={{ bid: 81810.0, ask: 81810.2 }}
        initialSide="BUY"
        initialVolume={0.02}
        initialSlPoints={2000}
        initialTpPoints={2000}
        instruments={[{ symbol: 'BTCUSD', digits: 2 }]}
        onSubmitOrder={onSubmit}
      />,
    );
    view.rerender(
      <OrderPanelDialog
        isOpen
        onClose={vi.fn()}
        symbol="BTCUSD"
        currentPrice={{ bid: 81810.0, ask: 81810.2 }}
        initialSide="BUY"
        initialVolume={0.03}
        initialSlPoints={2000}
        initialTpPoints={2000}
        instruments={[{ symbol: 'BTCUSD', digits: 2 }]}
        onSubmitOrder={onSubmit}
      />,
    );
    const reopenedVolumeInput = document.getElementById('new-order-BTCUSD-volume') as HTMLInputElement;
    const reopenedSlInput = document.getElementById('new-order-BTCUSD-stop-loss') as HTMLInputElement;
    const reopenedTpInput = document.getElementById('new-order-BTCUSD-take-profit') as HTMLInputElement;
    expect(reopenedVolumeInput.value).toBe('0.03');
    expect(reopenedSlInput.value).toBe('81790.20');
    expect(reopenedTpInput.value).toBe('81830.20');
  });
});
