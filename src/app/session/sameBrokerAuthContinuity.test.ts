// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  commitBrokerAccountSessionScope,
  emitSessionChange,
  getCommittedBrokerMarketScopeKey,
  isSameBrokerMarketSessionChange,
  persistBrokerSessionDiscovery,
} from '../../services/brokerSession';
import { candleCache } from '../../services/candleCache';
import { candleAggregationService, type OHLCV } from '../../services/candleAggregationService';
import {
  enqueueLiveTick,
  flushLiveTicks,
  resetLiveMarketDataSession,
} from '../../services/liveTickDispatcher';
import { useAppStore } from '../../store/useAppStore';
import { JOURNAL_WELCOME_MESSAGE, useSystemJournalStore } from '../../store/useSystemJournalStore';
import { useOneClickDisclaimerStore } from '../../store/useOneClickDisclaimerStore';
import {
  clearTradeOrderLatencySamples,
  getJournalTradeOrderLatencySamples,
  getTradeOrderLatencySamples,
  recordTradeOrderLatency,
  TRADE_ORDER_LATENCY_CLEARED_EVENT,
} from '../../services/orderLatencyTelemetry';
import {
  getTradeOverlayOptimisticClosedSnapshots,
  rememberTradeOverlayOptimisticClosedSnapshots,
} from '../../services/tradeOverlayHistory';
import { requestPositionSnapshotRevalidation } from '../../services/positionSnapshotSafety';

const minute = Math.floor(Date.UTC(2026, 9, 9, 10, 0) / 1000);
const sampleCandles: OHLCV[] = [
  { time: minute - 60, open: 100, high: 102, low: 99, close: 101, volume: 10, isComplete: true },
  { time: minute, open: 101, high: 103, low: 100, close: 102, volume: 8, isComplete: false },
];

