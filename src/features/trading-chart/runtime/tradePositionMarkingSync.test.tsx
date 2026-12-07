// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTradeOverlayCloseSnapshots, normalizePositions } from '../../../app/trading/positionRuntime';
import { SymbolCandleBuilder, type Timeframe as AggTimeframe } from '../../../services/candleAggregationService';
import {
  clearTradeOverlayOptimisticClosedSnapshots,
  TRADE_OVERLAY_CLOSE_STATE_EVENT,
} from '../../../services/tradeOverlayHistory';
import { useAppStore } from '../../../store/useAppStore';
import { defaultChartProperties, useChartSettingsStore } from '../../../store/useChartSettingsStore';
import type { Candle, Timeframe } from '../../../types/chart';
import { useTradingChartTradeRuntime } from './useTradingChartTradeRuntime';

vi.mock('./useTradingChartTradeLevelDrag', () => ({ useTradingChartTradeLevelDrag: vi.fn() }));
vi.mock('../../../services/drawingManager', () => ({ drawingManager: {} }));

const SYMBOL = 'ETHUSD';
const ref = <T,>(current: T) => ({ current });

const makeCandle = (time: number, basePrice = 1644): Candle => ({
  time,
  open: basePrice,
  high: basePrice + 3,
  low: basePrice - 2,
  close: basePrice + 1,
});

const mountRealTradeOverlayRuntime = ({
  candles,
  currentCandle,
  timeframe = 'M1',
}: {
  candles: Candle[];
  currentCandle: Candle | null;
  timeframe?: Timeframe;
}) => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);

  const wrapper = document.createElement('div');
  const container = document.createElement('div');
  const overlay = document.createElement('div');
  wrapper.append(container, overlay);
  document.body.append(wrapper);
  vi.spyOn(container, 'offsetWidth', 'get').mockReturnValue(1000);
  vi.spyOn(container, 'offsetHeight', 'get').mockReturnValue(480);

  const candlesRef = ref<Candle[]>([...candles]);
  const currentCandleRef = ref<Candle | null>(currentCandle);
  const lastRenderedCandlesRef = ref<Candle[]>([...candles]);
  const activeTradeSnapshotsRef = ref(new Map());
  const prevTimeframeRef = ref<Timeframe>(timeframe);
  const repaintRef = ref(() => undefined);
  let rangeListener: (() => void) | null = null;

  // Lightweight Charts' timeToCoordinate returns null for any timestamp not present in the loaded series.
  const chart = {
    timeScale: () => ({
      height: () => 24,
      getVisibleLogicalRange: () => ({ from: 0, to: Math.max(1, candlesRef.current.length) }),
      timeToCoordinate: (time: number) => {
        const all = currentCandleRef.current
          && candlesRef.current[candlesRef.current.length - 1]?.time !== currentCandleRef.current.time
          ? [...candlesRef.current, currentCandleRef.current]
          : candlesRef.current;
        const idx = all.findIndex((c) => c.time === time);
        if (idx < 0) return null;
        const viewportStartIdx = Math.max(0, all.length - 60);
        return 40 + (idx - viewportStartIdx) * 12;
      },
      subscribeVisibleLogicalRangeChange: vi.fn((cb: () => void) => { rangeListener = cb; }),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
      options: () => ({ barSpacing: 12 }),
    }),
  };

  const series = {
    priceScale: () => ({ width: () => 64 }),
    priceToCoordinate: (price: number) => 420 - (price - 1630) * 10,
    coordinateToPrice: (y: number) => 1630 + (420 - y) / 10,
    priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
  };

  const hook = renderHook(
    ({ rev, tf }: { rev: number; tf: Timeframe }) => {
      prevTimeframeRef.current = tf;
      useTradingChartTradeRuntime({
        activeChartSourceId: 'chart:ethusd',
        activeToolRef: ref(null),
        activeTradeSnapshotsRef,
        applyLivePriceHorizontalGeometry: vi.fn(),
        brokerAccountSessionScope: 'orrnn:200187',
        brokerTimeOffsetSec: 0,
        candlesLoadedRev: rev,
        candlesRef,
        chartRef: ref(chart as never),
        chartSettingsRef: ref({ ...defaultChartProperties, showBidPriceLine: false }),
        chartThemeRef: ref({ background: '#0e0e12', candleUp: '#2962ff', candleDown: '#f23645', axisText: '#cbd5e1' } as never),
        containerRef: ref(container),
        currentCandleRef,
        drawingRuntimeContextRef: ref({ contextId: 'chart:ethusd', symbol: SYMBOL, timeframe: tf }),
        getDrawingSeriesData: () => candlesRef.current,
        hideLivePriceOverlay: vi.fn(),
        isActive: true,
        isActiveRef: ref(true),
        isChartInteractionActiveRef: ref(false),
        isChartSurfaceLight: () => false,
        isDisposedRef: ref(false),
        isLivePriceSafeForCandles: () => true,
        lastRenderedCandlesRef,
        livePriceBadgeRef: ref(null),
        livePriceLineRef: ref(null),
        livePriceOverlayColorsRef: ref({ lineColor: '#fff', badgeBackground: '#000', badgeTextColor: '#fff' }),
        livePriceRef: ref(1641.02),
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
        prevTimeframeRef,
        repaintTradeOverlayGeometryRef: repaintRef,
        resolvedPriceDigits: 2,
        resolvedPriceDigitsRef: ref(2),
        seriesRef: ref(series as never),
        symbol: SYMBOL,
        timeframe: tf,
        tr: <T,>(source: T) => source,
        tradeAllowed: true,
        tradeLevelCrossRefreshPendingRef: ref(new Set()),
        visibleRuntime: { candle: true, interval: true, overlay: true, subscriptions: true },
      });
    },
    { initialProps: { rev: 1, tf: timeframe } },
  );

  const flush = () => {
    act(() => {
      let guard = 0;
      while (frames.length > 0 && guard++ < 50) {
        frames.shift()!(16);
      }
    });
  };

  flush();

  return {
    wrapper,
    overlay,
    candlesRef,
    currentCandleRef,
    lastRenderedCandlesRef,
    activeTradeSnapshotsRef,
    hook,
    flush,
    triggerRangeChange: () => {
      act(() => { rangeListener?.(); });
      flush();
    },
    repaint: () => act(() => repaintRef.current()),
    getActiveMarkers: () => Array.from(wrapper.querySelectorAll<HTMLElement>('.rtx-trade-marker--active')),
    getEntryLines: () => Array.from(wrapper.querySelectorAll<HTMLElement>('.rtx-trade-level-line')),
  };
};

