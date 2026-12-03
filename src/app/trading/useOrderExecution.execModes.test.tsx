// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { beginPositionsRead, useAppStore } from '../../store/useAppStore';
import { api } from '../../services/api';
import {
  createTradeOperationContext,
  type TradeOperationContext,
} from '../../features/trading/session/tradeOperationContext';
import type { SymbolMarketStatusState } from '../../hooks/useSymbolMarketStatus';
import { useOrderExecution } from './useOrderExecution';

vi.mock('../../services/tradingAuthGate', () => ({
  requireTradingAuth: vi.fn(() => true),
}));

vi.mock('../../services/api', () => ({
  api: {
    orders: {
      placeMarketOrder: vi.fn(),
      placePendingOrder: vi.fn(),
    },
  },
}));

vi.mock('./positionRuntime', () => ({
  getChartEntryPriceForSymbol: vi.fn(() => 1.101),
  normalizePositions: vi.fn(() => [{ id: 88, symbol: 'EURUSD' }]),
  upsertImmediatePosition: vi.fn(),
}));

const openMarketStatus: SymbolMarketStatusState = {
  symbol: 'EURUSD',
  status: 'open',
  isOpen: true,
  isTradeBlocked: false,
  label: 'Market Open',
  loading: false,
  error: null,
  refreshedAt: Date.now(),
};

const createController = (ctx: TradeOperationContext) =>
  renderHook(() =>
    useOrderExecution({
      selectedMarketStatus: openMarketStatus,
      selectedSymbol: 'EURUSD',
      volume: 0.1,
      setVolume: vi.fn(),
      domSymbol: 'EURUSD',
      orderPanelSymbol: 'EURUSD',
      getAllowedSymbol: (symbol) => String(symbol),
      getLiveTradingLogin: () => 123,
      captureTradeOperationContext: () => ctx,
      isTradeOperationContextCurrent: () => true,
      refreshPositions: vi.fn().mockResolvedValue(undefined),
      refreshOrdersAndHistory: vi.fn().mockResolvedValue(undefined),
    }),
  );

describe('useOrderExecution execution-mode forwarding & read-only guard', () => {
  beforeEach(() => {
    useAppStore.getState().reset();
    useAppStore.getState().setPositions([], { readStartedAt: beginPositionsRead() });
    vi.clearAllMocks();
    vi.mocked(api.orders.placeMarketOrder).mockResolvedValue({ ticket: 88 } as never);
  });

  it('forwards order.price and order.deviation for Instant Execution submissions', async () => {
    const ctx = createTradeOperationContext('broker:123', 123, 1);
    const { result } = createController(ctx);

    await act(() =>
      result.current.handleOrderPanelSubmit({
        type: 'buy',
        symbol: 'EURUSD',
        volume: 0.25,
        price: 1.0852,
        deviation: 7,
        executionMode: 'Instant',
      }),
    );

    expect(api.orders.placeMarketOrder).toHaveBeenCalledWith(
      expect.objectContaining({
        login: 123,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.25,
        price: 1.0852,
        deviation: 7,
      }),
      expect.objectContaining({ intentAtMs: expect.any(Number) }),
    );
  });

  it('forwards deviation: 0 explicitly and omits price when Exchange submission omits price', async () => {
    const ctx = createTradeOperationContext('broker:123', 123, 1);
    const { result } = createController(ctx);

    await act(() =>
      result.current.handleOrderPanelSubmit({
        type: 'sell',
        symbol: 'EURUSD',
        volume: 0.5,
        price: 1.085,
        deviation: 0,
        executionMode: 'Instant',
      }),
    );
    expect(api.orders.placeMarketOrder).toHaveBeenLastCalledWith(
      expect.objectContaining({
        price: 1.085,
        deviation: 0,
      }),
      expect.any(Object),
    );

    await act(() =>
      result.current.handleOrderPanelSubmit({
        type: 'buy',
        symbol: 'EURUSD',
        volume: 0.5,
        executionMode: 'Exchange',
      }),
    );
    const lastPayload = vi.mocked(api.orders.placeMarketOrder).mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(lastPayload.price).toBeUndefined();
    expect(lastPayload.deviation).toBeUndefined();
  });

  it('blocks handleOrderPanelSubmit in investor read-only session', async () => {
    useAppStore.setState({ isAuthenticated: true, isInvestorSession: true });
    const ctx = createTradeOperationContext('broker:123', 123, 1);
    const { result } = createController(ctx);

    await act(() =>
      result.current.handleOrderPanelSubmit({
        type: 'buy',
        symbol: 'EURUSD',
        volume: 0.1,
        price: 1.0852,
        deviation: 3,
      }),
    );

    expect(api.orders.placeMarketOrder).not.toHaveBeenCalled();
  });
});
