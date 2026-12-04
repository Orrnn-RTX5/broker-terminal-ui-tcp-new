import { useCallback, useEffect, useState } from 'react';
import type {
  Dispatch,
  MouseEvent as ReactMouseEvent,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from 'react';
import type { Coordinate, IChartApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts';

import { activateActiveChartSource } from '../../../services/activeChartSource';
import { openBottomDockTab } from '../../../services/bottomDockNavigation';
import {
  getCommittedBrokerAccountSessionScope,
  getCommittedBrokerAccountSessionScopeKey,
} from '../../../services/brokerSession';
import { captureFullPage } from '../../../services/screenshotService';
import { commandBus } from '../../../services/commandBus';
import { requireBarReplayAuth } from '../../../services/tradingAuthGate';
import type { IndicatorManager } from '../../../services/indicatorManager';
import { useAppStore } from '../../../store/useAppStore';
import { getChartPropertiesForSymbol, useChartSettingsStore, type ChartProperties } from '../../../store/useChartSettingsStore';
import { toggleChartBackgroundLogoInStore } from '../../../utils/brokerWatermark';
import { isEditableContextTarget } from '../../../utils/browserContextMenuGuard';
import type { ChartTemplate } from '../../../store/useTemplateStore';
import type { AddChartIndicatorRequest } from '../model/indicatorRequest';
import type { Candle, ChartType, Timeframe } from '../../../types/chart';
import { getReplayUnsupportedReason } from '../../bar-replay/aggregation';
import { isBarReplayEnabled, isReplayTradingEnabled } from '../../bar-replay/flags';
import { useReplayStore } from '../../bar-replay/useReplayStore';

export interface TradingChartContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  clickPrice?: number;
  clickTime?: number;
  livePrice?: number;
}

interface UseTradingChartContextMenuStateResult {
  backgroundImageDialogOpen: boolean;
  ctxAutoScroll: boolean;
  ctxChartShift: boolean;
  ctxMenu: TradingChartContextMenuState;
  ctxShowTradeHistory: boolean;
  ctxShowTradeHistoryLine: boolean;
  ctxShowTradeLevels: boolean;
  localChartType: ChartType;
  setBackgroundImageDialogOpen: Dispatch<SetStateAction<boolean>>;
  setCtxAutoScroll: Dispatch<SetStateAction<boolean>>;
  setCtxChartShift: Dispatch<SetStateAction<boolean>>;
  setCtxMenu: Dispatch<SetStateAction<TradingChartContextMenuState>>;
  setCtxShowTradeHistory: Dispatch<SetStateAction<boolean>>;
  setCtxShowTradeHistoryLine: Dispatch<SetStateAction<boolean>>;
  setCtxShowTradeLevels: Dispatch<SetStateAction<boolean>>;
  setLocalChartType: Dispatch<SetStateAction<ChartType>>;
  setTemplateDialogMode: Dispatch<SetStateAction<'save' | 'load'>>;
  setTemplateDialogOpen: Dispatch<SetStateAction<boolean>>;
  templateDialogMode: 'save' | 'load';
  templateDialogOpen: boolean;
}

export function useTradingChartContextMenuState(
  symbol: string,
  chartType: ChartType,
): UseTradingChartContextMenuStateResult {
  const [ctxMenu, setCtxMenu] = useState<TradingChartContextMenuState>({
    visible: false,
    x: 0,
    y: 0,
  });
  const [ctxAutoScroll, setCtxAutoScroll] = useState(() => (
    getChartPropertiesForSymbol(useChartSettingsStore.getState(), symbol).chartAutoScroll
  ));
  const [ctxChartShift, setCtxChartShift] = useState(() => (
    getChartPropertiesForSymbol(useChartSettingsStore.getState(), symbol).chartShift
  ));
  const [ctxShowTradeLevels, setCtxShowTradeLevels] = useState(() => (
    getChartPropertiesForSymbol(useChartSettingsStore.getState(), symbol).showTradeLevels
  ));
  const [ctxShowTradeHistory, setCtxShowTradeHistory] = useState(() => (
    getChartPropertiesForSymbol(useChartSettingsStore.getState(), symbol).showTradeHistoryArrows
  ));
  const [ctxShowTradeHistoryLine, setCtxShowTradeHistoryLine] = useState(() => (
    getChartPropertiesForSymbol(useChartSettingsStore.getState(), symbol).showTradeHistory
  ));
  const [localChartType, setLocalChartType] = useState<ChartType>(chartType);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [templateDialogMode, setTemplateDialogMode] = useState<'save' | 'load'>('save');
  const [backgroundImageDialogOpen, setBackgroundImageDialogOpen] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs optimistic menu/template chartType state with external chartType prop updates (e.g. toolbar or shortcut) without keeping stale overrides
    setLocalChartType(chartType);
  }, [chartType]);

  return {
    backgroundImageDialogOpen,
    ctxAutoScroll,
    ctxChartShift,
    ctxMenu,
    ctxShowTradeHistory,
    ctxShowTradeHistoryLine,
    ctxShowTradeLevels,
    localChartType,
    setBackgroundImageDialogOpen,
    setCtxAutoScroll,
    setCtxChartShift,
    setCtxMenu,
    setCtxShowTradeHistory,
    setCtxShowTradeHistoryLine,
    setCtxShowTradeLevels,
    setLocalChartType,
    setTemplateDialogMode,
    setTemplateDialogOpen,
    templateDialogMode,
    templateDialogOpen,
  };
}

