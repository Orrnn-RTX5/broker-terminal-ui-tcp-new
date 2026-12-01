// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopToolbar } from './TopToolbar';
import { useAppStore } from '../../store/useAppStore';
import { defaultChartProperties, useChartSettingsStore } from '../../store/useChartSettingsStore';
import { useTradingChartTradeRuntime } from '../../features/trading-chart/runtime/useTradingChartTradeRuntime';
import {
  activateActiveChartSource,
  clearActiveChartSources,
  registerActiveChartSource,
} from '../../services/activeChartSource';
import type { Candle } from '../../types/chart';

vi.mock('../../services/drawingManager', () => ({
  drawingManager: {
    setMagnetMode: vi.fn(),
    setSnapToIndicators: vi.fn(),
    selectAll: vi.fn(),
    setChart: vi.fn(),
    renderContext: vi.fn(),
  },
}));

const SYMBOL = 'XAUUSD';
const BASE_TIME = 1_764_570_000;
const CANDLES: Candle[] = [
  { time: BASE_TIME, open: 2645, high: 2649, low: 2644, close: 2648 },
  { time: BASE_TIME + 60, open: 2648, high: 2652, low: 2647, close: 2651 },
  { time: BASE_TIME + 120, open: 2651, high: 2655, low: 2650, close: 2654 },
  { time: BASE_TIME + 180, open: 2654, high: 2658, low: 2652, close: 2656 },
];

const ref = <T,>(current: T) => ({ current });

