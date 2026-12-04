import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import type { Candle, Timeframe } from '../../../types/chart';
import { useAppStore } from '../../../store/useAppStore';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import {
  assertLiveOrdersAllowed,
  clearAllReplayLiveTradingBlocks,
  isReplayLiveTradingBlocked,
  ReplayLiveOrderBlockedError,
} from '../liveOrderGuard';
import { clearReplaySession, loadReplaySession } from '../sessionStorage';
import { useReplayStore } from '../useReplayStore';
import { ChartBarReplayHost } from '../components/ChartBarReplayHost';
import { ReplayHeaderButton } from '../components/ReplayHeaderButton';
import { ReplayTradingTab } from '../components/ReplayTradingTab';
import { useReplayShortcuts } from '../useReplayShortcuts';
import type { ReplayHistoryFetcher } from '../types';

const BASE_TIME_SEC = 1_700_000_400; // Clean UTC 15-minute boundary

const buildSyntheticM1Bars = (count: number, startSec = BASE_TIME_SEC): Candle[] => {
  const bars: Candle[] = [];
  let price = 1.1000;
  for (let i = 0; i < count; i += 1) {
    const time = startSec + i * 60;
    const open = Number(price.toFixed(5));
    const delta = ((i % 7) - 3) * 0.00015;
    const close = Number((open + delta).toFixed(5));
    const high = Number((Math.max(open, close) + 0.00025).toFixed(5));
    const low = Number((Math.min(open, close) - 0.00025).toFixed(5));
    bars.push({ time, open, high, low, close, volume: 100 + (i % 50) });
    price = close;
  }
  return bars;
};

