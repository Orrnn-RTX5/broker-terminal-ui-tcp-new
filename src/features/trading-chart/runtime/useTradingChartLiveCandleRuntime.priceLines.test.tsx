import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as accountSpreadMarkup from '../../../services/accountSpreadMarkup';
import { binaryTcpMarketStream, type DecodedBinaryTick } from '../../../services/binaryTcpMarketStream';
import { candleAggregationService } from '../../../services/candleAggregationService';
import type { LiveTick } from '../../../services/liveTickDispatcher';
import type { Candle } from '../../../types/chart';
import { getTimeframePeriodSeconds } from '../../../utils/timeframeBoundary';
import { useTradingChartLiveCandleRuntime } from './useTradingChartLiveCandleRuntime';

// Web ingest is onQuoteSnapshot. Desktop onDirectChartTick has its own cases below.
const desktopTarget = vi.hoisted(() => ({ value: false }));
const transport = vi.hoisted(() => ({
  quoteHandlers: [] as Array<(tick: LiveTick) => void>,
  directListeners: [] as Array<(tick: DecodedBinaryTick) => void>,
}));

vi.mock('../../../services/chartDataService', () => ({
  chartDataService: { subscribeCandles: () => ({ close: vi.fn() }) },
}));
vi.mock('../../../services/quoteSocketManager', () => ({
  getQuoteSocketManager: () => ({
    onQuoteSnapshot: (_symbol: string, handler: (tick: LiveTick) => void) => {
      transport.quoteHandlers.push(handler);
      return () => {
        transport.quoteHandlers = transport.quoteHandlers.filter(entry => entry !== handler);
      };
    },
  }),
}));
vi.mock('../../../store/useAppStore', () => ({ useAppStore: { getState: () => ({ ticks: {} }) } }));
vi.mock('../../../config/backendTarget.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../config/backendTarget.js')>(),
  isDesktopBackendTarget: () => desktopTarget.value,
}));

type Options = Parameters<typeof useTradingChartLiveCandleRuntime>[0];
const ref = <T,>(current: T) => ({ current });
const currentTime = 1_788_240_000;
const createOptions = (): Options => ({
  symbol: 'BTCUSD', timeframe: 'M1', authToken: 'account-a-token',
  brokerAccountSessionScope: 'account-a',
  chartSelectionPresentationKey: 'account-a:BTCUSD:M1',
  chartSelectionPresentationRef: ref({ selectionKey: 'account-a:BTCUSD:M1', livePaintAllowed: true }),
  visibleRuntime: { history: true, status: true, quote: true, candle: true, interval: true, overlay: true },
  isActive: true, isActiveRef: ref(true), isDisposedRef: ref(false), isRebuildingRef: ref(false),
  liveMarketDataFrozenRef: ref(false), isChartInteractionActiveRef: ref(false),
  initialHistoryLoadPendingRef: ref(false),
  brokerTimeOffsetSecRef: ref(0), synchronizedMarketClockRef: ref(null),
  prevTimeframeRef: ref('M1'), candlesRef: ref([]),
  currentCandleRef: ref<Candle>({ time: currentTime, open: 100, high: 102, low: 99, close: 100, volume: 10 }),
  liveCandleMutationGenerationByTimeRef: ref(new Map()), liveCandleMutationGenerationRef: ref(0),
  postInteractionCallbacksRef: ref({}), postInteractionCoordinatorRef: ref(null),
  seriesRef: ref({ update: vi.fn() }), chartRef: ref(null), volumeRef: ref(null),
  chartSettingsRef: ref({ chartShift: false, chartAutoScroll: false, showTickVolumes: true }),
  prevChartTypeRef: ref('candlestick'), lastRenderedCandlesRef: ref([]),
  drawingRuntimeContextRef: ref({ contextId: 'chart-a', symbol: 'BTCUSD', timeframe: 'M1' }),
  drawingRenderFrameRef: ref(1), drawingRenderSettledFrameRef: ref(1),
  updateLegendDOM: vi.fn(), repaintLivePriceOverlayFromCurrentPrice: vi.fn(),
  flushPostInteractionWork: vi.fn(),
  hasDisplayedHistoryRef: ref(true), protectedDisplayedHistoryRef: ref([]),
  lastAcceptedQuoteRef: ref(null), incompatibleQuoteCountRef: ref(0),
  activeTradeSnapshotsRef: ref(new Map()), tradeLevelCrossRefreshPendingRef: ref(new Set()),
  getSynchronizedChartMarketNowMs: () => (currentTime + 10) * 1000,
  synchronizeChartMarketClock: vi.fn(),
  validateRenderedCandlesAgainstLivePrice: vi.fn(() => true), isLivePriceSafeForCandles: vi.fn(() => true),
  syncSupplementalPriceLines: vi.fn(), setApiError: vi.fn(), discardRetainedPublicChartSurface: vi.fn(),
  scheduleBoundaryTimerRef: ref(null),
} as unknown as Options);