describe('trade execution and position-marking synchronization across the chart runtime', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    clearTradeOverlayOptimisticClosedSnapshots();
    useAppStore.getState().reset();
    useChartSettingsStore.setState({
      globalProperties: { ...defaultChartProperties },
      symbolProperties: {},
    });
  });

  afterEach(() => {
    cleanup();
    clearTradeOverlayOptimisticClosedSnapshots();
    useAppStore.getState().reset();
    useChartSettingsStore.setState({
      globalProperties: { ...defaultChartProperties },
      symbolProperties: {},
    });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('never stamps an off-window historical position arrow onto the live candle, then displays it on the exact candle once loaded', () => {
    // Exact screenshot scenario: ETHUSD M1 candles on Nov 30 (14:35..17:36 UTC),
    // while active SELL #26018427 was opened 2 days earlier on Nov 28 07:25:26 UTC at 1650.76.
    const nov30Start = Math.floor(Date.UTC(2026, 10, 30, 14, 35, 0) / 1000);
    const nov30Candles = Array.from({ length: 10 }, (_, idx) => makeCandle(nov30Start + idx * 60, 1643));
    const liveCandle = nov30Candles[nov30Candles.length - 1];
    const openTimeSec = Math.floor(Date.UTC(2026, 10, 28, 7, 25, 26) / 1000);
    const expectedOpenBar = Math.floor(Date.UTC(2026, 10, 28, 7, 25, 0) / 1000);

    const [position] = normalizePositions([{
      position_ticket: 26018427,
      symbol: SYMBOL,
      side: 'sell',
      volume: 0.01,
      price_open: 1650.76,
      price_current: 1643.02,
      profit: 0.08,
      time_create: openTimeSec,
    }]);
    useAppStore.getState().setPositions([position]);

    const rt = mountRealTradeOverlayRuntime({ candles: nov30Candles, currentCandle: liveCandle, timeframe: 'M1' });

    // Entry horizontal line renders at 1650.76, while active snapshot keeps its true Nov 28 bar (NOT liveCandle.time).
    expect(rt.getEntryLines().length).toBeGreaterThan(0);
    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018427')?.entryTime).toBe(expectedOpenBar);
    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018427')?.entryPrice).toBe(1650.76);

    // The active execution arrow MUST stay hidden because Nov 28 is outside the loaded M1 candles!
    const markersOffWindow = rt.getActiveMarkers();
    expect(markersOffWindow).toHaveLength(1);
    expect(markersOffWindow[0].style.display).toBe('none');

    // Now simulate scrolling back / loading older M1 candles containing Nov 28 07:25:00 UTC.
    const prepended = [
      makeCandle(expectedOpenBar - 60, 1650),
      makeCandle(expectedOpenBar, 1650.5),
      makeCandle(expectedOpenBar + 60, 1649),
      ...nov30Candles,
    ];
    rt.candlesRef.current = prepended;
    rt.lastRenderedCandlesRef.current = prepended;
    act(() => { rt.hook.rerender({ rev: 2, tf: 'M1' }); });
    rt.flush();

    // Index 1 in `prepended` => x = 40 + 1 * 12 = 52px; price 1650.76 (inside [1648.5, 1653.5]) => y = 212.4px + 1px offset.
    const markersInWindow = rt.getActiveMarkers();
    expect(markersInWindow).toHaveLength(1);
    expect(markersInWindow[0].style.display).toBe('block');
    expect(markersInWindow[0].style.left).toBe('52px');
    expect(markersInWindow[0].style.top).toBe('213.4px');
    expect(markersInWindow[0].style.transform).toBe('translate(-50%, -100%)');
  });

  it('places vertical filled arrows right on the traded candle, clamped to candle [low, high] so wide spreads never float in empty space', () => {
    const t0 = Math.floor(Date.UTC(2026, 11, 7, 11, 6, 0) / 1000);
    const t1 = t0 + 60;
    const prevCandle: Candle = { time: t0, open: 1645, high: 1646, low: 1642, close: 1643 };
    const liveCandle: Candle = { time: t1, open: 1642.5, high: 1642.8, low: 1642.4, close: 1642.5 };

    // Two BUYs above candle high (wide Ask spread: 1644.1 & 1643.9 > 1642.8), one SELL below candle low (1642.3 < 1642.4),
    // plus a closed SELL exiting inside the candle at 1642.6.
    const positions = normalizePositions([
      { position_ticket: 39128236, symbol: SYMBOL, side: 'buy', volume: 0.01, price_open: 1644.1, time_create: t1 + 16 },
      { position_ticket: 39128234, symbol: SYMBOL, side: 'buy', volume: 0.01, price_open: 1643.9, time_create: t1 + 12 },
      { position_ticket: 39128232, symbol: SYMBOL, side: 'sell', volume: 0.01, price_open: 1642.3, time_create: t1 + 10 },
    ]);
    useAppStore.setState({
      positions,
      trades: [{
        id: 39128200,
        positionId: 39128200,
        symbol: SYMBOL,
        type: 'closed',
        status: 'closed',
        side: 'SELL',
        volume: 0.01,
        openPrice: 1645.2,
        closePrice: 1642.6,
        openTime: t0 + 5,
        closeTime: t1 + 20,
        profit: 0.26,
        historySource: 'deal',
      }] as never,
    });

    const rt = mountRealTradeOverlayRuntime({ candles: [prevCandle, liveCandle], currentCandle: liveCandle, timeframe: 'M1' });

    // Index 1 (t1) => x = 40 + 1 * 12 = 52px.
    // Both wide-spread BUYs clamp to candle high 1642.8 => y = 292px (top = 292 - 1 = 291px, tip at 292px) and cluster cleanly into 1 blue ↑.
    // SELL below candle low clamps to candle low 1642.4 => y = 296px (top = 296 + 1 = 297px, tip at 296px, red ↓).
    const activeMarkers = rt.getActiveMarkers();
    expect(activeMarkers).toHaveLength(2);
    const buyArrow = activeMarkers.find((el) => el.querySelector('path')?.getAttribute('fill') === '#2962ff')!;
    const sellArrow = activeMarkers.find((el) => el.querySelector('path')?.getAttribute('fill') === '#f23645')!;
    expect(buyArrow.querySelector('path')?.getAttribute('d')).toBe('M6 1L10.5 6H7.75V10.5H4.25V6H1.5Z');
    expect(sellArrow.querySelector('path')?.getAttribute('d')).toBe('M6 11L1.5 6H4.25V1.5H7.75V6H10.5Z');
    expect(buyArrow.dataset.clusterCount).toBe('2');
    expect(buyArrow.style.left).toBe('52px');
    expect(buyArrow.style.top).toBe('291px');
    expect(buyArrow.style.transform).toMatch(/^translate\(-50%(?:,\s*0(?:px)?)?\)$/);
    expect(sellArrow.style.left).toBe('52px');
    expect(sellArrow.style.top).toBe('297px');
    expect(sellArrow.style.transform).toBe('translate(-50%, -100%)');

    // Closed SELL's closing BUY ↑ sits inside [1642.4, 1642.8] at exact 1642.6 => y = 294px (top = 293px).
    const closeHistoryArrow = rt.wrapper.querySelector<HTMLElement>('.rtx-trade-marker--history.rtx-trade-marker--close')!;
    expect(closeHistoryArrow).not.toBeNull();
    expect(closeHistoryArrow.querySelector('path')?.getAttribute('d')).toBe('M6 1L10.5 6H7.75V10.5H4.25V6H1.5Z');
    expect(closeHistoryArrow.querySelector('path')?.getAttribute('fill')).toBe('#2962ff');
    expect(closeHistoryArrow.style.left).toBe('52px');
    expect(closeHistoryArrow.style.top).toBe('293px');
    expect(closeHistoryArrow.style.transform).toMatch(/^translate\(-50%(?:,\s*0(?:px)?)?\)$/);
  });

  it('replaces provisional click-time entry timestamp and quote with authoritative broker fill price and timestamp', () => {
    const t1705 = Math.floor(Date.UTC(2026, 10, 30, 17, 5, 0) / 1000);
    const t1706 = t1705 + 60;
    const t1707 = t1705 + 120;
    const candles = [makeCandle(t1705, 1648), makeCandle(t1706, 1650), makeCandle(t1707, 1651)];

    // Step 1: Immediate Binary TCP fill (no broker open timestamp yet; browser clock is at 17:07:05Z, click quote 1650.50).
    const [immediateFill] = normalizePositions([{
      position_ticket: 26018428,
      ticket: 999001, // order ticket differs from position_ticket
      symbol: SYMBOL,
      side: 'sell',
      volume: 0.01,
      price_open: 0,
      chartEntryPrice: 1650.5,
      chartEntryTime: '2026-11-30T17:07:05.000Z',
    }]);
    expect(immediateFill.id).toBe(26018428);
    useAppStore.getState().setPositions([immediateFill]);

    const rt = mountRealTradeOverlayRuntime({ candles, currentCandle: candles[2], timeframe: 'M1' });

    // Provisional marker starts at 17:07:00 (idx 2 -> x = 64px) and 1650.50.
    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018428')).toMatchObject({
      entryPrice: 1650.5,
      entryTime: t1707,
    });
    expect(rt.getActiveMarkers()[0].style.left).toBe('64px');

    // Step 2: Authoritative broker WS position_opened arrives with real execution timestamp 17:06:58Z & fill price 1650.90.
    const [authoritativeRow] = normalizePositions([{
      position_ticket: 26018428,
      symbol: SYMBOL,
      side: 'sell',
      volume: 0.01,
      price_open: 1650.9,
      price_current: 1649.1,
      profit: 0.02,
      time_create: '2026-11-30T17:06:58.000Z',
    }]);
    act(() => {
      useAppStore.getState().setPositions([authoritativeRow]);
    });
    rt.flush();

    // Chart overlay MUST synchronize to authoritative candle 17:06:00 (idx 1 -> x = 52px) & price 1650.90!
    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018428')).toMatchObject({
      entryPrice: 1650.9,
      entryTime: t1706,
    });
    expect(rt.getActiveMarkers()[0].style.display).toBe('block');
    expect(rt.getActiveMarkers()[0].style.left).toBe('52px');

    // Close snapshot also carries authoritative broker price/time, never reverting to click metadata.
    const [stored] = useAppStore.getState().positions;
    const [closeSnapshot] = buildTradeOverlayCloseSnapshots([stored]);
    expect(closeSnapshot.entryPrice).toBe(1650.9);
    expect(closeSnapshot.entryTime).toBe('2026-11-30T17:06:58.000Z');
  });

  it('moves a rollover-edge fill onto the exact new candle once that bar opens', () => {
    const t1705 = Math.floor(Date.UTC(2026, 10, 30, 17, 5, 0) / 1000);
    const t1706 = t1705 + 60;
    const t1707 = t1705 + 120;
    const initialCandles = [makeCandle(t1705, 1648), makeCandle(t1706, 1650)];

    // Trade executed at 17:07:02Z right before the 17:07:00Z bar opens on the chart.
    const [fill] = normalizePositions([{
      position_ticket: 26018429,
      symbol: SYMBOL,
      side: 'buy',
      volume: 0.02,
      price_open: 1650.25,
      time_create: t1707 + 2,
    }]);
    useAppStore.getState().setPositions([fill]);

    const rt = mountRealTradeOverlayRuntime({ candles: initialCandles, currentCandle: initialCandles[1], timeframe: 'M1' });
    // Temporarily aligns to latest candle t1706 (idx 1 -> x = 52px) without permanently locking it.
    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018429')?.entryTime).toBe(t1706);
    expect(rt.getActiveMarkers()[0].style.left).toBe('52px');

    // 200ms later, the 17:07:00Z live candle opens and the chart range updates.
    const nextBar = makeCandle(t1707, 1650.25);
    rt.candlesRef.current = [...initialCandles, nextBar];
    rt.lastRenderedCandlesRef.current = [...initialCandles, nextBar];
    rt.currentCandleRef.current = nextBar;
    rt.triggerRangeChange();

    // Marker immediately snaps to exact candle t1707 (idx 2 -> x = 64px).
    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018429')?.entryTime).toBe(t1707);
    expect(rt.getActiveMarkers()[0].style.display).toBe('block');
    expect(rt.getActiveMarkers()[0].style.left).toBe('64px');
  });

  it('does not pin an earlier open position onto a single startup live candle before historical candles arrive', () => {
    const t1710 = Math.floor(Date.UTC(2026, 10, 30, 17, 10, 0) / 1000);
    const t1736 = Math.floor(Date.UTC(2026, 10, 30, 17, 36, 0) / 1000);
    const liveOnly = makeCandle(t1736, 1641);

    const [position] = normalizePositions([{
      position_ticket: 26018430,
      symbol: SYMBOL,
      side: 'buy',
      volume: 0.05,
      price_open: 1645.1,
      time_create: t1710 + 18,
    }]);
    useAppStore.getState().setPositions([position]);

    const rt = mountRealTradeOverlayRuntime({ candles: [liveOnly], currentCandle: liveOnly, timeframe: 'M1' });

    // Before history arrives, the marker must NOT be stamped onto t1736!
    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018430')?.entryTime).toBe(t1710);
    expect(rt.getActiveMarkers()[0].style.display).toBe('none');

    // History finishes loading (t1709 .. t1736): arrow immediately appears on exact t1710 candle (idx 1 -> x = 52px).
    const fullHistory = [makeCandle(t1710 - 60, 1644), makeCandle(t1710, 1645), liveOnly];
    rt.candlesRef.current = fullHistory;
    rt.lastRenderedCandlesRef.current = fullHistory;
    act(() => { rt.hook.rerender({ rev: 2, tf: 'M1' }); });
    rt.flush();

    expect(rt.getActiveMarkers()[0].style.display).toBe('block');
    expect(rt.getActiveMarkers()[0].style.left).toBe('52px');
  });

  it('synchronizes the same position cleanly when switching from off-window M1 to in-window H4', () => {
    const openTimeSec = Math.floor(Date.UTC(2026, 10, 28, 7, 25, 26) / 1000);
    const h4BarForOpen = Math.floor(Date.UTC(2026, 10, 28, 4, 0, 0) / 1000);
    const nov30M1Start = Math.floor(Date.UTC(2026, 10, 30, 16, 0, 0) / 1000);
    const m1Candles = [makeCandle(nov30M1Start, 1643), makeCandle(nov30M1Start + 60, 1642)];

    const [position] = normalizePositions([{
      position_ticket: 26018431,
      symbol: SYMBOL,
      side: 'sell',
      volume: 0.01,
      price_open: 1650.76,
      time_create: openTimeSec,
    }]);
    useAppStore.getState().setPositions([position]);

    const rt = mountRealTradeOverlayRuntime({ candles: m1Candles, currentCandle: m1Candles[1], timeframe: 'M1' });
    expect(rt.getActiveMarkers()[0].style.display).toBe('none');

    // Switch chart to H4 containing Nov 28 04:00Z bar.
    const h4Candles = [
      makeCandle(h4BarForOpen - 4 * 3600, 1651),
      makeCandle(h4BarForOpen, 1650.76),
      makeCandle(h4BarForOpen + 4 * 3600, 1648),
      makeCandle(Math.floor(Date.UTC(2026, 10, 30, 16, 0, 0) / 1000), 1643),
    ];
    rt.candlesRef.current = h4Candles;
    rt.lastRenderedCandlesRef.current = h4Candles;
    rt.currentCandleRef.current = h4Candles[h4Candles.length - 1];
    act(() => { rt.hook.rerender({ rev: 2, tf: 'H4' }); });
    rt.flush();

    expect(rt.activeTradeSnapshotsRef.current.get('trade:26018431')?.entryTime).toBe(h4BarForOpen);
    expect(rt.getActiveMarkers()[0].style.display).toBe('block');
    expect(rt.getActiveMarkers()[0].style.left).toBe('52px');
  });

  it('keeps an off-window open arrow hidden while showing the close arrow on the exact close candle when closed', () => {
    const nov30Start = Math.floor(Date.UTC(2026, 10, 30, 14, 35, 0) / 1000);
    const nov30Candles = Array.from({ length: 10 }, (_, idx) => makeCandle(nov30Start + idx * 60, 1643));
    const closeCandle = nov30Candles[nov30Candles.length - 1]; // idx 9 -> x = 40 + 9 * 12 = 148px
    const openTimeSec = Math.floor(Date.UTC(2026, 10, 28, 7, 25, 26) / 1000);

    const [position] = normalizePositions([{
      position_ticket: 26018432,
      symbol: SYMBOL,
      side: 'sell',
      volume: 0.01,
      price_open: 1650.76,
      price_current: 1643.02,
      profit: 0.08,
      time_create: openTimeSec,
      chartEntryPrice: 1649.1,
      chartEntryTime: '2026-11-30T14:43:10.000Z',
    }]);
    useAppStore.setState({
      positions: [position],
      ticks: { ETHUSD: { symbol: SYMBOL, bid: 1641.02, ask: 1643.02, timestamp: closeCandle.time * 1000 } } as never,
    });

    const rt = mountRealTradeOverlayRuntime({ candles: nov30Candles, currentCandle: closeCandle, timeframe: 'M1' });

    const snapshots = buildTradeOverlayCloseSnapshots([position]);
    expect(snapshots[0].entryPrice).toBe(1650.76);
    act(() => {
      window.dispatchEvent(new CustomEvent(TRADE_OVERLAY_CLOSE_STATE_EVENT, {
        detail: {
          status: 'confirmed',
          ticketIds: [26018432],
          snapshots: [{ ...snapshots[0], exitTime: closeCandle.time + 15, closeTime: closeCandle.time + 15 }],
        },
      }));
    });
    rt.flush();

    const openArrows = Array.from(rt.wrapper.querySelectorAll<HTMLElement>('.rtx-trade-marker--history.rtx-trade-marker--open'));
    const closeArrows = Array.from(rt.wrapper.querySelectorAll<HTMLElement>('.rtx-trade-marker--history.rtx-trade-marker--close'));
    expect(openArrows).toHaveLength(1);
    expect(openArrows[0].style.display).toBe('none');
    expect(closeArrows).toHaveLength(1);
    expect(closeArrows[0].style.display).toBe('block');
    expect(closeArrows[0].style.left).toBe('148px');
  });

  it('synchronizes the executed position marker to the exact candle across all 6 intraday timeframes (M1..H4)', () => {
    const startSec = Math.floor(Date.UTC(2026, 10, 30, 8, 0, 0) / 1000);
    const builder = new SymbolCandleBuilder(SYMBOL);
    // Feed 5 hours of M1 ticks (300 minutes: 08:00 .. 12:59 UTC) so M1, M5, M15, M30, H1, H4 all have complete + forming bars.
    for (let minute = 0; minute < 300; minute += 1) {
      const price = 1640 + (minute % 15) * 0.5;
      builder.processTick({
        symbol: SYMBOL,
        bid: price,
        ask: price + 2,
        timestamp: (startSec + minute * 60 + 10) * 1000,
      });
    }

    const execTimeSec = Math.floor(Date.UTC(2026, 10, 30, 12, 17, 42) / 1000);
    const [position] = normalizePositions([{
      position_ticket: 26018433,
      symbol: SYMBOL,
      side: 'buy',
      volume: 0.1,
      price_open: 1645.5,
      time_create: execTimeSec,
    }]);
    useAppStore.getState().setPositions([position]);

    const expectedBarByTimeframe: Record<Exclude<AggTimeframe, 'D1' | 'W1' | 'MN'>, number> = {
      M1: Math.floor(Date.UTC(2026, 10, 30, 12, 17, 0) / 1000),
      M5: Math.floor(Date.UTC(2026, 10, 30, 12, 15, 0) / 1000),
      M15: Math.floor(Date.UTC(2026, 10, 30, 12, 15, 0) / 1000),
      M30: Math.floor(Date.UTC(2026, 10, 30, 12, 0, 0) / 1000),
      H1: Math.floor(Date.UTC(2026, 10, 30, 12, 0, 0) / 1000),
      H4: Math.floor(Date.UTC(2026, 10, 30, 12, 0, 0) / 1000),
    };

    const intradayFrames: Array<Exclude<AggTimeframe, 'D1' | 'W1' | 'MN'>> = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4'];
    const initialM1 = builder.getCandles('M1', true, false) as Candle[];
    const rt = mountRealTradeOverlayRuntime({
      candles: initialM1,
      currentCandle: initialM1[initialM1.length - 1],
      timeframe: 'M1',
    });

    intradayFrames.forEach((tf, step) => {
      const candles = builder.getCandles(tf, true, false) as Candle[];
      const expectedBar = expectedBarByTimeframe[tf];
      const expectedIdx = candles.findIndex((c) => c.time === expectedBar);
      expect(expectedIdx).toBeGreaterThanOrEqual(0);

      rt.candlesRef.current = candles;
      rt.lastRenderedCandlesRef.current = candles;
      rt.currentCandleRef.current = candles[candles.length - 1];
      act(() => { rt.hook.rerender({ rev: step + 2, tf }); });
      rt.flush();

      expect(rt.activeTradeSnapshotsRef.current.get('trade:26018433')?.entryTime).toBe(expectedBar);
      const markers = rt.getActiveMarkers();
      expect(markers).toHaveLength(1);
      expect(markers[0].style.display).toBe('block');
      const viewportStartIdx = Math.max(0, candles.length - 60);
      expect(markers[0].style.left).toBe(`${40 + (expectedIdx - viewportStartIdx) * 12}px`);
    });
  });
});
