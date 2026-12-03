import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { IChartApi, IPriceLine, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { onSessionChange } from '../../services/brokerSession';
import { commandBus } from '../../services/commandBus';
import { drawingManager } from '../../services/drawingManager';
import type { IndicatorManager } from '../../services/indicatorManager';
import type { ChartProperties } from '../../store/useChartSettingsStore';
import type { Candle, ChartType, Timeframe } from '../../types/chart';
import { formatChartSeriesData, getDisplayVolume, getVolumeBarColor, shouldRecomputeMarketGapSeparatorsForCandle, shouldShowVolumeForChartType } from '../../components/TradingChart.helpers';
import type { PeriodSeparator } from '../../utils/periodSeparators';
import { getChartDisplayOffsetSeconds, getTradingChartShiftRightOffset } from '../../utils/chartTimeFormat';
import { isBarReplayEnabled } from './flags';
import { ReplayIndicatorSyncScheduler } from './replayIndicatorSync';
import { SyncedReplayPanelController } from './syncedPanelManager';
import {
  getActiveReplayBaseBarsSnapshot,
  getActiveReplayBaseTimeframe,
  getActiveReplayBoundaryOffsetSeconds,
  getActiveReplayFetcher,
  useReplayStore,
} from './useReplayStore';

export interface UseChartBarReplayBindingOptions {
  panelId: string;
  chartContextId?: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  brokerAccountSessionScope: string;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<SeriesType> | null>;
  volumeRef: RefObject<ISeriesApi<SeriesType> | null>;
  overlayRef?: RefObject<HTMLDivElement | null>;
  askPriceLineRef?: RefObject<IPriceLine | null>;
  lastPriceLineRef?: RefObject<IPriceLine | null>;
  candlesRef: RefObject<Candle[]>;
  lastRenderedCandlesRef: RefObject<Candle[]>;
  currentCandleRef: RefObject<Candle | null>;
  brokerTimeOffsetSecRef?: RefObject<number>;
  periodSeparatorsRef?: RefObject<PeriodSeparator[]>;
  chartSettingsRef: RefObject<ChartProperties>;
  chartThemeRef: RefObject<import('../../types/chart').TradingViewChartTheme>;
  localIndicatorManager: IndicatorManager;
  isDisposedRef: RefObject<boolean>;
  updateChartData: (
    candles: Candle[],
    chartType?: ChartType,
    options?: {
      immediate?: boolean;
      resetVisibleRange?: boolean;
      suppressGlobalVisibleRangeReset?: boolean;
      releaseLivePaintAfterRender?: boolean;
      finishLoadingAfterRender?: boolean;
      reason?: string;
    },
  ) => void;
  updateLegendDOM: (open: number, high: number, low: number, close: number, volume: number) => void;
  repaintLivePriceOverlayFromCurrentPrice: (candle: Candle) => void;
  scheduleDrawingRenderAfterChartData: (activeSymbol: string, activeTimeframe: Timeframe) => void;
  schedulePeriodSeparatorRender?: () => void;
  onRestoreLiveAfterReplay: (restoreTimeframe: Timeframe, visibleRange: { from: number; to: number } | null) => void;
}

export interface ChartBarReplayBindingResult {
  isReplayActiveOnPanel: boolean;
  isReplayDataFrozen: boolean;
  isSyncedReplayPanel: boolean;
}

/**
 * Isolates all Bar Replay chart-surface synchronization in one zero-overhead hook.
 * Supports primary replay panels, synced multi-chart secondary panels, future
 * drawing hiding, and high-speed indicator throttling.
 */
export const useChartBarReplayBinding = (
  options: UseChartBarReplayBindingOptions,
): ChartBarReplayBindingResult => {
  const {
    panelId,
    chartContextId,
    symbol,
    timeframe,
    chartType,
    brokerAccountSessionScope,
    chartRef,
    seriesRef,
    volumeRef,
    overlayRef,
    askPriceLineRef,
    lastPriceLineRef,
    candlesRef,
    lastRenderedCandlesRef,
    currentCandleRef,
    brokerTimeOffsetSecRef,
    periodSeparatorsRef,
    chartSettingsRef,
    chartThemeRef,
    localIndicatorManager,
    isDisposedRef,
    updateChartData,
    updateLegendDOM,
    repaintLivePriceOverlayFromCurrentPrice,
    scheduleDrawingRenderAfterChartData,
    schedulePeriodSeparatorRender,
    onRestoreLiveAfterReplay,
  } = options;

  const featureEnabled = isBarReplayEnabled();

  const activePanelId = useReplayStore((state) => (featureEnabled ? state.activePanelId : null));
  const status = useReplayStore((state) => (featureEnabled ? state.status : 'idle'));
  const replaySymbol = useReplayStore((state) => (featureEnabled ? state.symbol : null));
  const replayTimeframe = useReplayStore((state) => (featureEnabled ? state.timeframe : null));
  const cursorSec = useReplayStore((state) => (featureEnabled ? state.cursorSec : null));
  const speed = useReplayStore((state) => (featureEnabled ? state.speed : 1));
  const syncAllPanels = useReplayStore((state) => (featureEnabled ? state.syncAllPanels : false));
  const dataRevision = useReplayStore((state) => (featureEnabled ? state.dataRevision : 0));

  const isPrimaryReplayPanel = featureEnabled && status !== 'idle' && activePanelId === panelId;
  const isSyncedReplayPanel = (
    featureEnabled
    && syncAllPanels
    && status !== 'idle'
    && status !== 'selecting'
    && activePanelId !== null
    && activePanelId !== panelId
    && cursorSec !== null
  );
  const isReplayActiveOnPanel = isPrimaryReplayPanel || isSyncedReplayPanel;
  const isReplayDataFrozen = (isPrimaryReplayPanel && status !== 'selecting') || isSyncedReplayPanel;

  const wasReplayActiveRef = useRef(false);
  const wasReplayFrozenRef = useRef(false);
  const lastAppliedRevisionRef = useRef(0);
  const previousSymbolRef = useRef(symbol);
  const previousScopeRef = useRef(brokerAccountSessionScope);
  const restoreSnapshotRef = useRef<{ timeframe: Timeframe; visibleRange: { from: number; to: number } | null } | null>(null);
  const syncedControllerRef = useRef<SyncedReplayPanelController | null>(null);
  const syncedGenRef = useRef(0);
  const indicatorSyncRef = useRef<ReplayIndicatorSyncScheduler | null>(null);
  const replayDrawingRafRef = useRef<number | null>(null);

  const cancelReplayDrawingRaf = useCallback(() => {
    if (replayDrawingRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(replayDrawingRafRef.current);
      replayDrawingRafRef.current = null;
    }
  }, []);

  const flushReplayDrawingRender = useCallback(() => {
    cancelReplayDrawingRaf();
    if (isDisposedRef.current || !overlayRef?.current) return;
    drawingManager.renderContext(overlayRef.current, { skipIfUnchanged: true });
  }, [cancelReplayDrawingRaf, isDisposedRef, overlayRef]);

  // Coalesced, non-starving single-rAF drawing refresh for high-speed replay (10x–30x):
  // never cancels an already-queued frame so Long/Short Position live PnL & exit lines
  // stay responsive at up to 60fps instead of starving behind rapid 33ms ticks.
  const scheduleReplayDrawingRender = useCallback((activeSymbol: string, activeTf: Timeframe) => {
    if (!overlayRef?.current) {
      scheduleDrawingRenderAfterChartData(activeSymbol, activeTf);
      return;
    }
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      if (!isDisposedRef.current) {
        drawingManager.renderContext(overlayRef.current, { skipIfUnchanged: true });
      }
      return;
    }
    if (replayDrawingRafRef.current !== null) return;
    replayDrawingRafRef.current = window.requestAnimationFrame(() => {
      replayDrawingRafRef.current = null;
      if (isDisposedRef.current || !overlayRef.current) return;
      drawingManager.renderContext(overlayRef.current, { skipIfUnchanged: true });
    });
  }, [isDisposedRef, overlayRef, scheduleDrawingRenderAfterChartData]);

  // Register panel presence so ReplayToolbar knows when multi-chart sync is available.
  useEffect(() => {
    if (!featureEnabled || !panelId) return;
    const store = useReplayStore.getState();
    store.registerChartPanel(panelId);
    return () => {
      useReplayStore.getState().unregisterChartPanel(panelId);
    };
  }, [featureEnabled, panelId]);

  // Manage high-speed indicator scheduler lifecycle.
  useEffect(() => {
    const scheduler = new ReplayIndicatorSyncScheduler(localIndicatorManager);
    indicatorSyncRef.current = scheduler;
    return () => {
      scheduler.dispose();
      if (indicatorSyncRef.current === scheduler) {
        indicatorSyncRef.current = null;
      }
    };
  }, [localIndicatorManager]);

  // Flush any throttled indicator & drawing recalculations immediately when playback pauses/ends.
  useEffect(() => {
    if (status !== 'playing') {
      indicatorSyncRef.current?.flushIfPending();
      if (isReplayDataFrozen) {
        flushReplayDrawingRender();
      }
    }
  }, [flushReplayDrawingRender, isReplayDataFrozen, status]);

  useEffect(() => () => {
    cancelReplayDrawingRaf();
  }, [cancelReplayDrawingRaf]);

  // Keep Replay drawings strictly scoped to the active Replay session:
  // - While Replay is active, track newly placed drawings as replay-ephemeral and hide
  //   them (plus future pre-existing drawings) whenever replay steps back / cuts earlier.
  // - When Replay exits back to the live chart, reset any armed tool to cursor and
  //   remove all replay-created drawings without touching live chart drawings.
  useEffect(() => {
    if (!featureEnabled || !chartContextId) return;
    if (isReplayActiveOnPanel) {
      wasReplayActiveRef.current = true;
    } else if (wasReplayActiveRef.current) {
      wasReplayActiveRef.current = false;
      if (drawingManager.ownsActiveDrawing(chartContextId)) {
        commandBus.dispatch({
          type: 'SELECT_TOOL',
          payload: { tool: 'cursor', targetContextId: chartContextId },
        });
      }
    }
    const nextCutoff = isReplayDataFrozen && cursorSec !== null ? cursorSec : null;
    drawingManager.setReplayStateForContext(chartContextId, {
      active: isReplayActiveOnPanel,
      cutoffSec: nextCutoff,
    });
  }, [chartContextId, cursorSec, featureEnabled, isReplayActiveOnPanel, isReplayDataFrozen]);

  // Always clear replay drawing state on unmount.
  useEffect(() => () => {
    if (chartContextId) {
      drawingManager.setReplayStateForContext(chartContextId, {
        active: false,
        cutoffSec: null,
      });
    }
  }, [chartContextId]);

  // Capture restore snapshot once when replay enters this panel (primary or synced).
  useEffect(() => {
    if (!featureEnabled) return;
    if (isReplayActiveOnPanel && !restoreSnapshotRef.current) {
      let visibleRange: { from: number; to: number } | null = null;
      try {
        const range = chartRef.current?.timeScale().getVisibleRange();
        if (range && typeof range.from === 'number' && typeof range.to === 'number') {
          visibleRange = { from: range.from, to: range.to };
        }
      } catch {
        // Ignore disposed time scale.
      }
      restoreSnapshotRef.current = { timeframe, visibleRange };
    }
  }, [chartRef, featureEnabled, isReplayActiveOnPanel, timeframe]);

  const paintReplayCandlesToSurface = useCallback((params: {
    replayCandles: Candle[];
    latest: Candle | null;
    incremental: boolean;
    activeTf: Timeframe;
    isPlayingNow: boolean;
  }) => {
    const { replayCandles, latest, incremental, activeTf, isPlayingNow } = params;
    if (isDisposedRef.current || !chartRef.current || !seriesRef.current) return;

    // Remove stale live ASK / LAST price lines during replay so faraway live prices
    // never compress the historical replay Y-axis auto-scale.
    if (askPriceLineRef?.current) {
      try {
        seriesRef.current.removePriceLine(askPriceLineRef.current);
      } catch {
        // Ignore already-removed price line.
      }
      askPriceLineRef.current = null;
    }
    if (lastPriceLineRef?.current) {
      try {
        seriesRef.current.removePriceLine(lastPriceLineRef.current);
      } catch {
        // Ignore already-removed price line.
      }
      lastPriceLineRef.current = null;
    }

    if (incremental && latest && lastRenderedCandlesRef.current.length > 0) {
      try {
        const prevLastTime = lastRenderedCandlesRef.current[lastRenderedCandlesRef.current.length - 1]?.time ?? null;
        const isNewBarAppend = prevLastTime !== null && latest.time > prevLastTime;
        let prevScrollPos: number | null = null;
        if (isNewBarAppend) {
          try {
            const pos = chartRef.current.timeScale().scrollPosition();
            if (typeof pos === 'number' && Number.isFinite(pos)) {
              prevScrollPos = pos;
            }
          } catch {
            // Ignore disposed time scale.
          }
        }

        const settings = chartSettingsRef.current;
        const marketGapOptions = {
          symbol,
          timeframe: activeTf,
          brokerOffsetSeconds: brokerTimeOffsetSecRef?.current ?? 0,
          separatorOffsetSeconds: (time: number) => getChartDisplayOffsetSeconds(time, activeTf, brokerTimeOffsetSecRef?.current ?? 0),
          periodSeparatorInterval: settings.periodSeparatorInterval,
        };
        const formatted = formatChartSeriesData(
          [latest],
          chartType,
          chartThemeRef.current,
          settings,
          marketGapOptions,
          { includeVolumeData: false, assumeSortedUnique: true },
        );
        const point = formatted.seriesData[0];
        if (point) {
          seriesRef.current.update(point as never);
        }
        if (
          volumeRef.current
          && shouldShowVolumeForChartType(chartType)
          && (settings.showTickVolumes || settings.showRealVolumes)
        ) {
          volumeRef.current.update({
            time: latest.time as Time,
            value: getDisplayVolume(latest, settings),
            color: getVolumeBarColor(latest, chartType, chartThemeRef.current),
          } as never);
        }

        if (isNewBarAppend && prevScrollPos !== null) {
          const rightOffset = Math.max(
            8,
            getTradingChartShiftRightOffset(activeTf, settings.chartShift),
          );
          if (prevScrollPos >= -2 && prevScrollPos <= rightOffset + 1) {
            try {
              chartRef.current.timeScale().scrollToPosition(rightOffset, false);
            } catch {
              // Ignore disposed time scale.
            }
          }
        }

        candlesRef.current = replayCandles;
        lastRenderedCandlesRef.current = replayCandles;
        currentCandleRef.current = latest;

        if (
          periodSeparatorsRef
          && shouldRecomputeMarketGapSeparatorsForCandle(replayCandles, latest, marketGapOptions)
        ) {
          periodSeparatorsRef.current = formatChartSeriesData(
            replayCandles,
            chartType,
            chartThemeRef.current,
            settings,
            marketGapOptions,
            { includeVolumeData: false },
          ).periodSeparators;
        }
        schedulePeriodSeparatorRender?.();

        updateLegendDOM(latest.open, latest.high, latest.low, latest.close, getDisplayVolume(latest, settings));
        repaintLivePriceOverlayFromCurrentPrice(latest);

        if (indicatorSyncRef.current) {
          indicatorSyncRef.current.syncIncremental(replayCandles, latest, {
            isPlaying: isPlayingNow,
            speed,
          });
        } else {
          localIndicatorManager.setOHLCData(replayCandles.map((bar) => ({
            time: bar.time as Time,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: bar.volume,
          })));
        }
        scheduleReplayDrawingRender(symbol, activeTf);
        return;
      } catch {
        // Fall through to authoritative full setData if lightweight-charts rejects an out-of-order incremental point.
      }
    }

    candlesRef.current = replayCandles;
    lastRenderedCandlesRef.current = replayCandles;
    currentCandleRef.current = latest;
    updateChartData(replayCandles, chartType, {
      immediate: true,
      resetVisibleRange: false,
      suppressGlobalVisibleRangeReset: true,
      releaseLivePaintAfterRender: false,
      finishLoadingAfterRender: true,
      reason: 'bar-replay',
    });

    if (indicatorSyncRef.current) {
      indicatorSyncRef.current.syncFull(replayCandles);
    }

    // Frame the cut/jumped replay edge comfortably with right-side breathing room & auto-scaled Y axis.
    try {
      seriesRef.current.priceScale().applyOptions({ autoScale: true });
      const rightOffset = getTradingChartShiftRightOffset(
        activeTf,
        chartSettingsRef.current.chartShift,
      );
      chartRef.current.timeScale().scrollToPosition(Math.max(8, rightOffset), false);
    } catch {
      // Ignore disposed chart/timeScale.
    }
  }, [
    askPriceLineRef,
    brokerTimeOffsetSecRef,
    candlesRef,
    chartRef,
    chartSettingsRef,
    chartThemeRef,
    chartType,
    currentCandleRef,
    isDisposedRef,
    lastPriceLineRef,
    lastRenderedCandlesRef,
    localIndicatorManager,
    periodSeparatorsRef,
    repaintLivePriceOverlayFromCurrentPrice,
    schedulePeriodSeparatorRender,
    scheduleReplayDrawingRender,
    seriesRef,
    speed,
    symbol,
    updateChartData,
    updateLegendDOM,
    volumeRef,
  ]);

  // Paint replayed candles on PRIMARY replay panel (O(1) incremental on steps, full setData on jumps/TF switches).
  useEffect(() => {
    if (!isPrimaryReplayPanel || status === 'selecting' || dataRevision === 0 || dataRevision === lastAppliedRevisionRef.current) {
      return;
    }
    if (isDisposedRef.current || !chartRef.current || !seriesRef.current) return;

    const state = useReplayStore.getState();
    if (state.activePanelId !== panelId || state.status === 'idle' || state.status === 'selecting') {
      return;
    }
    lastAppliedRevisionRef.current = dataRevision;

    const replayCandles = state.candles;
    const latest = state.latestCandle ?? replayCandles[replayCandles.length - 1] ?? null;
    paintReplayCandlesToSurface({
      replayCandles,
      latest,
      incremental: state.lastUpdateIncremental,
      activeTf: replayTimeframe ?? timeframe,
      isPlayingNow: state.status === 'playing',
    });
  }, [
    chartRef,
    dataRevision,
    isDisposedRef,
    isPrimaryReplayPanel,
    paintReplayCandlesToSurface,
    panelId,
    replayTimeframe,
    seriesRef,
    status,
    timeframe,
  ]);

  // Paint synced replayed candles on SECONDARY panels in multi-chart mode.
  useEffect(() => {
    if (!isSyncedReplayPanel || cursorSec === null || !symbol) {
      syncedControllerRef.current?.reset();
      return;
    }
    if (isDisposedRef.current || !chartRef.current || !seriesRef.current) return;

    if (!syncedControllerRef.current) {
      syncedControllerRef.current = new SyncedReplayPanelController();
    }

    const gen = ++syncedGenRef.current;
    const controller = syncedControllerRef.current;
    const state = useReplayStore.getState();

    void controller
      .syncToCursor({
        symbol,
        timeframe,
        cursorSec,
        boundaryOffsetSeconds: brokerTimeOffsetSecRef?.current ?? getActiveReplayBoundaryOffsetSeconds(),
        primarySymbol: state.symbol,
        primaryBaseTimeframe: getActiveReplayBaseTimeframe(),
        primaryBaseBars: getActiveReplayBaseBarsSnapshot(),
        fetcher: getActiveReplayFetcher(),
      })
      .then((result) => {
        if (!result || gen !== syncedGenRef.current || isDisposedRef.current) return;
        const latestState = useReplayStore.getState();
        if (
          !latestState.syncAllPanels
          || latestState.status === 'idle'
          || latestState.status === 'selecting'
          || latestState.activePanelId === panelId
        ) {
          return;
        }
        paintReplayCandlesToSurface({
          replayCandles: result.candles,
          latest: result.latestCandle,
          incremental: result.incremental,
          activeTf: timeframe,
          isPlayingNow: latestState.status === 'playing',
        });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally triggered on cursor/revision/symbol/timeframe changes
  }, [isSyncedReplayPanel, cursorSec, dataRevision, symbol, timeframe, panelId]);

  // Dispose secondary sync controller cleanly on unmount.
  useEffect(() => () => {
    syncedControllerRef.current?.dispose();
    syncedControllerRef.current = null;
  }, []);

  // Restore live chart history and visible range on exit from replay (or when multi-chart sync turns off).
  useEffect(() => {
    if (!featureEnabled) return;
    if (isReplayDataFrozen) {
      wasReplayFrozenRef.current = true;
      return;
    }
    if (wasReplayFrozenRef.current && !isReplayActiveOnPanel) {
      wasReplayFrozenRef.current = false;
      lastAppliedRevisionRef.current = 0;
      syncedControllerRef.current?.reset();
      indicatorSyncRef.current?.reset();
      const restore = restoreSnapshotRef.current;
      restoreSnapshotRef.current = null;
      onRestoreLiveAfterReplay(restore?.timeframe ?? timeframe, restore?.visibleRange ?? null);
    }
  }, [featureEnabled, isReplayActiveOnPanel, isReplayDataFrozen, onRestoreLiveAfterReplay, timeframe]);

  // Exit replay cleanly with notice if the primary chart symbol changes during replay.
  useEffect(() => {
    const prevSymbol = previousSymbolRef.current;
    previousSymbolRef.current = symbol;
    if (!featureEnabled || !isPrimaryReplayPanel) return;
    if (prevSymbol && symbol && prevSymbol !== symbol && replaySymbol && replaySymbol !== symbol) {
      useReplayStore.getState().handleSymbolChanged(symbol);
    }
  }, [featureEnabled, isPrimaryReplayPanel, replaySymbol, symbol]);

  // Exit replay cleanly on logout / account switch / broker change.
  useEffect(() => {
    const prevScope = previousScopeRef.current;
    previousScopeRef.current = brokerAccountSessionScope;
    if (!featureEnabled) return;
    if (prevScope !== brokerAccountSessionScope && isPrimaryReplayPanel) {
      useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    }
  }, [brokerAccountSessionScope, featureEnabled, isPrimaryReplayPanel]);

  useEffect(() => {
    if (!featureEnabled || !isPrimaryReplayPanel) return;
    return onSessionChange((reason) => {
      if (reason === 'logout' || reason === 'account_change' || reason === 'broker_url_change') {
        useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
      }
    });
  }, [featureEnabled, isPrimaryReplayPanel]);

  // Exit replay cleanly on primary chart unmount (leaving zero timers/subscriptions/guards behind).
  useEffect(() => () => {
    if (!featureEnabled) return;
    const state = useReplayStore.getState();
    if (state.activePanelId === panelId && state.status !== 'idle') {
      state.exitReplay({ saveSession: false, showSummary: false });
    }
  }, [featureEnabled, panelId]);

  return {
    isReplayActiveOnPanel,
    isReplayDataFrozen,
    isSyncedReplayPanel,
  };
};
