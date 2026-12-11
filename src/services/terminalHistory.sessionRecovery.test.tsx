// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../api/client';
import {
  clearTradeHistoryRequestCache,
  tradeGatewayApi,
  type GatewayDeal,
  type TradeHistoryDataSet,
} from '../api/tradeGateway';
import { BottomDock } from '../components/BottomDock';
import {
  commitBrokerAccountSessionScope,
  emitSessionChange,
  getActiveSessionAbortSignal,
} from './brokerSession';
import {
  loadTerminalHistory,
  peekTerminalHistory,
  resetTerminalHistorySession,
} from './terminalHistory';
import { useAppStore } from '../store/useAppStore';

vi.mock('../hooks/useToolboxTradeData', () => ({
  useToolboxTradeData: () => ({
    account: null,
    positions: [],
    pendingPositions: [],
    loading: false,
    error: null,
    login: 200001,
    restBaseUrl: '',
    wsUrl: '',
    wsState: 'connected',
    lastRestAt: null,
    lastWsAt: null,
    debug: [],
    refresh: vi.fn().mockResolvedValue(undefined),
    removePosition: vi.fn(),
    removePositionsByMode: vi.fn(),
  }),
}));

vi.mock('../components/ModifyPositionDialog', () => ({
  ModifyPositionDialog: () => null,
}));

vi.mock('../components/layout/CalendarTab', () => ({
  CalendarTab: () => null,
}));

vi.mock('../components/layout/ResearchTabs', () => ({
  CodeBaseTab: () => null,
  ArticlesTab: () => null,
  ExpertsTab: () => null,
}));

vi.mock('../components/layout/JournalTab', () => ({
  JournalTab: () => null,
}));

const makeClosedDealPair = (login: number, symbol: string, baseTicket: number): GatewayDeal[] => [
  {
    ticket: baseTicket + 1,
    position_id: baseTicket,
    account_login: login,
    symbol,
    action: 'sell',
    entry: 'entry_out',
    volume: 0.1,
    price: 1.105,
    profit: 25.5,
    commission: -0.5,
    swap: 0,
    time: 1_788_134_460,
  },
  {
    ticket: baseTicket,
    position_id: baseTicket,
    account_login: login,
    symbol,
    action: 'buy',
    entry: 'entry_in',
    volume: 0.1,
    price: 1.1,
    profit: 0,
    commission: -0.5,
    swap: 0,
    time: 1_788_134_400,
  },
];

const abortAwareResolve = <T,>(value: T): Promise<T> => {
  const signal = getActiveSessionAbortSignal();
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Session request aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      reject(signal.reason ?? new DOMException('Session request aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    queueMicrotask(() => {
      if (signal.aborted) return;
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    });
  });
};

