import { Eye, EyeOff, Minus, Plus, Settings, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  Dispatch,
  MouseEvent as ReactMouseEvent,
  RefObject,
  SetStateAction,
} from 'react';
import { ChartContextMenu } from '../../../components/ChartContextMenu';
import { ChartSymbolTrigger } from '../../../components/ChartSymbolDropdown';
import { ChartTemplateDialog } from '../../../components/ChartTemplateDialog';
import { ChartBackgroundImageDialog } from '../../../components/dialogs/ChartBackgroundImageDialog';
import { DrawingContextMenu } from '../../../components/DrawingContextMenu';
import { OneClickTrading } from '../../../components/OneClickTrading';
import { commandBus } from '../../../services/commandBus';
import { drawingManager } from '../../../services/drawingManager';
import type { IndicatorConfig } from '../../../services/indicatorManager';
import { activateActiveChartSource, getActiveChartSourceId } from '../../../services/activeChartSource';
import { formatShortcutString } from '../../../utils/platformShortcut';
import {
  getShortcutEventTarget,
  isShortcutInput,
  isShortcutLocalScope,
  isShortcutOverlay,
  shouldIgnoreShortcutEvent,
} from '../../../services/keyboardShortcutManager';
import type { SymbolMarketStatusState } from '../../../hooks/useSymbolMarketStatus';
import { getChartDirectionalQuoteColors, type ChartProperties } from '../../../store/useChartSettingsStore';
import { useOneClickTradingActive } from '../../../store/useOneClickDisclaimerStore';
import { useDrawingToolPreferencesStore } from '../../../store/useDrawingToolPreferencesStore';
import { isFramelessElectronDesktopShell } from '../../../utils/webRuntime';
import { isChartBackgroundLogoVisible } from '../../../utils/brokerWatermark';
import { DEFAULT_TEMPLATE_COLORS, type ChartTemplate } from '../../../store/useTemplateStore';
import type {
  ChartType,
  LivePriceOverlayColors,
  Timeframe,
  TradingViewChartTheme,
} from '../../../types/chart';
import type { AddChartIndicatorRequest } from '../model/indicatorRequest';
import { getIndicatorSpec } from '../model/indicatorSpecs';
import { LIVE_PRICE_SCALE_WIDTH_FALLBACK_PX } from '../../../components/TradingChart.helpers';
import { CHART_AXIS_FONT_FAMILY } from './chartTheme';
import { ChartBarReplayHost } from '../../bar-replay/components/ChartBarReplayHost';
import { isReplayTradingEnabled } from '../../bar-replay/flags';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import type { Candle } from '../../../types/chart';

type LoadingPhase = 'connecting' | 'receiving' | 'no-data' | 'ready' | 'hidden';

const ZOOM_BUTTON_CLASS_NAME = 'grid size-8 cursor-pointer place-items-center rounded hover:bg-[var(--ctx-hover,#3b3b40)] focus-visible:outline-2 focus-visible:outline-[var(--ctx-blue,#60a5fa)]';

const formatIndicatorLegendSummary = (indicator: IndicatorConfig): { compactLabel: string; fullLabel: string } => {
  const spec = getIndicatorSpec(indicator.type);
  const paramValues = spec
    ? spec.parameters
      .map((paramSpec) => indicator.parameters?.[paramSpec.key] ?? paramSpec.defaultValue)
      .filter((value) => value !== undefined && value !== null && value !== '')
    : Object.values(indicator.parameters ?? {}).filter(
      (value) => typeof value === 'number' || typeof value === 'string',
    );
  const paramSuffix = paramValues.length > 0 ? `(${paramValues.join(', ')})` : '';
  const shortName = spec?.shortName ?? indicator.name;
  return {
    compactLabel: `${shortName}${paramSuffix}`,
    fullLabel: paramValues.length > 0 ? `${indicator.name} (${paramValues.join(', ')})` : indicator.name,
  };
};

interface TextInputOverlay {
  x: number;
  y: number;
  time: number;
  price: number;
}

interface ChartContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  clickPrice?: number;
  clickTime?: number;
  livePrice?: number;
}

interface TradingChartViewProps {
  activeChartSourceId: string;
  activeTemplateId?: string | null;
  activeTimeframe: Timeframe;
  addLocalIndicator: (request: AddChartIndicatorRequest) => boolean;
  backgroundImageDialogOpen?: boolean;
  bindDrawingManagerToChart: () => boolean;
  centerRef: RefObject<HTMLDivElement | null>;
  chartSettings: ChartProperties;
  chartTheme: TradingViewChartTheme;
  closeCtxMenu: () => void;
  containerRef: RefObject<HTMLDivElement | null>;
  ctxAutoScroll: boolean;
  ctxMenu: ChartContextMenuState;
  ctxShowTradeHistory: boolean;
  ctxShowTradeHistoryLine: boolean;
  ctxShowTradeLevels: boolean;
  currentIndicators: IndicatorConfig[];
  indicatorsHidden?: boolean;
  indicatorsLocked?: boolean;
  drawingRuntimeContextRef: RefObject<{ contextId: string; accountScope?: string; symbol: string; timeframe: Timeframe }>;
  handleContextMenu: (event: ReactMouseEvent) => void;
  handleCtxChartTypeChange: (type: ChartType) => void;
  handleCtxGridTypeChange: (gridType: ChartProperties['gridType']) => void;
  handleCtxGridLineStyleChange: (gridLineStyle: ChartProperties['gridLineStyle']) => void;
  handleCtxDeleteIndicators: () => void;
  handleCtxModifyIndicator?: (id: string) => void;
  handleCtxOpenBackgroundImage?: () => void;
  handleCtxOpenDOM: () => void;
  handleCtxOpenIndicatorList?: (indicatorId?: string) => void;
  handleCtxOpenNewOrder: (draft?: { orderType?: string; side?: string; price?: number }) => void;
  handleCtxOpenProperties: () => void;
  handleCtxRefresh: () => void;
  handleCtxRemoveIndicator?: (id: string) => void;
  handleCtxReplayFromHere?: (timeSec?: number) => void;
  handleCtxSaveAsPicture: () => void;
  handleCtxTimeframeChange: (timeframe: Timeframe) => void;
  handleCtxToggleAutoScroll: () => void;
  handleCtxToggleBackgroundLogo?: () => void;
  handleCtxToggleGrid: () => void;
  handleCtxToggleIndicator?: (id: string) => void;
  handleCtxToggleOHLC: () => void;
  handleCtxToggleTradeHistory: () => void;
  handleCtxToggleTradeHistoryLine: () => void;
  handleCtxToggleTradeLevels: () => void;
  handleCtxToggleVolumes: () => void;
  handleCtxZoomIn: () => void;
  handleCtxZoomOut: () => void;
  handleLoadTemplate: (template: ChartTemplate) => void;
  handleOpenTemplateDialog: (mode: 'save' | 'load') => void;
  onTemplateSaved?: (template: ChartTemplate) => void;
  horizLineRef: RefObject<HTMLDivElement | null>;
  initialLivePriceOverlayColors: LivePriceOverlayColors;
  isActive: boolean;
  isAdvancedUntitledLight: boolean;
  livePriceBadgeRef: RefObject<HTMLDivElement | null>;
  livePriceCountdownRef: RefObject<HTMLSpanElement | null>;
  livePriceLineRef: RefObject<HTMLDivElement | null>;
  livePriceValueRef: RefObject<HTMLSpanElement | null>;
  loadingMessageIdx: number;
  loadingMessages: string[];
  loadingPhase: LoadingPhase;
  retainedPublicChartSurface: boolean;
  localChartType: ChartType;
  marketStatus: SymbolMarketStatusState;
  maxVolume?: number;
  minVolume?: number;
  ohlcCloseRef: RefObject<HTMLSpanElement | null>;
  ohlcHighRef: RefObject<HTMLSpanElement | null>;
  ohlcLowRef: RefObject<HTMLSpanElement | null>;
  ohlcOpenRef: RefObject<HTMLSpanElement | null>;
  overlayRef: RefObject<HTMLDivElement | null>;
  periodSeparatorOverlayRef?: RefObject<HTMLDivElement | null>;
  panelId?: string;
  priceDigits?: number;
  priceLabelRef: RefObject<HTMLDivElement | null>;
  setBackgroundImageDialogOpen?: Dispatch<SetStateAction<boolean>>;
  setTemplateDialogOpen: Dispatch<SetStateAction<boolean>>;
  setTextInputOverlay: Dispatch<SetStateAction<TextInputOverlay | null>>;
  setTextInputValue: Dispatch<SetStateAction<string>>;
  showOneClick: boolean;
  symbol: string;
  templateDialogMode: 'save' | 'load';
  templateDialogOpen: boolean;
  textInputOverlay: TextInputOverlay | null;
  textInputValue: string;
  timeframe: Timeframe;
  timeLabelRef: RefObject<HTMLDivElement | null>;
  toggleOneClickTrading: () => void;
  tradeAllowed: boolean;
  accountCatalogLoading?: boolean;
  tr: <T>(source: T, values?: Record<string, unknown>) => T;
  useEnterpriseLightChartPalette: boolean;
  vertLineRef: RefObject<HTMLDivElement | null>;
  volumeStep?: number;
  chartRef?: RefObject<IChartApi | null>;
  seriesRef?: RefObject<ISeriesApi<SeriesType> | null>;
  replayPanelId?: string;
  isReplayActiveOnPanel?: boolean;
  isReplayToolbarDocked?: boolean;
  getCandlesForSelection?: () => readonly Candle[];
}

