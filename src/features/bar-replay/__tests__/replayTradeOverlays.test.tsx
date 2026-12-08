import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { TRADE_LEVEL_BADGE_LEFT_INSET_PX } from '../../trading-chart/presentation/tradeOverlayPresentation';
import { defaultChartProperties, useChartSettingsStore } from '../../../store/useChartSettingsStore';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import { useReplayStore } from '../useReplayStore';
import { ReplayTradeOverlays } from '../components/ReplayTradeOverlays';
import type { SimulatedClosedTrade, SimulatedPendingOrder, SimulatedPosition } from '../types';

const createMockChartAndSeries = (priceScaleWidth = 72) => {
  const chart = {
    timeScale: () => ({
      subscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
      height: () => 26,
    }),
  } as unknown as IChartApi;

  const series = {
    priceToCoordinate: (price: number) => Math.round((62000 - price) * 0.2),
    coordinateToPrice: (y: number) => Number((62000 - y / 0.2).toFixed(2)),
    priceScale: () => ({
      width: () => priceScaleWidth,
    }),
  } as unknown as ISeriesApi<SeriesType>;

  return { chart, series };
};

describe('ReplayTradeOverlays', () => {
  const PANEL_ID = 'panel-btcusd';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    __setBarReplayFlagOverridesForTests({ barReplay: true, replayTrading: true });
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
  });

  afterEach(() => {
    useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    __setBarReplayFlagOverridesForTests(null);
    cleanup();
    vi.useRealTimers();
  });

  it('renders open position in the live-chart left strip style with Share/Double/Reverse/TP/SL/Close and no [SIM]', () => {
    const { chart, series } = createMockChartAndSeries(72);
    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientHeight', { value: 500 });
    Object.defineProperty(containerDiv, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 800, height: 500, right: 800, bottom: 500 }),
    });
    const containerRef = { current: containerDiv };

    const positionWithoutBrackets: SimulatedPosition = {
      id: 'sim-pos-1',
      symbol: 'BTCUSD',
      side: 'BUY',
      volume: 0.01,
      openPrice: 61357.64,
      currentPrice: 61343.64,
      openTimeSec: 1_700_000_000,
      sl: null,
      tp: null,
      commission: 0,
      unrealizedPnL: -0.14,
      margin: 6,
      digits: 2,
      contractSize: 1,
    };

    const simPlaceMarketOrder = vi.fn(() => ({ ok: true as const, data: positionWithoutBrackets }));
    const simClosePosition = vi.fn(() => ({ ok: true as const, data: {} as never }));
    const simModifyPosition = vi.fn(() => ({ ok: true as const, data: positionWithoutBrackets }));

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      simPositions: [positionWithoutBrackets],
      simPendingOrders: [],
      simRevision: 1,
      simPlaceMarketOrder,
      simClosePosition,
      simModifyPosition,
    });

    render(
      <ReplayTradeOverlays
        panelId={PANEL_ID}
        chart={chart}
        series={series}
        containerRef={containerRef}
        chartBackground="#000000"
        dataRevision={1}
      />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    const overlay = screen.getByTestId('bar-replay-trade-overlays');
    expect(overlay.textContent).not.toContain('[SIM]');
    expect(overlay.textContent).not.toContain('[SIM SL]');
    expect(overlay.textContent).not.toContain('[SIM TP]');

    const posRow = screen.getByTestId('replay-overlay-pos-sim-pos-1');
    expect(posRow.style.left).toBe('0px');
    expect(posRow.style.right).toBe('72px');

    const entryBar = posRow.querySelector<HTMLElement>('.rtx-trade-controls--entry.rtx-trade-controls--plain');
    expect(entryBar).not.toBeNull();
    expect(entryBar!.style.left).toBe(`${TRADE_LEVEL_BADGE_LEFT_INSET_PX}px`);
    expect(entryBar!.style.right).toBe('');
    expect(entryBar!.textContent).toContain('BUY');
    expect(entryBar!.textContent).toContain('0.01');
    expect(entryBar!.textContent).toContain('-0.14');
    expect(entryBar!.textContent).not.toContain('$');

    // Docked TP/SL chips appear when SL & TP are unset
    const dockTp = screen.getByTestId('replay-overlay-dock-tp-sim-pos-1');
    const dockSl = screen.getByTestId('replay-overlay-dock-sl-sim-pos-1');
    expect(dockTp.textContent).toBe('TP');
    expect(dockSl.textContent).toBe('SL');

    // Right-axis price badge renders formatted entry price
    const axisBadges = overlay.querySelectorAll('.rtx-trade-axis-price-badge');
    expect(axisBadges).toHaveLength(1);
    expect(axisBadges[0].textContent).toBe('61,357.64');

    // Double button opens another market order on the same side & volume
    fireEvent.click(screen.getByTestId('replay-overlay-double-pos-sim-pos-1'));
    expect(simPlaceMarketOrder).toHaveBeenCalledWith({ side: 'BUY', volume: 0.01 });

    // Reverse button closes current position and opens opposite side
    simPlaceMarketOrder.mockClear();
    fireEvent.click(screen.getByTestId('replay-overlay-reverse-pos-sim-pos-1'));
    expect(simClosePosition).toHaveBeenCalledWith('sim-pos-1');
    expect(simPlaceMarketOrder).toHaveBeenCalledWith({ side: 'SELL', volume: 0.01 });

    // Dragging docked SL chip vertically creates a simulated SL via simModifyPosition
    fireEvent.pointerDown(dockSl, { clientY: 128 });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 200 }));
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { clientY: 200 }));
    });
    expect(simModifyPosition).toHaveBeenCalledWith({
      positionId: 'sim-pos-1',
      sl: 61000,
      tp: null,
    });
  });

  it('renders existing SL/TP level bars and pending orders cleanly on the left without [SIM] markers', () => {
    const { chart, series } = createMockChartAndSeries(72);
    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientHeight', { value: 500 });
    const containerRef = { current: containerDiv };

    const positionWithBrackets: SimulatedPosition = {
      id: 'pos-2',
      symbol: 'BTCUSD',
      side: 'SELL',
      volume: 0.01,
      openPrice: 60994.17,
      currentPrice: 60847.17,
      openTimeSec: 1_700_000_000,
      sl: 61100.0,
      tp: 60800.0,
      commission: 0,
      unrealizedPnL: 1.47,
      margin: 6,
      digits: 2,
      contractSize: 1,
    };

    const pendingOrder: SimulatedPendingOrder = {
      id: 'ord-1',
      symbol: 'BTCUSD',
      type: 'BUY_LIMIT',
      side: 'BUY',
      volume: 0.02,
      price: 60500.0,
      sl: 60300.0,
      tp: 61200.0,
      createdTimeSec: 1_700_000_000,
      digits: 2,
    };

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      simPositions: [positionWithBrackets],
      simPendingOrders: [pendingOrder],
      simRevision: 2,
    });

    render(
      <ReplayTradeOverlays
        panelId={PANEL_ID}
        chart={chart}
        series={series}
        containerRef={containerRef}
        chartBackground="#000000"
        dataRevision={2}
      />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    const overlay = screen.getByTestId('bar-replay-trade-overlays');
    expect(overlay.textContent).not.toContain('[SIM]');
    expect(overlay.textContent).not.toContain('[SIM SL]');
    expect(overlay.textContent).not.toContain('[SIM TP]');

    // Dock chips hidden since both SL & TP are already set
    expect(screen.queryByTestId('replay-overlay-dock-tp-pos-2')).toBeNull();
    expect(screen.queryByTestId('replay-overlay-dock-sl-pos-2')).toBeNull();

    const posRow = screen.getByTestId('replay-overlay-pos-pos-2');
    expect(posRow.textContent).toContain('SELL');
    expect(posRow.textContent).toContain('0.01');
    expect(posRow.textContent).toContain('+1.47');

    const slHandle = screen.getByTestId('replay-overlay-sl-handle-pos-2');
    expect(slHandle.textContent).toContain('SL');
    expect(slHandle.textContent).toContain('USD:');
    expect(slHandle.style.left).toBe(`${TRADE_LEVEL_BADGE_LEFT_INSET_PX}px`);

    const tpHandle = screen.getByTestId('replay-overlay-tp-handle-pos-2');
    expect(tpHandle.textContent).toContain('TP');
    expect(tpHandle.textContent).toContain('USD:');
    expect(tpHandle.style.left).toBe(`${TRADE_LEVEL_BADGE_LEFT_INSET_PX}px`);

    const orderRow = screen.getByTestId('replay-overlay-order-ord-1');
    expect(orderRow.style.right).toBe('72px');
    expect(orderRow.textContent).toContain('BUY LIMIT');
    expect(orderRow.textContent).toContain('0.02');
    expect(orderRow.textContent).toContain('@ 60500.00');
    const orderBar = orderRow.querySelector<HTMLElement>('.rtx-trade-controls--entry');
    expect(orderBar!.style.left).toBe(`${TRADE_LEVEL_BADGE_LEFT_INSET_PX}px`);
  });

  it('clusters crowded playback BUY and SELL positions separately, supports zoom split/merge, popover inspect, and cluster SL drag', () => {
    let pxPerPrice = 0.2; // 10 price units = 2px (< 24px -> clustered)
    const chart = {
      timeScale: () => ({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        timeToCoordinate: () => 220,
        height: () => 26,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => 220 + (44403 - price) * pxPerPrice,
      coordinateToPrice: (y: number) => Number((44403 - (y - 220) / pxPerPrice).toFixed(2)),
      priceScale: () => ({ width: () => 72 }),
    } as unknown as ISeriesApi<SeriesType>;

    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientWidth', { value: 900 });
    Object.defineProperty(containerDiv, 'clientHeight', { value: 500 });
    Object.defineProperty(containerDiv, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500 }),
    });
    const containerRef = { current: containerDiv };

    const buyPositions: SimulatedPosition[] = Array.from({ length: 12 }, (_, i) => ({
      id: `buy-${i}`,
      symbol: 'BTCUSD',
      side: 'BUY',
      volume: 0.01,
      openPrice: 44400 + i * 0.5,
      currentPrice: 44410,
      openTimeSec: 1_700_000_000,
      sl: null,
      tp: null,
      commission: 0,
      unrealizedPnL: 0.1,
      margin: 6,
      digits: 2,
      contractSize: 1,
    }));
    const sellPositions: SimulatedPosition[] = Array.from({ length: 6 }, (_, i) => ({
      id: `sell-${i}`,
      symbol: 'BTCUSD',
      side: 'SELL',
      volume: 0.01,
      openPrice: 44401 + i * 0.5,
      currentPrice: 44410,
      openTimeSec: 1_700_000_000,
      sl: null,
      tp: null,
      commission: 0,
      unrealizedPnL: -0.05,
      margin: 6,
      digits: 2,
      contractSize: 1,
    }));

    const simModifyPosition = vi.fn(() => ({ ok: true as const, data: buyPositions[0] }));
    const simClosePosition = vi.fn(() => ({ ok: true as const, data: {} as never }));

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      simPositions: [...buyPositions, ...sellPositions],
      simPendingOrders: [],
      simClosedTrades: [],
      simRevision: 1,
      simModifyPosition,
      simClosePosition,
    });

    render(
      <ReplayTradeOverlays
        panelId={PANEL_ID}
        chart={chart}
        series={series}
        containerRef={containerRef}
        chartBackground="#000000"
        dataRevision={1}
      />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    const overlay = screen.getByTestId('bar-replay-trade-overlays');
    // BUY (x12) and SELL (x6) stay on TWO separate bars — never combined into one BUY/SELL bar!
    const entryBars = Array.from(overlay.querySelectorAll<HTMLElement>('.rtx-trade-controls--entry.rtx-trade-controls--cluster'));
    expect(entryBars).toHaveLength(2);
    expect(entryBars.map((bar) => bar.querySelector('.rtx-trade-side-label')?.textContent).sort()).toEqual(['BUY', 'SELL']);
    expect(entryBars.map((bar) => bar.querySelector('.rtx-trade-cluster-count')?.textContent).sort()).toEqual(['(x12)', '(x6)']);

    // `(xN)` has transparent background (no pill box behind it) and all controls stay intact.
    for (const bar of entryBars) {
      const countEl = bar.querySelector<HTMLElement>('.rtx-trade-cluster-count')!;
      expect(countEl.style.backgroundColor).toBe('transparent');
      expect(bar.querySelector('.rtx-trade-control-btn--share')).not.toBeNull();
      expect(bar.querySelector('.rtx-trade-control-btn--double')).not.toBeNull();
      expect(bar.querySelector('.rtx-trade-control-btn--reverse')).not.toBeNull();
      expect(bar.querySelector('.rtx-trade-control-btn--close')).not.toBeNull();
      expect(bar.querySelector('.rtx-trade-dock-chip--tp')).not.toBeNull();
      expect(bar.querySelector('.rtx-trade-dock-chip--sl')).not.toBeNull();
    }

    // Opposite-side bars at nearly identical prices separate vertically so neither hides the other.
    const offsets = entryBars.map((bar) => Number(bar.dataset.priceAnchorOffsetY)).sort((a, b) => a - b);
    expect(offsets[0]).toBeLessThan(0);
    expect(offsets[1]).toBeGreaterThan(0);

    // Active entry arrows collapse in 2D without rendering permanent xN pills on candles.
    const activeMarkers = overlay.querySelectorAll('.rtx-trade-marker--active');
    expect(activeMarkers).toHaveLength(2);
    expect(overlay.querySelector('.rtx-trade-marker-cluster-count')).toBeNull();

    // Clicking the BUY cluster primary area opens the inspect popover with individual rows & close buttons.
    const buyBar = entryBars.find((bar) => bar.querySelector('.rtx-trade-side-label')?.textContent === 'BUY')!;
    fireEvent.click(buyBar.querySelector('.rtx-trade-primary')!);
    const popover = overlay.querySelector('.rtx-trade-cluster-popover');
    expect(popover).not.toBeNull();
    expect(popover!.querySelectorAll('.rtx-trade-cluster-popover-row')).toHaveLength(12);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(overlay.querySelector('.rtx-trade-cluster-popover')).toBeNull();

    // Dragging docked SL on the BUY cluster updates ALL 12 BUY positions via simModifyPosition.
    const buyDockSl = buyBar.querySelector<HTMLElement>('.rtx-trade-dock-chip--sl')!;
    fireEvent.pointerDown(buyDockSl, { clientY: 120 });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 200 }));
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { clientY: 200 }));
    });
    expect(simModifyPosition).toHaveBeenCalledTimes(12);

    // Zoom deeply on the right price scale (0.5 price gap * 56 = 28px >= 24px, span ~308px inside 474px viewport):
    // every single BUY and SELL splits cleanly into individual bars with zero clusters!
    pxPerPrice = 56;
    act(() => {
      containerDiv.dispatchEvent(new Event('wheel'));
      vi.runOnlyPendingTimers();
    });
    expect(overlay.querySelectorAll('.rtx-trade-controls--entry')).toHaveLength(18);
    expect(overlay.querySelectorAll('.rtx-trade-controls--cluster')).toHaveLength(0);

    // Zoom back out -> collapses cleanly back into 2 cluster bars (BUY x12 & SELL x6).
    pxPerPrice = 0.2;
    act(() => {
      containerDiv.dispatchEvent(new Event('wheel'));
      vi.runOnlyPendingTimers();
    });
    expect(overlay.querySelectorAll('.rtx-trade-controls--entry')).toHaveLength(2);
    expect(overlay.querySelectorAll('.rtx-trade-controls--cluster')).toHaveLength(2);
  });

  it('clusters crowded closed playback trades (open/close arrows and open->close lines) and splits them on zoom', () => {
    let pxPerPrice = 2;
    let pxPerSecond = 0.05;
    const chart = {
      timeScale: () => ({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        timeToCoordinate: (time: number) => 100 + (time - 1_700_000_000) * pxPerSecond,
        height: () => 26,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => 240 + (44500.5 - price) * pxPerPrice,
      coordinateToPrice: (y: number) => Number((44500.5 - (y - 240) / pxPerPrice).toFixed(2)),
      priceScale: () => ({ width: () => 72 }),
    } as unknown as ISeriesApi<SeriesType>;

    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientWidth', { value: 900 });
    Object.defineProperty(containerDiv, 'clientHeight', { value: 500 });
    const containerRef = { current: containerDiv };

    // 10 closed BUY trades: opened near 44500.0..44500.9 @ T0;
    // 5 closed at T0+60s near 44500.2..44500.6, 5 closed at T0+120s near 44500.7..44501.1.
    const closedTrades: SimulatedClosedTrade[] = Array.from({ length: 10 }, (_, i) => ({
      id: `closed-${i}`,
      positionId: `pos-${i}`,
      symbol: 'BTCUSD',
      side: 'BUY',
      volume: 0.01,
      openPrice: 44500 + i * 0.1,
      closePrice: 44500.2 + i * 0.1,
      openTimeSec: 1_700_000_000,
      closeTimeSec: i < 5 ? 1_700_000_060 : 1_700_000_120,
      sl: null,
      tp: null,
      realizedPnL: 0.25,
      commission: 0,
      closeReason: 'manual',
      digits: 2,
    }));

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      simPositions: [],
      simPendingOrders: [],
      simClosedTrades: closedTrades,
      simRevision: 1,
    });

    render(
      <ReplayTradeOverlays
        panelId={PANEL_ID}
        chart={chart}
        series={series}
        containerRef={containerRef}
        chartBackground="#000000"
        dataRevision={1}
      />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    const markersSvg = screen.getByTestId('bar-replay-execution-markers');
    // Zoomed out: 10 trades collapse into 1 thin dotted open->close line, 1 MT5 blue open arrow,
    // and 1 MT5 red close arrow (no green triangles, no diamonds, no xN text pills!).
    expect(markersSvg.querySelectorAll('polygon')).toHaveLength(0);
    const zoomedOutLine = markersSvg.querySelector('.rtx-trade-history-line');
    expect(zoomedOutLine).not.toBeNull();
    expect(zoomedOutLine?.getAttribute('stroke-dasharray')).toBe('3 2');
    expect(markersSvg.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);
    expect(markersSvg.querySelectorAll('.rtx-trade-marker--open')).toHaveLength(1);
    expect(markersSvg.querySelectorAll('.rtx-trade-marker--close')).toHaveLength(1);
    expect(markersSvg.querySelector('.rtx-trade-marker--open path')?.getAttribute('fill')).toBe('#2962ff');
    expect(markersSvg.querySelector('.rtx-trade-marker--open path')?.getAttribute('stroke')).toBe('#ffffff');
    expect(markersSvg.querySelector('.rtx-trade-marker--close path')?.getAttribute('fill')).toBe('#f23645');
    expect(markersSvg.querySelector('.rtx-trade-marker--close path')?.getAttribute('stroke')).toBe('#ffffff');
    expect(markersSvg.querySelectorAll('text')).toHaveLength(0);

    // Hovering a clustered close arrow displays the live-chart styled tooltip card with Trades, Volume, Price, Time, Profit.
    const overlay = screen.getByTestId('bar-replay-trade-overlays');
    const closeHoverTarget = overlay.querySelector<HTMLElement>('.rtx-trade-marker-hover-target--close.rtx-trade-marker-hover-target--cluster');
    expect(closeHoverTarget).not.toBeNull();
    fireEvent.pointerEnter(closeHoverTarget!);
    const tooltip = closeHoverTarget!.querySelector('.rtx-trade-marker__price-tooltip');
    expect(tooltip).not.toBeNull();
    expect(tooltip!.textContent).toContain('BUY Close (x10)');
    expect(tooltip!.textContent).toContain('+2.50');
    fireEvent.pointerLeave(closeHoverTarget!);
    expect(closeHoverTarget!.querySelector('.rtx-trade-marker__price-tooltip')).toBeNull();

    // Horizontal time-scale zoom (60s * 0.5 = 30px >= 16px): splits the two close batches into 2 close arrows & 2 lines!
    pxPerSecond = 0.5;
    act(() => {
      containerDiv.dispatchEvent(new Event('wheel'));
      vi.runOnlyPendingTimers();
    });
    expect(markersSvg.querySelectorAll('.rtx-trade-marker--open')).toHaveLength(1);
    expect(markersSvg.querySelectorAll('.rtx-trade-marker--close')).toHaveLength(2);
    expect(markersSvg.querySelectorAll('.rtx-trade-history-line')).toHaveLength(2);

    // Deep price-scale zoom (0.1 step * 200 = 20px >= 16px, total span 220px inside 474px viewport):
    // splits all 10 trades into individual singletons!
    pxPerPrice = 200;
    act(() => {
      containerDiv.dispatchEvent(new Event('wheel'));
      vi.runOnlyPendingTimers();
    });
    expect(markersSvg.querySelectorAll('.rtx-trade-marker--open')).toHaveLength(10);
    expect(markersSvg.querySelectorAll('.rtx-trade-marker--close')).toHaveLength(10);
    expect(markersSvg.querySelectorAll('.rtx-trade-history-line')).toHaveLength(10);
    expect(markersSvg.querySelectorAll('.rtx-trade-marker--cluster')).toHaveLength(0);

    // Respects chart settings toggles: turning arrows off keeps clustered open->close line in line-only mode.
    const initialChartSettings = useChartSettingsStore.getState();
    try {
      pxPerPrice = 2;
      pxPerSecond = 0.05;
      act(() => {
        useChartSettingsStore.setState({
          globalProperties: {
            ...defaultChartProperties,
            showTradeHistory: true,
            showTradeHistoryArrows: false,
          },
          symbolProperties: {},
        });
        containerDiv.dispatchEvent(new Event('wheel'));
        vi.runOnlyPendingTimers();
      });
      expect(markersSvg.querySelectorAll('.rtx-trade-marker--open')).toHaveLength(0);
      expect(markersSvg.querySelectorAll('.rtx-trade-marker--close')).toHaveLength(0);
      expect(markersSvg.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);
    } finally {
      useChartSettingsStore.setState({
        globalProperties: initialChartSettings.globalProperties,
        symbolProperties: initialChartSettings.symbolProperties,
      });
    }
  });

  it('clamps playback MT5 execution triangles (▶ open, ◀ close) to their candle [low, high] range so wide spreads never float in empty space', () => {
    const chart = {
      timeScale: () => ({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        timeToCoordinate: () => 260,
        height: () => 26,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => 45000 - price, // 1px per price unit
      coordinateToPrice: (y: number) => Number((45000 - y).toFixed(2)),
      priceScale: () => ({ width: () => 72 }),
    } as unknown as ISeriesApi<SeriesType>;

    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientWidth', { value: 900 });
    Object.defineProperty(containerDiv, 'clientHeight', { value: 500 });
    const containerRef = { current: containerDiv };

    const candleTime = 1_700_000_040;
    const highSpreadBuy: SimulatedPosition = {
      id: 'buy-spread',
      symbol: 'BTCUSD',
      side: 'BUY',
      volume: 0.01,
      openPrice: 44984.69,
      currentPrice: 44800,
      openTimeSec: candleTime,
      sl: null,
      tp: null,
      commission: 0,
      unrealizedPnL: -1.85,
      margin: 6,
      digits: 2,
      contractSize: 1,
    };
    const lowSpreadSell: SimulatedPosition = {
      id: 'sell-spread',
      symbol: 'BTCUSD',
      side: 'SELL',
      volume: 0.01,
      openPrice: 44650,
      currentPrice: 44800,
      openTimeSec: candleTime,
      sl: null,
      tp: null,
      commission: 0,
      unrealizedPnL: -1.5,
      margin: 6,
      digits: 2,
      contractSize: 1,
    };

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      candles: [{ time: candleTime, open: 44740, high: 44870, low: 44720, close: 44864 }],
      simPositions: [highSpreadBuy, lowSpreadSell],
      simPendingOrders: [],
      simClosedTrades: [],
      simRevision: 1,
    });

    render(
      <ReplayTradeOverlays
        panelId={PANEL_ID}
        chart={chart}
        series={series}
        containerRef={containerRef}
        chartBackground="#000000"
        dataRevision={1}
      />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    // Horizontal entry line stays at exact fill price (45000 - 44984.69 = ~15px).
    const posRow = screen.getByTestId('replay-overlay-pos-buy-spread');
    expect(posRow.style.top).toBe('15px');

    // BUY arrow clamps to candle high (44870 -> y = 130 -> translate(260 - 6, 130 - 1) = translate(254, 129)), NOT floating at y = 15.
    const buyMarkerGroup = screen.getByTestId('replay-entry-marker-open-buy-spread');
    expect(buyMarkerGroup.querySelector('path')?.getAttribute('d')).toBe('M6 1L10.5 6H7.75V10.5H4.25V6H1.5Z');
    expect(buyMarkerGroup.querySelector('g[transform]')?.getAttribute('transform')).toBe('translate(254, 129)');
    expect(buyMarkerGroup.querySelector('title')?.textContent).toContain('44984.69');

    // SELL arrow clamps to candle low (44720 -> y = 280 -> translate(260 - 6, 280 - 11) = translate(254, 269)), NOT floating at y = 350.
    const sellMarkerGroup = screen.getByTestId('replay-entry-marker-open-sell-spread');
    expect(sellMarkerGroup.querySelector('path')?.getAttribute('d')).toBe('M6 11L1.5 6H4.25V1.5H7.75V6H10.5Z');
    expect(sellMarkerGroup.querySelector('g[transform]')?.getAttribute('transform')).toBe('translate(254, 269)');
    expect(sellMarkerGroup.querySelector('title')?.textContent).toContain('44650.00');
  });

  it('shows live-chart compact single-line hover tooltips on playback trade bar controls without a 2-row cluster popup', () => {
    const chart = {
      timeScale: () => ({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        timeToCoordinate: () => 220,
        height: () => 26,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => 220 + (44403 - price) * 0.2,
      coordinateToPrice: (y: number) => Number((44403 - (y - 220) / 0.2).toFixed(2)),
      priceScale: () => ({ width: () => 72 }),
    } as unknown as ISeriesApi<SeriesType>;

    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientWidth', { value: 900 });
    Object.defineProperty(containerDiv, 'clientHeight', { value: 500 });
    Object.defineProperty(containerDiv, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500 }),
    });
    const containerRef = { current: containerDiv };

    const clusteredBuys: SimulatedPosition[] = Array.from({ length: 5 }, (_, i) => ({
      id: `sim-pos-${i + 1}`,
      symbol: 'BTCUSD',
      side: 'BUY',
      volume: 0.01,
      openPrice: 44400 + i * 0.5,
      currentPrice: 44420,
      openTimeSec: 1_700_000_000,
      sl: null,
      tp: null,
      commission: 0,
      unrealizedPnL: 0.5,
      margin: 6,
      digits: 2,
      contractSize: 1,
    }));

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      simPositions: clusteredBuys,
      simPendingOrders: [],
      simClosedTrades: [],
      simRevision: 1,
    });

    render(
      <ReplayTradeOverlays
        panelId={PANEL_ID}
        chart={chart}
        series={series}
        containerRef={containerRef}
        chartBackground="#000000"
        dataRevision={1}
      />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    const overlay = screen.getByTestId('bar-replay-trade-overlays');
    const bar = overlay.querySelector<HTMLElement>('.rtx-trade-controls--entry.rtx-trade-controls--cluster')!;
    expect(bar).not.toBeNull();
    expect(bar.querySelector('.rtx-trade-primary')?.getAttribute('title')).toBeNull();

    // Hovering the bar container itself does NOT open a 2-row cluster popup.
    fireEvent.mouseEnter(bar);
    expect(bar.querySelector('[role="tooltip"]')).toBeNull();

    // Hovering volume / (x5) chip shows compact single-line tooltip matching live chart.
    const volumeChip = bar.querySelector<HTMLElement>('.rtx-trade-chip--volume')!;
    fireEvent.mouseEnter(volumeChip);
    const volTooltip = bar.querySelector<HTMLElement>('[role="tooltip"]');
    expect(volTooltip).not.toBeNull();
    expect(volTooltip!.textContent).toContain('BUY');
    expect(volTooltip!.textContent).toContain('0.05');
    expect(volTooltip!.textContent).toContain('(x5)');
    expect(volTooltip!.textContent).not.toContain('Zoom price scale to separate');
    expect(volTooltip!.textContent).not.toContain('Click to inspect');

    // Hovering P/L chip shows compact Profit / Loss tooltip.
    const moneyChip = bar.querySelector<HTMLElement>('.rtx-trade-chip--money')!;
    fireEvent.mouseEnter(moneyChip);
    expect(bar.querySelector('[role="tooltip"]')?.textContent).toBe('Profit / Loss: +2.50 USD');

    // Hovering docked TP & SL chips shows live-chart drag hints without native title attributes.
    const dockTp = bar.querySelector<HTMLElement>('.rtx-trade-dock-chip--tp')!;
    const dockSl = bar.querySelector<HTMLElement>('.rtx-trade-dock-chip--sl')!;
    expect(dockTp.getAttribute('title')).toBeNull();
    expect(dockSl.getAttribute('title')).toBeNull();
    fireEvent.mouseEnter(dockTp);
    expect(bar.querySelector('[role="tooltip"]')?.textContent).toBe('Drag to add profit');
    fireEvent.mouseEnter(dockSl);
    expect(bar.querySelector('[role="tooltip"]')?.textContent).toBe('Drag to add stop loss');

    // Hovering Share / Double / Reverse / Close buttons shows exact compact hints.
    const shareBtn = bar.querySelector<HTMLElement>('.rtx-trade-control-btn--share')!;
    const closeBtn = bar.querySelector<HTMLElement>('.rtx-trade-control-btn--close')!;
    expect(shareBtn.getAttribute('title')).toBeNull();
    expect(closeBtn.getAttribute('title')).toBeNull();
    fireEvent.mouseEnter(shareBtn);
    expect(bar.querySelector('[role="tooltip"]')?.textContent).toBe('Copy trade URL');
    fireEvent.mouseEnter(closeBtn);
    expect(bar.querySelector('[role="tooltip"]')?.textContent).toBe('Close position');

    // Leaving hides the tooltip.
    fireEvent.mouseLeave(bar);
    expect(bar.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('keeps different lot sizes on separate lines across playback positions, SL/TP levels, and pending orders while grouping identical lots', () => {
    const pxPerPrice = 0.2;
    const chart = {
      timeScale: () => ({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        timeToCoordinate: () => 220,
        height: () => 26,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => 120 + (47300 - price) * pxPerPrice,
      coordinateToPrice: (y: number) => Number((47300 - (y - 120) / pxPerPrice).toFixed(2)),
      priceScale: () => ({ width: () => 72 }),
    } as unknown as ISeriesApi<SeriesType>;

    const containerDiv = document.createElement('div');
    Object.defineProperty(containerDiv, 'clientWidth', { value: 900 });
    Object.defineProperty(containerDiv, 'clientHeight', { value: 500 });
    Object.defineProperty(containerDiv, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 900, height: 500, right: 900, bottom: 500 }),
    });
    const containerRef = { current: containerDiv };

    const simPositions: SimulatedPosition[] = [
      {
        id: 'pos-small-1',
        symbol: 'BTCUSD',
        side: 'BUY',
        volume: 0.01,
        openPrice: 47224.52,
        currentPrice: 47244,
        openTimeSec: 1_700_000_000,
        sl: 47000,
        tp: 47500,
        commission: 0,
        unrealizedPnL: 0.22,
        margin: 6,
        digits: 2,
        contractSize: 1,
      },
      {
        id: 'pos-small-2',
        symbol: 'BTCUSD',
        side: 'BUY',
        volume: 0.01,
        openPrice: 47222.0,
        currentPrice: 47244,
        openTimeSec: 1_700_000_004,
        sl: 47000,
        tp: 47500,
        commission: 0,
        unrealizedPnL: 0.24,
        margin: 6,
        digits: 2,
        contractSize: 1,
      },
      {
        id: 'pos-large-1',
        symbol: 'BTCUSD',
        side: 'BUY',
        volume: 30,
        openPrice: 47200.39,
        currentPrice: 47244,
        openTimeSec: 1_700_000_012,
        sl: 47000,
        tp: 47500,
        commission: 0,
        unrealizedPnL: 1379.1,
        margin: 14169,
        digits: 2,
        contractSize: 1,
      },
    ];

    const simPendingOrders: SimulatedPendingOrder[] = [
      {
        id: 'ord-small-1',
        symbol: 'BTCUSD',
        type: 'BUY_LIMIT',
        side: 'BUY',
        volume: 0.01,
        price: 46500,
        sl: 46300,
        tp: 46700,
        createdTimeSec: 1_700_000_000,
        digits: 2,
      },
      {
        id: 'ord-small-2',
        symbol: 'BTCUSD',
        type: 'BUY_LIMIT',
        side: 'BUY',
        volume: 0.01,
        price: 46502,
        sl: 46300,
        tp: 46700,
        createdTimeSec: 1_700_000_002,
        digits: 2,
      },
      {
        id: 'ord-large-1',
        symbol: 'BTCUSD',
        type: 'BUY_LIMIT',
        side: 'BUY',
        volume: 5,
        price: 46503,
        sl: 46300,
        tp: 46700,
        createdTimeSec: 1_700_000_005,
        digits: 2,
      },
    ];

    const simModifyPosition = vi.fn(() => ({ ok: true as const, data: simPositions[0] }));

    useReplayStore.setState({
      activePanelId: PANEL_ID,
      status: 'playing',
      simPositions,
      simPendingOrders,
      simClosedTrades: [],
      simRevision: 1,
      simModifyPosition,
    });

    render(
      <ReplayTradeOverlays
        panelId={PANEL_ID}
        chart={chart}
        series={series}
        containerRef={containerRef}
        chartBackground="#000000"
        dataRevision={1}
      />,
    );

    act(() => {
      vi.runOnlyPendingTimers();
    });

    const overlay = screen.getByTestId('bar-replay-trade-overlays');

    // Positions: BUY 0.01 (x2) cluster + standalone BUY 30 -> 2 separate entry bars that vertically separate.
    const posSmallCluster = screen.getByTestId('replay-overlay-pos-cluster-pos-small-1');
    const posLargeSingle = screen.getByTestId('replay-overlay-pos-pos-large-1');
    expect(posSmallCluster.dataset.clusterCount).toBe('2');
    expect(posSmallCluster.textContent).toContain('0.02');
    expect(posSmallCluster.textContent).toContain('(x2)');
    expect(posLargeSingle.textContent).toContain('30');
    expect(posLargeSingle.textContent).not.toContain('(x');

    const smallEntryOffset = Number(posSmallCluster.querySelector<HTMLElement>('.rtx-trade-controls--entry')?.dataset.priceAnchorOffsetY);
    const largeEntryOffset = Number(posLargeSingle.querySelector<HTMLElement>('.rtx-trade-controls--entry')?.dataset.priceAnchorOffsetY);
    expect(smallEntryOffset).toBeLessThan(largeEntryOffset);

    // SL and TP: separate bars for 0.01 (x2) vs 30 (singleton).
    const slBars = overlay.querySelectorAll('.rtx-trade-controls--sl');
    const tpBars = overlay.querySelectorAll('.rtx-trade-controls--tp');
    expect(slBars).toHaveLength(2);
    expect(tpBars).toHaveLength(2);

    // Dragging the 0.01 SL cluster only modifies the two 0.01 positions, never pos-large-1.
    const slClusterHandle = screen.getByTestId('replay-overlay-sl-handle-cluster-pos-small-1');
    fireEvent.pointerDown(slClusterHandle, { clientY: 180 });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientY: 210 }));
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { clientY: 210 }));
    });
    expect(simModifyPosition).toHaveBeenCalledTimes(2);
    const modifiedIds = simModifyPosition.mock.calls.map((call) => (call[0] as { positionId: string }).positionId).sort();
    expect(modifiedIds).toEqual(['pos-small-1', 'pos-small-2']);

    // Pending orders: BUY LIMIT 0.01 (x2) cluster + standalone BUY LIMIT 5 -> 2 separate pending bars.
    const pendingCluster = screen.getByTestId('replay-overlay-order-cluster-ord-small-2');
    const pendingSingle = screen.getByTestId('replay-overlay-order-ord-large-1');
    expect(pendingCluster.textContent).toContain('0.02');
    expect(pendingCluster.textContent).toContain('(x2)');
    expect(pendingSingle.textContent).toContain('5');
    expect(pendingSingle.textContent).not.toContain('(x');
  });
});
