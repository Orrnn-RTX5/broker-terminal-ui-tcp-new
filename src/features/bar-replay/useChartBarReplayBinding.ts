import { useEffect, useRef, type RefObject } from 'react';
import type { IChartApi, IPriceLine, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { onSessionChange } from '../../services/brokerSession';
import type { IndicatorManager } from '../../services/indicatorManager';
import type { ChartProperties } from '../../store/useChartSettingsStore';
import type { Candle, ChartType, Timeframe } from '../../types/chart';
import { formatChartSeriesData, getDisplayVolume, getVolumeBarColor, shouldRecomputeMarketGapSeparatorsForCandle, shouldShowVolumeForChartType } from '../../components/TradingChart.helpers';
import type { PeriodSeparator } from '../../utils/periodSeparators';
import { getChartDisplayOffsetSeconds, getTradingChartShiftRightOffset } from '../../utils/chartTimeFormat';
import { isBarReplayEnabled } from './flags';
import { useReplayStore } from './useReplayStore';

export interface UseChartBarReplayBindingOptions {
  panelId: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  brokerAccountSessionScope: string;
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<SeriesType> | null>;
  volumeRef: RefObject<ISeriesApi<SeriesType> | null>;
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
}

/**
 * Isolates all Bar Replay chart-surface synchronization in one zero-overhead hook.
 * When `isBarReplayEnabled()` is false or replay is inactive on this panel, no
 * chart mutations occur.
 */
export const useChartBarReplayBinding = (
  options: UseChartBarReplayBindingOptions,
): ChartBarReplayBindingResult => {
  const {
    panelId,
    symbol,
    timeframe,
    chartType,
    brokerAccountSessionScope,
    chartRef,
    seriesRef,
    volumeRef,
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
  const dataRevision = useReplayStore((state) => (featureEnabled ? state.dataRevision : 0));

  const isReplayActiveOnPanel = featureEnabled && status !== 'idle' && activePanelId === panelId;
  const isReplayDataFrozen = isReplayActiveOnPanel && status !== 'selecting';

  const wasReplayFrozenRef = useRef(false);
  const lastAppliedRevisionRef = useRef(0);
  const previousSymbolRef = useRef(symbol);
  const previousScopeRef = useRef(brokerAccountSessionScope);
  const restoreSnapshotRef = useRef<{ timeframe: Timeframe; visibleRange: { from: number; to: number } | null } | null>(null);

  // Capture restore snapshot once when replay enters this panel.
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

  // Paint replayed candles into lightweight-charts (O(1) incremental on steps, full setData on jumps/TF switches).
  useEffect(() => {
    if (!isReplayDataFrozen || dataRevision === 0 || dataRevision === lastAppliedRevisionRef.current) {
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

    if (state.lastUpdateIncremental && latest && lastRenderedCandlesRef.current.length > 0) {
      try {
        const settings = chartSettingsRef.current;
        const activeTf = replayTimeframe ?? timeframe;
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

        localIndicatorManager.setOHLCData(replayCandles.map((bar) => ({
          time: bar.time as Time,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
        })));
        scheduleDrawingRenderAfterChartData(symbol, activeTf);
        return;
      } catch {
        // Fall through to authoritative full setData if lightweight-charts rejects an out-of-order incremental point.
      }
    }

    candlesRef.current = replayCandles;
    currentCandleRef.current = latest;
    updateChartData(replayCandles, chartType, {
      immediate: true,
      resetVisibleRange: false,
      suppressGlobalVisibleRangeReset: true,
      releaseLivePaintAfterRender: false,
      finishLoadingAfterRender: true,
      reason: 'bar-replay',
    });

    // Frame the cut/jumped replay edge comfortably with right-side breathing room & auto-scaled Y axis.
    try {
      seriesRef.current.priceScale().applyOptions({ autoScale: true });
      const rightOffset = getTradingChartShiftRightOffset(
        replayTimeframe ?? timeframe,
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
    dataRevision,
    isDisposedRef,
    isReplayDataFrozen,
    lastPriceLineRef,
    lastRenderedCandlesRef,
    localIndicatorManager,
    panelId,
    periodSeparatorsRef,
    repaintLivePriceOverlayFromCurrentPrice,
    replayTimeframe,
    scheduleDrawingRenderAfterChartData,
    schedulePeriodSeparatorRender,
    seriesRef,
    symbol,
    timeframe,
    updateChartData,
    updateLegendDOM,
    volumeRef,
  ]);

  // Restore live chart history and visible range on exit from replay.
  useEffect(() => {
    if (!featureEnabled) return;
    if (isReplayDataFrozen) {
      wasReplayFrozenRef.current = true;
      return;
    }
    if (wasReplayFrozenRef.current && !isReplayActiveOnPanel) {
      wasReplayFrozenRef.current = false;
      lastAppliedRevisionRef.current = 0;
      const restore = restoreSnapshotRef.current;
      restoreSnapshotRef.current = null;
      onRestoreLiveAfterReplay(restore?.timeframe ?? timeframe, restore?.visibleRange ?? null);
    }
  }, [featureEnabled, isReplayActiveOnPanel, isReplayDataFrozen, onRestoreLiveAfterReplay, timeframe]);

  // Exit replay cleanly with notice if the chart symbol changes during replay.
  useEffect(() => {
    const prevSymbol = previousSymbolRef.current;
    previousSymbolRef.current = symbol;
    if (!featureEnabled || !isReplayActiveOnPanel) return;
    if (prevSymbol && symbol && prevSymbol !== symbol && replaySymbol && replaySymbol !== symbol) {
      useReplayStore.getState().handleSymbolChanged(symbol);
    }
  }, [featureEnabled, isReplayActiveOnPanel, replaySymbol, symbol]);

  // Exit replay cleanly on logout / account switch / broker change.
  useEffect(() => {
    const prevScope = previousScopeRef.current;
    previousScopeRef.current = brokerAccountSessionScope;
    if (!featureEnabled) return;
    if (prevScope !== brokerAccountSessionScope && isReplayActiveOnPanel) {
      useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
    }
  }, [brokerAccountSessionScope, featureEnabled, isReplayActiveOnPanel]);

  useEffect(() => {
    if (!featureEnabled || !isReplayActiveOnPanel) return;
    return onSessionChange((reason) => {
      if (reason === 'logout' || reason === 'account_change' || reason === 'broker_url_change') {
        useReplayStore.getState().exitReplay({ saveSession: false, showSummary: false });
      }
    });
  }, [featureEnabled, isReplayActiveOnPanel]);

  // Exit replay cleanly on chart unmount (leaving zero timers/subscriptions/guards behind).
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
  };
};