interface UseTradingChartContextMenuControllerOptions {
  activeChartSourceId: string;
  activeTimeframe: Timeframe;
  addLocalIndicator: (request: AddChartIndicatorRequest) => boolean;
  applyChartTypeInPlace: (type: ChartType) => boolean;
  chartRef?: RefObject<IChartApi | null>;
  chartSettingsRef: MutableRefObject<ChartProperties>;
  clearLocalIndicators: () => void;
  containerRef?: RefObject<HTMLDivElement | null>;
  currentCandleRef?: RefObject<Candle | null>;
  lastRenderedCandlesRef?: RefObject<Candle[]>;
  livePriceRef?: RefObject<number | null>;
  localChartType?: ChartType;
  seriesRef?: RefObject<ISeriesApi<SeriesType> | null>;
  loadHistory: (symbol: string, timeframe: Timeframe) => Promise<void>;
  localIndicatorManager: IndicatorManager;
  panelId?: string;
  persistCurrentIndicators: () => void;
  prevTimeframeRef: MutableRefObject<Timeframe>;
  refreshCurrentIndicators: () => void;
  removeLocalIndicator?: (id: string) => boolean;
  resetViewportOnRefresh?: () => void;
  setBackgroundImageDialogOpen?: Dispatch<SetStateAction<boolean>>;
  setCtxAutoScroll: Dispatch<SetStateAction<boolean>>;
  setCtxMenu: Dispatch<SetStateAction<TradingChartContextMenuState>>;
  setCtxShowTradeHistory: Dispatch<SetStateAction<boolean>>;
  setCtxShowTradeHistoryLine: Dispatch<SetStateAction<boolean>>;
  setCtxShowTradeLevels: Dispatch<SetStateAction<boolean>>;
  setLocalChartType: Dispatch<SetStateAction<ChartType>>;
  setTemplateDialogMode: Dispatch<SetStateAction<'save' | 'load'>>;
  setTemplateDialogOpen: Dispatch<SetStateAction<boolean>>;
  symbol: string;
  timeframe: Timeframe;
  toggleLocalIndicator?: (id: string) => boolean;
}

