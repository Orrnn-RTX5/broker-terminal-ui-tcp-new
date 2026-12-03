// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  enqueueLiveTick: vi.fn(),
  refreshTokenAhead: vi.fn(async () => null as string | null),
}));

vi.mock('./liveTickDispatcher', () => ({
  enqueueLiveTick: mocks.enqueueLiveTick,
}));

vi.mock('../api/brokerApi', () => ({
  brokerApi: {
    refreshTokenAhead: mocks.refreshTokenAhead,
  },
}));

import {
  destroyWebSocketService,
  ENHANCED_WS_OPEN_TIMEOUT_MS,
  ENHANCED_WS_STABLE_OPEN_MS,
  EnhancedWebSocketService,
  getEnhancedWebSocketService,
  isExactAccountStreamChannel,
  isEnhancedStoreHandledTickFrame,
  releaseEnhancedWebSocketService,
  type WebSocketMessage,
} from './websocket-enhanced';
import { commitBrokerAccountSessionScope, emitSessionChange } from './brokerSession';
import { ApiError } from '../api/client';
import { WEB_TERMINAL_SSO_SESSION_KEY } from '../app/session/sessionIdentity';
import { useAppStore } from '../store/useAppStore';
import {
  registerDailyChangePriceModes,
  resetDailyChangePriceModeRegistryForTests,
} from './dailyChangePriceModeRegistry';

type TestableService = {
  handleMessage: (message: WebSocketMessage) => void;
  sendPing: () => void;
};

class ConnectingWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: ConnectingWebSocket[] = [];

  readyState = ConnectingWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  constructor(public readonly url: string) {
    ConnectingWebSocket.instances.push(this);
  }

  send(payload: string): void {
    this.sent.push(payload);
  }

  open(): void {
    this.readyState = ConnectingWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  close(code?: number, reason?: string): void {
    this.readyState = ConnectingWebSocket.CLOSED;
    this.closedWith = { code, reason };
  }

  emitClose(code = 1006, reason = 'synthetic close'): void {
    this.readyState = ConnectingWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

const originalVisibilityStateDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');

const setVisibilityState = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
};

describe('EnhancedWebSocketService tick normalization', () => {
  beforeEach(() => {
    mocks.enqueueLiveTick.mockReset();
    commitBrokerAccountSessionScope({
      authenticated: false,
      brokerId: 'enhanced-ws-test',
      serverUrl: 'https://enhanced-ws.test',
    });
    resetDailyChangePriceModeRegistryForTests();
  });

  afterEach(() => {
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    resetDailyChangePriceModeRegistryForTests();
    vi.restoreAllMocks();
  });

  it('enqueues a direct tick once without changing repeated BTC prices', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const message: WebSocketMessage = {
      type: 'tick',
      symbol: 'BTCUSD',
      bid: 78_900.25,
      ask: 78_912.75,
      daily_change_pct: -0.64,
      timestamp: 1_725_000_000,
    };

    expect(isEnhancedStoreHandledTickFrame(message)).toBe(true);
    (service as unknown as TestableService).handleMessage(message);
    (service as unknown as TestableService).handleMessage(message);

    expect(mocks.enqueueLiveTick).toHaveBeenCalledTimes(2);
    expect(mocks.enqueueLiveTick.mock.calls.map(([, tick]) => ({
      bid: tick.bid,
      ask: tick.ask,
    }))).toEqual([
      { bid: 78_900.25, ask: 78_912.75 },
      { bid: 78_900.25, ask: 78_912.75 },
    ]);
    expect(mocks.enqueueLiveTick.mock.calls[0][1]).toMatchObject({
      dailyChange: -0.64,
      timestamp: 1_725_000_000_000,
      sourceTimestamp: 1_725_000_000_000,
    });

    service.destroy();
  });

  it('uses Last chart mode and the settlement baseline for a tick fallback', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    (service as unknown as TestableService).handleMessage({
      type: 'tick',
      symbol: 'FUTURE.LAST',
      bid: 110,
      ask: 111,
      last_price: 120,
      chartMode: 'by last price',
      settlementPrice: 80,
      previous_close: 100,
      timestamp: 1_725_000_000,
    });

    expect(mocks.enqueueLiveTick).toHaveBeenCalledWith('FUTURE.LAST', expect.objectContaining({
      dailyChange: 50,
    }));

    service.destroy();
  });

  it('owns and normalizes an explicit Last-mode tick without Bid/Ask', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const lastOnly: WebSocketMessage = {
      type: 'tick',
      symbol: 'FUTURE.LAST-ONLY',
      last: 120,
      chart_mode: 1,
      settlement_price: 80,
      previous_close: 100,
      timestamp: 1_725_000_000,
    };

    expect(isEnhancedStoreHandledTickFrame(lastOnly)).toBe(true);
    (service as unknown as TestableService).handleMessage(lastOnly);

    expect(mocks.enqueueLiveTick).toHaveBeenCalledWith('FUTURE.LAST-ONLY', expect.objectContaining({
      bid: 0,
      ask: 0,
      last: 120,
      dailyChange: 50,
    }));

    service.destroy();
  });

  it('uses channel-envelope chart mode before catalog mode while preserving child authority', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    registerDailyChangePriceModes([
      { symbol: 'WRAPPED.BID', brokerSpecification: { chart_mode: 1 } },
      { symbol: 'WRAPPED.LAST', brokerSpecification: { chart_mode: 0 } },
      { symbol: 'CHILD.LAST', brokerSpecification: { chart_mode: 0 } },
      { symbol: 'CHILD.UNKNOWN', brokerSpecification: { chart_mode: 0 } },
    ]);
    const messages: WebSocketMessage[] = [
      {
        type: 'channel_message',
        channel: 'ticks.WRAPPED.BID',
        chart_mode: 0,
        data: { bid: 110, ask: 111, last: 120, previous_close: 100, timestamp: 1 },
      },
      {
        type: 'channel_message',
        channel: 'ticks.WRAPPED.LAST',
        chart_mode: 1,
        data: { bid: 110, ask: 111, last: 120, previous_close: 100, timestamp: 1 },
      },
      {
        type: 'channel_message',
        channel: 'ticks.CHILD.LAST',
        chart_mode: 0,
        data: {
          bid: 110,
          ask: 111,
          last: 120,
          chart_mode: 1,
          previous_close: 100,
          timestamp: 1,
        },
      },
      {
        type: 'channel_message',
        channel: 'ticks.CHILD.UNKNOWN',
        chart_mode: 1,
        data: {
          bid: 110,
          ask: 111,
          last: 120,
          chart_mode: 'future-mode',
          previous_close: 100,
          timestamp: 1,
        },
      },
    ];

    messages.forEach((message) => {
      expect(isEnhancedStoreHandledTickFrame(message)).toBe(true);
      (service as unknown as TestableService).handleMessage(message);
    });

    expect(mocks.enqueueLiveTick.mock.calls.map(([, tick]) => tick.dailyChange)).toEqual([10, 20, 20, 10]);
    service.destroy();
  });

  it('uses envelope Daily Change fields while preserving the nearest child alias group', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const messages: WebSocketMessage[] = [
      {
        type: 'channel_message',
        channel: 'ticks.OUTER.PERCENT',
        daily_change_pct: 0.75,
        data: { bid: 110, ask: 111, previous_close: 100, timestamp: 1 },
      },
      {
        type: 'channel_message',
        channel: 'ticks.CHILD.PERCENT',
        daily_change_pct: 0.75,
        data: { bid: 110, ask: 111, dailyChange: 0.25, previous_close: 100, timestamp: 1 },
      },
      {
        type: 'channel_message',
        channel: 'ticks.OUTER.BASELINE',
        chart_mode: 1,
        last_price: 120,
        clearing_price: 80,
        previous_close: 100,
        data: { bid: 110, ask: 111, timestamp: 1 },
      },
    ];

    messages.forEach((message) => {
      expect(isEnhancedStoreHandledTickFrame(message)).toBe(true);
      (service as unknown as TestableService).handleMessage(message);
    });

    expect(mocks.enqueueLiveTick.mock.calls.map(([, tick]) => ({
      dailyChange: tick.dailyChange,
      last: tick.last,
    }))).toEqual([
      { dailyChange: 0.75, last: undefined },
      { dailyChange: 0.25, last: undefined },
      { dailyChange: 50, last: 120 },
    ]);
    service.destroy();
  });

  it('leaves nested quote wrappers to the App owner even when a wrapper carries Last metadata', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const nested: WebSocketMessage = {
      type: 'channel_message',
      channel: 'ticks.EURUSD.r',
      chart_mode: 1,
      data: {
        bid: 90,
        ask: 91,
        last: 120,
        quote: {
          symbol: 'EURUSD',
          bid: 110,
          ask: 111,
          previous_close: 100,
        },
      },
    };

    expect(isEnhancedStoreHandledTickFrame(nested)).toBe(false);
    (service as unknown as TestableService).handleMessage(nested);
    expect(mocks.enqueueLiveTick).not.toHaveBeenCalled();
    service.destroy();
  });

  it('leaves an ambiguous Last-only tick to legacy handling without guessing chart mode', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const ambiguous: WebSocketMessage = {
      type: 'tick',
      symbol: 'AMBIGUOUS.LAST-ONLY',
      last: 120,
      previous_close: 100,
      timestamp: 1_725_000_000,
    };

    expect(isEnhancedStoreHandledTickFrame(ambiguous)).toBe(false);
    (service as unknown as TestableService).handleMessage(ambiguous);
    expect(mocks.enqueueLiveTick).not.toHaveBeenCalled();

    service.destroy();
  });

  it('normalizes optional quote aliases without fabricating volume', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    (service as unknown as TestableService).handleMessage({
      type: 'tick',
      symbol: 'XAUUSD',
      bid: 4_411.09,
      ask: 4_411.2,
      high_24h: 4_430.5,
      low_24h: 4_390.25,
      last_price: 4_411.15,
      volume_24h: 12_345,
      liquidity_provider: ' Prime LP ',
      daily_open: 4_400,
      previous_close: 4_398,
      timestamp: 1_725_000_000,
    });

    expect(mocks.enqueueLiveTick).toHaveBeenCalledWith('XAUUSD', expect.objectContaining({
      high24h: 4_430.5,
      low24h: 4_390.25,
      last: 4_411.15,
      volume: 12_345,
      lp: 'Prime LP',
      open: 4_400,
      close: 4_398,
    }));

    mocks.enqueueLiveTick.mockClear();
    (service as unknown as TestableService).handleMessage({
      type: 'tick',
      symbol: 'XAUUSD',
      bid: 4_411.1,
      ask: 4_411.21,
      timestamp: 1_725_000_001,
    });

    expect(mocks.enqueueLiveTick.mock.calls[0][1].volume).toBeUndefined();
    service.destroy();
  });

  it('enqueues a suffixed channel tick exactly once and preserves envelope broker time', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    (service as unknown as TestableService).handleMessage({
      type: 'channel_message',
      channel: 'ticks.EURUSD.pro',
      timestamp: 1_725_000_000,
      data: {
        // Some gateways return the base alias inside the exact suffixed channel.
        symbol: 'EURUSD',
        bid: 1.10203,
        ask: 1.10215,
        daily_change_pct: 0.08,
      },
    });

    expect(mocks.enqueueLiveTick).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueLiveTick).toHaveBeenCalledWith('EURUSD.PRO', expect.objectContaining({
      symbol: 'EURUSD.PRO',
      bid: 1.10203,
      ask: 1.10215,
      dailyChange: 0.08,
      timestamp: 1_725_000_000_000,
      sourceTimestamp: 1_725_000_000_000,
    }));

    service.destroy();
  });

  it('uses local receipt time without fabricating broker source time', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_777_000_000_123);
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    (service as unknown as TestableService).handleMessage({
      type: 'tick',
      symbol: 'ETHUSD',
      bid: 4_600.1,
      ask: 4_601.2,
    });

    expect(mocks.enqueueLiveTick).toHaveBeenCalledOnce();
    expect(mocks.enqueueLiveTick.mock.calls[0][1]).toMatchObject({
      timestamp: 1_777_000_000_123,
      sourceTimestamp: undefined,
    });
    service.destroy();
  });

  it.each([
    ['timestamp_us', 1_788_176_700_123_456, 1_788_176_700_123],
    ['time_ns', 1_788_176_701_456_000_000, 1_788_176_701_456],
    ['event_time', '2026-09-04T08:11:40.123Z', 1_788_509_500_123],
  ])('normalizes %s broker source time without changing its identity', (key, value, expected) => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    (service as unknown as TestableService).handleMessage({
      type: 'tick',
      symbol: 'NAS100-F',
      bid: 25_100,
      ask: 25_101,
      [key]: value,
    });

    expect(mocks.enqueueLiveTick).toHaveBeenCalledWith('NAS100-F', expect.objectContaining({
      timestamp: expected,
      sourceTimestamp: expected,
    }));
    service.destroy();
  });

  it('leaves legacy and malformed quote frames for App normalization', () => {
    expect(isEnhancedStoreHandledTickFrame({
      type: 'tick', symbol: 'BTCUSD', price: 78_900,
    })).toBe(false);
    expect(isEnhancedStoreHandledTickFrame({
      type: 'channel_message', channel: 'quotes.BTCUSD', data: { bid: 1, ask: 2 },
    })).toBe(false);
    expect(isEnhancedStoreHandledTickFrame({
      type: 'channel_message', channel: 'prices', data: { bid: 1, ask: 2 },
    })).toBe(false);
    expect(isEnhancedStoreHandledTickFrame({
      type: 'update', symbol: 'BTCUSD', bid: 1, ask: 2,
    })).toBe(false);
    expect(isEnhancedStoreHandledTickFrame({
      type: 'channel_message', channel: 'ticks.BTCUSD', data: { bid: 1 },
    })).toBe(false);
  });

  it('accepts account-scoped channels only for the exact active login', () => {
    expect(isExactAccountStreamChannel('positions.200001', 'positions', '200001')).toBe(true);
    expect(isExactAccountStreamChannel('positions.200002', 'positions', '200001')).toBe(false);
    expect(isExactAccountStreamChannel('positions.200001.old', 'positions', '200001')).toBe(false);
    expect(isExactAccountStreamChannel('positions.', 'positions', '200001')).toBe(false);
    expect(isExactAccountStreamChannel('account.200001', 'account', 200001)).toBe(true);
    expect(isExactAccountStreamChannel('account.200002', 'account', 200001)).toBe(false);
  });
});

