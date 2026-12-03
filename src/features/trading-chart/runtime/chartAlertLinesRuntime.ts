import { useEffect, useRef, type RefObject } from 'react';
import type { Coordinate, IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import { publishOrderFeedback } from '../../../app/trading/orderFeedback';
import { isTrendDrawingInputActive } from '../../../drawing-tools/drawingInteractionPriority';
import { replacePriceAlert, type ServerAlertCondition, type ServerPriceAlert } from '../../../services/alertsService';
import {
  getCommittedBrokerAccountSessionScope,
  getCommittedBrokerAccountSessionScopeKey,
  onCommittedBrokerAccountSessionScopeChange,
} from '../../../services/brokerSession';
import { isReadOnlyAccountSession, useIsReadOnlySession } from '../../../services/readOnlySession';
import {
  getAlertsForSymbol,
  recordReplacedServerAlert,
  subscribeServerAlertMonitor,
} from '../../../services/serverPriceAlertMonitor';
import { useAppStore } from '../../../store/useAppStore';
import { formatPrice } from '../../../utils/symbolUtils';
import { normalizeTradeLevelDragPrice } from '../../../utils/tradeLevelDrag';
import { feedbackLabel, feedbackValue } from '../../../utils/uiFeedback';
import { TRADING_VIEW_HANDLE_SCALE, TRADING_VIEW_HANDLE_SCROLL } from './chartInteractionOptions';

const ALERT_DRAG_MIN_PX = 3;
const ALERT_HIT_AREA_HEIGHT_PX = 14;
const DEFAULT_PRICE_SCALE_WIDTH_PX = 52;

const CONDITION_LABELS: Record<ServerAlertCondition, 'Above' | 'Below' | 'Cross'> = {
  above: 'Above',
  below: 'Below',
  cross: 'Cross',
};

const BELL_ICON_SVG =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="display:block;flex:0 0 auto">'
  + '<path d="M8 1.75a3.75 3.75 0 0 0-3.75 3.75v2.3c0 .62-.2 1.22-.58 1.71l-.78 1.02A.5.5 0 0 0 3.29 11.35h9.42a.5.5 0 0 0 .4-.82l-.78-1.02a2.8 2.8 0 0 1-.58-1.71V5.5A3.75 3.75 0 0 0 8 1.75Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>'
  + '<path d="M6.4 12.6a1.7 1.7 0 0 0 3.2 0" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>'
  + '</svg>';

export interface ChartAlertLinesConfig {
  symbol: string;
  scopeKey: string;
  digits: number | null;
  isActive: boolean;
  isReadOnly: boolean;
}

export interface CreateChartAlertLinesRuntimeOptions {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<SeriesType> | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  overlayRef: RefObject<HTMLDivElement | null>;
  symbol: string;
  scopeKey: string;
  digits: number | null;
  isActive?: boolean;
  isReadOnly?: boolean;
  isChartSurfaceLight?: () => boolean;
  tr: <T>(source: T, values?: Record<string, unknown>) => T;
}

export interface ChartAlertLinesController {
  reconcile: () => void;
  relayout: () => void;
  updateConfig: (next: Partial<ChartAlertLinesConfig>, nextTr?: <T>(source: T, values?: Record<string, unknown>) => T) => void;
  dispose: () => void;
}

interface AlertLinePalette {
  lineColor: string;
  pillBackground: string;
  pillBorder: string;
  pillText: string;
  pillShadow: string;
}

interface AlertLineDomEntry {
  alert: ServerPriceAlert;
  displayPrice: number;
  line: HTMLDivElement;
  hitArea: HTMLDivElement;
  pill: HTMLDivElement;
  labelSpan: HTMLSpanElement;
  lastTop: string;
  lastRight: string;
  lastDisplay: string;
  lastPillRight: string;
}

interface ActiveAlertDragState {
  alert: ServerPriceAlert;
  entry: AlertLineDomEntry;
  gestureKind: 'pointer' | 'mouse';
  pointerId: number | null;
  startY: number;
  startPrice: number;
  currentPrice: number;
  didDrag: boolean;
  restoreScroll: unknown;
  restoreScale: unknown;
  prevRootCursor: string;
  prevContainerCursor: string;
  prevBodyCursor: string;
  prevUserSelect: string;
  capturedElement: HTMLElement | null;
}

const getAlertLinePalette = (lightSurface: boolean): AlertLinePalette => (
  lightSurface
    ? {
        lineColor: '#d97706',
        pillBackground: 'rgba(255, 251, 235, 0.96)',
        pillBorder: '#d97706',
        pillText: '#92400e',
        pillShadow: '0 1px 4px rgba(180, 83, 9, 0.14)',
      }
    : {
        lineColor: '#f59e0b',
        pillBackground: 'rgba(24, 24, 27, 0.92)',
        pillBorder: '#f59e0b',
        pillText: '#fde68a',
        pillShadow: '0 2px 6px rgba(0, 0, 0, 0.45)',
      }
);

export const getActiveChartPriceAlerts = (scopeKey: string, symbol: string): ServerPriceAlert[] => {
  if (!scopeKey.startsWith('auth:') || !symbol.trim()) return [];
  return getAlertsForSymbol(scopeKey, symbol).filter(
    (alert) => alert.source !== 'time'
      && Number.isFinite(alert.price)
      && alert.price > 0
      && !alert.triggered
      && !alert.expired
      && alert.enabled !== false,
  );
};

export const createChartAlertLinesRuntime = ({
  chartRef,
  seriesRef,
  containerRef,
  overlayRef,
  symbol: initialSymbol,
  scopeKey: initialScopeKey,
  digits: initialDigits,
  isActive: initialIsActive = true,
  isReadOnly: initialIsReadOnly = false,
  isChartSurfaceLight = () => false,
  tr: initialTr,
}: CreateChartAlertLinesRuntimeOptions): ChartAlertLinesController => {
  let symbol = initialSymbol;
  let scopeKey = initialScopeKey;
  let digits = initialDigits;
  let isActive = initialIsActive;
  let isReadOnly = initialIsReadOnly;
  let tr = initialTr;
  let disposed = false;

  const entries = new Map<number, AlertLineDomEntry>();
  const pendingCommitIds = new Set<number>();
  let dragState: ActiveAlertDragState | null = null;
  let lastReconcileSignature = '';
  let lastRelayoutLightSurface = isChartSurfaceLight();
  let lastRelayoutReadOnly = isReadOnly || isReadOnlyAccountSession();

  const getInteractionHost = (): HTMLElement | null => (
    overlayRef.current?.parentElement ?? overlayRef.current
  );

  const resolveEffectiveReadOnly = (): boolean => isReadOnly || isReadOnlyAccountSession();

  const resolvePriceScaleWidth = (): number => {
    const series = seriesRef.current;
    const chart = chartRef.current;
    const seriesScaleWidth = series?.priceScale?.()?.width?.();
    if (typeof seriesScaleWidth === 'number' && Number.isFinite(seriesScaleWidth) && seriesScaleWidth >= 0) {
      return seriesScaleWidth;
    }
    const chartScaleWidth = chart?.priceScale?.('right')?.width?.();
    if (typeof chartScaleWidth === 'number' && Number.isFinite(chartScaleWidth) && chartScaleWidth >= 0) {
      return chartScaleWidth;
    }
    return DEFAULT_PRICE_SCALE_WIDTH_PX;
  };

  const resolveChartHeight = (): number => {
    const container = containerRef.current;
    if (!container) return 0;
    return container.clientHeight || container.offsetHeight || container.getBoundingClientRect?.().height || 0;
  };

  const resolvePlotHeight = (chartHeight: number): number => {
    if (chartHeight <= 0) return 0;
    const chart = chartRef.current;
    const timeScaleHeight = chart?.timeScale?.()?.height?.();
    return Math.max(0, chartHeight - (typeof timeScaleHeight === 'number' && Number.isFinite(timeScaleHeight) ? timeScaleHeight : 0));
  };

  const formatPillLabel = (alert: ServerPriceAlert, price: number): string => {
    const conditionText = tr(CONDITION_LABELS[alert.condition] ?? 'Above');
    const priceText = formatPrice(price, digits);
    return `${tr('Alert')}: ${conditionText} ${priceText}`;
  };

  const applyEntryThemeAndCursor = (entry: AlertLineDomEntry, readOnlyNow: boolean, lightSurface: boolean): void => {
    const palette = getAlertLinePalette(lightSurface);
    entry.line.style.borderTopColor = palette.lineColor;
    entry.pill.style.background = palette.pillBackground;
    entry.pill.style.borderColor = palette.pillBorder;
    entry.pill.style.color = palette.pillText;
    entry.pill.style.boxShadow = palette.pillShadow;
    entry.pill.style.cursor = readOnlyNow ? 'default' : 'ns-resize';
    entry.hitArea.style.cursor = readOnlyNow ? 'default' : 'ns-resize';
    entry.pill.setAttribute('aria-disabled', readOnlyNow ? 'true' : 'false');
    if (readOnlyNow) {
      entry.pill.dataset.readonly = 'true';
    } else {
      delete entry.pill.dataset.readonly;
    }
  };

  const updateEntryContent = (entry: AlertLineDomEntry): void => {
    const labelText = formatPillLabel(entry.alert, entry.displayPrice);
    entry.labelSpan.textContent = labelText;
    const fullLabel = entry.alert.message?.trim()
      ? `${labelText} — ${entry.alert.message.trim()}`
      : labelText;
    const readOnlyNow = resolveEffectiveReadOnly();
    entry.pill.title = readOnlyNow ? `${fullLabel} (${tr('Read-only investor session')})` : fullLabel;
    entry.pill.setAttribute('aria-label', fullLabel);
    entry.hitArea.setAttribute('aria-label', fullLabel);
    entry.line.dataset.alertId = String(entry.alert.id);
    entry.line.dataset.alertPrice = String(entry.displayPrice);
    entry.hitArea.dataset.alertId = String(entry.alert.id);
    entry.hitArea.dataset.alertPrice = String(entry.displayPrice);
    entry.pill.dataset.alertId = String(entry.alert.id);
    entry.pill.dataset.alertPrice = String(entry.displayPrice);
    entry.pill.dataset.alertCondition = entry.alert.condition;
    if (!pendingCommitIds.has(entry.alert.id)) {
      entry.pill.style.opacity = '';
      delete entry.pill.dataset.saving;
    }
    applyEntryThemeAndCursor(entry, readOnlyNow, isChartSurfaceLight());
  };

  const setEntryPosition = (
    entry: AlertLineDomEntry,
    drawY: number | null,
    priceScaleWidth: number,
  ): void => {
    if (drawY === null) {
      if (entry.lastDisplay !== 'none') {
        entry.lastDisplay = 'none';
        entry.line.style.display = 'none';
        entry.hitArea.style.display = 'none';
        entry.pill.style.display = 'none';
      }
      return;
    }

    const snappedY = Math.round(drawY);
    const topStr = `${snappedY}px`;
    const lineRightStr = `${priceScaleWidth}px`;
    const pillRightStr = `${priceScaleWidth + 12}px`;

    if (entry.lastDisplay !== 'visible') {
      entry.lastDisplay = 'visible';
      entry.line.style.display = 'block';
      entry.hitArea.style.display = 'block';
      entry.pill.style.display = 'inline-flex';
    }
    if (entry.lastTop !== topStr) {
      entry.lastTop = topStr;
      entry.line.style.top = topStr;
      entry.hitArea.style.top = topStr;
      entry.pill.style.top = topStr;
    }
    if (entry.lastRight !== lineRightStr) {
      entry.lastRight = lineRightStr;
      entry.line.style.right = lineRightStr;
      entry.hitArea.style.right = lineRightStr;
    }
    if (entry.lastPillRight !== pillRightStr) {
      entry.lastPillRight = pillRightStr;
      entry.pill.style.right = pillRightStr;
    }
  };

  const removeEntryDom = (entry: AlertLineDomEntry): void => {
    entry.line.remove();
    entry.hitArea.remove();
    entry.pill.remove();
  };

  const clearAllEntries = (): void => {
    entries.forEach(removeEntryDom);
    entries.clear();
  };

  const getChartY = (clientY: number): number => {
    const rect = containerRef.current?.getBoundingClientRect?.();
    return rect ? clientY - rect.top : clientY;
  };

  const cleanupActiveDrag = (state: ActiveAlertDragState): void => {
    window.removeEventListener('pointermove', handleWindowPointerMove, true);
    window.removeEventListener('pointerup', handleWindowPointerUp, true);
    window.removeEventListener('pointercancel', handleWindowPointerCancel, true);
    window.removeEventListener('mousemove', handleWindowMouseMove, true);
    window.removeEventListener('mouseup', handleWindowMouseUp, true);
    window.removeEventListener('blur', handleWindowBlur);

    if (state.capturedElement && state.pointerId !== null) {
      try {
        if (state.capturedElement.hasPointerCapture?.(state.pointerId)) {
          state.capturedElement.releasePointerCapture(state.pointerId);
        }
      } catch {
        // Ignore already-released pointer capture.
      }
    }

    const host = getInteractionHost();
    const container = containerRef.current;
    if (host) host.style.cursor = state.prevRootCursor;
    if (container) container.style.cursor = state.prevContainerCursor;
    document.body.style.cursor = state.prevBodyCursor;
    document.body.style.userSelect = state.prevUserSelect;

    try {
      chartRef.current?.applyOptions?.({
        handleScroll: state.restoreScroll as never,
        handleScale: state.restoreScale as never,
      });
    } catch {
      // Ignore if chart was disposed during drag.
    }
  };

  const handleDragMove = (clientY: number): void => {
    if (!dragState || disposed) return;
    const series = seriesRef.current;
    if (!series) return;

    const y = getChartY(clientY);
    if (!dragState.didDrag && Math.abs(y - dragState.startY) >= ALERT_DRAG_MIN_PX) {
      dragState.didDrag = true;
    }
    if (!dragState.didDrag) return;

    const rawPrice = series.coordinateToPrice(y as Coordinate);
    if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice <= 0) return;

    const snappedPrice = normalizeTradeLevelDragPrice(rawPrice, digits);
    if (!Number.isFinite(snappedPrice) || snappedPrice <= 0) return;

    dragState.currentPrice = snappedPrice;
    dragState.entry.displayPrice = snappedPrice;
    dragState.entry.labelSpan.textContent = formatPillLabel(dragState.alert, snappedPrice);
    dragState.entry.line.dataset.alertPrice = String(snappedPrice);
    dragState.entry.hitArea.dataset.alertPrice = String(snappedPrice);
    dragState.entry.pill.dataset.alertPrice = String(snappedPrice);

    const snappedY = series.priceToCoordinate(snappedPrice);
    const drawY = snappedY !== null && Number.isFinite(snappedY) ? (snappedY as number) : y;
    setEntryPosition(dragState.entry, drawY, resolvePriceScaleWidth());
  };

  const revertDraggedEntry = (entry: AlertLineDomEntry, originalPrice: number): void => {
    entry.displayPrice = originalPrice;
    updateEntryContent(entry);
    relayout();
  };

  const finishDrag = (commit: boolean): void => {
    const state = dragState;
    if (!state) return;
    dragState = null;
    cleanupActiveDrag(state);

    const { entry, alert: originalAlert, didDrag, currentPrice, startPrice } = state;
    if (!commit || !didDrag || currentPrice === startPrice || !(currentPrice > 0)) {
      revertDraggedEntry(entry, originalAlert.price);
      return;
    }

    if (resolveEffectiveReadOnly()) {
      revertDraggedEntry(entry, originalAlert.price);
      return;
    }

    const capturedScope = scopeKey;
    pendingCommitIds.add(originalAlert.id);
    entry.displayPrice = currentPrice;
    entry.pill.style.opacity = '0.78';
    entry.pill.dataset.saving = 'true';

    void replacePriceAlert(originalAlert.id, {
      symbol: originalAlert.symbol,
      condition: originalAlert.condition,
      price: currentPrice,
      ...(originalAlert.message ? { message: originalAlert.message } : {}),
    }).then(({ created }) => {
      pendingCommitIds.delete(originalAlert.id);
      if (disposed) return;
      recordReplacedServerAlert(capturedScope, originalAlert.id, created);
    }).catch((error: unknown) => {
      pendingCommitIds.delete(originalAlert.id);
      if (disposed) return;
      const liveEntry = entries.get(originalAlert.id);
      if (liveEntry) {
        revertDraggedEntry(liveEntry, originalAlert.price);
      }
      const message = error instanceof Error && error.message
        ? error.message
        : tr('Failed to update price alert');
      publishOrderFeedback([
        feedbackLabel(tr('Alert')),
        feedbackValue(`: ${message}`),
      ], 'error');
    });
  };

  function handleWindowPointerMove(event: PointerEvent): void {
    if (!dragState || dragState.gestureKind !== 'pointer') return;
    if (dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    handleDragMove(event.clientY);
  }

  function handleWindowPointerUp(event: PointerEvent): void {
    if (!dragState || dragState.gestureKind !== 'pointer') return;
    if (dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    finishDrag(true);
  }

  function handleWindowPointerCancel(event: PointerEvent): void {
    if (!dragState || dragState.gestureKind !== 'pointer') return;
    if (dragState.pointerId !== null && event.pointerId !== dragState.pointerId) return;
    finishDrag(false);
  }

  function handleWindowMouseMove(event: MouseEvent): void {
    if (!dragState || dragState.gestureKind !== 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    handleDragMove(event.clientY);
  }

  function handleWindowMouseUp(event: MouseEvent): void {
    if (!dragState || dragState.gestureKind !== 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    finishDrag(true);
  }

  function handleWindowBlur(): void {
    if (!dragState) return;
    finishDrag(false);
  }

  const startDrag = (
    entry: AlertLineDomEntry,
    gestureKind: 'pointer' | 'mouse',
    clientY: number,
    pointerId: number | null,
    targetElement: HTMLElement,
  ): boolean => {
    if (disposed || !isActive || dragState) return false;
    if (resolveEffectiveReadOnly()) return false;
    if (pendingCommitIds.has(entry.alert.id)) return false;
    const container = containerRef.current;
    if (container && isTrendDrawingInputActive(container)) return false;
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return false;

    const prevOptions = typeof chart.options === 'function' ? chart.options() : undefined;
    const restoreScroll = prevOptions?.handleScroll ?? TRADING_VIEW_HANDLE_SCROLL;
    const restoreScale = prevOptions?.handleScale ?? TRADING_VIEW_HANDLE_SCALE;
    chart.applyOptions?.({ handleScroll: false, handleScale: false });

    const host = getInteractionHost();
    const prevRootCursor = host?.style.cursor ?? '';
    const prevContainerCursor = container?.style.cursor ?? '';
    const prevBodyCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    if (host) host.style.cursor = 'ns-resize';
    if (container) container.style.cursor = 'ns-resize';
    document.body.style.cursor = 'ns-resize';
    document.body.style.userSelect = 'none';

    let capturedElement: HTMLElement | null = null;
    if (gestureKind === 'pointer' && pointerId !== null) {
      try {
        targetElement.setPointerCapture?.(pointerId);
        capturedElement = targetElement;
      } catch {
        capturedElement = null;
      }
    }

    dragState = {
      alert: entry.alert,
      entry,
      gestureKind,
      pointerId,
      startY: getChartY(clientY),
      startPrice: entry.alert.price,
      currentPrice: entry.alert.price,
      didDrag: false,
      restoreScroll,
      restoreScale,
      prevRootCursor,
      prevContainerCursor,
      prevBodyCursor,
      prevUserSelect,
      capturedElement,
    };

    if (gestureKind === 'pointer') {
      window.addEventListener('pointermove', handleWindowPointerMove, true);
      window.addEventListener('pointerup', handleWindowPointerUp, true);
      window.addEventListener('pointercancel', handleWindowPointerCancel, true);
    } else {
      window.addEventListener('mousemove', handleWindowMouseMove, true);
      window.addEventListener('mouseup', handleWindowMouseUp, true);
    }
    window.addEventListener('blur', handleWindowBlur);
    return true;
  };

  const createEntryDom = (alert: ServerPriceAlert): AlertLineDomEntry => {
    const line = document.createElement('div');
    line.className = 'rtx-chart-alert-line';
    line.style.cssText = 'position:absolute;display:none;left:0;top:0;height:0;border-top:1px dashed #f59e0b;opacity:0.9;z-index:12;pointer-events:none;';

    const hitArea = document.createElement('div');
    hitArea.className = 'rtx-chart-alert-hit-area';
    hitArea.style.cssText = `position:absolute;display:none;left:0;top:0;height:${ALERT_HIT_AREA_HEIGHT_PX}px;transform:translateY(-50%);z-index:14;pointer-events:auto;background:transparent;touch-action:none;`;

    const pill = document.createElement('div');
    pill.className = 'rtx-chart-alert-pill';
    pill.setAttribute('role', 'button');
    pill.tabIndex = -1;
    pill.style.cssText = 'position:absolute;display:none;top:0;align-items:center;gap:4px;padding:1px 6px;border:1px solid #f59e0b;border-radius:3px;font-size:var(--rtx-ui-font-size, 11px);font-family:Consolas,"Courier New",monospace;font-weight:500;line-height:14px;white-space:nowrap;z-index:20;pointer-events:auto;transform:translateY(-50%);touch-action:none;user-select:none;';
    pill.innerHTML = BELL_ICON_SVG;

    const labelSpan = document.createElement('span');
    labelSpan.className = 'rtx-chart-alert-pill__label';
    pill.appendChild(labelSpan);

    const entry: AlertLineDomEntry = {
      alert,
      displayPrice: alert.price,
      line,
      hitArea,
      pill,
      labelSpan,
      lastTop: '',
      lastRight: '',
      lastDisplay: 'none',
      lastPillRight: '',
    };

    const bindDragTarget = (target: HTMLElement) => {
      target.addEventListener('pointerdown', (event: PointerEvent) => {
        if (event.button !== 0) return;
        if (startDrag(entry, 'pointer', event.clientY, event.pointerId, target)) {
          event.preventDefault();
          event.stopPropagation();
        }
      });
      target.addEventListener('mousedown', (event: MouseEvent) => {
        if (event.button !== 0 || dragState) return;
        if (startDrag(entry, 'mouse', event.clientY, null, target)) {
          event.preventDefault();
          event.stopPropagation();
        }
      });
    };

    bindDragTarget(hitArea);
    bindDragTarget(pill);
    updateEntryContent(entry);

    const overlayEl = overlayRef.current;
    const host = getInteractionHost();
    overlayEl?.appendChild(line);
    host?.appendChild(hitArea);
    host?.appendChild(pill);

    return entry;
  };

  const relayout = (): void => {
    if (disposed || entries.size === 0) return;
    if (!isActive) {
      entries.forEach((entry) => setEntryPosition(entry, null, 0));
      return;
    }

    const series = seriesRef.current;
    if (!series) {
      entries.forEach((entry) => setEntryPosition(entry, null, 0));
      return;
    }

    const chartHeight = resolveChartHeight();
    const plotHeight = resolvePlotHeight(chartHeight);
    const priceScaleWidth = resolvePriceScaleWidth();
    const lightSurface = isChartSurfaceLight();
    const readOnlyNow = resolveEffectiveReadOnly();
    const styleChanged = lightSurface !== lastRelayoutLightSurface || readOnlyNow !== lastRelayoutReadOnly;
    if (styleChanged) {
      lastRelayoutLightSurface = lightSurface;
      lastRelayoutReadOnly = readOnlyNow;
    }

    entries.forEach((entry) => {
      if (styleChanged) {
        applyEntryThemeAndCursor(entry, readOnlyNow, lightSurface);
      }
      if (dragState && dragState.entry === entry) return;
      const y = series.priceToCoordinate(entry.displayPrice);
      if (y === null || !Number.isFinite(y)) {
        setEntryPosition(entry, null, priceScaleWidth);
        return;
      }
      if (plotHeight > 0 && (y < -20 || y > plotHeight + 20)) {
        setEntryPosition(entry, null, priceScaleWidth);
        return;
      }
      setEntryPosition(entry, y as number, priceScaleWidth);
    });
  };

  const reconcile = (): void => {
    if (disposed) return;

    const overlayEl = overlayRef.current;
    const host = getInteractionHost();
    if (!overlayEl || !host || !isActive) {
      if (entries.size > 0) {
        clearAllEntries();
      }
      lastReconcileSignature = '';
      return;
    }

    const alerts = getActiveChartPriceAlerts(scopeKey, symbol);
    const readOnlyNow = resolveEffectiveReadOnly();
    const lightSurface = isChartSurfaceLight();
    const signature = [
      scopeKey,
      symbol.trim().toUpperCase(),
      digits ?? 'null',
      readOnlyNow ? 'ro' : 'rw',
      lightSurface ? 'light' : 'dark',
      ...alerts.map((a) => `${a.id}:${a.price}:${a.condition}:${a.source ?? ''}:${a.message}`),
    ].join('|');

    if (signature === lastReconcileSignature) {
      relayout();
      return;
    }
    lastReconcileSignature = signature;

    const nextIds = new Set(alerts.map((a) => a.id));
    for (const [id, existing] of entries.entries()) {
      if (!nextIds.has(id)) {
        if (dragState && dragState.entry === existing) {
          finishDrag(false);
        }
        removeEntryDom(existing);
        entries.delete(id);
      }
    }

    for (const alert of alerts) {
      const existing = entries.get(alert.id);
      if (existing) {
        existing.alert = alert;
        if (!dragState || dragState.entry !== existing) {
          existing.displayPrice = alert.price;
          updateEntryContent(existing);
        }
        if (!existing.line.isConnected) overlayEl.appendChild(existing.line);
        if (!existing.hitArea.isConnected) host.appendChild(existing.hitArea);
        if (!existing.pill.isConnected) host.appendChild(existing.pill);
      } else {
        entries.set(alert.id, createEntryDom(alert));
      }
    }

    relayout();
  };

  const updateConfig = (
    next: Partial<ChartAlertLinesConfig>,
    nextTr?: <T>(source: T, values?: Record<string, unknown>) => T,
  ): void => {
    if (disposed) return;
    let changed = false;
    if (next.symbol !== undefined && next.symbol !== symbol) {
      symbol = next.symbol;
      changed = true;
    }
    if (next.scopeKey !== undefined && next.scopeKey !== scopeKey) {
      scopeKey = next.scopeKey;
      changed = true;
    }
    if (next.digits !== undefined && next.digits !== digits) {
      digits = next.digits;
      changed = true;
    }
    if (next.isActive !== undefined && next.isActive !== isActive) {
      isActive = next.isActive;
      changed = true;
    }
    if (next.isReadOnly !== undefined && next.isReadOnly !== isReadOnly) {
      isReadOnly = next.isReadOnly;
      changed = true;
    }
    if (nextTr && nextTr !== tr) {
      tr = nextTr;
      lastReconcileSignature = '';
      changed = true;
    }
    if (changed) {
      if (dragState) finishDrag(false);
      reconcile();
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    if (dragState) {
      const state = dragState;
      dragState = null;
      cleanupActiveDrag(state);
    }
    disposed = true;
    pendingCommitIds.clear();
    clearAllEntries();
  };

  return {
    reconcile,
    relayout,
    updateConfig,
    dispose,
  };
};

export interface UseTradingChartAlertLinesOptions {
  chartRef: RefObject<IChartApi | null>;
  seriesRef: RefObject<ISeriesApi<SeriesType> | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  overlayRef: RefObject<HTMLDivElement | null>;
  symbol: string;
  brokerAccountSessionScope: string;
  digits: number | null;
  isActive: boolean;
  isChartSurfaceLight: () => boolean;
  tr: <T>(source: T, values?: Record<string, unknown>) => T;
  repaintAlertLinesGeometryRef: RefObject<() => void>;
}

const resolveScopeKey = (isAuthenticated: boolean, sessionScope: string): string => (
  isAuthenticated ? `auth:${sessionScope}` : 'anon'
);

export const useTradingChartAlertLines = ({
  chartRef,
  seriesRef,
  containerRef,
  overlayRef,
  symbol,
  brokerAccountSessionScope,
  digits,
  isActive,
  isChartSurfaceLight,
  tr,
  repaintAlertLinesGeometryRef,
}: UseTradingChartAlertLinesOptions): void => {
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const isReadOnly = useIsReadOnlySession();
  const scopeKey = resolveScopeKey(isAuthenticated, brokerAccountSessionScope);
  const controllerRef = useRef<ChartAlertLinesController | null>(null);

  useEffect(() => {
    const controller = createChartAlertLinesRuntime({
      chartRef,
      seriesRef,
      containerRef,
      overlayRef,
      symbol,
      scopeKey,
      digits,
      isActive,
      isReadOnly,
      isChartSurfaceLight,
      tr,
    });
    controllerRef.current = controller;

    const relayout = () => controller.relayout();
    repaintAlertLinesGeometryRef.current = relayout;
    controller.reconcile();

    const unsubscribeMonitor = subscribeServerAlertMonitor(() => {
      controller.reconcile();
    });

    const unsubscribeScope = onCommittedBrokerAccountSessionScopeChange((committed) => {
      const nextScope = getCommittedBrokerAccountSessionScopeKey(committed);
      const nextAuth = useAppStore.getState().isAuthenticated;
      controller.updateConfig({
        scopeKey: resolveScopeKey(nextAuth, nextScope),
        isReadOnly: isReadOnlyAccountSession(),
      });
    });

    const chart = chartRef.current;
    try {
      chart?.timeScale?.()?.subscribeVisibleLogicalRangeChange?.(relayout);
    } catch {
      // Ignore if chart is already disposed.
    }

    return () => {
      unsubscribeMonitor();
      unsubscribeScope();
      try {
        chart?.timeScale?.()?.unsubscribeVisibleLogicalRangeChange?.(relayout);
      } catch {
        // Ignore if chart is already disposed.
      }
      if (repaintAlertLinesGeometryRef.current === relayout) {
        repaintAlertLinesGeometryRef.current = () => undefined;
      }
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
    // Mount lifecycle owns the controller instance; config changes sync below without recreating DOM/subscriptions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartRef, containerRef, overlayRef, repaintAlertLinesGeometryRef, seriesRef]);

  useEffect(() => {
    const currentScope = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
    const effectiveScope = resolveScopeKey(
      isAuthenticated,
      brokerAccountSessionScope || currentScope,
    );
    controllerRef.current?.updateConfig(
      {
        symbol,
        scopeKey: effectiveScope,
        digits,
        isActive,
        isReadOnly,
      },
      tr,
    );
  }, [brokerAccountSessionScope, digits, isActive, isAuthenticated, isReadOnly, symbol, tr]);
};
