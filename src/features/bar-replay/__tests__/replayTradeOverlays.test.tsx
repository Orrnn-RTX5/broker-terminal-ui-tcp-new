import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { TRADE_LEVEL_BADGE_LEFT_INSET_PX } from '../../trading-chart/presentation/tradeOverlayPresentation';
import { __setBarReplayFlagOverridesForTests } from '../flags';
import { useReplayStore } from '../useReplayStore';
import { ReplayTradeOverlays } from '../components/ReplayTradeOverlays';
import type { SimulatedPendingOrder, SimulatedPosition } from '../types';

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
});