describe('terminalHistory session recovery', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('broker_id', 'orrnn');
    localStorage.setItem('server_url', 'https://broker.example');
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'orrnn',
      serverUrl: 'https://broker.example',
    });
    resetTerminalHistorySession();
    clearTradeHistoryRequestCache();
    useAppStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
    useAppStore.getState().reset();
    resetTerminalHistorySession();
    clearTradeHistoryRequestCache();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('loads History rows when logging in and switching accounts while the History tab is already open', async () => {
    const dealsByLogin: Record<number, GatewayDeal[]> = {
      200001: makeClosedDealPair(200001, 'EURUSD', 510_000),
      200002: makeClosedDealPair(200002, 'XAUUSD', 620_000),
    };

    vi.spyOn(apiClient, 'get').mockImplementation(<T,>(endpoint: string): Promise<T> => {
      const loginMatch = /^\/(?:positions|deals|orders|accounts)\/(\d+)/.exec(endpoint);
      const login = loginMatch ? Number(loginMatch[1]) : Number(useAppStore.getState().accountId || 0);
      if (endpoint.startsWith('/positions/') && endpoint.endsWith('/history')) {
        return abortAwareResolve([] as T);
      }
      if (endpoint === '/account/deals' || endpoint.startsWith('/deals/')) {
        return abortAwareResolve((dealsByLogin[login] ?? []) as T);
      }
      if (endpoint === '/account/orders' || endpoint.startsWith('/orders/')) {
        return abortAwareResolve([] as T);
      }
      if (endpoint.startsWith('/accounts/') && endpoint.endsWith('/history')) {
        return abortAwareResolve([] as T);
      }
      throw new Error(`Unexpected request: ${endpoint}`);
    });

    render(
      <BottomDock
        height={300}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        onCloseBulk={vi.fn()}
      />,
    );

    // Open History tab in guest mode before authentication.
    fireEvent.click(screen.getByRole('button', { name: 'History — Closed orders and account history' }));
    await screen.findByLabelText('History records');

    // Login: commits scope first, then emits session change which aborts prior AbortController.
    act(() => {
      localStorage.setItem('auth_token', 'token-200001');
      useAppStore.getState().setAuthenticated(true, '200001', 'token-200001');
    });

    await waitFor(() => {
      expect(screen.getByText('1 records')).toBeInTheDocument();
      expect(screen.getByText('EURUSD')).toBeInTheDocument();
    });

    // Switch account while History stays active.
    act(() => {
      localStorage.setItem('auth_token', 'token-200002');
      useAppStore.getState().setAuthenticated(true, '200002', 'token-200002');
    });

    await waitFor(() => {
      expect(screen.getByText('1 records')).toBeInTheDocument();
      expect(screen.getByText('XAUUSD')).toBeInTheDocument();
    });
  });

  it('does not cache errored history responses and recovers on the next load', async () => {
    const failedDataset: TradeHistoryDataSet = {
      positions: [],
      deals: [],
      orders: [],
      errors: {
        positions: 'Session request aborted: login',
        deals: 'Session request aborted: login',
        orders: 'Session request aborted: login',
      },
    };
    const healthyDataset: TradeHistoryDataSet = {
      positions: [{
        id: 700_001,
        positionId: 700_001,
        symbol: 'GBPUSD',
        type: 'closed',
        side: 'BUY',
        volume: 0.1,
        openPrice: 1.25,
        closePrice: 1.26,
        openTime: '2026-09-25T06:00:00.000Z',
        closeTime: '2026-09-25T06:10:00.000Z',
        profit: 100,
        commission: 0,
        swap: 0,
        status: 'closed',
        historySource: 'deal',
      }],
      deals: [],
      orders: [],
      errors: { positions: null, deals: null, orders: null },
    };

    const getHistorySpy = vi.spyOn(tradeGatewayApi, 'getHistoryDataSet')
      .mockResolvedValueOnce(failedDataset)
      .mockResolvedValueOnce(healthyDataset);

    const first = await loadTerminalHistory(200001, 'scope-a');
    expect(first.positions).toHaveLength(0);
    expect(peekTerminalHistory(200001, 'scope-a')).toBeNull();

    const second = await loadTerminalHistory(200001, 'scope-a');
    expect(getHistorySpy).toHaveBeenCalledTimes(2);
    expect(second.positions).toHaveLength(1);
    expect(peekTerminalHistory(200001, 'scope-a')?.data.positions).toHaveLength(1);
  });

  it('invalidates in-flight history loads on non-token_rotation session changes', async () => {
    let resolveStale!: (data: TradeHistoryDataSet) => void;
    const stalePromise = new Promise<TradeHistoryDataSet>((resolve) => {
      resolveStale = resolve;
    });

    vi.spyOn(tradeGatewayApi, 'getHistoryDataSet').mockReturnValueOnce(stalePromise);

    const inflight = loadTerminalHistory(200001, 'scope-a');
    emitSessionChange('login');

    resolveStale({
      positions: [],
      deals: [],
      orders: [],
      errors: { positions: null, deals: null, orders: null },
    });
    await inflight;

    expect(peekTerminalHistory(200001, 'scope-a')).toBeNull();
  });

  it('recovers when a late session change aborts an active HistoryTab fetch without changing login', async () => {
    localStorage.setItem('auth_token', 'token-200001');
    useAppStore.getState().setAuthenticated(true, '200001', 'token-200001');

    let dealsAttempt = 0;
    let releaseFirstDeals: (() => void) | null = null;
    vi.spyOn(apiClient, 'get').mockImplementation(<T,>(endpoint: string): Promise<T> => {
      const signal = getActiveSessionAbortSignal();
      if (endpoint === '/account/deals' || endpoint.startsWith('/deals/')) {
        dealsAttempt += 1;
        if (dealsAttempt === 1) {
          return new Promise<T>((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Session request aborted', 'AbortError')), { once: true });
            releaseFirstDeals = () => resolve([] as T);
          });
        }
        return abortAwareResolve(makeClosedDealPair(200001, 'USDJPY', 730_000) as T);
      }
      if (endpoint.startsWith('/positions/') && endpoint.endsWith('/history')) {
        return abortAwareResolve([] as T);
      }
      if (endpoint === '/account/orders' || endpoint.startsWith('/orders/')) {
        return abortAwareResolve([] as T);
      }
      if (endpoint.startsWith('/accounts/') && endpoint.endsWith('/history')) {
        return abortAwareResolve([] as T);
      }
      throw new Error(`Unexpected request: ${endpoint}`);
    });

    render(
      <BottomDock
        height={300}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        onCloseBulk={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'History — Closed orders and account history' }));
    await waitFor(() => expect(dealsAttempt).toBeGreaterThanOrEqual(1));

    // Trigger a late session change (aborts the in-flight first request) while login/scope stay the same.
    act(() => {
      emitSessionChange('login');
    });
    releaseFirstDeals?.();

    await waitFor(() => {
      expect(screen.getByText('1 records')).toBeInTheDocument();
      expect(screen.getByText('USDJPY')).toBeInTheDocument();
    });
  });

  it('paints page-0 History immediately while older deal pages paginate and /positions/history hangs', async () => {
    const body = btoa(JSON.stringify({ account_login: 200034 })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const jwt = `hdr.${body}.sig`;
    localStorage.setItem('auth_token', jwt);
    useAppStore.getState().setAuthenticated(true, '200034', jwt);

    const page0: GatewayDeal[] = Array.from({ length: 250 }, (_, i) => [
      {
        ticket: 900_000 - i * 2,
        position_id: 800_000 - i,
        account_login: 200034,
        symbol: 'BTCUSD',
        action: 'deal_sell',
        entry: 'entry_out',
        volume: 0.01,
        price: 47_822,
        profit: 2,
        commission: 0,
        swap: 0,
        time: 1_796_899_191 - i * 10,
      },
      {
        ticket: 900_000 - i * 2 - 1,
        position_id: 800_000 - i,
        account_login: 200034,
        symbol: 'BTCUSD',
        action: 'deal_buy',
        entry: 'entry_in',
        volume: 0.01,
        price: 47_820,
        profit: 0,
        commission: 0,
        swap: 0,
        time: 1_796_899_188 - i * 10,
      },
    ]).flat();

    let resolvePage1!: (rows: GatewayDeal[]) => void;
    const page1Promise = new Promise<GatewayDeal[]>((resolve) => { resolvePage1 = resolve; });
    const neverSettlingClosedPositions = new Promise<unknown>(() => undefined);

    vi.spyOn(apiClient, 'get').mockImplementation(<T,>(endpoint: string, options?: { params?: Record<string, unknown> }): Promise<T> => {
      if (endpoint === '/positions/200034/history') return neverSettlingClosedPositions as Promise<T>;
      if (endpoint === '/account/deals' || endpoint === '/deals/200034') {
        const offset = Number(options?.params?.offset ?? 0);
        if (offset === 0) return Promise.resolve(page0 as T);
        return page1Promise as Promise<T>;
      }
      if (endpoint === '/orders/200034') return Promise.resolve([] as T);
      if (endpoint === '/accounts/200034/history') return Promise.resolve([] as T);
      throw new Error(`Unexpected request: ${endpoint}`);
    });

    // Simulate startup refresh starting getDeals(200034) BEFORE HistoryTab mounts.
    void tradeGatewayApi.getDeals(200034);

    render(
      <BottomDock
        height={300}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        onCloseBulk={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'History — Closed orders and account history' }));

    // Page 0 (250 closed positions) must paint immediately even while page 1 & /positions/history hang.
    await waitFor(() => {
      expect(screen.getByText('250 records')).toBeInTheDocument();
      expect(screen.getAllByText('BTCUSD').length).toBeGreaterThan(0);
    });
    // Financial profit stays '—' until all deal pages complete.
    expect(screen.getByRole('group', { name: 'History financial summary' })).toHaveTextContent('Profit: —');

    // Finish final deal page while /positions/200034/history STILL hangs forever.
    act(() => {
      resolvePage1([
        {
          ticket: 1002,
          position_id: 1001,
          account_login: 200034,
          symbol: 'XAUUSD',
          action: 'deal_sell',
          entry: 'entry_out',
          volume: 0.01,
          price: 3770,
          profit: 5,
          commission: 0,
          swap: 0,
          time: 1_796_000_010,
        },
        {
          ticket: 1001,
          position_id: 1001,
          account_login: 200034,
          symbol: 'XAUUSD',
          action: 'deal_buy',
          entry: 'entry_in',
          volume: 0.01,
          price: 3765,
          profit: 0,
          commission: 0,
          swap: 0,
          time: 1_796_000_000,
        },
      ]);
    });

    await waitFor(() => {
      expect(screen.getByText('251 records')).toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'History financial summary' })).toHaveTextContent('Profit: 505.00');
    });
  });

  it('aborts superseded deal pagination loops on forced refresh and retries transient 502/JSON truncation errors', async () => {
    const signals: AbortSignal[] = [];
    const page0: GatewayDeal[] = Array.from({ length: 500 }, (_, i) => ({
      ticket: 900_000 - i,
      account_login: 200034,
      symbol: 'BTCUSD',
      action: i % 2 === 0 ? 'deal_sell' : 'deal_buy',
      entry: i % 2 === 0 ? 'entry_out' : 'entry_in',
      volume: 0.01,
      price: 48_000,
      profit: i % 2 === 0 ? 1 : 0,
      time: 1_796_899_000 - i,
    }));

    let page1Calls = 0;
    let firstLoopPage1Signal: AbortSignal | undefined;

    vi.spyOn(apiClient, 'get').mockImplementation(<T,>(_endpoint: string, options?: { params?: Record<string, unknown>; signal?: AbortSignal }): Promise<T> => {
      const offset = Number(options?.params?.offset ?? 0);
      if (options?.signal) signals.push(options.signal);
      if (offset === 0) return Promise.resolve(page0 as T);
      page1Calls += 1;
      if (page1Calls === 1) {
        firstLoopPage1Signal = options?.signal;
        return new Promise<T>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        });
      }
      if (page1Calls === 2) {
        return Promise.reject(new SyntaxError('Unterminated string in JSON at position 131072'));
      }
      return Promise.resolve([{
        ticket: 1,
        account_login: 200034,
        symbol: 'BTCUSD',
        action: 'deal_sell',
        entry: 'entry_out',
        volume: 0.01,
        price: 48_000,
        profit: 5,
        time: 1_796_800_000,
      }] as T);
    });

    const firstLoop = tradeGatewayApi.getDealHistory(200034).catch(() => null);
    await waitFor(() => expect(firstLoopPage1Signal).toBeDefined());

    // Starting a forced refresh must abort the previous pagination loop immediately
    // and transparently retry the transient JSON truncation error on page 1.
    const forced = await tradeGatewayApi.getDealHistory(200034, { force: true });
    expect(firstLoopPage1Signal?.aborted).toBe(true);
    expect(forced.error).toBeNull();
    expect(forced.deals).toHaveLength(501);
    await firstLoop;
  });

  it('recovers from ApiError-wrapped 131072 JSON truncation by stepping deal and order slices down 500 -> 250 -> 125', async () => {
    const allDeals: GatewayDeal[] = Array.from({ length: 1_010 }, (_, i) => ({
      ticket: 950_000 - i,
      account_login: 200034,
      symbol: 'BTCUSD',
      action: i % 2 === 0 ? 'deal_sell' : 'deal_buy',
      entry: i % 2 === 0 ? 'entry_out' : 'entry_in',
      volume: 0.01,
      price: 48_000,
      profit: i % 2 === 0 ? 1 : 0,
      time: 1_796_899_000 - i,
    }));
    const allOrders = Array.from({ length: 300 }, (_, i) => ({
      ticket: 850_000 - i,
      account_login: 200034,
      symbol: 'BTCUSD',
      type: 'buy',
      volume: 0.01,
      price: 48_000,
      status: 'filled',
      time: 1_796_899_000 - i,
    }));

    const dealRequests: Array<{ limit: number; offset: number }> = [];
    const orderRequests: Array<{ limit: number; offset: number }> = [];

    vi.spyOn(apiClient, 'get').mockImplementation(<T,>(endpoint: string, options?: { params?: Record<string, unknown> }): Promise<T> => {
      const limit = Number(options?.params?.limit ?? 500);
      const offset = Number(options?.params?.offset ?? 0);
      if (endpoint === '/account/deals' || endpoint === '/deals/200034') {
        dealRequests.push({ limit, offset });
        if (offset === 500 && limit === 500) {
          return Promise.reject(
            new ApiError(0, "Expected ':' after property name in JSON at position 131072 (line 1 column 131073)"),
          );
        }
        if (offset === 500 && limit === 250) {
          return Promise.reject(
            new ApiError(0, 'Unterminated string in JSON at position 65536 (line 1 column 65537)'),
          );
        }
        return Promise.resolve(allDeals.slice(offset, offset + limit) as T);
      }
      if (endpoint === '/orders/200034' || endpoint === '/account/orders') {
        orderRequests.push({ limit, offset });
        if (offset === 0 && limit === 500) {
          return Promise.reject(
            new ApiError(0, "Expected ':' after property name in JSON at position 131072 (line 1 column 131073)"),
          );
        }
        return Promise.resolve(allOrders.slice(offset, offset + limit) as T);
      }
      throw new Error(`Unexpected request: ${endpoint}`);
    });

    const dealsResult = await tradeGatewayApi.getDealHistory(200034, { force: true });
    expect(dealsResult.error).toBeNull();
    expect(dealsResult.deals).toHaveLength(1_010);
    expect(dealRequests).toEqual([
      { limit: 500, offset: 0 },
      { limit: 500, offset: 500 },
      { limit: 250, offset: 500 },
      { limit: 125, offset: 500 },
      { limit: 125, offset: 625 },
      { limit: 125, offset: 750 },
      { limit: 125, offset: 875 },
      { limit: 500, offset: 1000 },
    ]);

    const ordersResult = await tradeGatewayApi.getOrders(200034, { force: true });
    expect(ordersResult).toHaveLength(300);
    expect(orderRequests).toEqual([
      { limit: 500, offset: 0 },
      { limit: 250, offset: 0 },
      { limit: 250, offset: 250 },
    ]);
  });

  it('hides older-history partial warning on Today when loaded deals already cover Today, and shows it on All History', async () => {
    localStorage.setItem('auth_token', 'token-200034');
    useAppStore.getState().setAuthenticated(true, '200034', 'token-200034');

    const nowSec = Math.floor(Date.now() / 1000);
    const twoDaysAgoSec = nowSec - 2 * 24 * 60 * 60;
    const partialWarning =
      'Further deal history could not be loaded: timeout; showing 500 available deals. Older history records are unavailable.';

    vi.spyOn(tradeGatewayApi, 'getHistoryDataSet').mockResolvedValue({
      positions: [
        {
          id: 901,
          positionId: 901,
          symbol: 'BTCUSD',
          type: 'closed',
          side: 'BUY',
          volume: 0.01,
          openPrice: 48_000,
          closePrice: 48_100,
          openTime: new Date((nowSec - 120) * 1000).toISOString(),
          closeTime: new Date((nowSec - 60) * 1000).toISOString(),
          profit: 12.5,
          commission: 0,
          swap: 0,
          status: 'closed',
          historySource: 'deal',
        },
        {
          id: 900,
          positionId: 900,
          symbol: 'EURUSD',
          type: 'closed',
          side: 'SELL',
          volume: 0.01,
          openPrice: 1.1,
          closePrice: 1.09,
          openTime: new Date((twoDaysAgoSec - 120) * 1000).toISOString(),
          closeTime: new Date(twoDaysAgoSec * 1000).toISOString(),
          profit: 20,
          commission: 0,
          swap: 0,
          status: 'closed',
          historySource: 'deal',
        },
      ],
      deals: [
        {
          id: 9011,
          positionId: 901,
          symbol: 'BTCUSD',
          type: 'deal',
          side: 'SELL',
          volume: 0.01,
          openPrice: 48_100,
          closePrice: 48_100,
          openTime: new Date((nowSec - 60) * 1000).toISOString(),
          closeTime: new Date((nowSec - 60) * 1000).toISOString(),
          profit: 12.5,
          commission: 0,
          swap: 0,
          status: 'closed',
          historySource: 'deal',
        },
        {
          id: 9001,
          positionId: 900,
          symbol: 'EURUSD',
          type: 'deal',
          side: 'BUY',
          volume: 0.01,
          openPrice: 1.09,
          closePrice: 1.09,
          openTime: new Date(twoDaysAgoSec * 1000).toISOString(),
          closeTime: new Date(twoDaysAgoSec * 1000).toISOString(),
          profit: 20,
          commission: 0,
          swap: 0,
          status: 'closed',
          historySource: 'deal',
        },
      ],
      orders: [],
      errors: {
        positions: partialWarning,
        deals: partialWarning,
        orders: null,
      },
    });
    vi.spyOn(apiClient, 'get').mockResolvedValue([] as never);

    render(
      <BottomDock
        height={300}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        onCloseBulk={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'History — Closed orders and account history' }));

    // On All History (default), older-history partial warning is visible.
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/Partial history data/);
    });

    // Switching to Today (already covered by the deal from 2 days ago) hides the irrelevant warning
    // and shows exact Today profit.
    fireEvent.click(screen.getByRole('tab', { name: 'Today' }));
    await waitFor(() => {
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'History financial summary' })).toHaveTextContent('Profit: 12.50');
    });

    // Toggling Today off returns to All History where the warning must reappear.
    fireEvent.click(screen.getByRole('tab', { name: 'Today' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/Partial history data/);
    });
  });

  it('keeps the History header row outside vertical scroll with fixed column widths synced horizontally', async () => {
    localStorage.setItem('auth_token', 'token-200034');
    useAppStore.getState().setAuthenticated(true, '200034', 'token-200034');

    vi.spyOn(apiClient, 'get').mockImplementation(<T,>(endpoint: string): Promise<T> => {
      if (endpoint === '/account/deals' || endpoint.startsWith('/deals/')) {
        return Promise.resolve(makeClosedDealPair(200034, 'BTCUSD', 910_000) as T);
      }
      return Promise.resolve([] as T);
    });

    const { container } = render(
      <BottomDock
        height={300}
        onClosePosition={vi.fn()}
        onModifyPosition={vi.fn()}
        onCloseBulk={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'History — Closed orders and account history' }));
    await waitFor(() => expect(screen.getByText('BTCUSD')).toBeInTheDocument());

    const scroller = screen.getByLabelText('History records') as HTMLDivElement;
    const headerBar = container.querySelector('.rtx-history-header-bar') as HTMLDivElement;
    const headerTable = container.querySelector('.rtx-history-header-table') as HTMLTableElement;
    const bodyTable = scroller.querySelector('table.rtx-history-table') as HTMLTableElement;
    const summaryBar = container.querySelector('.rtx-history-summary-bar') as HTMLDivElement;

    expect(headerBar).not.toBeNull();
    expect(headerTable).not.toBeNull();
    expect(bodyTable).not.toBeNull();
    // Header must sit outside the vertical scroller so it never scrolls or bounces with rows.
    expect(scroller.contains(headerBar)).toBe(false);
    // Both tables must stay table-layout: fixed with identical column counts so scrolling virtualized rows never shifts headers.
    expect(headerTable.style.tableLayout).toBe('fixed');
    expect(bodyTable.style.tableLayout).toBe('fixed');
    expect(headerTable.querySelectorAll('colgroup col').length).toBe(bodyTable.querySelectorAll('colgroup col').length);
    expect(headerTable.querySelectorAll('thead th').length).toBe(bodyTable.querySelectorAll('colgroup col').length);

    scroller.scrollLeft = 120;
    fireEvent.scroll(scroller);
    expect(headerBar.scrollLeft).toBe(120);
    expect(summaryBar.scrollLeft).toBe(120);
  });
});