const quote = (overrides: Partial<LiveTick> = {}): LiveTick => ({
  symbol: 'BTCUSD', bid: 101, ask: 101.2, timestamp: currentTime + 10,
  ...overrides,
} as LiveTick);
// cfcdfec: ingest is event-driven. The model updates on the callback; ASK/LAST paint on the next VSync frame.
const emitQuote = (tick: LiveTick): void => {
  act(() => {
    for (const handler of transport.quoteHandlers) handler(tick);
  });
};
const directTick = (overrides: Partial<DecodedBinaryTick> = {}): DecodedBinaryTick => ({
  symbol: 'BTCUSD',
  bid: 101,
  ask: 101.2,
  spread: 0.2,
  timestamp: currentTime + 10,
  sourceTimestamp: currentTime + 10,
  sequence: 1,
  ...overrides,
});
const emitDirectTick = (tick: DecodedBinaryTick): void => {
  act(() => {
    for (const listener of transport.directListeners) listener(tick);
  });
};
// Paint is requestAnimationFrame. One frame flushes it. The 100ms watchdog is not this path.
const flushLivePaint = (): void => {
  act(() => { vi.advanceTimersToNextFrame(); });
};
const pollQuote = (tick: LiveTick, symbol = tick.symbol): void => {
  window.rtxTickCache.set(symbol, tick);
  emitQuote(tick);
  flushLivePaint();
};

