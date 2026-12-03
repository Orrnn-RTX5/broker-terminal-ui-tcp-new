// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAccountSpreadMarkupForTests } from '../services/accountSpreadMarkup';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from '../services/dailyChangePriceModeRegistry';
import { useAppStore, type Order, type Position } from '../store/useAppStore';
import { useOneClickDisclaimerStore } from '../store/useOneClickDisclaimerStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { DepthOfMarket } from './DepthOfMarket';
import {
  buildDepthOwnLevelMap,
  formatDepthLotVolume,
  toDepthLevelPriceKey,
} from './depthOfMarketModel';

const mocks = vi.hoisted(() => ({
  fetchMarketDataJson: vi.fn(),
  currentTick: null as { bid: number; ask: number; timestamp: number; volume?: number; digits?: number } | null,
}));

vi.mock('../store/useMarketDataStore', () => ({
  useCurrentTick: () => mocks.currentTick,
}));

vi.mock('../hooks/useUiTranslation', () => ({
  useUiTranslation: () => (text: string, vars?: Record<string, string | number>) => {
    if (!vars) return text;
    return text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars[key] ?? ''));
  },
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
    subscribe: () => () => {},
  }),
}));

vi.mock('../services/brokerSession', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/brokerSession')>();
  return {
    ...actual,
    buildBrokerWsV2Uri: () => 'wss://broker-a.test/ws/v2',
  };
});

const makePosition = (overrides: Partial<Position> = {}): Position => ({
  id: 1,
  symbol: 'EURUSD',
  side: 'BUY',
  volume: 0.25,
  openPrice: 1.1,
  currentPrice: 1.1002,
  openTime: '2026-12-03T00:00:00Z',
  sl: 0,
  tp: 0,
  swap: 0,
  commission: 0,
  unrealizedPnL: 0,
  ...overrides,
});

const makeOrder = (overrides: Partial<Order> = {}): Order => ({
  id: 'ord-1',
  symbol: 'EURUSD',
  type: 'LIMIT',
  side: 'BUY',
  volume: 0.1,
  price: 1.0999,
  status: 'PENDING',
  createdAt: '2026-12-03T00:00:00Z',
  ...overrides,
});

