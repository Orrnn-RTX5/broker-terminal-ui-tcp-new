import React, { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { GripVertical, X } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import { isReplayTradingEnabled, REPLAY_ALLOW_TRADING_WHILE_PAUSED } from '../flags';
import type {
  SimulatedPendingOrder,
  SimulatedPendingOrderType,
  SimulatedPosition,
} from '../types';
import { useReplayStore } from '../useReplayStore';

const EMPTY_POSITIONS: SimulatedPosition[] = [];
const EMPTY_PENDING_ORDERS: SimulatedPendingOrder[] = [];

export interface ReplayTradeOverlaysProps {
  panelId: string;
  chart: IChartApi | null;
  series: ISeriesApi<SeriesType> | null;
  containerRef: RefObject<HTMLDivElement | null>;
  dataRevision: number;
}

interface ActiveDragState {
  positionId: string;
  kind: 'sl' | 'tp';
  digits: number;
  currentPrice: number;
  otherSl: number | null;
  otherTp: number | null;
}

const PAUSED_TRADING_TOOLTIP = 'Simulated trading is only available while replay is playing';
const RIGHT_PRICE_SCALE_GUTTER_PX = 68;
const EDGE_CLIP_PADDING_PX = 12;

const PENDING_TYPE_LABEL: Record<SimulatedPendingOrderType, string> = {
  BUY_LIMIT: 'BUY LIMIT',
  SELL_LIMIT: 'SELL LIMIT',
  BUY_STOP: 'BUY STOP',
  SELL_STOP: 'SELL STOP',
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

const formatVolumeCompact = (volume: number): string => {
  if (!Number.isFinite(volume)) return '0';
  return Number(volume.toFixed(4)).toString();
};

const formatSignedPnL = (pnl: number, currency: string, currencyDigits: number): string => {
  const safe = Number.isFinite(pnl) ? pnl : 0;
  const formatted = formatAccountAmount(Math.abs(safe), currencyDigits);
  const sign = safe > 0 ? '+' : safe < 0 ? '-' : '';
  const prefix = currency === 'USD' ? '$' : '';
  const suffix = currency === 'USD' ? '' : ` ${currency}`;
  return `${sign}${prefix}${formatted}${suffix}`;
};

const stopChartEvent = (event: React.SyntheticEvent): void => {
  event.stopPropagation();
};

export const ReplayTradeOverlays: React.FC<ReplayTradeOverlaysProps> = ({
  panelId,
  chart,
  series,
  containerRef,
  dataRevision,
}) => {
  const tr = useUiTranslation();
  const tradingEnabled = isReplayTradingEnabled();

  const activePanelId = useReplayStore((s) => (tradingEnabled ? s.activePanelId : null));
  const status = useReplayStore((s) => (tradingEnabled ? s.status : 'idle'));
  const simPositions = useReplayStore((s) => (tradingEnabled ? s.simPositions : EMPTY_POSITIONS));
  const simPendingOrders = useReplayStore((s) => (tradingEnabled ? s.simPendingOrders : EMPTY_PENDING_ORDERS));
  const simMetrics = useReplayStore((s) => (tradingEnabled ? s.simMetrics : null));
  const simSymbolSnapshot = useReplayStore((s) => (tradingEnabled ? s.simSymbolSnapshot : null));
  const simRevision = useReplayStore((s) => (tradingEnabled ? s.simRevision : 0));

  const simClosePosition = useReplayStore((s) => s.simClosePosition);
  const simModifyPosition = useReplayStore((s) => s.simModifyPosition);
  const simCancelPendingOrder = useReplayStore((s) => s.simCancelPendingOrder);

  const isActive = (
    tradingEnabled
    && activePanelId === panelId
    && status !== 'idle'
    && status !== 'selecting'
    && chart !== null
    && series !== null
  );

  const hasLines = simPositions.length > 0 || simPendingOrders.length > 0;
  const tradingAllowed = status === 'playing' || REPLAY_ALLOW_TRADING_WHILE_PAUSED;
  const pausedTooltip = tr(PAUSED_TRADING_TOOLTIP);

  const [projectionTick, setProjectionTick] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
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
      if (measuredHeight > 0) {
        setContainerHeight((prev) => (prev === measuredHeight ? prev : measuredHeight));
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
    if (!isActive || !hasLines) return;
    scheduleProjection();
  }, [dataRevision, hasLines, isActive, scheduleProjection, simRevision]);

  // Global pointer listeners while dragging a simulated SL or TP line vertically.
  useEffect(() => {
    if (!isDragging || !series) return;

    const handlePointerMove = (event: PointerEvent) => {
      const container = containerRef.current;
      const activeDrag = dragRef.current;
      if (!container || !activeDrag) return;
      const rect = container.getBoundingClientRect();
      const relY = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
      const rawPrice = series.coordinateToPrice(relY);
      if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice <= 0) return;
      const rounded = Number(rawPrice.toFixed(activeDrag.digits));
      const updatedDrag: ActiveDragState = { ...activeDrag, currentPrice: rounded };
      dragRef.current = updatedDrag;
      setDragState(updatedDrag);
    };

    const commitDrag = () => {
      const activeDrag = dragRef.current;
      dragRef.current = null;
      setDragState(null);
      if (!activeDrag) return;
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

  const toY = useCallback((price: number | null | undefined): number | null => {
    if (!series || price === null || price === undefined || !Number.isFinite(price) || price <= 0) {
      return null;
    }
    try {
      const coord = series.priceToCoordinate(price);
      if (coord === null || !Number.isFinite(coord)) return null;
      if (
        containerHeight > 0
        && (coord < -EDGE_CLIP_PADDING_PX || coord > containerHeight + EDGE_CLIP_PADDING_PX)
      ) {
        return null;
      }
      return Number(coord);
    } catch {
      return null;
    }
  }, [containerHeight, series]);

  const currency = simMetrics?.currency ?? simSymbolSnapshot?.accountCurrency ?? 'USD';
  const currencyDigits = useMemo(
    () => resolveAccountCurrencyDigits({ currency }),
    [currency],
  );

  // Depend on projectionTick/dataRevision/simRevision so coordinates refresh cleanly.
  const projected = useMemo(() => {
    void projectionTick;
    void dataRevision;
    void simRevision;

    if (!isActive || !hasLines) {
      return { positions: [], pending: [] };
    }

    const projectedPositions = simPositions.map((pos) => {
      const slDrag = effectiveDragState
        && effectiveDragState.positionId === pos.id
        && effectiveDragState.kind === 'sl'
        ? effectiveDragState.currentPrice
        : null;
      const tpDrag = effectiveDragState
        && effectiveDragState.positionId === pos.id
        && effectiveDragState.kind === 'tp'
        ? effectiveDragState.currentPrice
        : null;

      const slPrice = slDrag ?? pos.sl;
      const tpPrice = tpDrag ?? pos.tp;

      return {
        position: pos,
        entryY: toY(pos.openPrice),
        slPrice,
        slY: toY(slPrice),
        isDraggingSl: slDrag !== null,
        tpPrice,
        tpY: toY(tpPrice),
        isDraggingTp: tpDrag !== null,
      };
    });

    const projectedPending = simPendingOrders.map((order) => ({
      order,
      entryY: toY(order.price),
      slY: toY(order.sl),
      tpY: toY(order.tp),
    }));

    return {
      positions: projectedPositions,
      pending: projectedPending,
    };
  }, [dataRevision, effectiveDragState, hasLines, isActive, projectionTick, simPendingOrders, simPositions, simRevision, toY]);

  if (!isActive || !hasLines) return null;

  const startLevelDrag = (
    event: React.PointerEvent,
    positionId: string,
    kind: 'sl' | 'tp',
    digits: number,
    initialPrice: number,
    otherSl: number | null,
    otherTp: number | null,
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

  return (
    <div
      data-testid="bar-replay-trade-overlays"
      data-panel-id={panelId}
      className="absolute inset-0 overflow-hidden select-none"
      style={{
        pointerEvents: 'none',
        zIndex: 20,
        fontFamily: 'var(--font-sans)',
      }}
    >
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
        const sideColor = isBuy ? 'var(--color-profit)' : 'var(--color-loss)';
        const pnlPositive = position.unrealizedPnL >= 0;
        const pnlColor = pnlPositive ? 'var(--color-profit)' : 'var(--color-loss)';
        const pnlText = formatSignedPnL(position.unrealizedPnL, currency, currencyDigits);

        return (
          <React.Fragment key={position.id}>
            {/* Entry Line & [SIM] Position Pill */}
            {entryY !== null && (
              <div
                data-testid={`replay-overlay-pos-${position.id}`}
                className="absolute left-0 right-0"
                style={{
                  top: `${Math.round(entryY)}px`,
                  pointerEvents: 'none',
                }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: `1px dashed ${sideColor}`,
                    opacity: 0.9,
                    pointerEvents: 'none',
                  }}
                />
                <div
                  className="absolute flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap -translate-y-1/2"
                  style={{
                    right: `${RIGHT_PRICE_SCALE_GUTTER_PX}px`,
                    top: 0,
                    pointerEvents: 'auto',
                    backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
                    border: `1px solid ${sideColor}`,
                    color: 'var(--ctx-text, var(--text-primary))',
                    boxShadow: 'var(--shadow-sm)',
                  }}
                  onPointerDown={stopChartEvent}
                  onMouseDown={stopChartEvent}
                  onClick={stopChartEvent}
                >
                  <span
                    className="px-1 rounded text-[9px] font-bold uppercase tracking-wider"
                    style={{
                      backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.2))',
                      color: 'var(--color-warning, #c9963a)',
                    }}
                  >
                    [SIM]
                  </span>
                  <span style={{ color: sideColor }}>
                    {tr(position.side)} {formatVolumeCompact(position.volume)}
                  </span>
                  <span
                    className="font-mono tabular-nums font-bold"
                    style={{ color: pnlColor }}
                  >
                    {pnlText}
                  </span>
                  <button
                    type="button"
                    data-testid={`replay-overlay-close-pos-${position.id}`}
                    disabled={!tradingAllowed}
                    title={tradingAllowed ? tr('Close simulated position') : pausedTooltip}
                    aria-label={tr('Close simulated position')}
                    onClick={(event) => handleClosePosition(event, position.id)}
                    className="ml-0.5 p-0.5 rounded inline-flex items-center justify-center transition-opacity hover:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-tertiary)',
                      color: 'var(--text-primary)',
                      border: 'none',
                    }}
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {/* Simulated Stop Loss Line & Draggable [SIM SL] Pill */}
            {slY !== null && slPrice !== null && (
              <div
                data-testid={`replay-overlay-sl-${position.id}`}
                className="absolute left-0 right-0"
                style={{
                  top: `${Math.round(slY)}px`,
                  pointerEvents: 'none',
                  zIndex: isDraggingSl ? 30 : 21,
                }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: isDraggingSl
                      ? '1.5px solid var(--color-loss)'
                      : '1px dashed var(--color-loss)',
                    opacity: isDraggingSl ? 1 : 0.85,
                    pointerEvents: 'none',
                  }}
                />
                <div
                  data-testid={`replay-overlay-sl-handle-${position.id}`}
                  className="absolute flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap -translate-y-1/2"
                  title={tradingAllowed ? tr('Drag vertically to modify simulated SL') : pausedTooltip}
                  style={{
                    right: `${RIGHT_PRICE_SCALE_GUTTER_PX}px`,
                    top: 0,
                    pointerEvents: 'auto',
                    cursor: tradingAllowed ? 'ns-resize' : 'not-allowed',
                    backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
                    border: '1px solid var(--color-loss)',
                    color: 'var(--color-loss)',
                    boxShadow: isDraggingSl ? 'var(--shadow-md)' : 'var(--shadow-sm)',
                  }}
                  onPointerDown={(event) => startLevelDrag(
                    event,
                    position.id,
                    'sl',
                    position.digits,
                    slPrice,
                    position.sl,
                    position.tp,
                  )}
                  onMouseDown={stopChartEvent}
                  onClick={stopChartEvent}
                >
                  <GripVertical className="w-3 h-3 opacity-75" aria-hidden="true" />
                  <span>[SIM SL]</span>
                  <span className="font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {formatPriceFixed(slPrice, position.digits)}
                  </span>
                  <button
                    type="button"
                    disabled={!tradingAllowed}
                    title={tradingAllowed ? tr('Remove simulated SL') : pausedTooltip}
                    aria-label={tr('Remove simulated SL')}
                    onPointerDown={stopChartEvent}
                    onClick={(event) => handleClearLevel(event, position.id, 'sl', position.sl, position.tp)}
                    className="ml-0.5 p-0.5 rounded inline-flex items-center justify-center hover:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-tertiary)',
                      color: 'var(--text-secondary)',
                      border: 'none',
                    }}
                  >
                    <X className="w-2.5 h-2.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {/* Simulated Take Profit Line & Draggable [SIM TP] Pill */}
            {tpY !== null && tpPrice !== null && (
              <div
                data-testid={`replay-overlay-tp-${position.id}`}
                className="absolute left-0 right-0"
                style={{
                  top: `${Math.round(tpY)}px`,
                  pointerEvents: 'none',
                  zIndex: isDraggingTp ? 30 : 21,
                }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: isDraggingTp
                      ? '1.5px solid var(--color-profit)'
                      : '1px dashed var(--color-profit)',
                    opacity: isDraggingTp ? 1 : 0.85,
                    pointerEvents: 'none',
                  }}
                />
                <div
                  data-testid={`replay-overlay-tp-handle-${position.id}`}
                  className="absolute flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap -translate-y-1/2"
                  title={tradingAllowed ? tr('Drag vertically to modify simulated TP') : pausedTooltip}
                  style={{
                    right: `${RIGHT_PRICE_SCALE_GUTTER_PX}px`,
                    top: 0,
                    pointerEvents: 'auto',
                    cursor: tradingAllowed ? 'ns-resize' : 'not-allowed',
                    backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
                    border: '1px solid var(--color-profit)',
                    color: 'var(--color-profit)',
                    boxShadow: isDraggingTp ? 'var(--shadow-md)' : 'var(--shadow-sm)',
                  }}
                  onPointerDown={(event) => startLevelDrag(
                    event,
                    position.id,
                    'tp',
                    position.digits,
                    tpPrice,
                    position.sl,
                    position.tp,
                  )}
                  onMouseDown={stopChartEvent}
                  onClick={stopChartEvent}
                >
                  <GripVertical className="w-3 h-3 opacity-75" aria-hidden="true" />
                  <span>[SIM TP]</span>
                  <span className="font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {formatPriceFixed(tpPrice, position.digits)}
                  </span>
                  <button
                    type="button"
                    disabled={!tradingAllowed}
                    title={tradingAllowed ? tr('Remove simulated TP') : pausedTooltip}
                    aria-label={tr('Remove simulated TP')}
                    onPointerDown={stopChartEvent}
                    onClick={(event) => handleClearLevel(event, position.id, 'tp', position.sl, position.tp)}
                    className="ml-0.5 p-0.5 rounded inline-flex items-center justify-center hover:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-tertiary)',
                      color: 'var(--text-secondary)',
                      border: 'none',
                    }}
                  >
                    <X className="w-2.5 h-2.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* Pending Simulated Orders */}
      {projected.pending.map(({ order, entryY, slY, tpY }) => {
        const accentColor = order.side === 'BUY'
          ? 'var(--drawing-tool-accent)'
          : 'var(--color-warning, #c9963a)';
        const typeLabel = PENDING_TYPE_LABEL[order.type] ?? order.type;

        return (
          <React.Fragment key={order.id}>
            {entryY !== null && (
              <div
                data-testid={`replay-overlay-order-${order.id}`}
                className="absolute left-0 right-0"
                style={{
                  top: `${Math.round(entryY)}px`,
                  pointerEvents: 'none',
                }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: `1px dashed ${accentColor}`,
                    opacity: 0.85,
                    pointerEvents: 'none',
                  }}
                />
                <div
                  className="absolute flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap -translate-y-1/2"
                  style={{
                    right: `${RIGHT_PRICE_SCALE_GUTTER_PX}px`,
                    top: 0,
                    pointerEvents: 'auto',
                    backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
                    border: `1px solid ${accentColor}`,
                    color: 'var(--ctx-text, var(--text-primary))',
                    boxShadow: 'var(--shadow-sm)',
                  }}
                  onPointerDown={stopChartEvent}
                  onMouseDown={stopChartEvent}
                  onClick={stopChartEvent}
                >
                  <span
                    className="px-1 rounded text-[9px] font-bold uppercase tracking-wider"
                    style={{
                      backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.2))',
                      color: 'var(--color-warning, #c9963a)',
                    }}
                  >
                    [SIM]
                  </span>
                  <span style={{ color: accentColor }}>
                    {tr(typeLabel)} {formatVolumeCompact(order.volume)}
                  </span>
                  <span className="font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    @ {formatPriceFixed(order.price, order.digits)}
                  </span>
                  <button
                    type="button"
                    data-testid={`replay-overlay-cancel-order-${order.id}`}
                    disabled={!tradingAllowed}
                    title={tradingAllowed ? tr('Cancel simulated pending order') : pausedTooltip}
                    aria-label={tr('Cancel simulated pending order')}
                    onClick={(event) => handleCancelOrder(event, order.id)}
                    className="ml-0.5 p-0.5 rounded inline-flex items-center justify-center transition-opacity hover:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-tertiary)',
                      color: 'var(--text-primary)',
                      border: 'none',
                    }}
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {/* Subtle reference SL/TP lines for pending orders if set */}
            {slY !== null && order.sl !== null && (
              <div
                className="absolute left-0 right-0"
                style={{ top: `${Math.round(slY)}px`, pointerEvents: 'none' }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: '1px dotted var(--color-loss)',
                    opacity: 0.55,
                    pointerEvents: 'none',
                  }}
                />
              </div>
            )}
            {tpY !== null && order.tp !== null && (
              <div
                className="absolute left-0 right-0"
                style={{ top: `${Math.round(tpY)}px`, pointerEvents: 'none' }}
              >
                <div
                  className="w-full"
                  style={{
                    borderTop: '1px dotted var(--color-profit)',
                    opacity: 0.55,
                    pointerEvents: 'none',
                  }}
                />
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* Transient Error Toast inside overlay if SL/TP drag or close is rejected */}
      {overlayError && (
        <div
          role="alert"
          className="absolute bottom-3 right-[76px] px-2.5 py-1 rounded text-[11px] font-medium"
          style={{
            pointerEvents: 'none',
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