describe('EnhancedWebSocketService trade state ownership', () => {
  it('forwards backend envelopes without asynchronously overwriting the account consumer', async () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const consumerAccount = { balance: 500, equity: 523, margin: 10, freeMargin: 513,
      marginLevel: 5230, unrealizedPL: 23, currency: 'EUR', leverage: 200 };
    const consumerPosition = { id: 42, symbol: 'BTCUSD', side: 'BUY' as const, volume: 1,
      openPrice: 100, currentPrice: 123, openTime: '', sl: 0, tp: 0, swap: 0,
      commission: 0, unrealizedPnL: 23, profit: 23, state_version: '90071992547409931' };
    useAppStore.setState({ accountId: '200001', account: null, positions: [] });
    const received: WebSocketMessage[] = [];
    service.subscribe('*', message => {
      received.push(message as WebSocketMessage);
      useAppStore.getState().setAccount(consumerAccount);
      useAppStore.getState().setPositions([consumerPosition]);
    });
    const frames: WebSocketMessage[] = [
      { type: 'channel_message', channel: 'account.200001', data: { balance: 1, equity: 2 } },
      { type: 'channel_message', channel: 'positions.200001', data: { positions: [{ ticket: 99, symbol: 'EURUSD', volume: 1 }] } },
      { channel: 'metrics.200001', data: { type: 'metrics_update', data: { equity: 523 } } },
      { channel: 'positions.200001', data: { type: 'position_update', data: [{ ticket: 42, profit: 23 }] } },
    ];
    for (const frame of frames) (service as unknown as TestableService).handleMessage(frame);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(received).toEqual(frames);
    expect(useAppStore.getState().account).toEqual(consumerAccount);
    // The store normalizes merged rows (wire aliases, P&L availability); only
    // the consumer's row may be present, carrying the consumer's values.
    expect(useAppStore.getState().positions).toMatchObject([consumerPosition]);
    service.destroy();
    useAppStore.setState({ account: null, positions: [], accountId: null });
  });
});

