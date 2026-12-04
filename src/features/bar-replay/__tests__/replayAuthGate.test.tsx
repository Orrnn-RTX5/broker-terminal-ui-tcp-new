// @vitest-environment jsdom
import '@testing-library/jest-dom';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acknowledgeBottomDockTab, getRequestedBottomDockTab } from '../../../services/bottomDockNavigation';
import type { IndicatorManager } from '../../../services/indicatorManager';
import { TRADING_AUTH_REQUEST_EVENT, type TradingAuthIntent } from '../../../services/tradingAuthGate';
import { useAppStore } from '../../../store/useAppStore';
import { getChartPropertiesForSymbol, useChartSettingsStore } from '../../../store/useChartSettingsStore';
import { useTradingChartContextMenuController } from '../../trading-chart/runtime/useTradingChartContextMenu';
import { TopToolbarReplayControl } from '../components/TopToolbarReplayControl';
import { ReplayTradingTab } from '../components/ReplayTradingTab';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import { clearAllReplayLiveTradingBlocks, isReplayLiveTradingBlocked } from '../liveOrderGuard';
import { useReplayStore } from '../useReplayStore';

const ContextMenuReplayHarness: React.FC<{ onCapture: (fn: (timeSec?: number) => void) => void }> = ({ onCapture }) => {
  const controller = useTradingChartContextMenuController({
    activeChartSourceId: 'main-chart',
    activeTimeframe: 'M5',
    addLocalIndicator: vi.fn(() => true),
    applyChartTypeInPlace: vi.fn(() => true),
    chartSettingsRef: { current: getChartPropertiesForSymbol(useChartSettingsStore.getState(), 'EURUSD') },
    clearLocalIndicators: vi.fn(),
    loadHistory: vi.fn(async () => undefined),
    localIndicatorManager: {} as IndicatorManager,
    panelId: 'main-chart',
    persistCurrentIndicators: vi.fn(),
    prevTimeframeRef: { current: 'M5' },
    refreshCurrentIndicators: vi.fn(),
    setCtxAutoScroll: vi.fn(),
    setCtxMenu: vi.fn(),
    setCtxShowTradeHistory: vi.fn(),
    setCtxShowTradeHistoryLine: vi.fn(),
    setCtxShowTradeLevels: vi.fn(),
    setLocalChartType: vi.fn(),
    setTemplateDialogMode: vi.fn(),
    setTemplateDialogOpen: vi.fn(),
    symbol: 'EURUSD',
    timeframe: 'M5',
  });
  onCapture(controller.handleCtxReplayFromHere);
  return null;
};

describe('Bar Replay authentication gate', () => {
  const resetBottomDockRequest = () => {
    const pending = getRequestedBottomDockTab();
    if (pending) acknowledgeBottomDockTab(pending);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    clearAllReplayLiveTradingBlocks();
    resetBottomDockRequest();
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
      selectedSymbol: 'EURUSD',
    });
  });

  afterEach(() => {
    cleanup();
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    clearAllReplayLiveTradingBlocks();
    __setBarReplayFlagOverridesForTests(null);
    resetBottomDockRequest();
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
    });
  });

  it('opens the login action sheet and blocks Bar Replay when clicking the toolbar Replay button while logged out', () => {
    const authEvents: TradingAuthIntent[] = [];
    const listener = (event: Event) => {
      authEvents.push((event as CustomEvent<TradingAuthIntent>).detail);
    };
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, listener);

    render(<TopToolbarReplayControl symbol="EURUSD" timeframe="M5" chartType="candlestick" />);
    fireEvent.click(screen.getByTestId('bar-replay-header-button'));

    expect(authEvents).toEqual([
      {
        kind: 'mutation',
        source: 'bar-replay',
        actionLabel: 'Bar Replay',
        symbol: 'EURUSD',
      },
    ]);
    expect(useReplayStore.getState().status).toBe('idle');
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(getRequestedBottomDockTab()).toBeNull();

    window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, listener);
  });

  it('opens the login action sheet and blocks Bar Replay from chart right-click "Replay from here" while logged out', () => {
    const authEvents: TradingAuthIntent[] = [];
    const listener = (event: Event) => {
      authEvents.push((event as CustomEvent<TradingAuthIntent>).detail);
    };
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, listener);

    let triggerReplayFromHere: ((timeSec?: number) => void) | null = null;
    render(<ContextMenuReplayHarness onCapture={(fn) => { triggerReplayFromHere = fn; }} />);

    triggerReplayFromHere?.(1_700_000_400);

    expect(authEvents).toEqual([
      {
        kind: 'mutation',
        source: 'bar-replay',
        actionLabel: 'Bar Replay',
        symbol: 'EURUSD',
      },
    ]);
    expect(useReplayStore.getState().status).toBe('idle');
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(getRequestedBottomDockTab()).toBeNull();

    window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, listener);
  });

  it('opens the login action sheet and blocks Start Replay in ReplayTradingTab while logged out', () => {
    const authEvents: TradingAuthIntent[] = [];
    const listener = (event: Event) => {
      authEvents.push((event as CustomEvent<TradingAuthIntent>).detail);
    };
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, listener);

    render(<ReplayTradingTab />);
    fireEvent.click(screen.getByTestId('replay-tab-start-btn'));

    expect(authEvents).toEqual([
      {
        kind: 'mutation',
        source: 'bar-replay',
        actionLabel: 'Bar Replay',
        symbol: 'EURUSD',
      },
    ]);
    expect(useReplayStore.getState().status).toBe('idle');
    expect(isReplayLiveTradingBlocked()).toBe(false);

    window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, listener);
  });

  it('blocks direct useReplayStore.openReplay calls while logged out and dispatches the login action sheet event', () => {
    const authEvents: TradingAuthIntent[] = [];
    const listener = (event: Event) => {
      authEvents.push((event as CustomEvent<TradingAuthIntent>).detail);
    };
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, listener);

    useReplayStore.getState().openReplay({
      panelId: 'main-chart',
      symbol: 'XAUUSD',
      timeframe: 'M15',
      chartType: 'candlestick',
      fetcher: { fetchCandles: vi.fn(async () => []) },
    });

    expect(authEvents).toEqual([
      {
        kind: 'mutation',
        source: 'bar-replay',
        actionLabel: 'Bar Replay',
        symbol: 'XAUUSD',
      },
    ]);
    expect(useReplayStore.getState().status).toBe('idle');
    expect(isReplayLiveTradingBlocked()).toBe(false);

    window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, listener);
  });

  it('starts Bar Replay normally without requesting login when authenticated', () => {
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '100001',
      authToken: 'valid-jwt',
      tokenExpiresAt: Date.now() + 60_000,
    });
    const listener = vi.fn();
    window.addEventListener(TRADING_AUTH_REQUEST_EVENT, listener);

    render(<TopToolbarReplayControl symbol="EURUSD" timeframe="M5" chartType="candlestick" />);
    fireEvent.click(screen.getByTestId('bar-replay-header-button'));

    expect(listener).not.toHaveBeenCalled();
    expect(useReplayStore.getState().status).toBe('selecting');
    expect(isReplayLiveTradingBlocked()).toBe(true);
    expect(getRequestedBottomDockTab()).toBe('Replay');

    window.removeEventListener(TRADING_AUTH_REQUEST_EVENT, listener);
  });
});
