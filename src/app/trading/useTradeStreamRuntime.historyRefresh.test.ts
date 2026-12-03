// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const binaryOrderMock = vi.hoisted(() => ({
  enabled: false,
  activeCount: 0,
}));

vi.mock('../../services/binaryTcpOrderClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/binaryTcpOrderClient')>();
  return {
    ...actual,
    isBinaryTcpOrderEnabled: () => binaryOrderMock.enabled,
    getActiveBinaryTcpOrderCount: () => binaryOrderMock.activeCount,
  };
});

import { beginPositionsRead, useAppStore, type Position } from '../../store/useAppStore';
import { useTradeStreamRuntime } from './useTradeStreamRuntime';
import {
  STREAM_CLOSE_FALLBACK_MS,
  STREAM_HISTORY_LEAD_MS,
  STREAM_HISTORY_WINDOW_MS,
} from './tradeHistoryFreshness';

// Same NATS close payloads as useTradeStreamRuntime.closeFrames.test.ts (ETHUSD ticket 12065).
const PAYLOAD_CLOSED = `{"data": {"lots": 0.010000000000000000, "side": "sell", "action": "closed", "status": "closed", "symbol": "ETHUSD", "ticket": 12065, "volume": 0.010000000000000000, "broker_id": "trivanta-markets", "price_open": 2399.320000000000000000, "time_create": 1792658095, "time_update": 1792658099, "update_kind": "snapshot", "account_login": 200036, "pnl_available": false, "state_version": "3", "position_ticket": 12065, "realized_profit": -0.090000000000000000, "volume_remaining": 0}, "type": "position_closed", "event_id": "c90d6484-034a-4605-a9c7-d363401b747b", "update_kind": "snapshot"}`;

const LOGIN = 200036;
const POSITIONS_CHANNEL = `positions.${LOGIN}`;

const openPosition = (overrides: Partial<Position> = {}): Position => ({
  id: 12065,
  symbol: 'ETHUSD',
  side: 'SELL',
  volume: 0.01,
  openPrice: 2399.32,
  currentPrice: 2402.59,
  openTime: '2026-10-22T08:34:55.000Z',
  sl: 2408.11,
  tp: 0,
  swap: 0,
  commission: 0,
  unrealizedPnL: -0.09,
  state_version: '2',
  ...overrides,
} as Position);

