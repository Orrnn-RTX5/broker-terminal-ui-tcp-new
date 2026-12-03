import React, { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { IChartApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { Timeframe } from '../../../types/chart';
import { formatChartAxisPrice } from '../../../utils/chartPriceScale';
import { alignTimeframeBoundarySeconds, TIMEFRAME_SECONDS } from '../../../utils/timeframeBoundary';
import {
  DARK_CHART_TRADE_COLORS,
  estimateTradeLevelMoney,
  formatMoneyLabel,
  formatVolumeLots,
  LIGHT_CHART_TRADE_COLORS,
} from '../../../utils/chartTradeControls';
import { buildTradeShareUrl, copyTextToClipboard } from '../../../utils/tradeShareLink';
import {
  CHART_AXIS_FONT_FAMILY,
  colorWithAlpha,
  isLightChartBackground,
} from '../../trading-chart/presentation/chartTheme';
import { TRADE_LEVEL_BADGE_LEFT_INSET_PX } from '../../trading-chart/presentation/tradeOverlayPresentation';
import {
  getEntryLineColor,
  TRADE_ENTRY_LINE_BUY_COLOR,
  TRADE_ENTRY_LINE_SELL_COLOR,
  TRADE_PENDING_BUY_LINE_COLOR,
  TRADE_PENDING_SELL_LINE_COLOR,
} from '../../trading-chart/runtime/tradeOverlayRuntimeConstants';
import { isReplayTradingEnabled, isReplayTradingWhilePausedAllowed } from '../flags';
import type {
  SimulatedClosedTrade,
  SimulatedPendingOrder,
  SimulatedPendingOrderType,
  SimulatedPosition,
} from '../types';
import { useReplayStore } from '../useReplayStore';

const EMPTY_POSITIONS: SimulatedPosition[] = [];
const EMPTY_PENDING_ORDERS: SimulatedPendingOrder[] = [];
const EMPTY_CLOSED_TRADES: SimulatedClosedTrade[] = [];

export interface ReplayTradeOverlaysProps {
  panelId: string;
  symbol?: string;
  timeframe?: Timeframe;
  chart: IChartApi | null;
  series: ISeriesApi<SeriesType> | null;
  containerRef: RefObject<HTMLDivElement | null>;
  chartBackground?: string;
  dataRevision: number;
}

interface ActiveDragState {
  positionId: string;
  kind: 'sl' | 'tp';
  digits: number;
  currentPrice: number;
  startClientY: number;
  isCreating: boolean;
  hasMoved: boolean;
  otherSl: number | null;
  otherTp: number | null;
}

const PAUSED_TRADING_TOOLTIP = 'Simulated trading is only available while replay is playing';
const LEFT_BADGE_INSET_PX = TRADE_LEVEL_BADGE_LEFT_INSET_PX;
const EDGE_CLIP_PADDING_PX = 12;
const DRAG_ACTIVATION_SLOP_PX = 4;
const CONTROL_FONT_FAMILY = 'var(--rtx-ui-font-family, "Segoe UI", Tahoma, Arial, sans-serif)';

const PENDING_TYPE_LABEL: Record<SimulatedPendingOrderType, string> = {
  BUY_LIMIT: 'BUY LIMIT',
  SELL_LIMIT: 'SELL LIMIT',
  BUY_STOP: 'BUY STOP',
  SELL_STOP: 'SELL STOP',
};

const LIGHT_AXIS_ENTRY_COLORS = new Map<string, string>([
  [TRADE_ENTRY_LINE_BUY_COLOR, LIGHT_CHART_TRADE_COLORS.buy],
  [TRADE_ENTRY_LINE_SELL_COLOR, LIGHT_CHART_TRADE_COLORS.sell],
  [TRADE_PENDING_BUY_LINE_COLOR, LIGHT_CHART_TRADE_COLORS.pendingBuy],
  [TRADE_PENDING_SELL_LINE_COLOR, LIGHT_CHART_TRADE_COLORS.pendingSell],
]);

const getRightPriceScaleWidth = (series: ISeriesApi<SeriesType> | null): number => {
  if (!series) return 0;
  try {
    const scale = typeof series.priceScale === 'function' ? series.priceScale() : null;
    const width = scale && typeof scale.width === 'function' ? scale.width() : 0;
    return Number.isFinite(width) && width > 0 ? Math.round(width) : 0;
  } catch {
    return 0;
  }
};

const getTimeScaleHeight = (chart: IChartApi | null): number => {
  if (!chart) return 0;
  try {
    const scale = typeof chart.timeScale === 'function' ? chart.timeScale() : null;
    const height = scale && typeof scale.height === 'function' ? scale.height() : 0;
    return Number.isFinite(height) && height > 0 ? Math.round(height) : 0;
  } catch {
    return 0;
  }
};

const extractActionError = (result: unknown): string | null => {
  if (!result || typeof result !== 'object') return null;
  const record = result as { ok?: unknown; error?: unknown; message?: unknown };
  if (record.ok === false) {
    if (typeof record.error === 'string' && record.error.trim()) return record.error;
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
    return 'Simulated order modification rejected';
  }
  if (typeof record.error === 'string' && record.error.trim()) return record.error;
  return null;
};

const formatPriceFixed = (price: number, digits: number): string => {
  if (!Number.isFinite(price)) return '—';
  const safeDigits = Math.max(0, Math.min(8, Math.trunc(digits)));
  return price.toFixed(safeDigits);
};

const formatAxisBadgePrice = (
  price: number,
  digits: number,
  targetSeries: ISeriesApi<SeriesType> | null,
): string => {
  if (!Number.isFinite(price)) return '—';
  if (Math.abs(price) >= 1000) {
    return formatChartAxisPrice(price, digits);
  }
  try {
    const formatter = targetSeries && typeof targetSeries.priceFormatter === 'function'
      ? targetSeries.priceFormatter()
      : null;
    if (formatter && typeof formatter.format === 'function') {
      return formatter.format(price);
    }
  } catch {
    // Fall back to fixed precision formatting.
  }
  return formatPriceFixed(price, digits);
};

const formatEntryPnLText = (pnl: number): string => {
  const safe = Number.isFinite(pnl) ? pnl : 0;
  const positive = Number(safe.toFixed(2)) > 0;
  return `${positive ? '+' : ''}${formatMoneyLabel(safe)}`;
};

const parseNumericTicket = (positionId: string): number => {
  const match = /(\d+)$/.exec(positionId);
  if (!match) return 0;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
};

const stopChartEvent = (event: React.SyntheticEvent): void => {
  event.stopPropagation();
};

const ShareGlyph: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block', flex: 'none' }}>
    <path d="M6 5.5H4.5a2.5 2.5 0 0 0 0 5H6M10 5.5h1.5a2.5 2.5 0 0 1 0 5H10M5.5 8h5" />
  </svg>
);

const DoubleGlyph: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block', flex: 'none' }}>
    <path d="M11 2H3a1 1 0 0 0-1 1v8M6 5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" />
  </svg>
);

const ReverseGlyph: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block', flex: 'none' }}>
    <path d="M3.5 13V7.6a3.6 3.6 0 0 1 7.2 0v3.6M8.5 9l2.2 2.4L12.9 9" />
  </svg>
);

const CloseGlyph: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block', flex: 'none' }}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

interface TradeActionButtonProps {
  variant: 'share' | 'double' | 'reverse' | 'close' | 'remove';
  testId?: string;
  title: string;
  ariaLabel: string;
  disabled?: boolean;
  isLightSurface: boolean;
  customColor?: string;
  borderLeftColor?: string;
  marginLeft?: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children: React.ReactNode;
}