let previousTickCache: Window['rtxTickCache'];
beforeEach(() => {
  vi.useFakeTimers();
  desktopTarget.value = false;
  transport.quoteHandlers = [];
  transport.directListeners = [];
  vi.spyOn(binaryTcpMarketStream, 'onDirectChartTick').mockImplementation((_symbol, listener) => {
    transport.directListeners.push(listener);
    return () => {
      transport.directListeners = transport.directListeners.filter(entry => entry !== listener);
    };
  });
  previousTickCache = window.rtxTickCache;
  window.rtxTickCache = new Map();
  candleAggregationService.getSymbols().forEach(symbol => candleAggregationService.clearSymbol(symbol));
});
afterEach(() => {
  window.rtxTickCache = previousTickCache;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('validated quote price-line painting', () => {
  const localBoundaryEpochSec = (year: number, month: number, day: number, stepSeconds: number): [number, number] => {
    const localMidnightSec = Math.floor(new Date(year, month - 1, day, 0, 0, 0, 0).getTime() / 1000);
    const alignedNext = Math.ceil(localMidnightSec / stepSeconds) * stepSeconds;
    return [alignedNext - stepSeconds, alignedNext];
  };

  it.each([
    ['M1', ...localBoundaryEpochSec(2026, 10, 7, 60), 0],
    ['M5', ...localBoundaryEpochSec(2026, 10, 7, 5 * 60), 0],
    ['M15', ...localBoundaryEpochSec(2026, 10, 7, 15 * 60), 0],
    ['M30', ...localBoundaryEpochSec(2026, 10, 7, 30 * 60), 0],
    ['H1', ...localBoundaryEpochSec(2026, 10, 7, 60 * 60), 0],
    ['H4', ...localBoundaryEpochSec(2026, 10, 5, 4 * 60 * 60), 0],
    ['D1', Date.parse('2026-10-31T00:00:00Z') / 1000, Date.parse('2026-11-01T00:00:00Z') / 1000, 0],
    ['W1', Date.parse('2026-12-28T00:00:00Z') / 1000, Date.parse('2027-01-04T00:00:00Z') / 1000, 0],
    ['MN', Date.parse('2026-12-01T00:00:00Z') / 1000, Date.parse('2027-01-01T00:00:00Z') / 1000, 0],
    ['D1', Date.parse('2026-10-30T22:00:00Z') / 1000, Date.parse('2026-10-31T22:00:00Z') / 1000, 7200],
  ] as const)('rebuilds separators once when a live %s quote opens a new period', (timeframe, previousSec, nextSec, offset) => {
    const options = createOptions();
    options.timeframe = timeframe;
    options.prevTimeframeRef.current = timeframe;
    options.prevSymbolRef = ref('BTCUSD');
    options.brokerTimeOffsetSecRef.current = offset;
    options.currentCandleRef.current!.time = previousSec;
    options.chartRef = ref({} as NonNullable<Options['chartRef']['current']>);
    options.autoScrollEnabledRef = ref(false);
    options.requestChartDataRender = vi.fn();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    const timestamp = nextSec;
    pollQuote(quote({ timestamp }));
    expect(options.currentCandleRef.current?.time).toBe(timestamp);
    expect(options.seriesRef.current!.update).toHaveBeenCalled();
    expect(options.requestChartDataRender).toHaveBeenCalledExactlyOnceWith({ reason: 'market-gap-refresh' });
    pollQuote(quote({ timestamp: timestamp + 1, bid: 101.1 }));
    expect(options.requestChartDataRender).toHaveBeenCalledOnce();
    view.unmount();
  });

  it.each([
    { name: 'rendered candle scale', guard: 'validateRenderedCandlesAgainstLivePrice' },
    { name: 'live price safety', guard: 'isLivePriceSafeForCandles' },
  ] as const)('does not paint ASK or LAST when the $name guard rejects a quote', ({ guard }) => {
    const options = createOptions();
    vi.mocked(options[guard]).mockReturnValue(false);
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    pollQuote(quote());
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    expect(options.currentCandleRef.current?.close).toBe(100);
    // cfcdfec: a scale or safety rejection returns before the candle update and no longer calls setApiError.
    expect(options.setApiError).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each([NaN, Infinity, 0, -1, undefined])(
    'does not paint ASK or LAST for an invalid source timestamp %s', timestamp => {
      const options = createOptions();
      const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
      pollQuote(quote({ timestamp }));
      expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
      expect(options.currentCandleRef.current?.close).toBe(100);
      view.unmount();
    },
  );

  it('rejects a malformed source timestamp even when the receipt timestamp is valid', () => {
    const options = createOptions();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    pollQuote(quote({ sourceTimestamp: NaN }));
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    expect(options.currentCandleRef.current?.close).toBe(100);
    view.unmount();
  });

  it('does not paint an ASK line for a quote without a valid raw price', () => {
    const options = createOptions();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    pollQuote(quote({ bid: NaN, ask: NaN }));
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    expect(options.liveCandleMutationGenerationRef.current).toBe(0);
    view.unmount();
  });

  it.each([1, 1000])('ignores a late quote with a timestamp in seconds multiplied by %s', factor => {
    const options = createOptions();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    pollQuote(quote({ sourceTimestamp: (currentTime - 1) * factor, ask: 110 }));
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    expect(options.currentCandleRef.current?.close).toBe(100);
    expect(options.liveCandleMutationGenerationRef.current).toBe(0);
    pollQuote(quote({ sourceTimestamp: (currentTime + 10) * factor }));
    expect(options.syncSupplementalPriceLines).toHaveBeenCalledExactlyOnceWith(101.2, 101);
    expect(options.currentCandleRef.current?.close).toBe(101);
    view.unmount();
  });

  it('paints the executable ASK and raw LAST only for an accepted current quote', () => {
    const options = createOptions();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    pollQuote(quote({ bid: 100.9, ask: 101.3, rawBid: 101, rawAsk: 101.2 }));
    expect(options.syncSupplementalPriceLines).toHaveBeenCalledExactlyOnceWith(101.3, 101);
    expect(options.currentCandleRef.current?.close).toBe(101);
    expect(options.liveCandleMutationGenerationRef.current).toBe(1);
    view.unmount();
  });

  it('paints desktop markup as the executable ASK and the binary tick bid as the raw LAST', () => {
    desktopTarget.value = true;
    const widen = vi.spyOn(accountSpreadMarkup, 'applyAccountSpreadMarkup').mockImplementation((
      _symbol,
      quote,
    ) => ({ ...quote, bid: 100.9, ask: 101.3 }));
    const options = createOptions();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    expect(transport.directListeners).toHaveLength(1);
    expect(transport.quoteHandlers).toHaveLength(0);
    const tick = directTick({ bid: 101, ask: 101.2, sequence: 4 });
    emitDirectTick(tick);
    flushLivePaint();
    expect(widen).toHaveBeenCalledWith('BTCUSD', expect.objectContaining({ bid: 101, ask: 101.2 }));
    expect(options.syncSupplementalPriceLines).toHaveBeenCalledExactlyOnceWith(101.3, 101);
    expect(options.currentCandleRef.current?.close).toBe(101);
    view.unmount();
  });

  it('treats a NaN desktop source timestamp as missing and paints the receipt timestamp', () => {
    desktopTarget.value = true;
    const options = createOptions();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    expect(transport.directListeners).toHaveLength(1);
    emitDirectTick(directTick({ sourceTimestamp: Number.NaN, timestamp: currentTime + 10, bid: 101, ask: 101.2 }));
    flushLivePaint();
    expect(options.syncSupplementalPriceLines).toHaveBeenCalledExactlyOnceWith(101.2, 101);
    expect(options.currentCandleRef.current?.close).toBe(101);
    emitDirectTick(directTick({
      sourceTimestamp: currentTime - 5,
      timestamp: currentTime + 10,
      bid: 104,
      ask: 104.2,
      sequence: 2,
    }));
    flushLivePaint();
    expect(options.syncSupplementalPriceLines).toHaveBeenCalledOnce();
    expect(options.currentCandleRef.current?.close).toBe(101);
    view.unmount();
  });

  it('holds ASK and LAST behind the selection gate and paints them after history opens it', () => {
    const options = createOptions();
    options.chartSelectionPresentationRef.current.livePaintAllowed = false;
    options.requestChartDataRender = vi.fn();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    // cfcdfec: the model commits on the tick. ASK/LAST stay queued until the VSync frame, so the gate can open first.
    emitQuote(quote());
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    expect(options.currentCandleRef.current?.close).toBe(101);
    options.chartSelectionPresentationRef.current.livePaintAllowed = true;
    flushLivePaint();
    expect(options.syncSupplementalPriceLines).toHaveBeenCalledExactlyOnceWith(101.2, 101);
    expect(options.liveCandleMutationGenerationRef.current).toBe(1);
    view.unmount();
  });

  it('rejects a pending quote when the newly committed baseline has a different price scale', () => {
    const options = createOptions();
    options.chartSelectionPresentationRef.current.livePaintAllowed = false;
    options.requestChartDataRender = vi.fn();
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    // cfcdfec parks supplemental lines when the gate is closed. The next VSync rechecks them; nothing polls.
    emitQuote(quote());
    flushLivePaint();
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    vi.mocked(options.validateRenderedCandlesAgainstLivePrice).mockReturnValue(false);
    options.chartSelectionPresentationRef.current.livePaintAllowed = true;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    flushLivePaint();
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    expect(options.validateRenderedCandlesAgainstLivePrice).toHaveBeenCalledTimes(2);
    expect(options.liveCandleMutationGenerationRef.current).toBe(1);
    view.unmount();
  });

  it('discards the retained public surface before clearing mismatched sparse H1 data', () => {
    const options = createOptions();
    options.timeframe = 'H1';
    options.prevTimeframeRef.current = 'H1';
    options.chartSelectionPresentationKey = 'account-a:BTCUSD:H1';
    options.chartSelectionPresentationRef.current = {
      selectionKey: options.chartSelectionPresentationKey, livePaintAllowed: false,
    };
    options.hasDisplayedHistoryRef.current = false;
    options.candlesRef.current = [{ ...options.currentCandleRef.current! }];
    vi.mocked(options.validateRenderedCandlesAgainstLivePrice).mockReturnValue(false);
    options.restoreProtectedDisplayedHistory = vi.fn(() => false);
    options.resetLiveQuotePriceGuard = vi.fn();
    options.cancelQueuedChartRender = vi.fn();
    options.clearPeriodSeparators = vi.fn();
    options.hideLivePriceOverlay = vi.fn();
    options.requestChartDataRender = vi.fn();
    options.prevPriceRef = ref(null);
    options.renderedPriceReferenceRef = ref(null);
    options.periodSeparatorsRef = ref([]);
    options.firstRenderedCandleTimeRef = ref(null);
    options.resetVisibleRangeOnNextDataRef = ref(false);
    options.leftVisibleTimeRef = ref(null);
    options.lastVisibleLogicalRangeRef = ref(null);
    options.lastStoreCandleSecRef = ref(0);
    const setData = vi.fn();
    options.seriesRef.current!.setData = setData;
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));
    for (let index = 0; index < 3; index += 1) {
      pollQuote(quote({ timestamp: currentTime + 10 + index }));
    }
    expect(options.discardRetainedPublicChartSurface).toHaveBeenCalledOnce();
    expect(setData).toHaveBeenCalledExactlyOnceWith([]);
    expect(vi.mocked(options.discardRetainedPublicChartSurface).mock.invocationCallOrder[0])
      .toBeLessThan(setData.mock.invocationCallOrder[0]);
    expect(options.syncSupplementalPriceLines).not.toHaveBeenCalled();
    expect(options.hideLivePriceOverlay).toHaveBeenCalledOnce();
    view.unmount();
    warning.mockRestore();
  });

  it('moves the live price line and updates the forming candle across all timeframes without remounting', () => {
    const options = createOptions();
    const timeframes = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN'] as const;
    const baseTimestamp = Date.parse('2026-10-07T10:30:00Z') / 1000;

    const bindCallbacksForSelectionKey = (selectionKey: string) => {
      const canPaint = () => {
        const gate = options.chartSelectionPresentationRef.current;
        return gate.selectionKey === selectionKey && gate.livePaintAllowed;
      };
      options.repaintLivePriceOverlayFromCurrentPrice = vi.fn(() => {
        if (!canPaint()) return;
      });
      options.syncSupplementalPriceLines = vi.fn<(askPrice: number, lastPrice: number) => void>(() => {
        if (!canPaint()) return;
      });
    };

    bindCallbacksForSelectionKey(options.chartSelectionPresentationKey);
    const view = renderHook(() => useTradingChartLiveCandleRuntime(options));

    timeframes.forEach((tf, index) => {
      const selectionKey = `account-a:BTCUSD:${tf}`;
      options.timeframe = tf;
      options.prevTimeframeRef.current = tf;
      options.chartSelectionPresentationKey = selectionKey;
      options.chartSelectionPresentationRef.current = {
        selectionKey,
        livePaintAllowed: true,
      };
      const bucketStart = getTimeframePeriodSeconds(baseTimestamp, tf, 0)!.startTime;
      const seededCandle: Candle = {
        time: bucketStart,
        open: 100,
        high: 102,
        low: 99,
        close: 100,
        volume: 10,
        closed: true,
      };
      options.currentCandleRef.current = { ...seededCandle };
      options.candlesRef.current = [{ ...seededCandle }];
      bindCallbacksForSelectionKey(selectionKey);
      (options.seriesRef.current!.update as ReturnType<typeof vi.fn>).mockClear();

      view.rerender();

      const liveBid = 103 + index;
      const liveAsk = liveBid + 0.4;
      pollQuote(quote({
        bid: liveBid,
        ask: liveAsk,
        timestamp: baseTimestamp + 10 + index,
      }));

      expect(options.repaintLivePriceOverlayFromCurrentPrice).toHaveBeenCalled();
      expect(options.syncSupplementalPriceLines).toHaveBeenCalledWith(liveAsk, liveBid);
      expect(options.currentCandleRef.current).toMatchObject({
        time: bucketStart,
        open: 100,
        high: liveBid,
        low: 99,
        close: liveBid,
        closed: false,
      });
      expect(options.candlesRef.current.at(-1)).toMatchObject({
        time: bucketStart,
        close: liveBid,
        high: liveBid,
        closed: false,
      });
      expect(options.seriesRef.current!.update).toHaveBeenCalledWith(
        expect.objectContaining({
          time: bucketStart,
          open: 100,
          high: liveBid,
          low: 99,
          close: liveBid,
        }),
      );
    });

    view.unmount();
  });
});