describe('stream-driven history refetch', () => {
  let handler: ((message: unknown) => void) | undefined;
  let refreshOrdersAndHistory: Mock<(login?: number) => Promise<void>>;
  let liveLogin: number;
  let unmount: (() => void) | undefined;
  const subscribe = vi.fn((_channel: string, callback: (data: unknown) => void) => {
    handler = callback;
    return () => undefined;
  });
  const deliver = (channel: string, payload: unknown) => {
    handler?.({ channel, data: payload });
  };
  const deliverClose = () => deliver(POSITIONS_CHANNEL, JSON.parse(PAYLOAD_CLOSED));
  const deliverOrderFrame = (ticket: number) => deliver(`orders.${LOGIN}`, {
    type: 'order_update',
    data: { ticket, symbol: 'ETHUSD', state_version: 2 },
  });
  const deliverDealFrame = (ticket: number) => deliver(`deals.${LOGIN}`, {
    type: 'deal_add',
    data: { ticket, symbol: 'ETHUSD', position_id: 12065 },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    binaryOrderMock.enabled = false;
    binaryOrderMock.activeCount = 0;
    useAppStore.getState().reset();
    useAppStore.setState({ accountId: String(LOGIN), isAuthenticated: true });
    handler = undefined;
    liveLogin = LOGIN;
    subscribe.mockClear();
    refreshOrdersAndHistory = vi.fn<(login?: number) => Promise<void>>(() => Promise.resolve());
    const mounted = renderHook(() => useTradeStreamRuntime({
      isAuthenticated: true,
      subscribe,
      isSessionActive: () => true,
      getAcceptedChannelLogin: (channel?: string) => (
        channel?.startsWith('positions.')
        || channel?.startsWith('orders.')
        || channel?.startsWith('deals.')
        || channel?.startsWith('state.')
          ? LOGIN
          : null
      ),
      getLiveTradingLogin: () => liveLogin,
      incrementPositionsStreamVersion: vi.fn(),
      hasServerClosedTicket: () => false,
      markServerClosedTickets: vi.fn(),
      markTradeWsMessage: vi.fn(),
      reconcileOptimisticClosedPositions: (positions) => positions,
      refreshOrdersAndHistory,
      reloadMarketSymbols: vi.fn(),
    }));
    unmount = mounted.unmount;
    useAppStore.getState().setPositions([openPosition()], { readStartedAt: beginPositionsRead() });
  });

  afterEach(() => {
    unmount?.();
    unmount = undefined;
    vi.useRealTimers();
  });

  it('a position_closed frame refetches once after the lead delay, then once more from the close fallback', () => {
    deliverClose();
    vi.advanceTimersByTime(STREAM_HISTORY_LEAD_MS - 1);
    expect(refreshOrdersAndHistory).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    expect(refreshOrdersAndHistory).toHaveBeenLastCalledWith(LOGIN);

    vi.advanceTimersByTime(STREAM_CLOSE_FALLBACK_MS - STREAM_HISTORY_LEAD_MS - 1);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(STREAM_CLOSE_FALLBACK_MS * 4);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(2);
  });

  it('a burst of close, order and deal frames coalesces into one leading refetch', () => {
    deliverClose();
    deliverOrderFrame(12065);
    deliverDealFrame(12067);
    vi.advanceTimersByTime(STREAM_HISTORY_LEAD_MS);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(STREAM_CLOSE_FALLBACK_MS - STREAM_HISTORY_LEAD_MS);
    // The close fallback adds one more, bounded by the last close frame; no trailing refetch.
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(STREAM_HISTORY_WINDOW_MS * 4);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(2);
  });

  it('a frame that lands inside the lead lag window re-arms one trailing refetch 250 ms after the last frame', () => {
    deliverOrderFrame(12065);
    vi.advanceTimersByTime(30);
    deliverOrderFrame(12066);
    vi.advanceTimersByTime(STREAM_HISTORY_LEAD_MS - 30);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);

    // Last frame at +30, so the trailing refetch is due at +280.
    vi.advanceTimersByTime(STREAM_HISTORY_WINDOW_MS - 21);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(2);
  });

  it('a tail frame at +245 ms gets a later refetch 250 ms after it', () => {
    deliverOrderFrame(12065);
    vi.advanceTimersByTime(245);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);

    deliverOrderFrame(12066);
    vi.advanceTimersByTime(STREAM_HISTORY_WINDOW_MS - 1);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(2);
  });

  it('pnl-only position frames update the store and do not refetch history', () => {
    deliver(POSITIONS_CHANNEL, {
      type: 'pnl_update',
      positions: [{
        ticket: 12065,
        update_kind: 'pnl',
        state_version: '2',
        profit: -0.05,
        price_current: 2402.6,
        price_time_msc: 2000,
      }],
    });
    vi.advanceTimersByTime(STREAM_CLOSE_FALLBACK_MS * 2);

    expect(useAppStore.getState().positions[0]).toMatchObject({ id: 12065, profit: -0.05 });
    expect(refreshOrdersAndHistory).not.toHaveBeenCalled();
  });

  it('a login switch mid-window does not refetch the old login', () => {
    deliverClose();
    vi.advanceTimersByTime(10);
    liveLogin = LOGIN + 1;
    vi.advanceTimersByTime(STREAM_CLOSE_FALLBACK_MS * 2);

    expect(refreshOrdersAndHistory).not.toHaveBeenCalled();
  });

  it('unmount with a pending refetch flushes it once and leaves no timers behind', () => {
    deliverClose();
    vi.advanceTimersByTime(10);
    unmount?.();
    unmount = undefined;
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    expect(refreshOrdersAndHistory).toHaveBeenLastCalledWith(LOGIN);

    vi.advanceTimersByTime(STREAM_CLOSE_FALLBACK_MS * 4);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
  });

  it('anchors pending-order filled feedback to the chart bottom-left inside the chart', () => {
    const feedbackEvents: CustomEvent[] = [];
    const onFeedback = (event: Event) => feedbackEvents.push(event as CustomEvent);
    window.addEventListener('rtx:order-feedback', onFeedback);
    try {
      useAppStore.setState({
        orders: [{
          id: 901001,
          ticket: 901001,
          symbol: 'ETHUSD',
          type: 'buy_limit',
          side: 'BUY',
          volume: 0.1,
          price: 2350,
          status: 'PENDING',
        } as never],
      });
      deliver(`orders.${LOGIN}`, {
        type: 'order_filled',
        data: {
          ticket: 901001,
          symbol: 'ETHUSD',
          side: 'buy',
          order_type: 'buy_limit',
          volume: 0.1,
          price: 2350,
          status: 'filled',
          filled_at: Math.floor(Date.now() / 1000) + 1,
        },
      });
      expect(feedbackEvents).toHaveLength(1);
      expect(feedbackEvents[0].detail).toMatchObject({
        type: 'success',
        notice: expect.objectContaining({
          title: 'Pending Order Filled',
          placement: 'chart-bottom-left',
          execution: expect.objectContaining({
            side: 'BUY',
            orderType: 'BUY LIMIT',
            symbol: 'ETHUSD',
            volume: '0.10',
            ticket: '901001',
          }),
        }),
      });
    } finally {
      window.removeEventListener('rtx:order-feedback', onFeedback);
    }
  });

  it('unmount after the burst has settled leaves nothing to flush or fire', () => {
    deliverOrderFrame(12065);
    vi.advanceTimersByTime(STREAM_HISTORY_LEAD_MS);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    unmount?.();
    unmount = undefined;

    vi.advanceTimersByTime(STREAM_CLOSE_FALLBACK_MS * 4);
    expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
  });

  describe('remote pending-order refresh vs in-flight binary orders', () => {
    beforeEach(() => {
      binaryOrderMock.enabled = true;
      binaryOrderMock.activeCount = 0;
    });

    it.each([
      { label: 'orders.* create', channel: `orders.${LOGIN}`, payload: { type: 'order_created', data: { ticket: 902001, symbol: 'ETHUSD' } } },
      { label: 'rtx5.pending_orders.* modify SL/TP', channel: `rtx5.pending_orders.${LOGIN}`, payload: { type: 'pending_order_modified', data: { ticket: 902002, sl: 2300, tp: 2500 } } },
      { label: 'pending_orders.* cancel', channel: `pending_orders.${LOGIN}`, payload: { type: 'order_cancelled', data: { ticket: 902003 } } },
      { label: 'orders.* order_updated SL/TP', channel: `orders.${LOGIN}`, payload: { type: 'order_updated', data: { ticket: 902004, price_sl: 2310, price_tp: 2490 } } },
      { label: 'state.<login> entity=orders', channel: `state.${LOGIN}`, payload: { type: 'state_changed', data: { entity: 'orders' } } },
      { label: 'rtx5.state.<login> entity=pending_orders', channel: `rtx5.state.${LOGIN}`, payload: { type: 'state_changed', entity: 'pending_orders' } },
    ])('refreshes orders immediately without 1.2s timer on $label when no binary order is in flight', ({ channel, payload }) => {
      deliver(channel, payload);

      // Should not wait 1200ms when getActiveBinaryTcpOrderCount() === 0
      vi.advanceTimersByTime(STREAM_HISTORY_LEAD_MS);
      expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
      expect(refreshOrdersAndHistory).toHaveBeenLastCalledWith(LOGIN, { skipHistory: true });

      vi.advanceTimersByTime(2_000);
      expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
    });

    it('coalesces state.<login> (entity=orders) and bridged orders.<login> into a single orders-only refresh without trade-stream-recovered churn', () => {
      const recovered = vi.fn();
      window.addEventListener('rtx:trade-stream-recovered', recovered);
      try {
        deliver(`state.${LOGIN}`, { type: 'state_changed', data: { entity: 'orders' } });
        deliver(`orders.${LOGIN}`, { type: 'state_changed', data: { entity: 'orders' } });

        vi.advanceTimersByTime(STREAM_HISTORY_LEAD_MS);
        expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
        expect(refreshOrdersAndHistory).toHaveBeenLastCalledWith(LOGIN, { skipHistory: true });
        expect(recovered).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('rtx:trade-stream-recovered', recovered);
      }
    });

    it('keeps the 1200ms backoff intact while a local binary order is in flight (getActiveBinaryTcpOrderCount() > 0)', () => {
      binaryOrderMock.activeCount = 1;
      deliver(`rtx5.pending_orders.${LOGIN}`, {
        type: 'order_modified',
        data: { ticket: 902005, sl: 2305, tp: 2510 },
      });

      vi.advanceTimersByTime(STREAM_HISTORY_LEAD_MS);
      expect(refreshOrdersAndHistory).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1_149);
      expect(refreshOrdersAndHistory).not.toHaveBeenCalled();

      // Still active at 1200ms -> defers by another 600ms
      vi.advanceTimersByTime(1);
      expect(refreshOrdersAndHistory).not.toHaveBeenCalled();

      binaryOrderMock.activeCount = 0;
      vi.advanceTimersByTime(600);
      expect(refreshOrdersAndHistory).toHaveBeenCalledTimes(1);
      expect(refreshOrdersAndHistory).toHaveBeenLastCalledWith(LOGIN, { skipHistory: true });
    });
  });
});