const TradeActionButton: React.FC<TradeActionButtonProps> = ({
  variant,
  testId,
  title,
  ariaLabel,
  disabled = false,
  isLightSurface,
  customColor,
  borderLeftColor,
  marginLeft,
  onClick,
  children,
}) => {
  const [hovered, setHovered] = useState(false);
  const isClose = variant === 'close';
  const restingColor = customColor
    ?? (isLightSurface
      ? LIGHT_CHART_TRADE_COLORS.action
      : (isClose ? DARK_CHART_TRADE_COLORS.action : DARK_CHART_TRADE_COLORS.actionIcon));
  const hoverBg = isLightSurface
    ? (isClose ? '#fff0f1' : LIGHT_CHART_TRADE_COLORS.actionHover)
    : (isClose ? '#3b2529' : DARK_CHART_TRADE_COLORS.actionHover);
  const hoverColor = isClose
    ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
    : restingColor;

  return (
    <button
      type="button"
      data-testid={testId}
      className={`rtx-trade-control-btn rtx-trade-control-btn--${variant}`}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      onPointerDown={stopChartEvent}
      onMouseDown={stopChartEvent}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '16px',
        height: '16px',
        padding: 0,
        marginLeft,
        backgroundColor: !disabled && hovered ? hoverBg : 'transparent',
        color: !disabled && hovered ? hoverColor : restingColor,
        border: 0,
        borderLeft: borderLeftColor ? `1px solid ${borderLeftColor}` : undefined,
        borderRadius: 0,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        pointerEvents: 'auto',
        boxSizing: 'border-box',
        flex: '0 0 auto',
      }}
    >
      {children}
    </button>
  );
};

interface DockLevelChipProps {
  role: 'SL' | 'TP';
  label: string;
  testId: string;
  title: string;
  disabled: boolean;
  isLightSurface: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
}

const DockLevelChip: React.FC<DockLevelChipProps> = ({
  role,
  label,
  testId,
  title,
  disabled,
  isLightSurface,
  onPointerDown,
}) => {
  const [hovered, setHovered] = useState(false);
  const accent = role === 'TP'
    ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.tp : '#089981')
    : (isLightSurface ? LIGHT_CHART_TRADE_COLORS.sl : '#ff9800');
  const hoverBg = isLightSurface
    ? LIGHT_CHART_TRADE_COLORS.actionHover
    : DARK_CHART_TRADE_COLORS.actionHover;

  return (
    <div
      data-testid={testId}
      data-role={role}
      className={`rtx-trade-level-badge rtx-trade-controls rtx-trade-dock-chip rtx-trade-dock-chip--${role.toLowerCase()}`}
      title={title}
      aria-label={title}
      onPointerDown={onPointerDown}
      onMouseDown={stopChartEvent}
      onClick={stopChartEvent}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: 'static',
        display: 'inline-flex',
        transform: 'none',
        fontWeight: 600,
        fontFamily: CONTROL_FONT_FAMILY,
        fontSize: '11px',
        letterSpacing: '0.02em',
        color: accent,
        padding: '0 4px',
        height: '16px',
        lineHeight: '14px',
        boxSizing: 'border-box',
        minWidth: '22px',
        justifyContent: 'center',
        alignItems: 'center',
        flex: '0 0 auto',
        backgroundColor: !disabled && hovered ? hoverBg : 'transparent',
        border: 0,
        borderRadius: '2px',
        textShadow: 'none',
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'not-allowed' : 'grab',
        pointerEvents: 'auto',
        userSelect: 'none',
        touchAction: 'none',
      }}
    >
      <span className="rtx-trade-level-drag-label" style={{ cursor: disabled ? 'not-allowed' : 'grab' }}>
        {label}
      </span>
    </div>
  );
};

interface AxisPriceBadgeProps {
  y: number;
  priceText: string;
  priceScaleWidth: number;
  plotHeight: number;
  lineColor: string;
  isLightSurface: boolean;
  chartBackground?: string;
}

const AxisPriceBadge: React.FC<AxisPriceBadgeProps> = ({
  y,
  priceText,
  priceScaleWidth,
  plotHeight,
  lineColor,
  isLightSurface,
  chartBackground,
}) => {
  const snappedY = Math.round(y);
  if (priceScaleWidth <= 0 || snappedY < 10 || (plotHeight > 0 && snappedY + 10 > plotHeight)) {
    return null;
  }
  const axisColor = isLightSurface
    ? (LIGHT_AXIS_ENTRY_COLORS.get(lineColor) ?? lineColor)
    : lineColor;
  const borderColor = isLightSurface
    ? axisColor
    : colorWithAlpha(axisColor, 0.48, axisColor);
  const background = chartBackground ?? (isLightSurface ? '#fafbfc' : '#000000');

  return (
    <div
      className="rtx-trade-axis-price-badge"
      style={{
        position: 'absolute',
        display: 'flex',
        top: `${snappedY}px`,
        right: 0,
        width: `${priceScaleWidth}px`,
        height: '18px',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0 6px',
        boxSizing: 'border-box',
        border: `1px solid ${borderColor}`,
        borderRadius: '3px',
        backgroundColor: background,
        backgroundImage: 'none',
        color: axisColor,
        fontFamily: CHART_AXIS_FONT_FAMILY,
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: '16px',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        transform: 'translateY(-50%)',
        pointerEvents: 'none',
        zIndex: 8,
      }}
    >
      {priceText}
    </div>
  );
};

