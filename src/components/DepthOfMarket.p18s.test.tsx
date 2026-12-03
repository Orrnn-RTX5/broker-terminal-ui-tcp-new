// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAccountSpreadMarkupForTests } from '../services/accountSpreadMarkup';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from '../services/dailyChangePriceModeRegistry';
import { useAppStore } from '../store/useAppStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { useOneClickDisclaimerStore } from '../store/useOneClickDisclaimerStore';
import { DepthOfMarket } from './DepthOfMarket';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const mocks = vi.hoisted(() => ({
  fetchMarketDataJson: vi.fn(),
  wsListeners: new Map<string, Set<(msg: unknown) => void>>(),
}));

vi.mock('../store/useMarketDataStore', () => ({
  useCurrentTick: () => null,
}));

vi.mock('../hooks/useUiTranslation', () => ({
  useUiTranslation: () => (text: string) => text,
}));

vi.mock('../features/market-data/marketDataSession', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/market-data/marketDataSession')>();
  return {
    ...actual,
    fetchMarketDataJson: mocks.fetchMarketDataJson,
  };
});

vi.mock('../services/binaryTcpMarketStream', () => ({
  binaryTcpMarketStream: {
    isSupported: () => false,
    getLatestDepth: () => null,
    onDepth: () => () => {},
  },
}));

vi.mock('../services/websocket-enhanced', () => ({
  getEnhancedWebSocketService: () => ({
    connect: () => {},
    subscribe: (channel: string, cb: (msg: unknown) => void) => {
      let set = mocks.wsListeners.get(channel);
      if (!set) {
        set = new Set();
        mocks.wsListeners.set(channel, set);
      }
      set.add(cb);
      return () => {
        set?.delete(cb);
      };
    },
  }),
}));

vi.mock('../services/brokerSession', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/brokerSession')>();
  return {
    ...actual,
    buildBrokerWsV2Uri: () => 'wss://broker-a.test/ws/v2',
  };
});

