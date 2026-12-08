import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { IChartApi, ISeriesApi, SeriesType, Time } from 'lightweight-charts';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { Candle, Timeframe } from '../../../types/chart';
import { formatChartAxisPrice } from '../../../utils/chartPriceScale';
import { alignTimeframeBoundarySeconds, TIMEFRAME_SECONDS } from '../../../utils/timeframeBoundary';
import {
  clampChartOpacityPercent,
  defaultChartProperties,
  getChartPropertiesForSymbol,
  useChartSettingsStore,
} from '../../../store/useChartSettingsStore';
import {
  DARK_CHART_TRADE_COLORS,
  estimateTradeLevelMoney,
  formatMoneyLabel,
  formatVolumeLots,
  LIGHT_CHART_TRADE_COLORS,
} from '../../../utils/chartTradeControls';
import {
  formatTradeHistoryGmtTime,
  getTradeHistoryExecutionSide,
  getTradeHistoryMarkerPrice,
} from '../../../utils/chartTradeHistoryPresentation';
import { buildTradeShareUrl, copyTextToClipboard } from '../../../utils/tradeShareLink';
import {
  CHART_AXIS_FONT_FAMILY,
  colorWithAlpha,
  isLightChartBackground,
} from '../../trading-chart/presentation/chartTheme';
import {
  getTradeOverlayCardPalette,
  TRADE_LEVEL_BADGE_LEFT_INSET_PX,
} from '../../trading-chart/presentation/tradeOverlayPresentation';
import {
  clusterClosedTradeSegmentsByScreen2D,
  clusterTradeItemsByScreenY,
  clusterTradePointsByScreen2D,
  formatTradeLotGroupKey,
  separateCollidingTradeControlPlacements,
  type TradePoint2DCluster,
  type TradePriceCluster,
} from '../../trading-chart/presentation/tradeOverlayClustering';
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
const EMPTY_CANDLES: Candle[] = [];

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

interface DragTargetPosition {
  positionId: string;
  otherSl: number | null;
  otherTp: number | null;
}

interface ActiveDragState {
  anchorPositionId: string;
  targets: DragTargetPosition[];
  kind: 'sl' | 'tp';
  digits: number;
  currentPrice: number;
  startClientY: number;
  isCreating: boolean;
  hasMoved: boolean;
}

const MAX_CLUSTER_POPOVER_ROWS = 50;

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

const isHollowOrSurfaceColor = (color: string, background: string): boolean => {
  const norm = color.trim().toLowerCase();
  const bgNorm = background.trim().toLowerCase();
  if (!norm || norm === bgNorm) return true;
  const isLight = bgNorm === '#ffffff' || bgNorm === '#fff' || bgNorm === '#f8fafc' || bgNorm === '#fafbfc';
  return isLight
    ? (norm === '#ffffff' || norm === '#fff' || norm === '#f8fafc' || norm === '#fafbfc')
    : (norm === '#000000' || norm === '#000' || norm === '#0e0e12' || norm === '#14171f');
};

/** Exact MT5-style 12x12 filled execution arrow with crisp white outline matching the live chart. */
const ExecutionArrowPath: React.FC<{
  side: 'BUY' | 'SELL';
  x: number;
  y: number;
  title?: string;
}> = ({ side, x, y, title }) => {
  const color = side === 'BUY' ? '#2962ff' : '#f23645';
  const path = side === 'BUY'
    ? 'M6 1L10.5 6H7.75V10.5H4.25V6H1.5Z'
    : 'M6 11L1.5 6H4.25V1.5H7.75V6H10.5Z';
  const tx = x - 6;
  const ty = side === 'BUY' ? y - 1 : y - 11;
  return (
    <g transform={`translate(${tx}, ${ty})`}>
      <path
        d={path}
        fill={color}
        stroke="#ffffff"
        strokeWidth="1.2"
        strokeLinejoin="round"
        paintOrder="stroke fill"
      >
        {title ? <title>{title}</title> : null}
      </path>
    </g>
  );
};

interface HistoryHoverMarkerData {
  key: string;
  positionSide: 'BUY' | 'SELL';
  executionSide: 'BUY' | 'SELL';
  lifecycle: 'open' | 'close';
  x: number;
  y: number;
  count: number;
  totalVolume: number;
  priceText: string;
  timeText: string;
  totalProfit: number | null;
}

const HistoryMarkerHoverTarget: React.FC<{
  marker: HistoryHoverMarkerData;
  isLightSurface: boolean;
  plotWidth: number;
  plotHeight: number;
  tr: (source: string) => string;
}> = ({ marker, isLightSurface, plotWidth, plotHeight, tr }) => {
  const [visible, setVisible] = useState(false);
  const palette = getTradeOverlayCardPalette(marker.executionSide, isLightSurface);
  const tooltipBg = isLightSurface ? '#ffffff' : '#111827';
  const tooltipText = isLightSurface ? '#182230' : '#f8fafc';
  const detailLabelColor = isLightSurface ? '#475569' : '#98a2b3';
  const isCluster = marker.count > 1;
  const headerText = `${tr(marker.positionSide)} ${tr(marker.lifecycle === 'open' ? 'Open' : 'Close')}${isCluster ? ` (x${marker.count})` : ''}`;

  const placeBelow = marker.executionSide === 'SELL'
    ? (plotHeight <= 0 || marker.y + 115 <= plotHeight)
    : marker.y < 115;
  const alignLeft = plotWidth > 0 && marker.x < 100;
  const alignRight = !alignLeft && plotWidth > 0 && marker.x > plotWidth - 100;

  const profitRounded = marker.totalProfit !== null && Number.isFinite(marker.totalProfit)
    ? Number(marker.totalProfit.toFixed(2))
    : null;
  const profitColor = profitRounded === null
    ? tooltipText
    : profitRounded > 0
      ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
      : profitRounded < 0
        ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
        : tooltipText;

  return (
    <div
      className={`rtx-trade-marker-hover-target rtx-trade-marker-hover-target--${marker.lifecycle}${isCluster ? ' rtx-trade-marker-hover-target--cluster' : ''}`}
      data-trade-lifecycle={marker.lifecycle}
      data-position-side={marker.positionSide}
      data-cluster-count={isCluster ? String(marker.count) : undefined}
      role="img"
      aria-label={`${headerText} · ${marker.priceText}${marker.timeText ? ` · ${marker.timeText}` : ''}`}
      tabIndex={0}
      onPointerEnter={() => setVisible(true)}
      onPointerLeave={() => setVisible(false)}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
      style={{
        position: 'absolute',
        left: `${marker.x}px`,
        top: `${marker.y + (marker.executionSide === 'BUY' ? -1 : 1)}px`,
        transform: marker.executionSide === 'BUY' ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
        width: '32px',
        height: '36px',
        zIndex: visible ? 60 : 20,
        pointerEvents: 'auto',
        cursor: 'help',
        background: 'transparent',
      }}
    >
      {visible && (
        <span
          className="rtx-trade-marker__price-tooltip"
          style={{
            position: 'absolute',
            left: alignLeft ? '0' : alignRight ? 'auto' : '50%',
            right: alignRight ? '0' : 'auto',
            top: placeBelow ? 'calc(100% + 7px)' : 'auto',
            bottom: placeBelow ? 'auto' : 'calc(100% + 7px)',
            transform: alignLeft || alignRight ? 'none' : 'translateX(-50%)',
            display: 'block',
            minWidth: isCluster ? '168px' : '148px',
            padding: 0,
            border: `1px solid ${palette.border}`,
            borderRadius: '6px',
            background: tooltipBg,
            color: tooltipText,
            fontSize: 'var(--rtx-ui-font-size, 14px)',
            fontFamily: CHART_AXIS_FONT_FAMILY,
            fontVariantNumeric: 'tabular-nums',
            lineHeight: '16px',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
            boxShadow: '0 6px 18px rgba(0,0,0,0.38)',
            overflow: 'hidden',
          }}
        >
          <span
            className="rtx-trade-marker__tooltip-header"
            style={{
              display: 'block',
              padding: '3px 8px',
              borderBottom: `1px solid ${colorWithAlpha(palette.border, 0.5, palette.border)}`,
              background: palette.background,
              color: palette.text,
              fontSize: 'var(--rtx-ui-font-size, 14px)',
              fontWeight: 'var(--rtx-font-weight-heading, 500)',
              letterSpacing: '0.075em',
            }}
          >
            {headerText}
          </span>
          <span
            className="rtx-trade-marker__tooltip-details"
            style={{
              display: 'grid',
              gridTemplateColumns: 'auto 1fr',
              columnGap: '10px',
              rowGap: '1px',
              padding: '4px 8px 5px',
            }}
          >
            {isCluster && (
              <>
                <span style={{ color: detailLabelColor }}>{tr('Trades')}</span>
                <span style={{ color: tooltipText, textAlign: 'right' }}>{String(marker.count)}</span>
                <span style={{ color: detailLabelColor }}>{tr('Volume')}</span>
                <span style={{ color: tooltipText, textAlign: 'right' }}>{formatVolumeLots(marker.totalVolume)}</span>
              </>
            )}
            <span style={{ color: detailLabelColor }}>{tr('Price')}</span>
            <span style={{ color: tooltipText, textAlign: 'right' }}>{marker.priceText}</span>
            {marker.timeText && (
              <>
                <span style={{ color: detailLabelColor }}>{tr('Time')}</span>
                <span style={{ color: tooltipText, textAlign: 'right' }}>{marker.timeText}</span>
              </>
            )}
            {marker.lifecycle === 'close' && marker.totalProfit !== null && Number.isFinite(marker.totalProfit) && (
              <>
                <span style={{ color: detailLabelColor }}>{tr('Profit')}</span>
                <span style={{ color: profitColor, textAlign: 'right' }}>{formatEntryPnLText(marker.totalProfit)}</span>
              </>
            )}
          </span>
        </span>
      )}
    </div>
  );
};

interface ActiveBarTooltipState {
  barKey: string;
  slot: string;
  anchorCenterX: number | null;
  flipBelow: boolean;
}

const CompactTradeBarTooltip: React.FC<{
  text: string;
  anchorCenterX: number | null;
  flipBelow: boolean;
  isLightSurface: boolean;
  plotWidth: number;
}> = ({ text, anchorCenterX, flipBelow, isLightSurface, plotWidth }) => {
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const arrowRef = useRef<HTMLSpanElement | null>(null);

  const compactTooltipBg = isLightSurface ? '#ffffff' : '#303030';
  const compactTooltipText = isLightSurface ? '#0f172a' : '#f0f3fa';
  const compactTooltipBorder = isLightSurface ? '1px solid rgba(15, 23, 42, 0.14)' : '0';
  const compactTooltipShadow = isLightSurface
    ? '0 2px 8px rgba(15, 23, 42, 0.14)'
    : '0 2px 6px rgba(0, 0, 0, 0.45)';

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    const arrow = arrowRef.current;
    if (!tooltip || !arrow) return;
    const barEl = tooltip.parentElement;
    const boundsEl = barEl?.closest('[data-testid="bar-replay-trade-overlays"]') as HTMLElement | null;
    const bounds = boundsEl?.getBoundingClientRect();
    const barRect = barEl?.getBoundingClientRect();
    const rect = tooltip.getBoundingClientRect();
    const effectiveWidth = plotWidth > 0 ? plotWidth : (bounds?.width ?? 0);

    let relLeft = 0;
    let arrowLeft = 18;
    if (anchorCenterX !== null && barRect && bounds && rect.width > 0 && effectiveWidth > 0) {
      const centerX = barRect.left + anchorCenterX;
      const desiredLeft = Math.min(
        Math.max(8, centerX - bounds.left - rect.width / 2),
        Math.max(8, effectiveWidth - rect.width - 8),
      );
      relLeft = Math.round(desiredLeft - (barRect.left - bounds.left));
      arrowLeft = Math.round(Math.min(
        Math.max(8, centerX - (bounds.left + desiredLeft) - 5),
        Math.max(8, rect.width - 18),
      ));
    } else if (bounds && rect.width > 0 && effectiveWidth > 0) {
      const maxRight = bounds.left + effectiveWidth - 8;
      if (rect.right > maxRight) {
        relLeft = Math.round(Math.min(0, maxRight - rect.right));
      }
    }
    tooltip.style.left = `${relLeft}px`;
    arrow.style.left = `${arrowLeft}px`;
  }, [text, anchorCenterX, flipBelow, plotWidth]);

  return (
    <span
      ref={tooltipRef}
      role="tooltip"
      className="rtx-trade-level-tooltip"
      style={{
        position: 'absolute',
        left: 0,
        bottom: flipBelow ? 'auto' : 'calc(100% + 5px)',
        top: flipBelow ? 'calc(100% + 5px)' : 'auto',
        display: 'block',
        width: 'max-content',
        maxWidth: '320px',
        minWidth: 0,
        padding: 0,
        borderRadius: '4px',
        backgroundColor: compactTooltipBg,
        color: compactTooltipText,
        border: compactTooltipBorder,
        fontFamily: CONTROL_FONT_FAMILY,
        fontSize: '12px',
        fontWeight: 400,
        lineHeight: '15px',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
        textAlign: 'left',
        boxShadow: compactTooltipShadow,
        zIndex: 120,
      }}
    >
      <span
        style={{
          display: 'block',
          padding: '4px 8px',
          fontSize: '12px',
          fontWeight: 400,
          lineHeight: '15px',
          color: compactTooltipText,
          backgroundColor: compactTooltipBg,
          borderRadius: '4px',
        }}
      >
        {text}
      </span>
      <span
        ref={arrowRef}
        style={{
          position: 'absolute',
          left: '18px',
          top: flipBelow ? 'auto' : '100%',
          bottom: flipBelow ? '100%' : 'auto',
          border: '5px solid transparent',
          borderTopColor: flipBelow ? 'transparent' : compactTooltipBg,
          borderBottomColor: flipBelow ? compactTooltipBg : 'transparent',
        }}
      />
    </span>
  );
};