describe('TopToolbar Chart Settings -> Trade History end-to-end with real chart overlay runtime', () => {
  const originalChartSettings = useChartSettingsStore.getState();
  const originalAppState = useAppStore.getState();
  let rafQueue: FrameRequestCallback[] = [];

  const flushRaf = () => {
    act(() => {
      let guard = 0;
      while (rafQueue.length > 0 && guard++ < 50) {
        rafQueue.shift()!(16);
      }
    });
  };

  beforeEach(() => {
    rafQueue = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    clearActiveChartSources();
    useChartSettingsStore.setState({
      globalProperties: {
        ...defaultChartProperties,
        showTradeLevels: true,
        showTradeHistory: true,
        showTradeHistoryArrows: true,
      },
      symbolProperties: {},
    });
    useAppStore.setState({
      positions: [{
        id: 1001,
        ticket: 1001,
        symbol: SYMBOL,
        side: 'BUY',
        volume: 0.1,
        quantity: 0.1,
        openTime: new Date((BASE_TIME + 120) * 1000).toISOString(),
        openPrice: 2652,
        price_open: 2652,
        currentPrice: 2656,
        sl: 0,
        tp: 0,
      }] as never,
      orders: [] as never,
      trades: [{
        id: 2001,
        positionId: 2001,
        symbol: SYMBOL,
        type: 'closed',
        status: 'closed',
        side: 'BUY',
        volume: 0.1,
        openPrice: 2648,
        closePrice: 2651,
        openTime: new Date(BASE_TIME * 1000).toISOString(),
        closeTime: new Date((BASE_TIME + 60) * 1000).toISOString(),
        profit: 30,
        historySource: 'deal',
      }] as never,
    });
  });

  afterEach(() => {
    cleanup();
    clearActiveChartSources();
    useChartSettingsStore.setState({
      globalProperties: originalChartSettings.globalProperties,
      symbolProperties: originalChartSettings.symbolProperties,
    });
    useAppStore.setState({
      positions: originalAppState.positions,
      orders: originalAppState.orders,
      trades: originalAppState.trades,
    });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('toggles Entry / close line, Entry / close arrows, and Reset live on rendered chart DOM nodes', () => {
    const wrapper = document.createElement('div');
    const container = document.createElement('div');
    const overlay = document.createElement('div');
    wrapper.append(container, overlay);
    document.body.appendChild(wrapper);
    vi.spyOn(container, 'offsetWidth', 'get').mockReturnValue(800);
    vi.spyOn(container, 'offsetHeight', 'get').mockReturnValue(400);

    registerActiveChartSource({
      id: 'trading-chart:main',
      getContainer: () => container,
      getSymbol: () => SYMBOL,
      getTimeframe: () => 'M1',
    });
    activateActiveChartSource('trading-chart:main');

    const chart = {
      timeScale: () => ({
        height: () => 24,
        getVisibleLogicalRange: () => ({ from: 0, to: 3 }),
        timeToCoordinate: (time: number) => 80 + ((time - BASE_TIME) / 60) * 120,
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        options: () => ({ barSpacing: 10 }),
      }),
    };
    const series = {
      priceScale: () => ({ width: () => 64 }),
      priceToCoordinate: (price: number) => 360 - (price - 2640) * 12,
      coordinateToPrice: (y: number) => 2640 + (360 - y) / 12,
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    };

    const runtimeHook = renderHook(() => useTradingChartTradeRuntime({
      activeChartSourceId: 'trading-chart:main',
      activeToolRef: ref(null),
      activeTradeSnapshotsRef: ref(new Map()),
      applyLivePriceHorizontalGeometry: vi.fn(),
      brokerAccountSessionScope: 'yoforex:200034',
      brokerTimeOffsetSec: 0,
      candlesLoadedRev: 1,
      candlesRef: ref(CANDLES),
      chartRef: ref(chart as never),
      chartSettingsRef: ref({ ...defaultChartProperties, showBidPriceLine: false }),
      chartThemeRef: ref({ background: '#000000', candleUp: '#089981', candleDown: '#F23645', axisText: '#cbd5e1' } as never),
      containerRef: ref(container),
      currentCandleRef: ref(CANDLES[CANDLES.length - 1]),
      drawingRuntimeContextRef: ref({ contextId: 'trading-chart:main', symbol: SYMBOL, timeframe: 'M1' }),
      getDrawingSeriesData: () => CANDLES,
      hideLivePriceOverlay: vi.fn(),
      isActive: true,
      isActiveRef: ref(true),
      isChartInteractionActiveRef: ref(false),
      isChartSurfaceLight: () => false,
      isDisposedRef: ref(false),
      isLivePriceSafeForCandles: () => true,
      lastRenderedCandlesRef: ref(CANDLES),
      livePriceBadgeRef: ref(null),
      livePriceLineRef: ref(null),
      livePriceOverlayColorsRef: ref({ lineColor: '#fff', badgeBackground: '#000', badgeTextColor: '#fff' }),
      livePriceRef: ref(2656),
      overlayRef: ref(overlay),
      postInteractionCallbacksRef: ref({
        consumeHistory: vi.fn(),
        prepareLiveModel: vi.fn(),
        paintModel: vi.fn(() => false),
        paintLive: vi.fn(),
        paintSeparators: vi.fn(),
        layoutOverlay: vi.fn(),
      }),
      postInteractionCoordinatorRef: ref(null),
      prevSymbolRef: ref(SYMBOL),
      prevTimeframeRef: ref('M1'),
      repaintTradeOverlayGeometryRef: ref(() => undefined),
      resolvedPriceDigits: 2,
      resolvedPriceDigitsRef: ref(2),
      seriesRef: ref(series as never),
      symbol: SYMBOL,
      timeframe: 'M1',
      tr: <T,>(source: T) => source,
      tradeAllowed: true,
      tradeLevelCrossRefreshPendingRef: ref(new Set()),
      visibleRuntime: { overlay: true } as never,
    }));
    flushRaf();

    render(
      <TopToolbar
        chartType="candlestick"
        timeframe="M1"
        symbol={SYMBOL}
        onChartTypeChange={vi.fn()}
        onTimeframeChange={vi.fn()}
        onRefreshConnection={vi.fn()}
        feedStatus={{ symbols: [SYMBOL], loading: false, settled: true, current: true, error: null }}
      />,
    );

    const visibleCount = (selector: string) => Array.from(wrapper.querySelectorAll<HTMLElement>(selector))
      .filter((el) => el.style.display !== 'none').length;

    // Initial state (both On): dotted history line + closed open/close arrows + active entry arrow all placed & visible.
    expect(visibleCount('.rtx-trade-history-line')).toBe(1);
    expect(visibleCount('.rtx-trade-marker--history')).toBe(2);
    expect(visibleCount('.rtx-trade-marker--active')).toBe(1);
    expect(wrapper.querySelectorAll('.rtx-trade-controls--entry')).toHaveLength(1);

    // Open Chart Settings -> Trade History popover.
    fireEvent.click(screen.getByRole('button', { name: 'Trade History Overlays' }));
    const lineSwitch = screen.getByRole('switch', { name: 'Entry / close line' });
    const arrowsSwitch = screen.getByRole('switch', { name: 'Entry / close arrows' });
    const resetButton = screen.getByRole('button', { name: 'Reset to Defaults' });

    expect(lineSwitch).toBeChecked();
    expect(arrowsSwitch).toBeChecked();
    expect(resetButton).toBeDisabled();

    // 1. Toggle Entry / close line OFF -> dotted line removed, arrows stay visible.
    fireEvent.click(lineSwitch);
    flushRaf();
    expect(lineSwitch).not.toBeChecked();
    expect(resetButton).toBeEnabled();
    expect(wrapper.querySelectorAll('.rtx-trade-history-line')).toHaveLength(0);
    expect(visibleCount('.rtx-trade-marker--history')).toBe(2);
    expect(visibleCount('.rtx-trade-marker--active')).toBe(1);

    // 2. Toggle Entry / close arrows OFF -> all entry/close arrows removed, active position control bar stays.
    fireEvent.click(arrowsSwitch);
    flushRaf();
    expect(arrowsSwitch).not.toBeChecked();
    expect(wrapper.querySelectorAll('.rtx-trade-history-line')).toHaveLength(0);
    expect(wrapper.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(0);
    expect(wrapper.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(0);
    expect(wrapper.querySelectorAll('.rtx-trade-controls--entry')).toHaveLength(1);

    // 3. Toggle Entry / close line back ON (arrows still OFF) -> dotted line placed & visible without arrows.
    fireEvent.click(lineSwitch);
    flushRaf();
    expect(lineSwitch).toBeChecked();
    expect(arrowsSwitch).not.toBeChecked();
    expect(visibleCount('.rtx-trade-history-line')).toBe(1);
    expect(wrapper.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(0);
    expect(wrapper.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(0);

    // 4. Click Reset -> both restored On, Reset disabled, all lines & arrows placed & visible again.
    act(() => { fireEvent.click(resetButton); });
    flushRaf();
    expect(lineSwitch).toBeChecked();
    expect(arrowsSwitch).toBeChecked();
    expect(resetButton).toBeDisabled();
    expect(visibleCount('.rtx-trade-history-line')).toBe(1);
    expect(visibleCount('.rtx-trade-marker--history')).toBe(2);
    expect(visibleCount('.rtx-trade-marker--active')).toBe(1);

    runtimeHook.unmount();
  });
});