const createMockFetcher = (
  m1Bars: readonly Candle[],
  options?: { d1Bars?: readonly Candle[] },
): ReplayHistoryFetcher => ({
  fetchCandles: vi.fn(async ({ timeframe, from, to, limit }) => {
    const source = timeframe === 'D1' && options?.d1Bars ? options.d1Bars : m1Bars;
    let filtered = source.filter((bar) => {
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

const createMockChartAndSeries = (candles: readonly Candle[]) => {
  const chart = {
    timeScale: () => ({
      coordinateToTime: (x: number) => {
        const idx = Math.max(0, Math.min(candles.length - 1, Math.floor(x / 10)));
        return candles[idx]?.time ?? null;
      },
      coordinateToLogical: (x: number) => Math.max(0, Math.min(candles.length - 1, Math.floor(x / 10))),
      logicalToCoordinate: (logical: number) => logical * 10,
      timeToCoordinate: (time: number) => {
        const idx = candles.findIndex((bar) => bar.time === time);
        return idx >= 0 ? idx * 10 : null;
      },
      getVisibleRange: () => ({
        from: candles[0]?.time ?? BASE_TIME_SEC,
        to: candles[candles.length - 1]?.time ?? BASE_TIME_SEC,
      }),
      setVisibleRange: vi.fn(),
      subscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
      width: () => 800,
    }),
  } as unknown as IChartApi;

  const series = {
    priceToCoordinate: (price: number) => Math.round((1.12 - price) * 10000),
    coordinateToPrice: (y: number) => Number((1.12 - y / 10000).toFixed(5)),
    update: vi.fn(),
    setData: vi.fn(),
  } as unknown as ISeriesApi<SeriesType>;

  return { chart, series };
};

const ShortcutHarness: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  useReplayShortcuts(enabled);
  return null;
};

describe('Bar Replay end-to-end integration (mocked datafeed & chart)', () => {
  const PANEL_ID = 'panel-eurusd';
  const ACCOUNT_SCOPE = 'test-user-scope';
  const allM1Bars = buildSyntheticM1Bars(600); // 10 hours of 1m bars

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
    useReplayStore.getState().dismissSummaryModal();
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    useReplayStore.getState().dismissSummaryModal();
    clearAllReplayLiveTradingBlocks();
    clearReplaySession(ACCOUNT_SCOPE);
    __setBarReplayFlagOverridesForTests(null);
    useAppStore.setState({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      tokenExpiresAt: null,
    });
    cleanup();
    vi.useRealTimers();
  });

  it('acts as a zero-overhead pass-through when feature flag is off', () => {
    __setBarReplayFlagOverridesForTests({ barReplay: false, replayTrading: false });
    const { chart, series } = createMockChartAndSeries(allM1Bars);
    const chartRef = { current: chart };
    const seriesRef = { current: series };
    const containerRef = { current: document.createElement('div') };

    const { container } = render(
      <ChartBarReplayHost
        panelId={PANEL_ID}
        timeframe="M5"
        chartRef={chartRef}
        seriesRef={seriesRef}
        containerRef={containerRef}
        getCandlesForSelection={() => allM1Bars}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(() => assertLiveOrdersAllowed('test')).not.toThrow();
  });

  it('supports start, select bar, hotkeys (play/pause/step), speed & interval, resolution switch, simulated trade, exit summary, and session restore', async () => {
    const fetcher = createMockFetcher(allM1Bars);
    const { chart, series } = createMockChartAndSeries(allM1Bars);
    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 800, height: 400, right: 800, bottom: 400 }),
    });
    const chartRef = { current: chart };
    const seriesRef = { current: series };
    const containerRef = { current: containerDiv };

    const onHeaderClick = vi.fn(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'M5',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });

    render(
      <div>
        <ReplayHeaderButton active={false} disabled={false} onClick={onHeaderClick} />
        <ShortcutHarness enabled />
        <ChartBarReplayHost
          panelId={PANEL_ID}
          timeframe="M5"
          chartRef={chartRef}
          seriesRef={seriesRef}
          containerRef={containerRef}
          getCandlesForSelection={() => allM1Bars}
        />
        <ReplayTradingTab />
      </div>,
    );

    // 1. Open Replay via header button -> selecting mode + live trading hard-blocked
    const headerBtn = screen.getByTestId('bar-replay-header-button');
    expect(headerBtn).toHaveTextContent('Replay');
    expect(headerBtn).toHaveClass('rtx-toolbar-action');
    expect(headerBtn).not.toHaveClass('rtx-toolbar-icon-button');
    expect(headerBtn.style.backgroundColor).toBe('');
    fireEvent.click(headerBtn);
    expect(useReplayStore.getState().status).toBe('selecting');
    expect(isReplayLiveTradingBlocked()).toBe(true);
    expect(() => assertLiveOrdersAllowed('binary-tcp-order')).toThrow(ReplayLiveOrderBlockedError);

    // 2. Choose starting bar at bar #200 (strictly clamped <= cursor)
    const targetStartTime = allM1Bars[200].time;
    await act(async () => {
      await useReplayStore.getState().selectBarTime(targetStartTime);
    });

    expect(useReplayStore.getState().status).toBe('paused');
    expect(useReplayStore.getState().cursorSec).toBe(targetStartTime);
    const initialCandles = useReplayStore.getState().candles;
    expect(initialCandles.length).toBeGreaterThan(0);
    expect(initialCandles.every((bar) => bar.time <= targetStartTime)).toBe(true);
    expect(screen.getByTestId('bar-replay-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('bar-replay-status-badge')).toBeInTheDocument();

    // 3. Simulated trading while paused works bar-by-bar like modern TradingView
    let pausedPosId = '';
    act(() => {
      const pausedOrder = useReplayStore.getState().simPlaceMarketOrder({ side: 'SELL', volume: 0.01 });
      expect(pausedOrder.ok).toBe(true);
      if (pausedOrder.ok) pausedPosId = pausedOrder.data.id;
    });
    expect(useReplayStore.getState().simPositions).toHaveLength(1);
    act(() => {
      const closedPaused = useReplayStore.getState().simClosePosition(pausedPosId);
      expect(closedPaused.ok).toBe(true);
    });
    expect(useReplayStore.getState().simPositions).toHaveLength(0);

    // 4. Hotkey Shift+ArrowRight steps forward by 1 update interval (M5) and Shift+ArrowLeft steps back
    const cursorBeforeStep = useReplayStore.getState().cursorSec!;
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
      await Promise.resolve();
    });
    const cursorAfterForward = useReplayStore.getState().cursorSec!;
    expect(cursorAfterForward).toBeGreaterThan(cursorBeforeStep);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true });
      await Promise.resolve();
    });
    expect(useReplayStore.getState().cursorSec!).toBeLessThan(cursorAfterForward);

    // 5. Hotkey Shift+ArrowDown toggles Play -> Simulated Buy order now fills!
    // Use 0.5x during the interactive UI assertion so real timers don't fire between act() blocks,
    // then switch to 10x and test speed adjustment cleanly.
    act(() => {
      useReplayStore.getState().setSpeed(0.5);
      useReplayStore.getState().setUpdateInterval('M1');
      fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
    });
    expect(useReplayStore.getState().status).toBe('playing');

    let openedPosId = '';
    act(() => {
      const orderRes = useReplayStore.getState().simPlaceMarketOrder({ side: 'BUY', volume: 0.05 });
      expect(orderRes.ok).toBe(true);
      if (orderRes.ok) openedPosId = orderRes.data.id;
    });
    expect(useReplayStore.getState().simPositions).toHaveLength(1);

    // Step forward while playing and verify simulated position stays tracked
    await act(async () => {
      await useReplayStore.getState().stepForward();
      await useReplayStore.getState().stepForward();
    });

    // Close simulated position while playing (note: manual stepForward pauses playback like TradingView)
    act(() => {
      if (useReplayStore.getState().status !== 'playing') {
        useReplayStore.getState().play();
      }
      const closeRes = useReplayStore.getState().simClosePosition(openedPosId);
      expect(closeRes.ok).toBe(true);
    });
    expect(useReplayStore.getState().simPositions).toHaveLength(0);
    expect(useReplayStore.getState().simClosedTrades).toHaveLength(2);

    // Pause via Shift+ArrowDown and verify speed 10x setting persists
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowDown', shiftKey: true });
      useReplayStore.getState().setSpeed(10);
    });
    expect(useReplayStore.getState().status).toBe('paused');
    expect(useReplayStore.getState().speed).toBe(10);

    // 6. Mid-replay timeframe switch M5 -> M15 continues from same cursor
    const cursorBeforeTf = useReplayStore.getState().cursorSec!;
    await act(async () => {
      const switched = await useReplayStore.getState().switchTimeframe('M15');
      expect(switched).toBe(true);
    });
    expect(useReplayStore.getState().timeframe).toBe('M15');
    expect(useReplayStore.getState().cursorSec).toBe(cursorBeforeTf);
    expect(useReplayStore.getState().candles.every((bar) => bar.time <= cursorBeforeTf)).toBe(true);

    // 7. Jump to real-time chart -> exits replay, unblocks live orders, persists session, shows results popup
    const savedCursorBeforeExit = useReplayStore.getState().cursorSec!;
    act(() => {
      useReplayStore.getState().jumpToRealtime();
    });
    expect(useReplayStore.getState().status).toBe('idle');
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(() => assertLiveOrdersAllowed('binary-tcp-order')).not.toThrow();

    // Results summary popup visible & simulated trades discarded from active state
    expect(screen.getByTestId('bar-replay-summary-modal')).toBeInTheDocument();
    expect(useReplayStore.getState().simPositions).toHaveLength(0);
    expect(useReplayStore.getState().simClosedTrades).toHaveLength(0);

    const saved = loadReplaySession(ACCOUNT_SCOPE);
    expect(saved).not.toBeNull();
    expect(saved?.symbol).toBe('EURUSD');
    expect(saved?.timeframe).toBe('M15');
    expect(saved?.cursorSec).toBe(savedCursorBeforeExit);
    expect(saved?.speed).toBe(10);

    // Dismiss summary popup
    act(() => {
      useReplayStore.getState().dismissSummaryModal();
    });

    // 8. Re-opening Replay shows "Continue" vs "Start new" popup and resumes cleanly
    act(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'M5',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });

    expect(screen.getByTestId('bar-replay-resume-modal')).toBeInTheDocument();
    await act(async () => {
      await useReplayStore.getState().continueSavedSession();
    });

    await waitFor(() => {
      expect(useReplayStore.getState().status).toBe('paused');
    });
    expect(useReplayStore.getState().cursorSec).toBe(savedCursorBeforeExit);
    expect(useReplayStore.getState().timeframe).toBe('M15');
    expect(useReplayStore.getState().speed).toBe(10);
  });

  it('shows bottom-left "Data point unavailable" and keeps timeframe when switching from W1 down to M1 beyond M1 coverage', async () => {
    const oldStart = BASE_TIME_SEC - 30 * 86_400;
    const d1Bars: Candle[] = Array.from({ length: 30 }, (_, idx) => ({
      time: oldStart + idx * 86_400,
      open: 1.08,
      high: 1.09,
      low: 1.07,
      close: 1.085,
      volume: 500,
    }));
    // M1 history starts much later (only last 10 hours), so day 5 is unavailable in M1.
    const fetcher = createMockFetcher(allM1Bars, { d1Bars });

    act(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'W1',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });

    await act(async () => {
      await useReplayStore.getState().selectBarTime(d1Bars[5].time);
    });
    expect(useReplayStore.getState().timeframe).toBe('W1');

    await act(async () => {
      const switched = await useReplayStore.getState().switchTimeframe('M1' as Timeframe);
      expect(switched).toBe(false);
    });

    expect(useReplayStore.getState().timeframe).toBe('W1');
    expect(useReplayStore.getState().notice?.message).toBe('Data point unavailable');
    expect(useReplayStore.getState().notice?.placement).toBe('bottom-left');
  });

  it('leaves zero leaked timers or live-order blocks after 50 start/exit cycles', async () => {
    vi.useFakeTimers();
    const fetcher = createMockFetcher(allM1Bars);

    for (let cycle = 0; cycle < 50; cycle += 1) {
      act(() => {
        useReplayStore.getState().openReplay({
          panelId: PANEL_ID,
          symbol: 'EURUSD',
          timeframe: 'M5',
          chartType: 'candlestick',
          accountScopeKey: ACCOUNT_SCOPE,
          fetcher,
        });
      });
      await act(async () => {
        await useReplayStore.getState().selectBarTime(allM1Bars[150].time);
      });
      act(() => {
        useReplayStore.getState().play();
        vi.advanceTimersByTime(150);
        useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
      });
    }

    expect(vi.getTimerCount()).toBe(0);
    expect(isReplayLiveTradingBlocked()).toBe(false);
    expect(useReplayStore.getState().status).toBe('idle');
  });

  it('updates chart state + simulated broker in well under 16 ms per step across 100 steps at 10x', async () => {
    const fetcher = createMockFetcher(allM1Bars);
    useReplayStore.getState().openReplay({
      panelId: PANEL_ID,
      symbol: 'EURUSD',
      timeframe: 'M5',
      chartType: 'candlestick',
      accountScopeKey: ACCOUNT_SCOPE,
      fetcher,
    });
    await useReplayStore.getState().selectBarTime(allM1Bars[200].time);
    useReplayStore.getState().setSpeed(10);
    useReplayStore.getState().setUpdateInterval('M1');

    const startMs = performance.now();
    for (let i = 0; i < 100; i += 1) {
      await useReplayStore.getState().stepForward();
    }
    const avgStepMs = (performance.now() - startMs) / 100;
    expect(avgStepMs).toBeLessThan(16);
  });

  it('allows panning during bar selection without cutting and cuts cleanly on click', async () => {
    const fetcher = createMockFetcher(allM1Bars);
    const { chart, series } = createMockChartAndSeries(allM1Bars);
    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 800, height: 400, right: 800, bottom: 400 }),
    });
    const chartRef = { current: chart };
    const seriesRef = { current: series };
    const containerRef = { current: containerDiv };

    act(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'M5',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });

    render(
      <ChartBarReplayHost
        panelId={PANEL_ID}
        timeframe="M5"
        chartRef={chartRef}
        seriesRef={seriesRef}
        containerRef={containerRef}
        getCandlesForSelection={() => allM1Bars}
      />,
    );

    expect(useReplayStore.getState().status).toBe('selecting');

    // Drag/pan (> 5px movement) must NOT trigger a cut
    act(() => {
      containerDiv.dispatchEvent(new PointerEvent('pointerdown', { clientX: 200, clientY: 180, button: 0, pointerId: 1 }));
      containerDiv.dispatchEvent(new PointerEvent('pointerup', { clientX: 260, clientY: 180, button: 0, pointerId: 1 }));
    });
    expect(useReplayStore.getState().status).toBe('selecting');

    // Clean click (< 5px movement) cuts at the snapped bar
    await act(async () => {
      containerDiv.dispatchEvent(new PointerEvent('pointermove', { clientX: 250, clientY: 180, pointerId: 2 }));
      containerDiv.dispatchEvent(new PointerEvent('pointerdown', { clientX: 250, clientY: 180, button: 0, pointerId: 2 }));
      containerDiv.dispatchEvent(new PointerEvent('pointerup', { clientX: 251, clientY: 180, button: 0, pointerId: 2 }));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(useReplayStore.getState().status).toBe('paused');
    });
    expect(useReplayStore.getState().cursorSec).not.toBeNull();
  });

  it('starts Bar Replay directly from ReplayTradingTab CTA without duplicating Play/Pause controls', async () => {
    render(<ReplayTradingTab />);

    const startBtn = screen.getByTestId('replay-tab-start-btn');
    expect(startBtn).toBeInTheDocument();

    fireEvent.click(startBtn);
    expect(useReplayStore.getState().status).toBe('selecting');
    expect(isReplayLiveTradingBlocked()).toBe(true);

    // Load a mocked session at paused state and verify the redundant inline Play/Pause control is omitted
    const fetcher = createMockFetcher(allM1Bars);
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    act(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'M5',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });
    await act(async () => {
      await useReplayStore.getState().selectBarTime(allM1Bars[180].time);
    });

    expect(useReplayStore.getState().status).toBe('paused');
    expect(screen.queryByTestId('replay-tab-play-btn')).not.toBeInTheDocument();
  });

  it('renders ReplayTradingTab positions in Trade-tab format with working Double, Reverse, and Close actions', async () => {
    const fetcher = createMockFetcher(allM1Bars);
    render(<ReplayTradingTab />);

    act(() => {
      useReplayStore.getState().openReplay({
        panelId: PANEL_ID,
        symbol: 'EURUSD',
        timeframe: 'M5',
        chartType: 'candlestick',
        accountScopeKey: ACCOUNT_SCOPE,
        fetcher,
      });
    });
    await act(async () => {
      await useReplayStore.getState().selectBarTime(allM1Bars[180].time);
    });

    let initialPosId = '';
    act(() => {
      const order = useReplayStore.getState().simPlaceMarketOrder({ side: 'BUY', volume: 0.01 });
      expect(order.ok).toBe(true);
      if (order.ok) initialPosId = order.data.id;
    });

    // Verify Trade-tab header order & styling classes (Ticket column removed)
    const headers = screen.getAllByRole('columnheader').map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([
      'Symbol',
      'Time',
      'Type',
      'Volume',
      'Price Open',
      'S / L',
      'T / P',
      'Current Price',
      'Commission',
      'Profit',
      'Actions',
    ]);

    const row = screen.getByTestId(`replay-pos-row-${initialPosId}`);
    expect(row).toHaveClass('rtx-trade-row');
    const cells = Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent?.trim() ?? '');
    expect(cells[0]).toBe('EURUSD');
    expect(cells[2]).toBe('buy');
    expect(cells[8]).not.toContain('USD');
    expect(cells[9]).not.toContain('USD');

    const footer = screen.getByTestId('replay-account-metrics-footer');
    expect(footer).toHaveClass('rtx-trade-footer');
    expect(footer).toHaveTextContent('Balance');
    expect(footer).toHaveTextContent('Free margin');
    expect(footer).toHaveTextContent('Level');

    // Double adds another BUY 0.01 position
    fireEvent.click(screen.getByTestId(`replay-double-pos-${initialPosId}`));
    expect(useReplayStore.getState().simPositions).toHaveLength(2);
    expect(useReplayStore.getState().simPositions.every((p) => p.side === 'BUY')).toBe(true);

    // Reverse closes the target BUY position and opens an opposite SELL 0.01 position
    fireEvent.click(screen.getByTestId(`replay-reverse-pos-${initialPosId}`));
    const afterReverse = useReplayStore.getState().simPositions;
    expect(afterReverse).toHaveLength(2);
    expect(afterReverse.some((p) => p.id === initialPosId)).toBe(false);
    expect(afterReverse.some((p) => p.side === 'SELL' && p.volume === 0.01)).toBe(true);
    expect(useReplayStore.getState().simClosedTrades).toHaveLength(1);

    // Close icon button closes remaining position
    const reversedSell = afterReverse.find((p) => p.side === 'SELL')!;
    fireEvent.click(screen.getByTestId(`replay-close-pos-${reversedSell.id}`));
    expect(useReplayStore.getState().simPositions).toHaveLength(1);
    expect(useReplayStore.getState().simClosedTrades).toHaveLength(2);
  });
});