interface TradeActionButtonProps {
  variant: 'share' | 'double' | 'reverse' | 'close' | 'remove';
  testId?: string;
  title?: string;
  ariaLabel: string;
  disabled?: boolean;
  isLightSurface: boolean;
  customColor?: string;
  borderLeftColor?: string;
  marginLeft?: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onTooltipEnter?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onTooltipMove?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onTooltipLeave?: () => void;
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
  onTooltipEnter,
  onTooltipMove,
  onTooltipLeave,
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
      title={onTooltipEnter && !disabled ? undefined : title}
      aria-label={ariaLabel}
      onPointerDown={stopChartEvent}
      onMouseDown={stopChartEvent}
      onClick={onClick}
      onMouseEnter={(event) => {
        setHovered(true);
        onTooltipEnter?.(event);
      }}
      onMouseMove={(event) => {
        onTooltipMove?.(event);
      }}
      onMouseLeave={() => {
        setHovered(false);
        onTooltipLeave?.();
      }}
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
  ariaLabel: string;
  disabled: boolean;
  isLightSurface: boolean;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
  onTooltipEnter?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onTooltipMove?: (event: React.MouseEvent<HTMLDivElement>) => void;
  onTooltipLeave?: () => void;
}

const DockLevelChip: React.FC<DockLevelChipProps> = ({
  role,
  label,
  testId,
  ariaLabel,
  disabled,
  isLightSurface,
  onPointerDown,
  onTooltipEnter,
  onTooltipMove,
  onTooltipLeave,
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
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onMouseDown={stopChartEvent}
      onClick={stopChartEvent}
      onMouseEnter={(event) => {
        setHovered(true);
        onTooltipEnter?.(event);
      }}
      onMouseMove={(event) => {
        onTooltipMove?.(event);
      }}
      onMouseLeave={() => {
        setHovered(false);
        onTooltipLeave?.();
      }}
      style={{
        position: 'static',
        display: 'inline-flex',
        transform: 'none',
        fontWeight: 600,
        fontFamily: CONTROL_FONT_FAMILY,
        fontSize: '11px',
        letterSpacing: '0.02em',
        color: accent,
        padding: '0 2px',
        height: '16px',
        lineHeight: '14px',
        boxSizing: 'border-box',
        minWidth: 'auto',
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
  const replayCandles = useReplayStore((s) => (tradingEnabled ? s.candles : EMPTY_CANDLES));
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
  const effectiveSymbol = symbol ?? replaySymbol ?? '';

  const globalChartProperties = useChartSettingsStore((s) => s.globalProperties);
  const symbolChartProperties = useChartSettingsStore((s) => s.symbolProperties);
  const chartProperties = useMemo(
    () => getChartPropertiesForSymbol(
      { globalProperties: globalChartProperties, symbolProperties: symbolChartProperties },
      effectiveSymbol,
    ),
    [effectiveSymbol, globalChartProperties, symbolChartProperties],
  );
  const showTradeHistoryLine = chartProperties.showTradeHistory !== false;
  const showTradeHistoryArrows = chartProperties.showTradeHistoryArrows !== false;
  const tradeHistoryLineOpacity = clampChartOpacityPercent(
    chartProperties.tradeHistoryLineOpacity,
    defaultChartProperties.tradeHistoryLineOpacity,
  ) / 100;
  const chartCandleUpColor = chartProperties.colors?.bullCandle || chartProperties.colors?.barUp || '';
  const chartCandleDownColor = chartProperties.colors?.bearCandle || chartProperties.colors?.barDown || '';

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
  const [openPopoverKey, setOpenPopoverKey] = useState<string | null>(null);
  const [hoveredBarKey, setHoveredBarKey] = useState<string | null>(null);
  const [activeBarTooltip, setActiveBarTooltip] = useState<ActiveBarTooltipState | null>(null);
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

  // Dismiss any open cluster inspect popover on Escape or outside pointerdown.
  useEffect(() => {
    if (!openPopoverKey) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('.rtx-trade-cluster-popover') || target?.closest?.('.rtx-trade-controls--cluster')) {
        return;
      }
      setOpenPopoverKey(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenPopoverKey(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [openPopoverKey]);

  // Re-project overlay lines on chart timeScale pan/zoom, Y-scale drag/wheel/dblclick, touch, and container resize.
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
      container.addEventListener('dblclick', handleScaleInteraction, { passive: true });
      container.addEventListener('touchmove', handleScaleInteraction, { passive: true });
      container.addEventListener('touchend', handleScaleInteraction, { passive: true });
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
        container.removeEventListener('dblclick', handleScaleInteraction);
        container.removeEventListener('touchmove', handleScaleInteraction);
        container.removeEventListener('touchend', handleScaleInteraction);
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
      let firstError: string | null = null;
      for (const target of activeDrag.targets) {
        const nextSl = activeDrag.kind === 'sl' ? activeDrag.currentPrice : target.otherSl;
        const nextTp = activeDrag.kind === 'tp' ? activeDrag.currentPrice : target.otherTp;
        const result: unknown = simModifyPosition({
          positionId: target.positionId,
          sl: nextSl,
          tp: nextTp,
        });
        const err = extractActionError(result);
        if (err && !firstError) {
          firstError = err;
        }
      }
      if (firstError) {
        showTransientError(tr(firstError));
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

    type ProjectedPosition = {
      position: SimulatedPosition;
      entryY: number | null;
      slPrice: number | null;
      slY: number | null;
      isDraggingSl: boolean;
      tpPrice: number | null;
      tpY: number | null;
      isDraggingTp: boolean;
    };
    type ProjectedPending = {
      order: SimulatedPendingOrder;
      entryY: number | null;
      slY: number | null;
      tpY: number | null;
    };
    type ClosedSingletonGroup = {
      id: string;
      side: 'BUY' | 'SELL';
      openX: number | null;
      openY: number | null;
      closeX: number | null;
      closeY: number | null;
      profitable: boolean;
      openTooltip: string;
      closeTooltip: string;
    };
    type ClosedClusterEdge = {
      key: string;
      side: 'BUY' | 'SELL';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      profitable: boolean;
      count: number;
    };
    type ClosedClusterMarker = {
      key: string;
      side: 'BUY' | 'SELL';
      x: number;
      y: number;
      count: number;
      profitable: boolean;
      tooltip: string;
    };

    if (!isActive || !hasVisuals) {
      return {
        entryClusters: [] as TradePriceCluster<ProjectedPosition>[],
        slClusters: [] as TradePriceCluster<ProjectedPosition>[],
        tpClusters: [] as TradePriceCluster<ProjectedPosition>[],
        pendingClusters: [] as TradePriceCluster<ProjectedPending>[],
        pendingRefSlClusters: [] as TradePriceCluster<ProjectedPending>[],
        pendingRefTpClusters: [] as TradePriceCluster<ProjectedPending>[],
        barOffsetYByKey: new Map<string, number>(),
        entryMarkers: [] as Array<{
          id: string;
          side: 'BUY' | 'SELL';
          x: number;
          y: number;
          count: number;
          tooltip: string;
        }>,
        closedSingletonGroups: [] as ClosedSingletonGroup[],
        closedClusterEdges: [] as ClosedClusterEdge[],
        closedClusterOpenMarkers: [] as ClosedClusterMarker[],
        closedClusterCloseMarkers: [] as ClosedClusterMarker[],
        historyHoverMarkers: [] as HistoryHoverMarkerData[],
        priceScaleWidth: 0,
        plotWidth: 0,
        plotHeight: 0,
      };
    }

    const priceScaleWidth = getRightPriceScaleWidth(series);
    const timeScaleHeight = getTimeScaleHeight(chart);
    const plotWidth = containerWidth > 0 ? Math.max(0, containerWidth - priceScaleWidth) : 0;
    const plotHeight = containerHeight > 0 ? Math.max(0, containerHeight - timeScaleHeight) : 0;

    const dragTargetIds = effectiveDragState && (!effectiveDragState.isCreating || effectiveDragState.hasMoved)
      ? new Set(effectiveDragState.targets.map((target) => target.positionId))
      : null;

    const projectedPositions: ProjectedPosition[] = simPositions.map((pos) => {
      const isDragged = dragTargetIds !== null && dragTargetIds.has(pos.id);
      const slDrag = isDragged && effectiveDragState?.kind === 'sl'
        ? effectiveDragState.currentPrice
        : null;
      const tpDrag = isDragged && effectiveDragState?.kind === 'tp'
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

    const projectedPending: ProjectedPending[] = simPendingOrders.map((order) => ({
      order,
      entryY: toY(order.price, plotHeight),
      slY: toY(order.sl, plotHeight),
      tpY: toY(order.tp, plotHeight),
    }));

    // Cluster by side and lot size independently so BUY vs SELL or different lot sizes never merge onto one line.
    const entryClusters = clusterTradeItemsByScreenY(
      projectedPositions
        .filter((item) => item.entryY !== null)
        .map((item) => ({
          key: item.position.id,
          groupKey: `position:${item.position.side}:${formatTradeLotGroupKey(item.position.volume)}`,
          price: item.position.openPrice,
          y: item.entryY,
          item,
        })),
    ).clusters;

    const slClusters = clusterTradeItemsByScreenY(
      projectedPositions
        .filter((item) => item.slY !== null && item.slPrice !== null)
        .map((item) => ({
          key: item.position.id,
          groupKey: `sl:${item.position.side}:${formatTradeLotGroupKey(item.position.volume)}`,
          price: item.slPrice!,
          y: item.slY,
          item,
        })),
    ).clusters;

    const tpClusters = clusterTradeItemsByScreenY(
      projectedPositions
        .filter((item) => item.tpY !== null && item.tpPrice !== null)
        .map((item) => ({
          key: item.position.id,
          groupKey: `tp:${item.position.side}:${formatTradeLotGroupKey(item.position.volume)}`,
          price: item.tpPrice!,
          y: item.tpY,
          item,
        })),
    ).clusters;

    const pendingClusters = clusterTradeItemsByScreenY(
      projectedPending
        .filter((item) => item.entryY !== null)
        .map((item) => ({
          key: item.order.id,
          groupKey: `pending:${item.order.side}:${formatTradeLotGroupKey(item.order.volume)}`,
          price: item.order.price,
          y: item.entryY,
          item,
        })),
    ).clusters;

    const pendingRefSlClusters = clusterTradeItemsByScreenY(
      projectedPending
        .filter((item) => item.slY !== null && item.order.sl !== null)
        .map((item) => ({
          key: item.order.id,
          groupKey: `pending-sl:${item.order.side}:${formatTradeLotGroupKey(item.order.volume)}`,
          price: item.order.sl!,
          y: item.slY,
          item,
        })),
    ).clusters;

    const pendingRefTpClusters = clusterTradeItemsByScreenY(
      projectedPending
        .filter((item) => item.tpY !== null && item.order.tp !== null)
        .map((item) => ({
          key: item.order.id,
          groupKey: `pending-tp:${item.order.side}:${formatTradeLotGroupKey(item.order.volume)}`,
          price: item.order.tp!,
          y: item.tpY,
          item,
        })),
    ).clusters;

    // Separate colliding bars (e.g. BUY vs SELL or different lot sizes near the same price)
    // flush above/below their lines while keeping horizontal lines & axis badges exact.
    const barLayoutInputs: Array<{
      key: string;
      anchorY: number;
      left: number;
      top: number;
      width: number;
      height: number;
      offsetY: number;
    }> = [];
    const registerBarForLayout = (key: string, anchorY: number | null) => {
      if (anchorY === null) return;
      const y = Math.round(anchorY);
      barLayoutInputs.push({
        key,
        anchorY: y,
        left: LEFT_BADGE_INSET_PX,
        top: y - 10,
        width: 220,
        height: 20,
        offsetY: 0,
      });
    };
    for (const cluster of entryClusters) registerBarForLayout(`entry:${cluster.clusterKey}`, cluster.anchorY);
    for (const cluster of slClusters) registerBarForLayout(`sl:${cluster.clusterKey}`, cluster.anchorY);
    for (const cluster of tpClusters) registerBarForLayout(`tp:${cluster.clusterKey}`, cluster.anchorY);
    for (const cluster of pendingClusters) registerBarForLayout(`pending:${cluster.clusterKey}`, cluster.anchorY);

    const separatedBars = separateCollidingTradeControlPlacements(barLayoutInputs, plotHeight, 2);
    const barOffsetYByKey = new Map<string, number>();
    for (const placement of separatedBars) {
      barOffsetYByKey.set(placement.key, Math.round(placement.offsetY));
    }

    // Map visible replay candles by timestamp as fallback range when an execution price is missing.
    const tfSeconds = TIMEFRAME_SECONDS[effectiveTimeframe] ?? 60;
    const candleRangeByTime = new Map<number, { low: number; high: number }>();
    const recordCandleRange = (key: number, low: number, high: number) => {
      const existing = candleRangeByTime.get(key);
      if (existing) {
        if (low < existing.low) existing.low = low;
        if (high > existing.high) existing.high = high;
      } else {
        candleRangeByTime.set(key, { low, high });
      }
    };
    for (let i = 0; i < replayCandles.length; i += 1) {
      const candle = replayCandles[i];
      if (
        !candle
        || !Number.isFinite(candle.time)
        || !Number.isFinite(candle.low)
        || !Number.isFinite(candle.high)
        || !(candle.low > 0)
        || candle.high < candle.low
      ) {
        continue;
      }
      recordCandleRange(candle.time, candle.low, candle.high);
      const aligned = alignTimeframeBoundarySeconds(candle.time, effectiveTimeframe, tfSeconds, 0);
      if (aligned !== candle.time) {
        recordCandleRange(aligned, candle.low, candle.high);
      }
    }
    const resolveMarkerAnchorPrice = (
      executionSide: 'BUY' | 'SELL',
      rawPrice: number,
      timeSec: number,
    ): number => {
      if (candleRangeByTime.size === 0 || !Number.isFinite(rawPrice) || !Number.isFinite(timeSec) || timeSec <= 0) {
        return rawPrice;
      }
      const aligned = alignTimeframeBoundarySeconds(timeSec, effectiveTimeframe, tfSeconds, 0);
      const range = candleRangeByTime.get(aligned) ?? candleRangeByTime.get(timeSec);
      return getTradeHistoryMarkerPrice(executionSide, rawPrice, range);
    };

    // 2D screen-space clustering for active entry arrows (no `xN` pill on candles).
    const activeEntryPointInputs: Array<{
      key: string;
      groupKey: string;
      time: number;
      price: number;
      x: number | null;
      y: number | null;
      item: SimulatedPosition;
    }> = [];
    if (showTradeHistoryArrows) {
      for (const pos of simPositions) {
        const x = toX(pos.openTimeSec, plotWidth);
        const anchoredPrice = resolveMarkerAnchorPrice(pos.side, pos.openPrice, pos.openTimeSec);
        const y = toY(anchoredPrice, plotHeight);
        if (x !== null && y !== null) {
          activeEntryPointInputs.push({
            key: pos.id,
            groupKey: `active:${pos.side}`,
            time: pos.openTimeSec,
            price: pos.openPrice,
            x,
            y,
            item: pos,
          });
        }
      }
    }
    const entryMarkerClusters = clusterTradePointsByScreen2D(activeEntryPointInputs).clusters;
    const entryMarkers = entryMarkerClusters.map((cluster) => {
      const first = cluster.items[0];
      if (cluster.items.length === 1) {
        return {
          id: `open-${first.id}`,
          side: first.side,
          x: cluster.anchorX!,
          y: cluster.anchorY!,
          count: 1,
          tooltip: `${first.side} ${formatVolumeLots(first.volume)} @ ${formatPriceFixed(first.openPrice, first.digits)}`,
        };
      }
      const totalVol = cluster.items.reduce((sum, p) => sum + (Number.isFinite(p.volume) ? p.volume : 0), 0);
      const minLabel = formatPriceFixed(cluster.minPrice, first.digits);
      const maxLabel = formatPriceFixed(cluster.maxPrice, first.digits);
      const rangeLabel = minLabel === maxLabel ? maxLabel : `${minLabel} – ${maxLabel}`;
      return {
        id: `cluster-${cluster.clusterKey}`,
        side: first.side,
        x: cluster.anchorX!,
        y: cluster.anchorY!,
        count: cluster.items.length,
        tooltip: `${first.side} ${formatVolumeLots(totalVol)} (x${cluster.items.length}) @ ${rangeLabel}`,
      };
    });

    // 2D screen-space clustering for closed trade open/close arrows & deduplicated open->close lines.
    const visibleClosed: Array<{
      trade: SimulatedClosedTrade;
      openX: number | null;
      openY: number | null;
      closeX: number | null;
      closeY: number | null;
    }> = [];
    if (showTradeHistoryLine || showTradeHistoryArrows) {
      for (const trade of simClosedTrades) {
        const openX = toX(trade.openTimeSec, plotWidth);
        const openAnchorPrice = showTradeHistoryArrows
          ? resolveMarkerAnchorPrice(trade.side, trade.openPrice, trade.openTimeSec)
          : trade.openPrice;
        const openY = toY(openAnchorPrice, plotHeight);
        const closeX = toX(trade.closeTimeSec, plotWidth);
        const exitSide = getTradeHistoryExecutionSide(trade.side, 'CLOSE');
        const closeAnchorPrice = showTradeHistoryArrows
          ? resolveMarkerAnchorPrice(exitSide, trade.closePrice, trade.closeTimeSec)
          : trade.closePrice;
        const closeY = toY(closeAnchorPrice, plotHeight);
        if (openX === null && closeX === null) continue;
        visibleClosed.push({ trade, openX, openY, closeX, closeY });
      }
    }

    const formatCloseReason = (trade: SimulatedClosedTrade) => (
      trade.closeReason === 'tp'
        ? 'TP'
        : trade.closeReason === 'sl'
          ? 'SL'
          : trade.closeReason === 'session_end'
            ? 'End'
            : 'Close'
    );
    const formatTimeRange = (minSec: number, maxSec: number): string => {
      const minLabel = formatTradeHistoryGmtTime(minSec, { includeSeconds: true });
      const maxLabel = formatTradeHistoryGmtTime(maxSec, { includeSeconds: true });
      if (!minLabel && !maxLabel) return '';
      if (minLabel === maxLabel || !minLabel || !maxLabel) return maxLabel || minLabel;
      return `${minLabel} – ${maxLabel}`;
    };

    const closedSingletonGroups: ClosedSingletonGroup[] = [];
    const closedClusterEdges: ClosedClusterEdge[] = [];
    const closedClusterOpenMarkers: ClosedClusterMarker[] = [];
    const closedClusterCloseMarkers: ClosedClusterMarker[] = [];
    const historyHoverMarkers: HistoryHoverMarkerData[] = [];

    if (showTradeHistoryArrows) {
      const closedOpenResult = clusterTradePointsByScreen2D(
        visibleClosed
          .filter((entry) => entry.openX !== null && entry.openY !== null)
          .map((entry) => ({
            key: entry.trade.id,
            groupKey: `open:${entry.trade.side}`,
            time: entry.trade.openTimeSec,
            price: entry.trade.openPrice,
            x: entry.openX,
            y: entry.openY,
            item: entry.trade,
          })),
      );
      const closedCloseResult = clusterTradePointsByScreen2D(
        visibleClosed
          .filter((entry) => entry.closeX !== null && entry.closeY !== null)
          .map((entry) => ({
            key: entry.trade.id,
            groupKey: `close:${entry.trade.side}`,
            time: entry.trade.closeTimeSec,
            price: entry.trade.closePrice,
            x: entry.closeX,
            y: entry.closeY,
            item: entry.trade,
          })),
      );

      for (const cluster of closedOpenResult.clusters) {
        if (cluster.anchorX === null || cluster.anchorY === null) continue;
        const first = cluster.items[0];
        const totalVol = cluster.items.reduce((sum, t) => sum + (Number.isFinite(t.volume) ? t.volume : 0), 0);
        const minLabel = formatPriceFixed(cluster.minPrice, first.digits);
        const maxLabel = formatPriceFixed(cluster.maxPrice, first.digits);
        historyHoverMarkers.push({
          key: `open:${cluster.clusterKey}`,
          positionSide: first.side,
          executionSide: first.side,
          lifecycle: 'open',
          x: cluster.anchorX,
          y: cluster.anchorY,
          count: cluster.items.length,
          totalVolume: totalVol,
          priceText: minLabel === maxLabel ? maxLabel : `${minLabel} – ${maxLabel}`,
          timeText: formatTimeRange(cluster.minTime, cluster.maxTime),
          totalProfit: null,
        });
      }

      for (const cluster of closedCloseResult.clusters) {
        if (cluster.anchorX === null || cluster.anchorY === null) continue;
        const first = cluster.items[0];
        const exitSide = getTradeHistoryExecutionSide(first.side, 'CLOSE');
        const totalVol = cluster.items.reduce((sum, t) => sum + (Number.isFinite(t.volume) ? t.volume : 0), 0);
        const netPnL = cluster.items.reduce((sum, t) => sum + (Number.isFinite(t.realizedPnL) ? t.realizedPnL : 0), 0);
        const minLabel = formatPriceFixed(cluster.minPrice, first.digits);
        const maxLabel = formatPriceFixed(cluster.maxPrice, first.digits);
        historyHoverMarkers.push({
          key: `close:${cluster.clusterKey}`,
          positionSide: first.side,
          executionSide: exitSide,
          lifecycle: 'close',
          x: cluster.anchorX,
          y: cluster.anchorY,
          count: cluster.items.length,
          totalVolume: totalVol,
          priceText: minLabel === maxLabel ? maxLabel : `${minLabel} – ${maxLabel}`,
          timeText: formatTimeRange(cluster.minTime, cluster.maxTime),
          totalProfit: netPnL,
        });
      }

      const groupedClosedEdges = new Map<string, {
        openCluster: TradePoint2DCluster<SimulatedClosedTrade>;
        closeCluster: TradePoint2DCluster<SimulatedClosedTrade>;
        trades: SimulatedClosedTrade[];
        netPnL: number;
      }>();
      for (const { trade } of visibleClosed) {
        const openCluster = closedOpenResult.clusterByKey.get(trade.id);
        const closeCluster = closedCloseResult.clusterByKey.get(trade.id);
        if (!openCluster || !closeCluster) continue;
        const edgeKey = `${openCluster.clusterId}|${closeCluster.clusterId}|${trade.side}`;
        const existing = groupedClosedEdges.get(edgeKey);
        const pnl = Number.isFinite(trade.realizedPnL) ? trade.realizedPnL : 0;
        if (existing) {
          existing.trades.push(trade);
          existing.netPnL += pnl;
        } else {
          groupedClosedEdges.set(edgeKey, {
            openCluster,
            closeCluster,
            trades: [trade],
            netPnL: pnl,
          });
        }
      }

      const consumedOpenClusterIds = new Set<string>();
      const consumedCloseClusterIds = new Set<string>();

      for (const [edgeKey, edge] of groupedClosedEdges) {
        const isPureSingleton = edge.trades.length === 1
          && edge.openCluster.items.length === 1
          && edge.closeCluster.items.length === 1;
        if (isPureSingleton) {
          const trade = edge.trades[0];
          consumedOpenClusterIds.add(edge.openCluster.clusterId);
          consumedCloseClusterIds.add(edge.closeCluster.clusterId);
          closedSingletonGroups.push({
            id: trade.id,
            side: trade.side,
            openX: edge.openCluster.anchorX,
            openY: edge.openCluster.anchorY,
            closeX: edge.closeCluster.anchorX,
            closeY: edge.closeCluster.anchorY,
            profitable: trade.realizedPnL >= 0,
            openTooltip: `${trade.side} ${formatVolumeLots(trade.volume)} @ ${formatPriceFixed(trade.openPrice, trade.digits)}`,
            closeTooltip: `${formatCloseReason(trade)} @ ${formatPriceFixed(trade.closePrice, trade.digits)} (${formatEntryPnLText(trade.realizedPnL)} ${currency})`,
          });
        } else if (
          showTradeHistoryLine
          && edge.openCluster.anchorX !== null
          && edge.openCluster.anchorY !== null
          && edge.closeCluster.anchorX !== null
          && edge.closeCluster.anchorY !== null
        ) {
          closedClusterEdges.push({
            key: edgeKey,
            side: edge.trades[0].side,
            x1: edge.openCluster.anchorX,
            y1: edge.openCluster.anchorY,
            x2: edge.closeCluster.anchorX,
            y2: edge.closeCluster.anchorY,
            profitable: edge.netPnL >= 0,
            count: edge.trades.length,
          });
        }
      }

      // Preserve singleton testId groups for trades where only open or only close is in the viewport.
      for (const { trade } of visibleClosed) {
        const openCluster = closedOpenResult.clusterByKey.get(trade.id);
        const closeCluster = closedCloseResult.clusterByKey.get(trade.id);
        if (openCluster && !closeCluster && openCluster.items.length === 1 && !consumedOpenClusterIds.has(openCluster.clusterId)) {
          consumedOpenClusterIds.add(openCluster.clusterId);
          closedSingletonGroups.push({
            id: trade.id,
            side: trade.side,
            openX: openCluster.anchorX,
            openY: openCluster.anchorY,
            closeX: null,
            closeY: null,
            profitable: trade.realizedPnL >= 0,
            openTooltip: `${trade.side} ${formatVolumeLots(trade.volume)} @ ${formatPriceFixed(trade.openPrice, trade.digits)}`,
            closeTooltip: `${formatCloseReason(trade)} @ ${formatPriceFixed(trade.closePrice, trade.digits)} (${formatEntryPnLText(trade.realizedPnL)} ${currency})`,
          });
        } else if (!openCluster && closeCluster && closeCluster.items.length === 1 && !consumedCloseClusterIds.has(closeCluster.clusterId)) {
          consumedCloseClusterIds.add(closeCluster.clusterId);
          closedSingletonGroups.push({
            id: trade.id,
            side: trade.side,
            openX: null,
            openY: null,
            closeX: closeCluster.anchorX,
            closeY: closeCluster.anchorY,
            profitable: trade.realizedPnL >= 0,
            openTooltip: `${trade.side} ${formatVolumeLots(trade.volume)} @ ${formatPriceFixed(trade.openPrice, trade.digits)}`,
            closeTooltip: `${formatCloseReason(trade)} @ ${formatPriceFixed(trade.closePrice, trade.digits)} (${formatEntryPnLText(trade.realizedPnL)} ${currency})`,
          });
        }
      }

      for (const cluster of closedOpenResult.clusters) {
        if (consumedOpenClusterIds.has(cluster.clusterId)) continue;
        if (cluster.anchorX === null || cluster.anchorY === null) continue;
        const first = cluster.items[0];
        const totalVol = cluster.items.reduce((sum, t) => sum + (Number.isFinite(t.volume) ? t.volume : 0), 0);
        const minLabel = formatPriceFixed(cluster.minPrice, first.digits);
        const maxLabel = formatPriceFixed(cluster.maxPrice, first.digits);
        const rangeLabel = minLabel === maxLabel ? maxLabel : `${minLabel} – ${maxLabel}`;
        const tooltip = cluster.items.length === 1
          ? `${first.side} ${formatVolumeLots(first.volume)} @ ${maxLabel}`
          : `${first.side} ${formatVolumeLots(totalVol)} (x${cluster.items.length}) @ ${rangeLabel}`;
        closedClusterOpenMarkers.push({
          key: cluster.clusterKey,
          side: first.side,
          x: cluster.anchorX,
          y: cluster.anchorY,
          count: cluster.items.length,
          profitable: true,
          tooltip,
        });
      }

      for (const cluster of closedCloseResult.clusters) {
        if (consumedCloseClusterIds.has(cluster.clusterId)) continue;
        if (cluster.anchorX === null || cluster.anchorY === null) continue;
        const first = cluster.items[0];
        const netPnL = cluster.items.reduce((sum, t) => sum + (Number.isFinite(t.realizedPnL) ? t.realizedPnL : 0), 0);
        const minLabel = formatPriceFixed(cluster.minPrice, first.digits);
        const maxLabel = formatPriceFixed(cluster.maxPrice, first.digits);
        const rangeLabel = minLabel === maxLabel ? maxLabel : `${minLabel} – ${maxLabel}`;
        const tooltip = cluster.items.length === 1
          ? `${formatCloseReason(first)} @ ${maxLabel} (${formatEntryPnLText(first.realizedPnL)} ${currency})`
          : `${first.side} Close (x${cluster.items.length}) @ ${rangeLabel} (${formatEntryPnLText(netPnL)} ${currency})`;
        closedClusterCloseMarkers.push({
          key: cluster.clusterKey,
          side: first.side,
          x: cluster.anchorX,
          y: cluster.anchorY,
          count: cluster.items.length,
          profitable: netPnL >= 0,
          tooltip,
        });
      }
    } else if (showTradeHistoryLine) {
      // Line-only mode (arrows off, entry/close lines on): cluster overlapping segments in 4D screen space.
      const segmentResult = clusterClosedTradeSegmentsByScreen2D(
        visibleClosed
          .filter((entry) => entry.openX !== null && entry.openY !== null && entry.closeX !== null && entry.closeY !== null)
          .map((entry) => ({
            key: entry.trade.id,
            groupKey: entry.trade.side,
            entryTime: entry.trade.openTimeSec,
            entryPrice: entry.trade.openPrice,
            exitTime: entry.trade.closeTimeSec,
            exitPrice: entry.trade.closePrice,
            openX: entry.openX,
            openY: entry.openY,
            closeX: entry.closeX,
            closeY: entry.closeY,
            item: entry,
          })),
      );
      for (const segCluster of segmentResult.clusters) {
        const anchor = segCluster.items[0];
        const netPnL = segCluster.items.reduce(
          (sum, entry) => sum + (Number.isFinite(entry.trade.realizedPnL) ? entry.trade.realizedPnL : 0),
          0,
        );
        if (anchor.openX === null || anchor.openY === null || anchor.closeX === null || anchor.closeY === null) continue;
        closedClusterEdges.push({
          key: segCluster.clusterKey,
          side: anchor.trade.side,
          x1: anchor.openX,
          y1: anchor.openY,
          x2: anchor.closeX,
          y2: anchor.closeY,
          profitable: netPnL >= 0,
          count: segCluster.items.length,
        });
      }
    }

    return {
      entryClusters,
      slClusters,
      tpClusters,
      pendingClusters,
      pendingRefSlClusters,
      pendingRefTpClusters,
      barOffsetYByKey,
      entryMarkers,
      closedSingletonGroups,
      closedClusterEdges,
      closedClusterOpenMarkers,
      closedClusterCloseMarkers,
      historyHoverMarkers,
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
    effectiveTimeframe,
    hasVisuals,
    isActive,
    projectionTick,
    replayCandles,
    series,
    showTradeHistoryArrows,
    showTradeHistoryLine,
    simClosedTrades,
    simPendingOrders,
    simPositions,
    simRevision,
    toX,
    toY,
  ]);

  const showBarTooltip = useCallback((
    barKey: string,
    slot: string,
    flipBelow: boolean,
    event?: React.MouseEvent<HTMLElement> | React.FocusEvent<HTMLElement>,
  ) => {
    if (openPopoverKey === barKey) return;
    if (event && 'buttons' in event && event.buttons !== 0) return;
    let anchorCenterX: number | null = null;
    if (event?.currentTarget) {
      const targetEl = event.currentTarget;
      const barEl = targetEl.closest('.rtx-trade-controls--entry, .rtx-trade-controls--level') as HTMLElement | null;
      const targetRect = targetEl.getBoundingClientRect();
      const barRect = barEl?.getBoundingClientRect();
      if (barRect && targetRect.width > 0) {
        anchorCenterX = Math.round((targetRect.left + targetRect.width / 2) - barRect.left);
      }
    }
    setActiveBarTooltip((prev) => (
      prev
      && prev.barKey === barKey
      && prev.slot === slot
      && prev.flipBelow === flipBelow
      && prev.anchorCenterX === anchorCenterX
        ? prev
        : { barKey, slot, anchorCenterX, flipBelow }
    ));
  }, [openPopoverKey]);

  const clearBarTooltip = useCallback((barKey?: string) => {
    setActiveBarTooltip((prev) => {
      if (!prev) return null;
      if (barKey && prev.barKey !== barKey) return prev;
      return null;
    });
  }, []);

  if (!isActive || !hasVisuals) return null;

  const startLevelDrag = (
    event: React.PointerEvent,
    targets: DragTargetPosition[],
    kind: 'sl' | 'tp',
    digits: number,
    initialPrice: number,
    isCreating: boolean,
  ) => {
    event.stopPropagation();
    event.preventDefault();
    setActiveBarTooltip(null);
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    if (targets.length === 0) return;
    const nextDrag: ActiveDragState = {
      anchorPositionId: targets[0].positionId,
      targets,
      kind,
      digits,
      currentPrice: initialPrice,
      startClientY: event.clientY,
      isCreating,
      hasMoved: !isCreating,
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

  const handleClearLevels = (
    event: React.MouseEvent,
    targets: DragTargetPosition[],
    kind: 'sl' | 'tp',
  ) => {
    event.stopPropagation();
    if (!tradingAllowed) {
      showTransientError(pausedTooltip);
      return;
    }
    let firstError: string | null = null;
    for (const target of targets) {
      const result: unknown = simModifyPosition({
        positionId: target.positionId,
        sl: kind === 'sl' ? null : target.otherSl,
        tp: kind === 'tp' ? null : target.otherTp,
      });
      const err = extractActionError(result);
      if (err && !firstError) {
        firstError = err;
      }
    }
    if (firstError) {
      showTransientError(tr(firstError));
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
  const popoverBg = isLightSurface ? '#ffffff' : '#111622';
  const popoverHeaderBg = isLightSurface ? '#f8fafc' : '#161c2a';
  const popoverBorder = isLightSurface ? 'rgba(15, 23, 42, 0.14)' : 'rgba(148, 163, 184, 0.24)';
  const popoverDivider = isLightSurface ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.14)';
  const popoverPrimaryText = isLightSurface ? '#0f172a' : '#f8fafc';
  const popoverSecondaryText = isLightSurface ? '#475569' : '#94a3b8';
  const popoverShadow = isLightSurface
    ? '0 12px 28px -4px rgba(15, 23, 42, 0.15), 0 4px 10px -2px rgba(15, 23, 42, 0.08)'
    : '0 12px 28px -4px rgba(0, 0, 0, 0.72), 0 4px 10px -2px rgba(0, 0, 0, 0.45)';

  const hasSvgMarkers = (
    projected.entryMarkers.length > 0
    || projected.closedSingletonGroups.length > 0
    || projected.closedClusterEdges.length > 0
    || projected.closedClusterOpenMarkers.length > 0
    || projected.closedClusterCloseMarkers.length > 0
  );

  const resolveClosedLineColor = (profitable: boolean, side: 'BUY' | 'SELL'): string => {
    const surfaceBg = chartBackground ?? (isLightSurface ? '#ffffff' : '#000000');
    const upColor = chartCandleUpColor
      || (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit);
    const downColor = chartCandleDownColor
      || (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss);
    const primary = profitable ? upColor : downColor;
    if (!isHollowOrSurfaceColor(primary, surfaceBg)) return primary;
    const secondary = profitable ? downColor : upColor;
    if (!isHollowOrSurfaceColor(secondary, surfaceBg)) return secondary;
    return getEntryLineColor(side, 'position');
  };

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
      {/* Live-chart MT5-style Buy/Sell Execution Arrows & Thin Tip-to-Tip Dotted Connector Lines */}
      {hasSvgMarkers && (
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
          {/* Singleton closed trades: thin dotted tip-to-tip connector line + MT5 open & close arrows */}
          {projected.closedSingletonGroups.map((link) => {
            const lineColor = resolveClosedLineColor(link.profitable, link.side);
            const exitExecutionSide = getTradeHistoryExecutionSide(link.side, 'CLOSE');
            return (
              <g key={`closed-marker-${link.id}`} data-testid={`replay-closed-marker-${link.id}`}>
                {showTradeHistoryLine && link.openX !== null && link.openY !== null && link.closeX !== null && link.closeY !== null && (
                  <line
                    className="rtx-trade-history-line"
                    x1={link.openX}
                    y1={link.openY}
                    x2={link.closeX}
                    y2={link.closeY}
                    stroke={lineColor}
                    strokeWidth="0.85"
                    strokeDasharray="3 2"
                    opacity={tradeHistoryLineOpacity}
                  />
                )}
                {showTradeHistoryArrows && link.openX !== null && link.openY !== null && (
                  <g className="rtx-trade-marker rtx-trade-marker--history rtx-trade-marker--open">
                    <ExecutionArrowPath side={link.side} x={link.openX} y={link.openY} title={link.openTooltip} />
                  </g>
                )}
                {showTradeHistoryArrows && link.closeX !== null && link.closeY !== null && (
                  <g className="rtx-trade-marker rtx-trade-marker--history rtx-trade-marker--close">
                    <ExecutionArrowPath side={exitExecutionSide} x={link.closeX} y={link.closeY} title={link.closeTooltip} />
                  </g>
                )}
              </g>
            );
          })}

          {/* Clustered closed trades: deduplicated thin dotted open->close connector lines */}
          {showTradeHistoryLine && projected.closedClusterEdges.map((edge) => {
            const lineColor = resolveClosedLineColor(edge.profitable, edge.side);
            return (
              <line
                key={`closed-edge-${edge.key}`}
                data-testid={`replay-closed-edge-${edge.key}`}
                data-cluster-count={String(edge.count)}
                className="rtx-trade-history-line"
                x1={edge.x1}
                y1={edge.y1}
                x2={edge.x2}
                y2={edge.y2}
                stroke={lineColor}
                strokeWidth="0.85"
                strokeDasharray="3 2"
                opacity={tradeHistoryLineOpacity}
              />
            );
          })}

          {/* Clustered closed trades: MT5 open arrows (clean arrow only, no xN pill on candles) */}
          {showTradeHistoryArrows && projected.closedClusterOpenMarkers.map((marker) => (
            <g
              key={`closed-open-${marker.key}`}
              data-testid={`replay-closed-open-${marker.key}`}
              data-cluster-count={String(marker.count)}
              className={marker.count > 1
                ? 'rtx-trade-marker rtx-trade-marker--history rtx-trade-marker--open rtx-trade-marker--cluster'
                : 'rtx-trade-marker rtx-trade-marker--history rtx-trade-marker--open'}
            >
              <ExecutionArrowPath side={marker.side} x={marker.x} y={marker.y} title={marker.tooltip} />
            </g>
          ))}

          {/* Clustered closed trades: MT5 close arrows (opposite execution side, no diamonds or xN pills) */}
          {showTradeHistoryArrows && projected.closedClusterCloseMarkers.map((marker) => {
            const exitExecutionSide = getTradeHistoryExecutionSide(marker.side, 'CLOSE');
            return (
              <g
                key={`closed-close-${marker.key}`}
                data-testid={`replay-closed-close-${marker.key}`}
                data-cluster-count={String(marker.count)}
                className={marker.count > 1
                  ? 'rtx-trade-marker rtx-trade-marker--history rtx-trade-marker--close rtx-trade-marker--cluster'
                  : 'rtx-trade-marker rtx-trade-marker--history rtx-trade-marker--close'}
              >
                <ExecutionArrowPath side={exitExecutionSide} x={marker.x} y={marker.y} title={marker.tooltip} />
              </g>
            );
          })}

          {/* Open positions: crisp MT5 Buy (blue up arrow) / Sell (red down arrow) entry markers */}
          {showTradeHistoryArrows && projected.entryMarkers.map((marker) => (
            <g
              key={marker.id}
              data-testid={`replay-entry-marker-${marker.id}`}
              data-cluster-count={marker.count > 1 ? String(marker.count) : undefined}
              className={marker.count > 1
                ? 'rtx-trade-marker rtx-trade-marker--active rtx-trade-marker--cluster'
                : 'rtx-trade-marker rtx-trade-marker--active'}
            >
              <ExecutionArrowPath side={marker.side} x={marker.x} y={marker.y} title={marker.tooltip} />
            </g>
          ))}
        </svg>
      )}

      {/* Styled hover/focus tooltip targets for closed-trade open & close arrows matching live chart */}
      {showTradeHistoryArrows && projected.historyHoverMarkers.length > 0 && (
        <div
          className="absolute top-0 left-0"
          style={{
            width: projected.plotWidth > 0 ? `${projected.plotWidth}px` : `calc(100% - ${projected.priceScaleWidth}px)`,
            height: projected.plotHeight > 0 ? `${projected.plotHeight}px` : '100%',
            pointerEvents: 'none',
            overflow: 'hidden',
            zIndex: 20,
          }}
        >
          {projected.historyHoverMarkers.map((marker) => (
            <HistoryMarkerHoverTarget
              key={marker.key}
              marker={marker}
              isLightSurface={isLightSurface}
              plotWidth={projected.plotWidth}
              plotHeight={projected.plotHeight}
              tr={tr}
            />
          ))}
        </div>
      )}

      {/* Open Simulated Position Entry Lines & Clustered Control Bars (BUY & SELL always separate) */}
      {projected.entryClusters.map((cluster) => {
        const count = cluster.items.length;
        const isCluster = count > 1;
        const anchorItem = cluster.items[0];
        const anchorPosition = anchorItem.position;
        const entryY = cluster.anchorY;
        if (entryY === null) return null;

        const isBuy = anchorPosition.side === 'BUY';
        const entryLineColor = getEntryLineColor(anchorPosition.side, 'position');
        const plainSideColor = isLightSurface
          ? (isBuy ? LIGHT_CHART_TRADE_COLORS.buy : LIGHT_CHART_TRADE_COLORS.sell)
          : (isBuy ? DARK_CHART_TRADE_COLORS.buy : DARK_CHART_TRADE_COLORS.sell);

        const totalVolume = cluster.items.reduce(
          (sum, item) => sum + (Number.isFinite(item.position.volume) ? item.position.volume : 0),
          0,
        );
        const totalPnL = cluster.items.reduce(
          (sum, item) => sum + (Number.isFinite(item.position.unrealizedPnL) ? item.position.unrealizedPnL : 0),
          0,
        );
        const displayedPnL = Number.isFinite(totalPnL) ? Number(totalPnL.toFixed(2)) : 0;
        const pnlColor = displayedPnL > 0
          ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
          : displayedPnL < 0
            ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
            : plainNeutralColor;
        const pnlText = formatEntryPnLText(totalPnL);

        const missingTpTargets: DragTargetPosition[] = cluster.items
          .filter((item) => item.position.tp === null && !item.isDraggingTp)
          .map((item) => ({
            positionId: item.position.id,
            otherSl: item.position.sl,
            otherTp: item.position.tp,
          }));
        const missingSlTargets: DragTargetPosition[] = cluster.items
          .filter((item) => item.position.sl === null && !item.isDraggingSl)
          .map((item) => ({
            positionId: item.position.id,
            otherSl: item.position.sl,
            otherTp: item.position.tp,
          }));
        const showDockTp = missingTpTargets.length > 0;
        const showDockSl = missingSlTargets.length > 0;
        const showBrackets = showDockTp || showDockSl;

        const layoutKey = `entry:${cluster.clusterKey}`;
        const barOffsetY = projected.barOffsetYByKey.get(layoutKey) ?? 0;
        const popoverKey = `entry:${cluster.clusterKey}`;
        const isPopoverOpen = isCluster && openPopoverKey === popoverKey;
        const flipPopoverAbove = projected.plotHeight > 0 && Math.round(entryY) + barOffsetY + 180 > projected.plotHeight;
        const flipTooltipBelow = Math.round(entryY) + barOffsetY < 88;
        const isBarHovered = hoveredBarKey === layoutKey || activeBarTooltip?.barKey === layoutKey;
        const anchorTicket = parseNumericTicket(anchorPosition.id);
        const visiblePopoverItems = isPopoverOpen ? cluster.items.slice(0, MAX_CLUSTER_POPOVER_ROWS) : [];

        const entryTooltipText = activeBarTooltip?.barKey === layoutKey && !isPopoverOpen
          ? (() => {
            switch (activeBarTooltip.slot) {
              case 'share': return tr('Copy trade URL');
              case 'double': return tradingAllowed ? tr('Double position') : pausedTooltip;
              case 'reverse': return tradingAllowed ? tr('Reverse position') : pausedTooltip;
              case 'tp': return tradingAllowed ? tr('Drag to add profit') : pausedTooltip;
              case 'sl': return tradingAllowed ? tr('Drag to add stop loss') : pausedTooltip;
              case 'volume': return isCluster
                ? `${tr(anchorPosition.side)} ${tr('{{value0}} lots', { value0: formatVolumeLots(totalVolume) })} (x${count})`
                : `${tr(anchorPosition.side)} ${tr('{{value0}} lots', { value0: formatVolumeLots(totalVolume) })}${anchorTicket > 0 ? ` #${anchorTicket}` : ''}`;
              case 'money': return `${tr('Profit / Loss')}: ${pnlText} ${currency}`;
              case 'close': return tradingAllowed ? tr('Close position') : pausedTooltip;
              default: return null;
            }
          })()
          : null;

        return (
          <React.Fragment key={cluster.clusterKey}>
            <div
              data-testid={isCluster ? `replay-overlay-pos-cluster-${anchorPosition.id}` : `replay-overlay-pos-${anchorPosition.id}`}
              data-cluster-count={isCluster ? String(count) : undefined}
              className="absolute"
              style={{
                top: `${Math.round(entryY)}px`,
                left: 0,
                right: `${projected.priceScaleWidth}px`,
                pointerEvents: 'none',
                zIndex: isPopoverOpen ? 130 : isBarHovered ? 100 : 22,
              }}
            >
              <div
                className="rtx-trade-level-line rtx-trade-level-line--entry w-full"
                style={{
                  borderTop: `1px dashed ${entryLineColor}`,
                  opacity: isBarHovered ? 1 : 0.9,
                  pointerEvents: 'none',
                }}
              />
              <div
                data-align="left"
                data-role="ENTRY"
                data-cluster-key={isCluster ? cluster.clusterKey : undefined}
                data-cluster-count={isCluster ? String(count) : undefined}
                data-price-anchor-offset-y={String(barOffsetY)}
                tabIndex={0}
                className={isCluster
                  ? 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry rtx-trade-controls--plain rtx-trade-controls--cluster'
                  : 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry rtx-trade-controls--plain'}
                style={{
                  position: 'absolute',
                  left: `${LEFT_BADGE_INSET_PX}px`,
                  top: `${barOffsetY}px`,
                  display: 'inline-flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 0,
                  minHeight: '18px',
                  height: 'auto',
                  lineHeight: '16px',
                  fontSize: 'max(12px, calc(var(--rtx-ui-font-size, 14px) - 2px))',
                  fontWeight: 400,
                  fontFamily: CONTROL_FONT_FAMILY,
                  transform: 'translateY(-50%)',
                  width: 'max-content',
                  boxSizing: 'border-box',
                  overflow: 'visible',
                  userSelect: 'none',
                  touchAction: 'none',
                  pointerEvents: 'auto',
                  cursor: 'default',
                  backgroundColor: plainBackground,
                  borderRadius: '3px',
                  boxShadow: entryBoxShadow,
                  textShadow: 'none',
                }}
                onMouseEnter={() => setHoveredBarKey(layoutKey)}
                onMouseLeave={() => {
                  setHoveredBarKey((prev) => (prev === layoutKey ? null : prev));
                  clearBarTooltip(layoutKey);
                }}
                onFocus={(event) => {
                  if (event.target === event.currentTarget) {
                    showBarTooltip(layoutKey, 'volume', flipTooltipBelow, event);
                  }
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    clearBarTooltip(layoutKey);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    clearBarTooltip(layoutKey);
                    setOpenPopoverKey(null);
                  }
                }}
                onPointerDown={(event) => {
                  stopChartEvent(event);
                  clearBarTooltip(layoutKey);
                }}
                onMouseDown={(event) => {
                  stopChartEvent(event);
                  clearBarTooltip(layoutKey);
                }}
                onClick={(event) => {
                  stopChartEvent(event);
                  clearBarTooltip(layoutKey);
                }}
              >
                <span
                  className="rtx-trade-control-actions"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '1px',
                    marginLeft: 0,
                    flex: '0 0 auto',
                  }}
                >
                  <span
                    className="rtx-trade-secondary"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '1px',
                      height: '18px',
                      padding: '0 1px 0 2px',
                      boxSizing: 'border-box',
                      border: '1px solid transparent',
                      backgroundColor: plainBackground,
                      overflow: 'hidden',
                      flex: '0 0 auto',
                    }}
                  >
                    <TradeActionButton
                      variant="share"
                      testId={`replay-overlay-share-pos-${anchorPosition.id}`}
                      title={tr('Copy trade URL')}
                      ariaLabel={tr('Copy trade URL')}
                      isLightSurface={isLightSurface}
                      onClick={(event) => handleSharePosition(event, anchorPosition)}
                      onTooltipEnter={(event) => showBarTooltip(layoutKey, 'share', flipTooltipBelow, event)}
                      onTooltipMove={(event) => showBarTooltip(layoutKey, 'share', flipTooltipBelow, event)}
                      onTooltipLeave={() => clearBarTooltip(layoutKey)}
                    >
                      <ShareGlyph />
                    </TradeActionButton>
                    <TradeActionButton
                      variant="double"
                      testId={`replay-overlay-double-pos-${anchorPosition.id}`}
                      title={tradingAllowed ? tr('Double position') : pausedTooltip}
                      ariaLabel={tr('Double position')}
                      disabled={!tradingAllowed}
                      isLightSurface={isLightSurface}
                      onClick={(event) => handleDoublePosition(event, anchorPosition)}
                      onTooltipEnter={(event) => showBarTooltip(layoutKey, 'double', flipTooltipBelow, event)}
                      onTooltipMove={(event) => showBarTooltip(layoutKey, 'double', flipTooltipBelow, event)}
                      onTooltipLeave={() => clearBarTooltip(layoutKey)}
                    >
                      <DoubleGlyph />
                    </TradeActionButton>
                    <TradeActionButton
                      variant="reverse"
                      testId={`replay-overlay-reverse-pos-${anchorPosition.id}`}
                      title={tradingAllowed ? tr('Reverse position') : pausedTooltip}
                      ariaLabel={tr('Reverse position')}
                      disabled={!tradingAllowed}
                      isLightSurface={isLightSurface}
                      onClick={(event) => handleReversePosition(event, anchorPosition)}
                      onTooltipEnter={(event) => showBarTooltip(layoutKey, 'reverse', flipTooltipBelow, event)}
                      onTooltipMove={(event) => showBarTooltip(layoutKey, 'reverse', flipTooltipBelow, event)}
                      onTooltipLeave={() => clearBarTooltip(layoutKey)}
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
                        padding: '0 1px',
                        flex: '0 0 auto',
                      }}
                    >
                      {showDockTp && (
                        <DockLevelChip
                          role="TP"
                          label={tr('TP')}
                          testId={`replay-overlay-dock-tp-${anchorPosition.id}`}
                          ariaLabel={tradingAllowed ? tr('Drag to add profit') : pausedTooltip}
                          disabled={!tradingAllowed}
                          isLightSurface={isLightSurface}
                          onTooltipEnter={(event) => showBarTooltip(layoutKey, 'tp', flipTooltipBelow, event)}
                          onTooltipMove={(event) => showBarTooltip(layoutKey, 'tp', flipTooltipBelow, event)}
                          onTooltipLeave={() => clearBarTooltip(layoutKey)}
                          onPointerDown={(event) => startLevelDrag(
                            event,
                            missingTpTargets,
                            'tp',
                            anchorPosition.digits,
                            cluster.anchorPrice,
                            true,
                          )}
                        />
                      )}
                      {showDockSl && (
                        <DockLevelChip
                          role="SL"
                          label={tr('SL')}
                          testId={`replay-overlay-dock-sl-${anchorPosition.id}`}
                          ariaLabel={tradingAllowed ? tr('Drag to add stop loss') : pausedTooltip}
                          disabled={!tradingAllowed}
                          isLightSurface={isLightSurface}
                          onTooltipEnter={(event) => showBarTooltip(layoutKey, 'sl', flipTooltipBelow, event)}
                          onTooltipMove={(event) => showBarTooltip(layoutKey, 'sl', flipTooltipBelow, event)}
                          onTooltipLeave={() => clearBarTooltip(layoutKey)}
                          onPointerDown={(event) => startLevelDrag(
                            event,
                            missingSlTargets,
                            'sl',
                            anchorPosition.digits,
                            cluster.anchorPrice,
                            true,
                          )}
                        />
                      )}
                    </span>
                  )}
                </span>

                <span
                  className="rtx-trade-primary"
                  onClick={isCluster
                    ? (event) => {
                      if ((event.target as Element | null)?.closest?.('.rtx-trade-control-btn')) return;
                      event.stopPropagation();
                      clearBarTooltip(layoutKey);
                      setOpenPopoverKey((prev) => (prev === popoverKey ? null : popoverKey));
                    }
                    : undefined}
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
                    padding: '0 2px 0 3px',
                    gap: isCluster ? '4px' : '7px',
                    backgroundColor: plainBackground,
                    cursor: isCluster ? 'pointer' : 'default',
                  }}
                >
                  <span
                    className="rtx-trade-chip rtx-trade-chip--volume"
                    onMouseEnter={(event) => showBarTooltip(layoutKey, 'volume', flipTooltipBelow, event)}
                    onMouseMove={(event) => showBarTooltip(layoutKey, 'volume', flipTooltipBelow, event)}
                    onMouseLeave={() => clearBarTooltip(layoutKey)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: isCluster ? '3px' : '4px',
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
                      {tr(anchorPosition.side)}
                    </span>
                    <span style={{ color: plainNeutralColor, fontWeight: 400 }}>
                      {formatVolumeLots(totalVolume)}
                    </span>
                  </span>

                  {isCluster && (
                    <span
                      className="rtx-trade-cluster-count"
                      onMouseEnter={(event) => showBarTooltip(layoutKey, 'volume', flipTooltipBelow, event)}
                      onMouseMove={(event) => showBarTooltip(layoutKey, 'volume', flipTooltipBelow, event)}
                      onMouseLeave={() => clearBarTooltip(layoutKey)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: 0,
                        height: '16px',
                        fontSize: '11px',
                        fontWeight: 600,
                        lineHeight: '16px',
                        color: plainSideColor,
                        backgroundColor: 'transparent',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {`(x${count})`}
                    </span>
                  )}

                  <span
                    className="rtx-trade-chip rtx-trade-chip--money"
                    onMouseEnter={(event) => showBarTooltip(layoutKey, 'money', flipTooltipBelow, event)}
                    onMouseMove={(event) => showBarTooltip(layoutKey, 'money', flipTooltipBelow, event)}
                    onMouseLeave={() => clearBarTooltip(layoutKey)}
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
                        minWidth: isCluster ? undefined : '6ch',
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
                    testId={`replay-overlay-close-pos-${anchorPosition.id}`}
                    title={tradingAllowed ? tr('Close position') : pausedTooltip}
                    ariaLabel={tr('Close position')}
                    disabled={!tradingAllowed}
                    isLightSurface={isLightSurface}
                    borderLeftColor={plainDividerColor}
                    onClick={(event) => handleClosePosition(event, anchorPosition.id)}
                    onTooltipEnter={(event) => showBarTooltip(layoutKey, 'close', flipTooltipBelow, event)}
                    onTooltipMove={(event) => showBarTooltip(layoutKey, 'close', flipTooltipBelow, event)}
                    onTooltipLeave={() => clearBarTooltip(layoutKey)}
                  >
                    <CloseGlyph />
                  </TradeActionButton>
                </span>

                {entryTooltipText && activeBarTooltip && (
                  <CompactTradeBarTooltip
                    text={entryTooltipText}
                    anchorCenterX={activeBarTooltip.anchorCenterX}
                    flipBelow={activeBarTooltip.flipBelow}
                    isLightSurface={isLightSurface}
                    plotWidth={projected.plotWidth}
                  />
                )}

                {isPopoverOpen && (
                  <div
                    className="rtx-trade-cluster-popover"
                    data-testid={`replay-cluster-popover-${anchorPosition.id}`}
                    onPointerDown={stopChartEvent}
                    onMouseDown={stopChartEvent}
                    onClick={stopChartEvent}
                    onWheel={stopChartEvent}
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: flipPopoverAbove ? 'auto' : 'calc(100% + 6px)',
                      bottom: flipPopoverAbove ? 'calc(100% + 6px)' : 'auto',
                      minWidth: '240px',
                      maxWidth: '340px',
                      backgroundColor: popoverBg,
                      color: popoverPrimaryText,
                      border: `1px solid ${popoverBorder}`,
                      borderTop: `2px solid ${plainSideColor}`,
                      borderRadius: '6px',
                      boxShadow: popoverShadow,
                      zIndex: 140,
                      pointerEvents: 'auto',
                      cursor: 'default',
                      overflow: 'hidden',
                      fontFamily: CONTROL_FONT_FAMILY,
                      fontSize: '11.5px',
                      lineHeight: '16px',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '6px 8px',
                        backgroundColor: popoverHeaderBg,
                        borderBottom: `1px solid ${popoverDivider}`,
                        fontWeight: 600,
                      }}
                    >
                      <span style={{ whiteSpace: 'nowrap' }}>
                        {`${count} ${tr('Trades')} · ${formatVolumeLots(totalVolume)}`}
                      </span>
                      <span style={{ marginLeft: 'auto', color: pnlColor, whiteSpace: 'nowrap' }}>
                        {`${pnlText} ${currency}`}
                      </span>
                      <TradeActionButton
                        variant="close"
                        title={tr('Close')}
                        ariaLabel={tr('Close')}
                        isLightSurface={isLightSurface}
                        onClick={() => setOpenPopoverKey(null)}
                      >
                        <CloseGlyph />
                      </TradeActionButton>
                    </div>
                    <div style={{ maxHeight: '220px', overflowY: 'auto', padding: '2px 0' }}>
                      {visiblePopoverItems.map(({ position: member }) => {
                        const memberPnL = Number.isFinite(member.unrealizedPnL) ? Number(member.unrealizedPnL.toFixed(2)) : 0;
                        const memberPnLColor = memberPnL > 0
                          ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.profit : DARK_CHART_TRADE_COLORS.profit)
                          : memberPnL < 0
                            ? (isLightSurface ? LIGHT_CHART_TRADE_COLORS.loss : DARK_CHART_TRADE_COLORS.loss)
                            : popoverSecondaryText;
                        return (
                          <div
                            key={member.id}
                            className="rtx-trade-cluster-popover-row"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '4px 8px',
                              borderBottom: `1px solid ${popoverDivider}`,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <span style={{ color: plainSideColor, fontWeight: 600, minWidth: '30px' }}>
                              {tr(member.side)}
                            </span>
                            <span>{formatVolumeLots(member.volume)}</span>
                            <span style={{ color: popoverSecondaryText, fontFamily: "Consolas,'Courier New',monospace", fontSize: '11px' }}>
                              {`@ ${formatPriceFixed(member.openPrice, member.digits)}`}
                            </span>
                            <span style={{ marginLeft: 'auto', color: memberPnLColor, fontWeight: 600 }}>
                              {formatEntryPnLText(member.unrealizedPnL)}
                            </span>
                            <TradeActionButton
                              variant="close"
                              title={tradingAllowed ? tr('Close position') : pausedTooltip}
                              ariaLabel={tr('Close position')}
                              disabled={!tradingAllowed}
                              isLightSurface={isLightSurface}
                              onClick={(event) => {
                                handleClosePosition(event, member.id);
                                if (count <= 2) setOpenPopoverKey(null);
                              }}
                            >
                              <CloseGlyph />
                            </TradeActionButton>
                          </div>
                        );
                      })}
                    </div>
                    {count > visiblePopoverItems.length && (
                      <div
                        style={{
                          padding: '5px 8px',
                          fontSize: '11px',
                          color: popoverSecondaryText,
                          backgroundColor: popoverHeaderBg,
                          borderTop: `1px solid ${popoverDivider}`,
                          textAlign: 'center',
                        }}
                      >
                        {`+${count - visiblePopoverItems.length} ${tr('more')} · ${tr('Zoom price scale to separate')}`}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <AxisPriceBadge
              y={entryY}
              priceText={formatAxisBadgePrice(cluster.anchorPrice, anchorPosition.digits, series)}
              priceScaleWidth={projected.priceScaleWidth}
              plotHeight={projected.plotHeight}
              lineColor={entryLineColor}
              isLightSurface={isLightSurface}
              chartBackground={chartBackground}
            />
          </React.Fragment>
        );
      })}

      {/* Simulated Stop Loss Lines & Clustered Draggable SL Level Bars */}
      {projected.slClusters.map((cluster) => {
        const count = cluster.items.length;
        const isCluster = count > 1;
        const anchorItem = cluster.items[0];
        const anchorPosition = anchorItem.position;
        const slY = cluster.anchorY;
        const slPrice = anchorItem.slPrice;
        if (slY === null || slPrice === null) return null;

        const isDraggingSl = cluster.items.some((item) => item.isDraggingSl);
        const slTargets: DragTargetPosition[] = cluster.items.map((item) => ({
          positionId: item.position.id,
          otherSl: item.position.sl,
          otherTp: item.position.tp,
        }));

        let slMoneyTotal = 0;
        let hasSlMoney = false;
        for (const item of cluster.items) {
          if (item.slPrice === null) continue;
          const money = estimateTradeLevelMoney({
            symbol: item.position.symbol,
            side: item.position.side,
            volume: item.position.volume,
            entryPrice: item.position.openPrice,
            levelPrice: item.slPrice,
            digits: item.position.digits,
            backendPnl: item.position.unrealizedPnL,
            currentPrice: item.position.currentPrice,
            contractSize: item.position.contractSize,
          });
          if (money !== null && Number.isFinite(money)) {
            slMoneyTotal += money;
            hasSlMoney = true;
          }
        }
        const slMoney = hasSlMoney ? slMoneyTotal : null;
        const slLayoutKey = `sl:${cluster.clusterKey}`;
        const barOffsetY = projected.barOffsetYByKey.get(slLayoutKey) ?? 0;
        const flipTooltipBelow = Math.round(slY) + barOffsetY < 88;
        const isSlHovered = hoveredBarKey === slLayoutKey || activeBarTooltip?.barKey === slLayoutKey;
        const slTooltipText = activeBarTooltip?.barKey === slLayoutKey
          ? (activeBarTooltip.slot === 'remove'
            ? (tradingAllowed ? tr('Delete {{value0}}', { value0: tr('Stop loss') }) : pausedTooltip)
            : (!tradingAllowed ? pausedTooltip : null))
          : null;

        return (
          <React.Fragment key={`sl-${cluster.clusterKey}`}>
            <div
              data-testid={isCluster ? `replay-overlay-sl-cluster-${anchorPosition.id}` : `replay-overlay-sl-${anchorPosition.id}`}
              data-cluster-count={isCluster ? String(count) : undefined}
              className="absolute"
              style={{
                top: `${Math.round(slY)}px`,
                left: 0,
                right: `${projected.priceScaleWidth}px`,
                pointerEvents: 'none',
                zIndex: isDraggingSl ? 30 : isSlHovered ? 100 : 21,
              }}
            >
              <div
                className="rtx-trade-level-line rtx-trade-level-line--sl w-full"
                style={{
                  borderTop: isDraggingSl
                    ? `1.5px solid ${slAccent}`
                    : `1px dashed ${slAccent}`,
                  opacity: isDraggingSl || isSlHovered ? 1 : 0.9,
                  pointerEvents: 'none',
                }}
              />
              <div
                data-testid={isCluster ? `replay-overlay-sl-handle-cluster-${anchorPosition.id}` : `replay-overlay-sl-handle-${anchorPosition.id}`}
                data-role="SL"
                data-cluster-count={isCluster ? String(count) : undefined}
                aria-label={`${tr('Stop Loss')}${isCluster ? ` (x${count})` : ''} @ ${formatPriceFixed(slPrice, anchorPosition.digits)}`}
                className={isCluster
                  ? 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--sl rtx-trade-controls--cluster'
                  : 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--sl'}
                style={{
                  position: 'absolute',
                  left: `${LEFT_BADGE_INSET_PX}px`,
                  top: `${barOffsetY}px`,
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
                  overflow: 'visible',
                  pointerEvents: 'auto',
                  cursor: tradingAllowed ? 'ns-resize' : 'not-allowed',
                  backgroundColor: levelBackground,
                  border: `1px ${isDraggingSl || isSlHovered ? 'solid' : 'dotted'} ${slAccent}`,
                  borderRadius: '3px',
                  color: slAccent,
                  boxShadow: levelBoxShadow,
                  userSelect: 'none',
                  touchAction: 'none',
                }}
                onMouseEnter={(event) => {
                  setHoveredBarKey(slLayoutKey);
                  if (!tradingAllowed) showBarTooltip(slLayoutKey, 'paused', flipTooltipBelow, event);
                }}
                onMouseLeave={() => {
                  setHoveredBarKey((prev) => (prev === slLayoutKey ? null : prev));
                  clearBarTooltip(slLayoutKey);
                }}
                onPointerDown={(event) => startLevelDrag(
                  event,
                  slTargets,
                  'sl',
                  anchorPosition.digits,
                  slPrice,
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
                    gap: '3px',
                    padding: '0 4px',
                    height: '16px',
                    lineHeight: '16px',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span className="rtx-trade-level-drag-label" style={{ cursor: tradingAllowed ? 'ns-resize' : 'not-allowed' }}>
                    {tr('SL')}
                  </span>
                  {isCluster && (
                    <span className="rtx-trade-cluster-count" style={{ fontSize: '11px', fontWeight: 600, backgroundColor: 'transparent' }}>
                      {`(x${count})`}
                    </span>
                  )}
                </span>
                <span
                  className="rtx-trade-chip rtx-trade-chip--money"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    padding: '0 4px',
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
                      {formatPriceFixed(slPrice, anchorPosition.digits)}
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
                  onClick={(event) => handleClearLevels(event, slTargets, 'sl')}
                  onTooltipEnter={(event) => showBarTooltip(slLayoutKey, 'remove', flipTooltipBelow, event)}
                  onTooltipMove={(event) => showBarTooltip(slLayoutKey, 'remove', flipTooltipBelow, event)}
                  onTooltipLeave={() => clearBarTooltip(slLayoutKey)}
                >
                  <CloseGlyph />
                </TradeActionButton>
                {isSlHovered && !isDraggingSl && (
                  <span
                    className="rtx-trade-level-hover-handle"
                    style={{
                      position: 'absolute',
                      right: '-12px',
                      top: '50%',
                      width: '6px',
                      height: '6px',
                      transform: 'translateY(-50%)',
                      border: '1px solid #5b9bff',
                      borderRadius: '50%',
                      background: '#91baff',
                      boxShadow: '0 0 0 3px rgba(91,155,255,0.16)',
                      pointerEvents: 'none',
                    }}
                  />
                )}
                {slTooltipText && activeBarTooltip && (
                  <CompactTradeBarTooltip
                    text={slTooltipText}
                    anchorCenterX={activeBarTooltip.anchorCenterX}
                    flipBelow={activeBarTooltip.flipBelow}
                    isLightSurface={isLightSurface}
                    plotWidth={projected.plotWidth}
                  />
                )}
              </div>
            </div>

            <AxisPriceBadge
              y={slY}
              priceText={formatAxisBadgePrice(slPrice, anchorPosition.digits, series)}
              priceScaleWidth={projected.priceScaleWidth}
              plotHeight={projected.plotHeight}
              lineColor={slAccent}
              isLightSurface={isLightSurface}
              chartBackground={chartBackground}
            />
          </React.Fragment>
        );
      })}

      {/* Simulated Take Profit Lines & Clustered Draggable TP Level Bars */}
      {projected.tpClusters.map((cluster) => {
        const count = cluster.items.length;
        const isCluster = count > 1;
        const anchorItem = cluster.items[0];
        const anchorPosition = anchorItem.position;
        const tpY = cluster.anchorY;
        const tpPrice = anchorItem.tpPrice;
        if (tpY === null || tpPrice === null) return null;

        const isDraggingTp = cluster.items.some((item) => item.isDraggingTp);
        const tpTargets: DragTargetPosition[] = cluster.items.map((item) => ({
          positionId: item.position.id,
          otherSl: item.position.sl,
          otherTp: item.position.tp,
        }));

        let tpMoneyTotal = 0;
        let hasTpMoney = false;
        for (const item of cluster.items) {
          if (item.tpPrice === null) continue;
          const money = estimateTradeLevelMoney({
            symbol: item.position.symbol,
            side: item.position.side,
            volume: item.position.volume,
            entryPrice: item.position.openPrice,
            levelPrice: item.tpPrice,
            digits: item.position.digits,
            backendPnl: item.position.unrealizedPnL,
            currentPrice: item.position.currentPrice,
            contractSize: item.position.contractSize,
          });
          if (money !== null && Number.isFinite(money)) {
            tpMoneyTotal += money;
            hasTpMoney = true;
          }
        }
        const tpMoney = hasTpMoney ? tpMoneyTotal : null;
        const tpLayoutKey = `tp:${cluster.clusterKey}`;
        const barOffsetY = projected.barOffsetYByKey.get(tpLayoutKey) ?? 0;
        const flipTooltipBelow = Math.round(tpY) + barOffsetY < 88;
        const isTpHovered = hoveredBarKey === tpLayoutKey || activeBarTooltip?.barKey === tpLayoutKey;
        const tpTooltipText = activeBarTooltip?.barKey === tpLayoutKey
          ? (activeBarTooltip.slot === 'remove'
            ? (tradingAllowed ? tr('Delete {{value0}}', { value0: tr('Take profit') }) : pausedTooltip)
            : (!tradingAllowed ? pausedTooltip : null))
          : null;

        return (
          <React.Fragment key={`tp-${cluster.clusterKey}`}>
            <div
              data-testid={isCluster ? `replay-overlay-tp-cluster-${anchorPosition.id}` : `replay-overlay-tp-${anchorPosition.id}`}
              data-cluster-count={isCluster ? String(count) : undefined}
              className="absolute"
              style={{
                top: `${Math.round(tpY)}px`,
                left: 0,
                right: `${projected.priceScaleWidth}px`,
                pointerEvents: 'none',
                zIndex: isDraggingTp ? 30 : isTpHovered ? 100 : 21,
              }}
            >
              <div
                className="rtx-trade-level-line rtx-trade-level-line--tp w-full"
                style={{
                  borderTop: isDraggingTp
                    ? `1.5px solid ${tpAccent}`
                    : `1px dashed ${tpAccent}`,
                  opacity: isDraggingTp || isTpHovered ? 1 : 0.9,
                  pointerEvents: 'none',
                }}
              />
              <div
                data-testid={isCluster ? `replay-overlay-tp-handle-cluster-${anchorPosition.id}` : `replay-overlay-tp-handle-${anchorPosition.id}`}
                data-role="TP"
                data-cluster-count={isCluster ? String(count) : undefined}
                aria-label={`${tr('Take Profit')}${isCluster ? ` (x${count})` : ''} @ ${formatPriceFixed(tpPrice, anchorPosition.digits)}`}
                className={isCluster
                  ? 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--tp rtx-trade-controls--cluster'
                  : 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--level rtx-trade-controls--tp'}
                style={{
                  position: 'absolute',
                  left: `${LEFT_BADGE_INSET_PX}px`,
                  top: `${barOffsetY}px`,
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
                  overflow: 'visible',
                  pointerEvents: 'auto',
                  cursor: tradingAllowed ? 'ns-resize' : 'not-allowed',
                  backgroundColor: levelBackground,
                  border: `1px ${isDraggingTp || isTpHovered ? 'solid' : 'dotted'} ${tpAccent}`,
                  borderRadius: '3px',
                  color: tpAccent,
                  boxShadow: levelBoxShadow,
                  userSelect: 'none',
                  touchAction: 'none',
                }}
                onMouseEnter={(event) => {
                  setHoveredBarKey(tpLayoutKey);
                  if (!tradingAllowed) showBarTooltip(tpLayoutKey, 'paused', flipTooltipBelow, event);
                }}
                onMouseLeave={() => {
                  setHoveredBarKey((prev) => (prev === tpLayoutKey ? null : prev));
                  clearBarTooltip(tpLayoutKey);
                }}
                onPointerDown={(event) => startLevelDrag(
                  event,
                  tpTargets,
                  'tp',
                  anchorPosition.digits,
                  tpPrice,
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
                    gap: '3px',
                    padding: '0 4px',
                    height: '16px',
                    lineHeight: '16px',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span className="rtx-trade-level-drag-label" style={{ cursor: tradingAllowed ? 'ns-resize' : 'not-allowed' }}>
                    {tr('TP')}
                  </span>
                  {isCluster && (
                    <span className="rtx-trade-cluster-count" style={{ fontSize: '11px', fontWeight: 600, backgroundColor: 'transparent' }}>
                      {`(x${count})`}
                    </span>
                  )}
                </span>
                <span
                  className="rtx-trade-chip rtx-trade-chip--money"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                    padding: '0 4px',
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
                      {formatPriceFixed(tpPrice, anchorPosition.digits)}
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
                  onClick={(event) => handleClearLevels(event, tpTargets, 'tp')}
                  onTooltipEnter={(event) => showBarTooltip(tpLayoutKey, 'remove', flipTooltipBelow, event)}
                  onTooltipMove={(event) => showBarTooltip(tpLayoutKey, 'remove', flipTooltipBelow, event)}
                  onTooltipLeave={() => clearBarTooltip(tpLayoutKey)}
                >
                  <CloseGlyph />
                </TradeActionButton>
                {isTpHovered && !isDraggingTp && (
                  <span
                    className="rtx-trade-level-hover-handle"
                    style={{
                      position: 'absolute',
                      right: '-12px',
                      top: '50%',
                      width: '6px',
                      height: '6px',
                      transform: 'translateY(-50%)',
                      border: '1px solid #5b9bff',
                      borderRadius: '50%',
                      background: '#91baff',
                      boxShadow: '0 0 0 3px rgba(91,155,255,0.16)',
                      pointerEvents: 'none',
                    }}
                  />
                )}
                {tpTooltipText && activeBarTooltip && (
                  <CompactTradeBarTooltip
                    text={tpTooltipText}
                    anchorCenterX={activeBarTooltip.anchorCenterX}
                    flipBelow={activeBarTooltip.flipBelow}
                    isLightSurface={isLightSurface}
                    plotWidth={projected.plotWidth}
                  />
                )}
              </div>
            </div>

            <AxisPriceBadge
              y={tpY}
              priceText={formatAxisBadgePrice(tpPrice, anchorPosition.digits, series)}
              priceScaleWidth={projected.priceScaleWidth}
              plotHeight={projected.plotHeight}
              lineColor={tpAccent}
              isLightSurface={isLightSurface}
              chartBackground={chartBackground}
            />
          </React.Fragment>
        );
      })}

      {/* Pending Simulated Orders (clustered by side) */}
      {projected.pendingClusters.map((cluster) => {
        const count = cluster.items.length;
        const isCluster = count > 1;
        const anchorOrder = cluster.items[0].order;
        const entryY = cluster.anchorY;
        if (entryY === null) return null;

        const isBuy = anchorOrder.side === 'BUY';
        const lineColor = getEntryLineColor(anchorOrder.side, 'pending');
        const plainSideColor = isLightSurface
          ? (isBuy ? LIGHT_CHART_TRADE_COLORS.pendingBuy : LIGHT_CHART_TRADE_COLORS.pendingSell)
          : (isBuy ? DARK_CHART_TRADE_COLORS.pendingBuy : DARK_CHART_TRADE_COLORS.pendingSell);
        const sameOrderType = cluster.items.every((item) => item.order.type === anchorOrder.type);
        const typeLabel = sameOrderType
          ? (PENDING_TYPE_LABEL[anchorOrder.type] ?? anchorOrder.type)
          : anchorOrder.side;
        const totalVolume = cluster.items.reduce(
          (sum, item) => sum + (Number.isFinite(item.order.volume) ? item.order.volume : 0),
          0,
        );
        const pendingLayoutKey = `pending:${cluster.clusterKey}`;
        const barOffsetY = projected.barOffsetYByKey.get(pendingLayoutKey) ?? 0;
        const popoverKey = pendingLayoutKey;
        const isPopoverOpen = isCluster && openPopoverKey === popoverKey;
        const flipPopoverAbove = projected.plotHeight > 0 && Math.round(entryY) + barOffsetY + 180 > projected.plotHeight;
        const flipTooltipBelow = Math.round(entryY) + barOffsetY < 88;
        const isPendingHovered = hoveredBarKey === pendingLayoutKey || activeBarTooltip?.barKey === pendingLayoutKey;
        const orderTicket = parseNumericTicket(anchorOrder.id);
        const visiblePopoverOrders = isPopoverOpen ? cluster.items.slice(0, MAX_CLUSTER_POPOVER_ROWS) : [];

        const pendingTooltipText = activeBarTooltip?.barKey === pendingLayoutKey && !isPopoverOpen
          ? (() => {
            switch (activeBarTooltip.slot) {
              case 'volume': return isCluster
                ? `${tr(typeLabel)} ${tr('{{value0}} lots', { value0: formatVolumeLots(totalVolume) })} (x${count})`
                : `${tr(typeLabel)} ${tr('{{value0}} lots', { value0: formatVolumeLots(totalVolume) })}${orderTicket > 0 ? ` #${orderTicket}` : ''}`;
              case 'price': return `${tr(typeLabel)} @ ${formatPriceFixed(cluster.anchorPrice, anchorOrder.digits)}`;
              case 'close': return tradingAllowed ? tr('Cancel order') : pausedTooltip;
              default: return null;
            }
          })()
          : null;

        return (
          <React.Fragment key={`pending-${cluster.clusterKey}`}>
            <div
              data-testid={isCluster ? `replay-overlay-order-cluster-${anchorOrder.id}` : `replay-overlay-order-${anchorOrder.id}`}
              data-cluster-count={isCluster ? String(count) : undefined}
              className="absolute"
              style={{
                top: `${Math.round(entryY)}px`,
                left: 0,
                right: `${projected.priceScaleWidth}px`,
                pointerEvents: 'none',
                zIndex: isPopoverOpen ? 130 : isPendingHovered ? 100 : 22,
              }}
            >
              <div
                className="rtx-trade-level-line rtx-trade-level-line--entry w-full"
                style={{
                  borderTop: `1px dashed ${lineColor}`,
                  opacity: isPendingHovered ? 1 : 0.9,
                  pointerEvents: 'none',
                }}
              />
              <div
                data-align="left"
                data-role="ENTRY"
                data-cluster-key={isCluster ? cluster.clusterKey : undefined}
                data-cluster-count={isCluster ? String(count) : undefined}
                tabIndex={0}
                className={isCluster
                  ? 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry rtx-trade-controls--plain rtx-trade-controls--cluster'
                  : 'rtx-trade-level-badge rtx-trade-controls rtx-trade-controls--entry rtx-trade-controls--plain'}
                style={{
                  position: 'absolute',
                  left: `${LEFT_BADGE_INSET_PX}px`,
                  top: `${barOffsetY}px`,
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
                  overflow: 'visible',
                  userSelect: 'none',
                  touchAction: 'none',
                  pointerEvents: 'auto',
                  cursor: 'default',
                  backgroundColor: plainBackground,
                  borderRadius: '3px',
                  boxShadow: entryBoxShadow,
                  textShadow: 'none',
                }}
                onMouseEnter={() => setHoveredBarKey(pendingLayoutKey)}
                onMouseLeave={() => {
                  setHoveredBarKey((prev) => (prev === pendingLayoutKey ? null : prev));
                  clearBarTooltip(pendingLayoutKey);
                }}
                onFocus={(event) => {
                  if (event.target === event.currentTarget) {
                    showBarTooltip(pendingLayoutKey, 'volume', flipTooltipBelow, event);
                  }
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    clearBarTooltip(pendingLayoutKey);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    clearBarTooltip(pendingLayoutKey);
                    setOpenPopoverKey(null);
                  }
                }}
                onPointerDown={(event) => {
                  stopChartEvent(event);
                  clearBarTooltip(pendingLayoutKey);
                }}
                onMouseDown={(event) => {
                  stopChartEvent(event);
                  clearBarTooltip(pendingLayoutKey);
                }}
                onClick={(event) => {
                  stopChartEvent(event);
                  clearBarTooltip(pendingLayoutKey);
                }}
              >
                <span
                  className="rtx-trade-primary"
                  onClick={isCluster
                    ? (event) => {
                      if ((event.target as Element | null)?.closest?.('.rtx-trade-control-btn')) return;
                      event.stopPropagation();
                      clearBarTooltip(pendingLayoutKey);
                      setOpenPopoverKey((prev) => (prev === popoverKey ? null : popoverKey));
                    }
                    : undefined}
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
                    padding: '0 2px 0 4px',
                    gap: isCluster ? '4px' : '6px',
                    backgroundColor: plainBackground,
                    cursor: isCluster ? 'pointer' : 'default',
                  }}
                >
                  <span
                    className="rtx-trade-chip rtx-trade-chip--volume"
                    onMouseEnter={(event) => showBarTooltip(pendingLayoutKey, 'volume', flipTooltipBelow, event)}
                    onMouseMove={(event) => showBarTooltip(pendingLayoutKey, 'volume', flipTooltipBelow, event)}
                    onMouseLeave={() => clearBarTooltip(pendingLayoutKey)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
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
                      {formatVolumeLots(totalVolume)}
                    </span>
                  </span>

                  {isCluster && (
                    <span
                      className="rtx-trade-cluster-count"
                      onMouseEnter={(event) => showBarTooltip(pendingLayoutKey, 'volume', flipTooltipBelow, event)}
                      onMouseMove={(event) => showBarTooltip(pendingLayoutKey, 'volume', flipTooltipBelow, event)}
                      onMouseLeave={() => clearBarTooltip(pendingLayoutKey)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: 0,
                        height: '16px',
                        fontSize: '11px',
                        fontWeight: 600,
                        lineHeight: '16px',
                        color: plainSideColor,
                        backgroundColor: 'transparent',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {`(x${count})`}
                    </span>
                  )}

                  <span
                    className="font-mono tabular-nums"
                    onMouseEnter={(event) => showBarTooltip(pendingLayoutKey, 'price', flipTooltipBelow, event)}
                    onMouseMove={(event) => showBarTooltip(pendingLayoutKey, 'price', flipTooltipBelow, event)}
                    onMouseLeave={() => clearBarTooltip(pendingLayoutKey)}
                    style={{
                      color: plainNeutralColor,
                      fontSize: 'inherit',
                      lineHeight: '16px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    @ {formatPriceFixed(cluster.anchorPrice, anchorOrder.digits)}
                  </span>

                  <TradeActionButton
                    variant="close"
                    testId={`replay-overlay-cancel-order-${anchorOrder.id}`}
                    title={tradingAllowed ? tr('Cancel order') : pausedTooltip}
                    ariaLabel={tr('Cancel order')}
                    disabled={!tradingAllowed}
                    isLightSurface={isLightSurface}
                    borderLeftColor={plainDividerColor}
                    onClick={(event) => handleCancelOrder(event, anchorOrder.id)}
                    onTooltipEnter={(event) => showBarTooltip(pendingLayoutKey, 'close', flipTooltipBelow, event)}
                    onTooltipMove={(event) => showBarTooltip(pendingLayoutKey, 'close', flipTooltipBelow, event)}
                    onTooltipLeave={() => clearBarTooltip(pendingLayoutKey)}
                  >
                    <CloseGlyph />
                  </TradeActionButton>
                </span>

                {pendingTooltipText && activeBarTooltip && (
                  <CompactTradeBarTooltip
                    text={pendingTooltipText}
                    anchorCenterX={activeBarTooltip.anchorCenterX}
                    flipBelow={activeBarTooltip.flipBelow}
                    isLightSurface={isLightSurface}
                    plotWidth={projected.plotWidth}
                  />
                )}

                {isPopoverOpen && (
                  <div
                    className="rtx-trade-cluster-popover"
                    onPointerDown={stopChartEvent}
                    onMouseDown={stopChartEvent}
                    onClick={stopChartEvent}
                    onWheel={stopChartEvent}
                    style={{
                      position: 'absolute',
                      left: 0,
                      top: flipPopoverAbove ? 'auto' : 'calc(100% + 6px)',
                      bottom: flipPopoverAbove ? 'calc(100% + 6px)' : 'auto',
                      minWidth: '220px',
                      maxWidth: '320px',
                      backgroundColor: popoverBg,
                      color: popoverPrimaryText,
                      border: `1px solid ${popoverBorder}`,
                      borderTop: `2px solid ${plainSideColor}`,
                      borderRadius: '6px',
                      boxShadow: popoverShadow,
                      zIndex: 140,
                      pointerEvents: 'auto',
                      cursor: 'default',
                      overflow: 'hidden',
                      fontFamily: CONTROL_FONT_FAMILY,
                      fontSize: '11.5px',
                      lineHeight: '16px',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '6px 8px',
                        backgroundColor: popoverHeaderBg,
                        borderBottom: `1px solid ${popoverDivider}`,
                        fontWeight: 600,
                      }}
                    >
                      <span>{`${count} ${tr('Orders')} · ${formatVolumeLots(totalVolume)}`}</span>
                      <TradeActionButton
                        variant="close"
                        title={tr('Close')}
                        ariaLabel={tr('Close')}
                        isLightSurface={isLightSurface}
                        marginLeft="auto"
                        onClick={() => setOpenPopoverKey(null)}
                      >
                        <CloseGlyph />
                      </TradeActionButton>
                    </div>
                    <div style={{ maxHeight: '220px', overflowY: 'auto', padding: '2px 0' }}>
                      {visiblePopoverOrders.map(({ order: member }) => (
                        <div
                          key={member.id}
                          className="rtx-trade-cluster-popover-row"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '4px 8px',
                            borderBottom: `1px solid ${popoverDivider}`,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <span style={{ color: plainSideColor, fontWeight: 600 }}>
                            {tr(PENDING_TYPE_LABEL[member.type] ?? member.type)}
                          </span>
                          <span>{formatVolumeLots(member.volume)}</span>
                          <span style={{ color: popoverSecondaryText, fontFamily: "Consolas,'Courier New',monospace", fontSize: '11px' }}>
                            {`@ ${formatPriceFixed(member.price, member.digits)}`}
                          </span>
                          <TradeActionButton
                            variant="close"
                            title={tradingAllowed ? tr('Cancel order') : pausedTooltip}
                            ariaLabel={tr('Cancel order')}
                            disabled={!tradingAllowed}
                            isLightSurface={isLightSurface}
                            marginLeft="auto"
                            onClick={(event) => {
                              handleCancelOrder(event, member.id);
                              if (count <= 2) setOpenPopoverKey(null);
                            }}
                          >
                            <CloseGlyph />
                          </TradeActionButton>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <AxisPriceBadge
              y={entryY}
              priceText={formatAxisBadgePrice(cluster.anchorPrice, anchorOrder.digits, series)}
              priceScaleWidth={projected.priceScaleWidth}
              plotHeight={projected.plotHeight}
              lineColor={lineColor}
              isLightSurface={isLightSurface}
              chartBackground={chartBackground}
            />
          </React.Fragment>
        );
      })}

      {/* Deduplicated subtle reference SL/TP lines for pending orders */}
      {projected.pendingRefSlClusters.map((cluster) => (
        cluster.anchorY !== null ? (
          <div
            key={`pending-ref-sl-${cluster.clusterKey}`}
            className="absolute"
            style={{
              top: `${Math.round(cluster.anchorY)}px`,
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
        ) : null
      ))}
      {projected.pendingRefTpClusters.map((cluster) => (
        cluster.anchorY !== null ? (
          <div
            key={`pending-ref-tp-${cluster.clusterKey}`}
            className="absolute"
            style={{
              top: `${Math.round(cluster.anchorY)}px`,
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
        ) : null
      ))}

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