describe('EnhancedWebSocketService connection startup', () => {
  beforeEach(() => {
    // cfcdfec: desktop EnhancedWebSocketService never constructs WebSocket; this suite covers the web broker socket.
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web',
      API_HOST: 'https://example.test',
      WS_HOST: 'wss://example.test',
      BROKER_ID: 'enhanced-ws-test',
      DEFAULT_MT5_SERVER: 'broker-server-3',
    };
    ConnectingWebSocket.instances = [];
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('broker_id', 'enhanced-ws-test');
    localStorage.setItem('server_url', 'https://example.test');
    localStorage.setItem('auth_token', 'test-token');
    setVisibilityState('visible');
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.stubGlobal('WebSocket', ConnectingWebSocket);
  });

  afterEach(() => {
    destroyWebSocketService();
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (originalVisibilityStateDescriptor) {
      Object.defineProperty(document, 'visibilityState', originalVisibilityStateDescriptor);
    } else {
      delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
    }
  });

  it('reuses the socket while the first connection is still in progress', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();
    service.connect();

    expect(ConnectingWebSocket.instances).toHaveLength(1);
    expect(ConnectingWebSocket.instances[0].readyState).toBe(ConnectingWebSocket.CONNECTING);

    service.destroy();
  });

  it('authenticates with the canonical sessionStorage token when localStorage is empty', () => {
    localStorage.removeItem('auth_token');
    sessionStorage.setItem('auth_token', 'session-only-token');
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();

    expect(ConnectingWebSocket.instances).toHaveLength(1);
    expect(new URL(ConnectingWebSocket.instances[0].url).searchParams.get('token'))
      .toBe('session-only-token');

    service.destroy();
  });

  it('sends an action-compatible ping without closing an endpoint that never advertised pong support', () => {
    vi.useFakeTimers();
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();
    const socket = ConnectingWebSocket.instances[0];
    socket.open();
    (service as unknown as TestableService).sendPing();

    expect(JSON.parse(socket.sent.at(-1) ?? '{}')).toMatchObject({
      action: 'ping',
      type: 'ping',
    });
    vi.advanceTimersByTime(60_000);

    expect(socket.readyState).toBe(ConnectingWebSocket.OPEN);
    expect(socket.closedWith).toBeNull();
    expect(ConnectingWebSocket.instances).toHaveLength(1);

    service.destroy();
  });

  it.each(['action', 'type'] as const)(
    'normalizes a pong carried by the %s field and clears its next deadline',
    (pongField) => {
      vi.useFakeTimers();
      const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

      service.connect();
      const socket = ConnectingWebSocket.instances[0];
      socket.open();

      // First pong proves that this endpoint supports the optional heartbeat.
      (service as unknown as TestableService).sendPing();
      (service as unknown as TestableService).handleMessage({ [pongField]: 'pong' });

      // The next ping now owns a deadline, which either response shape clears.
      (service as unknown as TestableService).sendPing();
      vi.advanceTimersByTime(14_999);
      (service as unknown as TestableService).handleMessage({ [pongField]: 'PONG' });
      vi.advanceTimersByTime(1);

      expect(socket.readyState).toBe(ConnectingWebSocket.OPEN);
      expect(socket.closedWith).toBeNull();

      service.destroy();
    },
  );

  it('closes and reconnects when a pong-capable endpoint later misses its heartbeat deadline', () => {
    vi.useFakeTimers();
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const states: string[] = [];
    service.onStateChange((state) => states.push(state));

    service.connect();
    const socket = ConnectingWebSocket.instances[0];
    socket.open();
    (service as unknown as TestableService).sendPing();
    (service as unknown as TestableService).handleMessage({ action: 'pong' });
    (service as unknown as TestableService).sendPing();

    vi.advanceTimersByTime(14_999);
    expect(socket.readyState).toBe(ConnectingWebSocket.OPEN);

    vi.advanceTimersByTime(1);
    expect(socket.closedWith).toEqual({
      code: 4000,
      reason: 'WebSocket heartbeat timeout',
    });
    expect(states).toContain('disconnected');
    expect(states).toContain('reconnecting');

    vi.advanceTimersByTime(1_000);
    expect(ConnectingWebSocket.instances).toHaveLength(2);

    service.destroy();
  });

  it('keeps latency unknown until a real ping/pong RTT is measured', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_788_509_500_000);
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();
    ConnectingWebSocket.instances[0].open();
    expect(service.getMetrics()).toMatchObject({ lastLatency: 0, averageLatency: 0 });

    (service as unknown as TestableService).handleMessage({
      type: 'tick', symbol: 'EURUSD', bid: 1.1, ask: 1.2, timestamp: 1_788_509_500,
    });
    expect(service.getMetrics()).toMatchObject({ lastLatency: 0, averageLatency: 0 });

    (service as unknown as TestableService).sendPing();
    vi.advanceTimersByTime(37);
    (service as unknown as TestableService).handleMessage({ action: 'pong', data: { timestamp: 1_788_509_500_000 } });
    expect(service.getMetrics()).toMatchObject({ lastLatency: 37, averageLatency: 37 });
    service.destroy();
  });

  it('suspends a live pong deadline while hidden and resubscribes after foreground', () => {
    vi.useFakeTimers();
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    service.subscribe('ticks.EURUSD.r', vi.fn());
    service.connect();
    const socket = ConnectingWebSocket.instances[0];
    socket.open();

    (service as unknown as TestableService).sendPing();
    (service as unknown as TestableService).handleMessage({ action: 'pong' });
    (service as unknown as TestableService).sendPing();
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(60_000);
    expect(socket.readyState).toBe(ConnectingWebSocket.OPEN);

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(ConnectingWebSocket.instances).toHaveLength(2);
    ConnectingWebSocket.instances[1].open();
    expect(ConnectingWebSocket.instances[1].sent.map((message) => JSON.parse(message))).toContainEqual({
      action: 'subscribe',
      channel: 'ticks.EURUSD.r',
      channels: ['ticks.EURUSD.r'],
    });
    service.destroy();
  });

  it('keeps the wildcard listener local and never subscribes the server to every channel', () => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    service.connect();
    const socket = ConnectingWebSocket.instances[0];
    socket.open();
    const wildcard = vi.fn();

    const unsubscribeWildcard = service.subscribe('*', wildcard);
    service.subscribe('ticks.EURUSD', vi.fn());
    const sent = socket.sent.map((payload) => JSON.parse(payload));
    expect(sent.some((message) => message.channel === '*' || message.channels?.includes('*'))).toBe(false);
    expect(sent).toContainEqual({ action: 'subscribe', channel: 'ticks.EURUSD', channels: ['ticks.EURUSD'] });

    (service as unknown as TestableService).handleMessage({
      type: 'channel_message', channel: 'state.123', data: { entity: 'groups' },
    } as WebSocketMessage);
    expect(wildcard).toHaveBeenCalled();

    unsubscribeWildcard();
    expect(socket.sent.map((payload) => JSON.parse(payload))
      .some((message) => message.channel === '*')).toBe(false);
    service.destroy();
  });

  it('does not reconnect a destroyed service after later session-change events', () => {
    vi.useFakeTimers();
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();
    const ownedSocket = ConnectingWebSocket.instances[0];
    service.destroy();

    emitSessionChange('token_rotation');
    emitSessionChange('login');
    vi.runOnlyPendingTimers();

    expect(ownedSocket.readyState).toBe(ConnectingWebSocket.CLOSED);
    expect(ConnectingWebSocket.instances).toHaveLength(1);
  });

  it('collapses caller URLs onto a single canonical web broker service', () => {
    // cfcdfec: web mode collapses caller URLs onto one canonical broker socket.
    const firstUrl = 'wss://one.example.test/ws/v2';
    const secondUrl = 'wss://two.example.test/ws/v2';
    const first = getEnhancedWebSocketService(firstUrl);
    const second = getEnhancedWebSocketService(secondUrl);

    expect(first).toBe(second);
    first.connect();
    second.connect();

    expect(ConnectingWebSocket.instances).toHaveLength(1);
    expect(ConnectingWebSocket.instances[0].readyState).toBe(ConnectingWebSocket.CONNECTING);
    expect(new URL(ConnectingWebSocket.instances[0].url).host).toBe('example.test');
    expect(getEnhancedWebSocketService(firstUrl)).toBe(first);
    expect(getEnhancedWebSocketService(secondUrl)).toBe(second);
  });

  it('keeps the canonical web service alive while subscribed and evicts it on final release', async () => {
    // cfcdfec: one web socket stays up while a subscriber remains, then closes on the last release.
    const sharedUrl = 'wss://shared.example.test/ws/v2';
    const shared = getEnhancedWebSocketService(sharedUrl);
    const unsubscribe = shared.subscribe('ticks.EURUSD', vi.fn());

    shared.connect();
    releaseEnhancedWebSocketService(shared);
    await Promise.resolve();

    expect(ConnectingWebSocket.instances).toHaveLength(1);
    expect(ConnectingWebSocket.instances[0].readyState).toBe(ConnectingWebSocket.CONNECTING);
    expect(getEnhancedWebSocketService(sharedUrl)).toBe(shared);

    unsubscribe();
    releaseEnhancedWebSocketService(shared);
    await Promise.resolve();
    expect(ConnectingWebSocket.instances[0].readyState).toBe(ConnectingWebSocket.CLOSED);
    expect(getEnhancedWebSocketService(sharedUrl)).not.toBe(shared);
  });

  it('times out and retries a socket that never finishes opening', () => {
    vi.useFakeTimers();
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const states: string[] = [];
    service.onStateChange((state) => states.push(state));

    service.connect();
    const stalledSocket = ConnectingWebSocket.instances[0];

    vi.advanceTimersByTime(ENHANCED_WS_OPEN_TIMEOUT_MS);

    expect(stalledSocket.readyState).toBe(ConnectingWebSocket.CLOSED);
    expect(states).toContain('disconnected');
    expect(states).toContain('reconnecting');

    vi.advanceTimersByTime(1000);
    expect(ConnectingWebSocket.instances).toHaveLength(2);

    service.destroy();
  });

  it('keeps exponential backoff across short-lived opens and resets it after a stable open', () => {
    vi.useFakeTimers();
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();
    ConnectingWebSocket.instances[0].open();
    ConnectingWebSocket.instances[0].emitClose();

    vi.advanceTimersByTime(1000);
    expect(ConnectingWebSocket.instances).toHaveLength(2);

    ConnectingWebSocket.instances[1].open();
    ConnectingWebSocket.instances[1].emitClose();
    vi.advanceTimersByTime(1999);
    expect(ConnectingWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(ConnectingWebSocket.instances).toHaveLength(3);

    ConnectingWebSocket.instances[2].open();
    vi.advanceTimersByTime(ENHANCED_WS_STABLE_OPEN_MS);
    ConnectingWebSocket.instances[2].emitClose();
    vi.advanceTimersByTime(999);
    expect(ConnectingWebSocket.instances).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(ConnectingWebSocket.instances).toHaveLength(4);

    service.destroy();
  });

  it('pauses a pending reconnect while hidden and resumes once visible', () => {
    vi.useFakeTimers();
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();
    ConnectingWebSocket.instances[0].open();
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    ConnectingWebSocket.instances[0].emitClose();

    vi.advanceTimersByTime(60_000);
    expect(ConnectingWebSocket.instances).toHaveLength(1);

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(ConnectingWebSocket.instances).toHaveLength(2);

    service.destroy();
  });

  it('adds bounded jitter to the reconnect delay', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');

    service.connect();
    ConnectingWebSocket.instances[0].open();
    ConnectingWebSocket.instances[0].emitClose();

    vi.advanceTimersByTime(1099);
    expect(ConnectingWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(ConnectingWebSocket.instances).toHaveLength(2);

    service.destroy();
  });
});

