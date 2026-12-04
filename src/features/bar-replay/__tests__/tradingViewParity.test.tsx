import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import type { Drawing } from '../../../drawing-tools/model/drawing';
import type { IndicatorManager } from '../../../services/indicatorManager';
import type { Candle } from '../../../types/chart';
import { useAppStore } from '../../../store/useAppStore';
import { ChartContextMenu } from '../../../components/ChartContextMenu';
import { filterDrawingsForReplayCutoff, isDrawingHiddenByReplayCutoff } from '../drawingVisibility';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import { clearAllReplayLiveTradingBlocks, isReplayLiveTradingBlocked } from '../liveOrderGuard';
import { ReplayIndicatorSyncScheduler } from '../replayIndicatorSync';
import { SyncedReplayPanelController } from '../syncedPanelManager';
import { REPLAY_SPEED_OPTIONS, type ReplayHistoryFetcher } from '../types';
import { useReplayStore } from '../useReplayStore';
import { useReplayShortcuts } from '../useReplayShortcuts';
import { ReplayBarSelectorOverlay } from '../components/ReplayBarSelectorOverlay';
import { ReplayToolbar } from '../components/ReplayToolbar';
import { ReplayTradeOverlays } from '../components/ReplayTradeOverlays';

const BASE_SEC = 1_700_000_400; // Clean UTC 15-minute boundary

const buildBars = (count: number, startSec = BASE_SEC, stepSec = 60, startPrice = 1.1): Candle[] => {
  const bars: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i += 1) {
    const time = startSec + i * stepSec;
    const open = Number(price.toFixed(5));
    const close = Number((open + 0.0001).toFixed(5));
    bars.push({
      time,
      open,
      high: Number((Math.max(open, close) + 0.0002).toFixed(5)),
      low: Number((Math.min(open, close) - 0.0002).toFixed(5)),
      close,
      volume: 100 + i,
    });
    price = close;
  }
  return bars;
};

