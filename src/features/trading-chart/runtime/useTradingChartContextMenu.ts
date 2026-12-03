import { useCallback, useEffect, useState } from 'react';
import type {
  Dispatch,
  MouseEvent as ReactMouseEvent,
  MutableRefObject,
  RefObject,
  SetStateAction,
} from 'react';
import type { Coordinate, ISeriesApi, SeriesType } from 'lightweight-charts';

import { activateActiveChartSource } from '../../../services/activeChartSource';
import { captureFullPage } from '../../../services/screenshotService';
import { commandBus } from '../../../services/commandBus';
import type { IndicatorManager } from '../../../services/indicatorManager';
import { getChartPropertiesForSymbol, useChartSettingsStore, type ChartProperties } from '../../../store/useChartSettingsStore';
import { toggleChartBackgroundLogoInStore } from '../../../utils/brokerWatermark';
import { isEditableContextTarget } from '../../../utils/browserContextMenuGuard';
import type { ChartTemplate } from '../../../store/useTemplateStore';
import type { AddChartIndicatorRequest } from '../model/indicatorRequest';
import type { Candle, ChartType, Timeframe } from '../../../types/chart';
import { isBarReplayEnabled } from '../../bar-replay/flags';
import { useReplayStore } from '../../bar-replay/useReplayStore';

export interface TradingChartContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  clickPrice?: number;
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
  chartSettingsRef: MutableRefObject<ChartProperties>;
  clearLocalIndicators: () => void;
  containerRef?: RefObject<HTMLDivElement | null>;
  currentCandleRef?: RefObject<Candle | null>;
  lastRenderedCandlesRef?: RefObject<Candle[]>;
  livePriceRef?: RefObject<number | null>;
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

export function useTradingChartContextMenuController({
  activeChartSourceId,
  activeTimeframe,
  addLocalIndicator,
  applyChartTypeInPlace,
  chartSettingsRef,
  clearLocalIndicators,
  containerRef,
  currentCandleRef,
  lastRenderedCandlesRef,
  livePriceRef,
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
    try {
      const series = seriesRef?.current ?? null;
      const container = containerRef?.current ?? null;
      if (series && container && typeof series.coordinateToPrice === 'function') {
        const rect = container.getBoundingClientRect();
        const paneY = event.clientY - rect.top;
        if (Number.isFinite(paneY)) {
          const raw = series.coordinateToPrice(paneY as Coordinate);
          if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
            clickPrice = raw;
          }
        }
      }
    } catch {
      clickPrice = undefined;
    }

    const rawLivePrice = livePriceRef?.current
      ?? currentCandleRef?.current?.close
      ?? lastRenderedCandlesRef?.current?.at(-1)?.close;
    const livePrice = typeof rawLivePrice === 'number' && Number.isFinite(rawLivePrice) && rawLivePrice > 0
      ? rawLivePrice
      : undefined;

    setCtxMenu({ visible: true, x: event.clientX, y: event.clientY, clickPrice, livePrice });
  }, [activeChartSourceId, containerRef, currentCandleRef, lastRenderedCandlesRef, livePriceRef, seriesRef, setCtxMenu]);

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