describe('P18S DepthOfMarket consumer isolation', () => {
  beforeEach(() => {
    mocks.fetchMarketDataJson.mockReset();
    mocks.wsListeners.clear();
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    resetAccountSpreadMarkupForTests();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '1001',
      authToken: 'test-token',
    });
  });

  afterEach(() => {
    cleanup();
    resetAccountSpreadMarkupForTests();
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
    });
    vi.unstubAllGlobals();
  });

  it('S1/S2: switching DepthOfMarket from loaded EURUSD to pending GBPUSD renders zero EURUSD rows or clickable trade buttons', async () => {
    const restA = createDeferred<unknown>();
    const restB = createDeferred<unknown>();
    mocks.fetchMarketDataJson
      .mockReturnValueOnce(restA.promise)
      .mockReturnValueOnce(restB.promise);

    const onPlaceOrder = vi.fn();
    const view = render(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);

    await act(async () => {
      restA.resolve({
        symbol: 'EURUSD',
        bids: [{ price: 1.1, volume: 12.5 }],
        asks: [{ price: 1.1002, volume: 14.5 }],
        timestamp: 1_700_000_000_000,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(view.container.querySelectorAll('.rtx-dom-level').length).toBeGreaterThan(0);
    });
    expect(view.container.textContent).toContain('12.50');

    view.rerender(<DepthOfMarket symbol="GBPUSD" onPlaceOrder={onPlaceOrder} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.container.querySelectorAll('.rtx-dom-level').length).toBe(0);
    expect(view.container.querySelectorAll('.rtx-dom-trade-btn').length).toBe(0);
    expect(view.container.textContent).not.toContain('12.50');
    expect(view.container.textContent).not.toContain('14.50');
    expect(view.container.textContent).not.toContain('1.1000');
    expect(view.container.textContent).not.toContain('1.1002');
    expect(view.container.textContent).toContain('Waiting for GBPUSD market depth...');
  });

  it("S1' (iii): switching DepthOfMarket from loaded parent XAUUSD to pending derived XAUUSD.VIP renders zero XAUUSD rows or clickable trade buttons", async () => {
    const restParent = createDeferred<unknown>();
    const restDerived = createDeferred<unknown>();
    mocks.fetchMarketDataJson
      .mockReturnValueOnce(restParent.promise)
      .mockReturnValueOnce(restDerived.promise);

    const onPlaceOrder = vi.fn();
    const view = render(<DepthOfMarket symbol="XAUUSD" onPlaceOrder={onPlaceOrder} />);

    await act(async () => {
      restParent.resolve({
        symbol: 'XAUUSD',
        bids: [{ price: 2601.1, volume: 11.25 }],
        asks: [{ price: 2601.4, volume: 13.75 }],
        timestamp: 1_700_000_000_000,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(view.container.querySelectorAll('.rtx-dom-level').length).toBeGreaterThan(0);
    });
    expect(view.container.textContent).toContain('11.25');
    expect(view.container.textContent).toContain('13.75');

    view.rerender(<DepthOfMarket symbol="XAUUSD.VIP" onPlaceOrder={onPlaceOrder} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(view.container.querySelectorAll('.rtx-dom-level').length).toBe(0);
    expect(view.container.querySelectorAll('.rtx-dom-trade-btn').length).toBe(0);
    expect(view.container.textContent).not.toContain('11.25');
    expect(view.container.textContent).not.toContain('13.75');
    expect(view.container.textContent).not.toContain('2601.1');
    expect(view.container.textContent).not.toContain('2601.4');
    expect(view.container.textContent).toContain('Waiting for XAUUSD.VIP market depth...');

    const wsDerived = Array.from(mocks.wsListeners.get('depth.XAUUSD.VIP') ?? []);
    expect(wsDerived.length).toBeGreaterThan(0);
    act(() => {
      for (const cb of wsDerived) {
        cb({
          symbol: 'XAUUSD',
          bids: [{ price: 2701.1, volume: 21.5 }],
          asks: [{ price: 2701.4, volume: 24.5 }],
          timestamp: 1_700_000_000_500,
        });
      }
    });

    await waitFor(() => {
      expect(view.container.querySelectorAll('.rtx-dom-level').length).toBeGreaterThan(0);
    });
    expect(view.container.textContent).toContain('21.50');
    expect(view.container.textContent).toContain('24.50');
    expect(view.container.textContent).not.toContain('11.25');
    expect(view.container.textContent).not.toContain('13.75');
  });

  it('rejects <= 0 volume without 0.01 fallback, respects minVolume/volumeStep, and gates direct execution on session One-Click acceptance', async () => {
    const onPlaceOrder = vi.fn();
    const openedDialogs: unknown[] = [];
    const onOpenNewOrder = (event: Event) => openedDialogs.push((event as CustomEvent).detail);
    window.addEventListener('openNewOrder', onOpenNewOrder);
    try {
      mocks.fetchMarketDataJson.mockResolvedValue({
        symbol: 'XAUUSD',
        bids: [{ price: 2601.1, volume: 11.25 }],
        asks: [{ price: 2601.4, volume: 13.75 }],
        timestamp: 1_700_000_000_000,
      });
      useSettingsStore.setState((s) => ({ trade: { ...s.trade, oneClickTrading: true } }));
      useOneClickDisclaimerStore.getState().setAcceptedInSession(false);

      const { container } = render(
        <DepthOfMarket
          symbol="XAUUSD"
          onPlaceOrder={onPlaceOrder}
          minVolume={0.1}
          volumeStep={0.1}
          maxVolume={2.0}
        />,
      );

      await waitFor(() => expect(screen.getByLabelText('Order volume in lots')).toBeInTheDocument());
      const volInput = screen.getByLabelText('Order volume in lots') as HTMLInputElement;
      const buyBtn = () => container.querySelector('.rtx-dom-exec-btn--buy') as HTMLButtonElement;

      // Volume=0 must not silently fall back to 0.01
      fireEvent.change(volInput, { target: { value: '0' } });
      fireEvent.blur(volInput);
      expect(volInput.value).toBe('0');
      fireEvent.click(buyBtn());
      expect(onPlaceOrder).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(/greater than 0/i);

      // Increase step button uses symbol volumeStep (0.1)
      fireEvent.click(screen.getByRole('button', { name: 'Increase volume' }));
      expect(volInput.value).toBe('0.1');

      // With persisted oneClickTrading=true but acceptedInSession=false, clicking Buy routes to confirmation dialog
      fireEvent.click(buyBtn());
      expect(onPlaceOrder).not.toHaveBeenCalled();
      expect(openedDialogs).toHaveLength(1);

      // Once accepted in session, direct DOM order succeeds
      act(() => {
        useOneClickDisclaimerStore.getState().setAcceptedInSession(true);
      });
      fireEvent.click(buyBtn());
      expect(onPlaceOrder).toHaveBeenCalledWith(expect.objectContaining({
        side: 'BUY',
        volume: 0.1,
        execution: 'market',
      }));
    } finally {
      window.removeEventListener('openNewOrder', onOpenNewOrder);
      useOneClickDisclaimerStore.getState().resetSessionAcceptance();
      useSettingsStore.setState((s) => ({ trade: { ...s.trade, oneClickTrading: false } }));
    }
  });

  it('resets volume, SL/TP, and feedback on account switch or logout, and warns on crossed quotes', async () => {
    const onPlaceOrder = vi.fn();
    const onCloseBulk = vi.fn();
    try {
      mocks.fetchMarketDataJson.mockResolvedValue({
        symbol: 'EURUSD',
        bids: [{ price: 1.1005, volume: 5 }],
        asks: [{ price: 1.1002, volume: 5 }],
        timestamp: 1_700_000_000_000,
      });
      useSettingsStore.setState((s) => ({ trade: { ...s.trade, oneClickTrading: true } }));
      useOneClickDisclaimerStore.getState().setAcceptedInSession(true);

      const { container } = render(
        <DepthOfMarket
          symbol="EURUSD"
          onPlaceOrder={onPlaceOrder}
          onCloseBulk={onCloseBulk}
        />,
      );

      await waitFor(() => expect(screen.getByLabelText('Order volume in lots')).toBeInTheDocument());
      const volInput = screen.getByLabelText('Order volume in lots') as HTMLInputElement;
      const slInput = screen.getByLabelText('Stop Loss points') as HTMLInputElement;
      const tpInput = screen.getByLabelText('Take Profit points') as HTMLInputElement;

      fireEvent.change(volInput, { target: { value: '1.25' } });
      fireEvent.change(slInput, { target: { value: '15' } });
      fireEvent.change(tpInput, { target: { value: '30' } });

      // Crossed quote (bid 1.1005 > ask 1.1002) warns and blocks order submission
      expect(screen.getByRole('alert')).toHaveTextContent(/crossed quote/i);
      fireEvent.click(container.querySelector('.rtx-dom-exec-btn--buy') as HTMLButtonElement);
      expect(onPlaceOrder).not.toHaveBeenCalled();

      // Account switch resets stale volume, SL/TP, and error state
      act(() => {
        useAppStore.setState({ accountId: '2002', isAuthenticated: true });
      });

      await waitFor(() => {
        expect(volInput.value).toBe('0.01');
        expect(slInput.value).toBe('0');
        expect(tpInput.value).toBe('0');
      });

      // Logout clears order book surface and resets draft state
      act(() => {
        useAppStore.setState({ isAuthenticated: false, accountId: null, authToken: null });
      });
      await waitFor(() => {
        expect(container.querySelector('.rtx-dom-exec-btn--flat')).toBeNull();
      });
      expect(onCloseBulk).not.toHaveBeenCalled();

      // Re-authenticating with a clean quote restores fresh defaults without stale crossed warning or error
      mocks.fetchMarketDataJson.mockResolvedValue({
        symbol: 'EURUSD',
        bids: [{ price: 1.1001, volume: 5 }],
        asks: [{ price: 1.1003, volume: 5 }],
        timestamp: 1_700_000_001_000,
      });
      act(() => {
        useAppStore.setState({ isAuthenticated: true, accountId: '3003', authToken: 'token-3' });
      });
      await waitFor(() => expect(screen.getByLabelText('Order volume in lots')).toBeInTheDocument());
      expect((screen.getByLabelText('Order volume in lots') as HTMLInputElement).value).toBe('0.01');
      expect((screen.getByLabelText('Stop Loss points') as HTMLInputElement).value).toBe('0');
      expect((screen.getByLabelText('Take Profit points') as HTMLInputElement).value).toBe('0');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      useOneClickDisclaimerStore.getState().resetSessionAcceptance();
      useSettingsStore.setState((s) => ({ trade: { ...s.trade, oneClickTrading: false } }));
    }
  });

  it('carries DOM Stop Loss and Take Profit points as computed prices into openNewOrder when One-Click Trading is not accepted (T1767)', async () => {
    commitBrokerAccountSessionScope({ authenticated: true, accountId: '1001', serverUrl: 'https://broker-a.test' });
    registerDailyChangePriceModes([{ symbol: 'BTCUSD', digits: 2 }]);
    mocks.fetchMarketDataJson.mockResolvedValue({
      symbol: 'BTCUSD',
      digits: 2,
      bids: [{ price: 81754.9, volume: 1 }],
      asks: [{ price: 81755.1, volume: 1 }],
      timestamp: 1_700_000_000_000,
    });
    useOneClickDisclaimerStore.getState().resetSessionAcceptance();
    useSettingsStore.setState((s) => ({ trade: { ...s.trade, oneClickTrading: false } }));

    const dispatched: Array<CustomEvent> = [];
    const onOpenNewOrder = (ev: Event) => dispatched.push(ev as CustomEvent);
    window.addEventListener('openNewOrder', onOpenNewOrder);
    try {
      const { container } = render(
        <DepthOfMarket
          symbol="BTCUSD"
          onPlaceOrder={vi.fn()}
          onCloseBulk={vi.fn()}
        />,
      );
      await waitFor(() => expect(container.querySelectorAll('.rtx-dom-level').length).toBeGreaterThan(0));

      fireEvent.change(screen.getByLabelText('Order volume in lots'), { target: { value: '0.02' } });
      fireEvent.change(screen.getByLabelText('Stop Loss points'), { target: { value: '2000' } });
      fireEvent.change(screen.getByLabelText('Take Profit points'), { target: { value: '2000' } });

      fireEvent.click(container.querySelector('.rtx-dom-exec-btn--buy') as HTMLButtonElement);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].detail).toEqual({
        symbol: 'BTCUSD',
        draft: {
          side: 'BUY',
          volume: 0.02,
          sl: 81735.1,
          tp: 81775.1,
          slPoints: 2000,
          tpPoints: 2000,
        },
      });

      fireEvent.click(container.querySelector('.rtx-dom-exec-btn--sell') as HTMLButtonElement);
      expect(dispatched).toHaveLength(2);
      expect(dispatched[1].detail).toEqual({
        symbol: 'BTCUSD',
        draft: {
          side: 'SELL',
          volume: 0.02,
          sl: 81774.9,
          tp: 81734.9,
          slPoints: 2000,
          tpPoints: 2000,
        },
      });
    } finally {
      window.removeEventListener('openNewOrder', onOpenNewOrder);
      resetDailyChangePriceModeRegistryForTests();
      commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
    }
  });
});