const toChartUnixSeconds = (rawTime: Time | null): number | undefined => {
  if (rawTime === null || rawTime === undefined) return undefined;
  if (typeof rawTime === 'number') {
    return Number.isFinite(rawTime) && rawTime > 0 ? rawTime : undefined;
  }
  if (typeof rawTime === 'string') {
    const parsedMs = Date.parse(rawTime);
    return Number.isFinite(parsedMs) && parsedMs > 0 ? Math.floor(parsedMs / 1000) : undefined;
  }
  if (typeof rawTime === 'object' && 'year' in rawTime && 'month' in rawTime && 'day' in rawTime) {
    return Math.floor(Date.UTC(rawTime.year, rawTime.month - 1, rawTime.day) / 1000);
  }
  return undefined;
};

export function useTradingChartContextMenuController({
  activeChartSourceId,
  activeTimeframe,
  addLocalIndicator,
  applyChartTypeInPlace,
  chartRef,
  chartSettingsRef,
  clearLocalIndicators,
  containerRef,
  currentCandleRef,
  lastRenderedCandlesRef,
  livePriceRef,
  localChartType,
  seriesRef,
  loadHistory,
  localIndicatorManager,
  panelId,
  persistCurrentIndicators,
  prevTimeframeRef,
  refreshCurrentIndicators,
  removeLocalIndicator,
  resetViewportOnRefresh,
  setBackgroundImageDialogOpen,
  setCtxAutoScroll,
  setCtxMenu,
  setCtxShowTradeHistory,
  setCtxShowTradeHistoryLine,
  setCtxShowTradeLevels,
  setLocalChartType,
  setTemplateDialogMode,
  setTemplateDialogOpen,
  symbol,
  timeframe,
  toggleLocalIndicator,
}: UseTradingChartContextMenuControllerOptions) {
  const handleContextMenu = useCallback((event: ReactMouseEvent) => {
    if (isEditableContextTarget(event.target)) return;
    event.preventDefault();
    activateActiveChartSource(activeChartSourceId);

    let node: HTMLElement | null = event.target as HTMLElement;
    while (node) {
      if (node.hasAttribute('data-id') || node.classList.contains('chart-svg-overlay')) {
        return;
      }
      node = node.parentElement;
    }

    // T10: resolve the clicked price at menu-open time via the series scale.
    // Fail-closed: any missing ref or invalid conversion leaves clickPrice
    // undefined so the order dialog shows a blank price field as today.
    let clickPrice: number | undefined;
    let clickTime: number | undefined;
    try {
      const series = seriesRef?.current ?? null;
      const chart = chartRef?.current ?? null;
      const container = containerRef?.current ?? null;
      if (container) {
        const rect = container.getBoundingClientRect();
        const paneX = event.clientX - rect.left;
        const paneY = event.clientY - rect.top;
        if (series && typeof series.coordinateToPrice === 'function' && Number.isFinite(paneY)) {
          const raw = series.coordinateToPrice(paneY as Coordinate);
          if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
            clickPrice = raw;
          }
        }
        if (chart && Number.isFinite(paneX) && paneX >= 0) {
          const timeScale = chart.timeScale();
          const directTime = typeof timeScale.coordinateToTime === 'function'
            ? toChartUnixSeconds(timeScale.coordinateToTime(paneX as Coordinate))
            : undefined;
          if (directTime !== undefined) {
            clickTime = directTime;
          } else if (typeof timeScale.coordinateToLogical === 'function') {
            const logical = timeScale.coordinateToLogical(paneX as Coordinate);
            const candles = lastRenderedCandlesRef?.current ?? [];
            if (typeof logical === 'number' && Number.isFinite(logical) && candles.length > 0) {
              const idx = Math.max(0, Math.min(candles.length - 1, Math.round(logical)));
              const snapped = candles[idx]?.time;
              if (typeof snapped === 'number' && Number.isFinite(snapped) && snapped > 0) {
                clickTime = snapped;
              }
            }
          }
        }
      }
    } catch {
      clickPrice = undefined;
      clickTime = undefined;
    }

    const replayState = isBarReplayEnabled() ? useReplayStore.getState() : null;
    const targetPanelKey = panelId || 'main-chart';
    const isFrozenReplayHere = Boolean(
      replayState
      && replayState.status !== 'idle'
      && replayState.status !== 'selecting'
      && (
        replayState.activePanelId === targetPanelKey
        || (replayState.syncAllPanels && (replayState.symbol ?? '').trim().toUpperCase() === symbol.trim().toUpperCase())
      ),
    );
    const replayReferencePrice = isFrozenReplayHere
      ? (replayState?.simQuote?.bid ?? currentCandleRef?.current?.close ?? lastRenderedCandlesRef?.current?.at(-1)?.close)
      : undefined;

    const rawLivePrice = livePriceRef?.current
      ?? currentCandleRef?.current?.close
      ?? lastRenderedCandlesRef?.current?.at(-1)?.close;
    const effectiveLivePrice = replayReferencePrice ?? rawLivePrice;
    const livePrice = typeof effectiveLivePrice === 'number' && Number.isFinite(effectiveLivePrice) && effectiveLivePrice > 0
      ? effectiveLivePrice
      : undefined;

    setCtxMenu({ visible: true, x: event.clientX, y: event.clientY, clickPrice, clickTime, livePrice });
  }, [activeChartSourceId, chartRef, containerRef, currentCandleRef, lastRenderedCandlesRef, livePriceRef, panelId, seriesRef, setCtxMenu, symbol]);

  const handleCtxReplayFromHere = useCallback((targetTimeSec?: number) => {
    if (!isBarReplayEnabled()) return;
    if (!requireBarReplayAuth(symbol)) return;
    const effectiveChartType = localChartType ?? 'candlestick';
    const unsupported = getReplayUnsupportedReason({
      symbol,
      chartType: effectiveChartType,
      timeframe: activeTimeframe,
    });
    if (unsupported) {
      useReplayStore.getState().showNotice({
        kind: 'warning',
        message: unsupported,
        placement: 'top',
      });
      return;
    }

    const targetPanelKey = panelId || 'main-chart';
    const replay = useReplayStore.getState();
    const chartCandles = lastRenderedCandlesRef?.current ?? [];
    const hasValidTarget = typeof targetTimeSec === 'number' && Number.isFinite(targetTimeSec) && targetTimeSec > 0;

    if (replay.status !== 'idle' && replay.activePanelId === targetPanelKey) {
      if (hasValidTarget) {
        void replay.selectBarTime(targetTimeSec, chartCandles);
      } else {
        replay.enterSelectionMode();
      }
      return;
    }

    const scopeKey = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
    const appState = useAppStore.getState();
    const tickSymbols = Object.keys(appState.ticks || {});
    const availableSymbols = tickSymbols.length > 0
      ? new Set(tickSymbols.map((sym) => sym.trim().toUpperCase()))
      : null;

    replay.openReplay({
      panelId: targetPanelKey,
      symbol,
      timeframe: activeTimeframe,
      chartType: effectiveChartType,
      accountScopeKey: scopeKey,
      isSymbolAvailable: availableSymbols
        ? (candidate) => availableSymbols.has(candidate.trim().toUpperCase())
        : undefined,
      ...(hasValidTarget ? { initialStartTimeSec: targetTimeSec, initialCandlesHint: chartCandles } : {}),
    });

    if (isReplayTradingEnabled()) {
      openBottomDockTab('Replay');
    }
  }, [activeTimeframe, lastRenderedCandlesRef, localChartType, panelId, symbol]);

  const closeCtxMenu = useCallback(() => {
    setCtxMenu(previous => ({ ...previous, visible: false }));
  }, [setCtxMenu]);

  const handleCtxChartTypeChange = useCallback((type: ChartType) => {
    applyChartTypeInPlace(type);
    setLocalChartType(type);
    requestAnimationFrame(() => {
      setTimeout(() => {
        commandBus.dispatch({
          type: 'SET_CHART_TYPE',
          payload: { chartType: type, targetContextId: activeChartSourceId },
        });
      }, 0);
    });
  }, [activeChartSourceId, applyChartTypeInPlace, setLocalChartType]);

  const handleCtxTimeframeChange = useCallback((nextTimeframe: Timeframe) => {
    if (isBarReplayEnabled()) {
      const replay = useReplayStore.getState();
      const targetPanelKey = panelId || 'main-chart';
      if (
        replay.status !== 'idle'
        && replay.status !== 'selecting'
        && replay.activePanelId === targetPanelKey
      ) {
        void replay.switchTimeframe(nextTimeframe).then((switched) => {
          if (!switched) return;
          commandBus.dispatch({
            type: 'SET_TIMEFRAME',
            payload: { timeframe: nextTimeframe, targetContextId: activeChartSourceId, panelId },
          });
        });
        return;
      }
    }
    commandBus.dispatch({
      type: 'SET_TIMEFRAME',
      payload: { timeframe: nextTimeframe, targetContextId: activeChartSourceId, panelId },
    });
  }, [activeChartSourceId, panelId]);

  const handleCtxToggleGrid = useCallback(() => {
    const next = !chartSettingsRef.current.showGrid;
    useChartSettingsStore.getState().updateSymbolProperty(symbol, 'showGrid', next);
  }, [chartSettingsRef, symbol]);

  const handleCtxGridTypeChange = useCallback((gridType: ChartProperties['gridType']) => {
    const store = useChartSettingsStore.getState();
    store.updateSymbolProperty(symbol, 'gridType', gridType);
    if (gridType === 'mt5') store.updateSymbolProperty(symbol, 'gridLineStyle', 'dashed');
    store.updateSymbolProperty(symbol, 'showGrid', true);
  }, [symbol]);

  const handleCtxGridLineStyleChange = useCallback((gridLineStyle: ChartProperties['gridLineStyle']) => {
    const store = useChartSettingsStore.getState();
    store.updateSymbolProperty(symbol, 'gridLineStyle', gridLineStyle);
    store.updateSymbolProperty(symbol, 'showGrid', true);
  }, [symbol]);

  const handleCtxToggleVolumes = useCallback(() => {
    const store = useChartSettingsStore.getState();
    const currentProperties = store.symbolProperties[symbol] || store.globalProperties;
    const next = !(currentProperties.showTickVolumes || currentProperties.showRealVolumes);
    store.updateSymbolProperty(symbol, 'showTickVolumes', next);
    store.updateSymbolProperty(symbol, 'showRealVolumes', false);
  }, [symbol]);

  const handleCtxToggleOHLC = useCallback(() => {
    const store = useChartSettingsStore.getState();
    const currentProperties = store.symbolProperties[symbol] || store.globalProperties;
    store.updateSymbolProperty(symbol, 'showOHLC', !currentProperties.showOHLC);
  }, [symbol]);

  const handleCtxToggleBackgroundLogo = useCallback(() => {
    toggleChartBackgroundLogoInStore(symbol);
  }, [symbol]);

  const handleCtxOpenBackgroundImage = useCallback(() => {
    setBackgroundImageDialogOpen?.(true);
  }, [setBackgroundImageDialogOpen]);

  const handleCtxToggleAutoScroll = useCallback(() => {
    const store = useChartSettingsStore.getState();
    const next = !getChartPropertiesForSymbol(store, symbol).chartAutoScroll;
    store.updateSymbolProperty(symbol, 'chartAutoScroll', next);
    setCtxAutoScroll(next);
    commandBus.dispatch({
      type: 'SET_AUTO_SCROLL',
      payload: { enabled: next, targetContextId: activeChartSourceId },
    });
  }, [activeChartSourceId, setCtxAutoScroll, symbol]);

  const handleCtxToggleTradeLevels = useCallback(() => {
    const store = useChartSettingsStore.getState();
    const next = !(getChartPropertiesForSymbol(store, symbol).showTradeLevels !== false);
    store.updateSymbolProperty(symbol, 'showTradeLevels', next);
    setCtxShowTradeLevels(next);
    window.dispatchEvent(new CustomEvent('rtx:flush-trade-overlay'));
  }, [setCtxShowTradeLevels, symbol]);

  const handleCtxToggleTradeHistory = useCallback(() => {
    const store = useChartSettingsStore.getState();
    const next = !(getChartPropertiesForSymbol(store, symbol).showTradeHistoryArrows !== false);
    store.updateSymbolProperty(symbol, 'showTradeHistoryArrows', next);
    setCtxShowTradeHistory(next);
    window.dispatchEvent(new CustomEvent('rtx:flush-trade-overlay'));
  }, [setCtxShowTradeHistory, symbol]);

  const handleCtxToggleTradeHistoryLine = useCallback(() => {
    const store = useChartSettingsStore.getState();
    const next = !(getChartPropertiesForSymbol(store, symbol).showTradeHistory !== false);
    store.updateSymbolProperty(symbol, 'showTradeHistory', next);
    setCtxShowTradeHistoryLine(next);
    window.dispatchEvent(new CustomEvent('rtx:flush-trade-overlay'));
  }, [setCtxShowTradeHistoryLine, symbol]);

  const handleCtxZoomIn = useCallback(() => {
    commandBus.dispatch({ type: 'ZOOM_IN', payload: { targetContextId: activeChartSourceId } });
  }, [activeChartSourceId]);

  const handleCtxZoomOut = useCallback(() => {
    commandBus.dispatch({ type: 'ZOOM_OUT', payload: { targetContextId: activeChartSourceId } });
  }, [activeChartSourceId]);

  const handleOpenTemplateDialog = useCallback((mode: 'save' | 'load') => {
    setTemplateDialogMode(mode);
    setTemplateDialogOpen(true);
  }, [setTemplateDialogMode, setTemplateDialogOpen]);

  const handleLoadTemplate = useCallback((template: ChartTemplate) => {
    setLocalChartType(template.chartType as ChartType);
    commandBus.dispatch({
      type: 'SET_CHART_TYPE',
      payload: { chartType: template.chartType as ChartType, targetContextId: activeChartSourceId },
    });
    commandBus.dispatch({
      type: 'SET_TIMEFRAME',
      payload: { timeframe: template.timeframe, targetContextId: activeChartSourceId, panelId },
    });

    const settingsStore = useChartSettingsStore.getState();
    settingsStore.updateSymbolProperty(symbol, 'showGrid', template.showGrid);
    settingsStore.updateSymbolProperty(
      symbol,
      'gridType',
      template.gridType === 'square' || template.gridType === 'scale' || template.gridType === 'mt5'
        ? template.gridType
        : 'mt5',
    );
    const gridLineStyle = template.gridLineStyle === 'solid' ? 'solid' : 'dashed';
    settingsStore.updateSymbolProperty(symbol, 'gridLineStyle', gridLineStyle);
    settingsStore.updateSymbolProperty(symbol, 'showTickVolumes', template.showVolumes);
    settingsStore.updateSymbolProperty(symbol, 'showRealVolumes', false);

    localIndicatorManager.clearAll();
    for (const indicator of template.indicators) {
      addLocalIndicator({
        id: indicator.id,
        name: indicator.name,
        indicatorType: indicator.type,
        params: indicator.parameters ?? indicator.params,
        visible: indicator.visible,
        color: indicator.color,
        lineWidth: indicator.lineWidth,
        lineStyle: indicator.lineStyle,
        appliedPrice: indicator.appliedPrice,
        upperColor: indicator.upperColor,
        lowerColor: indicator.lowerColor,
        window: indicator.window,
      });
    }
    refreshCurrentIndicators();
    persistCurrentIndicators();

    // The chart settings effect switches both grid renderers together.
    console.log('[TradingChart] Loading template:', template);
    setTemplateDialogOpen(false);
  }, [
    activeChartSourceId,
    addLocalIndicator,
    localIndicatorManager,
    panelId,
    persistCurrentIndicators,
    refreshCurrentIndicators,
    setLocalChartType,
    setTemplateDialogOpen,
    symbol,
  ]);

  const handleCtxOpenNewOrder = useCallback((draft?: { orderType?: string; side?: string; price?: number }) => {
    window.dispatchEvent(new CustomEvent('openNewOrder', {
      detail: { symbol, targetContextId: activeChartSourceId, draft },
    }));
  }, [activeChartSourceId, symbol]);

  const handleCtxOpenDOM = useCallback(() => {
    window.dispatchEvent(new CustomEvent('openDepthOfMarket', { detail: { symbol } }));
  }, [symbol]);

  const handleCtxRefresh = useCallback(() => {
    resetViewportOnRefresh?.();
    void loadHistory(symbol, prevTimeframeRef.current || timeframe);
  }, [loadHistory, prevTimeframeRef, resetViewportOnRefresh, symbol, timeframe]);

  const handleCtxSaveAsPicture = useCallback(() => {
    captureFullPage();
  }, []);

  const handleCtxOpenProperties = useCallback(() => {
    window.dispatchEvent(new CustomEvent('openChartProperties', {
      detail: {
        symbol,
        timeframe: activeTimeframe,
        targetContextId: activeChartSourceId,
      },
    }));
  }, [activeChartSourceId, activeTimeframe, symbol]);

  const handleCtxRemoveIndicator = useCallback((id: string) => {
    if (removeLocalIndicator) {
      removeLocalIndicator(id);
      return;
    }
    commandBus.dispatch({
      type: 'REMOVE_INDICATOR',
      payload: { id, targetContextId: activeChartSourceId },
    });
  }, [activeChartSourceId, removeLocalIndicator]);

  const handleCtxToggleIndicator = useCallback((id: string) => {
    if (toggleLocalIndicator) {
      toggleLocalIndicator(id);
      return;
    }
    commandBus.dispatch({
      type: 'TOGGLE_INDICATOR',
      payload: { id, targetContextId: activeChartSourceId },
    });
  }, [activeChartSourceId, toggleLocalIndicator]);

  const handleCtxModifyIndicator = useCallback((indicatorId: string) => {
    commandBus.dispatch({
      type: 'OPEN_INDICATOR_PROPERTIES',
      payload: {
        indicatorId,
        targetContextId: activeChartSourceId,
        symbol,
      },
    });
  }, [activeChartSourceId, symbol]);

  const handleCtxOpenIndicatorList = useCallback((indicatorId?: string) => {
    commandBus.dispatch({
      type: 'OPEN_INDICATOR_LIST',
      payload: {
        ...(indicatorId ? { indicatorId } : {}),
        targetContextId: activeChartSourceId,
        symbol,
      },
    });
  }, [activeChartSourceId, symbol]);

  return {
    closeCtxMenu,
    handleContextMenu,
    handleCtxChartTypeChange,
    handleCtxGridTypeChange,
    handleCtxGridLineStyleChange,
    handleCtxDeleteIndicators: clearLocalIndicators,
    handleCtxModifyIndicator,
    handleCtxOpenBackgroundImage,
    handleCtxOpenDOM,
    handleCtxOpenIndicatorList,
    handleCtxOpenNewOrder,
    handleCtxOpenProperties,
    handleCtxRefresh,
    handleCtxRemoveIndicator,
    handleCtxReplayFromHere,
    handleCtxSaveAsPicture,
    handleCtxTimeframeChange,
    handleCtxToggleAutoScroll,
    handleCtxToggleBackgroundLogo,
    handleCtxToggleGrid,
    handleCtxToggleIndicator,
    handleCtxToggleOHLC,
    handleCtxToggleTradeHistory,
    handleCtxToggleTradeHistoryLine,
    handleCtxToggleTradeLevels,
    handleCtxToggleVolumes,
    handleCtxZoomIn,
    handleCtxZoomOut,
    handleLoadTemplate,
    handleOpenTemplateDialog,
  };
}