export const ReplayTradeOverlays: React.FC<ReplayTradeOverlaysProps> = ({
  panelId,
  symbol,
  timeframe,
  chart,
  series,
  containerRef,
  chartBackground,
  dataRevision,
}) => {
  const tr = useUiTranslation();
  const tradingEnabled = isReplayTradingEnabled();

  const activePanelId = useReplayStore((s) => (tradingEnabled ? s.activePanelId : null));
  const status = useReplayStore((s) => (tradingEnabled ? s.status : 'idle'));
  const replaySymbol = useReplayStore((s) => (tradingEnabled ? s.symbol : null));
  const replayTimeframe = useReplayStore((s) => (tradingEnabled ? s.timeframe : null));
  const syncAllPanels = useReplayStore((s) => (tradingEnabled ? s.syncAllPanels : false));
  const simPositions = useReplayStore((s) => (tradingEnabled ? s.simPositions : EMPTY_POSITIONS));
  const simPendingOrders = useReplayStore((s) => (tradingEnabled ? s.simPendingOrders : EMPTY_PENDING_ORDERS));
  const simClosedTrades = useReplayStore((s) => (tradingEnabled ? s.simClosedTrades : EMPTY_CLOSED_TRADES));
  const simMetrics = useReplayStore((s) => (tradingEnabled ? s.simMetrics : null));
  const simSymbolSnapshot = useReplayStore((s) => (tradingEnabled ? s.simSymbolSnapshot : null));
  const simRevision = useReplayStore((s) => (tradingEnabled ? s.simRevision : 0));

  const simPlaceMarketOrder = useReplayStore((s) => s.simPlaceMarketOrder);
  const simClosePosition = useReplayStore((s) => s.simClosePosition);
  const simModifyPosition = useReplayStore((s) => s.simModifyPosition);
  const simCancelPendingOrder = useReplayStore((s) => s.simCancelPendingOrder);

  const isPrimaryPanel = activePanelId === panelId;
  const isSyncedSameSymbol = Boolean(
    syncAllPanels
    && !isPrimaryPanel
    && activePanelId !== null
    && symbol
    && replaySymbol
    && symbol.trim().toUpperCase() === replaySymbol.trim().toUpperCase(),
  );
  const effectiveTimeframe: Timeframe = timeframe ?? replayTimeframe ?? 'M1';

  const isActive = (
    tradingEnabled
    && (isPrimaryPanel || isSyncedSameSymbol)
    && status !== 'idle'
    && status !== 'selecting'
    && chart !== null
    && series !== null
  );

  const hasLines = simPositions.length > 0 || simPendingOrders.length > 0;
  const hasMarkers = simPositions.length > 0 || simClosedTrades.length > 0;
  const hasVisuals = hasLines || hasMarkers;
  const isPausedOrReady = status === 'paused' || status === 'ready';
  const tradingAllowed = status === 'playing' || (isReplayTradingWhilePausedAllowed() && isPausedOrReady);
  const pausedTooltip = tr(PAUSED_TRADING_TOOLTIP);

  const isLightSurface = useMemo(
    () => (chartBackground ? isLightChartBackground(chartBackground) : false),
    [chartBackground],
  );

  const [projectionTick, setProjectionTick] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const [overlayError, setOverlayError] = useState<string | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const effectiveDragState = tradingAllowed ? dragState : null;
  const isDragging = effectiveDragState !== null;

  useEffect(() => {
    dragRef.current = effectiveDragState;
  }, [effectiveDragState]);

  const scheduleProjection = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      const measuredHeight = containerRef.current?.clientHeight ?? 0;
      const measuredWidth = containerRef.current?.clientWidth ?? 0;
      if (measuredHeight > 0) {
        setContainerHeight((prev) => (prev === measuredHeight ? prev : measuredHeight));
      }
      if (measuredWidth > 0) {
        setContainerWidth((prev) => (prev === measuredWidth ? prev : measuredWidth));
      }
      setProjectionTick((prev) => prev + 1);
    });
  }, [containerRef]);

  const showTransientError = useCallback((message: string) => {
    setOverlayError(message);
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = setTimeout(() => {
      setOverlayError(null);
      errorTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => () => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  }, []);

  // Re-project overlay lines on chart timeScale pan/zoom, Y-scale drag/wheel, and container resize.
  useEffect(() => {
    if (!isActive || !chart) return;

    const container = containerRef.current;

    const handleLogicalRangeChange = () => {
      scheduleProjection();
    };

    const timeScale = chart.timeScale();
    timeScale.subscribeVisibleLogicalRangeChange(handleLogicalRangeChange);

    let resizeObserver: ResizeObserver | null = null;
    if (container && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          setContainerHeight(entry.contentRect.height);
          setContainerWidth(entry.contentRect.width);
        }
        scheduleProjection();
      });
      resizeObserver.observe(container);
    }

    const handleScaleInteraction = () => {
      scheduleProjection();
    };

    if (container) {
      container.addEventListener('wheel', handleScaleInteraction, { passive: true });
      container.addEventListener('pointermove', handleScaleInteraction, { passive: true });
      container.addEventListener('pointerup', handleScaleInteraction, { passive: true });
    }

    scheduleProjection();

    return () => {
      try {
        timeScale.unsubscribeVisibleLogicalRangeChange(handleLogicalRangeChange);
      } catch {
        // Chart may already be disposed during teardown.
      }
      resizeObserver?.disconnect();
      if (container) {
        container.removeEventListener('wheel', handleScaleInteraction);
        container.removeEventListener('pointermove', handleScaleInteraction);
        container.removeEventListener('pointerup', handleScaleInteraction);
      }
    };
  }, [chart, containerRef, isActive, scheduleProjection]);

  // Trigger re-projection when simulated trades or chart candles update.
  useEffect(() => {
    if (!isActive || !hasVisuals) return;
    scheduleProjection();
  }, [dataRevision, hasVisuals, isActive, scheduleProjection, simRevision]);

  // Global pointer listeners while dragging a simulated SL or TP line (or creating one from the entry bar).
  useEffect(() => {
    if (!isDragging || !series) return;

    const handlePointerMove = (event: PointerEvent) => {
      const container = containerRef.current;
      const activeDrag = dragRef.current;
      if (!container || !activeDrag) return;
      const moved = activeDrag.hasMoved || Math.abs(event.clientY - activeDrag.startClientY) >= DRAG_ACTIVATION_SLOP_PX;
      if (activeDrag.isCreating && !moved) return;
      const rect = container.getBoundingClientRect();
      const relY = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
      const rawPrice = series.coordinateToPrice(relY);
      if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice <= 0) return;
      const rounded = Number(rawPrice.toFixed(activeDrag.digits));
      const updatedDrag: ActiveDragState = {
        ...activeDrag,
        currentPrice: rounded,
        hasMoved: true,
      };
      dragRef.current = updatedDrag;
      setDragState(updatedDrag);
    };

    const commitDrag = () => {
      const activeDrag = dragRef.current;
      dragRef.current = null;
      setDragState(null);
      if (!activeDrag) return;
      if (activeDrag.isCreating && !activeDrag.hasMoved) return;
      const nextSl = activeDrag.kind === 'sl' ? activeDrag.currentPrice : activeDrag.otherSl;
      const nextTp = activeDrag.kind === 'tp' ? activeDrag.currentPrice : activeDrag.otherTp;
      const result: unknown = simModifyPosition({
        positionId: activeDrag.positionId,
        sl: nextSl,
        tp: nextTp,
      });
      const err = extractActionError(result);
      if (err) {
        showTransientError(tr(err));
      }
    };

    const cancelDrag = () => {
      dragRef.current = null;
      setDragState(null);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dragRef.current = null;
        setDragState(null);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('pointerup', commitDrag, true);
    window.addEventListener('pointercancel', cancelDrag, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('pointerup', commitDrag, true);
      window.removeEventListener('pointercancel', cancelDrag, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [containerRef, isDragging, series, showTransientError, simModifyPosition, tr]);

  const toY = useCallback((price: number | null | undefined, plotHeight: number): number | null => {
    if (!series || price === null || price === undefined || !Number.isFinite(price) || price <= 0) {
      return null;
    }
    try {
      const coord = series.priceToCoordinate(price);
      if (coord === null || !Number.isFinite(coord)) return null;
      const maxVisibleY = plotHeight > 0 ? plotHeight : containerHeight;
      if (
        maxVisibleY > 0
        && (coord < -EDGE_CLIP_PADDING_PX || coord > maxVisibleY + EDGE_CLIP_PADDING_PX)
      ) {
        return null;
      }
      return Number(coord);
    } catch {
      return null;
    }
  }, [containerHeight, series]);

  const toX = useCallback((timeSec: number | null | undefined, plotWidth: number): number | null => {
    if (!chart || timeSec === null || timeSec === undefined || !Number.isFinite(timeSec) || timeSec <= 0) {
      return null;
    }
    try {
      const timeScale = typeof chart.timeScale === 'function' ? chart.timeScale() : null;
      if (!timeScale || typeof timeScale.timeToCoordinate !== 'function') return null;

      const aligned = alignTimeframeBoundarySeconds(
        timeSec,
        effectiveTimeframe,
        TIMEFRAME_SECONDS[effectiveTimeframe] ?? 60,
        0,
      );
      let coord = timeScale.timeToCoordinate(aligned as Time);
      if (coord === null || !Number.isFinite(coord)) {
        coord = timeScale.timeToCoordinate(timeSec as Time);
      }
      if (coord === null || !Number.isFinite(coord)) return null;
      const numeric = Number(coord);
      if (plotWidth > 0 && (numeric < -EDGE_CLIP_PADDING_PX || numeric > plotWidth + EDGE_CLIP_PADDING_PX)) {
        return null;
      }
      return numeric;
    } catch {
      return null;
    }
  }, [chart, effectiveTimeframe]);

  const currency = (simMetrics?.currency ?? simSymbolSnapshot?.accountCurrency ?? 'USD').trim().toUpperCase() || 'USD';

  // Depend on projectionTick/dataRevision/simRevision so coordinates refresh cleanly.
  const projected = useMemo(() => {
    void projectionTick;
    void dataRevision;
    void simRevision;

    if (!isActive || !hasVisuals) {
      return {
        positions: [],
        pending: [],
        entryMarkers: [],
        closedLinks: [],
        priceScaleWidth: 0,
        plotWidth: 0,
        plotHeight: 0,
      };
    }

    const priceScaleWidth = getRightPriceScaleWidth(series);
    const timeScaleHeight = getTimeScaleHeight(chart);
    const plotWidth = containerWidth > 0 ? Math.max(0, containerWidth - priceScaleWidth) : 0;
    const plotHeight = containerHeight > 0 ? Math.max(0, containerHeight - timeScaleHeight) : 0;

    const projectedPositions = simPositions.map((pos) => {
      const slDrag = effectiveDragState
        && effectiveDragState.positionId === pos.id
        && effectiveDragState.kind === 'sl'
        && (!effectiveDragState.isCreating || effectiveDragState.hasMoved)
        ? effectiveDragState.currentPrice
        : null;
      const tpDrag = effectiveDragState
        && effectiveDragState.positionId === pos.id
        && effectiveDragState.kind === 'tp'
        && (!effectiveDragState.isCreating || effectiveDragState.hasMoved)
        ? effectiveDragState.currentPrice
        : null;

      const slPrice = slDrag ?? pos.sl;
      const tpPrice = tpDrag ?? pos.tp;

      return {
        position: pos,
        entryY: toY(pos.openPrice, plotHeight),
        slPrice,
        slY: toY(slPrice, plotHeight),
        isDraggingSl: slDrag !== null,
        tpPrice,
        tpY: toY(tpPrice, plotHeight),
        isDraggingTp: tpDrag !== null,
      };
    });

    const projectedPending = simPendingOrders.map((order) => ({
      order,
      entryY: toY(order.price, plotHeight),
      slY: toY(order.sl, plotHeight),
      tpY: toY(order.tp, plotHeight),
    }));

    const entryMarkers: Array<{
      id: string;
      side: 'BUY' | 'SELL';
      x: number;
      y: number;
      tooltip: string;
    }> = [];

    for (const pos of simPositions) {
      const x = toX(pos.openTimeSec, plotWidth);
      const y = toY(pos.openPrice, plotHeight);
      if (x !== null && y !== null) {
        entryMarkers.push({
          id: `open-${pos.id}`,
          side: pos.side,
          x,
          y,
          tooltip: `${pos.side} ${formatVolumeLots(pos.volume)} @ ${formatPriceFixed(pos.openPrice, pos.digits)}`,
        });
      }
    }

    const closedLinks: Array<{
      id: string;
      side: 'BUY' | 'SELL';
      openX: number | null;
      openY: number | null;
      closeX: number | null;
      closeY: number | null;
      profitable: boolean;
      openTooltip: string;
      closeTooltip: string;
    }> = [];

    for (const trade of simClosedTrades) {
      const openX = toX(trade.openTimeSec, plotWidth);
      const openY = toY(trade.openPrice, plotHeight);
      const closeX = toX(trade.closeTimeSec, plotWidth);
      const closeY = toY(trade.closePrice, plotHeight);
      if (openX === null && closeX === null) continue;
      const reasonLabel = trade.closeReason === 'tp'
        ? 'TP'
        : trade.closeReason === 'sl'
          ? 'SL'
          : trade.closeReason === 'session_end'
            ? 'End'
            : 'Close';
      closedLinks.push({
        id: trade.id,
        side: trade.side,
        openX,
        openY,
        closeX,
        closeY,
        profitable: trade.realizedPnL >= 0,
        openTooltip: `${trade.side} ${formatVolumeLots(trade.volume)} @ ${formatPriceFixed(trade.openPrice, trade.digits)}`,
        closeTooltip: `${reasonLabel} @ ${formatPriceFixed(trade.closePrice, trade.digits)} (${formatEntryPnLText(trade.realizedPnL)} ${currency})`,
      });
    }

    return {
      positions: projectedPositions,
      pending: projectedPending,
      entryMarkers,
      closedLinks,
      priceScaleWidth,
      plotWidth,
      plotHeight,
    };
  }, [
    chart,
    containerHeight,
    containerWidth,
    currency,
    dataRevision,
    effectiveDragState,
    hasVisuals,
    isActive,
    projectionTick,
    series,
    simClosedTrades,
    simPendingOrders,
    simPositions,
    simRevision,
    toX,
    toY,
  ]);

  if (!isActive || !hasVisuals) return null;

  const startLevelDrag = (
    event: React.PointerEvent,
    positionId: string,
    kind: 'sl' | 'tp',
    digits: number,
    initialPrice: number,
    otherSl: number | null,
    otherTp: number | null,
    isCreating: boolean,
  ) => {
    event.stopPropagation();
    event.preventDefault();
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    const nextDrag: ActiveDragState = {
      positionId,
      kind,
      digits,
      currentPrice: initialPrice,
      startClientY: event.clientY,
      isCreating,
      hasMoved: !isCreating,
      otherSl,
      otherTp,
    };
    dragRef.current = nextDrag;
    setDragState(nextDrag);
  };

  const handleClosePosition = (event: React.MouseEvent, positionId: string) => {
    event.stopPropagation();
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    const result: unknown = simClosePosition(positionId);
    const err = extractActionError(result);
    if (err) {
      showTransientError(tr(err));
    }
  };

  const handleDoublePosition = (event: React.MouseEvent, position: SimulatedPosition) => {
    event.stopPropagation();
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    const result: unknown = simPlaceMarketOrder({
      side: position.side,
      volume: position.volume,
    });
    const err = extractActionError(result);
    if (err) {
      showTransientError(tr(err));
    }
  };

  const handleReversePosition = (event: React.MouseEvent, position: SimulatedPosition) => {
    event.stopPropagation();
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    const closeResult: unknown = simClosePosition(position.id);
    const closeErr = extractActionError(closeResult);
    if (closeErr) {
      showTransientError(tr(closeErr));
      return;
    }
    const openResult: unknown = simPlaceMarketOrder({
      side: position.side === 'BUY' ? 'SELL' : 'BUY',
      volume: position.volume,
    });
    const openErr = extractActionError(openResult);
    if (openErr) {
      showTransientError(tr(openErr));
    }
  };

  const handleSharePosition = (event: React.MouseEvent, position: SimulatedPosition) => {
    event.stopPropagation();
    const ticket = parseNumericTicket(position.id);
    const shareUrl = buildTradeShareUrl({
      version: 1,
      ticket,
      symbol: position.symbol,
      timeframe: String(replayTimeframe || 'M1'),
      side: position.side,
      volume: position.volume,
      entryPrice: position.openPrice,
      entryTime: position.openTimeSec,
      sl: position.sl ?? 0,
      tp: position.tp ?? 0,
    });
    void copyTextToClipboard(shareUrl).then((copied) => {
      window.dispatchEvent(new CustomEvent('rtx:order-feedback', {
        detail: copied
          ? { message: `${tr('Copied')} · ${tr('Trade')} URL: ${position.symbol}`, type: 'success' }
          : { message: `${tr('Copy')} · ${tr('Failed')}`, type: 'error' },
      }));
    });
  };

  const handleClearLevel = (
    event: React.MouseEvent,
    positionId: string,
    kind: 'sl' | 'tp',
    currentSl: number | null,
    currentTp: number | null,
  ) => {
    event.stopPropagation();
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    const result: unknown = simModifyPosition({
      positionId,
      sl: kind === 'sl' ? null : currentSl,
      tp: kind === 'tp' ? null : currentTp,
    });
    const err = extractActionError(result);
    if (err) {
      showTransientError(tr(err));
    }
  };

  const handleCancelOrder = (event: React.MouseEvent, orderId: string) => {
    event.stopPropagation();
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    const result: unknown = simCancelPendingOrder(orderId);
    const err = extractActionError(result);
    if (err) {
      showTransientError(tr(err));
    }
  };

  const plainBackground = isLightSurface
    ? LIGHT_CHART_TRADE_COLORS.surface
    : DARK_CHART_TRADE_COLORS.surface;
  const plainBorderColor = isLightSurface
    ? LIGHT_CHART_TRADE_COLORS.border
    : DARK_CHART_TRADE_COLORS.border;
  const plainDividerColor = isLightSurface
    ? LIGHT_CHART_TRADE_COLORS.divider
    : DARK_CHART_TRADE_COLORS.divider;
  const plainNeutralColor = isLightSurface
    ? '#111827'
    : DARK_CHART_TRADE_COLORS.text;
  const entryBoxShadow = isLightSurface
    ? `0 0 0 1px ${plainBorderColor}, 0 2px 6px rgba(15, 23, 42, 0.16)`
    : `0 0 0 1px ${plainBorderColor}, 0 2px 10px rgba(0, 0, 0, 0.65)`;
  const levelBackground = isLightSurface
    ? (chartBackground ?? '#fafbfc')
    : DARK_CHART_TRADE_COLORS.surface;
  const levelBoxShadow = isLightSurface
    ? '0 1px 4px rgba(15, 23, 42, 0.14)'
    : '0 2px 8px rgba(0, 0, 0, 0.58)';
  const slAccent = isLightSurface ? LIGHT_CHART_TRADE_COLORS.sl : DARK_CHART_TRADE_COLORS.sl;
  const tpAccent = isLightSurface ? LIGHT_CHART_TRADE_COLORS.tp : DARK_CHART_TRADE_COLORS.tp;

  return (
    <div
      data-testid="bar-replay-trade-overlays"
      data-panel-id={panelId}
      className="absolute inset-0 overflow-hidden select-none"
      style={{
        pointerEvents: 'none',
        fontFamily: CONTROL_FONT_FAMILY,
      }}
    >
      {/* TradingView-style Buy/Sell Execution Arrow Markers & Entry-to-Exit Connector Lines */}
      {(projected.entryMarkers.length > 0 || projected.closedLinks.length > 0) && (
        <svg
          data-testid="bar-replay-execution-markers"
          aria-hidden="true"
          className="absolute top-0 left-0"
          style={{
            width: projected.plotWidth > 0 ? `${projected.plotWidth}px` : `calc(100% - ${projected.priceScaleWidth}px)`,
            height: projected.plotHeight > 0 ? `${projected.plotHeight}px` : '100%',
            pointerEvents: 'none',
            overflow: 'hidden',
            zIndex: 11,
          }}
        >
          {/* Closed trades: dashed entry-to-exit connector line + entry & exit markers */}
          {projected.closedLinks.map((link) => {
            const lineColor = link.profitable
              ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
              : (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss);
            const entryColor = link.side === 'BUY'
              ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.buy : '#22c55e')
              : (isLightSurface ? LIGHT_CHART_TRADE_COLORS.sell : '#ef4444');
            return (
              <g key={`closed-marker-${link.id}`} data-testid={`replay-closed-marker-${link.id}`}>
                {link.openX !== null && link.openY !== null && link.closeX !== null && link.closeY !== null && (
                  <line
                    x1={link.openX}
                    y1={link.openY}
                    x2={link.closeX}
                    y2={link.closeY}
                    stroke={lineColor}
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                    opacity="0.85"
                  />
                )}
                {link.openX !== null && link.openY !== null && (
                  <polygon
                    points={
                      link.side === 'BUY'
                        ? `${link.openX},${link.openY + 3} ${link.openX - 5},${link.openY + 12} ${link.openX + 5},${link.openY + 12}`
                        : `${link.openX},${link.openY - 3} ${link.openX - 5},${link.openY - 12} ${link.openX + 5},${link.openY - 12}`
                    }
                    fill={entryColor}
                    stroke={isLightSurface ? '#ffffff' : '#0b0e14'}
                    strokeWidth="1"
                  >
                    <title>{link.openTooltip}</title>
                  </polygon>
                )}
                {link.closeX !== null && link.closeY !== null && (
                  <polygon
                    points={`${link.closeX},${link.closeY - 4.5} ${link.closeX + 4.5},${link.closeY} ${link.closeX},${link.closeY + 4.5} ${link.closeX - 4.5},${link.closeY}`}
                    fill={lineColor}
                    stroke={isLightSurface ? '#ffffff' : '#0b0e14'}
                    strokeWidth="1"
                  >
                    <title>{link.closeTooltip}</title>
                  </polygon>
                )}
              </g>
            );
          })}

          {/* Open positions: crisp Buy (green up arrow) / Sell (red down arrow) entry markers */}
          {projected.entryMarkers.map((marker) => {
            const fill = marker.side === 'BUY'
              ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.buy : '#22c55e')
              : (isLightSurface ? LIGHT_CHART_TRADE_COLORS.sell : '#ef4444');
            const points = marker.side === 'BUY'
              ? `${marker.x},${marker.y + 3} ${marker.x - 5.5},${marker.y + 13} ${marker.x + 5.5},${marker.y + 13}`
              : `${marker.x},${marker.y - 3} ${marker.x - 5.5},${marker.y - 13} ${marker.x + 5.5},${marker.y - 13}`;
            return (
              <g key={marker.id} data-testid={`replay-entry-marker-${marker.id}`}>
                <polygon
                  points={points}
                  fill={fill}
                  stroke={isLightSurface ? '#ffffff' : '#0b0e14'}
                  strokeWidth="1"
                >
                  <title>{marker.tooltip}</title>
                </polygon>
              </g>
            );
          })}
        </svg>
      )}

      {/* Open Simulated Positions + SL/TP Lines */}
      {projected.positions.map(({
        position,
        entryY,
        slPrice,
        slY,
        isDraggingSl,
        tpPrice,
        tpY,
        isDraggingTp,
      }) => {
        const isBuy = position.side === 'BUY';
        const entryLineColor = getEntryLineColor(position.side, 'position');
        const plainSideColor = isLightSurface
          ? (isBuy ? LIGHT_CHART_TRADE_COLORS.buy : LIGHT_CHART_TRADE_COLORS.sell)
          : (isBuy ? DARK_CHART_TRADE_COLORS.buy : DARK_CHART_TRADE_COLORS.sell);

        const displayedPnL = Number.isFinite(position.unrealizedPnL)
          ? Number(position.unrealizedPnL.toFixed(2))
          : 0;
        const pnlColor = displayedPnL > 0
          ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
          : displayedPnL < 0
            ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
            : plainNeutralColor;
        const pnlText = formatEntryPnLText(position.unrealizedPnL);

        const showDockTp = position.tp === null && !isDraggingTp;
        const showDockSl = position.sl === null && !isDraggingSl;
        const showBrackets = showDockTp || showDockSl;

        const slMoney = slPrice !== null
          ? estimateTradeLevelMoney({
            symbol: position.symbol,
            side: position.side,
            volume: position.volume,
            entryPrice: position.openPrice,
            levelPrice: slPrice,
            digits: position.digits,
            backendPnl: position.unrealizedPnL,
            currentPrice: position.currentPrice,
            contractSize: position.contractSize,
          })
          : null;
        const tpMoney = tpPrice !== null
          ? estimateTradeLevelMoney({
            symbol: position.symbol,
            side: position.side,
            volume: position.volume,
            entryPrice: position.openPrice,
            levelPrice: tpPrice,
            digits: position.digits,
            backendPnl: position.unrealizedPnL,
            currentPrice: position.currentPrice,
            contractSize: position.contractSize,
          })
          : null;

        return (
          <React.Fragment key={position.id}>
            {/* Entry Line, Axis Price Badge & Live-Style Entry Control Bar */}
            {entryY !== null && (
              <>
                <div
                  data-testid={`replay-overlay-pos-${position.id}`}
                  className="absolute"
                  style={{
                    top: `${Math.round(entryY)}px`,
                    left: 0,
                    right: `${projected.priceScaleWidth}px`,
                    pointerEvents: 'none',
                    zIndex: 22,
                  }}
                >
                  <div
                    className="rtx-trade-level-line rtx-trade-level-line--entry w-full"
                    style={{
                      borderTop: `1px dashed ${entryLineColor}`,
                      opacity: 0.9,
                      pointerEvents: 'none',
                    }}
                  />
                  <div
                    data-align="left"
                    data-role="ENTRY"
                    className="rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry rtx-trade-controls--plain"
                    style={{
                      position: 'absolute',
                      left: `${LEFT_BADGE_INSET_PX}px`,
                      top: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '0 3px',
                      minHeight: '18px',
                      height: 'auto',
                      lineHeight: '16px',
                      fontSize: 'max(12px, calc(var(--rtx-ui-font-size, 14px) - 2px))',
                      fontWeight: 400,
                      fontFamily: CONTROL_FONT_FAMILY,
                      transform: 'translateY(-50%)',
                      width: 'max-content',
                      boxSizing: 'border-box',
                      overflow: 'hidden',
                      userSelect: 'none',
                      touchAction: 'none',
                      pointerEvents: 'auto',
                      cursor: 'default',
                      backgroundColor: plainBackground,
                      borderRadius: '3px',
                      boxShadow: entryBoxShadow,
                      textShadow: 'none',
                    }}
                    onPointerDown={stopChartEvent}
                    onMouseDown={stopChartEvent}
                    onClick={stopChartEvent}
                  >
                    <span
                      className="rtx-trade-control-actions"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        marginLeft: 0,
                        flex: '0 0 auto',
                      }}
                    >
                      <span
                        className="rtx-trade-secondary"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '2px',
                          height: '18px',
                          padding: '0 1px',
                          boxSizing: 'border-box',
                          border: '1px solid transparent',
                          backgroundColor: plainBackground,
                          overflow: 'hidden',
                          flex: '0 0 auto',
                        }}
                      >
                        <TradeActionButton
                          variant="share"
                          testId={`replay-overlay-share-pos-${position.id}`}
                          title={tr('Copy trade URL')}
                          ariaLabel={tr('Copy trade URL')}
                          isLightSurface={isLightSurface}
                          onClick={(event) => handleSharePosition(event, position)}
                        >
                          <ShareGlyph />
                        </TradeActionButton>
                        <TradeActionButton
                          variant="double"
                          testId={`replay-overlay-double-pos-${position.id}`}
                          title={tradingAllowed ? tr('Double position') : pausedTooltip}
                          ariaLabel={tr('Double position')}
                          disabled={!tradingAllowed}
                          isLightSurface={isLightSurface}
                          onClick={(event) => handleDoublePosition(event, position)}
                        >
                          <DoubleGlyph />
                        </TradeActionButton>
                        <TradeActionButton
                          variant="reverse"
                          testId={`replay-overlay-reverse-pos-${position.id}`}
                          title={tradingAllowed ? tr('Reverse position') : pausedTooltip}
                          ariaLabel={tr('Reverse position')}
                          disabled={!tradingAllowed}
                          isLightSurface={isLightSurface}
                          onClick={(event) => handleReversePosition(event, position)}
                        >
                          <ReverseGlyph />
                        </TradeActionButton>
                      </span>

                      {showBrackets && (
                        <span
                          className="rtx-trade-brackets"
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '1px',
                            height: '18px',
                            boxSizing: 'border-box',
                            border: '1px solid transparent',
                            backgroundColor: plainBackground,
                            padding: '0 2px 0 1px',
                            flex: '0 0 auto',
                          }}
                        >
                          {showDockTp && (
                            <DockLevelChip
                              role="TP"
                              label={tr('TP')}
                              testId={`replay-overlay-dock-tp-${position.id}`}
                              title={tradingAllowed ? tr('Drag to add profit') : pausedTooltip}
                              disabled={!tradingAllowed}
                              isLightSurface={isLightSurface}
                              onPointerDown={(event) => startLevelDrag(
                                event,
                                position.id,
                                'tp',
                                position.digits,
                                position.openPrice,
                                position.sl,
                                position.tp,
                                true,
                              )}
                            />
                          )}
                          {showDockSl && (
                            <DockLevelChip
                              role="SL"
                              label={tr('SL')}
                              testId={`replay-overlay-dock-sl-${position.id}`}
                              title={tradingAllowed ? tr('Drag to add stop loss') : pausedTooltip}
                              disabled={!tradingAllowed}
                              isLightSurface={isLightSurface}
                              onPointerDown={(event) => startLevelDrag(
                                event,
                                position.id,
                                'sl',
                                position.digits,
                                position.openPrice,
                                position.sl,
                                position.tp,
                                true,
                              )}
                            />
                          )}
                        </span>
                      )}
                    </span>

                    <span
                      className="rtx-trade-primary"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        border: '1px solid transparent',
                        borderRadius: 0,
                        height: '18px',
                        boxSizing: 'border-box',
                        overflow: 'hidden',
                        minWidth: 0,
                        flexShrink: 0,
                        padding: '0 2px 0 7px',
                        gap: '7px',
                        backgroundColor: plainBackground,
                      }}
                    >
                      <span
                        className="rtx-trade-chip rtx-trade-chip--volume"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          height: '16px',
                          lineHeight: '16px',
                          color: plainSideColor,
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        <span
                          className="rtx-trade-side-label"
                          style={{
                            color: 'inherit',
                            fontWeight: 600,
                            letterSpacing: '0.02em',
                          }}
                        >
                          {tr(position.side)}
                        </span>
                        <span style={{ color: plainNeutralColor, fontWeight: 400 }}>
                          {formatVolumeLots(position.volume)}
                        </span>
                      </span>

                      <span
                        className="rtx-trade-chip rtx-trade-chip--money"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          height: '16px',
                          lineHeight: '16px',
                          color: pnlColor,
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        <span
                          className="rtx-trade-chip-value"
                          style={{
                            display: 'inline-block',
                            minWidth: '6ch',
                            textAlign: 'right',
                            fontVariantNumeric: 'tabular-nums',
                            fontWeight: 600,
                          }}
                        >
                          {pnlText}
                        </span>
                      </span>

                      <TradeActionButton
                        variant="close"
                        testId={`replay-overlay-close-pos-${position.id}`}
                        title={tradingAllowed ? tr('Close position') : pausedTooltip}
                        ariaLabel={tr('Close position')}
                        disabled={!tradingAllowed}
                        isLightSurface={isLightSurface}
                        borderLeftColor={plainDividerColor}
                        onClick={(event) => handleClosePosition(event, position.id)}
                      >
                        <CloseGlyph />
                      </TradeActionButton>
                    </span>
                  </div>
                </div>

                <AxisPriceBadge
                  y={entryY}
                  priceText={formatAxisBadgePrice(position.openPrice, position.digits, series)}
                  priceScaleWidth={projected.priceScaleWidth}
                  plotHeight={projected.plotHeight}
                  lineColor={entryLineColor}
                  isLightSurface={isLightSurface}
                  chartBackground={chartBackground}
                />
              </>
            )}

            {/* Simulated Stop Loss Line & Draggable SL Level Bar */}
            {slY !== null && slPrice !== null && (
              <>
                <div
                  data-testid={`replay-overlay-sl-${position.id}`}
                  className="absolute"
                  style={{
                    top: `${Math.round(slY)}px`,
                    left: 0,
                    right: `${projected.priceScaleWidth}px`,
                    pointerEvents: 'none',
                    zIndex: isDraggingSl ? 30 : 21,
                  }}
                >
                  <div
                    className="rtx-trade-level-line rtx-trade-level-line--sl w-full"
                    style={{
                      borderTop: isDraggingSl
                        ? `1.5px solid ${slAccent}`
                        : `1px dashed ${slAccent}`,
                      opacity: isDraggingSl ? 1 : 0.9,
                      pointerEvents: 'none',
                    }}
                  />
                  <div
                    data-testid={`replay-overlay-sl-handle-${position.id}`}
                    data-role="SL"
                    className="rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--sl"
                    title={
                      tradingAllowed
                        ? `${tr('Stop Loss')} @ ${formatPriceFixed(slPrice, position.digits)} · ${tr('Drag to move')}`
                        : pausedTooltip
                    }
                    style={{
                      position: 'absolute',
                      left: `${LEFT_BADGE_INSET_PX}px`,
                      top: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      minHeight: '18px',
                      lineHeight: '16px',
                      fontSize: '12px',
                      fontWeight: 500,
                      fontFamily: CONTROL_FONT_FAMILY,
                      transform: 'translateY(-50%)',
                      width: 'max-content',
                      boxSizing: 'border-box',
                      pointerEvents: 'auto',
                      cursor: tradingAllowed ? 'ns-resize' : 'not-allowed',
                      backgroundColor: levelBackground,
                      border: `1px ${isDraggingSl ? 'solid' : 'dotted'} ${slAccent}`,
                      borderRadius: '3px',
                      color: slAccent,
                      boxShadow: levelBoxShadow,
                      userSelect: 'none',
                      touchAction: 'none',
                    }}
                    onPointerDown={(event) => startLevelDrag(
                      event,
                      position.id,
                      'sl',
                      position.digits,
                      slPrice,
                      position.sl,
                      position.tp,
                      false,
                    )}
                    onMouseDown={stopChartEvent}
                    onClick={stopChartEvent}
                  >
                    <span
                      className="rtx-trade-chip rtx-trade-chip--role"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '0 5px',
                        height: '16px',
                        lineHeight: '16px',
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span className="rtx-trade-level-drag-label" style={{ cursor: tradingAllowed ? 'ns-resize' : 'not-allowed' }}>
                        {tr('SL')}
                      </span>
                    </span>
                    <span
                      className="rtx-trade-chip rtx-trade-chip--money"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        padding: '0 5px',
                        height: '16px',
                        lineHeight: '16px',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {slMoney !== null ? (
                        <>
                          <span>{currency}:</span>
                          <span className="rtx-trade-chip-value" style={{ fontWeight: 600 }}>
                            {formatMoneyLabel(slMoney)}
                          </span>
                        </>
                      ) : (
                        <span className="rtx-trade-chip-value" style={{ fontWeight: 600 }}>
                          {formatPriceFixed(slPrice, position.digits)}
                        </span>
                      )}
                    </span>
                    <TradeActionButton
                      variant="remove"
                      title={tradingAllowed ? tr('Delete {{value0}}', { value0: tr('Stop loss') }) : pausedTooltip}
                      ariaLabel={tr('Remove Stop Loss')}
                      disabled={!tradingAllowed}
                      isLightSurface={isLightSurface}
                      customColor={slAccent}
                      marginLeft="2px"
                      onClick={(event) => handleClearLevel(event, position.id, 'sl', position.sl, position.tp)}
                    >
                      <CloseGlyph />
                    </TradeActionButton>
                  </div>
                </div>

                <AxisPriceBadge
                  y={slY}
                  priceText={formatAxisBadgePrice(slPrice, position.digits, series)}
                  priceScaleWidth={projected.priceScaleWidth}
                  plotHeight={projected.plotHeight}
                  lineColor={slAccent}
                  isLightSurface={isLightSurface}
                  chartBackground={chartBackground}
                />
              </>
            )}

            {/* Simulated Take Profit Line & Draggable TP Level Bar */}
            {tpY !== null && tpPrice !== null && (
              <>
                <div
                  data-testid={`replay-overlay-tp-${position.id}`}
                  className="absolute"
                  style={{
                    top: `${Math.round(tpY)}px`,
                    left: 0,
                    right: `${projected.priceScaleWidth}px`,
                    pointerEvents: 'none',
                    zIndex: isDraggingTp ? 30 : 21,
                  }}
                >
                  <div
                    className="rtx-trade-level-line rtx-trade-level-line--tp w-full"
                    style={{
                      borderTop: isDraggingTp
                        ? `1.5px solid ${tpAccent}`
                        : `1px dashed ${tpAccent}`,
                      opacity: isDraggingTp ? 1 : 0.9,
                      pointerEvents: 'none',
                    }}
                  />
                  <div
                    data-testid={`replay-overlay-tp-handle-${position.id}`}
                    data-role="TP"
                    className="rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--tp"
                    title={
                      tradingAllowed
                        ? `${tr('Take Profit')} @ ${formatPriceFixed(tpPrice, position.digits)} · ${tr('Drag to move')}`
                        : pausedTooltip
                    }
                    style={{
                      position: 'absolute',
                      left: `${LEFT_BADGE_INSET_PX}px`,
                      top: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      minHeight: '18px',
                      lineHeight: '16px',
                      fontSize: '12px',
                      fontWeight: 500,
                      fontFamily: CONTROL_FONT_FAMILY,
                      transform: 'translateY(-50%)',
                      width: 'max-content',
                      boxSizing: 'border-box',
                      pointerEvents: 'auto',
                      cursor: tradingAllowed ? 'ns-resize' : 'not-allowed',
                      backgroundColor: levelBackground,
                      border: `1px ${isDraggingTp ? 'solid' : 'dotted'} ${tpAccent}`,
                      borderRadius: '3px',
                      color: tpAccent,
                      boxShadow: levelBoxShadow,
                      userSelect: 'none',
                      touchAction: 'none',
                    }}
                    onPointerDown={(event) => startLevelDrag(
                      event,
                      position.id,
                      'tp',
                      position.digits,
                      tpPrice,
                      position.sl,
                      position.tp,
                      false,
                    )}
                    onMouseDown={stopChartEvent}
                    onClick={stopChartEvent}
                  >
                    <span
                      className="rtx-trade-chip rtx-trade-chip--role"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '0 5px',
                        height: '16px',
                        lineHeight: '16px',
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span className="rtx-trade-level-drag-label" style={{ cursor: tradingAllowed ? 'ns-resize' : 'not-allowed' }}>
                        {tr('TP')}
                      </span>
                    </span>
                    <span
                      className="rtx-trade-chip rtx-trade-chip--money"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        padding: '0 5px',
                        height: '16px',
                        lineHeight: '16px',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {tpMoney !== null ? (
                        <>
                          <span>{currency}:</span>
                          <span className="rtx-trade-chip-value" style={{ fontWeight: 600 }}>
                            {formatMoneyLabel(tpMoney)}
                          </span>
                        </>
                      ) : (
                        <span className="rtx-trade-chip-value" style={{ fontWeight: 600 }}>
                          {formatPriceFixed(tpPrice, position.digits)}
                        </span>
                      )}
                    </span>
                    <TradeActionButton
                      variant="remove"
                      title={tradingAllowed ? tr('Delete {{value0}}', { value0: tr('Take profit') }) : pausedTooltip}
                      ariaLabel={tr('Remove Take Profit')}
                      disabled={!tradingAllowed}
                      isLightSurface={isLightSurface}
                      customColor={tpAccent}
                      marginLeft="2px"
                      onClick={(event) => handleClearLevel(event, position.id, 'tp', position.sl, position.tp)}
                    >
                      <CloseGlyph />
                    </TradeActionButton>
                  </div>
                </div>

                <AxisPriceBadge
                  y={tpY}
                  priceText={formatAxisBadgePrice(tpPrice, position.digits, series)}
                  priceScaleWidth={projected.priceScaleWidth}
                  plotHeight={projected.plotHeight}
                  lineColor={tpAccent}
                  isLightSurface={isLightSurface}
                  chartBackground={chartBackground}
                />
              </>
            )}
          </React.Fragment>
        );
      })}

      {/* Pending Simulated Orders */}
      {projected.pending.map(({ order, entryY, slY, tpY }) => {
        const isBuy = order.side === 'BUY';
        const lineColor = getEntryLineColor(order.side, 'pending');
        const plainSideColor = isLightSurface
          ? (isBuy ? LIGHT_CHART_TRADE_COLORS.pendingBuy : LIGHT_CHART_TRADE_COLORS.pendingSell)
          : (isBuy ? DARK_CHART_TRADE_COLORS.pendingBuy : DARK_CHART_TRADE_COLORS.pendingSell);
        const typeLabel = PENDING_TYPE_LABEL[order.type] ?? order.type;

        return (
          <React.Fragment key={order.id}>
            {entryY !== null && (
              <>
                <div
                  data-testid={`replay-overlay-order-${order.id}`}
                  className="absolute"
                  style={{
                    top: `${Math.round(entryY)}px`,
                    left: 0,
                    right: `${projected.priceScaleWidth}px`,
                    pointerEvents: 'none',
                    zIndex: 22,
                  }}
                >
                  <div
                    className="rtx-trade-level-line rtx-trade-level-line--entry w-full"
                    style={{
                      borderTop: `1px dashed ${lineColor}`,
                      opacity: 0.9,
                      pointerEvents: 'none',
                    }}
                  />
                  <div
                    data-align="left"
                    data-role="ENTRY"
                    className="rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry rtx-trade-controls--plain"
                    style={{
                      position: 'absolute',
                      left: `${LEFT_BADGE_INSET_PX}px`,
                      top: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      minHeight: '18px',
                      lineHeight: '16px',
                      fontSize: 'max(12px, calc(var(--rtx-ui-font-size, 14px) - 2px))',
                      fontWeight: 400,
                      fontFamily: CONTROL_FONT_FAMILY,
                      transform: 'translateY(-50%)',
                      width: 'max-content',
                      boxSizing: 'border-box',
                      overflow: 'hidden',
                      userSelect: 'none',
                      touchAction: 'none',
                      pointerEvents: 'auto',
                      cursor: 'default',
                      backgroundColor: plainBackground,
                      borderRadius: '3px',
                      boxShadow: entryBoxShadow,
                      textShadow: 'none',
                    }}
                    onPointerDown={stopChartEvent}
                    onMouseDown={stopChartEvent}
                    onClick={stopChartEvent}
                  >
                    <span
                      className="rtx-trade-primary"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        border: '1px solid transparent',
                        borderRadius: 0,
                        height: '18px',
                        boxSizing: 'border-box',
                        overflow: 'hidden',
                        minWidth: 0,
                        flexShrink: 0,
                        padding: '0 2px 0 7px',
                        gap: '7px',
                        backgroundColor: plainBackground,
                      }}
                    >
                      <span
                        className="rtx-trade-chip rtx-trade-chip--volume"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          height: '16px',
                          lineHeight: '16px',
                          color: plainSideColor,
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        <span
                          className="rtx-trade-side-label"
                          style={{
                            color: 'inherit',
                            fontWeight: 600,
                            letterSpacing: '0.02em',
                          }}
                        >
                          {tr(typeLabel)}
                        </span>
                        <span style={{ color: plainNeutralColor, fontWeight: 400 }}>
                          {formatVolumeLots(order.volume)}
                        </span>
                      </span>

                      <span
                        className="font-mono tabular-nums"
                        style={{
                          color: plainNeutralColor,
                          fontSize: 'inherit',
                          lineHeight: '16px',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        @ {formatPriceFixed(order.price, order.digits)}
                      </span>

                      <TradeActionButton
                        variant="close"
                        testId={`replay-overlay-cancel-order-${order.id}`}
                        title={tradingAllowed ? tr('Cancel order') : pausedTooltip}
                        ariaLabel={tr('Cancel order')}
                        disabled={!tradingAllowed}
                        isLightSurface={isLightSurface}
                        borderLeftColor={plainDividerColor}
                        onClick={(event) => handleCancelOrder(event, order.id)}
                      >
                        <CloseGlyph />
                      </TradeActionButton>
                    </span>
                  </div>
                </div>

                <AxisPriceBadge
                  y={entryY}
                  priceText={formatAxisBadgePrice(order.price, order.digits, series)}
                  priceScaleWidth={projected.priceScaleWidth}
                  plotHeight={projected.plotHeight}
                  lineColor={lineColor}
                  isLightSurface={isLightSurface}
                  chartBackground={chartBackground}
                />
              </>
            )}

            {/* Subtle reference SL/TP lines for pending orders if set */}
            {slY !== null && order.sl !== null && (
              <div
                className="absolute"
                style={{
                  top: `${Math.round(slY)}px`,
                  left: 0,
                  right: `${projected.priceScaleWidth}px`,
                  pointerEvents: 'none',
                  zIndex: 12,
                }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: `1px dotted ${slAccent}`,
                    opacity: 0.55,
                    pointerEvents: 'none',
                  }}
                />
              </div>
            )}
            {tpY !== null && order.tp !== null && (
              <div
                className="absolute"
                style={{
                  top: `${Math.round(tpY)}px`,
                  left: 0,
                  right: `${projected.priceScaleWidth}px`,
                  pointerEvents: 'none',
                  zIndex: 12,
                }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: `1px dotted ${tpAccent}`,
                    opacity: 0.55,
                    pointerEvents: 'none',
                  }}
                />
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* Transient Error Toast inside overlay if SL/TP drag or trade action is rejected */}
      {overlayError && (
        <div
          role="alert"
          className="absolute bottom-3 right-[76px] px-2.5 py-1 rounded text-[11px] font-medium"
          style={{
            pointerEvents: 'none',
            zIndex: 35,
            backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
            border: '1px solid var(--color-loss)',
            color: 'var(--color-loss)',
            boxShadow: 'var(--shadow-md)',
          }}
        >
          {overlayError}
        </div>
      )}
    </div>
  );
};

export default ReplayTradeOverlays;
