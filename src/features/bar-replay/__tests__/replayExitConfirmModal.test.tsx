// @vitest-environment jsdom
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../../types/chart';
import { useAppStore } from '../../../store/useAppStore';
import { ChartBarReplayHost } from '../components/ChartBarReplayHost';
import { TopToolbarReplayControl } from '../components/TopToolbarReplayControl';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import { clearAllReplayLiveTradingBlocks } from '../liveOrderGuard';
import { clearReplaySession, loadReplaySession } from '../sessionStorage';
import type { ReplayHistoryFetcher } from '../types';
import { useReplayStore } from '../useReplayStore';

const BASE_SEC = 1_700_000_400;
const PANEL_ID = 'main-chart';
const ACCOUNT_SCOPE = 'test-exit-confirm-scope';

const buildBars = (count: number): Candle[] => {
  const bars: Candle[] = [];
  for (let i = 0; i < count; i += 1) {
    bars.push({
      time: BASE_SEC + i * 60,
      open: 1.08 + i * 0.0001,
      high: 1.0805 + i * 0.0001,
      low: 1.0795 + i * 0.0001,
      close: 1.0802 + i * 0.0001,
      volume: 100,
    });
  }
  return bars;
};

const createFetcher = (bars: readonly Candle[]): ReplayHistoryFetcher => ({
  fetchCandles: vi.fn(async ({ from, to, limit }) => {
    let filtered = bars.filter((bar) => {
      if (from !== undefined && bar.time < from) return false;
      if (to !== undefined && bar.time > to) return false;
      return true;
    });
    if (limit !== undefined && filtered.length > limit) {
      filtered = from !== undefined ? filtered.slice(0, limit) : filtered.slice(filtered.length - limit);
    }
    return filtered.map((bar) => ({ ...bar }));
  }),
});

describe('ReplayExitConfirmModal ("Log out of this replay?")', () => {
  const bars = buildBars(120);

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '100001',
      authToken: 'test-jwt',
      tokenExpiresAt: null,
    });
    clearAllReplayLiveTradingBlocks();
    clearReplaySession(ACCOUNT_SCOPE);
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    clearReplaySession(ACCOUNT_SCOPE);
    clearAllReplayLiveTradingBlocks();
    __setBarReplayFlagOverridesForTests(null);
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
    });
    cleanup();
  });

  const renderReplayHost = () => render(
    <div>
      <TopToolbarReplayControl symbol="EURUSD" timeframe="M1" chartType="candlestick" />
      <ChartBarReplayHost
        panelId={PANEL_ID}
        symbol="EURUSD"
        timeframe="M1"
        chartRef={{ current: null }}
        seriesRef={{ current: null }}
        containerRef={{ current: null }}
        getCandlesForSelection={() => bars}
      />
    </div>,
  );

  it('opens the action sheet on Close Replay, cancels cleanly, and discards progress when "Save this replay" is unchecked', async () => {
    const fetcher = createFetcher(bars);
    renderReplayHost();

    act(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'M1',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });

    await act(async () => {
      await useReplayStore.getState().selectBarTime(bars[60].time);
    });

    // Start playing so we also verify opening the close action sheet pauses playback.
    act(() => {
      useReplayStore.getState().play();
    });
    expect(useReplayStore.getState().status).toBe('playing');

    // Click Close (X) on the Replay toolbar -> shows "Log out of this replay?" sheet.
    fireEvent.click(screen.getByTestId('bar-replay-close'));

    const modal = screen.getByTestId('bar-replay-exit-confirm-modal');
    expect(modal).toBeInTheDocument();
    expect(modal).toHaveTextContent('Log out of this replay?');
    expect(modal).toHaveTextContent('Save the replay to continue it later. Otherwise, your progress will be lost.');
    expect(useReplayStore.getState().status).toBe('paused');

    const saveCheckbox = screen.getByTestId('bar-replay-exit-save-checkbox') as HTMLInputElement;
    expect(saveCheckbox.checked).toBe(false);

    // Clicking Cancel closes the sheet and stays in Replay.
    fireEvent.click(screen.getByTestId('bar-replay-exit-cancel'));
    expect(screen.queryByTestId('bar-replay-exit-confirm-modal')).not.toBeInTheDocument();
    expect(useReplayStore.getState().status).toBe('paused');

    // Toggling the top-bar Replay button also opens the same confirmation sheet.
    fireEvent.click(screen.getByTestId('bar-replay-header-button'));
    expect(screen.getByTestId('bar-replay-exit-confirm-modal')).toBeInTheDocument();

    // Confirm Log out with "Save this replay" unchecked -> exits Replay without saving session.
    fireEvent.click(screen.getByTestId('bar-replay-exit-confirm'));
    expect(useReplayStore.getState().status).toBe('idle');
    expect(screen.queryByTestId('bar-replay-exit-confirm-modal')).not.toBeInTheDocument();
    expect(loadReplaySession(ACCOUNT_SCOPE)).toBeNull();
  });

  it('saves the replay session when "Save this replay" is checked before clicking Log out', async () => {
    const fetcher = createFetcher(bars);
    renderReplayHost();

    act(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'M1',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });

    await act(async () => {
      await useReplayStore.getState().selectBarTime(bars[75].time);
    });

    fireEvent.click(screen.getByTestId('bar-replay-close'));
    expect(screen.getByTestId('bar-replay-exit-confirm-modal')).toBeInTheDocument();

    // Check "Save this replay" and click "Log out".
    fireEvent.click(screen.getByTestId('bar-replay-exit-save-checkbox'));
    expect((screen.getByTestId('bar-replay-exit-save-checkbox') as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByTestId('bar-replay-exit-confirm'));
    expect(useReplayStore.getState().status).toBe('idle');

    const saved = loadReplaySession(ACCOUNT_SCOPE);
    expect(saved).not.toBeNull();
    expect(saved?.symbol).toBe('EURUSD');
    expect(saved?.timeframe).toBe('M1');
    expect(saved?.cursorSec).toBe(bars[75].time);
  });
});