describe('EnhancedWebSocketService desktop session isolation & binary stream recovery', () => {
  beforeEach(() => {
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'desktop',
      API_HOST: 'http://127.0.0.1:8080',
      WS_HOST: 'ws://127.0.0.1:8080',
      BROKER_ID: 'desktop-test',
    };
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('broker_id', 'desktop-test');
    localStorage.setItem('server_url', 'http://127.0.0.1:8080');
    localStorage.setItem('auth_token', 'desktop-token-a');
  });

  afterEach(() => {
    destroyWebSocketService();
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('prunes private account subscriptions and clears queued messages on logout and account_change', async () => {
    const { binaryTcpMarketStream } = await import('./binaryTcpMarketStream');
    const syncSpy = vi.spyOn(binaryTcpMarketStream, 'syncAccountSubscription').mockImplementation(() => {});
    vi.spyOn(binaryTcpMarketStream, 'start').mockImplementation(() => {});
    vi.spyOn(binaryTcpMarketStream, 'forceReconnect').mockImplementation(() => {});
    vi.spyOn(binaryTcpMarketStream, 'isConnected').mockReturnValue(true);

    const service = new EnhancedWebSocketService('ws://127.0.0.1:8080/ws/v2');
    const oldPosCb = vi.fn();
    const tickCb = vi.fn();
    service.subscribe('positions.200001', oldPosCb);
    service.subscribe('ticks.EURUSD', tickCb);
    service.connect();

    const priv = service as unknown as {
      subscribers: Map<string, Set<unknown>>;
      messageQueue: unknown[];
      handleBinaryTradeEvent: (ev: {
        eventKind: number;
        accountLogin: number;
        timestampMs: number;
        channel: string;
        payload: unknown;
        rawText: string;
      }) => void;
    };
    priv.messageQueue.push({ message: { action: 'subscribe', channel: 'positions.200001' }, timestamp: Date.now(), retries: 0 });

    // account_change clears stale private channels & messageQueue before syncing new account
    localStorage.setItem('auth_token', 'desktop-token-b');
    emitSessionChange('account_change');

    expect(priv.messageQueue).toHaveLength(0);
    expect(priv.subscribers.has('positions.200001')).toBe(false);
    expect(priv.subscribers.has('ticks.EURUSD')).toBe(true);

    // logout clears token/private channels and forces account_login=0 unbind
    localStorage.removeItem('auth_token');
    service.subscribe('account.200002', oldPosCb);
    emitSessionChange('logout');

    expect(priv.subscribers.has('account.200002')).toBe(false);
    expect(syncSpy).toHaveBeenCalledWith(0, true);

    // Stray 0x3A event while logged out must be dropped
    priv.handleBinaryTradeEvent({
      eventKind: 1,
      accountLogin: 200002,
      timestampMs: Date.now(),
      channel: 'positions.200002',
      payload: { type: 'position_update', data: [] },
      rawText: '{}',
    });
    expect(oldPosCb).not.toHaveBeenCalled();

    service.destroy();
  });

  it('transitions CONNECTED -> RECONNECTING -> CONNECTED and re-syncs account sub when binaryTcpMarketStream drops and reconnects', async () => {
    const { binaryTcpMarketStream } = await import('./binaryTcpMarketStream');
    const syncSpy = vi.spyOn(binaryTcpMarketStream, 'syncAccountSubscription').mockImplementation(() => {});
    vi.spyOn(binaryTcpMarketStream, 'start').mockImplementation(() => {});
    let stateCb: ((connected: boolean) => void) | null = null;
    vi.spyOn(binaryTcpMarketStream, 'onStateChange').mockImplementation((cb) => {
      stateCb = cb;
      cb(true);
      return () => { stateCb = null; };
    });

    const service = new EnhancedWebSocketService('ws://127.0.0.1:8080/ws/v2');
    const states: string[] = [];
    service.onStateChange((state) => states.push(state));

    service.connect();
    expect(states.at(-1)).toBe('connected');
    syncSpy.mockClear();

    // Stream drops: true -> false
    stateCb?.(false);
    expect(states.at(-1)).toBe('reconnecting');

    // Stream recovers: false -> true
    stateCb?.(true);
    expect(states.at(-1)).toBe('connected');
    expect(syncSpy).toHaveBeenCalledWith(undefined, true);

    service.destroy();
  });
});

describe('EnhancedWebSocketService web auth close refreshTokenAhead recovery', () => {
  beforeEach(() => {
    mocks.refreshTokenAhead.mockReset();
    mocks.refreshTokenAhead.mockResolvedValue(null);
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web',
      API_HOST: 'https://example.test',
      WS_HOST: 'wss://example.test',
      BROKER_ID: 'enhanced-ws-test',
      DEFAULT_MT5_SERVER: 'broker-server-3',
    };
    ConnectingWebSocket.instances = [];
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('broker_id', 'enhanced-ws-test');
    localStorage.setItem('server_url', 'https://example.test');
    localStorage.setItem('auth_token', 'old-token');
    localStorage.setItem('refresh_token', 'refresh-1');
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '200001',
      brokerId: 'enhanced-ws-test',
      serverUrl: 'https://example.test',
    });
    setVisibilityState('visible');
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.stubGlobal('WebSocket', ConnectingWebSocket);
  });

  afterEach(() => {
    destroyWebSocketService();
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('calls brokerApi.refreshTokenAhead() before clearing tokens and reconnects when refresh succeeds', async () => {
    vi.useFakeTimers();
    const unauthorizedListener = vi.fn();
    window.addEventListener('auth:unauthorized', unauthorizedListener);
    mocks.refreshTokenAhead.mockImplementation(async () => {
      localStorage.setItem('auth_token', 'refreshed-token');
      return 'refreshed-token';
    });

    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    service.connect();
    const firstSocket = ConnectingWebSocket.instances[0];
    firstSocket.emitClose(4001, 'token expired');

    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.refreshTokenAhead).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('auth_token')).toBe('refreshed-token');
    expect(unauthorizedListener).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(ConnectingWebSocket.instances).toHaveLength(2);
    expect(new URL(ConnectingWebSocket.instances[1].url).searchParams.get('token')).toBe('refreshed-token');

    window.removeEventListener('auth:unauthorized', unauthorizedListener);
    service.destroy();
  });

  it('clears tokens and emits auth:unauthorized when refreshTokenAhead fails in the same session', async () => {
    const unauthorizedListener = vi.fn();
    const wsAuthFailedListener = vi.fn();
    window.addEventListener('auth:unauthorized', unauthorizedListener);
    window.addEventListener('ws-auth-failed', wsAuthFailedListener);
    mocks.refreshTokenAhead.mockRejectedValue(
      new ApiError(401, 'refresh rejected', { terminalAuthError: true }),
    );

    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    service.connect();
    ConnectingWebSocket.instances[0].emitClose(4401, 'unauthorized');

    await vi.waitFor(() => {
      expect(unauthorizedListener).toHaveBeenCalledTimes(1);
    });
    expect(mocks.refreshTokenAhead).toHaveBeenCalledTimes(1);
    expect(wsAuthFailedListener).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();

    window.removeEventListener('auth:unauthorized', unauthorizedListener);
    window.removeEventListener('ws-auth-failed', wsAuthFailedListener);
    service.destroy();
  });

  it('preserves tokens and schedules reconnect on transient refreshTokenAhead failure', async () => {
    vi.useFakeTimers();
    const unauthorizedListener = vi.fn();
    const wsAuthFailedListener = vi.fn();
    window.addEventListener('auth:unauthorized', unauthorizedListener);
    window.addEventListener('ws-auth-failed', wsAuthFailedListener);
    mocks.refreshTokenAhead.mockRejectedValue(
      new ApiError(503, 'Service unavailable', { transient: true }),
    );

    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    service.connect();
    ConnectingWebSocket.instances[0].emitClose(4001, 'token check transient');

    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.refreshTokenAhead).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('auth_token')).toBe('old-token');
    expect(localStorage.getItem('refresh_token')).toBe('refresh-1');
    expect(unauthorizedListener).not.toHaveBeenCalled();
    expect(wsAuthFailedListener).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(ConnectingWebSocket.instances).toHaveLength(2);
    expect(new URL(ConnectingWebSocket.instances[1].url).searchParams.get('token')).toBe('old-token');

    window.removeEventListener('auth:unauthorized', unauthorizedListener);
    window.removeEventListener('ws-auth-failed', wsAuthFailedListener);
    service.destroy();
  });

  it('aborts adopting or wiping tokens when another tab switches account_login while refreshTokenAhead is in flight', async () => {
    vi.useFakeTimers();
    localStorage.setItem('account_login', '200001');
    localStorage.setItem(WEB_TERMINAL_SSO_SESSION_KEY, JSON.stringify(['enhanced-ws-test', '200001']));
    useAppStore.setState({ accountId: '200001' });

    let rejectRefresh!: (error: unknown) => void;
    mocks.refreshTokenAhead.mockImplementation(() => new Promise<string | null>((_resolve, reject) => {
      rejectRefresh = reject;
    }));
    const unauthorizedListener = vi.fn();
    const wsAuthFailedListener = vi.fn();
    window.addEventListener('auth:unauthorized', unauthorizedListener);
    window.addEventListener('ws-auth-failed', wsAuthFailedListener);

    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    service.connect();
    ConnectingWebSocket.instances[0].emitClose(4001, 'token expired');

    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.refreshTokenAhead).toHaveBeenCalledTimes(1);

    // Tab 2 switches account_login in localStorage without mutating Tab 1's sessionGeneration.
    localStorage.setItem('account_login', '200002');
    localStorage.setItem(WEB_TERMINAL_SSO_SESSION_KEY, JSON.stringify(['enhanced-ws-test', '200002']));
    localStorage.setItem('auth_token', 'account-2-token');
    localStorage.setItem('refresh_token', 'account-2-refresh');

    rejectRefresh(new ApiError(401, 'refresh rejected', { terminalAuthError: true }));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(localStorage.getItem('auth_token')).toBe('account-2-token');
    expect(localStorage.getItem('refresh_token')).toBe('account-2-refresh');
    expect(unauthorizedListener).not.toHaveBeenCalled();
    expect(wsAuthFailedListener).not.toHaveBeenCalled();
    expect(ConnectingWebSocket.instances).toHaveLength(1);

    useAppStore.setState({ accountId: null });
    window.removeEventListener('auth:unauthorized', unauthorizedListener);
    window.removeEventListener('ws-auth-failed', wsAuthFailedListener);
    service.destroy();
  });

  it('does not clear a newer session tokens when session generation changes while refreshTokenAhead is in flight', async () => {
    let resolveRefresh!: (token: string | null) => void;
    mocks.refreshTokenAhead.mockImplementation(() => new Promise<string | null>((resolve) => {
      resolveRefresh = resolve;
    }));
    const unauthorizedListener = vi.fn();
    window.addEventListener('auth:unauthorized', unauthorizedListener);

    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    service.connect();
    ConnectingWebSocket.instances[0].emitClose(1008, 'policy violation');
    await vi.waitFor(() => {
      expect(mocks.refreshTokenAhead).toHaveBeenCalledTimes(1);
    });

    // Account switches while refresh is still in flight
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '200002',
      brokerId: 'enhanced-ws-test',
      serverUrl: 'https://example.test',
    });
    localStorage.setItem('auth_token', 'account-2-token');
    emitSessionChange('account_change');

    resolveRefresh(null);
    await Promise.resolve();
    await Promise.resolve();

    expect(localStorage.getItem('auth_token')).toBe('account-2-token');
    expect(unauthorizedListener).not.toHaveBeenCalled();

    window.removeEventListener('auth:unauthorized', unauthorizedListener);
    service.destroy();
  });
});