const createFetcher = (barsBySymbol: Record<string, readonly Candle[]>): ReplayHistoryFetcher => ({
  fetchCandles: vi.fn(async ({ symbol, from, to, limit }) => {
    const source = barsBySymbol[symbol.toUpperCase()] ?? [];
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

const ShortcutHost: React.FC = () => {
  useReplayShortcuts(true);
  return null;
};

describe('TradingView Bar Replay parity improvements', () => {
  const PANEL_ID = 'panel-main';

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '100001',
      authToken: 'test-jwt',
      tokenExpiresAt: null,
    });
    clearAllReplayLiveTradingBlocks();
    window.localStorage.removeItem('rtx5.barReplay.toolbarMode');
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    useReplayStore.getState().setToolbarMode('docked');
    useReplayStore.getState().setSyncAllPanels(true);
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    clearAllReplayLiveTradingBlocks();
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

  it('1) exposes Step Back button, Shift+ArrowLeft, Spacebar Play/Pause, cursor time, and slow-motion speeds', async () => {
    expect(REPLAY_SPEED_OPTIONS).toContain(0.1);
    expect(REPLAY_SPEED_OPTIONS).toContain(0.25);

    const bars = buildBars(120);
    const fetcher = createFetcher({ EURUSD: bars });

    useReplayStore.getState().openReplay({
      panelId: PANEL_ID,
      symbol: 'EURUSD',
      timeframe: 'M1',
      chartType: 'candlestick',
      fetcher,
      initialStartTimeSec: bars[40].time,
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    render(
      <>
        <ShortcutHost />
        <ReplayToolbar panelId={PANEL_ID} timeframe="M1" />
      </>,
    );

    expect(screen.getByTestId('bar-replay-cursor-time')).toBeInTheDocument();
    const stepBackBtn = screen.getByTestId('bar-replay-step-back');
    expect(stepBackBtn).not.toBeDisabled();

    // Step forward then Step Back via toolbar button
    const startCursor = useReplayStore.getState().cursorSec!;
    await act(async () => {
      await useReplayStore.getState().stepForward();
    });
    expect(useReplayStore.getState().cursorSec).toBe(startCursor + 60);

    await act(async () => {
      fireEvent.click(stepBackBtn);
      await Promise.resolve();
    });
    expect(useReplayStore.getState().cursorSec).toBe(startCursor);

    // Spacebar toggles Play/Pause when not focused on a button
    act(() => {
      fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    });
    expect(useReplayStore.getState().status).toBe('playing');

    act(() => {
      fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    });
    expect(useReplayStore.getState().status).toBe('paused');

    // Shift+ArrowLeft rewinds one step
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowLeft', shiftKey: true });
      await Promise.resolve();
    });
    expect(useReplayStore.getState().cursorSec).toBe(startCursor - 60);
  });

  it('2) routes ChartContextMenu right-click "Replay from here" and simulated pending/market orders in replay mode', async () => {
    const bars = buildBars(120);
    const fetcher = createFetcher({ EURUSD: bars });
    const onReplayFromHere = vi.fn();
    const onOpenNewOrder = vi.fn();

    // Before replay: "Replay from here" passes clicked candle timestamp
    const { rerender } = render(
      <ChartContextMenu
        visible
        x={100}
        y={100}
        symbol="EURUSD"
        clickPrice={1.095}
        clickTime={bars[30].time}
        livePrice={1.105}
        priceDigits={5}
        targetContextId="trading-chart:panel-main"
        currentChartType="candlestick"
        currentTimeframe="M1"
        isReplayActiveOnPanel={false}
        onReplayFromHere={onReplayFromHere}
        onChangeChartType={vi.fn()}
        onChangeTimeframe={vi.fn()}
        onToggleOneClickTrading={vi.fn()}
        onToggleGrid={vi.fn()}
        onToggleVolumes={vi.fn()}
        onToggleAutoScroll={vi.fn()}
        onOpenProperties={vi.fn()}
        onSaveAsPicture={vi.fn()}
        onPrintChart={vi.fn()}
        onRefresh={vi.fn()}
        onOpenZoomControls={vi.fn()}
        onAddIndicator={vi.fn()}
        onDeleteIndicators={vi.fn()}
        onOpenNewOrder={onOpenNewOrder}
        onOpenDOM={vi.fn()}
        onOpenTemplateDialog={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('menuitem', { name: /Replay from here/i }));
    await waitFor(() => {
      expect(onReplayFromHere).toHaveBeenCalledWith(bars[30].time);
    });

    // Start replay -> live order transport is blocked, but right-click Buy Limit routes to SimulatedReplayBroker
    useReplayStore.getState().openReplay({
      panelId: PANEL_ID,
      symbol: 'EURUSD',
      timeframe: 'M1',
      chartType: 'candlestick',
      fetcher,
      initialStartTimeSec: bars[50].time,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(isReplayLiveTradingBlocked()).toBe(true);

    const replayBid = useReplayStore.getState().simQuote!.bid;
    const limitPrice = Number((replayBid - 0.005).toFixed(5));

    rerender(
      <ChartContextMenu
        visible
        x={100}
        y={100}
        symbol="EURUSD"
        clickPrice={limitPrice}
        clickTime={bars[40].time}
        livePrice={replayBid}
        priceDigits={5}
        defaultVolume={0.05}
        targetContextId="trading-chart:panel-main"
        currentChartType="candlestick"
        currentTimeframe="M1"
        isReplayActiveOnPanel
        onReplayFromHere={onReplayFromHere}
        onChangeChartType={vi.fn()}
        onChangeTimeframe={vi.fn()}
        onToggleOneClickTrading={vi.fn()}
        onToggleGrid={vi.fn()}
        onToggleVolumes={vi.fn()}
        onToggleAutoScroll={vi.fn()}
        onOpenProperties={vi.fn()}
        onSaveAsPicture={vi.fn()}
        onPrintChart={vi.fn()}
        onRefresh={vi.fn()}
        onOpenZoomControls={vi.fn()}
        onAddIndicator={vi.fn()}
        onDeleteIndicators={vi.fn()}
        onOpenNewOrder={onOpenNewOrder}
        onOpenDOM={vi.fn()}
        onOpenTemplateDialog={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const buyLimitItem = screen.getByRole('menuitem', { name: /Buy Limit 0\.05/i });
    expect(buyLimitItem).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(buyLimitItem);

    // Order placed into simulated replay broker — never live order dialog!
    await waitFor(() => {
      expect(useReplayStore.getState().simPendingOrders).toHaveLength(1);
    });
    expect(onOpenNewOrder).not.toHaveBeenCalled();
    expect(useReplayStore.getState().simPendingOrders[0]).toMatchObject({
      type: 'BUY_LIMIT',
      volume: 0.05,
      price: limitPrice,
    });
  });

  it('3) hides pre-existing future drawings during replay while keeping replay-created drawings visible', () => {
    const pastDrawing: Pick<Drawing, 'id' | 'points' | 'positionEndTime'> = {
      id: 'd-past',
      points: [
        { time: BASE_SEC, price: 1.1 },
        { time: BASE_SEC + 300, price: 1.11 },
      ],
    };
    const spanningFutureDrawing: Pick<Drawing, 'id' | 'points' | 'positionEndTime'> = {
      id: 'd-spanning-future',
      points: [
        { time: BASE_SEC + 120, price: 1.1 },
        { time: BASE_SEC + 900, price: 1.12 },
      ],
    };
    const pureFutureDrawing: Pick<Drawing, 'id' | 'points' | 'positionEndTime'> = {
      id: 'd-future',
      points: [{ time: BASE_SEC + 1200, price: 1.13 }],
    };
    const replayCreatedProjection: Pick<Drawing, 'id' | 'points' | 'positionEndTime'> = {
      id: 'd-replay-projection',
      points: [
        { time: BASE_SEC + 300, price: 1.11 },
        { time: BASE_SEC + 1500, price: 1.15 },
      ],
    };

    const cutoff = BASE_SEC + 600;
    const createdInReplay = new Set<string>(['d-replay-projection']);

    expect(isDrawingHiddenByReplayCutoff(pastDrawing, cutoff, createdInReplay)).toBe(false);
    expect(isDrawingHiddenByReplayCutoff(spanningFutureDrawing, cutoff, createdInReplay)).toBe(true);
    expect(isDrawingHiddenByReplayCutoff(pureFutureDrawing, cutoff, createdInReplay)).toBe(true);
    expect(isDrawingHiddenByReplayCutoff(replayCreatedProjection, cutoff, createdInReplay)).toBe(false);

    const visibleAt600 = filterDrawingsForReplayCutoff(
      [pastDrawing, spanningFutureDrawing, pureFutureDrawing, replayCreatedProjection],
      cutoff,
      createdInReplay,
    );
    expect(visibleAt600.map((d) => d.id)).toEqual(['d-past', 'd-replay-projection']);

    // Once replay advances to +900, spanning drawing appears automatically
    const visibleAt900 = filterDrawingsForReplayCutoff(
      [pastDrawing, spanningFutureDrawing, pureFutureDrawing, replayCreatedProjection],
      BASE_SEC + 900,
      createdInReplay,
    );
    expect(visibleAt900.map((d) => d.id)).toEqual([
      'd-past',
      'd-spanning-future',
      'd-replay-projection',
    ]);

    // Clearing cutoff (exit replay) shows all drawings untouched
    const visibleOnExit = filterDrawingsForReplayCutoff(
      [pastDrawing, spanningFutureDrawing, pureFutureDrawing, replayCreatedProjection],
      null,
      null,
    );
    expect(visibleOnExit).toHaveLength(4);
  });

  it('4) syncs multi-chart secondary panels to primary cursor with zero future leak and exposes toolbar sync toggle', async () => {
    const eurM1 = buildBars(180, BASE_SEC, 60, 1.1);
    const gbpM1 = buildBars(180, BASE_SEC, 60, 1.25);
    const fetcher = createFetcher({ EURUSD: eurM1, GBPUSD: gbpM1 });
    const syncedSameSymbol = new SyncedReplayPanelController();
    const syncedCrossSymbol = new SyncedReplayPanelController();

    const cursorSec = eurM1[60].time;

    // Same-symbol secondary panel (M15 alongside primary M1) reuses primary M1 buffer with 0 fetches
    const sameRes = await syncedSameSymbol.syncToCursor({
      symbol: 'EURUSD',
      timeframe: 'M15',
      cursorSec,
      boundaryOffsetSeconds: 0,
      primarySymbol: 'EURUSD',
      primaryBaseTimeframe: 'M1',
      primaryBaseBars: eurM1,
      fetcher,
    });
    expect(fetcher.fetchCandles).not.toHaveBeenCalled();
    expect(sameRes).not.toBeNull();
    expect(sameRes!.candles.length).toBeGreaterThan(0);
    expect(sameRes!.candles.every((c) => c.time <= cursorSec)).toBe(true);

    // Cross-symbol secondary panel (GBPUSD M5) fetches its own isolated window clamped <= cursorSec
    const crossRes = await syncedCrossSymbol.syncToCursor({
      symbol: 'GBPUSD',
      timeframe: 'M5',
      cursorSec,
      boundaryOffsetSeconds: 0,
      primarySymbol: 'EURUSD',
      primaryBaseTimeframe: 'M1',
      primaryBaseBars: eurM1,
      fetcher,
    });
    expect(fetcher.fetchCandles).toHaveBeenCalled();
    expect(crossRes).not.toBeNull();
    expect(crossRes!.candles.length).toBeGreaterThan(0);
    expect(crossRes!.candles.every((c) => c.time <= cursorSec)).toBe(true);

    syncedSameSymbol.dispose();
    syncedCrossSymbol.dispose();

    // ReplayToolbar displays Sync Charts toggle when 2+ panels are registered
    useReplayStore.getState().registerChartPanel('panel-a');
    useReplayStore.getState().registerChartPanel('panel-b');
    useReplayStore.setState({
      activePanelId: 'panel-a',
      status: 'paused',
      cursorSec,
    });

    render(<ReplayToolbar panelId="panel-a" timeframe="M5" />);
    const syncBtn = screen.getByTestId('bar-replay-sync-charts');
    expect(syncBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(syncBtn);
    expect(useReplayStore.getState().syncAllPanels).toBe(false);

    useReplayStore.getState().unregisterChartPanel('panel-a');
    useReplayStore.getState().unregisterChartPanel('panel-b');
  });

  it('5) supports TradingView floating draggable toolbar, selection banner, and chart Buy/Sell execution markers', () => {
    vi.useFakeTimers();
    const bars = buildBars(40);
    const chart = {
      timeScale: () => ({
        coordinateToTime: (x: number) => bars[Math.min(bars.length - 1, Math.floor(x / 10))]?.time ?? null,
        coordinateToLogical: (x: number) => Math.floor(x / 10),
        logicalToCoordinate: (idx: number) => idx * 10,
        timeToCoordinate: (time: number) => {
          const idx = bars.findIndex((b) => b.time === time);
          return idx >= 0 ? idx * 10 : 120;
        },
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        width: () => 720,
        height: () => 26,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => Math.round((1.12 - price) * 10000),
      coordinateToPrice: (y: number) => Number((1.12 - y / 10000).toFixed(5)),
      priceScale: () => ({ width: () => 68 }),
    } as unknown as ISeriesApi<SeriesType>;

    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientWidth', { value: 800 });
    Object.defineProperty(containerDiv, 'clientHeight', { value: 420 });
    const containerRef = { current: containerDiv };

    const onOpenDatePicker = vi.fn();

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      symbol: 'EURUSD',
      timeframe: 'M1',
      status: 'paused',
      cursorSec: bars[20].time,
      toolbarMode: 'docked',
      simPositions: [
        {
          id: 'pos-1',
          symbol: 'EURUSD',
          side: 'BUY',
          volume: 0.1,
          openPrice: 1.101,
          currentPrice: 1.102,
          openTimeSec: bars[10].time,
          sl: null,
          tp: null,
          commission: 0,
          unrealizedPnL: 10,
          margin: 110,
          digits: 5,
          contractSize: 100_000,
        },
      ],
      simClosedTrades: [
        {
          id: 'trade-1',
          positionId: 'pos-0',
          symbol: 'EURUSD',
          side: 'SELL',
          volume: 0.1,
          openPrice: 1.104,
          closePrice: 1.102,
          openTimeSec: bars[4].time,
          closeTimeSec: bars[8].time,
          closeReason: 'tp',
          commission: 0,
          realizedPnL: 20,
          digits: 5,
        },
      ],
      simRevision: 1,
    });

    render(
      <>
        <ReplayToolbar panelId={PANEL_ID} timeframe="M1" />
        <ReplayBarSelectorOverlay
          active
          chart={chart}
          containerRef={containerRef}
          timeframe="M1"
          candles={bars}
          toolbarMode="floating"
          onSelectBarTime={vi.fn()}
          onOpenDatePicker={onOpenDatePicker}
          onCancel={vi.fn()}
        />
        <ReplayTradeOverlays
          panelId={PANEL_ID}
          symbol="EURUSD"
          timeframe="M1"
          chart={chart}
          series={series}
          containerRef={containerRef}
          chartBackground="#0d0d11"
          dataRevision={1}
        />
      </>,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    // Selection top banner & quick Date button
    expect(screen.getByTestId('bar-replay-selector-banner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bar-replay-selector-date-btn'));
    expect(onOpenDatePicker).toHaveBeenCalledTimes(1);

    // Floating toolbar toggle switches mode and exposes drag handle
    const modeToggle = screen.getByTestId('bar-replay-toolbar-mode-toggle');
    expect(screen.getByTestId('bar-replay-toolbar')).toHaveAttribute('data-toolbar-mode', 'docked');
    fireEvent.click(modeToggle);
    expect(screen.getByTestId('bar-replay-toolbar')).toHaveAttribute('data-toolbar-mode', 'floating');
    expect(screen.getByTestId('bar-replay-drag-handle')).toBeInTheDocument();

    // Execution markers SVG renders open BUY arrow & closed trade connector/markers
    const markersSvg = screen.getByTestId('bar-replay-execution-markers');
    expect(markersSvg).toBeInTheDocument();
    expect(screen.getByTestId('replay-entry-marker-open-pos-1')).toBeInTheDocument();
    expect(screen.getByTestId('replay-closed-marker-trade-1')).toBeInTheDocument();
  });

  it('6) throttles indicator recalculations at high playback speeds and flushes immediately on pause', () => {
    vi.useFakeTimers();
    let now = 1000;
    let activeIndicators = [{ id: 'sma-1' }];
    const setOHLCData = vi.fn();
    const mockManager = {
      getIndicators: () => activeIndicators,
      setOHLCData,
    } as unknown as IndicatorManager;

    const scheduler = new ReplayIndicatorSyncScheduler(mockManager, () => now, 120);
    const bars = buildBars(10);

    // Zero indicators -> zero setOHLCData calls
    activeIndicators = [];
    scheduler.syncIncremental(bars.slice(0, 5), bars[4], { isPlaying: true, speed: 30 });
    expect(setOHLCData).not.toHaveBeenCalled();

    // Attach indicator -> rapid 30x ticks coalesce into throttled flushes
    activeIndicators = [{ id: 'sma-1' }];
    scheduler.syncIncremental(bars.slice(0, 5), bars[4], { isPlaying: true, speed: 30 });
    expect(setOHLCData).toHaveBeenCalledTimes(1);

    now += 33;
    scheduler.syncIncremental(bars.slice(0, 6), bars[5], { isPlaying: true, speed: 30 });
    now += 33;
    scheduler.syncIncremental(bars.slice(0, 7), bars[6], { isPlaying: true, speed: 30 });
    // Still throttled at 1 call until interval elapses or pause flushes
    expect(setOHLCData).toHaveBeenCalledTimes(1);

    // Pause flushes pending latest OHLC immediately
    scheduler.flushIfPending();
    expect(setOHLCData).toHaveBeenCalledTimes(2);
    expect(setOHLCData.mock.calls[1][0]).toHaveLength(7);

    // Normal speed (1x) updates synchronously on every step
    now += 10;
    scheduler.syncIncremental(bars.slice(0, 8), bars[7], { isPlaying: true, speed: 1 });
    expect(setOHLCData).toHaveBeenCalledTimes(3);
    expect(setOHLCData.mock.calls[2][0]).toHaveLength(8);

    scheduler.dispose();
  });

  it('7) hides and unhides the Bar Replay toolbar while keeping the replay session active', async () => {
    const bars = buildBars(80);
    const fetcher = createFetcher({ EURUSD: bars });

    useReplayStore.getState().openReplay({
      panelId: PANEL_ID,
      symbol: 'EURUSD',
      timeframe: 'M1',
      chartType: 'candlestick',
      fetcher,
      initialStartTimeSec: bars[30].time,
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    render(<ReplayToolbar panelId={PANEL_ID} timeframe="M1" />);

    expect(screen.getByTestId('bar-replay-toolbar')).toBeInTheDocument();
    expect(screen.queryByTestId('bar-replay-show-toolbar')).not.toBeInTheDocument();

    // Hide replay bar -> collapses toolbar into compact unhide tab without exiting replay
    fireEvent.click(screen.getByTestId('bar-replay-hide-toolbar'));
    expect(useReplayStore.getState().toolbarHidden).toBe(true);
    expect(useReplayStore.getState().status).toBe('paused');
    expect(screen.queryByTestId('bar-replay-toolbar')).not.toBeInTheDocument();

    const showBtn = screen.getByTestId('bar-replay-show-toolbar');
    expect(showBtn).toBeInTheDocument();

    // Unhide replay bar -> restores full toolbar
    fireEvent.click(showBtn);
    expect(useReplayStore.getState().toolbarHidden).toBe(false);
    expect(screen.getByTestId('bar-replay-toolbar')).toBeInTheDocument();
    expect(screen.queryByTestId('bar-replay-show-toolbar')).not.toBeInTheDocument();

    // Exiting replay resets toolbarHidden for the next session
    fireEvent.click(screen.getByTestId('bar-replay-hide-toolbar'));
    expect(useReplayStore.getState().toolbarHidden).toBe(true);
    act(() => {
      useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    });
    expect(useReplayStore.getState().toolbarHidden).toBe(false);
  });
});
