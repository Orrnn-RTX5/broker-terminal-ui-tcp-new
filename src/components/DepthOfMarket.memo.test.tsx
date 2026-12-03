// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAccountSpreadMarkupForTests } from '../services/accountSpreadMarkup';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from '../services/dailyChangePriceModeRegistry';
import { useAppStore } from '../store/useAppStore';
import { useOneClickDisclaimerStore } from '../store/useOneClickDisclaimerStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { DepthOfMarket } from './DepthOfMarket';

const mocks = vi.hoisted(() => ({
  currentTick: null as { bid: number; ask: number; timestamp: number; volume?: number; digits?: number } | null,
  orderBook: {
    asks: [
      { price: 1.1002, volume: 10 },
      { price: 1.1003, volume: 12 },
      { price: 1.1004, volume: 15 },
      { price: 1.1005, volume: 20 },
    ],
    bids: [
      { price: 1.1000, volume: 8 },
      { price: 1.0999, volume: 11 },
      { price: 1.0998, volume: 14 },
      { price: 1.0997, volume: 18 },
    ],
  },
  rowOrderCalls: [] as string[],
}));

vi.mock('../store/useMarketDataStore', () => ({
  useCurrentTick: () => mocks.currentTick,
}));

vi.mock('../hooks/useLiveMarketData', () => ({
  useLiveOrderBook: () => ({
    orderBook: mocks.orderBook,
    loading: false,
    error: null,
  }),
}));

vi.mock('../hooks/useUiTranslation', () => ({
  useUiTranslation: () => (text: string, vars?: Record<string, unknown>) => {
    if (text === 'Sell @ {{value0}}' || text === 'Buy @ {{value0}}') {
      mocks.rowOrderCalls.push(`${text}:${String(vars?.value0 ?? '')}`);
    }
    if (!vars) return text;
    return text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars[key] ?? ''));
  },
}));

describe('DepthOfMarket memoization and tick isolation', () => {
  beforeEach(() => {
    mocks.rowOrderCalls.length = 0;
    mocks.currentTick = { bid: 1.1000, ask: 1.1002, timestamp: 1, volume: 2, digits: 5 };
    mocks.orderBook = {
      asks: [
        { price: 1.1002, volume: 10 },
        { price: 1.1003, volume: 12 },
        { price: 1.1004, volume: 15 },
        { price: 1.1005, volume: 20 },
      ],
      bids: [
        { price: 1.1000, volume: 8 },
        { price: 1.0999, volume: 11 },
        { price: 1.0998, volume: 14 },
        { price: 1.0997, volume: 18 },
      ],
    };
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    const canvasContext = {
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineJoin: 'miter',
      lineCap: 'butt',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      scale: vi.fn(),
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      arc: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      roundRect: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      measureText: (text: string) => ({ width: text.length * 8 }),
      fillText: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      canvasContext as unknown as CanvasRenderingContext2D,
    );
    resetAccountSpreadMarkupForTests();
    resetDailyChangePriceModeRegistryForTests();
    registerDailyChangePriceModes([{ symbol: 'EURUSD', digits: 5 }]);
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
    vi.restoreAllMocks();
  });

  it('does not re-render DepthLadderRow elements when live ticks update spread and market buttons without changing orderBook', () => {
    const onPlaceOrder = vi.fn();
    const view = render(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);
    expect(mocks.rowOrderCalls.length).toBeGreaterThanOrEqual(8);
    mocks.rowOrderCalls.length = 0;

    for (let i = 1; i <= 5; i += 1) {
      mocks.currentTick = {
        bid: 1.1000 + i * 0.00001,
        ask: 1.1002 + i * 0.00002,
        timestamp: 1 + i,
        volume: 2 + i,
        digits: 5,
      };
      view.rerender(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);
    }

    expect(mocks.rowOrderCalls.length).toBe(0);
    expect(view.container.querySelector('.rtx-dom-exec-btn--sell')?.textContent).toContain('1.10005');
    expect(view.container.querySelector('.rtx-dom-exec-btn--buy')?.textContent).toContain('1.10030');
  });

  it('re-renders only changed ladder levels when orderBook updates a single bid row', () => {
    const onPlaceOrder = vi.fn();
    const view = render(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);
    mocks.rowOrderCalls.length = 0;

    mocks.orderBook = {
      asks: mocks.orderBook.asks,
      bids: [
        mocks.orderBook.bids[0],
        { price: 1.0999, volume: 99 },
        mocks.orderBook.bids[2],
        mocks.orderBook.bids[3],
      ],
    };
    view.rerender(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);

    expect(mocks.rowOrderCalls).toEqual(['Buy @ {{value0}}:1.09990']);
  });

  it('preserves order routing from ladder rows and market buttons after rapid tick updates', () => {
    const onPlaceOrder = vi.fn();
    const view = render(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);

    mocks.currentTick = { bid: 1.1001, ask: 1.1003, timestamp: 10, volume: 5, digits: 5 };
    view.rerender(<DepthOfMarket symbol="EURUSD" onPlaceOrder={onPlaceOrder} />);

    fireEvent.click(view.container.querySelector('.rtx-dom-exec-btn--sell')!);
    fireEvent.click(view.container.querySelector('.rtx-dom-exec-btn--buy')!);
    fireEvent.click(view.container.querySelectorAll('.rtx-dom-trade-btn--buy')[0]!);

    expect(onPlaceOrder).toHaveBeenCalledTimes(3);
    expect(onPlaceOrder.mock.calls[0][0]).toMatchObject({ side: 'SELL', price: 1.1001, execution: 'market' });
    expect(onPlaceOrder.mock.calls[1][0]).toMatchObject({ side: 'BUY', price: 1.1003, execution: 'market' });
    expect(onPlaceOrder.mock.calls[2][0]).toMatchObject({ side: 'BUY', price: 1.1000, execution: 'limit' });
  });
});