describe('same-broker login/logout market continuity', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    resetLiveMarketDataSession();
    candleCache.clearAll();
    candleAggregationService.clearAll();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    resetLiveMarketDataSession();
    candleCache.clearAll();
    candleAggregationService.clearAll();
  });

  it('preserves broker market scope, live ticks, and candle caches across same-broker login, account switch, and logout', () => {
    localStorage.setItem('broker_id', 'yo4x');
    localStorage.setItem('server_url', 'https://broker-a.example');
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'yo4x',
      serverUrl: 'https://broker-a.example',
    });
    const guestMarketScope = getCommittedBrokerMarketScopeKey();
    expect(guestMarketScope).toBeTruthy();

    // Seed live ticks + candle caches as guest
    const cacheKey = candleCache.createKey({
      scope: 'https://broker-a.example/api/v2',
      symbol: 'EURUSD',
      timeframe: 'M1',
      limit: 300,
    });
    candleCache.setLatest(cacheKey, sampleCandles, {
      scope: 'https://broker-a.example/api/v2',
      symbol: 'EURUSD',
      timeframe: 'M1',
      limit: 300,
    });
    candleAggregationService.loadHistoricalCandles('EURUSD', 'M1', sampleCandles);
    enqueueLiveTick('EURUSD', {
      symbol: 'EURUSD',
      bid: 1.105,
      ask: 1.1052,
      spread: 0.0002,
      timestamp: Date.now(),
      sourceTimestamp: Date.now(),
    });
    flushLiveTicks();
    expect(useAppStore.getState().ticks.EURUSD?.bid).toBe(1.105);

    // 1. Login on the same broker
    localStorage.setItem('auth_token', 'token-1');
    useAppStore.getState().setAuthenticated(true, '200001', 'token-1');
    expect(getCommittedBrokerMarketScopeKey()).toBe(guestMarketScope);
    expect(useAppStore.getState().ticks.EURUSD?.bid).toBe(1.105);
    expect(candleCache.getLatest(cacheKey)?.candles).toHaveLength(2);
    expect(candleAggregationService.getCandlesForHydration('EURUSD', 'M1')).toHaveLength(2);

    // 2. Switch to another account on the same broker
    localStorage.setItem('auth_token', 'token-2');
    useAppStore.getState().setAuthenticated(true, '200002', 'token-2');
    expect(getCommittedBrokerMarketScopeKey()).toBe(guestMarketScope);
    expect(useAppStore.getState().ticks.EURUSD?.bid).toBe(1.105);
    expect(candleCache.getLatest(cacheKey)?.candles).toHaveLength(2);
    expect(candleAggregationService.getCandlesForHydration('EURUSD', 'M1')).toHaveLength(2);

    // 3. Logout back to guest on the same broker
    useAppStore.getState().logout();
    expect(getCommittedBrokerMarketScopeKey()).toBe(guestMarketScope);
    expect(useAppStore.getState().ticks.EURUSD?.bid).toBe(1.105);
    expect(candleCache.getLatest(cacheKey)?.candles).toHaveLength(2);
    expect(candleAggregationService.getCandlesForHydration('EURUSD', 'M1')).toHaveLength(2);
  });

  it('clears ticks, candles, and rotates market scope when switching to a different broker', () => {
    vi.stubGlobal('electron', { window: {} });
    localStorage.setItem('broker_id', 'broker-a');
    localStorage.setItem('server_url', 'https://broker-a.example');
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'broker-a',
      serverUrl: 'https://broker-a.example',
    });
    const brokerAMarketScope = getCommittedBrokerMarketScopeKey();

    const cacheKey = candleCache.createKey({
      scope: 'https://broker-a.example/api/v2',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      limit: 300,
    });
    candleCache.setLatest(cacheKey, sampleCandles, {
      scope: 'https://broker-a.example/api/v2',
      symbol: 'XAUUSD',
      timeframe: 'M1',
      limit: 300,
    });
    candleAggregationService.loadHistoricalCandles('XAUUSD', 'M1', sampleCandles);
    enqueueLiveTick('XAUUSD', {
      symbol: 'XAUUSD',
      bid: 2450.5,
      ask: 2450.7,
      spread: 0.2,
      timestamp: Date.now(),
      sourceTimestamp: Date.now(),
    });
    flushLiveTicks();
    expect(useAppStore.getState().ticks.XAUUSD?.bid).toBe(2450.5);

    // Switch to a different broker via discovery + login
    persistBrokerSessionDiscovery(
      {
        broker_id: 'broker-b',
        server_url: 'https://broker-b.example',
        backend_url: 'https://broker-b.example',
        access_token: 'token-b',
      },
      { notifySessionChange: false, notifyAuthTokenUpdate: false },
    );
    useAppStore.getState().setAuthenticated(true, '300001', 'token-b');

    expect(getCommittedBrokerMarketScopeKey()).not.toBe(brokerAMarketScope);
    expect(useAppStore.getState().ticks).toEqual({});
    expect(candleCache.getLatest(cacheKey)).toBeNull();
    expect(candleAggregationService.getCandlesForHydration('XAUUSD', 'M1')).toEqual([]);
  });

  it('fails closed when session changes are emitted without a committed same-broker transition', () => {
    candleAggregationService.loadHistoricalCandles('BTCUSD', 'M1', sampleCandles);
    expect(isSameBrokerMarketSessionChange('logout')).toBe(false);
    emitSessionChange('logout');
    expect(candleAggregationService.getCandlesForHydration('BTCUSD', 'M1')).toEqual([]);
  });

  it('clears account-scoped logs, telemetry, optimistic closed history, snapshot revalidation, and disclaimer modal on same-broker logout while preserving ticks and candles', async () => {
    vi.useFakeTimers();
    const toolboxRefreshSpy = vi.fn();
    const latencyClearedSpy = vi.fn();
    window.addEventListener('rtx:toolbox-trade-refresh', toolboxRefreshSpy);
    window.addEventListener(TRADE_ORDER_LATENCY_CLEARED_EVENT, latencyClearedSpy);

    try {
      localStorage.setItem('broker_id', 'orrnn');
      localStorage.setItem('server_url', 'https://broker-a.example');
      commitBrokerAccountSessionScope({
        authenticated: false,
        accountId: null,
        brokerId: 'orrnn',
        serverUrl: 'https://broker-a.example',
      });
      const guestMarketScope = getCommittedBrokerMarketScopeKey();

      // Seed market data (must survive logout)
      const cacheKey = candleCache.createKey({
        scope: 'https://broker-a.example/api/v2',
        symbol: 'BTCUSD',
        timeframe: 'M1',
        limit: 300,
      });
      candleCache.setLatest(cacheKey, sampleCandles, {
        scope: 'https://broker-a.example/api/v2',
        symbol: 'BTCUSD',
        timeframe: 'M1',
        limit: 300,
      });
      candleAggregationService.loadHistoricalCandles('BTCUSD', 'M1', sampleCandles);
      enqueueLiveTick('BTCUSD', {
        symbol: 'BTCUSD',
        bid: 47472.15,
        ask: 47480.15,
        spread: 8,
        timestamp: Date.now(),
        sourceTimestamp: Date.now(),
      });
      flushLiveTicks();

      // Login as account 200018 and populate account-scoped state
      localStorage.setItem('auth_token', 'token-200018');
      useAppStore.getState().setAuthenticated(true, '200018', 'token-200018');
      expect(useSystemJournalStore.getState().logs.some((entry) => entry.message.includes('200018'))).toBe(true);

      clearTradeOrderLatencySamples();
      latencyClearedSpy.mockClear();
      recordTradeOrderLatency({
        phase: 'placement_terminal',
        transport: 'websocket',
        traceId: 'trace-1',
        clientOrderId: 'cid-1',
        sessionScope: 'authenticated|200018|orrnn|https://broker-a.example',
        symbol: 'BTCUSD',
        side: 'buy',
        volume: 0.01,
        terminalStatus: 'filled',
        totalMs: 12,
      });
      expect(getTradeOrderLatencySamples()).toHaveLength(1);
      expect(getJournalTradeOrderLatencySamples()).toHaveLength(1);

      rememberTradeOverlayOptimisticClosedSnapshots({
        snapshots: [{
          ticket: 9001,
          symbol: 'BTCUSD',
          side: 'BUY',
          volume: 0.01,
          entryPrice: 47400,
          entryTime: minute - 60,
          exitPrice: 47480,
          exitTime: minute,
          profit: 0.8,
        }],
      });
      expect(getTradeOverlayOptimisticClosedSnapshots('BTCUSD')).toHaveLength(1);

      // Queue a trailing snapshot revalidation timer before logout
      requestPositionSnapshotRevalidation({ quietWindowMs: 500 });

      // Open the One-Click disclaimer modal before logout
      useOneClickDisclaimerStore.getState().resetSessionAcceptance();
      const disclaimerPromise = useOneClickDisclaimerStore.getState().requestOneClickAcceptance('chart-1');
      expect(useOneClickDisclaimerStore.getState().isOpen).toBe(true);

      // Perform logout + session-change modal dismissal
      useAppStore.getState().logout();
      useOneClickDisclaimerStore.getState().dismissDisclaimerForSessionChange();

      expect(await disclaimerPromise).toBe(false);
      expect(useOneClickDisclaimerStore.getState().isOpen).toBe(false);
      expect(useOneClickDisclaimerStore.getState().declinedInSession).toBe(false);

      // Advance past the queued revalidation timer — it must have been cancelled on logout
      vi.advanceTimersByTime(3_000);
      expect(toolboxRefreshSpy).not.toHaveBeenCalled();

      // Previous account's logs, latency telemetry, and optimistic closed snapshots are cleared
      expect(useSystemJournalStore.getState().logs.map((entry) => entry.message)).toEqual([JOURNAL_WELCOME_MESSAGE]);
      expect(getTradeOrderLatencySamples()).toHaveLength(0);
      expect(getJournalTradeOrderLatencySamples()).toHaveLength(0);
      expect(latencyClearedSpy).toHaveBeenCalled();
      expect(getTradeOverlayOptimisticClosedSnapshots('BTCUSD')).toHaveLength(0);

      // Same-broker Chart candles and Market Watch quotes remain continuous
      expect(getCommittedBrokerMarketScopeKey()).toBe(guestMarketScope);
      expect(useAppStore.getState().ticks.BTCUSD?.bid).toBe(47472.15);
      expect(candleCache.getLatest(cacheKey)?.candles).toHaveLength(2);
      expect(candleAggregationService.getCandlesForHydration('BTCUSD', 'M1')).toHaveLength(2);
    } finally {
      window.removeEventListener('rtx:toolbox-trade-refresh', toolboxRefreshSpy);
      window.removeEventListener(TRADE_ORDER_LATENCY_CLEARED_EVENT, latencyClearedSpy);
      vi.useRealTimers();
    }
  });
});