export const TradingChartView = (props: TradingChartViewProps) => {
  const {
    activeChartSourceId, activeTemplateId, activeTimeframe, addLocalIndicator, backgroundImageDialogOpen = false,
    bindDrawingManagerToChart, centerRef,
    chartSettings, chartTheme, closeCtxMenu, containerRef, ctxAutoScroll,
    ctxMenu, ctxShowTradeHistory, ctxShowTradeHistoryLine, ctxShowTradeLevels,
    currentIndicators, indicatorsHidden = false, indicatorsLocked = false,
    drawingRuntimeContextRef, handleContextMenu, handleCtxChartTypeChange,
    handleCtxGridTypeChange, handleCtxGridLineStyleChange,
    handleCtxDeleteIndicators, handleCtxModifyIndicator, handleCtxOpenBackgroundImage, handleCtxOpenDOM,
    handleCtxOpenIndicatorList, handleCtxOpenNewOrder, handleCtxOpenProperties,
    handleCtxRefresh, handleCtxRemoveIndicator, handleCtxReplayFromHere, handleCtxSaveAsPicture, handleCtxTimeframeChange,
    handleCtxToggleAutoScroll, handleCtxToggleBackgroundLogo, handleCtxToggleGrid, handleCtxToggleIndicator,
    handleCtxToggleOHLC, handleCtxToggleTradeHistory, handleCtxToggleTradeHistoryLine,
    handleCtxToggleTradeLevels, handleCtxToggleVolumes, handleCtxZoomIn, handleCtxZoomOut,
    handleLoadTemplate, handleOpenTemplateDialog, onTemplateSaved, horizLineRef, initialLivePriceOverlayColors,
    isActive, isAdvancedUntitledLight, livePriceBadgeRef, livePriceCountdownRef, livePriceLineRef,
    livePriceValueRef, loadingMessageIdx, loadingMessages, loadingPhase, retainedPublicChartSurface, localChartType,
    marketStatus, maxVolume, minVolume, ohlcCloseRef, ohlcHighRef, ohlcLowRef, ohlcOpenRef,
    overlayRef, periodSeparatorOverlayRef, panelId, priceDigits, priceLabelRef, setBackgroundImageDialogOpen, setTemplateDialogOpen,
    setTextInputOverlay, setTextInputValue, showOneClick, symbol, templateDialogMode,
    templateDialogOpen, textInputOverlay, textInputValue, timeframe, timeLabelRef,
    toggleOneClickTrading, tradeAllowed, accountCatalogLoading = false, tr, useEnterpriseLightChartPalette, vertLineRef,
    volumeStep, chartRef, seriesRef, replayPanelId, isReplayActiveOnPanel = false,
    isReplayToolbarDocked = isReplayActiveOnPanel,
    getCandlesForSelection,
  } = props;

  const replayBottomOffsetPx = isReplayToolbarDocked ? 36 : 0;

  const [zoomControlsOpen, setZoomControlsOpen] = useState(false);
  const [indicatorPillMenu, setIndicatorPillMenu] = useState<{ indicatorId: string; x: number; y: number } | null>(null);
  const zoomControlsRef = useRef<HTMLDivElement>(null);
  const closeZoomMode = useCallback(() => {
    if (zoomControlsRef.current?.contains(document.activeElement)) {
      containerRef.current?.focus({ preventScroll: true });
    }
    setZoomControlsOpen(false);
  }, [containerRef]);

  useEffect(() => {
    if (!indicatorPillMenu) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIndicatorPillMenu(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [indicatorPillMenu]);

  const openIndicatorProperties = useCallback((indicatorId: string) => {
    if (indicatorsLocked) return;
    if (handleCtxModifyIndicator) {
      handleCtxModifyIndicator(indicatorId);
      return;
    }
    if (handleCtxOpenIndicatorList) {
      handleCtxOpenIndicatorList(indicatorId);
      return;
    }
    commandBus.dispatch({
      type: 'OPEN_INDICATOR_PROPERTIES',
      payload: { indicatorId, targetContextId: activeChartSourceId, symbol },
    });
  }, [activeChartSourceId, handleCtxModifyIndicator, handleCtxOpenIndicatorList, indicatorsLocked, symbol]);

  const toggleIndicatorFromHud = useCallback((indicatorId: string) => {
    if (indicatorsLocked || indicatorsHidden) return;
    if (handleCtxToggleIndicator) {
      handleCtxToggleIndicator(indicatorId);
      return;
    }
    commandBus.dispatch({
      type: 'TOGGLE_INDICATOR',
      payload: { id: indicatorId, targetContextId: activeChartSourceId },
    });
  }, [activeChartSourceId, handleCtxToggleIndicator, indicatorsHidden, indicatorsLocked]);

  const removeIndicatorFromHud = useCallback((indicatorId: string) => {
    if (indicatorsLocked) return;
    if (handleCtxRemoveIndicator) {
      handleCtxRemoveIndicator(indicatorId);
      return;
    }
    commandBus.dispatch({
      type: 'REMOVE_INDICATOR',
      payload: { id: indicatorId, targetContextId: activeChartSourceId },
    });
  }, [activeChartSourceId, handleCtxRemoveIndicator, indicatorsLocked]);

  const openIndicatorListFromHud = useCallback((indicatorId?: string) => {
    if (handleCtxOpenIndicatorList) {
      handleCtxOpenIndicatorList(indicatorId);
      return;
    }
    commandBus.dispatch({
      type: 'OPEN_INDICATOR_LIST',
      payload: {
        ...(indicatorId ? { indicatorId } : {}),
        targetContextId: activeChartSourceId,
        symbol,
      },
    });
  }, [activeChartSourceId, handleCtxOpenIndicatorList, symbol]);

  useEffect(() => {
    if (!isActive || !zoomControlsOpen || ctxMenu.visible) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || shouldIgnoreShortcutEvent(event)
        || isShortcutInput(event) || isShortcutOverlay(event) || isShortcutLocalScope(event)) return;

      const focusedChart = getShortcutEventTarget(event)?.closest<HTMLElement>('.rtx-chart-wrapper');
      const contextId = focusedChart?.dataset.chartContextId ?? getActiveChartSourceId();
      if (contextId !== activeChartSourceId) return;

      event.preventDefault();
      event.stopPropagation();
      closeZoomMode();
    };

    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [activeChartSourceId, closeZoomMode, ctxMenu.visible, isActive, zoomControlsOpen]);

  const oneClickActive = useOneClickTradingActive();

  return (
    <div
      className="rtx-chart-wrapper relative w-full h-full bg-[#0d0d0d]"
      data-chart-context-id={activeChartSourceId}
      data-show-background-logo={isChartBackgroundLogoVisible(chartSettings) ? 'true' : 'false'}
      dir="ltr"
      data-cursor="cross"
      onContextMenu={handleContextMenu}
    >

      {/* ── Inline Text Input Overlay (for text drawing tool) ── */}
      {textInputOverlay && (
        <div
          className="rtx-chart-text-input-popover fixed z-[9999] flex flex-col gap-1 p-2 rounded shadow-2xl"
          style={{
            left: textInputOverlay.x,
            top: textInputOverlay.y,
            background: 'var(--rtx-chart-text-input-bg, #18181b)',
            border: '1px solid var(--rtx-chart-text-input-border, #3f3f46)',
            transform: 'translate(-50%, -120%)',
            minWidth: 180,
          }}
        >
          <div className="text-xs text-zinc-400 mb-1">{tr("Enter text label")}</div>
          <input
            autoFocus
            type="text"
            value={textInputValue}
            onChange={e => setTextInputValue(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && textInputValue.trim()) {
                const contextId = drawingRuntimeContextRef.current.contextId;
                if (!bindDrawingManagerToChart() || !drawingManager.ownsActiveDrawing(contextId)) return;
                // Place text drawing
                drawingManager.updateActiveDrawing({ text: textInputValue.trim() });
                const activeDrawing = drawingManager.getActiveDrawing(contextId);
                if (activeDrawing?.type === 'callout') {
                  drawingManager.finishDrawing();
                } else {
                  drawingManager.addPoint(
                    textInputOverlay.time,
                    textInputOverlay.price,
                    undefined,
                    contextId,
                  );
                }
                setTextInputOverlay(null);
                setTextInputValue('');
                if (isFramelessElectronDesktopShell() || !useDrawingToolPreferencesStore.getState().keepDrawing) {
                  // Auto-reset to cursor when Keep drawing is disabled.
                  commandBus.dispatch({
                    type: 'SELECT_TOOL',
                    payload: { tool: 'cursor', targetContextId: contextId },
                  });
                }
              } else if (e.key === 'Escape') {
                const contextId = drawingRuntimeContextRef.current.contextId;
                drawingManager.cancelDrawing(contextId);
                setTextInputOverlay(null);
                setTextInputValue('');
                commandBus.dispatch({
                  type: 'SELECT_TOOL',
                  payload: { tool: 'cursor', targetContextId: contextId },
                });
              }
            }}
            className="px-2 py-1 rounded text-sm text-white bg-zinc-800 border border-zinc-600 outline-none focus:border-blue-500"
            placeholder={tr("Type and press Enter")}
          />
          <div className="flex gap-1">
            <button
              onClick={() => {
                const saved = Boolean(textInputValue.trim());
                if (saved) {
                  const contextId = drawingRuntimeContextRef.current.contextId;
                  if (!bindDrawingManagerToChart() || !drawingManager.ownsActiveDrawing(contextId)) return;
                  drawingManager.updateActiveDrawing({ text: textInputValue.trim() });
                  const activeDrawing = drawingManager.getActiveDrawing(contextId);
                  if (activeDrawing?.type === 'callout') {
                    drawingManager.finishDrawing();
                  } else {
                    drawingManager.addPoint(
                      textInputOverlay.time,
                      textInputOverlay.price,
                      undefined,
                      contextId,
                    );
                  }
                }
                setTextInputOverlay(null);
                setTextInputValue('');
                if (!saved || isFramelessElectronDesktopShell() || !useDrawingToolPreferencesStore.getState().keepDrawing) {
                  commandBus.dispatch({
                    type: 'SELECT_TOOL',
                    payload: {
                      tool: 'cursor',
                      targetContextId: drawingRuntimeContextRef.current.contextId,
                    },
                  });
                }
              }}
              className="flex-1 px-2 py-1 rounded text-xs bg-blue-600 hover:bg-blue-500 text-white"
            >
              {tr("OK")}</button>
            <button
              onClick={() => {
                const contextId = drawingRuntimeContextRef.current.contextId;
                drawingManager.cancelDrawing(contextId);
                setTextInputOverlay(null);
                setTextInputValue('');
                commandBus.dispatch({
                  type: 'SELECT_TOOL',
                  payload: { tool: 'cursor', targetContextId: contextId },
                });
              }}
              className="flex-1 px-2 py-1 rounded text-xs bg-zinc-700 hover:bg-zinc-600 text-zinc-300"
            >
              {tr("Cancel")}</button>
          </div>
        </div>
      )}

      {/* API Error banner — suppressed, errors only logged to console */}

      {/* Loading — phased status: connecting → receiving → fades out on ready */}
      {/* Sits above price-anchored trade control bars/hover targets (z 21–22) so
          detached position pills never float over the blank loader, while staying
          below the chart HUD (z 28) and One-Click Trading panel (z 30). */}
      {loadingPhase !== 'hidden' && !retainedPublicChartSurface && (
        <div
          data-rtx-chart-loading={loadingPhase}
          role="status"
          style={{ backgroundColor: chartTheme.background, color: chartTheme.text, zIndex: 25 }}
          className={`absolute inset-0 flex flex-col items-center justify-center transition-opacity duration-150 ${
            loadingPhase === 'ready'
              ? 'opacity-0 pointer-events-none'
              : loadingPhase === 'no-data'
                ? 'opacity-100 pointer-events-none'
                : 'opacity-100 pointer-events-auto'
          }`}
        >
          {loadingPhase !== 'no-data' && (
            <div className="flex items-end gap-1 mb-5 opacity-30" aria-hidden="true">
              {Array.from({ length: 14 }).map((_, i) => (
                <div
                  key={i}
                  className="w-2 bg-current rounded-sm animate-pulse"
                  style={{
                    height: `${22 + ((i * 17) % 56)}px`,
                    animationDelay: `${i * 80}ms`,
                  }}
                />
              ))}
            </div>
          )}
          <div className="flex items-center gap-3">
            {loadingPhase !== 'no-data' && (
              <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
            )}
            <div
              key={loadingMessageIdx}
              className="text-sm tracking-wide transition-opacity duration-300"
            >
              {loadingPhase === 'ready' ? tr("Ready") : (loadingMessages[loadingMessageIdx] ?? loadingMessages[0])}
            </div>
          </div>
        </div>
      )}
      {retainedPublicChartSurface && loadingPhase !== 'hidden' && (
        <div
          role="status"
          data-rtx-chart-loading={loadingPhase}
          className="absolute bottom-10 left-3 flex items-center gap-2 rounded px-2 py-1 text-xs pointer-events-none"
          style={{ backgroundColor: chartTheme.background, color: chartTheme.text, zIndex: 25 }}
        >
          <div className="w-3 h-3 border border-current border-t-transparent rounded-full animate-spin" />
          {tr('Loading…')}
        </div>
      )}


      {/* Chart HUD uses shared size and weight roles with theme-specific families and colors. */}
      {(chartSettings.showQuickTradingButtons || (chartSettings.showTicker || chartSettings.showOHLC) || currentIndicators.length > 0) && (() => {
        const quickTradingButtons = chartSettings.showQuickTradingButtons ? (
          <div
            className="rtx-chart-hud__quick-trading"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', pointerEvents: 'auto' }}
          >
            <button
              type="button"
              className="rtx-chart-hud__quick-btn"
              data-testid="chart-hud-dom-toggle"
              aria-label={tr('Depth of Market')}
              title={`${tr('Depth of Market')} (${formatShortcutString('Alt+B')})`}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                handleCtxOpenDOM();
              }}
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                width: 15, height: 13, padding: 0, background: 'transparent', border: 'none', cursor: 'pointer', lineHeight: 1,
              }}
            >
              <svg width="15" height="11" viewBox="0 0 15 11" fill="none" shapeRendering="crispEdges" aria-hidden="true">
                <rect x="0" y="0" width="15" height="11" fill={isAdvancedUntitledLight ? '#f8fafc' : '#1e222d'} />
                <rect x="1" y="1" width="6" height="9" fill={isAdvancedUntitledLight ? 'rgba(239, 68, 68, 0.16)' : '#431f13'} />
                <rect x="8" y="1" width="6" height="9" fill={isAdvancedUntitledLight ? 'rgba(49, 131, 255, 0.16)' : '#042842'} />
                <path d="M7 0.5H0.5V10.5H7" stroke="#ff5252" strokeWidth="1" />
                <path d="M8 0.5H14.5V10.5H8" stroke="#3183ff" strokeWidth="1" />
                <rect x="2" y="2" width="5" height="1" fill="#ff5252" />
                <rect x="3" y="5" width="4" height="1" fill="#ff5252" />
                <rect x="2" y="8" width="5" height="1" fill="#ff5252" />
                <rect x="8" y="2" width="5" height="1" fill="#3183ff" />
                <rect x="8" y="5" width="4" height="1" fill="#3183ff" />
                <rect x="8" y="8" width="5" height="1" fill="#3183ff" />
              </svg>
            </button>
            <button
              type="button"
              className="rtx-chart-hud__quick-btn"
              data-testid="chart-hud-one-click-toggle"
              aria-label={tr('One-Click Trading')}
              aria-pressed={oneClickActive && chartSettings.showQuickTradingButtons && showOneClick}
              title={`${tr('One-Click Trading')} (${formatShortcutString('Alt+T')})`}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                toggleOneClickTrading();
              }}
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                width: 15, height: 13, padding: 0, background: 'transparent', border: 'none', cursor: 'pointer', lineHeight: 1,
              }}
            >
              <svg width="15" height="11" viewBox="0 0 15 11" fill="none" shapeRendering="crispEdges" aria-hidden="true">
                <rect x="0" y="0" width="15" height="11" fill={isAdvancedUntitledLight ? '#f8fafc' : '#1e222d'} />
                <rect x="5" y="0" width="5" height="2" fill={isAdvancedUntitledLight ? '#475569' : '#e2e8f0'} />
                <path
                  d="M0.5 0.5H3.5V3.5H6.5V10.5H0.5V0.5Z"
                  fill={showOneClick ? (isAdvancedUntitledLight ? 'rgba(239, 68, 68, 0.28)' : '#431f13') : (isAdvancedUntitledLight ? 'rgba(239, 68, 68, 0.12)' : '#26171a')}
                  stroke="#ff5252"
                  strokeWidth="1"
                />
                <path
                  d="M11.5 0.5H14.5V10.5H8.5V3.5H11.5V0.5Z"
                  fill={showOneClick ? (isAdvancedUntitledLight ? 'rgba(49, 131, 255, 0.28)' : '#042842') : (isAdvancedUntitledLight ? 'rgba(49, 131, 255, 0.12)' : '#112034')}
                  stroke="#3183ff"
                  strokeWidth="1"
                />
                <rect x="2" y="7" width="3" height="1" fill="#ff5252" opacity={showOneClick ? 0.9 : 0.55} />
                <rect x="10" y="7" width="3" height="1" fill="#3183ff" opacity={showOneClick ? 0.9 : 0.55} />
              </svg>
            </button>
          </div>
        ) : null;

        const hudQuoteColors = getChartDirectionalQuoteColors(chartSettings, { isAdvancedUntitledLight });

        const indicatorLegend = currentIndicators.length > 0 ? (
          <div
            className="rtx-chart-hud__indicators"
            data-testid="chart-hud-indicator-legend"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '4px',
              flexBasis: '100%',
              pointerEvents: 'none',
            }}
          >
            {currentIndicators.map((indicator) => {
              const { compactLabel, fullLabel } = formatIndicatorLegendSummary(indicator);
              const effectivelyVisible = !indicatorsHidden && indicator.visible !== false;
              const pillBorder = isAdvancedUntitledLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.12)';
              const pillBg = isAdvancedUntitledLight ? 'rgba(248, 250, 252, 0.92)' : 'rgba(24, 24, 27, 0.78)';
              const pillText = isAdvancedUntitledLight ? '#1e293b' : chartTheme.text;
              const pillTitle = [
                fullLabel,
                indicatorsLocked ? tr('Locked') : null,
                indicatorsHidden ? tr('Hidden') : null,
              ].filter(Boolean).join(' — ');

              return (
                <div
                  key={indicator.id}
                  data-testid={`chart-indicator-pill-${indicator.id}`}
                  className="rtx-chart-hud__indicator-pill"
                  title={pillTitle}
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    activateActiveChartSource(activeChartSourceId);
                    setIndicatorPillMenu({
                      indicatorId: indicator.id,
                      x: event.clientX,
                      y: event.clientY,
                    });
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '1px 5px',
                    borderRadius: '4px',
                    border: `1px solid ${pillBorder}`,
                    background: pillBg,
                    color: pillText,
                    fontSize: '11px',
                    lineHeight: '15px',
                    textShadow: 'none',
                    opacity: effectivelyVisible ? 1 : 0.55,
                    pointerEvents: 'auto',
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      backgroundColor: indicator.color || '#2196F3',
                      flexShrink: 0,
                    }}
                  />
                  <button
                    type="button"
                    disabled={indicatorsLocked}
                    aria-label={`${tr('Properties')}: ${fullLabel}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      openIndicatorProperties(indicator.id);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      padding: 0,
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      font: 'inherit',
                      lineHeight: 'inherit',
                      cursor: indicatorsLocked ? 'not-allowed' : 'pointer',
                      textDecoration: effectivelyVisible ? 'none' : 'line-through',
                    }}
                  >
                    <span>{compactLabel}</span>
                    <Settings size={10} aria-hidden="true" style={{ opacity: 0.7 }} />
                  </button>
                  <button
                    type="button"
                    disabled={indicatorsLocked || indicatorsHidden}
                    aria-label={`${effectivelyVisible ? tr('Hide') : tr('Show')} ${fullLabel}`}
                    aria-pressed={!effectivelyVisible}
                    title={indicatorsLocked ? tr('Indicators locked') : indicatorsHidden ? tr('Indicators hidden') : (effectivelyVisible ? tr('Hide') : tr('Show'))}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleIndicatorFromHud(indicator.id);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '1px',
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      opacity: indicatorsLocked || indicatorsHidden ? 0.4 : 0.78,
                      cursor: indicatorsLocked || indicatorsHidden ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {effectivelyVisible ? <Eye size={11} aria-hidden="true" /> : <EyeOff size={11} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    disabled={indicatorsLocked}
                    aria-label={`${tr('Remove')} ${fullLabel}`}
                    title={indicatorsLocked ? tr('Indicators locked') : tr('Delete')}
                    onClick={(event) => {
                      event.stopPropagation();
                      removeIndicatorFromHud(indicator.id);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: '1px',
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      opacity: indicatorsLocked ? 0.4 : 0.78,
                      cursor: indicatorsLocked ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <X size={11} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : null;

        return isAdvancedUntitledLight ? (
          <div className="rtx-chart-hud" style={{
            position: 'absolute', top: 6, left: 6, zIndex: 28, pointerEvents: 'none',
            background: chartTheme.background, padding: '2px 6px', borderRadius: '3px',
            fontFamily: 'var(--font-sans)', fontSize: 'var(--rtx-ui-font-size, 14px)', fontWeight: 'var(--rtx-font-weight-body, 400)', lineHeight: '16px', letterSpacing: 'normal',
            display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap'
          }}>
            {quickTradingButtons}
            {chartSettings.showTicker && (
              <span className="rtx-chart-hud__symbol" style={{
                fontWeight: 'var(--rtx-font-weight-control, 400)', color: 'var(--rtx-light-text)',
                background: 'transparent',
                padding: '2px 8px', borderRadius: '4px',
              }}><ChartSymbolTrigger symbol={symbol} panelId={panelId} />, {timeframe}</span>
            )}
            {chartSettings.showOHLC && (
              <span style={{ display: (loadingPhase === 'connecting' || loadingPhase === 'receiving' || loadingPhase === 'no-data') && !retainedPublicChartSurface ? 'none' : 'contents' }}>
                <span style={{ fontWeight: 'var(--rtx-font-weight-body, 400)', color: '#475467' }}>
                  O: <span ref={ohlcOpenRef} className="rtx-chart-hud__ohlc-value" style={{
                    fontWeight: 500, color: 'var(--rtx-light-price)', background: 'transparent'
                  }}>0.00000</span>
                </span>
                <span style={{ fontWeight: 'var(--rtx-font-weight-body, 400)', color: '#475467' }}>
                  H: <span ref={ohlcHighRef} className="rtx-chart-hud__ohlc-value" style={{
                    fontWeight: 500, color: hudQuoteColors.upColor, background: 'transparent'
                  }}>0.00000</span>
                </span>
                <span style={{ fontWeight: 'var(--rtx-font-weight-body, 400)', color: '#475467' }}>
                  L: <span ref={ohlcLowRef} className="rtx-chart-hud__ohlc-value" style={{
                    fontWeight: 500, color: hudQuoteColors.downColor, background: 'transparent'
                  }}>0.00000</span>
                </span>
                <span style={{ fontWeight: 'var(--rtx-font-weight-body, 400)', color: '#475467' }}>
                  C: <span ref={ohlcCloseRef} className="rtx-chart-hud__ohlc-value" style={{
                    fontWeight: 500, color: 'var(--rtx-light-price)', background: 'transparent'
                  }}>0.00000</span>
                </span>
              </span>
            )}
            {indicatorLegend}
          </div>
        ) : (
          <div className="rtx-chart-hud" style={{
            position: 'absolute', top: 6, left: 6, zIndex: 28, pointerEvents: 'none',
            background: chartTheme.background, padding: '2px 6px', borderRadius: '3px',
            fontFamily: 'var(--font-mono)', fontSize: 'var(--rtx-ui-font-size, 14px)', fontWeight: 'var(--rtx-font-weight-body, 400)', lineHeight: '16px', color: chartTheme.axisText,
            textShadow: '1px 1px 1px rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap'
          }}>
            {quickTradingButtons}
            {chartSettings.showTicker && (
              <span className="rtx-chart-hud__symbol" style={{ fontWeight: 'var(--rtx-font-weight-control, 400)', color: chartTheme.text }}><ChartSymbolTrigger symbol={symbol} panelId={panelId} />, {timeframe}</span>
            )}
            {chartSettings.showOHLC && (
              <span style={{ display: (loadingPhase === 'connecting' || loadingPhase === 'receiving' || loadingPhase === 'no-data') && !retainedPublicChartSurface ? 'none' : 'contents' }}>
                <span>O: <span ref={ohlcOpenRef} className="rtx-chart-hud__ohlc-value" style={{ fontWeight: 500, color: chartTheme.text, background: 'transparent' }}>0.00000</span></span>
                <span>H: <span ref={ohlcHighRef} className="rtx-chart-hud__ohlc-value" style={{ fontWeight: 500, color: hudQuoteColors.upColor, background: 'transparent' }}>0.00000</span></span>
                <span>L: <span ref={ohlcLowRef} className="rtx-chart-hud__ohlc-value" style={{ fontWeight: 500, color: hudQuoteColors.downColor, background: 'transparent' }}>0.00000</span></span>
                <span>C: <span ref={ohlcCloseRef} className="rtx-chart-hud__ohlc-value" style={{ fontWeight: 500, color: chartTheme.text, background: 'transparent' }}>0.00000</span></span>
              </span>
            )}
            {indicatorLegend}
          </div>
        );
      })()}

      {/*
        Chart Container - must have explicit dimensions for lightweight-charts.
        Its native grid is painted below candles/series; never add a DOM grid
        layer beside this container because that would cover chart data.
      */}
      <div
        ref={containerRef}
        tabIndex={-1}
        className="absolute inset-x-0 top-0 w-full"
        style={{
          bottom: replayBottomOffsetPx,
          height: replayBottomOffsetPx > 0 ? `calc(100% - ${replayBottomOffsetPx}px)` : '100%',
          zIndex: chartSettings.chartOnForeground ? 11 : 0,
        }}
      />

      {zoomControlsOpen && (
        <div
          ref={zoomControlsRef}
          role="group"
          aria-label={`${tr('Zoom In')} / ${tr('Zoom Out')}`}
          hidden={!isActive}
          className="absolute bottom-8 left-1/2 z-[27] flex -translate-x-1/2 gap-0.5 rounded-md border p-0.5 shadow-lg"
          style={{
            backgroundColor: 'var(--ctx-bg, #242426)',
            borderColor: 'var(--ctx-border, #45454a)',
            color: 'var(--ctx-text, #e4e4e7)',
          }}
          onFocus={() => activateActiveChartSource(activeChartSourceId)}
          onPointerDown={(event) => {
            event.stopPropagation();
            activateActiveChartSource(activeChartSourceId);
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <button
            type="button"
            aria-label={tr('Zoom In')}
            title={tr('Zoom In')}
            autoFocus
            className={ZOOM_BUTTON_CLASS_NAME}
            onClick={handleCtxZoomIn}
          >
            <Plus size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={tr('Zoom Out')}
            title={tr('Zoom Out')}
            className={ZOOM_BUTTON_CLASS_NAME}
            onClick={handleCtxZoomOut}
          >
            <Minus size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={tr('Close')}
            title={tr('Close')}
            className={ZOOM_BUTTON_CLASS_NAME}
            onClick={closeZoomMode}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Drawing Overlay — always pointer-events:none so chart canvas receives all mouse events */}
      <div
        ref={overlayRef}
        className="chart-drawing-overlay absolute inset-x-0 top-0"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: replayBottomOffsetPx,
          pointerEvents: 'none',
          zIndex: chartSettings.chartOnForeground ? 5 : 10,
        }}
      />

      {/* Period Separators Overlay — stays above the opaque chart canvas even when Chart on foreground is enabled */}
      <div
        ref={periodSeparatorOverlayRef}
        className="rtx-period-separator-overlay absolute inset-x-0 top-0"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: replayBottomOffsetPx,
          pointerEvents: 'none',
          overflow: 'hidden',
          zIndex: chartSettings.chartOnForeground ? 12 : 10,
        }}
      />

      {/* ── Custom crosshair — 5 GPU-composited divs, all pointer-events:none ── */}
      {/* TradingView-style dashed guides; the hook clips them to the plot. */}
      <div ref={vertLineRef} style={{
        position: 'absolute', left: 0, top: 0,
        width: 1, height: '100%',
        background: `repeating-linear-gradient(to bottom, ${useEnterpriseLightChartPalette ? 'rgba(82, 92, 108, 0.78)' : 'rgba(177, 181, 190, 0.72)'} 0 5px, transparent 5px 9px)`,
        pointerEvents: 'none', zIndex: 14, opacity: 0,
        willChange: 'transform',
      }} />
      {/* Horizontal guide tracks the pointer price. */}
      <div ref={horizLineRef} style={{
        position: 'absolute', left: 0, top: 0,
        width: '100%', height: 1,
        background: `repeating-linear-gradient(to right, ${useEnterpriseLightChartPalette ? 'rgba(82, 92, 108, 0.78)' : 'rgba(177, 181, 190, 0.72)'} 0 5px, transparent 5px 9px)`,
        pointerEvents: 'none', zIndex: 14, opacity: 0,
        willChange: 'transform',
      }} />
      {/* Centre marker: cross, or a dot when Dot cursor is selected. */}
      <div ref={centerRef} className="rtx-chart-crosshair-center" style={{
        position: 'absolute', left: 0, top: 0,
        width: 12, height: 12,
        color: useEnterpriseLightChartPalette ? '#64748b' : 'rgba(148,163,184,0.95)',
        pointerEvents: 'none', zIndex: 15, opacity: 0,
        willChange: 'transform',
      }}>
        <div style={{ position: 'absolute', left: 0, top: 5, width: 12, height: 1, background: useEnterpriseLightChartPalette ? '#64748b' : 'rgba(148,163,184,0.95)' }} />
        <div style={{ position: 'absolute', left: 5, top: 0, width: 1, height: 12, background: useEnterpriseLightChartPalette ? '#64748b' : 'rgba(148,163,184,0.95)' }} />
      </div>
      {/* Time label: bottom of chart at snappedX */}
      <div ref={timeLabelRef} className="rtx-chart-crosshair-label" style={{
        position: 'absolute', left: 0, top: 0,
        background: '#334155', color: useEnterpriseLightChartPalette ? '#ffffff' : '#e2e8f0',
        fontSize: 'var(--rtx-ui-font-size, 14px)', fontWeight: 'var(--rtx-font-weight-body, 400)', fontFamily: "Consolas,'Courier New',monospace",
        padding: '1px 5px', borderRadius: 2,
        whiteSpace: 'nowrap',
        pointerEvents: 'none', zIndex: 15, opacity: 0,
        willChange: 'transform',
      }} />
      {/* Price label: right edge at cursor Y */}
      <div ref={priceLabelRef} className="rtx-chart-crosshair-label" style={{
        position: 'absolute', left: 0, top: 0,
        width: 54, textAlign: 'center',
        background: '#334155', color: useEnterpriseLightChartPalette ? '#ffffff' : '#e2e8f0',
        fontSize: 'var(--rtx-ui-font-size, 14px)', fontWeight: 'var(--rtx-font-weight-body, 400)', fontFamily: "Consolas,'Courier New',monospace",
        padding: '1px 4px', borderRadius: 2,
        whiteSpace: 'nowrap',
        pointerEvents: 'none', zIndex: 15, opacity: 0,
        willChange: 'transform',
      }} />

      {/* ── Live current-price line + badge (TradingView-style last-price indicator) ── */}
      <div
        ref={livePriceLineRef}
        style={{
          position: 'absolute',
          top: -9999,
          left: 0,
          right: LIVE_PRICE_SCALE_WIDTH_FALLBACK_PX,
          height: 0,
          borderTop: `0.5px solid ${initialLivePriceOverlayColors.lineColor}`,
          pointerEvents: 'none',
          zIndex: 7,
          transform: 'translateY(-0.25px)',
        }}
      />
      <div
        ref={livePriceBadgeRef}
        className="rtx-chart-price-badge"
        style={{
          position: 'absolute',
          top: -9999,
          right: 0,
          padding: '2px 5px',
          background: initialLivePriceOverlayColors.badgeBackground,
          color: initialLivePriceOverlayColors.badgeTextColor,
          fontFamily: CHART_AXIS_FONT_FAMILY,
          whiteSpace: 'nowrap',
          pointerEvents: 'none',
          zIndex: 13,
          borderRadius: '3px',
          transform: 'translateY(-50%)',
          letterSpacing: 0,
          textAlign: 'center',
          boxSizing: 'border-box',
        }}
      >
        <span
          ref={livePriceValueRef}
          style={{
            display: 'block',
            fontSize: 'var(--rtx-ui-font-size, 14px)',
            fontWeight: 'var(--rtx-font-weight-control, 400)',
            lineHeight: '16px',
            fontVariantNumeric: 'tabular-nums',
          }}
        />
        <span
          ref={livePriceCountdownRef}
          data-live-price-countdown
          aria-hidden="true"
          style={{
            display: 'none',
            fontSize: 'var(--rtx-ui-font-size, 14px)',
            fontWeight: 'var(--rtx-font-weight-control, 400)',
            lineHeight: '14px',
            letterSpacing: 0,
            fontVariantNumeric: 'tabular-nums',
            opacity: 1,
          }}
        />
      </div>

      {/* Drawing Context Menu (Right-click on drawings) */}
      <DrawingContextMenu onClose={() => { }} />

      {/* One-Click Trading Panel (Alt+T or HUD button to toggle) */}
      {!(isReplayActiveOnPanel && isReplayTradingEnabled()) && (
        <OneClickTrading
          symbol={symbol}
          timeframe={timeframe}
          visible={chartSettings.showQuickTradingButtons && showOneClick}
          tradeAllowed={tradeAllowed && !isReplayActiveOnPanel}
          accountCatalogLoading={accountCatalogLoading}
          marketStatus={marketStatus}
          priceDigits={priceDigits}
          minVolume={minVolume}
          maxVolume={maxVolume}
          volumeStep={volumeStep}
        />
      )}

      {chartRef && seriesRef && replayPanelId && getCandlesForSelection && (
        <ChartBarReplayHost
          panelId={replayPanelId}
          symbol={symbol}
          timeframe={activeTimeframe}
          chartRef={chartRef}
          seriesRef={seriesRef}
          containerRef={containerRef}
          chartBackground={chartTheme.background}
          showQuickTrading={chartSettings.showQuickTradingButtons && showOneClick}
          priceDigits={priceDigits}
          minVolume={minVolume}
          maxVolume={maxVolume}
          volumeStep={volumeStep}
          getCandlesForSelection={getCandlesForSelection}
        />
      )}



      {/* ── MT5-Style Chart Right-Click Context Menu ── */}
      <ChartContextMenu
        visible={ctxMenu.visible}
        x={ctxMenu.x}
        y={ctxMenu.y}
        clickPrice={ctxMenu.clickPrice}
        clickTime={ctxMenu.clickTime}
        livePrice={ctxMenu.livePrice}
        priceDigits={priceDigits}
        symbol={symbol}
        targetContextId={activeChartSourceId}
        currentChartType={localChartType}
        currentTimeframe={activeTimeframe}
        isReplayActiveOnPanel={isReplayActiveOnPanel}
        onReplayFromHere={handleCtxReplayFromHere}
        oneClickTrading={showOneClick}
        showGrid={chartSettings.showGrid}
        gridType={chartSettings.gridType}
        gridLineStyle={chartSettings.gridLineStyle}
        showVolumes={chartSettings.showTickVolumes || chartSettings.showRealVolumes}
        autoScroll={ctxAutoScroll}
        showTradeLevels={ctxShowTradeLevels}
        showTradeHistory={ctxShowTradeHistory}
        showTradeHistoryLine={ctxShowTradeHistoryLine}
        showOHLC={chartSettings.showOHLC}
        showBackgroundLogo={isChartBackgroundLogoVisible(chartSettings)}
        onChangeChartType={handleCtxChartTypeChange}
        onChangeTimeframe={handleCtxTimeframeChange}
        onToggleOneClickTrading={toggleOneClickTrading}
        onToggleGrid={handleCtxToggleGrid}
        onChangeGridType={handleCtxGridTypeChange}
        onChangeGridLineStyle={handleCtxGridLineStyleChange}
        onToggleVolumes={handleCtxToggleVolumes}
        onToggleAutoScroll={handleCtxToggleAutoScroll}
        onToggleTradeLevels={handleCtxToggleTradeLevels}
        onToggleTradeHistory={handleCtxToggleTradeHistory}
        onToggleTradeHistoryLine={handleCtxToggleTradeHistoryLine}
        onToggleOHLC={handleCtxToggleOHLC}
        onToggleBackgroundLogo={handleCtxToggleBackgroundLogo}
        onOpenBackgroundImage={handleCtxOpenBackgroundImage}
        onOpenProperties={handleCtxOpenProperties}
        onSaveAsPicture={handleCtxSaveAsPicture}
        onPrintChart={() => {
          activateActiveChartSource(activeChartSourceId);
          window.dispatchEvent(new CustomEvent('printChart'));
        }}
        onRefresh={handleCtxRefresh}
        onOpenZoomControls={() => setZoomControlsOpen(true)}
        onAddIndicator={addLocalIndicator}
        onDeleteIndicators={handleCtxDeleteIndicators}
        onRemoveIndicator={handleCtxRemoveIndicator}
        onModifyIndicator={handleCtxModifyIndicator}
        onToggleIndicator={handleCtxToggleIndicator}
        onOpenIndicatorList={handleCtxOpenIndicatorList}
        indicatorsLocked={indicatorsLocked}
        onOpenNewOrder={handleCtxOpenNewOrder}
        onOpenDOM={handleCtxOpenDOM}
        onOpenTemplateDialog={handleOpenTemplateDialog}
        onLoadTemplate={handleLoadTemplate}
        activeTemplateId={activeTemplateId}
        onClose={closeCtxMenu}
        currentIndicators={currentIndicators}
        currentDrawingTools={[]}
      />

      {indicatorPillMenu && (() => {
        const activeIndicator = currentIndicators.find((item) => item.id === indicatorPillMenu.indicatorId);
        if (!activeIndicator) return null;
        const { fullLabel } = formatIndicatorLegendSummary(activeIndicator);
        const isVisible = activeIndicator.visible !== false;
        const menuLeft = typeof window !== 'undefined'
          ? Math.max(8, Math.min(indicatorPillMenu.x, window.innerWidth - 196))
          : indicatorPillMenu.x;
        const menuTop = typeof window !== 'undefined'
          ? Math.max(8, Math.min(indicatorPillMenu.y, window.innerHeight - 148))
          : indicatorPillMenu.y;

        return createPortal(
          <>
            <div
              style={{ position: 'fixed', inset: 0, zIndex: 10000, background: 'transparent' }}
              onMouseDown={() => setIndicatorPillMenu(null)}
              onContextMenu={(event) => {
                event.preventDefault();
                setIndicatorPillMenu(null);
              }}
            />
            <div
              role="menu"
              aria-label={`${fullLabel} ${tr('Indicator actions')}`}
              className="rtx-chart-context-menu"
              style={{
                position: 'fixed',
                zIndex: 10001,
                left: menuLeft,
                top: menuTop,
                width: 'max-content',
                maxWidth: 'calc(100vw - 16px)',
                padding: '4px 0',
                background: 'var(--ctx-bg, rgba(19, 19, 22, 0.92))',
                border: '1px solid var(--ctx-border, rgba(255, 255, 255, 0.1))',
                borderRadius: 6,
                boxShadow: 'var(--ctx-shadow, 0 12px 32px rgba(0,0,0,0.45))',
                color: 'var(--ctx-text, #e4e4e7)',
                fontFamily: 'var(--font-sans)',
                fontSize: 12.5,
              }}
              onContextMenu={(event) => event.preventDefault()}
            >
              <button
                type="button"
                role="menuitem"
                disabled={indicatorsLocked}
                onClick={() => {
                  setIndicatorPillMenu(null);
                  openIndicatorProperties(activeIndicator.id);
                }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '3px 10px', minHeight: 26,
                  border: 'none', background: 'transparent',
                  color: indicatorsLocked ? 'var(--ctx-disabled, rgba(161,161,170,0.35))' : 'inherit',
                  cursor: indicatorsLocked ? 'not-allowed' : 'pointer', textAlign: 'left', whiteSpace: 'nowrap',
                }}
              >
                <Settings size={13} aria-hidden="true" />
                <span>{tr('Properties...')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={indicatorsLocked || indicatorsHidden}
                onClick={() => {
                  setIndicatorPillMenu(null);
                  toggleIndicatorFromHud(activeIndicator.id);
                }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '3px 10px', minHeight: 26,
                  border: 'none', background: 'transparent',
                  color: indicatorsLocked || indicatorsHidden ? 'var(--ctx-disabled, rgba(161,161,170,0.35))' : 'inherit',
                  cursor: indicatorsLocked || indicatorsHidden ? 'not-allowed' : 'pointer', textAlign: 'left', whiteSpace: 'nowrap',
                }}
              >
                {isVisible ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                <span>{isVisible ? tr('Hide') : tr('Show')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={indicatorsLocked}
                onClick={() => {
                  setIndicatorPillMenu(null);
                  removeIndicatorFromHud(activeIndicator.id);
                }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '3px 10px', minHeight: 26,
                  border: 'none', background: 'transparent',
                  color: indicatorsLocked ? 'var(--ctx-disabled, rgba(161,161,170,0.35))' : 'inherit',
                  cursor: indicatorsLocked ? 'not-allowed' : 'pointer', textAlign: 'left', whiteSpace: 'nowrap',
                }}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>{tr('Delete')}</span>
              </button>
              <div style={{ height: 1, background: 'var(--ctx-border, rgba(255, 255, 255, 0.08))', margin: '3px 0' }} />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setIndicatorPillMenu(null);
                  openIndicatorListFromHud();
                }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '3px 10px', minHeight: 26,
                  border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left', whiteSpace: 'nowrap',
                }}
              >
                <SlidersHorizontal size={13} aria-hidden="true" />
                <span>{tr('Indicators List...')}</span>
              </button>
            </div>
          </>,
          document.body,
        );
      })()}

      {/* Chart Template Dialog hosted here so it stays open when context menu closes */}
      <ChartTemplateDialog
        isOpen={templateDialogOpen}
        onClose={() => setTemplateDialogOpen(false)}
        mode={templateDialogMode}
        currentConfig={{
          chartType: localChartType,
          timeframe: activeTimeframe,
          showGrid: chartSettings.showGrid,
          gridType: chartSettings.gridType,
          gridLineStyle: chartSettings.gridLineStyle,
          showVolumes: chartSettings.showTickVolumes || chartSettings.showRealVolumes,
          indicators: currentIndicators,
          drawingTools: [],
          colorScheme: chartSettings.colorScheme,
          chartColors: { ...chartSettings.colors },
          colors: {
            background: chartTheme?.background || chartSettings.colors?.background || DEFAULT_TEMPLATE_COLORS.background,
            grid: chartSettings.colors?.grid || DEFAULT_TEMPLATE_COLORS.grid,
            candle: {
              up: chartTheme?.candleUp || chartSettings.colors?.bullCandle || DEFAULT_TEMPLATE_COLORS.candle.up,
              down: chartTheme?.candleDown || chartSettings.colors?.bearCandle || DEFAULT_TEMPLATE_COLORS.candle.down,
              border: chartTheme?.barUp || chartSettings.colors?.barUp || DEFAULT_TEMPLATE_COLORS.candle.border,
            },
            volume: {
              up: chartTheme?.volumeLineUp || chartTheme?.candleUp || chartSettings.colors?.bullCandle || DEFAULT_TEMPLATE_COLORS.volume.up,
              down: chartTheme?.volumeLineDown || chartTheme?.candleDown || chartSettings.colors?.bearCandle || DEFAULT_TEMPLATE_COLORS.volume.down,
            },
          },
        }}
        onLoadTemplate={handleLoadTemplate}
        onTemplateSaved={onTemplateSaved}
      />

      {/* cTrader-Style Chart Background Image Dialog */}
      <ChartBackgroundImageDialog
        isOpen={backgroundImageDialogOpen}
        symbol={symbol}
        timeframe={activeTimeframe}
        onClose={() => setBackgroundImageDialogOpen?.(false)}
      />
    </div>
  );
};
