// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';
import { defaultChartProperties, useChartSettingsStore } from '../../../store/useChartSettingsStore';
import { TRADE_OVERLAY_CLOSE_STATE_EVENT } from '../../../services/tradeOverlayHistory';
import { buildClosedTradeHistorySnapshots } from '../../../services/tradeOverlayHistory';
import { TRADE_OVERLAY_REFRESH_EVENT } from '../../../services/tradeOverlayRefreshEvents';
import { buildTradeShareUrl, resetSharedChartTradeCache } from '../../../utils/tradeShareLink';
import { TRADE_LEVEL_BADGE_LEFT_INSET_PX, TRADE_LEVEL_BADGE_STACK_OFFSET_PX } from '../presentation/tradeOverlayPresentation';
import { useTradingChartTradeOverlayRenderer } from './useTradingChartTradeOverlayRenderer';

// Real DOM runtime (real nodes), stubbed model runtime: the renderer's keyed active reconcile runs for real.
const runtime = vi.hoisted(() => {
  type Stub = (...args: unknown[]) => Stub;
  const deepStub = (): Stub => {
    const children = new Map<PropertyKey, unknown>();
    return new Proxy(function stub() {} as unknown as Stub, {
      get(_target, key) {
        if (key === 'then') return undefined;
        if (key === Symbol.toPrimitive) return () => 0;
        if (!children.has(key)) children.set(key, deepStub());
        return children.get(key);
      },
      apply() { return deepStub(); },
    });
  };
  const stubWith = (members: Record<string, unknown>) => {
    const fallback = deepStub() as unknown as Record<PropertyKey, unknown>;
    return new Proxy({}, {
      get(_target, key) {
        if (typeof key === 'string' && key in members) return members[key];
        return fallback[key];
      },
    });
  };
  return { deepStub, stubWith, modelFactory: vi.fn(() => deepStub()), queueRelayout: vi.fn() };
});

vi.mock('./createTradeOverlayModelRuntime', () => ({ createTradeOverlayModelRuntime: runtime.modelFactory }));
vi.mock('../../../services/tradeOverlayHistory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/tradeOverlayHistory')>();
  return { ...actual, buildClosedTradeHistorySnapshots: vi.fn(actual.buildClosedTradeHistorySnapshots) };
});

type RendererOptions = Parameters<typeof useTradingChartTradeOverlayRenderer>[0];

const SYMBOL = 'EURUSD';
const OPEN_TIME_SEC = 1_699_999_000;

const position = (index: number, overrides: Record<string, unknown> = {}) => {
  const price = 1.1 + index * 0.0001;
  return {
    id: 1000 + index, ticket: 1000 + index, symbol: SYMBOL, side: index % 2 ? 'SELL' : 'BUY',
    volume: 0.1, quantity: 0.1, openTime: OPEN_TIME_SEC,
    price_open: price, open_price: price, openPrice: price,
    currentPrice: price, current_price: price, sl: 0, tp: 0, ...overrides,
  };
};
const positions = (count: number, overrides: Record<number, Record<string, unknown>> = {}) =>
  Array.from({ length: count }, (_, index) => position(index, overrides[index]));

const makeOptions = (
  priceToCoordinateImpl: (price: number) => number | null = (price: number) => Math.round((1.2 - price) * 300_000),
) => {
  const host = document.createElement('div');
  const overlay = document.createElement('div');
  host.appendChild(overlay);
  document.body.appendChild(host);
  const ref = <T,>(current: T) => ({ current });
  const options = {
    activeOverlayNodeDataRef: ref([]), activeOverlayNodesRef: ref([]),
    activeTradeSnapshotsRef: ref(new Map()), brokerAccountSessionScope: 'Test:incremental',
    brokerTimeOffsetSec: 0, candlesRef: ref([]), chartRef: ref(runtime.deepStub()),
    chartThemeRef: ref({ background: '#000000' }),
    clearFrozenEntryTime: vi.fn(), clearStableActiveMarkerTime: vi.fn(),
    clearTradeOverlayLayer: vi.fn(), clearTradeOverlayVisualRuntime: vi.fn(),
    closeSuppressedTradeKeysRef: ref(new Map()),
    clusteredLevelKeysRef: ref(new Set<string>()),
    currentCandleRef: ref(null),
    drawingRuntimeContextRef: ref({ contextId: 'incremental', symbol: SYMBOL, timeframe: 'M1' }),
    frozenEntryPricesRef: ref(new Map()), frozenEntryTimesRef: ref(new Map()),
    getNearestCandleByTime: vi.fn(() => null), historyOverlayNodeDataRef: ref([]), historyOverlayNodesRef: ref([]),
    hydrateTradeLevelOverrides: vi.fn(), isActiveRef: ref(true), isChartInteractionActiveRef: ref(false),
    isChartSurfaceLight: () => false, isDisposedRef: ref(false), isLivePriceSafeForCandles: () => true,
    lastActiveTradeOverlaySignatureRef: ref(''), lastHistoryTradeOverlaySignatureRef: ref(''),
    lastRenderedCandlesRef: ref([]), optimisticClosedTradeSnapshotsRef: ref(new Map()),
    overlayRef: ref(overlay), pendingClosedTradeSnapshotsRef: ref(new Map()),
    pendingMissingActiveTradesRef: ref(new Map()), pendingTradeLevelModifyRequestsRef: ref(new Map()),
    persistTradeLevelOverrides: vi.fn(), postInteractionCoordinatorRef: ref(null), prevTimeframeRef: ref('M1'),
    resolvedPriceDigits: 5,
    seriesRef: ref({
      priceToCoordinate: vi.fn(priceToCoordinateImpl), coordinateToPrice: vi.fn(() => 1.1),
      priceFormatter: () => ({ format: (price: number) => price.toFixed(5) }),
      createPriceLine: vi.fn(() => ({})), removePriceLine: vi.fn(),
    }),
    stableActiveMarkerTimesRef: ref(new Map()), symbol: SYMBOL,
    syncActiveTradeClustersRef: ref<() => boolean>(() => false),
    syncHistoryTradeClustersRef: ref<() => boolean>(() => false),
    timeframe: 'M1', tr: <T,>(source: T) => source,
    tradeControlLiveUpdatersRef: ref([]), tradeHistoryRefreshTimerRef: ref(null),
    tradeLevelCrossRefreshPendingRef: ref(new Set()), tradeLevelLastKnownLevelsRef: ref(new Map()),
    tradeLevelModifyRequestSeqRef: ref(0), tradeLevelOptimisticGraceUntilRef: ref(new Map()),
    tradeLevelOverridesRef: ref(new Map()), tradeMissingGraceTimerRef: ref(null), tradeOverlayRafRef: ref(null),
    updateLabelPositions: vi.fn(), visibleRuntime: { overlay: true },
  } as unknown as RendererOptions;
  // Same contract as the runtime hook's clearTradeOverlayLayer for the active layer.
  vi.mocked(options.clearTradeOverlayLayer).mockImplementation((layer) => {
    const nodesRef = layer === 'active' ? options.activeOverlayNodesRef : options.historyOverlayNodesRef;
    const dataRef = layer === 'active' ? options.activeOverlayNodeDataRef : options.historyOverlayNodeDataRef;
    nodesRef.current.forEach((node) => node.remove());
    nodesRef.current = [];
    dataRef.current = [];
    if (layer === 'active') {
      options.lastActiveTradeOverlaySignatureRef.current = '';
      options.tradeControlLiveUpdatersRef.current = [];
    } else {
      options.lastHistoryTradeOverlaySignatureRef.current = '';
    }
  });
  return { host, options };
};