describe('depthOfMarketModel own level indexing', () => {
  it('formats price keys and lot volumes cleanly with both known and null digits', () => {
    expect(toDepthLevelPriceKey(1.1, 5)).toBe('1.10000');
    expect(toDepthLevelPriceKey(1.100004, 5)).toBe('1.10000');
    expect(toDepthLevelPriceKey(1.1, null)).toBe('1.1');
    expect(toDepthLevelPriceKey(0, 5)).toBe('');

    expect(formatDepthLotVolume(0.5)).toBe('0.50');
    expect(formatDepthLotVolume(0.1 + 0.2)).toBe('0.30');
    expect(formatDepthLotVolume(0.005)).toBe('0.005');
  });

  it('indexes and aggregates own positions and active pending orders for the normalized symbol only', () => {
    const map = buildDepthOwnLevelMap(
      ' eurusd ',
      [
        makePosition({ id: 1, symbol: 'EURUSD', side: 'BUY', volume: 0.2, openPrice: 1.1 }),
        makePosition({ id: 2, symbol: 'eurusd', side: 'BUY', volume: 0.3, openPrice: 1.100004 }),
        makePosition({ id: 3, symbol: 'EURUSD', side: 'SELL', volume: 0.25, openPrice: 1.1002 }),
        makePosition({ id: 4, symbol: 'GBPUSD', side: 'BUY', volume: 5, openPrice: 1.1 }),
        makePosition({ id: 5, symbol: 'EURUSD.VIP', side: 'BUY', volume: 2, openPrice: 1.1 }),
      ],
      [
        makeOrder({ id: 'o1', symbol: 'EURUSD', type: 'LIMIT', side: 'BUY', volume: 0.1, price: 1.0999, status: 'PENDING' }),
        makeOrder({ id: 'o2', symbol: 'EURUSD', type: 'STOP', side: 'SELL', volume: 0.15, price: 1.1003, status: 'PENDING' }),
        makeOrder({ id: 'o3', symbol: 'EURUSD', type: 'STOP', side: 'SELL', volume: 0.15, price: 1.1003, status: 'PENDING' }),
        makeOrder({ id: 'o4', symbol: 'EURUSD', type: 'LIMIT', side: 'BUY', volume: 1.0, price: 1.0998, status: 'FILLED' }),
        makeOrder({ id: 'o5', symbol: 'EURUSD', type: 'LIMIT', side: 'BUY', volume: 1.0, price: 1.0998, status: 'CANCELLED' }),
        makeOrder({ id: 'o6', symbol: 'USDJPY', type: 'LIMIT', side: 'BUY', volume: 2.0, price: 1.0999, status: 'PENDING' }),
      ],
      5,
    );

    expect(map.size).toBe(4);

    const buyPosLevel = map.get('1.10000');
    expect(buyPosLevel).toMatchObject({
      buyPositionCount: 2,
      buyPositionVolume: 0.5,
      netPositionSide: 'BUY',
      positionLabel: 'POS B 0.50',
      positionTooltip: 'BUY 0.50 lots (2)',
    });

    const sellPosLevel = map.get('1.10020');
    expect(sellPosLevel).toMatchObject({
      sellPositionCount: 1,
      sellPositionVolume: 0.25,
      netPositionSide: 'SELL',
      positionLabel: 'POS S 0.25',
      positionTooltip: 'SELL 0.25 lots',
    });

    const buyLimitLevel = map.get('1.09990');
    expect(buyLimitLevel).toMatchObject({
      limitOrderCount: 1,
      totalOrderCount: 1,
      totalOrderVolume: 0.1,
      orderSide: 'BUY',
      orderLabel: 'LMT B 0.10',
      orderTooltip: 'Buy Limit 0.10 lots',
    });

    const sellStopLevel = map.get('1.10030');
    expect(sellStopLevel).toMatchObject({
      stopOrderCount: 2,
      totalOrderCount: 2,
      totalOrderVolume: 0.3,
      orderSide: 'SELL',
      orderLabel: 'STP S 0.30',
      orderTooltip: 'Sell Stop 0.30 lots (2)',
    });

    expect(map.get('1.09980')).toBeUndefined();
  });

  it('aggregates hedged positions and mixed pending order types at the same price level', () => {
    const map = buildDepthOwnLevelMap(
      'XAUUSD',
      [
        makePosition({ id: 10, symbol: 'XAUUSD', side: 'BUY', volume: 0.4, openPrice: 2600.5 }),
        makePosition({ id: 11, symbol: 'XAUUSD', side: 'SELL', volume: 0.1, openPrice: 2600.5 }),
      ],
      [
        makeOrder({ id: 'x1', symbol: 'XAUUSD', type: 'LIMIT', side: 'BUY', volume: 0.2, price: 2600.5, status: 'PENDING' }),
        makeOrder({ id: 'x2', symbol: 'XAUUSD', type: 'STOP_LIMIT', side: 'SELL', volume: 0.3, price: 0, triggerPrice: 2600.5, status: 'PENDING' }),
      ],
      2,
    );

    const level = map.get('2600.50');
    expect(level).toMatchObject({
      netPositionSide: 'MIXED',
      positionLabel: 'POS B/S 0.50',
      orderSide: 'MIXED',
      orderLabel: 'ORD B/S 0.50',
      totalOrderCount: 2,
      limitOrderCount: 1,
      stopLimitOrderCount: 1,
    });
    expect(level?.orderTooltip).toContain('2 orders');
  });
});

