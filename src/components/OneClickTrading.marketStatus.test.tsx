// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const orderMocks = vi.hoisted(() => ({
  placeMarketOrder: vi.fn(),
}));

vi.mock('../services/api', () => ({
  default: { orders: { placeMarketOrder: orderMocks.placeMarketOrder } },
}));

import { useAppStore } from '../store/useAppStore';
import { useOneClickDisclaimerStore } from '../store/useOneClickDisclaimerStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { normalizeMarketStatus, type KnownMarketStatus } from '../utils/marketStatus';
import { OneClickTrading } from './OneClickTrading';

const getTradeButton = (label: 'BUY' | 'SELL'): HTMLButtonElement => {
  const button = screen.getByText(label).closest('button');
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${label} button`);
  }
  return button;
};

describe('OneClickTrading market status', () => {
  beforeEach(() => {
    useAppStore.getState().reset();
    useSettingsStore.getState().resetToDefaults();
    useSettingsStore.getState().updateTradeSettings({ oneClickTrading: true });
    useOneClickDisclaimerStore.getState().resetSessionAcceptance();
    useOneClickDisclaimerStore.getState().setAcceptedInSession(true);
    useAppStore.setState({ isAuthenticated: true, accountId: '200002' });
    orderMocks.placeMarketOrder.mockReset();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '10001',
      authToken: 'market-status-test-token',
      tokenExpiresAt: Date.now() + 60_000,
    });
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
  });

  afterEach(() => {
    cleanup();
    useOneClickDisclaimerStore.getState().resetSessionAcceptance();
    useSettingsStore.getState().resetToDefaults();
    document.documentElement.classList.remove('rtx-advanced-view', 'rtx-skin-untitled-light');
    vi.restoreAllMocks();
  });

  it('keeps BUY and SELL enabled when the market is open and prices are valid', () => {
    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    expect(getTradeButton('BUY').disabled).toBe(false);
    expect(getTradeButton('SELL').disabled).toBe(false);
  });

  it('renders the compact SELL, horizontal lot controls, BUY order and preserves the lot step', () => {
    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    const row = screen.getByTestId('one-click-trading-row');
    const volumeControl = screen.getByTestId('one-click-volume-control');
    const rowChildren = Array.from(row.children);
    const volumeChildren = Array.from(volumeControl.children);
    const decreaseButton = screen.getByRole('button', { name: 'Decrease lot size' });
    const increaseButton = screen.getByRole('button', { name: 'Increase lot size' });
    const volumeInput = screen.getByRole('spinbutton', { name: 'Lot size' });

    expect(row).toHaveStyle({ display: 'flex' });
    expect(row).toHaveStyle({ background: '#111827' });
    expect(volumeControl).toHaveStyle({ flexDirection: 'row' });
    expect(volumeInput).toHaveClass('rtx-oct-lot-input');
    expect(volumeInput.style.borderStyle).toBe('none');
    expect(volumeInput).toHaveStyle({ borderRadius: '0px', appearance: 'none' });
    // jsdom 31 (0e044a40) canonicalizes background/outline shorthands away from toHaveStyle.
    expect(volumeInput.style.backgroundColor).toBe('transparent');
    expect(volumeInput.style.outlineStyle).toBe('none');
    expect(rowChildren[0]).toHaveAttribute('data-side', 'sell');
    expect(rowChildren[1]).toBe(volumeControl);
    expect(rowChildren[2]).toHaveAttribute('data-side', 'buy');
    expect(volumeChildren).toEqual([decreaseButton, volumeInput, increaseButton]);
    expect(rowChildren[0]).toHaveStyle({ width: 'auto', minWidth: '104px', height: '34px' });
    expect(rowChildren[0]).toHaveStyle({ opacity: '1' });
    expect((rowChildren[0] as HTMLElement).style.background).not.toContain('rgba');
    expect((rowChildren[2] as HTMLElement).style.background).not.toContain('rgba');
    expect((volumeControl as HTMLElement).style.background).not.toContain('rgba');
    expect((volumeControl as HTMLElement).style.background).toContain('linear-gradient');
    expect(volumeControl).toHaveStyle({ width: 'auto', minWidth: '110px', maxWidth: 'none', height: '34px' });
    expect((volumeControl as HTMLElement).style.getPropertyValue('--rtx-oct-lot-ch')).toBe('4');
    expect(volumeInput).toHaveStyle({ minWidth: '48px', height: '24px' });
    expect(volumeInput.style.background).not.toContain('rgba');

    expect(volumeInput).toHaveValue('0.01');
    fireEvent.change(volumeInput, { target: { value: '20.00' } });
    expect((volumeControl as HTMLElement).style.getPropertyValue('--rtx-oct-lot-ch')).toBe('5');
    fireEvent.change(volumeInput, { target: { value: '1000.00' } });
    expect((volumeControl as HTMLElement).style.getPropertyValue('--rtx-oct-lot-ch')).toBe('7');
    fireEvent.change(volumeInput, { target: { value: '0.01' } });
    expect((volumeControl as HTMLElement).style.getPropertyValue('--rtx-oct-lot-ch')).toBe('4');
    fireEvent.click(increaseButton);
    expect(volumeInput).toHaveValue('0.02');
    fireEvent.click(decreaseButton);
    expect(volumeInput).toHaveValue('0.01');
    fireEvent.click(decreaseButton);
    expect(volumeInput).toHaveValue('0.01');
  });

  it('opens login for a guest BUY or SELL without sending any order', () => {
    useAppStore.setState({ isAuthenticated: false, accountId: null });
    const requestLogin = vi.fn();
    window.addEventListener('rtx:request-trading-auth', requestLogin);
    render(<OneClickTrading symbol="EURUSD" timeframe="M5" visible tradeAllowed={false}
      marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })} />);
    fireEvent.click(getTradeButton('BUY'));
    fireEvent.click(getTradeButton('SELL'));
    expect(requestLogin).toHaveBeenCalledTimes(2);
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
    window.removeEventListener('rtx:request-trading-auth', requestLogin);
  });

  it('allows replacing the default lot with 1 or more without retaining the leading zero', async () => {
    const user = userEvent.setup();
    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    const volumeInput = screen.getByLabelText<HTMLInputElement>('Lot size');

    // FIX regression: the field must preserve the transient empty draft so a
    // trader can replace 0.01 character-by-character instead of being stuck at 0.x.
    await user.clear(volumeInput);
    expect(volumeInput.value).toBe('');
    expect(getTradeButton('BUY').disabled).toBe(true);
    expect(getTradeButton('SELL').disabled).toBe(true);

    await user.type(volumeInput, '1');
    expect(volumeInput.value).toBe('1');
    await user.tab();
    expect(volumeInput.value).toBe('1.00');

    await user.clear(volumeInput);
    await user.type(volumeInput, '1.25');
    expect(volumeInput.value).toBe('1.25');
    await user.tab();
    expect(volumeInput.value).toBe('1.25');
    expect(getTradeButton('BUY').disabled).toBe(false);
    expect(getTradeButton('SELL').disabled).toBe(false);
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
  });

  it('uses the active broker symbol lot precision instead of forcing two decimals', async () => {
    const user = userEvent.setup();
    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        minVolume={0.001}
        maxVolume={2}
        volumeStep={0.001}
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    const volumeInput = screen.getByLabelText<HTMLInputElement>('Lot size');
    expect(volumeInput.value).toBe('0.001');

    await user.clear(volumeInput);
    await user.type(volumeInput, '1.257');
    await user.tab();
    expect(volumeInput.value).toBe('1.257');

    await user.clear(volumeInput);
    await user.type(volumeInput, '3');
    await user.tab();
    expect(volumeInput.value).toBe('2.000');
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
  });

  it('submits the committed keyboard-entered lot value', async () => {
    const user = userEvent.setup();
    useAppStore.setState({ isAuthenticated: true, accountId: '200002' });
    orderMocks.placeMarketOrder.mockReturnValue(new Promise(() => {}));

    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    const volumeInput = screen.getByLabelText<HTMLInputElement>('Lot size');
    await user.clear(volumeInput);
    await user.type(volumeInput, '1.25');
    await user.tab();
    await user.click(getTradeButton('BUY'));

    // FIX regression: execution must use the displayed draft's committed value,
    // never the stale 0.01 numeric state that existed before keyboard editing.
    expect(orderMocks.placeMarketOrder).toHaveBeenCalledWith({
      side: 'buy',
      symbol: 'EURUSD',
      volume: 1.25,
      login: 200002,
    }, { intentAtMs: expect.any(Number) });
  });

  it('uses the roomier OneClickTrading dimensions in advanced light mode', () => {
    document.documentElement.classList.add('rtx-advanced-view', 'rtx-skin-untitled-light');

    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    const row = screen.getByTestId('one-click-trading-row');
    const volumeControl = screen.getByTestId('one-click-volume-control');
    const rowChildren = Array.from(row.children);

    expect(rowChildren[0]).toHaveStyle({ width: 'auto', minWidth: '110px', height: '34px' });
    expect(volumeControl).toHaveStyle({ width: 'auto', minWidth: '114px', maxWidth: 'none', height: '34px' });
    expect(rowChildren[2]).toHaveStyle({ width: 'auto', minWidth: '110px', height: '34px' });
  });

  it('keeps stale prices visible with disabled trade controls and sends no order', () => {
    useAppStore.getState().setTicks({
      BTCUSD: {
        symbol: 'BTCUSD',
        bid: 79890.57,
        ask: 79905.57,
        spread: 15,
        timestamp: Date.now() - 60_000,
        digits: 2,
      },
    });

    render(
      <OneClickTrading
        symbol="BTCUSD"
        timeframe="M1"
        visible
        tradeAllowed={false}
        marketStatus={normalizeMarketStatus({ symbol: 'BTCUSD', status: 'open' })}
      />,
    );

    const buyButton = getTradeButton('BUY');
    const sellButton = getTradeButton('SELL');
    expect(buyButton).toHaveTextContent('79905.57');
    expect(sellButton).toHaveTextContent('79890.57');
    expect(buyButton.disabled).toBe(true);
    expect(sellButton.disabled).toBe(true);
    expect(buyButton).toHaveStyle({ opacity: '1' });
    expect(sellButton).toHaveStyle({ opacity: '1' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    for (const button of [buyButton, sellButton]) {
      fireEvent.click(button);
      expect(button).toHaveAttribute('title', 'Cannot place this trade because the quote for BTCUSD is stale. Please wait for a fresh quote and try again.');
      expect(screen.queryByRole('alertdialog')).toBeNull();
    }
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
  });

  it.each([
    ['BUY', 'buy'],
    ['SELL', 'sell'],
  ] as const)('dispatches an open-market %s click immediately without an HTTP status preflight', (label, side) => {
    useAppStore.setState({ isAuthenticated: true, accountId: '200002' });
    orderMocks.placeMarketOrder.mockReturnValue(new Promise(() => {}));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    fireEvent.click(getTradeButton(label));

    expect(orderMocks.placeMarketOrder).toHaveBeenCalledTimes(1);
    expect(orderMocks.placeMarketOrder).toHaveBeenCalledWith({
      side,
      symbol: 'EURUSD',
      volume: 0.01,
      login: 200002,
    }, { intentAtMs: expect.any(Number) });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reenables trading after live quotes recover', () => {
    useAppStore.setState({ isAuthenticated: true, accountId: '200002' });
    orderMocks.placeMarketOrder.mockReturnValue(new Promise(() => {}));
    const props = { symbol: 'EURUSD', timeframe: 'M5', visible: true, marketStatus: normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' }) };
    const view = render(<OneClickTrading {...props} tradeAllowed={false} />);
    fireEvent.click(getTradeButton('BUY'));
    expect(getTradeButton('BUY').disabled).toBe(true);
    expect(getTradeButton('BUY').title).toContain('quote for EURUSD is stale');
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    view.rerender(<OneClickTrading {...props} tradeAllowed />);
    fireEvent.click(getTradeButton('BUY'));
    expect(orderMocks.placeMarketOrder).toHaveBeenCalledOnce();
  });

  it('disables missing quotes without sending an order or claiming the quote is stale', () => {
    useAppStore.getState().setTicks({});
    render(<OneClickTrading symbol="EURUSD" timeframe="M1" visible tradeAllowed={false} />);
    fireEvent.click(getTradeButton('SELL'));
    expect(getTradeButton('SELL').disabled).toBe(true);
    expect(getTradeButton('SELL').title).toContain('No live quote is available for EURUSD');
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
  });

  it('keeps BUY and SELL enabled and dispatches all 20 clicks while earlier fills are pending', () => {
    useAppStore.setState({ isAuthenticated: true, accountId: '200002' });
    orderMocks.placeMarketOrder.mockImplementation(() => new Promise(() => {}));

    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    const buyButton = getTradeButton('BUY');
    const sellButton = getTradeButton('SELL');

    for (let index = 0; index < 20; index += 1) {
      fireEvent.click(index % 2 === 0 ? buyButton : sellButton);
      expect(buyButton.disabled).toBe(false);
      expect(sellButton.disabled).toBe(false);
    }

    expect(orderMocks.placeMarketOrder).toHaveBeenCalledTimes(20);
    expect(orderMocks.placeMarketOrder.mock.calls.map(([order]) => order.side)).toEqual(
      Array.from({ length: 20 }, (_, index) => index % 2 === 0 ? 'buy' : 'sell'),
    );
    expect(buyButton.disabled).toBe(false);
    expect(sellButton.disabled).toBe(false);
  });

  it('shows a backend rejection below the controls and clears it when a newer order fills', async () => {
    useAppStore.setState({ isAuthenticated: true, accountId: '200002' });
    let rejectOlderOrder: ((reason: Error) => void) | undefined;
    let resolveNewerOrder: ((position: Record<string, never>) => void) | undefined;
    orderMocks.placeMarketOrder
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectOlderOrder = reject;
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveNewerOrder = resolve;
      }));

    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status: 'open' })}
      />,
    );

    const tradingRow = screen.getByTestId('one-click-trading-row');
    fireEvent.click(getTradeButton('BUY'));
    fireEvent.click(getTradeButton('SELL'));

    await act(async () => {
      rejectOlderOrder?.(Object.assign(new Error('Quote is stale for EURUSD'), { code: 'QUOTE_STALE' }));
    });
    const backendError = screen.getByText('Order failed: Quote is stale for EURUSD');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('quote for EURUSD is stale');
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(tradingRow.nextElementSibling).toBe(backendError);

    await act(async () => {
      resolveNewerOrder?.({});
    });
    expect(screen.queryByText('Order failed: Quote is stale for EURUSD')).toBeNull();
    expect(getTradeButton('BUY').disabled).toBe(false);
    expect(getTradeButton('SELL').disabled).toBe(false);
  });

  it.each([
    ['closed'],
    ['pre_market'],
    ['after_hours'],
  ] as const)('keeps prices and buttons available but blocks submission for %s status', (
    status: Exclude<KnownMarketStatus, 'open'>,
  ) => {
    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'EURUSD', status })}
      />,
    );

    expect(getTradeButton('BUY').disabled).toBe(true);
    expect(getTradeButton('SELL').disabled).toBe(true);
    const label = normalizeMarketStatus({ symbol: 'EURUSD', status }).label;
    expect(screen.getByText(label)).not.toBeNull();
    expect(screen.getByText('BUY')).not.toBeNull();
    expect(screen.getByText('SELL')).not.toBeNull();
    fireEvent.click(getTradeButton('BUY'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(getTradeButton('BUY').title).toBe(label);
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
  });

  it('keeps BTCUSD BUY and SELL clickable even if backend status says closed', () => {
    useAppStore.getState().setTicks({
      BTCUSD: {
        symbol: 'BTCUSD',
        bid: 77350,
        ask: 77365,
        spread: 15,
        timestamp: Date.now(),
        digits: 2,
      },
    });

    render(
      <OneClickTrading
        symbol="BTCUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus({ symbol: 'BTCUSD', status: 'closed' })}
      />,
    );

    expect(getTradeButton('BUY').disabled).toBe(false);
    expect(getTradeButton('SELL').disabled).toBe(false);
    expect(screen.queryByText('Market Closed')).toBeNull();
  });

  it.each([
    null,
    { symbol: 'EURUSD', message: 'schedule unavailable', trade_open: false, quote_open: false },
  ])('labels unavailable status accurately and keeps submission blocked: %j', (payload) => {
    render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={normalizeMarketStatus(payload, { symbol: 'EURUSD' })}
      />,
    );

    expect(getTradeButton('BUY').disabled).toBe(true);
    expect(getTradeButton('SELL').disabled).toBe(true);
    expect(screen.getByText('Status unavailable')).not.toBeNull();
    expect(getTradeButton('BUY').title).toBe('Status unavailable');
    expect(screen.queryByText('Market Closed')).toBeNull();
    fireEvent.click(getTradeButton('BUY'));
    expect(orderMocks.placeMarketOrder).not.toHaveBeenCalled();
  });

  it('suppresses the Status unavailable banner while the initial market status check is still loading', () => {
    const { rerender } = render(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={{ ...normalizeMarketStatus(null, { symbol: 'EURUSD' }), loading: true }}
      />,
    );

    expect(screen.queryByText('Status unavailable')).toBeNull();
    expect(getTradeButton('BUY').disabled).toBe(false);
    expect(getTradeButton('SELL').disabled).toBe(false);

    rerender(
      <OneClickTrading
        symbol="EURUSD"
        timeframe="M5"
        visible
        tradeAllowed
        marketStatus={{ ...normalizeMarketStatus(null, { symbol: 'EURUSD' }), loading: false }}
      />,
    );

    expect(screen.getByText('Status unavailable')).not.toBeNull();
    expect(getTradeButton('BUY').disabled).toBe(true);
    expect(getTradeButton('SELL').disabled).toBe(true);
  });
});
