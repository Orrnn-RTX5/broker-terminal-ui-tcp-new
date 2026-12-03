import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../../api/client';
import {
  BINARY_ORDER_ACTION_PLACE_MARKET,
  sendBinaryTcpOrder,
} from '../../../services/binaryTcpOrderClient';
import {
  assertLiveOrdersAllowed,
  clearAllReplayLiveTradingBlocks,
  isReplayLiveTradingBlocked,
  registerReplayLiveTradingBlock,
  REPLAY_LIVE_ORDER_BLOCKED_CODE,
  ReplayLiveOrderBlockedError,
  unregisterReplayLiveTradingBlock,
} from '../liveOrderGuard';

describe('liveOrderGuard — Tier-1 Hard Transport Kill-Switch', () => {
  const originalFetch = globalThis.fetch;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearAllReplayLiveTradingBlocks();
    fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });

  afterEach(() => {
    clearAllReplayLiveTradingBlocks();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('is a zero-overhead pass-through when Bar Replay is off', () => {
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(() => assertLiveOrdersAllowed('binary-tcp-order')).not.toThrow();
    expect(() => assertLiveOrdersAllowed('http-rest:POST:/orders')).not.toThrow();
  });

  it('blocks assertLiveOrdersAllowed synchronously when any replay panel is active and unblocks cleanly on exit', () => {
    registerReplayLiveTradingBlock('chart-panel-1');
    registerReplayLiveTradingBlock('chart-panel-2');
    expect(isReplayLiveTradingBlocked()).toBe(true);

    try {
      assertLiveOrdersAllowed('unit-test-channel');
      expect.unreachable('Expected ReplayLiveOrderBlockedError to be thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ReplayLiveOrderBlockedError);
      const blocked = error as ReplayLiveOrderBlockedError;
      expect(blocked.code).toBe(REPLAY_LIVE_ORDER_BLOCKED_CODE);
      expect(blocked.status).toBe(403);
      expect(blocked.retryable).toBe(false);
      expect(blocked.channel).toBe('unit-test-channel');
    }

    // Still blocked while second panel remains registered
    unregisterReplayLiveTradingBlock('chart-panel-1');
    expect(isReplayLiveTradingBlocked()).toBe(true);
    expect(() => assertLiveOrdersAllowed('unit-test-channel')).toThrow(ReplayLiveOrderBlockedError);

    // Cleanly unblocked once last active panel exits
    unregisterReplayLiveTradingBlock('chart-panel-2');
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(() => assertLiveOrdersAllowed('unit-test-channel')).not.toThrow();
  });

  it('hard-blocks sendBinaryTcpOrder before any network call when replay is active', async () => {
    registerReplayLiveTradingBlock('chart-1');

    await expect(
      sendBinaryTcpOrder({
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
      }),
    ).rejects.toMatchObject({
      name: 'ReplayLiveOrderBlockedError',
      code: REPLAY_LIVE_ORDER_BLOCKED_CODE,
      status: 403,
      retryable: false,
    });

    expect(fetchSpy).not.toHaveBeenCalled();

    // Unblock on exit: sendBinaryTcpOrder is no longer blocked by liveOrderGuard
    unregisterReplayLiveTradingBlock('chart-1');
    try {
      await sendBinaryTcpOrder({
        action: BINARY_ORDER_ACTION_PLACE_MARKET,
        accountLogin: 1001,
        symbol: 'EURUSD',
        side: 'BUY',
        volume: 0.1,
      });
    } catch (error) {
      expect(error).not.toBeInstanceOf(ReplayLiveOrderBlockedError);
    }
  });

  it('hard-blocks all apiClient live order/position mutations and /accounts/123/close-all while replay is active', async () => {
    registerReplayLiveTradingBlock('chart-1');

    const blockedCalls: Array<() => Promise<unknown>> = [
      () => apiClient.post('/orders', { symbol: 'EURUSD', side: 'BUY', volume: 0.1 }, { skipAuth: true }),
      () => apiClient.post('/orders/pending', { symbol: 'EURUSD', type: 'BUY_LIMIT', volume: 0.1, price: 1.05 }, { skipAuth: true }),
      () => apiClient.post('/orders/oco', { symbol: 'EURUSD' }, { skipAuth: true }),
      () => apiClient.post('/orders/request-quote', { symbol: 'EURUSD', side: 'buy', volume: 0.1 }, { skipAuth: true }),
      () => apiClient.post('/orders/request-quote/req-1/confirm', { request_id: 'req-1' }, { skipAuth: true }),
      () => apiClient.post('/positions/close-by', { ticket: 1, otherTicket: 2 }, { skipAuth: true }),
      () => apiClient.put('/positions/12345', { sl: 1.08, tp: 1.12 }, { skipAuth: true }),
      () => apiClient.post('/positions/12345/close', {}, { skipAuth: true }),
      () => apiClient.delete('/orders/pending/789', { skipAuth: true }),
      () => apiClient.delete('/orders/oco/789', { skipAuth: true }),
      () => apiClient.post('/accounts/123/close-all', {}, { skipAuth: true }),
    ];

    for (const invoke of blockedCalls) {
      await expect(invoke()).rejects.toMatchObject({
        name: 'ReplayLiveOrderBlockedError',
        code: REPLAY_LIVE_ORDER_BLOCKED_CODE,
        status: 403,
        retryable: false,
      });
    }

    // Zero egress reached fetch across all 9 live order channels
    expect(fetchSpy).not.toHaveBeenCalled();

    // Read-only GET requests (e.g. historical candles) are NOT blocked by liveOrderGuard
    try {
      await apiClient.get('/candles/EURUSD', {
        skipAuth: true,
        baseUrl: 'http://127.0.0.1:8080',
        skipDynamicUrl: true,
      });
    } catch (error) {
      expect(error).not.toBeInstanceOf(ReplayLiveOrderBlockedError);
    }

    // Unblock cleanly on replay exit
    unregisterReplayLiveTradingBlock('chart-1');
    expect(isReplayLiveTradingBlocked()).toBe(false);

    for (const invoke of [
      () => apiClient.post('/orders', { symbol: 'EURUSD', side: 'BUY', volume: 0.1 }, {
        skipAuth: true,
        baseUrl: 'http://127.0.0.1:8080',
        skipDynamicUrl: true,
      }),
      () => apiClient.post('/accounts/123/close-all', {}, {
        skipAuth: true,
        baseUrl: 'http://127.0.0.1:8080',
        skipDynamicUrl: true,
      }),
    ]) {
      try {
        await invoke();
      } catch (error) {
        expect(error).not.toBeInstanceOf(ReplayLiveOrderBlockedError);
      }
    }
  });
});
