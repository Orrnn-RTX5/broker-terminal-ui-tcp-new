// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BottomDock } from './BottomDock';
import { acknowledgeBottomDockTab, getRequestedBottomDockTab, openBottomDockTab } from '../services/bottomDockNavigation';
import { useAppStore } from '../store/useAppStore';
import { useDockLayoutStore } from '../store/useDockLayoutStore';
import { __setBarReplayFlagOverridesForTests } from '../features/bar-replay/flags';
import { clearAllReplayLiveTradingBlocks } from '../features/bar-replay/liveOrderGuard';
import { useReplayStore } from '../features/bar-replay/useReplayStore';

vi.mock('./layout/JournalTab', () => ({
  JournalTab: () => <div>Journal entries</div>,
}));

vi.mock('../hooks/useToolboxTradeData', () => ({
  useToolboxTradeData: () => ({
    account: null, positions: [], pendingPositions: [], loading: false, error: null,
    login: null, restBaseUrl: '', wsUrl: '', wsState: 'connected', lastRestAt: null,
    lastWsAt: null, debug: [], refresh: vi.fn(), removePosition: vi.fn(), removePositionsByMode: vi.fn(),
  }),
}));

const noopFetcher = { fetchCandles: vi.fn(async () => []) };

const originalLayout = useDockLayoutStore.getState().layout;

describe('BottomDock Replay Trading tab visibility', () => {
  beforeEach(() => {
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '100001',
      authToken: 'test-jwt',
      tokenExpiresAt: null,
    });
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    clearAllReplayLiveTradingBlocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    clearAllReplayLiveTradingBlocks();
    __setBarReplayFlagOverridesForTests(null);
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
    });
    sessionStorage.clear();
    localStorage.clear();
    useDockLayoutStore.getState().setLayout(originalLayout);
    const pending = getRequestedBottomDockTab();
    if (pending) acknowledgeBottomDockTab(pending);
    vi.clearAllMocks();
  });

  it('hides Replay Trading until Bar Replay is started, activates it on open, and restores previous tab on exit', async () => {
    render(<BottomDock height={300} onClosePosition={vi.fn()} onModifyPosition={vi.fn()} />);

    // Hidden while replay is idle
    expect(screen.queryByText('Replay Trading', { selector: '.rtx-dock-tab' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('bar-replay-trading-tab')).not.toBeInTheDocument();

    // Navigating to Replay while idle must stay ignored
    act(() => openBottomDockTab('Replay'));
    expect(screen.queryByText('Replay Trading', { selector: '.rtx-dock-tab' })).not.toBeInTheDocument();
    expect(screen.getByText('Trade', { selector: '.rtx-dock-tab' })).toHaveClass('active-tab');

    // Switch to Journal before starting Bar Replay
    fireEvent.click(screen.getByText('Journal', { selector: '.rtx-dock-tab' }));
    expect(await screen.findByText('Journal entries')).toBeVisible();

    // Start Bar Replay and immediately open the Replay tab (same sequence as TopToolbarReplayControl)
    act(() => {
      useReplayStore.getState().openReplay({
        panelId: 'main-chart',
        symbol: 'EURUSD',
        timeframe: 'M1',
        chartType: 'candlestick',
        fetcher: noopFetcher,
      });
      openBottomDockTab('Replay');
    });

    const replayTab = screen.getByText('Replay Trading', { selector: '.rtx-dock-tab' });
    expect(replayTab).toBeInTheDocument();
    expect(replayTab).toHaveClass('active-tab');
    expect(screen.getByTestId('bar-replay-trading-tab')).toBeVisible();

    // Exiting Bar Replay hides the Replay Trading tab and restores Journal
    act(() => {
      useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    });

    expect(screen.queryByText('Replay Trading', { selector: '.rtx-dock-tab' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('bar-replay-trading-tab')).not.toBeInTheDocument();
    expect(screen.getByText('Journal', { selector: '.rtx-dock-tab' })).toHaveClass('active-tab');
    expect(screen.getByText('Journal entries')).toBeVisible();
  });

  it('activates Replay Trading on mount when Bar Replay was started while BottomDock was closed', () => {
    act(() => {
      useReplayStore.getState().openReplay({
        panelId: 'main-chart',
        symbol: 'EURUSD',
        timeframe: 'M1',
        chartType: 'candlestick',
        fetcher: noopFetcher,
      });
      openBottomDockTab('Replay');
    });

    render(<BottomDock height={300} onClosePosition={vi.fn()} onModifyPosition={vi.fn()} />);

    const replayTab = screen.getByText('Replay Trading', { selector: '.rtx-dock-tab' });
    expect(replayTab).toBeInTheDocument();
    expect(replayTab).toHaveClass('active-tab');
    expect(screen.getByTestId('bar-replay-trading-tab')).toBeVisible();
  });
});