describe('DepthOfMarket own positions & pending orders on ladder', () => {
  beforeEach(() => {
    mocks.fetchMarketDataJson.mockReset();
    mocks.currentTick = null;
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    resetAccountSpreadMarkupForTests();
    resetDailyChangePriceModeRegistryForTests();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '1001',
      authToken: 'test-token',
      positions: [],
      orders: [],
    });
    useSettingsStore.setState((s) => ({ trade: { ...s.trade, oneClickTrading: true } }));
    useOneClickDisclaimerStore.getState().setAcceptedInSession(true);
  });

  afterEach(() => {
    cleanup();
    resetAccountSpreadMarkupForTests();
    resetDailyChangePriceModeRegistryForTests();
    commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
    useOneClickDisclaimerStore.getState().resetSessionAcceptance();
    useSettingsStore.setState((s) => ({ trade: { ...s.trade, oneClickTrading: false } }));
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      positions: [],
      orders: [],
    });
    vi.unstubAllGlobals();
  });

  it('renders own position & pending order badges only for matching symbol and updates live without breaking order routing', async () => {
    commitBrokerAccountSessionScope({ authenticated: true, accountId: '1001', serverUrl: 'https://broker-a.test' });
    registerDailyChangePriceModes([{ symbol: 'EURUSD', digits: 5 }]);
    mocks.fetchMarketDataJson.mockResolvedValue({
      symbol: 'EURUSD',
      digits: 5,
      bids: [
        { price: 1.1, volume: 10 },
        { price: 1.09999, volume: 8 },
      ],
      asks: [
        { price: 1.10002, volume: 12 },
        { price: 1.10003, volume: 9 },
      ],
      timestamp: 1_700_000_000_000,
    });

    useAppStore.setState({
      positions: [
        makePosition({ id: 1, symbol: 'EURUSD', side: 'BUY', volume: 0.5, openPrice: 1.100004 }),
        makePosition({ id: 2, symbol: 'GBPUSD', side: 'SELL', volume: 1.25, openPrice: 1.10002 }),
      ],
      orders: [
        makeOrder({ id: 'o1', symbol: 'EURUSD', type: 'LIMIT', side: 'BUY', volume: 0.1, price: 1.09999, status: 'PENDING' }),
        makeOrder({ id: 'o2', symbol: 'EURUSD', type: 'STOP', side: 'SELL', volume: 0.3, price: 1.10003, status: 'PENDING' }),
        makeOrder({ id: 'o3', symbol: 'EURUSD.VIP', type: 'LIMIT', side: 'SELL', volume: 3.75, price: 1.10002, status: 'PENDING' }),
      ],
    });

    const onPlaceOrder = vi.fn();
    const view = render(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);

    await waitFor(() => {
      expect(view.container.querySelectorAll('.rtx-dom-level').length).toBeGreaterThan(0);
    });

    expect(view.container.textContent).toContain('POS B 0.50');
    expect(view.container.textContent).toContain('LMT B 0.10');
    expect(view.container.textContent).toContain('STP S 0.30');
    // Other symbols must never bleed onto EURUSD ladder
    expect(view.container.textContent).not.toContain('1.25');
    expect(view.container.textContent).not.toContain('3.75');

    const posBadge = view.container.querySelector('.rtx-dom-own-badge--pos') as HTMLElement | null;
    expect(posBadge).not.toBeNull();
    expect(posBadge?.getAttribute('aria-label')).toBe('Own position: BUY 0.50 lots');
    expect(posBadge?.closest('.rtx-dom-level')).toHaveClass('rtx-dom-level--has-position');

    const orderBadges = view.container.querySelectorAll('.rtx-dom-own-badge--order');
    expect(orderBadges).toHaveLength(2);
    expect(orderBadges[0].closest('.rtx-dom-level')).toHaveClass('rtx-dom-level--has-order');

    // Clicking the row/badge still routes an order for that price level
    fireEvent.click(posBadge!);
    expect(onPlaceOrder).toHaveBeenCalledTimes(1);
    expect(onPlaceOrder.mock.calls[0][0]).toMatchObject({
      side: 'BUY',
      price: 1.1,
      execution: 'limit',
    });
    onPlaceOrder.mockClear();

    // Clicking the trade button on a row with an own order still routes the order
    const stopOrderRow = orderBadges[0].closest('.rtx-dom-level') as HTMLElement;
    const stopOrderTradeBtn = stopOrderRow.querySelector('.rtx-dom-trade-btn') as HTMLButtonElement;
    fireEvent.click(stopOrderTradeBtn);
    expect(onPlaceOrder).toHaveBeenCalledTimes(1);
    expect(onPlaceOrder.mock.calls[0][0]).toMatchObject({
      side: 'SELL',
      price: 1.10003,
      execution: 'limit',
    });

    // Updating store positions & orders updates ladder markers live
    act(() => {
      useAppStore.setState({
        positions: [
          makePosition({ id: 3, symbol: 'EURUSD', side: 'SELL', volume: 0.25, openPrice: 1.10002 }),
        ],
        orders: [],
      });
    });

    await waitFor(() => {
      expect(view.container.textContent).toContain('POS S 0.25');
    });
    expect(view.container.textContent).not.toContain('POS B 0.50');
    expect(view.container.textContent).not.toContain('LMT B 0.10');
    expect(view.container.textContent).not.toContain('STP S 0.30');
  });

  it('matches exact raw prices when catalog digits are unknown (null)', async () => {
    mocks.fetchMarketDataJson.mockResolvedValue({
      symbol: 'RAWX',
      bids: [{ price: 42.125, volume: 4 }],
      asks: [{ price: 42.375, volume: 6 }],
      timestamp: 1_700_000_000_000,
    });

    useAppStore.setState({
      positions: [
        makePosition({ id: 9, symbol: 'RAWX', side: 'BUY', volume: 0.75, openPrice: 42.125 }),
      ],
      orders: [],
    });

    const view = render(<DepthOfMarket symbol="RAWX" onPlaceOrder={vi.fn()} />);

    await waitFor(() => {
      expect(view.container.querySelectorAll('.rtx-dom-level').length).toBe(2);
    });

    expect(view.container.textContent).toContain('POS B 0.75');
  });
});