describe('active trade overlay is reconciled incrementally per trade key', () => {
  let frames: FrameRequestCallback[];
  let prev: { positions: unknown; orders: unknown; trades: unknown };

  const flushFrames = () => {
    let guard = 0;
    while (frames.length > 0 && guard++ < 100) frames.shift()!(16);
  };
  const setPositions = (rows: unknown[]) => {
    act(() => { useAppStore.setState({ positions: rows as never }); });
    flushFrames();
  };
  const controls = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLElement>('.rtx-trade-controls--entry'));
  const activeNodes = (options: RendererOptions) => new Set(options.activeOverlayNodesRef.current);

  beforeEach(() => {
    frames = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockImplementation(() => 1_700_000_000_000);
    runtime.modelFactory.mockImplementation(() => runtime.stubWith({
      queueTradeOverlayRelayout: runtime.queueRelayout,
      normalizeUnixSeconds: (value: unknown) => {
        const num = Number(value);
        return Number.isFinite(num) && num > 0 ? Math.floor(num > 1e11 ? num / 1000 : num) : null;
      },
      pickPositiveNumber: (...values: unknown[]) => {
        for (const value of values) {
          const num = Number(value);
          if (Number.isFinite(num) && num > 0) return num;
        }
        return 0;
      },
      getTradeTicketLabel: (key: string) => `#${key.replace(/^trade:/, '')}`,
      formatTradeLevelBadgePrice: (price: number) => price.toFixed(5),
      resolveSymbolTick: () => null,
      mapTradeTimestampToChartTime: () => null,
      getClosedTradeLineColor: () => '#2962ff',
      getLiveTrailTime: () => 1_700_000_000,
      getActiveMarkerTimeKey: (key: string) => `${key}:marker`,
      canResolveOverlayTime: (ts: number) => ts > 0,
      getLiveTrailPrice: (_side: string, price: number) => price,
      buildImmediateClosedTrade: () => null,
      buildClosedTradeFromEventSnapshot: () => null,
      mapStoredClosedTradeToChart: () => null,
      scheduleHistoryRefresh: vi.fn(),
      getTradeLevelStateKeys: (trade: { key: string }) => [trade.key],
      setTradeLevelState: vi.fn(),
      deleteTradeLevelState: vi.fn(),
      clearTradeLevelRuntimeState: vi.fn(() => false),
      clearTradeLevelRuntimeStateByKey: vi.fn(() => false),
      resolveTradeLevels: (trade: { sl?: number; tp?: number }) => ({ sl: trade.sl || 0, tp: trade.tp || 0 }),
      formatSignaturePrice: (value?: number) => (Number(value) || 0).toFixed(5),
      priceTolerance: 0.00001,
    }) as never);
    const state = useAppStore.getState();
    prev = { positions: state.positions, orders: state.orders, trades: state.trades };
    useAppStore.setState({ positions: [] as never, orders: [] as never, trades: [] as never });
    vi.mocked(buildClosedTradeHistorySnapshots).mockClear();
    runtime.queueRelayout.mockClear();
  });

  afterEach(() => {
    useAppStore.setState({ positions: prev.positions as never, orders: prev.orders as never, trades: prev.trades as never });
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
    resetSharedChartTradeCache();
    vi.restoreAllMocks();
    runtime.modelFactory.mockReset();
  });

  const mountWith = (count: number) => {
    useAppStore.setState({ positions: positions(count) as never });
    const { host, options } = makeOptions();
    const view = renderHook(() => useTradingChartTradeOverlayRenderer(options));
    flushFrames();
    return { host, options, view };
  };

  it('opening trade #101 adds one control set and keeps all 100 existing nodes', () => {
    const { host, options, view } = mountWith(100);
    const before = controls(host);
    const nodesBefore = activeNodes(options);
    expect(before).toHaveLength(100);
    const rebuilds = vi.mocked(options.clearTradeOverlayLayer).mock.calls.filter(([layer]) => layer === 'active').length;

    setPositions(positions(101));

    const after = controls(host);
    expect(after).toHaveLength(101);
    // Same node identity for the 100 existing control bars, still attached.
    before.forEach((element, index) => {
      expect(after[index]).toBe(element);
      expect(element.isConnected).toBe(true);
    });
    nodesBefore.forEach((node) => expect(node.isConnected).toBe(true));
    const created = options.activeOverlayNodesRef.current.filter((node) => !nodesBefore.has(node));
    expect(created.length).toBeGreaterThan(0);
    expect(created.filter((node) => node.classList.contains('rtx-trade-controls--entry'))).toHaveLength(1);
    // No second wipe of the active layer happened.
    expect(vi.mocked(options.clearTradeOverlayLayer).mock.calls.filter(([layer]) => layer === 'active').length)
      .toBe(rebuilds);
    expect(options.tradeControlLiveUpdatersRef.current).toHaveLength(101);
    view.unmount();
  });

  it('closing one trade removes exactly its nodes', () => {
    const { host, options, view } = mountWith(100);
    const baseline = activeNodes(options);
    setPositions(positions(101));
    const withOpened = activeNodes(options);
    const perTradeNodes = withOpened.size - baseline.size;
    expect(perTradeNodes).toBeGreaterThan(0);
    const controlsWithOpened = controls(host);

    act(() => {
      window.dispatchEvent(new CustomEvent(TRADE_OVERLAY_CLOSE_STATE_EVENT, {
        detail: { status: 'confirmed', ticket: 1100 },
      }));
    });
    flushFrames();

    const remaining = activeNodes(options);
    expect(withOpened.size - remaining.size).toBe(perTradeNodes);
    baseline.forEach((node) => {
      expect(remaining.has(node)).toBe(true);
      expect(node.isConnected).toBe(true);
    });
    const closedControl = controlsWithOpened.find((element) => element.dataset.tradeKey === 'trade:1100');
    expect(closedControl).toBeDefined();
    expect(closedControl!.isConnected).toBe(false);
    expect(controls(host)).toHaveLength(100);
    expect(options.tradeControlLiveUpdatersRef.current).toHaveLength(100);
    view.unmount();
  });

  it('modifying SL/TP of one trade rebuilds only that trade', () => {
    const { host, options, view } = mountWith(100);
    const before = controls(host);
    const nodesBefore = activeNodes(options);
    const target = 42;
    const targetKey = `trade:${1000 + target}`;
    expect(host.querySelectorAll(`.rtx-trade-level-line--sl[data-trade-key="${targetKey}"]`)).toHaveLength(0);

    setPositions(positions(100, { [target]: { sl: 1.0, tp: 1.3 } }));

    expect(host.querySelectorAll(`.rtx-trade-level-line--sl[data-trade-key="${targetKey}"]`)).toHaveLength(1);
    expect(host.querySelectorAll(`.rtx-trade-level-line--tp[data-trade-key="${targetKey}"]`)).toHaveLength(1);
    const after = controls(host);
    const changed = after.filter((element) => !before.includes(element));
    expect(changed.every((element) => element.dataset.tradeKey === targetKey)).toBe(true);
    expect(before.filter((element) => !element.isConnected).every((element) => element.dataset.tradeKey === targetKey)).toBe(true);
    // Every other trade keeps its entry control bar node.
    before.filter((element) => element.dataset.tradeKey !== targetKey).forEach((element) => {
      expect(element.isConnected).toBe(true);
    });
    const survivors = Array.from(nodesBefore).filter((node) => node.isConnected);
    expect(survivors.length).toBeGreaterThan(nodesBefore.size - 12);
    expect(options.tradeControlLiveUpdatersRef.current.length).toBeGreaterThanOrEqual(100);
    view.unmount();
  });

  it('adding an active trade does not rescan the closed history', () => {
    const { options, view } = mountWith(5);
    const builds = vi.mocked(buildClosedTradeHistorySnapshots).mock.calls.length;
    expect(builds).toBeGreaterThan(0);

    setPositions(positions(6));
    setPositions(positions(7));

    expect(vi.mocked(buildClosedTradeHistorySnapshots).mock.calls.length).toBe(builds);
    expect(options.activeOverlayNodesRef.current.length).toBeGreaterThan(0);
    view.unmount();
  });

  it('coalesces label placement into one animation-frame pass and never measures synchronously', () => {
    const { options, view } = mountWith(3);
    vi.mocked(options.updateLabelPositions).mockClear();
    act(() => { useAppStore.setState({ positions: positions(4) as never }); });
    // The store change queued one render frame; running it must not call updateLabelPositions synchronously.
    const renderFrame = frames.shift()!;
    renderFrame(16);
    expect(options.updateLabelPositions).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    flushFrames();
    expect(options.updateLabelPositions).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  // A placement pass that can resolve coordinates: shows every node it is asked to place.
  const placeAll = (options: RendererOptions) => {
    vi.mocked(options.updateLabelPositions).mockImplementation(() => {
      options.activeOverlayNodesRef.current.forEach((node) => { node.style.display = 'block'; });
    });
  };

  it('queues one follow-up relayout when a new node is still unplaced after the placement pass', () => {
    const { options, view } = mountWith(3);
    runtime.queueRelayout.mockClear();
    // updateLabelPositions is a no-op stub here: the new trade's nodes keep display:none (no coordinates yet).
    setPositions(positions(4));
    expect(options.updateLabelPositions).toHaveBeenCalled();
    expect(runtime.queueRelayout).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('does not queue a follow-up relayout when the placement pass placed every new node', () => {
    const { options, view } = mountWith(3);
    placeAll(options);
    runtime.queueRelayout.mockClear();
    setPositions(positions(4));
    expect(runtime.queueRelayout).not.toHaveBeenCalled();
    view.unmount();
  });

  it('places a full rebuild synchronously, so no frame paints an empty overlay', () => {
    const { host, options, view } = mountWith(5);
    placeAll(options);
    vi.mocked(options.updateLabelPositions).mockClear();
    frames.length = 0;

    // Settings/theme style rebuild request: explicit `true` -> every node is recreated.
    const before = activeNodes(options);
    act(() => { window.dispatchEvent(new CustomEvent(TRADE_OVERLAY_REFRESH_EVENT)); });

    expect(options.updateLabelPositions).toHaveBeenCalledTimes(1);
    const after = options.activeOverlayNodesRef.current;
    expect(after.length).toBeGreaterThan(0);
    after.forEach((node) => expect(before.has(node)).toBe(false));
    // Placed before any animation frame ran.
    after.forEach((node) => expect(node.style.display).toBe('block'));
    expect(controls(host)).toHaveLength(5);
    view.unmount();
  });

  it('stacks share-link annotation badges against every trade SL/TP like the single shared factory did', () => {
    const shared = { version: 1 as const, ticket: 9999, symbol: SYMBOL, timeframe: 'M1', side: 'BUY' as const, volume: 1, entryPrice: 1.2, entryTime: OPEN_TIME_SEC, sl: 1.05, tp: 0 };
    window.history.replaceState(null, '', buildTradeShareUrl(shared));
    resetSharedChartTradeCache();
    // Every price maps to the same y: all SL/TP registrations land in one collision bucket.
    const lineTextInsets = (host: HTMLElement) => Array.from(host.querySelectorAll<HTMLElement>('.rtx-trade-level-badge--line-text'))
      .map((badge) => Number(badge.dataset.leftInset));
    const inset = (index: number) => TRADE_LEVEL_BADGE_LEFT_INSET_PX + index * TRADE_LEVEL_BADGE_STACK_OFFSET_PX;

    useAppStore.setState({ positions: positions(2, { 0: { sl: 1.0 }, 1: { sl: 1.0 } }) as never });
    const { host, options, view } = makeMounted(() => 100);
    // Two trades registered SL at the same height, so ENTRY gets index 2 and the shared SL index 3.
    expect(lineTextInsets(host)).toEqual([inset(2), inset(3)]);
    const firstBadges = Array.from(host.querySelectorAll('.rtx-trade-level-badge--line-text'));

    // A third trade with an SL changes the shared offsets even though the shared payload is unchanged.
    setPositions(positions(3, { 0: { sl: 1.0 }, 1: { sl: 1.0 }, 2: { sl: 1.0 } }));
    expect(lineTextInsets(host)).toEqual([inset(3), inset(4)]);
    firstBadges.forEach((badge) => expect(badge.isConnected).toBe(false));
    expect(options.activeOverlayNodesRef.current.length).toBeGreaterThan(0);
    view.unmount();
  });

  it('toggles active entry arrows and closed trade lines/arrows independently via chart settings', () => {
    const initialChartSettings = useChartSettingsStore.getState();
    try {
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
        positions: positions(1) as never,
        trades: [{
          id: 2001,
          positionId: 2001,
          symbol: SYMBOL,
          type: 'closed',
          status: 'closed',
          side: 'BUY',
          volume: 0.1,
          openPrice: 1.1,
          closePrice: 1.105,
          openTime: OPEN_TIME_SEC - 120,
          closeTime: OPEN_TIME_SEC - 60,
          profit: 50,
          historySource: 'deal',
        }] as never,
      });

      const { host, options } = makeOptions();
      options.candlesRef.current = [
        { time: OPEN_TIME_SEC - 180, open: 1.09, high: 1.11, low: 1.08, close: 1.1 },
        { time: OPEN_TIME_SEC - 120, open: 1.1, high: 1.11, low: 1.09, close: 1.102 },
        { time: OPEN_TIME_SEC - 60, open: 1.102, high: 1.11, low: 1.1, close: 1.105 },
        { time: OPEN_TIME_SEC, open: 1.105, high: 1.11, low: 1.1, close: 1.106 },
      ];
      options.chartRef.current = runtime.stubWith({
        timeScale: () => runtime.stubWith({
          subscribeVisibleLogicalRangeChange: vi.fn(),
          unsubscribeVisibleLogicalRangeChange: vi.fn(),
          getVisibleLogicalRange: () => ({ from: 0, to: 3 }),
        }),
      }) as never;

      const view = renderHook(() => useTradingChartTradeOverlayRenderer(options));
      flushFrames();

      expect(host.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(1);
      expect(host.querySelectorAll('.rtx-trade-controls--entry')).toHaveLength(1);
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);
      expect(host.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(2);

      // Turning Entry / close line off removes history connector lines while keeping arrows.
      act(() => {
        useChartSettingsStore.getState().updateSymbolProperty(SYMBOL, 'showTradeHistory', false);
      });
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(0);
      expect(host.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(2);
      expect(host.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(1);

      // Turning Entry / close arrows off removes both closed-history arrows and active entry arrows,
      // while keeping active position trade levels and controls visible.
      act(() => {
        useChartSettingsStore.getState().updateSymbolProperty(SYMBOL, 'showTradeHistoryArrows', false);
      });
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(0);
      expect(host.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(0);
      expect(host.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(0);
      expect(host.querySelectorAll('.rtx-trade-controls--entry')).toHaveLength(1);

      // Turning Entry / close line back on without arrows renders only the connector line.
      act(() => {
        useChartSettingsStore.getState().updateSymbolProperty(SYMBOL, 'showTradeHistory', true);
      });
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);
      expect(host.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(0);
      expect(host.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(0);

      // Turning Entry / close arrows back on restores both closed-history and active entry arrows.
      act(() => {
        useChartSettingsStore.getState().updateSymbolProperty(SYMBOL, 'showTradeHistoryArrows', true);
      });
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);
      expect(host.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(2);
      expect(host.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(1);

      view.unmount();
    } finally {
      useChartSettingsStore.setState({
        globalProperties: initialChartSettings.globalProperties,
        symbolProperties: initialChartSettings.symbolProperties,
      });
    }
  });

  it('collapses 100 crowded positions into one cluster when zoomed out and splits them progressively as the price scale zooms in', () => {
    // 100 BUY positions tightly spread around 3600.00..3600.99 (0.01 lot each = 1.00 total)
    const densePositions = Array.from({ length: 100 }, (_, i) => position(i, {
      side: 'BUY',
      volume: 0.01,
      quantity: 0.01,
      openPrice: 3600 + i * 0.01,
      price_open: 3600 + i * 0.01,
      open_price: 3600 + i * 0.01,
      currentPrice: 3600.5,
      current_price: 3600.5,
    }));
    useAppStore.setState({ positions: densePositions as never });

    // Start zoomed out: 10 px per price unit -> full 0.99 price span = 9.9px (< 24px split gap).
    let pxPerPrice = 10;
    const { host, options } = makeOptions((price: number) => (3605 - price) * pxPerPrice);
    const view = renderHook(() => useTradingChartTradeOverlayRenderer(options));
    flushFrames();

    // Only 1 grouped line, 1 grouped entry bar `(x100)` with all webterminal controls intact, and 1 right-axis price pill exist!
    expect(controls(host)).toHaveLength(1);
    expect(host.querySelectorAll('.rtx-trade-level-line--entry')).toHaveLength(1);
    expect(host.querySelectorAll('.rtx-trade-axis-price-badge')).toHaveLength(1);
    expect(controls(host)[0].classList.contains('rtx-trade-controls--cluster')).toBe(true);
    expect(controls(host)[0].dataset.clusterCount).toBe('100');
    expect(controls(host)[0].querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x100)');
    expect(controls(host)[0].querySelector('.rtx-trade-control-btn--share')).not.toBeNull();
    expect(controls(host)[0].querySelector('.rtx-trade-control-btn--double')).not.toBeNull();
    expect(controls(host)[0].querySelector('.rtx-trade-control-btn--reverse')).not.toBeNull();
    expect(controls(host)[0].querySelector('.rtx-trade-control-btn--close')).not.toBeNull();
    expect(controls(host)[0].querySelector('.rtx-trade-dock-chip--tp')).not.toBeNull();
    expect(controls(host)[0].querySelector('.rtx-trade-dock-chip--sl')).not.toBeNull();
    expect(options.tradeControlLiveUpdatersRef.current).toHaveLength(1);
    expect(options.clusteredLevelKeysRef?.current.size).toBe(100);

    // Zoom in the right price scale: 60 px per price unit -> 0.99 span = 59.4px -> breaks into 3 clusters.
    pxPerPrice = 60;
    const didSplit = options.syncActiveTradeClustersRef!.current();
    expect(didSplit).toBe(true);
    expect(controls(host).length).toBeGreaterThan(1);
    expect(controls(host).length).toBeLessThan(10);
    const totalCount = controls(host).reduce(
      (sum, el) => sum + Number(el.dataset.clusterCount ?? 1),
      0,
    );
    expect(totalCount).toBe(100);
    expect(host.querySelectorAll('.rtx-trade-level-line--entry')).toHaveLength(controls(host).length);
    expect(host.querySelectorAll('.rtx-trade-axis-price-badge')).toHaveLength(controls(host).length);

    // Calling sync again at the same zoom level is a zero-work no-op.
    expect(options.syncActiveTradeClustersRef!.current()).toBe(false);

    // Zoom in deeply: 3000 px per price unit -> 0.01 step = 30px (>= 24px) -> all 100 individual bars!
    pxPerPrice = 3000;
    expect(options.syncActiveTradeClustersRef!.current()).toBe(true);
    expect(controls(host)).toHaveLength(100);
    expect(host.querySelectorAll('.rtx-trade-controls--cluster')).toHaveLength(0);
    expect(options.clusteredLevelKeysRef?.current.size).toBe(0);

    // Zoom back out: 5 px per price unit -> collapses back to 1 cluster `(x100)`.
    pxPerPrice = 5;
    expect(options.syncActiveTradeClustersRef!.current()).toBe(true);
    expect(controls(host)).toHaveLength(1);
    expect(controls(host)[0].dataset.clusterCount).toBe('100');
    expect(options.clusteredLevelKeysRef?.current.size).toBe(100);
    view.unmount();
  });

  it('clusters crowded closed-trade open/close arrows and open->close lines when zoomed out and splits them on price or time zoom', () => {
    const initialChartSettings = useChartSettingsStore.getState();
    try {
      useChartSettingsStore.setState({
        globalProperties: {
          ...defaultChartProperties,
          showTradeLevels: true,
          showTradeHistory: true,
          showTradeHistoryArrows: true,
        },
        symbolProperties: {},
      });

      // 40 closed BUY trades: all opened near 3600.00..3600.39 around OPEN_TIME_SEC-180,
      // half closed near 3610.00 at OPEN_TIME_SEC-120 and half closed near 3610.30 at OPEN_TIME_SEC-60.
      const closedTrades = Array.from({ length: 40 }, (_, i) => ({
        id: 5000 + i,
        positionId: 5000 + i,
        symbol: SYMBOL,
        type: 'closed',
        status: 'closed',
        side: 'BUY',
        volume: 0.1,
        openPrice: 3600 + i * 0.01,
        closePrice: i < 20 ? 3610 + i * 0.005 : 3610.3 + (i - 20) * 0.005,
        openTime: OPEN_TIME_SEC - 180,
        closeTime: i < 20 ? OPEN_TIME_SEC - 120 : OPEN_TIME_SEC - 60,
        profit: 10,
        historySource: 'deal',
      }));
      useAppStore.setState({ positions: [] as never, trades: closedTrades as never });

      let pxPerPrice = 10;
      let pxPerSecond = 0.05; // 60s -> 3px (compressed!)
      let visibleRange = { from: 0, to: 100 };
      const { host, options } = makeOptions((price: number) => (3620 - price) * pxPerPrice);
      options.candlesRef.current = [
        { time: OPEN_TIME_SEC - 240, open: 3599, high: 3612, low: 3598, close: 3600 },
        { time: OPEN_TIME_SEC - 180, open: 3600, high: 3612, low: 3599, close: 3601 },
        { time: OPEN_TIME_SEC - 120, open: 3601, high: 3612, low: 3600, close: 3610 },
        { time: OPEN_TIME_SEC - 60, open: 3610, high: 3612, low: 3609, close: 3610.5 },
        { time: OPEN_TIME_SEC, open: 3610.5, high: 3612, low: 3610, close: 3611 },
      ];
      options.chartRef.current = runtime.stubWith({
        timeScale: () => runtime.stubWith({
          subscribeVisibleLogicalRangeChange: vi.fn(),
          unsubscribeVisibleLogicalRangeChange: vi.fn(),
          getVisibleLogicalRange: () => visibleRange,
          timeToCoordinate: (time: number) => (time - (OPEN_TIME_SEC - 240)) * pxPerSecond,
        }),
      }) as never;

      const view = renderHook(() => useTradingChartTradeOverlayRenderer(options));
      flushFrames();

      // Zoomed out: 40 trades collapse into 1 open arrow cluster (x40), 1 close arrow cluster (x40),
      // and 1 single crisp open->close dotted line instead of 40 overlapping lines + 80 overlapping arrows!
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);
      const openMarkers = host.querySelectorAll<HTMLElement>('.rtx-trade-marker--history.rtx-trade-marker--open');
      const closeMarkers = host.querySelectorAll<HTMLElement>('.rtx-trade-marker--history.rtx-trade-marker--close');
      expect(openMarkers).toHaveLength(1);
      expect(closeMarkers).toHaveLength(1);
      expect(openMarkers[0].dataset.clusterCount).toBe('40');
      expect(openMarkers[0].querySelector('.rtx-trade-marker-cluster-count')).toBeNull();
      expect(closeMarkers[0].dataset.clusterCount).toBe('40');
      expect(closeMarkers[0].querySelector('.rtx-trade-marker-cluster-count')).toBeNull();

      // Hover tooltips preserve full aggregated cluster info (Trades, Volume, Price, Time, Profit on close).
      const closeHover = host.querySelector<HTMLElement>('.rtx-trade-marker-hover-target--close.rtx-trade-marker-hover-target--cluster');
      expect(closeHover).not.toBeNull();
      expect(closeHover?.querySelector('.rtx-trade-marker__tooltip-header')?.textContent).toContain('(x40)');
      expect(closeHover?.textContent).toContain('Trades40');
      expect(closeHover?.textContent).toContain('Volume4');
      expect(closeHover?.textContent).toContain('+400.00');

      // Unchanged viewport is an O(1) no-op.
      expect(options.syncHistoryTradeClustersRef!.current()).toBe(false);

      // Zoom horizontally on the time scale (60s -> 30px >= 16px): the two close batches split apart (x20 + x20),
      // fanning out into 2 clean open->close connector lines from the single x40 open cluster!
      pxPerSecond = 0.5;
      visibleRange = { from: 40, to: 80 };
      expect(options.syncHistoryTradeClustersRef!.current()).toBe(true);
      expect(host.querySelectorAll('.rtx-trade-marker--history.rtx-trade-marker--open')).toHaveLength(1);
      expect(host.querySelectorAll('.rtx-trade-marker--history.rtx-trade-marker--close')).toHaveLength(2);
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(2);

      // Zoom deeply on the right price scale (0.01 step -> 20px, 0.005 step -> 10px -> 4000px/price makes 0.005 = 20px):
      // every single trade splits cleanly into individual open/close MT5 triangles (no x1 cluster badge) + 40 lines!
      pxPerPrice = 4000;
      expect(options.syncHistoryTradeClustersRef!.current()).toBe(true);
      expect(host.querySelectorAll('.rtx-trade-marker--history.rtx-trade-marker--open')).toHaveLength(40);
      expect(host.querySelectorAll('.rtx-trade-marker--history.rtx-trade-marker--close')).toHaveLength(40);
      expect(host.querySelectorAll('.rtx-trade-marker--cluster')).toHaveLength(0);
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(40);

      // Line-only mode (arrows off, lines on) also clusters overlapping open->close lines when zoomed out
      // and splits them cleanly when zoomed in.
      pxPerPrice = 10;
      pxPerSecond = 0.05;
      visibleRange = { from: 0, to: 100 };
      act(() => {
        useChartSettingsStore.getState().updateSymbolProperty(SYMBOL, 'showTradeHistoryArrows', false);
      });
      flushFrames();
      expect(host.querySelectorAll('.rtx-trade-marker--history')).toHaveLength(0);
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);

      pxPerSecond = 0.5;
      visibleRange = { from: 40, to: 80 };
      expect(options.syncHistoryTradeClustersRef!.current()).toBe(true);
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(2);

      // Zoom back out -> line-only collapses back to 1 clean line.
      pxPerSecond = 0.05;
      visibleRange = { from: 0, to: 100 };
      expect(options.syncHistoryTradeClustersRef!.current()).toBe(true);
      expect(host.querySelectorAll('.rtx-trade-history-line')).toHaveLength(1);

      view.unmount();
    } finally {
      useChartSettingsStore.setState({
        globalProperties: initialChartSettings.globalProperties,
        symbolProperties: initialChartSettings.symbolProperties,
      });
    }
  });

  it('clusters overlapping active entry arrows when zoomed out and splits them on zoom', () => {
    const densePositions = Array.from({ length: 20 }, (_, i) => position(i, {
      side: 'BUY',
      volume: 0.1,
      quantity: 0.1,
      openPrice: 3600 + i * 0.01,
      price_open: 3600 + i * 0.01,
      open_price: 3600 + i * 0.01,
      currentPrice: 3600.2,
      current_price: 3600.2,
    }));
    useAppStore.setState({ positions: densePositions as never });

    let pxPerPrice = 10;
    const { host, options } = makeOptions((price: number) => (3605 - price) * pxPerPrice);
    options.chartRef.current = runtime.stubWith({
      timeScale: () => runtime.stubWith({
        subscribeVisibleLogicalRangeChange: vi.fn(),
        unsubscribeVisibleLogicalRangeChange: vi.fn(),
        timeToCoordinate: () => 180,
      }),
    }) as never;

    const view = renderHook(() => useTradingChartTradeOverlayRenderer(options));
    flushFrames();

    const activeMarkersZoomedOut = host.querySelectorAll<HTMLElement>('.rtx-trade-marker--active');
    expect(activeMarkersZoomedOut).toHaveLength(1);
    expect(activeMarkersZoomedOut[0].dataset.clusterCount).toBe('20');
    expect(activeMarkersZoomedOut[0].querySelector('.rtx-trade-marker-cluster-count')).toBeNull();

    // Zoom deeply on price scale -> all 20 active entry arrows split into individual singletons.
    pxPerPrice = 2000;
    expect(options.syncActiveTradeClustersRef!.current()).toBe(true);
    expect(host.querySelectorAll('.rtx-trade-marker--active')).toHaveLength(20);
    expect(host.querySelectorAll('.rtx-trade-marker--active.rtx-trade-marker--cluster')).toHaveLength(0);
    view.unmount();
  });

  it('never merges BUY and SELL positions into a single horizontal line or mixed bar even when zoomed out', () => {
    // Matches the 1 BUY + 1 SELL hedge pair at almost identical prices (44404.30 vs 44405.21).
    useAppStore.setState({
      positions: [
        position(0, { side: 'BUY', volume: 0.01, quantity: 0.01, openPrice: 44404.30, price_open: 44404.30, open_price: 44404.30 }),
        position(1, { side: 'SELL', volume: 0.01, quantity: 0.01, openPrice: 44405.21, price_open: 44405.21, open_price: 44405.21 }),
      ] as never,
    });
    const { host, view } = makeMounted((price: number) => (45000 - price) * 0.2);

    const entryBars = controls(host);
    expect(entryBars).toHaveLength(2);
    expect(host.querySelectorAll('.rtx-trade-controls--cluster')).toHaveLength(0);
    expect(host.querySelectorAll('.rtx-trade-level-line--entry')).toHaveLength(2);
    expect(entryBars.map(bar => bar.querySelector('.rtx-trade-side-label')?.textContent?.trim()).sort()).toEqual(['BUY', 'SELL']);
    view.unmount();

    // Even with 15 BUY + 15 SELL at identical prices, BUY clusters into 1 BUY (x15) bar and SELL clusters into 1 SELL (x15) bar.
    useAppStore.setState({
      positions: [
        ...Array.from({ length: 15 }, (_, i) => position(i, { side: 'BUY', volume: 0.01, quantity: 0.01, openPrice: 44404.30, price_open: 44404.30, open_price: 44404.30 })),
        ...Array.from({ length: 15 }, (_, i) => position(100 + i, { side: 'SELL', volume: 0.01, quantity: 0.01, openPrice: 44405.21, price_open: 44405.21, open_price: 44405.21 })),
      ] as never,
    });
    const mounted2 = makeMounted((price: number) => (45000 - price) * 0.2);
    const clusteredBars = controls(mounted2.host);
    expect(clusteredBars).toHaveLength(2);
    expect(clusteredBars.map(bar => bar.querySelector('.rtx-trade-side-label')?.textContent?.trim()).sort()).toEqual(['BUY', 'SELL']);
    expect(clusteredBars.every(bar => bar.dataset.clusterCount === '15')).toBe(true);
    mounted2.view.unmount();
  });

  it('updates live entry clusters in place when new trades stream in without detaching or hiding the trade line', () => {
    const initialTrades = Array.from({ length: 10 }, (_, i) => position(i, {
      side: 'BUY',
      volume: 0.01,
      quantity: 0.01,
      openPrice: 3771.00 + i * 0.01,
      price_open: 3771.00 + i * 0.01,
      open_price: 3771.00 + i * 0.01,
      currentPrice: 3771.05,
      current_price: 3771.05,
    }));
    useAppStore.setState({ positions: initialTrades as never });

    const { host, options } = makeOptions((price: number) => (3780 - price) * 10);
    placeAll(options);
    const view = renderHook(() => useTradingChartTradeOverlayRenderer(options));
    flushFrames();

    const lineBefore = host.querySelector<HTMLElement>('.rtx-trade-level-line--entry')!;
    const barBefore = controls(host)[0]!;
    const axisBefore = host.querySelector<HTMLElement>('.rtx-trade-axis-price-badge')!;
    expect(lineBefore).not.toBeNull();
    expect(barBefore.dataset.clusterCount).toBe('10');
    expect(lineBefore.style.display).toBe('block');
    expect(barBefore.style.display).toBe('block');

    // Add 5 new trades including one ABOVE the previous highest anchor price (3771.25 > 3771.09).
    // The existing horizontal line, cluster bar, and axis badge must update IN PLACE
    // (same DOM identities, never removed, never toggled back to display:none).
    const nextTrades = [
      ...initialTrades,
      ...Array.from({ length: 5 }, (_, j) => position(10 + j, {
        side: 'BUY',
        volume: 0.01,
        quantity: 0.01,
        openPrice: 3771.15 + j * 0.02,
        price_open: 3771.15 + j * 0.02,
        open_price: 3771.15 + j * 0.02,
        currentPrice: 3771.05,
        current_price: 3771.05,
      })),
    ];
    act(() => { useAppStore.setState({ positions: nextTrades as never }); });
    // Run ONLY the render frame (before placementFrame fires) to prove zero hidden/blink frame!
    const renderFrame = frames.shift()!;
    renderFrame(16);

    expect(lineBefore.isConnected).toBe(true);
    expect(barBefore.isConnected).toBe(true);
    expect(axisBefore.isConnected).toBe(true);
    expect(lineBefore.style.display).toBe('block');
    expect(barBefore.style.display).toBe('block');
    expect(host.querySelectorAll('.rtx-trade-level-line--entry')).toHaveLength(1);
    expect(barBefore.dataset.clusterCount).toBe('15');
    expect(barBefore.querySelector('.rtx-trade-cluster-count')?.textContent).toBe('(x15)');
    expect(barBefore.querySelector('.rtx-trade-chip--volume')?.textContent).toContain('0.01');
    expect(axisBefore.textContent).toContain('3,771.23');

    flushFrames();
    expect(host.querySelector<HTMLElement>('.rtx-trade-level-line--entry')).toBe(lineBefore);
    expect(controls(host)[0]).toBe(barBefore);
    expect(host.querySelector<HTMLElement>('.rtx-trade-axis-price-badge')).toBe(axisBefore);
    view.unmount();
  });

  it('keeps different lot sizes on separate horizontal lines across positions, pending orders, and SL/TP levels while grouping identical lots', () => {
    // Reproduces 2x BUY 0.01 + 1x BUY 30.00 near the same price while zoomed out.
    useAppStore.setState({
      positions: [
        position(0, { id: 40769145, ticket: 40769145, side: 'BUY', volume: 0.01, quantity: 0.01, openPrice: 47224.52, price_open: 47224.52, open_price: 47224.52, sl: 47100, tp: 47400 }),
        position(1, { id: 40769147, ticket: 40769147, side: 'BUY', volume: 0.010000000000000002, quantity: 0.010000000000000002, openPrice: 47222.0, price_open: 47222.0, open_price: 47222.0, sl: 47100, tp: 47400 }),
        position(2, { id: 40769153, ticket: 40769153, side: 'BUY', volume: 30, quantity: 30, openPrice: 47200.39, price_open: 47200.39, open_price: 47200.39, sl: 47100, tp: 47400 }),
      ] as never,
      orders: [
        { id: 50001, ticket: 50001, symbol: SYMBOL, side: 'BUY', type: 'buy_limit', volume: 0.01, price: 46800.0, sl: 46700, tp: 46950, status: 'pending' },
        { id: 50002, ticket: 50002, symbol: SYMBOL, side: 'BUY', type: 'buy_limit', volume: 0.01, price: 46801.0, sl: 46700, tp: 46950, status: 'pending' },
        { id: 50003, ticket: 50003, symbol: SYMBOL, side: 'BUY', type: 'buy_limit', volume: 5, price: 46802.0, sl: 46700, tp: 46950, status: 'pending' },
      ] as never,
    });
    const { host, view } = makeMounted((price: number) => (47500 - price) * 0.2);

    // Entry bars: 2 position bars (BUY 0.02 x2 cluster + BUY 30 singleton) + 2 pending bars (BUY LIMIT 0.02 x2 cluster + BUY LIMIT 5 singleton) = 4 total.
    const entryBars = controls(host);
    expect(entryBars).toHaveLength(4);
    expect(host.querySelectorAll('.rtx-trade-level-line--entry')).toHaveLength(4);

    const clusteredEntryBars = entryBars.filter(bar => bar.classList.contains('rtx-trade-controls--cluster'));
    const singleEntryBars = entryBars.filter(bar => !bar.classList.contains('rtx-trade-controls--cluster'));
    expect(clusteredEntryBars).toHaveLength(2);
    expect(singleEntryBars).toHaveLength(2);
    expect(clusteredEntryBars.every(bar => bar.dataset.clusterCount === '2')).toBe(true);
    expect(singleEntryBars.map(bar => bar.querySelector('.rtx-trade-chip--volume')?.textContent?.replace(/\s+/g, ' ').trim()).sort()).toEqual(['BUY 30', 'BUY LIMIT 5']);

    // SL bars: 2 position SL bars (SL x2 for 0.01 + standalone SL for 30) + 2 pending SL bars (SL x2 for 0.01 + standalone SL for 5) = 4 total.
    const slBars = Array.from(host.querySelectorAll<HTMLElement>('.rtx-trade-controls--sl'));
    expect(slBars).toHaveLength(4);
    const clusteredSlBars = slBars.filter(bar => bar.classList.contains('rtx-trade-controls--cluster'));
    expect(clusteredSlBars).toHaveLength(2);
    expect(clusteredSlBars.every(bar => bar.dataset.clusterCount === '2')).toBe(true);
    const posSlCluster = clusteredSlBars.find(bar => (bar.dataset.clusterTradeKeys ?? '').includes('trade:40769145'))!;
    expect(posSlCluster).toBeDefined();
    expect(posSlCluster.dataset.clusterTradeKeys?.split(',').sort()).toEqual(['trade:40769145', 'trade:40769147']);
    expect(posSlCluster.dataset.clusterTradeKeys).not.toContain('trade:40769153');

    // TP bars: 2 position TP bars (TP x2 for 0.01 + standalone TP for 30) + 2 pending TP bars (TP x2 for 0.01 + standalone TP for 5) = 4 total.
    const tpBars = Array.from(host.querySelectorAll<HTMLElement>('.rtx-trade-controls--tp'));
    expect(tpBars).toHaveLength(4);
    const clusteredTpBars = tpBars.filter(bar => bar.classList.contains('rtx-trade-controls--cluster'));
    expect(clusteredTpBars).toHaveLength(2);
    const posTpCluster = clusteredTpBars.find(bar => (bar.dataset.clusterTradeKeys ?? '').includes('trade:40769145'))!;
    expect(posTpCluster).toBeDefined();
    expect(posTpCluster.dataset.clusterTradeKeys?.split(',').sort()).toEqual(['trade:40769145', 'trade:40769147']);
    expect(posTpCluster.dataset.clusterTradeKeys).not.toContain('trade:40769153');
    view.unmount();

    // Adding a second BUY 30.00 groups the two 30-lot trades into BUY 60 (x2), still separate from BUY 0.02 (x2).
    useAppStore.setState({
      positions: [
        position(0, { id: 40769145, ticket: 40769145, side: 'BUY', volume: 0.01, quantity: 0.01, openPrice: 47224.52, price_open: 47224.52, open_price: 47224.52 }),
        position(1, { id: 40769147, ticket: 40769147, side: 'BUY', volume: 0.01, quantity: 0.01, openPrice: 47222.0, price_open: 47222.0, open_price: 47222.0 }),
        position(2, { id: 40769153, ticket: 40769153, side: 'BUY', volume: 30, quantity: 30, openPrice: 47200.39, price_open: 47200.39, open_price: 47200.39 }),
        position(3, { id: 40769154, ticket: 40769154, side: 'BUY', volume: 30, quantity: 30, openPrice: 47199.5, price_open: 47199.5, open_price: 47199.5 }),
      ] as never,
      orders: [] as never,
    });
    const mounted2 = makeMounted((price: number) => (47500 - price) * 0.2);
    const twoLotClusters = controls(mounted2.host);
    expect(twoLotClusters).toHaveLength(2);
    expect(twoLotClusters.every(bar => bar.classList.contains('rtx-trade-controls--cluster'))).toBe(true);
    expect(twoLotClusters.every(bar => bar.dataset.clusterCount === '2')).toBe(true);
    expect(twoLotClusters.map(bar => bar.querySelector('.rtx-trade-side-label')?.textContent?.trim())).toEqual(['BUY', 'BUY']);
    expect(twoLotClusters.map(bar => bar.querySelector('.rtx-trade-cluster-count')?.textContent?.trim())).toEqual(['(x2)', '(x2)']);
    expect(
      twoLotClusters.map(bar => bar.querySelector('.rtx-trade-chip--volume')?.textContent?.replace(/\s+/g, '').trim()).sort(),
    ).toEqual(['BUY0.01', 'BUY30']);
    mounted2.view.unmount();
  });

  it('clears active position overlays and missing-trade grace retention immediately on logout', () => {
    const { host, options } = makeOptions();
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '200018',
      positions: [position(0, { id: 40769145, ticket: 40769145 }), position(1, { id: 40769147, ticket: 40769147 })] as never,
      orders: [] as never,
      trades: [] as never,
    });
    let scope = 'authenticated|200018|orrnn|https://broker.example';
    const view = renderHook(
      ({ sessionScope }) => useTradingChartTradeOverlayRenderer({ ...options, brokerAccountSessionScope: sessionScope }),
      { initialProps: { sessionScope: scope } },
    );
    flushFrames();

    expect(controls(host).length).toBeGreaterThan(0);
    expect(options.activeTradeSnapshotsRef.current.size).toBe(2);

    // Logout: clear store auth + positions and transition scope to anonymous guest.
    // Open trades must vanish immediately rather than entering pendingMissingActiveTradesRef.
    act(() => {
      useAppStore.setState({
        isAuthenticated: false,
        accountId: null,
        positions: [] as never,
        orders: [] as never,
        trades: [] as never,
      });
    });
    flushFrames();
    scope = 'anonymous||orrnn|https://broker.example';
    view.rerender({ sessionScope: scope });
    flushFrames();

    expect(controls(host)).toHaveLength(0);
    expect(options.activeTradeSnapshotsRef.current.size).toBe(0);
    expect(options.pendingMissingActiveTradesRef.current.size).toBe(0);
    expect(options.optimisticClosedTradeSnapshotsRef.current.size).toBe(0);
    expect(options.tradeMissingGraceTimerRef.current).toBeNull();
    view.unmount();
  });

  function makeMounted(priceToCoordinateImpl?: (price: number) => number | null) {
    const { host, options } = makeOptions(priceToCoordinateImpl);
    const view = renderHook(() => useTradingChartTradeOverlayRenderer(options));
    flushFrames();
    return { host, options, view };
  }
});
