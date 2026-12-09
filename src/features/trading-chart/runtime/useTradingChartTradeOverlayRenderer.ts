import { useRef, type RefObject } from 'react';
import type { IChartApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { useActiveChartRuntimeEffect } from '../../../hooks/useActiveChartRuntimeEffect';
import type { TradingChartVisibleRuntime } from '../../../hooks/useTradingChartVisibleRuntime';
import { getPositionsAuthoritativeSeq, isConfirmedClosedBySnapshot, isPositionMarkedClosed, useAppStore } from '../../../store/useAppStore';
import {
  clampChartOpacityPercent,
  defaultChartProperties,
  getChartPropertiesForSymbol,
  useChartSettingsStore,
} from '../../../store/useChartSettingsStore';
import { getChartObjectState, useChartObjectStateStore } from '../../../store/useChartObjectStateStore';
import { getTradeHistoryExecutionSide, getTradeHistoryMarkerPrice } from '../../../utils/chartTradeHistoryPresentation';
import { getSharedChartTrade } from '../../../utils/tradeShareLink';
import { getTradeHistoryTimeRange, isTradeHistoryInTimeRange } from '../../../utils/tradeHistoryViewport';
import { getTimeframeSeconds, type Timeframe as AggTimeframe } from '../../../services/candleAggregationService';
import {
  buildClosedTradeHistorySnapshots,
  filterActiveTradeKeysForHistory,
  forgetTradeOverlayOptimisticClosedSnapshot,
  getTradeOverlayOptimisticClosedSnapshots,
  getTradeOverlayRedrawDecision,
  resolveStableTradeEntryPrice,
  resolveStableTradeEntryTime,
  shouldKeepMissingActiveTradeOverlay,
  shouldUseClosedTradeHistorySnapshot,
  type TradeOverlayHistoryRow,
} from '../../../services/tradeOverlayHistory';
import type { Candle, Timeframe, TradingViewChartTheme } from '../../../types/chart';
import type { ChartPostInteractionCoordinator } from '../../../utils/chartPostInteractionCoordinator';
import {
  TRADE_LEVEL_OVERRIDES_STORAGE_KEY,
  TRADE_MISSING_POSITION_GRACE_MS,
  type TradeSide,
} from '../presentation/tradeOverlayPresentation';
import {
  clusterClosedTradeSegmentsByScreen2D,
  clusterTradeItemsByScreenY,
  clusterTradePointsByScreen2D,
  formatTradeLotGroupKey,
  type ClusterClosedTradeSegmentsResult,
  type ClusterTradeItemsResult,
  type ClusterTradePoints2DResult,
  type TradePoint2DCluster,
} from '../presentation/tradeOverlayClustering';
import { createTradeOverlayModelRuntime } from './createTradeOverlayModelRuntime';
import { createTradeOverlayDomRuntime, type EntryClusterOverlayHandle } from './createTradeOverlayDomRuntime';
import { bindTradeOverlayRuntimeSubscriptions } from './bindTradeOverlayRuntimeSubscriptions';
import {
  capRecentHistoryTrades,
  hashString32,
  reconcileHistoryOverlayNodes,
  type HistoryOverlayDesiredTrade,
  type HistoryOverlayEntries,
} from './tradeHistoryOverlayReconcile';
import {
  getEntryLineColor,
  getFrozenEntryTimeKey,
  TRADE_BUY_COLOR,
  TRADE_SELL_COLOR,
} from './tradeOverlayRuntimeConstants';
import type {
  ActiveTradeSnapshot,
  ClosedTradeSnapshot,
  OverlayNodeData,
  TradeLevelModifyRequestId,
  TradeLevelOverride,
  TradeOverlayLayer,
  TradePositionRecord,
} from './tradeRuntimeContracts';

const TRADE_HISTORY_PRESENTATION_VERSION = 'visibility-v25-mt5-clamped-arrows';

interface UseTradingChartTradeOverlayRendererOptions {
  activeOverlayNodeDataRef: RefObject<OverlayNodeData[]>;
  activeOverlayNodesRef: RefObject<HTMLElement[]>;
  activeTradeSnapshotsRef: RefObject<Map<string, ActiveTradeSnapshot>>;
  brokerAccountSessionScope: string;
  brokerTimeOffsetSec: number;
  candlesRef: RefObject<Candle[]>;
  chartRef: RefObject<IChartApi | null>;
  chartThemeRef: RefObject<TradingViewChartTheme>;
  clearFrozenEntryTime: (tradeKey: number | string) => void;
  clearStableActiveMarkerTime: (tradeKey: number | string) => void;
  clearTradeOverlayLayer: (layer: TradeOverlayLayer) => void;
  clearTradeOverlayVisualRuntime: () => void;
  closeSuppressedTradeKeysRef: RefObject<Map<string, number>>;
  clusteredLevelKeysRef?: RefObject<Set<string>>;
  currentCandleRef: RefObject<Candle | null>;
  drawingRuntimeContextRef: RefObject<{ contextId: string; accountScope?: string; symbol: string; timeframe: Timeframe }>;
  frozenEntryPricesRef: RefObject<Map<number | string, number>>;
  frozenEntryTimesRef: RefObject<Map<number | string, number>>;
  getNearestCandleByTime: (time: number, maxDistanceSeconds?: number) => Candle | null;
  historyOverlayNodeDataRef: RefObject<OverlayNodeData[]>;
  historyOverlayNodesRef: RefObject<HTMLElement[]>;
  hydrateTradeLevelOverrides: () => void;
  isActiveRef: RefObject<boolean>;
  isChartInteractionActiveRef: RefObject<boolean>;
  isChartSurfaceLight: () => boolean;
  isDisposedRef: RefObject<boolean>;
  isLivePriceSafeForCandles: (price: number) => boolean;
  lastRenderedCandlesRef: RefObject<Candle[]>;
  lastActiveTradeOverlaySignatureRef: RefObject<string>;
  lastHistoryTradeOverlaySignatureRef: RefObject<string>;
  optimisticClosedTradeSnapshotsRef: RefObject<Map<string, ClosedTradeSnapshot>>;
  overlayRef: RefObject<HTMLDivElement | null>;
  pendingClosedTradeSnapshotsRef: RefObject<Map<string, ActiveTradeSnapshot>>;
  pendingMissingActiveTradesRef: RefObject<Map<string, { trade: ActiveTradeSnapshot; missingSince: number }>>;
  pendingTradeLevelModifyRequestsRef: RefObject<Map<string, TradeLevelModifyRequestId>>;
  persistTradeLevelOverrides: () => void;
  postInteractionCoordinatorRef: RefObject<ChartPostInteractionCoordinator | null>;
  prevTimeframeRef: RefObject<Timeframe>;
  resolvedPriceDigits: number | null;
  seriesRef: RefObject<ISeriesApi<SeriesType> | null>;
  stableActiveMarkerTimesRef: RefObject<Map<number | string, number>>;
  symbol: string;
  syncActiveTradeClustersRef?: RefObject<() => boolean>;
  syncHistoryTradeClustersRef?: RefObject<() => boolean>;
  timeframe: Timeframe;
  tr: <T>(source: T, values?: Record<string, unknown>) => T;
  tradeControlLiveUpdatersRef: RefObject<Array<(positionsByTicket?: ReadonlyMap<number, TradePositionRecord>) => void>>;
  tradeHistoryRefreshTimerRef: RefObject<number | null>;
  tradeLevelCrossRefreshPendingRef: RefObject<Set<string>>;
  tradeLevelLastKnownLevelsRef: RefObject<Map<string, TradeLevelOverride>>;
  tradeLevelModifyRequestSeqRef: RefObject<TradeLevelModifyRequestId>;
  tradeLevelOptimisticGraceUntilRef: RefObject<Map<string, number>>;
  tradeLevelOverridesRef: RefObject<Map<string, TradeLevelOverride>>;
  tradeMissingGraceTimerRef: RefObject<number | null>;
  tradeOverlayRafRef: RefObject<number | null>;
  updateLabelPositions: (refreshMetrics?: boolean) => void;
  visibleRuntime: TradingChartVisibleRuntime;
}

export const useTradingChartTradeOverlayRenderer = ({
  activeOverlayNodeDataRef,
  activeOverlayNodesRef,
  activeTradeSnapshotsRef,
  brokerAccountSessionScope,
  brokerTimeOffsetSec,
  candlesRef,
  chartRef,
  chartThemeRef,
  clearFrozenEntryTime,
  clearStableActiveMarkerTime,
  clearTradeOverlayLayer,
  clearTradeOverlayVisualRuntime,
  closeSuppressedTradeKeysRef,
  clusteredLevelKeysRef,
  currentCandleRef,
  drawingRuntimeContextRef,
  frozenEntryPricesRef,
  frozenEntryTimesRef,
  getNearestCandleByTime,
  historyOverlayNodeDataRef,
  historyOverlayNodesRef,
  hydrateTradeLevelOverrides,
  isActiveRef,
  isChartInteractionActiveRef,
  isChartSurfaceLight,
  isDisposedRef,
  isLivePriceSafeForCandles,
  lastRenderedCandlesRef,
  lastActiveTradeOverlaySignatureRef,
  lastHistoryTradeOverlaySignatureRef,
  optimisticClosedTradeSnapshotsRef,
  overlayRef,
  pendingClosedTradeSnapshotsRef,
  pendingMissingActiveTradesRef,
  pendingTradeLevelModifyRequestsRef,
  persistTradeLevelOverrides,
  postInteractionCoordinatorRef,
  prevTimeframeRef,
  resolvedPriceDigits,
  seriesRef,
  stableActiveMarkerTimesRef,
  symbol,
  syncActiveTradeClustersRef,
  syncHistoryTradeClustersRef,
  timeframe,
  tr,
  tradeControlLiveUpdatersRef,
  tradeHistoryRefreshTimerRef,
  tradeLevelCrossRefreshPendingRef,
  tradeLevelLastKnownLevelsRef,
  tradeLevelModifyRequestSeqRef,
  tradeLevelOptimisticGraceUntilRef,
  tradeLevelOverridesRef,
  tradeMissingGraceTimerRef,
  tradeOverlayRafRef,
  updateLabelPositions,
  visibleRuntime,
}: UseTradingChartTradeOverlayRendererOptions): void => {
  // Last authoritative positions snapshot seen by a render pass (null before the first pass).
  // Hook-level ref: the render pass runs inside the effect callback, where hooks are not allowed.
  const lastAuthoritativePositionsSeqRef = useRef<number | null>(null);
  const previousBrokerAccountSessionScopeRef = useRef<string | null>(null);
  useActiveChartRuntimeEffect(visibleRuntime.overlay, () => {
    if (isDisposedRef.current || !seriesRef.current || !chartRef.current || !symbol) return;

    const isAnonymousAccountScope = brokerAccountSessionScope.startsWith('anonymous|');
    const previousScope = previousBrokerAccountSessionScopeRef.current;
    previousBrokerAccountSessionScopeRef.current = brokerAccountSessionScope;
    const scopeChanged = previousScope !== null && previousScope !== brokerAccountSessionScope;

    if (!isAnonymousAccountScope) {
      hydrateTradeLevelOverrides();
    }

    // FIX: Trade overlays use the same opaque identity as orders and quotes.
    const normalizedChartSymbol = symbol.trim().toUpperCase();
    const digits = resolvedPriceDigits;

    const {
      queueTradeOverlayRelayout,
      normalizeUnixSeconds,
      pickPositiveNumber,
      getTradeTicketLabel,
      formatTradeLevelBadgePrice,
      resolveSymbolTick,
      mapTradeTimestampToChartTime,
      getClosedTradeLineColor,
      getLiveTrailTime,
      getActiveMarkerTimeKey,
      canResolveOverlayTime,
      getLiveTrailPrice,
      buildImmediateClosedTrade,
      buildClosedTradeFromEventSnapshot,
      mapStoredClosedTradeToChart,
      scheduleHistoryRefresh,
      getTradeLevelStateKeys,
      setTradeLevelState,
      deleteTradeLevelState,
      clearTradeLevelRuntimeState,
      clearTradeLevelRuntimeStateByKey,
      resolveTradeLevels,
      formatSignaturePrice,
      priceTolerance,
    } = createTradeOverlayModelRuntime({
      brokerTimeOffsetSec,
      candlesRef,
      chartRef,
      chartThemeRef,
      currentCandleRef,
      digits,
      getNearestCandleByTime,
      isChartInteractionActiveRef,
      isLivePriceSafeForCandles,
      pendingTradeLevelModifyRequestsRef,
      persistTradeLevelOverrides,
      postInteractionCoordinatorRef,
      prevTimeframeRef,
      stableActiveMarkerTimesRef,
      symbol,
      timeframe,
      tradeHistoryRefreshTimerRef,
      tradeLevelLastKnownLevelsRef,
      tradeLevelOptimisticGraceUntilRef,
      tradeLevelOverridesRef,
      tradeOverlayRafRef,
      updateLabelPositions,
    });

    const {
      createCollisionOffsetFactory,
      createTradeMarker,
      createClusterTradeMarker,
      createTradeHistoryLine,
      createPriceLevel,
      getLocalizedTradeTitle,
      getTradeTicket,
      addTradeAxisPriceLine,
      createEntryPriceLevels,
      createEntryControlsForTrade,
      createLevelControlsForTrade,
      createEntryClusterOverlay,
      createLevelClusterOverlay,
    } = createTradeOverlayDomRuntime({
      activeOverlayNodeDataRef,
      activeOverlayNodesRef,
      activeTradeSnapshotsRef,
      brokerAccountSessionScope,
      chartThemeRef,
      deleteTradeLevelState,
      digits,
      formatTradeLevelBadgePrice,
      getTradeLevelStateKeys,
      getTradeTicketLabel,
      historyOverlayNodeDataRef,
      historyOverlayNodesRef,
      isChartSurfaceLight,
      overlayRef,
      pendingTradeLevelModifyRequestsRef,
      persistTradeLevelOverrides,
      prevTimeframeRef,
      resolveSymbolTick,
      seriesRef,
      setTradeLevelState,
      timeframe,
      tr,
      tradeControlLiveUpdatersRef,
      tradeLevelLastKnownLevelsRef,
      tradeLevelModifyRequestSeqRef,
      tradeLevelOptimisticGraceUntilRef,
      tradeLevelOverridesRef,
    });

    const pruneCloseSuppressedTradeKeys = (now = Date.now()) => {
      closeSuppressedTradeKeysRef.current.forEach((expiresAt, key) => {
        if (expiresAt <= now) {
          closeSuppressedTradeKeysRef.current.delete(key);
        }
      });
    };

    // Closed-history snapshots are built from `rows` + the candle window only. The set of active ticket
    // keys merely hides snapshots of still-open tickets, so it is applied as a cheap filter and a newly
    // opened trade never forces a rescan of the whole closed history.
    let historyCache: {
      rows: unknown[]; candleWindow: string; all: ClosedTradeSnapshot[];
      activeKeys: string; filtered: ClosedTradeSnapshot[];
    } | undefined;
    // Keyed history nodes (ticket key -> DOM nodes) so a close only adds/removes its own nodes.
    const historyEntries: HistoryOverlayEntries = new Map();
    let lastHistoryHeader: string | undefined;
    // Keyed active nodes: `0|<first trade key>` singleton entry-price line, `1|<trade key>` singleton entry controls,
    // `c-entry|<anchor>` / `c-sl|<anchor>` / `c-tp|<anchor>` price-scale clusters, `m|<trade key>` candle entry arrows,
    // `sl|<trade key>` / `tp|<trade key>` singleton SL/TP lines & controls, `2|shared` share-link annotation.
    type ActiveOverlayItem = { key: string; build: () => void };
    type ActiveLevelMember = { trade: ActiveTradeSnapshot; price: number; levels: TradeLevelOverride };
    interface ActiveOverlayClusterModel {
      showTradeLevels: boolean;
      showTradeHistoryArrows: boolean;
      sortedActiveSnapshots: ActiveTradeSnapshot[];
      liveTradeKeys: Set<string>;
      visuallyRetainedActiveTradeKeys: Set<string>;
      tradeLevels: Map<string, TradeLevelOverride>;
      themeKey: string;
      sharedTrade: ReturnType<typeof getSharedChartTrade>;
      sharedActive: boolean;
    }
    const activeEntries: HistoryOverlayEntries = new Map();
    const activeUpdaters = new Map<string, Array<(positionsByTicket?: ReadonlyMap<number, TradePositionRecord>) => void>>();
    interface MountedEntryClusterState {
      handle: EntryClusterOverlayHandle;
      contentKey: string;
      groupKey: string;
      themeKey: string;
      anchorKey: string;
      memberKeys: Set<string>;
    }
    const mountedEntryClusters = new Map<string, MountedEntryClusterState>();
    let entryClusterRevision = 0;
    let previousEntryClusterByKey = new Map<string, string>();
    let previousSlClusterByKey = new Map<string, string>();
    let previousTpClusterByKey = new Map<string, string>();
    let previousActiveMarkerClusterByKey = new Map<string, string>();
    let lastClusterPartitionSignature = '';
    let lastActiveTransformFingerprint = '';
    let latestActiveOverlayModel: ActiveOverlayClusterModel | null = null;
    interface HistoryOverlayClusterModel {
      showAnyTradeHistoryOverlay: boolean;
      showTradeHistoryLine: boolean;
      showTradeHistoryArrows: boolean;
      tradeHistoryLineOpacity: number;
      visibleClosedTrades: ClosedTradeSnapshot[];
      themeKey: string;
    }
    let previousHistoryOpenClusterByKey = new Map<string, string>();
    let previousHistoryCloseClusterByKey = new Map<string, string>();
    let previousHistorySegmentClusterByKey = new Map<string, string>();
    let lastHistoryClusterPartitionSignature = '';
    let lastHistoryTransformFingerprint = '';
    let latestHistoryOverlayModel: HistoryOverlayClusterModel | null = null;
    const resetAccountTradeOverlayState = (clearStoredOverrides = false) => {
      activeTradeSnapshotsRef.current.clear();
      pendingMissingActiveTradesRef.current.clear();
      optimisticClosedTradeSnapshotsRef.current.clear();
      pendingClosedTradeSnapshotsRef.current.clear();
      closeSuppressedTradeKeysRef.current.clear();
      tradeLevelOverridesRef.current.clear();
      tradeLevelLastKnownLevelsRef.current.clear();
      pendingTradeLevelModifyRequestsRef.current.clear();
      tradeLevelOptimisticGraceUntilRef.current.clear();
      frozenEntryTimesRef.current.clear();
      frozenEntryPricesRef.current.clear();
      stableActiveMarkerTimesRef.current.clear();
      tradeLevelCrossRefreshPendingRef.current.clear();
      lastAuthoritativePositionsSeqRef.current = null;
      historyCache = undefined;
      historyEntries.clear();
      lastHistoryHeader = undefined;
      activeEntries.clear();
      activeUpdaters.clear();
      mountedEntryClusters.clear();
      previousEntryClusterByKey = new Map();
      previousSlClusterByKey = new Map();
      previousTpClusterByKey = new Map();
      previousActiveMarkerClusterByKey = new Map();
      lastClusterPartitionSignature = '';
      lastActiveTransformFingerprint = '';
      latestActiveOverlayModel = null;
      previousHistoryOpenClusterByKey = new Map();
      previousHistoryCloseClusterByKey = new Map();
      previousHistorySegmentClusterByKey = new Map();
      lastHistoryClusterPartitionSignature = '';
      lastHistoryTransformFingerprint = '';
      latestHistoryOverlayModel = null;
      if (clearStoredOverrides && typeof window !== 'undefined') {
        try {
          window.localStorage.removeItem(TRADE_LEVEL_OVERRIDES_STORAGE_KEY);
        } catch {
          // Ignore storage errors during session cleanup.
        }
      }
      if (tradeHistoryRefreshTimerRef.current !== null) {
        window.clearTimeout(tradeHistoryRefreshTimerRef.current);
        tradeHistoryRefreshTimerRef.current = null;
      }
      if (tradeMissingGraceTimerRef.current !== null) {
        window.clearTimeout(tradeMissingGraceTimerRef.current);
        tradeMissingGraceTimerRef.current = null;
      }
      if (tradeOverlayRafRef.current !== null) {
        window.cancelAnimationFrame(tradeOverlayRafRef.current);
        tradeOverlayRafRef.current = null;
      }
      clearTradeOverlayLayer('active');
      clearTradeOverlayLayer('history');
      clearTradeOverlayVisualRuntime();
    };
    if (scopeChanged) {
      resetAccountTradeOverlayState(true);
    }
    const projectPriceToY = (price: number): number | null => {
      if (!seriesRef.current || !Number.isFinite(price) || !(price > 0)) return null;
      try {
        const coord = seriesRef.current.priceToCoordinate(price);
        return typeof coord === 'number' && Number.isFinite(coord) ? coord : null;
      } catch {
        return null;
      }
    };
    const projectTimeToX = (time: number): number | null => {
      if (!chartRef.current || !Number.isFinite(time) || !(time > 0)) return null;
      try {
        const timeScale = chartRef.current.timeScale();
        const direct = timeScale.timeToCoordinate(time as Time);
        if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
        const nearest = getNearestCandleByTime(time);
        if (!nearest) return null;
        const fallback = timeScale.timeToCoordinate(nearest.time as Time);
        return typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : null;
      } catch {
        return null;
      }
    };
    const readHistoryTransformFingerprint = (model?: HistoryOverlayClusterModel | null): string => {
      const candles = candlesRef.current;
      const sampleCount = candles.length;
      const trades = model?.visibleClosedTrades ?? [];
      const firstTrade = trades[0];
      const lastTrade = trades.length > 0 ? trades[trades.length - 1] : undefined;
      const probePrice = (sampleCount > 0 && candles[0].close > 0)
        ? candles[0].close
        : (firstTrade && firstTrade.entryPrice > 0 ? firstTrade.entryPrice : 0);
      let logicalRangePart = 'r:n';
      try {
        const range = chartRef.current?.timeScale().getVisibleLogicalRange?.();
        if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
          logicalRangePart = `r:${range.from.toFixed(2)}:${range.to.toFixed(2)}`;
        }
      } catch {
        logicalRangePart = 'r:n';
      }
      const yA = probePrice > 0 ? projectPriceToY(probePrice) : null;
      const yB = probePrice > 0 ? projectPriceToY(probePrice * 1.1) : null;
      const candleX0 = sampleCount > 0 ? projectTimeToX(candles[0].time) : null;
      const candleX1 = sampleCount > 0 ? projectTimeToX(candles[sampleCount - 1].time) : null;
      const tradeX0 = firstTrade ? projectTimeToX(firstTrade.entryTime) : null;
      const tradeX1 = lastTrade ? projectTimeToX(lastTrade.exitTime) : null;
      if (
        logicalRangePart === 'r:n'
        && yA === null && yB === null
        && candleX0 === null && candleX1 === null
        && tradeX0 === null && tradeX1 === null
      ) {
        return '';
      }
      return [
        logicalRangePart,
        yA !== null ? yA.toFixed(2) : 'n',
        yB !== null ? yB.toFixed(2) : 'n',
        candleX0 !== null ? candleX0.toFixed(2) : 'n',
        candleX1 !== null ? candleX1.toFixed(2) : 'n',
        tradeX0 !== null ? tradeX0.toFixed(2) : 'n',
        tradeX1 !== null ? tradeX1.toFixed(2) : 'n',
      ].join('|');
    };
    const buildMarkerCandleMap = (): Map<number, Candle> => {
      const candleMap = new Map<number, Candle>();
      const candles = candlesRef.current;
      for (let i = 0; i < candles.length; i++) {
        candleMap.set(candles[i].time, candles[i]);
      }
      const liveCandle = currentCandleRef.current;
      if (liveCandle) candleMap.set(liveCandle.time, liveCandle);
      return candleMap;
    };
    const projectMarkerY = (
      executionSide: TradeSide,
      price: number,
      time: number,
      candleMap: ReadonlyMap<number, Candle>,
    ): number | null => {
      let candle = candleMap.get(time) ?? null;
      if (!candle && candleMap.size > 0 && Number.isFinite(time) && time > 0) {
        const nearest = getNearestCandleByTime(time);
        if (nearest) candle = candleMap.get(nearest.time) ?? nearest;
      }
      return projectPriceToY(getTradeHistoryMarkerPrice(executionSide, price, candle));
    };
    const readActiveTransformFingerprint = (model: ActiveOverlayClusterModel): string => {
      const trades = model.sortedActiveSnapshots;
      const firstTrade = trades[0];
      const probePrice = firstTrade && firstTrade.entryPrice > 0
        ? firstTrade.entryPrice
        : (candlesRef.current[0]?.close ?? 0);
      const yA = probePrice > 0 ? projectPriceToY(probePrice) : null;
      const yB = probePrice > 0 ? projectPriceToY(probePrice * 1.1) : null;
      if (!model.showTradeHistoryArrows) {
        if (yA === null && yB === null) return '';
        return `Y:${yA !== null ? yA.toFixed(2) : 'n'}|${yB !== null ? yB.toFixed(2) : 'n'}`;
      }
      const candles = candlesRef.current;
      const sampleCount = candles.length;
      const lastTrade = trades.length > 0 ? trades[trades.length - 1] : undefined;
      let logicalRangePart = 'r:n';
      try {
        const range = chartRef.current?.timeScale().getVisibleLogicalRange?.();
        if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
          logicalRangePart = `r:${range.from.toFixed(2)}:${range.to.toFixed(2)}`;
        }
      } catch {
        logicalRangePart = 'r:n';
      }
      const candleX0 = sampleCount > 0 ? projectTimeToX(candles[0].time) : null;
      const candleX1 = sampleCount > 0 ? projectTimeToX(candles[sampleCount - 1].time) : null;
      const tradeX0 = firstTrade ? projectTimeToX(firstTrade.entryTime) : null;
      const tradeX1 = lastTrade ? projectTimeToX(lastTrade.entryTime) : null;
      if (
        logicalRangePart === 'r:n'
        && yA === null && yB === null
        && candleX0 === null && candleX1 === null
        && tradeX0 === null && tradeX1 === null
      ) {
        return '';
      }
      return [
        logicalRangePart,
        yA !== null ? yA.toFixed(2) : 'n',
        yB !== null ? yB.toFixed(2) : 'n',
        candleX0 !== null ? candleX0.toFixed(2) : 'n',
        candleX1 !== null ? candleX1.toFixed(2) : 'n',
        tradeX0 !== null ? tradeX0.toFixed(2) : 'n',
        tradeX1 !== null ? tradeX1.toFixed(2) : 'n',
      ].join('|');
    };
    const computeActiveClusters = (model: ActiveOverlayClusterModel): {
      entryResult: ClusterTradeItemsResult<ActiveTradeSnapshot>;
      slResult: ClusterTradeItemsResult<ActiveLevelMember>;
      tpResult: ClusterTradeItemsResult<ActiveLevelMember>;
      activeMarkerResult: ClusterTradePoints2DResult<ActiveTradeSnapshot>;
      partitionSignature: string;
    } => {
      // Cache price->Y and time->X projections per pass so 10,000+ trades at shared
      // price levels / M1 candles invoke lightweight-charts coordinate math O(unique) times.
      const priceYCache = new Map<number, number | null>();
      const cachedProjectPriceToY = (price: number): number | null => {
        if (priceYCache.has(price)) return priceYCache.get(price) ?? null;
        const y = projectPriceToY(price);
        priceYCache.set(price, y);
        return y;
      };
      const timeXCache = new Map<number, number | null>();
      const cachedProjectTimeToX = (time: number): number | null => {
        if (timeXCache.has(time)) return timeXCache.get(time) ?? null;
        const x = projectTimeToX(time);
        timeXCache.set(time, x);
        return x;
      };
      const markerCandleMap = model.showTradeHistoryArrows ? buildMarkerCandleMap() : null;
      const entryInputs = new Array<{
        key: string;
        groupKey: string;
        price: number;
        y: number | null;
        item: ActiveTradeSnapshot;
      }>(model.sortedActiveSnapshots.length);
      const slInputs: Array<{ key: string; groupKey: string; price: number; y: number | null; item: ActiveLevelMember }> = [];
      const tpInputs: Array<{ key: string; groupKey: string; price: number; y: number | null; item: ActiveLevelMember }> = [];
      const activeMarkerInputs: Array<{
        key: string;
        groupKey: string;
        time: number;
        price: number;
        x: number | null;
        y: number | null;
        item: ActiveTradeSnapshot;
      }> = [];
      for (let i = 0; i < model.sortedActiveSnapshots.length; i++) {
        const trade = model.sortedActiveSnapshots[i];
        const kindBucket = trade.kind === 'pending' ? 'pending' : 'position';
        const lotBucket = formatTradeLotGroupKey(trade.volume);
        entryInputs[i] = {
          key: trade.key,
          // Never mix BUY and SELL, positions and pending orders, or different lot sizes on the same line.
          groupKey: `${kindBucket}:${trade.side}:${lotBucket}`,
          price: trade.entryPrice,
          y: cachedProjectPriceToY(trade.entryPrice),
          item: trade,
        };
        const levels = model.tradeLevels.get(trade.key);
        if (levels) {
          if (levels.sl > 0) {
            slInputs.push({
              key: trade.key,
              groupKey: `sl:${kindBucket}:${trade.side}:${lotBucket}`,
              price: levels.sl,
              y: cachedProjectPriceToY(levels.sl),
              item: { trade, price: levels.sl, levels },
            });
          }
          if (levels.tp > 0) {
            tpInputs.push({
              key: trade.key,
              groupKey: `tp:${kindBucket}:${trade.side}:${lotBucket}`,
              price: levels.tp,
              y: cachedProjectPriceToY(levels.tp),
              item: { trade, price: levels.tp, levels },
            });
          }
        }
        if (model.showTradeHistoryArrows) {
          let candle = markerCandleMap!.get(trade.entryTime) ?? null;
          if (!candle && markerCandleMap!.size > 0 && Number.isFinite(trade.entryTime) && trade.entryTime > 0) {
            const nearest = getNearestCandleByTime(trade.entryTime);
            if (nearest) candle = markerCandleMap!.get(nearest.time) ?? nearest;
          }
          const markerY = cachedProjectPriceToY(getTradeHistoryMarkerPrice(trade.side, trade.entryPrice, candle));
          activeMarkerInputs.push({
            key: trade.key,
            groupKey: `active:${trade.side}`,
            time: trade.entryTime,
            price: trade.entryPrice,
            x: cachedProjectTimeToX(trade.entryTime),
            y: markerY,
            item: trade,
          });
        }
      }
      const entryResult = clusterTradeItemsByScreenY(entryInputs, {
        previousClusterByKey: previousEntryClusterByKey,
      });
      const slResult = clusterTradeItemsByScreenY(slInputs, {
        previousClusterByKey: previousSlClusterByKey,
      });
      const tpResult = clusterTradeItemsByScreenY(tpInputs, {
        previousClusterByKey: previousTpClusterByKey,
      });
      const activeMarkerResult = clusterTradePointsByScreen2D(activeMarkerInputs, {
        previousClusterByKey: previousActiveMarkerClusterByKey,
      });
      return {
        entryResult,
        slResult,
        tpResult,
        activeMarkerResult,
        partitionSignature: `${entryResult.partitionSignature}#${slResult.partitionSignature}#${tpResult.partitionSignature}#${activeMarkerResult.partitionSignature}`,
      };
    };
    const computeHistoryClusters = (model: HistoryOverlayClusterModel): {
      openResult: ClusterTradePoints2DResult<ClosedTradeSnapshot>;
      closeResult: ClusterTradePoints2DResult<ClosedTradeSnapshot>;
      segmentResult: ClusterClosedTradeSegmentsResult<ClosedTradeSnapshot> | null;
      partitionSignature: string;
    } => {
      if (!model.showAnyTradeHistoryOverlay || model.visibleClosedTrades.length === 0) {
        return {
          openResult: { clusters: [], clusterByKey: new Map(), clusterIdByKey: new Map(), partitionSignature: '' },
          closeResult: { clusters: [], clusterByKey: new Map(), clusterIdByKey: new Map(), partitionSignature: '' },
          segmentResult: null,
          partitionSignature: '',
        };
      }
      if (model.showTradeHistoryArrows) {
        const markerCandleMap = buildMarkerCandleMap();
        const openInputs = model.visibleClosedTrades.map((trade) => ({
          key: trade.key,
          groupKey: `open:${trade.side}:${trade.side}`,
          time: trade.entryTime,
          price: trade.entryPrice,
          x: projectTimeToX(trade.entryTime),
          y: projectMarkerY(trade.side, trade.entryPrice, trade.entryTime, markerCandleMap),
          item: trade,
        }));
        const closeInputs = model.visibleClosedTrades.map((trade) => {
          const exitSide = getTradeHistoryExecutionSide(trade.side, 'CLOSE');
          return {
            key: trade.key,
            groupKey: `close:${trade.side}:${exitSide}`,
            time: trade.exitTime,
            price: trade.exitPrice,
            x: projectTimeToX(trade.exitTime),
            y: projectMarkerY(exitSide, trade.exitPrice, trade.exitTime, markerCandleMap),
            item: trade,
          };
        });
        const openResult = clusterTradePointsByScreen2D(openInputs, {
          previousClusterByKey: previousHistoryOpenClusterByKey,
        });
        const closeResult = clusterTradePointsByScreen2D(closeInputs, {
          previousClusterByKey: previousHistoryCloseClusterByKey,
        });
        return {
          openResult,
          closeResult,
          segmentResult: null,
          partitionSignature: `A:${openResult.partitionSignature}#${closeResult.partitionSignature}`,
        };
      }
      const segmentInputs = model.visibleClosedTrades.map((trade) => ({
        key: trade.key,
        groupKey: trade.side,
        entryTime: trade.entryTime,
        entryPrice: trade.entryPrice,
        exitTime: trade.exitTime,
        exitPrice: trade.exitPrice,
        openX: projectTimeToX(trade.entryTime),
        openY: projectPriceToY(trade.entryPrice),
        closeX: projectTimeToX(trade.exitTime),
        closeY: projectPriceToY(trade.exitPrice),
        item: trade,
      }));
      const segmentResult = clusterClosedTradeSegmentsByScreen2D(segmentInputs, {
        previousClusterByKey: previousHistorySegmentClusterByKey,
      });
      return {
        openResult: { clusters: [], clusterByKey: new Map(), clusterIdByKey: new Map(), partitionSignature: '' },
        closeResult: { clusters: [], clusterByKey: new Map(), clusterIdByKey: new Map(), partitionSignature: '' },
        segmentResult,
        partitionSignature: `L:${segmentResult.partitionSignature}`,
      };
    };
    // Tracks the raw broker/provisional open timestamp that produced each frozen candle entryTime,
    // so an authoritative broker openTime arriving after an optimistic click-time fill re-maps cleanly.
    const frozenEntryRawTimes = new Map<string, number>();
    const getLoadedLastCandleTime = (): number | null => {
      const historicalLast = candlesRef.current[candlesRef.current.length - 1]?.time ?? 0;
      const liveTime = currentCandleRef.current?.time ?? 0;
      const maxTime = Math.max(historicalLast, liveTime);
      return maxTime > 0 ? maxTime : null;
    };
    const dropActiveUpdaters = (key: string) => {
      const stale = activeUpdaters.get(key);
      if (!stale) return;
      activeUpdaters.delete(key);
      const drop = new Set(stale);
      tradeControlLiveUpdatersRef.current = tradeControlLiveUpdatersRef.current.filter((updater) => !drop.has(updater));
    };
    // Nodes created by the current pass: after they are placed, any that are still hidden (the series
    // had no coordinates yet, e.g. a fill on a brand-new candle) get one follow-up relayout.
    let unplacedNodes: HTMLElement[] = [];
    const trackCreated = <I,>(nodesRef: { current: HTMLElement[] }, build: (item: I) => void) => (item: I) => {
      const before = nodesRef.current.length;
      build(item);
      const nodes = nodesRef.current;
      for (let i = before; i < nodes.length; i++) unplacedNodes.push(nodes[i]);
    };
    const runPlacementPass = () => {
      updateLabelPositions();
      if (unplacedNodes.length === 0) return;
      const created = unplacedNodes;
      unplacedNodes = [];
      for (let i = 0; i < created.length; i++) {
        if (created[i].isConnected && created[i].style.display === 'none') {
          queueTradeOverlayRelayout();
          return;
        }
      }
    };
    // Incremental passes: ONE coalesced rAF pass; nodes are never measured right after insertion.
    let placementFrame: number | null = null;
    const schedulePlacementPass = () => {
      if (typeof window.requestAnimationFrame !== 'function') {
        runPlacementPass();
        return;
      }
      if (placementFrame !== null) return;
      placementFrame = window.requestAnimationFrame(() => {
        placementFrame = null;
        if (isDisposedRef.current) return;
        runPlacementPass();
      });
    };
    const closedContentCache = new WeakMap<ClosedTradeSnapshot, { key: string; hash: number }>();
    const getClosedTradeContent = (trade: ClosedTradeSnapshot) => {
      let content = closedContentCache.get(trade);
      if (!content) {
        const key = [
          trade.key,
          trade.side,
          trade.volume,
          trade.entryTime,
          trade.exitTime,
          trade.entryExecutionTime,
          trade.exitExecutionTime,
          formatSignaturePrice(trade.entryPrice),
          formatSignaturePrice(trade.exitPrice),
          trade.profit ?? '',
          trade.source,
        ].join(':');
        content = { key, hash: hashString32(key) };
        closedContentCache.set(trade, content);
      }
      return content;
    };
    const reconcileActiveClusterOverlays = (
      model: ActiveOverlayClusterModel,
      options: {
        computed?: ReturnType<typeof computeActiveClusters>;
        trackNewNodes: boolean;
      },
    ) => {
      const desiredActive: Array<HistoryOverlayDesiredTrade<ActiveOverlayItem>> = [];
      clusteredLevelKeysRef?.current.clear();

      if (model.showTradeLevels) {
        const {
          showTradeHistoryArrows,
          sortedActiveSnapshots,
          liveTradeKeys,
          visuallyRetainedActiveTradeKeys,
          tradeLevels,
          themeKey,
          sharedTrade,
          sharedActive,
        } = model;
        const computed = options.computed ?? computeActiveClusters(model);
        previousEntryClusterByKey = computed.entryResult.clusterByKey;
        previousSlClusterByKey = computed.slResult.clusterByKey;
        previousTpClusterByKey = computed.tpResult.clusterByKey;
        previousActiveMarkerClusterByKey = computed.activeMarkerResult.clusterIdByKey;
        lastClusterPartitionSignature = computed.partitionSignature;
        lastActiveTransformFingerprint = readActiveTransformFingerprint(model);

        // Track clustered (tradeKey:ROLE) members so chart canvas drag hit-testing
        // never grabs a single arbitrary ticket out of a collapsed cluster.
        if (clusteredLevelKeysRef) {
          for (const cluster of computed.entryResult.clusters) {
            if (cluster.items.length > 1) {
              for (const key of cluster.memberKeys) clusteredLevelKeysRef.current.add(`${key}:ENTRY`);
            }
          }
          for (const cluster of computed.slResult.clusters) {
            if (cluster.items.length > 1) {
              for (const key of cluster.memberKeys) clusteredLevelKeysRef.current.add(`${key}:SL`);
            }
          }
          for (const cluster of computed.tpResult.clusters) {
            if (cluster.items.length > 1) {
              for (const key of cluster.memberKeys) clusteredLevelKeysRef.current.add(`${key}:TP`);
            }
          }
        }

        // Same stacking as before: ONE collision factory shared by all trades (SL then TP, sorted order),
        // then the share-link annotation. Only built when something consumes the offsets.
        let needsStacking = sharedActive;
        if (!needsStacking) {
          for (const trade of sortedActiveSnapshots) {
            if (!liveTradeKeys.has(trade.key) && !visuallyRetainedActiveTradeKeys.has(trade.key)) {
              needsStacking = true;
              break;
            }
          }
        }
        const stackOffset = needsStacking ? createCollisionOffsetFactory() : null;
        const slOffsetByKey = new Map<string, number>();
        const tpOffsetByKey = new Map<string, number>();
        for (const trade of sortedActiveSnapshots) {
          const levels = tradeLevels.get(trade.key)!;
          if (stackOffset) {
            if (levels.sl > 0) slOffsetByKey.set(trade.key, stackOffset('SL', levels.sl));
            if (levels.tp > 0) tpOffsetByKey.set(trade.key, stackOffset('TP', levels.tp));
          }
          const activeMarkerTimeKey = getActiveMarkerTimeKey(trade.key);
          // Track only the real resolved entry candle time; never substitute
          // trade.currentTime (live candle) for an off-window entry arrow.
          if (trade.entryTime > 0 && canResolveOverlayTime(trade.entryTime)) {
            stableActiveMarkerTimesRef.current.set(activeMarkerTimeKey, trade.entryTime);
          } else {
            stableActiveMarkerTimesRef.current.delete(activeMarkerTimeKey);
          }
        }

        if (showTradeHistoryArrows) {
          for (const cluster of computed.activeMarkerResult.clusters) {
            if (cluster.items.length === 1) {
              const trade = cluster.items[0];
              const markerKey = `m|${trade.key}`;
              desiredActive.push({
                key: markerKey,
                contentKey: `${trade.key}:${trade.side}:${trade.volume}:${trade.entryPrice}:${trade.entryTime}`,
                item: {
                  key: markerKey,
                  build: () => {
                    const ticketLabel = getTradeTicketLabel(trade.key);
                    const entryPriceLabel = formatTradeLevelBadgePrice(trade.entryPrice);
                    const markerTitle = `${trade.side} ${trade.volume} ${ticketLabel} @ ${entryPriceLabel}`.trim();
                    createTradeMarker(
                      trade.side,
                      trade.entryPrice,
                      trade.entryTime,
                      markerTitle,
                      'active',
                      1,
                    );
                  },
                },
              });
            } else {
              const first = cluster.items[0];
              const markerKey = `mc|${cluster.groupKey}|${first.key}`;
              let totalVolume = 0;
              let minExecTime = first.entryExecutionTime;
              let maxExecTime = first.entryExecutionTime;
              for (const trade of cluster.items) {
                totalVolume += Number.isFinite(trade.volume) ? trade.volume : 0;
                if (trade.entryExecutionTime < minExecTime) minExecTime = trade.entryExecutionTime;
                if (trade.entryExecutionTime > maxExecTime) maxExecTime = trade.entryExecutionTime;
              }
              desiredActive.push({
                key: markerKey,
                contentKey: `${themeKey}|${cluster.clusterId}|${totalVolume.toFixed(4)}|${cluster.minPrice}|${cluster.maxPrice}`,
                item: {
                  key: markerKey,
                  build: () => createClusterTradeMarker({
                    executionSide: first.side,
                    historyPositionSide: first.side,
                    lifecycle: 'open',
                    layer: 'active',
                    anchorPrice: cluster.anchorPrice,
                    anchorTime: cluster.anchorTime,
                    count: cluster.items.length,
                    totalVolume,
                    minPrice: cluster.minPrice,
                    maxPrice: cluster.maxPrice,
                    minExecutionTime: minExecTime,
                    maxExecutionTime: maxExecTime,
                    opacity: 1,
                  }),
                },
              });
            }
          }
        }

        // Entry clusters: singleton trades keep full per-ticket lines, hit-areas & controls;
        // compressed overlapping trades collapse into a single grouped line, axis pill & cluster bar.
        // Existing mounted clusters update IN PLACE (zero DOM remove/recreate, zero display:none blink)
        // when new trades join or leave the same cluster band.
        const claimedMountedClusterKeys = new Set<string>();
        const findReusableMountedCluster = (
          cluster: (typeof computed.entryResult.clusters)[number],
          defaultKey: string,
        ): { key: string; state: MountedEntryClusterState } | null => {
          const groupKey = cluster.groupKey ?? '';
          const direct = mountedEntryClusters.get(defaultKey);
          if (
            direct
            && !claimedMountedClusterKeys.has(defaultKey)
            && direct.groupKey === groupKey
            && direct.themeKey === themeKey
            && activeEntries.has(defaultKey)
          ) {
            return { key: defaultKey, state: direct };
          }
          // If a new trade opened at a slightly higher price and became items[0],
          // match the existing mounted cluster that already holds these member keys
          // so the live horizontal trade line and pill never blink or detach.
          let bestKey: string | null = null;
          let bestState: MountedEntryClusterState | null = null;
          let bestOverlap = 0;
          for (const [candidateKey, candidate] of mountedEntryClusters) {
            if (claimedMountedClusterKeys.has(candidateKey)) continue;
            if (candidate.groupKey !== groupKey || candidate.themeKey !== themeKey) continue;
            if (!activeEntries.has(candidateKey)) continue;
            if (candidate.memberKeys.has(cluster.items[0].key)) {
              return { key: candidateKey, state: candidate };
            }
            let overlap = 0;
            // Sample up to 64 members for O(1) overlap check even at 20,000 positions.
            const step = Math.max(1, Math.floor(cluster.memberKeys.length / 64));
            for (let m = 0; m < cluster.memberKeys.length; m += step) {
              if (candidate.memberKeys.has(cluster.memberKeys[m])) overlap += 1;
            }
            if (overlap > bestOverlap) {
              bestOverlap = overlap;
              bestKey = candidateKey;
              bestState = candidate;
            }
          }
          return bestKey && bestState ? { key: bestKey, state: bestState } : null;
        };

        for (const cluster of computed.entryResult.clusters) {
          if (cluster.items.length === 1) {
            const trade = cluster.items[0];
            const group = [trade];
            const groupContentKey = `${themeKey}|${trade.entryPrice}|${trade.key}/${trade.side}/${trade.kind ?? ''}/${trade.volume}/${liveTradeKeys.has(trade.key) ? 1 : 0}`;
            const groupHash = hashString32(groupContentKey);
            const groupKey = `0|${trade.key}`;
            desiredActive.push({
              key: groupKey,
              contentKey: groupContentKey,
              item: { key: groupKey, build: () => createEntryPriceLevels(group, liveTradeKeys) },
            });

            const isLiveActiveTrade = liveTradeKeys.has(trade.key);
            const isVisuallyRetainedTrade = visuallyRetainedActiveTradeKeys.has(trade.key);
            const levels = tradeLevels.get(trade.key)!;
            const showTradeControls = isLiveActiveTrade || isVisuallyRetainedTrade;
            const entryControlKey = `1|${trade.key}`;
            const entryControlContentKey = [
              themeKey, trade.key, trade.side, trade.volume, trade.kind ?? '', trade.orderType ?? '',
              trade.entryPrice, trade.entryTime, trade.limitPrice ?? '', trade.stateVersion ?? '',
              levels.sl > 0 ? 1 : 0, levels.tp > 0 ? 1 : 0,
              isLiveActiveTrade ? 1 : 0, isVisuallyRetainedTrade ? 1 : 0,
              groupHash,
            ].join(':');
            desiredActive.push({
              key: entryControlKey,
              contentKey: entryControlContentKey,
              item: {
                key: entryControlKey,
                build: () => {
                  // Keep the control bars rendered while a position momentarily
                  // drops out of the store (REST refresh / WS reconnect gaps). A
                  // live<->retained flap must not blink the on-chart controls; only
                  // the settings toggle or a real close removes them.
                  if (showTradeControls) {
                    createEntryControlsForTrade(trade, levels, { showAxisPriceLine: false });
                  }
                },
              },
            });
          } else {
            const defaultClusterKey = `c-entry|${cluster.items[0].key}`;
            const reusable = findReusableMountedCluster(cluster, defaultClusterKey);
            if (reusable && reusable.state.handle.update(cluster, tradeLevels)) {
              claimedMountedClusterKeys.add(reusable.key);
              reusable.state.anchorKey = cluster.items[0].key;
              reusable.state.memberKeys = new Set(cluster.memberKeys);
              desiredActive.push({
                key: reusable.key,
                // Keep exact contentKey so reconcileHistoryOverlayNodes leaves the
                // mounted line, pill, and axis badge intact without detaching or hiding.
                contentKey: reusable.state.contentKey,
                item: {
                  key: reusable.key,
                  build: () => undefined,
                },
              });
              continue;
            }

            let clusterKey = defaultClusterKey;
            if (claimedMountedClusterKeys.has(clusterKey)) {
              clusterKey = `c-entry|${cluster.groupKey ?? ''}|${cluster.items[0].key}|${cluster.items.length}`;
            }
            claimedMountedClusterKeys.add(clusterKey);
            const clusterContentKey = `${themeKey}|${cluster.groupKey ?? ''}|${clusterKey}|r${++entryClusterRevision}`;
            desiredActive.push({
              key: clusterKey,
              contentKey: clusterContentKey,
              item: {
                key: clusterKey,
                build: () => {
                  const handle = createEntryClusterOverlay(cluster, tradeLevels);
                  if (handle) {
                    mountedEntryClusters.set(clusterKey, {
                      handle,
                      contentKey: clusterContentKey,
                      groupKey: cluster.groupKey ?? '',
                      themeKey,
                      anchorKey: cluster.items[0].key,
                      memberKeys: new Set(cluster.memberKeys),
                    });
                  }
                },
              },
            });
          }
        }

        // SL clusters: singletons keep draggable/removable SL bars; crowded SLs collapse to `SL (xN)`.
        for (const cluster of computed.slResult.clusters) {
          if (cluster.items.length === 1) {
            const { trade, levels } = cluster.items[0];
            const isLiveActiveTrade = liveTradeKeys.has(trade.key);
            const isVisuallyRetainedTrade = visuallyRetainedActiveTradeKeys.has(trade.key);
            const showTradeControls = isLiveActiveTrade || isVisuallyRetainedTrade;
            const slOffset = slOffsetByKey.get(trade.key) ?? 0;
            const slKey = `sl|${trade.key}`;
            const slContentKey = [
              themeKey, trade.key, trade.side, trade.volume, trade.entryPrice, levels.sl, levels.tp,
              isLiveActiveTrade ? 1 : 0, isVisuallyRetainedTrade ? 1 : 0, slOffset,
            ].join(':');
            desiredActive.push({
              key: slKey,
              contentKey: slContentKey,
              item: {
                key: slKey,
                build: () => {
                  const ticketLabel = getTradeTicketLabel(trade.key);
                  const stopLossPriceLabel = formatTradeLevelBadgePrice(levels.sl);
                  createPriceLevel(`SL ${ticketLabel} ${stopLossPriceLabel}`.trim(), levels.sl, TRADE_SELL_COLOR, {
                    tradeKey: isLiveActiveTrade ? trade.key : undefined,
                    role: isLiveActiveTrade ? 'SL' : undefined,
                    badgeOffsetIndex: showTradeControls ? 0 : slOffset,
                    title: isVisuallyRetainedTrade
                      ? `Stop Loss for ${ticketLabel || trade.key} @ ${stopLossPriceLabel}. Waiting for position refresh.`
                      : `Stop Loss for ${ticketLabel || trade.key} @ ${stopLossPriceLabel}`,
                    getTitle: () => `${getLocalizedTradeTitle(trade, 'SL', levels.sl)}${isVisuallyRetainedTrade ? ` · ${tr('Loading open positions...')}` : ''}`,
                    getLabel: () => `${tr('SL')} ${ticketLabel} ${stopLossPriceLabel}`,
                    labelVariant: showTradeControls ? 'none' : 'lineText',
                  });
                  if (showTradeControls) {
                    createLevelControlsForTrade(trade, 'SL', levels);
                  }
                },
              },
            });
          } else {
            const clusterKey = `c-sl|${cluster.items[0].trade.key}`;
            const clusterContentKey = [
              themeKey,
              cluster.anchorPrice,
              cluster.minPrice,
              cluster.maxPrice,
              cluster.items.map(({ trade, price }) => `${trade.key}/${trade.side}/${trade.volume}/${trade.entryPrice}/${price}`).join(','),
            ].join('|');
            desiredActive.push({
              key: clusterKey,
              contentKey: clusterContentKey,
              item: {
                key: clusterKey,
                build: () => createLevelClusterOverlay(cluster, 'SL'),
              },
            });
          }
        }

        // TP clusters: singletons keep draggable/removable TP bars; crowded TPs collapse to `TP (xN)`.
        for (const cluster of computed.tpResult.clusters) {
          if (cluster.items.length === 1) {
            const { trade, levels } = cluster.items[0];
            const isLiveActiveTrade = liveTradeKeys.has(trade.key);
            const isVisuallyRetainedTrade = visuallyRetainedActiveTradeKeys.has(trade.key);
            const showTradeControls = isLiveActiveTrade || isVisuallyRetainedTrade;
            const tpOffset = tpOffsetByKey.get(trade.key) ?? 0;
            const tpKey = `tp|${trade.key}`;
            const tpContentKey = [
              themeKey, trade.key, trade.side, trade.volume, trade.entryPrice, levels.sl, levels.tp,
              isLiveActiveTrade ? 1 : 0, isVisuallyRetainedTrade ? 1 : 0, tpOffset,
            ].join(':');
            desiredActive.push({
              key: tpKey,
              contentKey: tpContentKey,
              item: {
                key: tpKey,
                build: () => {
                  const ticketLabel = getTradeTicketLabel(trade.key);
                  const takeProfitPriceLabel = formatTradeLevelBadgePrice(levels.tp);
                  createPriceLevel(`TP ${ticketLabel} ${takeProfitPriceLabel}`.trim(), levels.tp, TRADE_BUY_COLOR, {
                    tradeKey: isLiveActiveTrade ? trade.key : undefined,
                    role: isLiveActiveTrade ? 'TP' : undefined,
                    badgeOffsetIndex: showTradeControls ? 0 : tpOffset,
                    title: isVisuallyRetainedTrade
                      ? `Take Profit for ${ticketLabel || trade.key} @ ${takeProfitPriceLabel}. Waiting for position refresh.`
                      : `Take Profit for ${ticketLabel || trade.key} @ ${takeProfitPriceLabel}`,
                    getTitle: () => `${getLocalizedTradeTitle(trade, 'TP', levels.tp)}${isVisuallyRetainedTrade ? ` · ${tr('Loading open positions...')}` : ''}`,
                    getLabel: () => `${tr('TP')} ${ticketLabel} ${takeProfitPriceLabel}`,
                    labelVariant: showTradeControls ? 'none' : 'lineText',
                  });
                  if (showTradeControls) {
                    createLevelControlsForTrade(trade, 'TP', levels);
                  }
                },
              },
            });
          } else {
            const clusterKey = `c-tp|${cluster.items[0].trade.key}`;
            const clusterContentKey = [
              themeKey,
              cluster.anchorPrice,
              cluster.minPrice,
              cluster.maxPrice,
              cluster.items.map(({ trade, price }) => `${trade.key}/${trade.side}/${trade.volume}/${trade.entryPrice}/${price}`).join(','),
            ].join('|');
            desiredActive.push({
              key: clusterKey,
              contentKey: clusterContentKey,
              item: {
                key: clusterKey,
                build: () => createLevelClusterOverlay(cluster, 'TP'),
              },
            });
          }
        }

        // A trade opened from a share link renders as an annotation drawn
        // purely from the URL payload, so the shared view keeps showing the
        // trade even after the position closes. Suppressed while the same
        // ticket is still live (the live control bar already shows it).
        if (sharedActive && sharedTrade) {
          const entryOffset = stackOffset!('ENTRY', sharedTrade.entryPrice);
          const sharedSlOffset = sharedTrade.sl > 0 ? stackOffset!('SL', sharedTrade.sl) : 0;
          const sharedTpOffset = sharedTrade.tp > 0 ? stackOffset!('TP', sharedTrade.tp) : 0;
          desiredActive.push({
            key: '2|shared',
            contentKey: [
              themeKey, sharedTrade.ticket, sharedTrade.side, sharedTrade.volume, sharedTrade.entryPrice,
              sharedTrade.entryTime, sharedTrade.sl, sharedTrade.tp, showTradeHistoryArrows ? 1 : 0, entryOffset, sharedSlOffset, sharedTpOffset,
            ].join(':'),
            item: {
              key: '2|shared',
              build: () => {
                const sharedColor = getEntryLineColor(sharedTrade.side);
                const sharedTicketLabel = sharedTrade.ticket > 0 ? `#${sharedTrade.ticket} ` : '';
                const sharedLabel = `Shared ${sharedTrade.side} ${sharedTicketLabel}${sharedTrade.volume} at ${formatTradeLevelBadgePrice(sharedTrade.entryPrice)}`.trim();
                createPriceLevel(sharedLabel, sharedTrade.entryPrice, sharedColor, {
                  badgeOffsetIndex: entryOffset,
                  title: `${sharedLabel} (from share link)`,
                  labelVariant: 'lineText',
                  lineColor: sharedColor,
                });
                addTradeAxisPriceLine(`shared:${sharedTrade.ticket}:entry`, sharedTrade.entryPrice, sharedColor);
                if (showTradeHistoryArrows && sharedTrade.entryTime > 0) {
                  createTradeMarker(sharedTrade.side, sharedTrade.entryPrice, sharedTrade.entryTime, sharedLabel, 'active', 0.9);
                }
                if (sharedTrade.sl > 0) {
                  createPriceLevel(`SL ${formatTradeLevelBadgePrice(sharedTrade.sl)}`, sharedTrade.sl, TRADE_SELL_COLOR, {
                    badgeOffsetIndex: sharedSlOffset,
                    title: `Shared Stop Loss @ ${formatTradeLevelBadgePrice(sharedTrade.sl)}`,
                    labelVariant: 'lineText',
                  });
                }
                if (sharedTrade.tp > 0) {
                  createPriceLevel(`TP ${formatTradeLevelBadgePrice(sharedTrade.tp)}`, sharedTrade.tp, TRADE_BUY_COLOR, {
                    badgeOffsetIndex: sharedTpOffset,
                    title: `Shared Take Profit @ ${formatTradeLevelBadgePrice(sharedTrade.tp)}`,
                    labelVariant: 'lineText',
                  });
                }
              },
            },
          });
        }
      } else {
        previousEntryClusterByKey = new Map();
        previousSlClusterByKey = new Map();
        previousTpClusterByKey = new Map();
        previousActiveMarkerClusterByKey = new Map();
        lastClusterPartitionSignature = '';
        lastActiveTransformFingerprint = '';
        mountedEntryClusters.clear();
      }

      const createActiveItem = ({ key, build }: ActiveOverlayItem) => {
        // A rebuilt entry replaces its previous live-metric refreshers.
        dropActiveUpdaters(key);
        const updatersBefore = tradeControlLiveUpdatersRef.current.length;
        build();
        const added = tradeControlLiveUpdatersRef.current.slice(updatersBefore);
        if (added.length > 0) activeUpdaters.set(key, added);
      };
      reconcileHistoryOverlayNodes({
        desired: desiredActive,
        entries: activeEntries,
        nodesRef: activeOverlayNodesRef,
        dataRef: activeOverlayNodeDataRef,
        create: options.trackNewNodes ? trackCreated(activeOverlayNodesRef, createActiveItem) : createActiveItem,
      });
      // Entries removed outright (closed trades / merged clusters) drop their refreshers too.
      for (const key of Array.from(activeUpdaters.keys())) {
        if (!activeEntries.has(key)) dropActiveUpdaters(key);
      }
      for (const key of Array.from(mountedEntryClusters.keys())) {
        if (!activeEntries.has(key)) mountedEntryClusters.delete(key);
      }
    };

    const reconcileHistoryClusterOverlays = (
      model: HistoryOverlayClusterModel,
      options: {
        computed?: ReturnType<typeof computeHistoryClusters>;
        trackNewNodes: boolean;
      },
    ) => {
      const desiredItems: Array<HistoryOverlayDesiredTrade<ActiveOverlayItem>> = [];
      if (model.showAnyTradeHistoryOverlay && model.visibleClosedTrades.length > 0) {
        const computed = options.computed ?? computeHistoryClusters(model);
        previousHistoryOpenClusterByKey = computed.openResult.clusterIdByKey;
        previousHistoryCloseClusterByKey = computed.closeResult.clusterIdByKey;
        previousHistorySegmentClusterByKey = computed.segmentResult?.clusterIdByKey ?? new Map();
        lastHistoryClusterPartitionSignature = computed.partitionSignature;
        lastHistoryTransformFingerprint = readHistoryTransformFingerprint(model);

        const { showTradeHistoryLine, showTradeHistoryArrows, tradeHistoryLineOpacity, themeKey } = model;

        if (showTradeHistoryLine) {
          if (showTradeHistoryArrows) {
            // Connect each unique (open-arrow cluster -> close-arrow cluster, side) edge once
            // so overlapping open->close lines collapse into one crisp tip-to-tip dotted line
            // colored by the edge's net P/L.
            const groupedEdges = new Map<string, {
              openCluster: TradePoint2DCluster<ClosedTradeSnapshot>;
              closeCluster: TradePoint2DCluster<ClosedTradeSnapshot>;
              repTrade: ClosedTradeSnapshot;
              netProfit: number;
              count: number;
            }>();
            for (const trade of model.visibleClosedTrades) {
              const openCluster = computed.openResult.clusterByKey.get(trade.key);
              const closeCluster = computed.closeResult.clusterByKey.get(trade.key);
              if (!openCluster || !closeCluster) continue;
              const edgeKey = `hl|${openCluster.clusterId}|${closeCluster.clusterId}|${trade.side}`;
              const tradePnl = trade.profit ?? (
                trade.side === 'BUY'
                  ? trade.exitPrice - trade.entryPrice
                  : trade.entryPrice - trade.exitPrice
              );
              const existing = groupedEdges.get(edgeKey);
              if (existing) {
                existing.netProfit += Number.isFinite(tradePnl) ? tradePnl : 0;
                existing.count += 1;
              } else {
                groupedEdges.set(edgeKey, {
                  openCluster,
                  closeCluster,
                  repTrade: trade,
                  netProfit: Number.isFinite(tradePnl) ? tradePnl : 0,
                  count: 1,
                });
              }
            }
            for (const [edgeKey, edge] of groupedEdges) {
              const trade = edge.repTrade;
              const lineColor = edge.count === 1
                ? getClosedTradeLineColor(trade)
                : getClosedTradeLineColor({ ...trade, profit: edge.netProfit });
              const exitSide = getTradeHistoryExecutionSide(trade.side, 'CLOSE');
              desiredItems.push({
                key: edgeKey,
                contentKey: `${themeKey}|${edge.openCluster.anchorPrice}|${edge.openCluster.anchorTime}|${edge.closeCluster.anchorPrice}|${edge.closeCluster.anchorTime}|${lineColor}|${tradeHistoryLineOpacity}`,
                item: {
                  key: edgeKey,
                  build: () => {
                    createTradeHistoryLine(
                      edge.openCluster.anchorPrice,
                      edge.openCluster.anchorTime,
                      edge.closeCluster.anchorPrice,
                      edge.closeCluster.anchorTime,
                      lineColor,
                      tradeHistoryLineOpacity,
                      // Join the arrow tips when arrows are drawn; otherwise the raw fill prices.
                      showTradeHistoryArrows ? { start: trade.side, end: exitSide } : undefined,
                    );
                  },
                },
              });
            }
          } else if (computed.segmentResult) {
            for (const segCluster of computed.segmentResult.clusters) {
              const trade = segCluster.items[0];
              let netProfit = 0;
              if (segCluster.items.length > 1) {
                for (const member of segCluster.items) {
                  const memberPnl = member.profit ?? (
                    member.side === 'BUY'
                      ? member.exitPrice - member.entryPrice
                      : member.entryPrice - member.exitPrice
                  );
                  if (Number.isFinite(memberPnl)) netProfit += memberPnl;
                }
              }
              const lineColor = segCluster.items.length === 1
                ? getClosedTradeLineColor(trade)
                : getClosedTradeLineColor({ ...trade, profit: netProfit });
              const exitSide = getTradeHistoryExecutionSide(trade.side, 'CLOSE');
              const segKey = `hl|${segCluster.clusterKey}`;
              desiredItems.push({
                key: segKey,
                contentKey: `${themeKey}|${segCluster.clusterId}|${segCluster.entryPrice}|${segCluster.entryTime}|${segCluster.exitPrice}|${segCluster.exitTime}|${lineColor}|${tradeHistoryLineOpacity}`,
                item: {
                  key: segKey,
                  build: () => {
                    createTradeHistoryLine(
                      segCluster.entryPrice,
                      segCluster.entryTime,
                      segCluster.exitPrice,
                      segCluster.exitTime,
                      lineColor,
                      tradeHistoryLineOpacity,
                      showTradeHistoryArrows ? { start: trade.side, end: exitSide } : undefined,
                    );
                  },
                },
              });
            }
          }
        }

        if (showTradeHistoryArrows) {
          for (const cluster of computed.openResult.clusters) {
            if (cluster.items.length === 1) {
              const trade = cluster.items[0];
              const openKey = `ho|${trade.key}`;
              desiredItems.push({
                key: openKey,
                contentKey: `${themeKey}|${getClosedTradeContent(trade).key}`,
                item: {
                  key: openKey,
                  build: () => {
                    const entryPriceLabel = formatTradeLevelBadgePrice(trade.entryPrice);
                    createTradeMarker(trade.side, trade.entryPrice, trade.entryTime, entryPriceLabel, 'history', 1, undefined, 'open', trade.side, trade.entryExecutionTime);
                  },
                },
              });
            } else {
              const first = cluster.items[0];
              let totalVolume = 0;
              let minExecTime = first.entryExecutionTime;
              let maxExecTime = first.entryExecutionTime;
              for (const trade of cluster.items) {
                totalVolume += Number.isFinite(trade.volume) ? trade.volume : 0;
                if (trade.entryExecutionTime < minExecTime) minExecTime = trade.entryExecutionTime;
                if (trade.entryExecutionTime > maxExecTime) maxExecTime = trade.entryExecutionTime;
              }
              const openKey = `hoc|${cluster.groupKey}|${first.key}`;
              desiredItems.push({
                key: openKey,
                contentKey: `${themeKey}|${cluster.clusterId}|${totalVolume.toFixed(4)}|${cluster.minPrice}|${cluster.maxPrice}|${minExecTime}|${maxExecTime}`,
                item: {
                  key: openKey,
                  build: () => createClusterTradeMarker({
                    executionSide: first.side,
                    historyPositionSide: first.side,
                    lifecycle: 'open',
                    layer: 'history',
                    anchorPrice: cluster.anchorPrice,
                    anchorTime: cluster.anchorTime,
                    count: cluster.items.length,
                    totalVolume,
                    minPrice: cluster.minPrice,
                    maxPrice: cluster.maxPrice,
                    minExecutionTime: minExecTime,
                    maxExecutionTime: maxExecTime,
                    opacity: 1,
                  }),
                },
              });
            }
          }

          for (const cluster of computed.closeResult.clusters) {
            if (cluster.items.length === 1) {
              const trade = cluster.items[0];
              const exitSide = getTradeHistoryExecutionSide(trade.side, 'CLOSE');
              const closeKey = `hc|${trade.key}`;
              desiredItems.push({
                key: closeKey,
                contentKey: `${themeKey}|${getClosedTradeContent(trade).key}`,
                item: {
                  key: closeKey,
                  build: () => {
                    const closePriceLabel = formatTradeLevelBadgePrice(trade.exitPrice);
                    createTradeMarker(exitSide, trade.exitPrice, trade.exitTime, closePriceLabel, 'history', 1, undefined, 'close', trade.side, trade.exitExecutionTime);
                  },
                },
              });
            } else {
              const first = cluster.items[0];
              const exitSide = getTradeHistoryExecutionSide(first.side, 'CLOSE');
              let totalVolume = 0;
              let totalProfit = 0;
              let hasProfit = false;
              let minExecTime = first.exitExecutionTime;
              let maxExecTime = first.exitExecutionTime;
              for (const trade of cluster.items) {
                totalVolume += Number.isFinite(trade.volume) ? trade.volume : 0;
                if (typeof trade.profit === 'number' && Number.isFinite(trade.profit)) {
                  totalProfit += trade.profit;
                  hasProfit = true;
                }
                if (trade.exitExecutionTime < minExecTime) minExecTime = trade.exitExecutionTime;
                if (trade.exitExecutionTime > maxExecTime) maxExecTime = trade.exitExecutionTime;
              }
              const closeKey = `hcc|${cluster.groupKey}|${first.key}`;
              desiredItems.push({
                key: closeKey,
                contentKey: `${themeKey}|${cluster.clusterId}|${totalVolume.toFixed(4)}|${cluster.minPrice}|${cluster.maxPrice}|${minExecTime}|${maxExecTime}|${hasProfit ? totalProfit.toFixed(2) : 'n'}`,
                item: {
                  key: closeKey,
                  build: () => createClusterTradeMarker({
                    executionSide: exitSide,
                    historyPositionSide: first.side,
                    lifecycle: 'close',
                    layer: 'history',
                    anchorPrice: cluster.anchorPrice,
                    anchorTime: cluster.anchorTime,
                    count: cluster.items.length,
                    totalVolume,
                    minPrice: cluster.minPrice,
                    maxPrice: cluster.maxPrice,
                    minExecutionTime: minExecTime,
                    maxExecutionTime: maxExecTime,
                    totalProfit: hasProfit ? totalProfit : null,
                    opacity: 1,
                  }),
                },
              });
            }
          }
        }
      } else {
        previousHistoryOpenClusterByKey = new Map();
        previousHistoryCloseClusterByKey = new Map();
        previousHistorySegmentClusterByKey = new Map();
        lastHistoryClusterPartitionSignature = '';
        lastHistoryTransformFingerprint = '';
      }

      const createHistoryItem = ({ build }: ActiveOverlayItem) => {
        build();
      };
      reconcileHistoryOverlayNodes({
        desired: desiredItems,
        entries: historyEntries,
        nodesRef: historyOverlayNodesRef,
        dataRef: historyOverlayNodeDataRef,
        create: options.trackNewNodes ? trackCreated(historyOverlayNodesRef, createHistoryItem) : createHistoryItem,
      });
    };

    const syncActiveTradeClusters = (): boolean => {
      if (isDisposedRef.current || !seriesRef.current || !overlayRef.current) return false;
      if (lastActiveTradeOverlaySignatureRef.current === '') return false;
      const model = latestActiveOverlayModel;
      if (!model || !model.showTradeLevels || model.sortedActiveSnapshots.length <= 1) return false;
      const nextTransform = readActiveTransformFingerprint(model);
      if (nextTransform !== '' && nextTransform === lastActiveTransformFingerprint) return false;
      lastActiveTransformFingerprint = nextTransform;
      const computed = computeActiveClusters(model);
      if (computed.partitionSignature === lastClusterPartitionSignature) return false;
      reconcileActiveClusterOverlays(model, { computed, trackNewNodes: false });
      return true;
    };
    if (syncActiveTradeClustersRef) {
      syncActiveTradeClustersRef.current = syncActiveTradeClusters;
    }

    const syncHistoryTradeClusters = (): boolean => {
      if (isDisposedRef.current || !seriesRef.current || !overlayRef.current) return false;
      if (lastHistoryTradeOverlaySignatureRef.current === '') return false;
      const model = latestHistoryOverlayModel;
      if (!model || !model.showAnyTradeHistoryOverlay || model.visibleClosedTrades.length <= 1) return false;
      const nextTransform = readHistoryTransformFingerprint(model);
      if (nextTransform !== '' && nextTransform === lastHistoryTransformFingerprint) return false;
      lastHistoryTransformFingerprint = nextTransform;
      const computed = computeHistoryClusters(model);
      if (computed.partitionSignature === lastHistoryClusterPartitionSignature) return false;
      reconcileHistoryClusterOverlays(model, { computed, trackNewNodes: false });
      return true;
    };
    if (syncHistoryTradeClustersRef) {
      syncHistoryTradeClustersRef.current = syncHistoryTradeClusters;
    }

    const renderTradeOverlay = (options: boolean | { forceActive?: boolean; forceHistory?: boolean } = false) => {
      if (isDisposedRef.current || !seriesRef.current || !overlayRef.current) return;
      const forceActive = typeof options === 'boolean' ? options : Boolean(options.forceActive);
      const forceHistory = typeof options === 'boolean' ? options : Boolean(options.forceHistory);
      // An explicit `true` (settings/theme/rebuild requests) still rebuilds every history node;
      // object-form forces (a close) reconcile incrementally.
      const explicitHistoryRebuild = options === true;
      const explicitActiveRebuild = options === true;
      // A full rebuild is placed synchronously so it never paints an empty overlay.
      let fullRebuild = false;
      const now = Date.now();
      pruneCloseSuppressedTradeKeys(now);
      const closeSuppressedTradeKeys = new Set(closeSuppressedTradeKeysRef.current.keys());

      const chartProperties = getChartPropertiesForSymbol(useChartSettingsStore.getState(), symbol);
      const showTradeLevels = chartProperties.showTradeLevels !== false
        && !getChartObjectState(
          useChartObjectStateStore.getState().byContext,
          drawingRuntimeContextRef.current.contextId,
        ).tradesHidden;
      const showTradeHistoryLine = chartProperties.showTradeHistory !== false;
      const showTradeHistoryArrows = chartProperties.showTradeHistoryArrows !== false;
      const showAnyTradeHistoryOverlay = showTradeHistoryLine || showTradeHistoryArrows;
      const tradeHistoryLineOpacityPercent = clampChartOpacityPercent(
        chartProperties.tradeHistoryLineOpacity,
        defaultChartProperties.tradeHistoryLineOpacity,
      );
      const tradeHistoryLineOpacity = tradeHistoryLineOpacityPercent / 100;
      const appState = useAppStore.getState();
      if (isAnonymousAccountScope && !appState.isAuthenticated) {
        resetAccountTradeOverlayState();
        return;
      }
      const appPositions: TradePositionRecord[] = Array.isArray(appState.positions) ? appState.positions : [];
      const appOrders: Array<Record<string, unknown>> = Array.isArray(appState.orders)
        ? (appState.orders as unknown as Array<Record<string, unknown>>)
        : [];
      const appTrades = Array.isArray(appState.trades) ? appState.trades : [];
      const liveTrailTime = getLiveTrailTime();
      const isMatchingTradeSymbol = (rawSymbol: unknown) => {
        const positionSymbol = String(rawSymbol || '').trim().toUpperCase();
        if (!positionSymbol) return false;
        return positionSymbol === normalizedChartSymbol;
      };
      const getPositionId = (position: TradePositionRecord): number | string | null => {
        const rawId = position?.position_ticket
          ?? position?.positionTicket
          ?? position?.position_id
          ?? position?.positionId
          ?? position?.id
          ?? position?.ticket;
        const id = String(rawId ?? '').trim();
        return id ? id : null;
      };
      const getPositionSymbol = (position: TradePositionRecord): string =>
        String(position?.symbol ?? position?.instrument ?? position?.name ?? '');
      const getPositionVolume = (position: TradePositionRecord): number => Number(
        position?.volume
        ?? position?.quantity
        ?? position?.volume_lots
        ?? position?.lots
        ?? 0,
      ) || 0;
      const getPositionSide = (position: TradePositionRecord): TradeSide => {
        const side = String(position?.side ?? position?.action ?? position?.type ?? '').trim().toUpperCase();
        return side.includes('SELL') || side === '1' ? 'SELL' : 'BUY';
      };
      // Backend open price only. A netting add/reduce re-averages it on the same ticket;
      // the click-time quote (chartEntryPrice) is just the fallback until it exists.
      const getPositionOpenPrice = (position: TradePositionRecord): number => pickPositiveNumber(
        position?.openPrice,
        position?.open_price,
        position?.price_open,
        position?.priceOpen,
      );
      const getPositionCurrentPrice = (position: TradePositionRecord): number => pickPositiveNumber(
        position?.currentPrice,
        position?.current_price,
        position?.price_current,
        position?.priceCurrent,
        position?.price,
      );
      // Authoritative broker open timestamp takes precedence; click-time admission
      // metadata (chartEntryTime) is only a fallback until broker time exists.
      const getPositionOpenTime = (position: TradePositionRecord): number | null => normalizeUnixSeconds(
        position?.opened_at
        ?? position?.openedAt
        ?? position?.openTime
        ?? position?.open_time
        ?? position?.time_open
        ?? position?.timeOpen
        ?? position?.time_create_msc
        ?? position?.time_create_ms
        ?? position?.time_create
        ?? position?.timeCreate
        ?? position?.time_msc
        ?? position?.time_ms
        ?? position?.time
        ?? position?.chartEntryTime
        ?? position?.chart_entry_time,
      );
      const rawActiveTradeKeys = new Set(
        appPositions
          .filter((position) => {
            const positionId = getPositionId(position);
            return positionId != null
              && !isPositionMarkedClosed(positionId, now)
              && getPositionVolume(position) > 0
              && isMatchingTradeSymbol(getPositionSymbol(position));
          })
          .map((position) => `trade:${String(getPositionId(position))}`),
      );
      const activeTradeKeys = filterActiveTradeKeysForHistory(rawActiveTradeKeys, closeSuppressedTradeKeys);
      const mapHistoryTimestamp = (value: unknown): number =>
        mapTradeTimestampToChartTime(value) ?? normalizeUnixSeconds(value) ?? 0;
      const candleWindow = `${candlesRef.current.length}:${candlesRef.current[0]?.time}:${candlesRef.current.at(-1)?.time}:${currentCandleRef.current?.time}:${prevTimeframeRef.current || timeframe}:${brokerTimeOffsetSec}`;
      if (!historyCache || historyCache.rows !== appTrades || historyCache.candleWindow !== candleWindow) {
        const all = buildClosedTradeHistorySnapshots({
          rows: appTrades as unknown as TradeOverlayHistoryRow[],
          symbol: normalizedChartSymbol,
          mapTimestamp: mapHistoryTimestamp,
        });
        historyCache = { rows: appTrades, candleWindow, all, activeKeys: '<unset>', filtered: all };
      }
      const activeKeys = historyCache.all.length > 0 ? Array.from(activeTradeKeys).sort().join('|') : '';
      if (historyCache.activeKeys !== activeKeys) {
        const all = historyCache.all;
        const shouldHideHistoryTrade = (trade: ClosedTradeSnapshot): boolean => (
          trade.source !== 'mt5-history' && activeTradeKeys.has(trade.key)
        );
        let hidesAny = false;
        for (let i = 0; i < all.length && !hidesAny; i++) hidesAny = shouldHideHistoryTrade(all[i]);
        historyCache.filtered = hidesAny ? all.filter((trade) => !shouldHideHistoryTrade(trade)) : all;
        historyCache.activeKeys = activeKeys;
      }
      const closedHistorySnapshots = historyCache.filtered;
      const realClosedTradeKeys = new Set(closedHistorySnapshots.map((trade) => trade.key));
      let didClearClosedHistoryTradeLevels = false;
      realClosedTradeKeys.forEach((key) => {
        const capturedTrade = activeTradeSnapshotsRef.current.get(key)
          ?? pendingMissingActiveTradesRef.current.get(key)?.trade
          ?? pendingClosedTradeSnapshotsRef.current.get(key);
        didClearClosedHistoryTradeLevels = capturedTrade
          ? clearTradeLevelRuntimeState(capturedTrade) || didClearClosedHistoryTradeLevels
          : clearTradeLevelRuntimeStateByKey(key) || didClearClosedHistoryTradeLevels;
        pendingClosedTradeSnapshotsRef.current.delete(key);
      });
      if (didClearClosedHistoryTradeLevels) persistTradeLevelOverrides();

      const normalizedAppPositions = appPositions.map((position) => ({
        id: getPositionId(position),
        symbol: getPositionSymbol(position),
        side: getPositionSide(position),
        volume: getPositionVolume(position),
        openPrice: getPositionOpenPrice(position),
        chartEntryPrice: pickPositiveNumber(position?.chartEntryPrice),
        currentPrice: getPositionCurrentPrice(position),
        rawOpenTime: getPositionOpenTime(position),
        sl: pickPositiveNumber(position.sl, position.price_sl, position.stopLoss, position.stop_loss),
        tp: pickPositiveNumber(position.tp, position.price_tp, position.takeProfit, position.take_profit),
      }));

      const matchingPositions = normalizedAppPositions.filter((position) => {
        const positionSymbol = String(position.symbol || '').trim().toUpperCase();
        if (!position.id || !positionSymbol) return false;
        // FIX: Never render or manage a different suffix contract's position.
        return Number(position.volume) > 0
          && positionSymbol === normalizedChartSymbol
          && !isPositionMarkedClosed(position.id, now);
      });

      // A broker snapshot written since the previous pass that no longer lists a
      // ticket proves it closed; the grace window below only covers gaps that no
      // snapshot has confirmed yet.
      const authoritativePositionsSeq = getPositionsAuthoritativeSeq();
      const lastAuthoritativePositionsSeq = lastAuthoritativePositionsSeqRef.current;
      lastAuthoritativePositionsSeqRef.current = authoritativePositionsSeq;
      const hasFreshAuthoritativeSnapshot = lastAuthoritativePositionsSeq !== null
        && lastAuthoritativePositionsSeq !== authoritativePositionsSeq;
      let authoritativePositionKeySet: Set<string> | null = null;
      // The store decides confirmed-then-absent tickets; a fresh snapshot covers the rest.
      const isExcludedByAuthoritativeSnapshot = (key: string): boolean => {
        if (isConfirmedClosedBySnapshot(getTradeTicket(key))) return true;
        if (!hasFreshAuthoritativeSnapshot) return false;
        if (!authoritativePositionKeySet) {
          authoritativePositionKeySet = new Set<string>();
          for (let i = 0; i < appPositions.length; i += 1) {
            const id = getPositionId(appPositions[i]);
            if (id != null) authoritativePositionKeySet.add(`trade:${String(id)}`);
          }
        }
        return !authoritativePositionKeySet.has(key);
      };

      const nextActiveSnapshots = new Map<string, ActiveTradeSnapshot>();

      for (const position of matchingPositions) {
        const key = `trade:${String(position.id)}`;
        if (closeSuppressedTradeKeys.has(key)) {
          pendingMissingActiveTradesRef.current.delete(key);
          continue;
        }

        const activeTf = prevTimeframeRef.current || timeframe;
        const timeframeSeconds = getTimeframeSeconds(activeTf as AggTimeframe);
        const scopedEntryTimeKey = getFrozenEntryTimeKey(key, activeTf);
        const hasExplicitOpenTime = position.rawOpenTime != null && position.rawOpenTime > 0;
        const storedEntryTime = frozenEntryTimesRef.current.get(scopedEntryTimeKey);
        const storedRawTime = frozenEntryRawTimes.get(scopedEntryTimeKey);
        const rawOpenTimeChanged = hasExplicitOpenTime
          && storedRawTime !== undefined
          && storedRawTime !== position.rawOpenTime;
        const validStoredEntryTime = !rawOpenTimeChanged
          && storedEntryTime != null
          && canResolveOverlayTime(storedEntryTime)
          ? storedEntryTime
          : null;
        const rawEntryTime = hasExplicitOpenTime
          ? position.rawOpenTime
          : (validStoredEntryTime ?? liveTrailTime ?? normalizeUnixSeconds(Date.now()));
        const mappedEntryTime = resolveStableTradeEntryTime(
          validStoredEntryTime,
          rawEntryTime,
          mapTradeTimestampToChartTime,
          hasExplicitOpenTime ? null : liveTrailTime,
        );
        // Never overwrite an authoritative off-window open timestamp (such as a
        // position opened days before the loaded M1 range) with the live candle.
        const entryTime = hasExplicitOpenTime
          ? mappedEntryTime
          : (canResolveOverlayTime(mappedEntryTime) ? mappedEntryTime : (liveTrailTime ?? mappedEntryTime));
        const lastLoadedCandleTime = getLoadedLastCandleTime();
        const awaitingNewerCandle = hasExplicitOpenTime
          && lastLoadedCandleTime != null
          && Number.isFinite(timeframeSeconds)
          && timeframeSeconds > 0
          && position.rawOpenTime! >= lastLoadedCandleTime + timeframeSeconds;
        if (entryTime > 0 && canResolveOverlayTime(entryTime) && !awaitingNewerCandle) {
          if (validStoredEntryTime == null || rawOpenTimeChanged) {
            frozenEntryTimesRef.current.set(scopedEntryTimeKey, entryTime);
            if (hasExplicitOpenTime && position.rawOpenTime != null) {
              frozenEntryRawTimes.set(scopedEntryTimeKey, position.rawOpenTime);
            }
          }
        } else if (hasExplicitOpenTime) {
          frozenEntryTimesRef.current.delete(scopedEntryTimeKey);
          frozenEntryRawTimes.delete(scopedEntryTimeKey);
        }

        const storedEntryPrice = frozenEntryPricesRef.current.get(key);
        // A positive backend open price wins and re-pins (netting add/reduce keeps the
        // ticket); the pin only holds a click-quote / live-price fallback steady.
        const entryPrice = resolveStableTradeEntryPrice(
          storedEntryPrice,
          position.openPrice,
          position.chartEntryPrice || position.currentPrice,
        );
        if (entryPrice > 0 && entryPrice !== storedEntryPrice) {
          frozenEntryPricesRef.current.set(key, entryPrice);
        }
        if (!(entryTime > 0) || !(entryPrice > 0)) continue;

        nextActiveSnapshots.set(key, {
          key,
          symbol: normalizedChartSymbol,
          side: position.side,
          volume: position.volume,
          entryPrice,
          entryTime,
          entryExecutionTime: rawEntryTime ?? entryTime,
          currentPrice: getLiveTrailPrice(position.side, position.currentPrice || entryPrice) ?? entryPrice,
          currentTime: liveTrailTime ?? entryTime,
          sl: position.sl,
          tp: position.tp,
        });
        pendingMissingActiveTradesRef.current.delete(key);
      }

      for (const rawOrder of appOrders) {
        const rawStatus = String(rawOrder?.status ?? 'pending').trim().toLowerCase();
        if (['cancelled', 'canceled', 'expired', 'rejected', 'filled', 'triggered'].includes(rawStatus)) {
          continue;
        }
        const orderSymbol = String(rawOrder?.symbol ?? '').trim().toUpperCase();
        if (!orderSymbol || orderSymbol !== normalizedChartSymbol) continue;
        const orderId = String(rawOrder?.ticket ?? rawOrder?.id ?? '').trim();
        if (!orderId || orderId === '0') continue;
        const orderVolume = Number(rawOrder?.volume ?? rawOrder?.quantity ?? rawOrder?.lots ?? 0) || 0;
        if (!(orderVolume > 0)) continue;
        const orderPrice = pickPositiveNumber(rawOrder?.price, rawOrder?.price_trigger, rawOrder?.openPrice, rawOrder?.open_price);
        if (!(orderPrice > 0)) continue;
        const rawOrderType = String(rawOrder?.type ?? rawOrder?.orderType ?? '').trim().toLowerCase();
        const orderSide: TradeSide = String(rawOrder?.side ?? rawOrderType).toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
        const key = `order:${orderId}`;
        const activeTf = prevTimeframeRef.current || timeframe;
        const timeframeSeconds = getTimeframeSeconds(activeTf as AggTimeframe);
        const scopedEntryTimeKey = getFrozenEntryTimeKey(key, activeTf);
        const explicitOrderTime = normalizeUnixSeconds(rawOrder?.time_setup ?? rawOrder?.time_create ?? rawOrder?.created_at);
        const hasExplicitOrderTime = explicitOrderTime != null && explicitOrderTime > 0;
        const storedEntryTime = frozenEntryTimesRef.current.get(scopedEntryTimeKey);
        const storedRawTime = frozenEntryRawTimes.get(scopedEntryTimeKey);
        const rawOrderTimeChanged = hasExplicitOrderTime
          && storedRawTime !== undefined
          && storedRawTime !== explicitOrderTime;
        const validStoredEntryTime = !rawOrderTimeChanged
          && storedEntryTime != null
          && canResolveOverlayTime(storedEntryTime)
          ? storedEntryTime
          : null;
        const rawOrderTime = hasExplicitOrderTime
          ? explicitOrderTime
          : (validStoredEntryTime ?? liveTrailTime ?? normalizeUnixSeconds(Date.now()));
        const mappedOrderTime = resolveStableTradeEntryTime(
          validStoredEntryTime,
          rawOrderTime,
          mapTradeTimestampToChartTime,
          hasExplicitOrderTime ? null : liveTrailTime,
        );
        const entryTime = hasExplicitOrderTime
          ? mappedOrderTime
          : (canResolveOverlayTime(mappedOrderTime) ? mappedOrderTime : (liveTrailTime ?? mappedOrderTime));
        const lastLoadedCandleTime = getLoadedLastCandleTime();
        const awaitingNewerCandle = hasExplicitOrderTime
          && lastLoadedCandleTime != null
          && Number.isFinite(timeframeSeconds)
          && timeframeSeconds > 0
          && explicitOrderTime >= lastLoadedCandleTime + timeframeSeconds;
        if (entryTime > 0 && canResolveOverlayTime(entryTime) && !awaitingNewerCandle) {
          if (validStoredEntryTime == null || rawOrderTimeChanged) {
            frozenEntryTimesRef.current.set(scopedEntryTimeKey, entryTime);
            if (hasExplicitOrderTime) {
              frozenEntryRawTimes.set(scopedEntryTimeKey, explicitOrderTime);
            }
          }
        } else if (hasExplicitOrderTime) {
          frozenEntryTimesRef.current.delete(scopedEntryTimeKey);
          frozenEntryRawTimes.delete(scopedEntryTimeKey);
        }
        nextActiveSnapshots.set(key, {
          key,
          kind: 'pending',
          orderType: rawOrderType || (orderSide === 'SELL' ? 'sell_limit' : 'buy_limit'),
          symbol: normalizedChartSymbol,
          side: orderSide,
          volume: orderVolume,
          entryPrice: orderPrice,
          limitPrice: pickPositiveNumber(rawOrder?.price_limit, rawOrder?.limitPrice),
          entryTime: entryTime || normalizeUnixSeconds(Date.now()) || 1,
          entryExecutionTime: rawOrderTime ?? entryTime ?? 1,
          currentPrice: getLiveTrailPrice(orderSide, orderPrice) ?? orderPrice,
          currentTime: liveTrailTime ?? entryTime ?? 1,
          sl: pickPositiveNumber(rawOrder?.price_sl, rawOrder?.sl),
          tp: pickPositiveNumber(rawOrder?.price_tp, rawOrder?.tp),
          expiry: Number(rawOrder?.time_expiry ?? rawOrder?.expiry ?? 0) || null,
          comment: typeof rawOrder?.comment === 'string' ? rawOrder.comment : undefined,
          stateVersion: Number(rawOrder?.state_version ?? 0) || undefined,
        });
        pendingMissingActiveTradesRef.current.delete(key);
      }

      const renderActiveSnapshots = new Map(nextActiveSnapshots);
      const visuallyRetainedActiveTradeKeys = new Set<string>();

      activeTradeSnapshotsRef.current.forEach((previousTrade, key) => {
        if (previousTrade.symbol !== normalizedChartSymbol || nextActiveSnapshots.has(key)) return;
        if (previousTrade.kind === 'pending') {
          pendingMissingActiveTradesRef.current.delete(key);
          return;
        }
        if (!shouldKeepMissingActiveTradeOverlay({
          tradeKey: key,
          closeSuppressedTradeKeys,
          closedHistoryTradeKeys: realClosedTradeKeys,
          brokerMarkedClosed: isPositionMarkedClosed(getTradeTicket(key), now),
        })) {
          pendingMissingActiveTradesRef.current.delete(key);
          return;
        }

        // Grace window (pendingMissingActiveTradesRef): a missing row alone is not
        // proof of execution. Lagged or partial stream/REST updates can omit an open
        // position for a moment, so it is kept until closure is confirmed. A fresh
        // broker snapshot that excludes the ticket confirms it, so it is dropped now.
        if (isExcludedByAuthoritativeSnapshot(key)) {
          pendingMissingActiveTradesRef.current.delete(key);
          return;
        }
        if (!pendingMissingActiveTradesRef.current.has(key)) {
          pendingMissingActiveTradesRef.current.set(key, { trade: previousTrade, missingSince: now });
          scheduleHistoryRefresh();
        }
      });

      pendingMissingActiveTradesRef.current.forEach((pending, key) => {
        if (
          pending.trade.symbol !== normalizedChartSymbol
          || nextActiveSnapshots.has(key)
          || isExcludedByAuthoritativeSnapshot(key)
          || !shouldKeepMissingActiveTradeOverlay({
            tradeKey: key,
            closeSuppressedTradeKeys,
            closedHistoryTradeKeys: realClosedTradeKeys,
            brokerMarkedClosed: isPositionMarkedClosed(getTradeTicket(key), now),
          })
        ) {
          pendingMissingActiveTradesRef.current.delete(key);
          return;
        }

        // Retain until a broker close marker, closed history row, or explicit
        // close request owns removal. Local price crossings and a missing row
        // cannot prove execution, even when other account positions are live.
        renderActiveSnapshots.set(key, pending.trade);
        visuallyRetainedActiveTradeKeys.add(key);
      });

      // Keep retained fills in the live snapshot map so a lagged empty store
      // cannot drop on-chart open trades on the next overlay pass.
      activeTradeSnapshotsRef.current = renderActiveSnapshots;

      // The first missing snapshot already requests history above. Continue
      // checking at a bounded cadence without inferring a fill from elapsed time.
      if (pendingMissingActiveTradesRef.current.size > 0) {
        if (tradeMissingGraceTimerRef.current === null) {
          tradeMissingGraceTimerRef.current = window.setTimeout(() => {
            tradeMissingGraceTimerRef.current = null;
            scheduleHistoryRefresh();
            renderTradeOverlay({ forceActive: true });
          }, TRADE_MISSING_POSITION_GRACE_MS);
        }
      } else if (tradeMissingGraceTimerRef.current !== null) {
        window.clearTimeout(tradeMissingGraceTimerRef.current);
        tradeMissingGraceTimerRef.current = null;
      }

      const closedTrades = new Map<string, ClosedTradeSnapshot>();
      const baseHistoryCandles = lastRenderedCandlesRef.current.length > 0
        ? lastRenderedCandlesRef.current
        : candlesRef.current;
      const renderedHistoryCandles = currentCandleRef.current
        && baseHistoryCandles.at(-1)?.time !== currentCandleRef.current.time
        ? [...baseHistoryCandles, currentCandleRef.current]
        : baseHistoryCandles;
      const historyTimeRange = getTradeHistoryTimeRange(
        renderedHistoryCandles, chartRef.current?.timeScale().getVisibleLogicalRange() ?? null,
      );
      const registerClosedTrade = (trade: ClosedTradeSnapshot) => {
        if (trade.entryPrice > 0 && trade.exitPrice > 0 && trade.entryTime > 0 && trade.exitTime > 0) {
          closedTrades.set(trade.key, trade);
        }
      };
      const hasRenderableClosedTradePath = (trade: ClosedTradeSnapshot): boolean => {
        const hasVisibleSpan = Math.abs(trade.entryTime - trade.exitTime) > 0
          || Math.abs(trade.entryPrice - trade.exitPrice) > priceTolerance;
        return hasVisibleSpan && canResolveOverlayTime(trade.entryTime) && canResolveOverlayTime(trade.exitTime);
      };

      if (showAnyTradeHistoryOverlay) {
        getTradeOverlayOptimisticClosedSnapshots(normalizedChartSymbol).forEach((trade) => {
          if (activeTradeKeys.has(trade.key)) {
            forgetTradeOverlayOptimisticClosedSnapshot(trade.key);
            return;
          }
          const chartTrade = mapStoredClosedTradeToChart(trade);
          if (chartTrade) {
            registerClosedTrade(chartTrade);
          }
        });
        optimisticClosedTradeSnapshotsRef.current.forEach((trade, key) => {
          if (activeTradeKeys.has(key)) {
            optimisticClosedTradeSnapshotsRef.current.delete(key);
            return;
          }
          if (trade.symbol === normalizedChartSymbol) {
            registerClosedTrade(trade);
          }
        });
        closedHistorySnapshots.forEach((trade) => {
          const existingTrade = closedTrades.get(trade.key);
          const backendHasRenderablePath = hasRenderableClosedTradePath(trade);
          if (shouldUseClosedTradeHistorySnapshot({
            existingTrade,
            candidateTrade: trade,
            canRenderTradePath: hasRenderableClosedTradePath,
          })) {
            registerClosedTrade(trade);
            if (backendHasRenderablePath) {
              optimisticClosedTradeSnapshotsRef.current.delete(trade.key);
              forgetTradeOverlayOptimisticClosedSnapshot(trade.key);
            }
          } else if (existingTrade) {
            registerClosedTrade({
              ...existingTrade,
              entryExecutionTime: trade.entryExecutionTime,
              exitExecutionTime: trade.exitExecutionTime,
            });
          }
        });
      }

      // Reconcile the complete account history before selecting DOM membership.
      // Panning never removes records or changes optimistic close reconciliation.
      // Only trades crossing the visible time range keep DOM, capped to the most recent ones.
      const visibleClosedTrades = capRecentHistoryTrades(
        Array.from(closedTrades.values()).filter(trade => isTradeHistoryInTimeRange(trade, historyTimeRange)),
      );
      const sortedActiveSnapshots = Array.from(renderActiveSnapshots.values())
        .sort((a, b) => a.key.localeCompare(b.key));
      let activeSignature = '';
      if (showTradeLevels) {
        let activeHashSum = 0;
        let activeHashXor = 0;
        for (let i = 0; i < sortedActiveSnapshots.length; i += 1) {
          const trade = sortedActiveSnapshots[i];
          const levels = nextActiveSnapshots.has(trade.key) || visuallyRetainedActiveTradeKeys.has(trade.key)
            ? resolveTradeLevels(trade)
            : { sl: 0, tp: 0 };
          const h = hashString32(
            `${trade.key}:${trade.side}:${trade.volume}:${trade.entryTime}:${formatSignaturePrice(trade.entryPrice)}:${formatSignaturePrice(levels.sl)}:${formatSignaturePrice(levels.tp)}`,
          );
          activeHashSum = (activeHashSum + h) >>> 0;
          activeHashXor = (activeHashXor ^ h) >>> 0;
        }
        activeSignature = `${sortedActiveSnapshots.length}:${activeHashSum}:${activeHashXor}`;
      }
      // Order-independent rolling signature (count + sum + xor of per-trade hashes): no sort/join
      // of the whole set per pass; the keyed diff below is what decides which nodes change.
      const desiredHistory: Array<HistoryOverlayDesiredTrade<ClosedTradeSnapshot>> = [];
      let closedSignature = '';
      if (showAnyTradeHistoryOverlay) {
        let hashSum = 0;
        let hashXor = 0;
        for (const trade of visibleClosedTrades) {
          const content = getClosedTradeContent(trade);
          hashSum = (hashSum + content.hash) >>> 0;
          hashXor = (hashXor ^ content.hash) >>> 0;
          desiredHistory.push({ key: trade.key, contentKey: content.key, item: trade });
        }
        closedSignature = `${desiredHistory.length}:${hashSum}:${hashXor}`;
      }
      const sharedTradeForSignature = getSharedChartTrade();
      const sharedTradeSignature = sharedTradeForSignature && sharedTradeForSignature.symbol === normalizedChartSymbol
        ? `shared:${sharedTradeForSignature.ticket}:${activeTradeKeys.has(`trade:${sharedTradeForSignature.ticket}`) ? 'live' : 'annotated'}`
        : 'shared:none';
      const nextActiveSignature = [
        normalizedChartSymbol,
        timeframe,
        TRADE_HISTORY_PRESENTATION_VERSION,
        showTradeLevels ? 'levels:on' : 'levels:off',
        showTradeHistoryArrows ? 'arrows:on' : 'arrows:off',
        sharedTradeSignature,
        activeSignature,
      ].join('\n');
      const historyHeader = [
        normalizedChartSymbol,
        timeframe,
        TRADE_HISTORY_PRESENTATION_VERSION,
        showTradeHistoryLine ? 'history-lines:on' : 'history-lines:off',
        showTradeHistoryArrows ? 'arrows:on' : 'arrows:off',
        `line-opacity:${tradeHistoryLineOpacityPercent}`,
      ].join('\n');
      const nextHistorySignature = `${historyHeader}\n${closedSignature}`;

      const { activeChanged, historyChanged } = getTradeOverlayRedrawDecision({
        lastActiveSignature: lastActiveTradeOverlaySignatureRef.current,
        nextActiveSignature,
        lastHistorySignature: lastHistoryTradeOverlaySignatureRef.current,
        nextHistorySignature,
        forceActive,
        forceHistory,
      });
      if (!activeChanged && !historyChanged) {
        queueTradeOverlayRelayout();
        return;
      }

      if (activeChanged) {
        // A settings/theme/rebuild request (explicit `true`) or an externally cleared layer rebuilds every
        // active node. Everything else (a fill, a close, an SL/TP edit, a grace-timer pass) is reconciled
        // per trade/cluster key: unchanged nodes keep their DOM, listeners and size-cache entries.
        if (explicitActiveRebuild || lastActiveTradeOverlaySignatureRef.current === '') {
          clearTradeOverlayLayer('active');
          activeEntries.clear();
          activeUpdaters.clear();
          mountedEntryClusters.clear();
          previousEntryClusterByKey = new Map();
          previousSlClusterByKey = new Map();
          previousTpClusterByKey = new Map();
          previousActiveMarkerClusterByKey = new Map();
          lastClusterPartitionSignature = '';
          lastActiveTransformFingerprint = '';
          fullRebuild = true;
        }
        lastActiveTradeOverlaySignatureRef.current = nextActiveSignature;

        const themeKey = `${isChartSurfaceLight() ? 'L' : 'D'}${chartThemeRef.current.background ?? ''}|${tr('SL')}|${tr('TP')}`;
        const liveTradeKeys = new Set(nextActiveSnapshots.keys());
        const tradeLevels = new Map<string, TradeLevelOverride>();
        if (showTradeLevels) {
          for (const trade of sortedActiveSnapshots) {
            tradeLevels.set(
              trade.key,
              liveTradeKeys.has(trade.key) || visuallyRetainedActiveTradeKeys.has(trade.key)
                ? resolveTradeLevels(trade)
                : { sl: 0, tp: 0 },
            );
          }
        }
        const sharedTrade = getSharedChartTrade();
        const sharedActive = Boolean(
          sharedTrade
          && sharedTrade.symbol === normalizedChartSymbol
          && !activeTradeKeys.has(`trade:${sharedTrade.ticket}`),
        );
        latestActiveOverlayModel = {
          showTradeLevels,
          showTradeHistoryArrows,
          sortedActiveSnapshots,
          liveTradeKeys,
          visuallyRetainedActiveTradeKeys,
          tradeLevels,
          themeKey,
          sharedTrade,
          sharedActive,
        };
        reconcileActiveClusterOverlays(latestActiveOverlayModel, { trackNewNodes: true });
      }

      if (historyChanged) {
        // Presentation changes, explicit rebuilds and an externally cleared layer rebuild everything;
        // otherwise only the added/removed/changed trades/clusters touch the DOM.
        if (
          explicitHistoryRebuild
          || lastHistoryHeader !== historyHeader
          || lastHistoryTradeOverlaySignatureRef.current === ''
        ) {
          clearTradeOverlayLayer('history');
          historyEntries.clear();
          previousHistoryOpenClusterByKey = new Map();
          previousHistoryCloseClusterByKey = new Map();
          previousHistorySegmentClusterByKey = new Map();
          lastHistoryClusterPartitionSignature = '';
          lastHistoryTransformFingerprint = '';
          fullRebuild = true;
        }
        lastHistoryTradeOverlaySignatureRef.current = nextHistorySignature;
        lastHistoryHeader = historyHeader;

        const historyThemeKey = `${isChartSurfaceLight() ? 'L' : 'D'}${chartThemeRef.current.background ?? ''}|${chartThemeRef.current.candleUp}|${chartThemeRef.current.candleDown}`;
        latestHistoryOverlayModel = {
          showAnyTradeHistoryOverlay,
          showTradeHistoryLine,
          showTradeHistoryArrows,
          tradeHistoryLineOpacity,
          visibleClosedTrades: showAnyTradeHistoryOverlay ? visibleClosedTrades : [],
          themeKey: historyThemeKey,
        };
        if (showAnyTradeHistoryOverlay) {
          reconcileHistoryClusterOverlays(latestHistoryOverlayModel, { trackNewNodes: true });
        } else {
          historyEntries.clear();
          previousHistoryOpenClusterByKey = new Map();
          previousHistoryCloseClusterByKey = new Map();
          previousHistorySegmentClusterByKey = new Map();
          lastHistoryClusterPartitionSignature = '';
          lastHistoryTransformFingerprint = '';
        }
      }

      // New nodes are created hidden. A full rebuild is placed right now (no empty-overlay frame);
      // incremental passes coalesce into one rAF pass. Either way a node that still has no coordinates
      // afterwards gets a follow-up relayout.
      if (fullRebuild) {
        if (placementFrame !== null && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(placementFrame);
          placementFrame = null;
        }
        runPlacementPass();
      } else {
        schedulePlacementPass();
      }
    };

    const unbindSubscriptions = bindTradeOverlayRuntimeSubscriptions({
      activeTradeSnapshotsRef,
      buildClosedTradeFromEventSnapshot,
      buildImmediateClosedTrade,
      chartRef,
      clearFrozenEntryTime,
      clearStableActiveMarkerTime,
      clearTradeLevelRuntimeState,
      clearTradeLevelRuntimeStateByKey,
      clearTradeOverlayLayer,
      clearTradeOverlayVisualRuntime,
      closeSuppressedTradeKeysRef,
      drawingRuntimeContextRef,
      frozenEntryPricesRef,
      isActiveRef,
      optimisticClosedTradeSnapshotsRef,
      pendingClosedTradeSnapshotsRef,
      pendingMissingActiveTradesRef,
      persistTradeLevelOverrides,
      queueTradeOverlayRelayout,
      renderTradeOverlay,
      resetAccountTradeOverlayState: () => resetAccountTradeOverlayState(true),
      resolveSymbolTick,
      scheduleHistoryRefresh,
      symbol,
      tradeLevelCrossRefreshPendingRef,
    });
    return () => {
      if (syncActiveTradeClustersRef) {
        syncActiveTradeClustersRef.current = () => false;
      }
      if (syncHistoryTradeClustersRef) {
        syncHistoryTradeClustersRef.current = () => false;
      }
      clusteredLevelKeysRef?.current.clear();
      if (placementFrame !== null) window.cancelAnimationFrame(placementFrame);
      placementFrame = null;
      unbindSubscriptions();
    };
  }, [brokerAccountSessionScope, brokerTimeOffsetSec, clearTradeOverlayLayer, clearTradeOverlayVisualRuntime, getNearestCandleByTime, hydrateTradeLevelOverrides, isLivePriceSafeForCandles, persistTradeLevelOverrides, resolvedPriceDigits, symbol, timeframe, TRADE_HISTORY_PRESENTATION_VERSION, updateLabelPositions]);
};