describe('EnhancedWebSocketService binary trade event channel normalization & parity', () => {
  type BinaryEventHandlerService = {
    handleBinaryTradeEvent: (ev: {
      eventKind: number;
      accountLogin: number;
      timestampMs: number;
      channel: string;
      payload: unknown;
      rawText: string;
    }) => void;
  };

  beforeEach(() => {
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'desktop',
      API_HOST: 'http://127.0.0.1:8080',
      WS_HOST: 'ws://127.0.0.1:8080',
      BROKER_ID: 'enhanced-ws-test',
    };
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('broker_id', 'enhanced-ws-test');
    localStorage.setItem('server_url', 'http://127.0.0.1:8080');
    localStorage.setItem('auth_token', 'binary-test-token');
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '200036',
      brokerId: 'enhanced-ws-test',
      serverUrl: 'http://127.0.0.1:8080',
    });
  });

  afterEach(() => {
    destroyWebSocketService();
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each([
    ['rtx5.pending_orders.200036', 2, 'orders.200036'],
    ['pending_orders.200036', 2, 'orders.200036'],
    ['pending_order.200036', 2, 'orders.200036'],
    ['accounts.200036', 3, 'account.200036'],
    ['rtx5.accounts.200036', 3, 'account.200036'],
    ['rtx5.positions.200036', 1, 'positions.200036'],
    ['rtx5.metrics.200036', 4, 'metrics.200036'],
    ['rtx5.deals.200036', 5, 'deals.200036'],
  ])('normalizes binary trade channel %s to %s', (rawChannel, eventKind, expectedChannel) => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const received: WebSocketMessage[] = [];
    service.subscribe('*', (msg) => received.push(msg as WebSocketMessage));

    (service as unknown as BinaryEventHandlerService).handleBinaryTradeEvent({
      eventKind,
      accountLogin: 200036,
      timestampMs: 1_700_000_000_000,
      channel: rawChannel,
      payload: { type: 'order_created', data: { ticket: 501 } },
      rawText: '',
    });

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      type: 'channel_message',
      channel: expectedChannel,
      topic: expectedChannel,
      account_login: 200036,
    });
    service.destroy();
  });

  it.each([
    ['state.200036', 'orders'],
    ['rtx5.state.200036', 'pending_orders'],
    ['rtx5.state.trivanta-markets.200036', 'orders'],
    ['trades.200036', 'orders'],
  ])('normalizes %s (%s) and bridges to synthetic orders.<login>', (rawChannel, entity) => {
    const service = new EnhancedWebSocketService('wss://example.test/ws/v2');
    const received: WebSocketMessage[] = [];
    service.subscribe('*', (msg) => received.push(msg as WebSocketMessage));

    (service as unknown as BinaryEventHandlerService).handleBinaryTradeEvent({
      eventKind: 6,
      accountLogin: 200036,
      timestampMs: 1_700_000_000_000,
      channel: rawChannel,
      payload: { type: 'state_changed', data: { entity } },
      rawText: '',
    });

    expect(received.map((m) => m.channel)).toEqual(['state.200036', 'orders.200036']);
    service.destroy();
  });
});
