import { GripVertical, Star } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useReplayStore } from '../features/bar-replay/useReplayStore';
import { readChartPriceScaleMinWidth } from '../features/trading-chart/presentation/chartTheme';
import { useUiTranslation } from '../hooks/useUiTranslation';
import {
  activateActiveChartSource,
  getActiveChartSource,
  getActiveChartSourceId,
  subscribeActiveChartSource,
} from '../services/activeChartSource';
import { commandBus } from '../services/commandBus';
import { drawingManager } from '../services/drawingManager';
import { useDockLayoutStore } from '../store/useDockLayoutStore';
import { useDrawingToolPreferencesStore } from '../store/useDrawingToolPreferencesStore';
import { useFavoriteDrawingToolsStore } from '../store/useFavoriteDrawingToolsStore';
import { subscribeWorkspaceViewReset } from '../services/sessionViewState';
import { formatShortcutString } from '../utils/platformShortcut';
import { isFramelessElectronDesktopShell } from '../utils/webRuntime';
import {
  ANNOTATION_EDITOR_CLOSED_EVENT,
  useKeepDrawingController,
  type AnnotationEditorClosedDetail,
} from './keepDrawingController';
import { FavoriteDrawingToolIcon } from './FavoriteDrawingToolIcon';
import { FavoriteDrawingToolsPicker } from './FavoriteDrawingToolsPicker';
import {
  resolveFavoriteDrawingTool,
  type FavoriteDrawingCommandTool,
  type FavoriteDrawingToolEntry,
} from './favoriteDrawingToolsCatalog';
import './FavoriteDrawingToolsToolbar.css';

const LAST_TOOL_STORAGE_KEY = 'rtx5:web:last-trend-line-tool';
const EDGE_PADDING_PX = 8;
const CHART_BOTTOM_GAP_PX = 10;
const FALLBACK_PRICE_AXIS_WIDTH_PX = 72;
const FALLBACK_TIME_AXIS_HEIGHT_PX = 28;
const PICKER_WIDTH_PX = 248;
const PICKER_PREFERRED_MAX_HEIGHT_PX = 252;
const PICKER_MIN_HEIGHT_PX = 148;
const PICKER_GAP_PX = 10;

const resolveTargetChartWrapper = (
  parentEl: HTMLElement,
  activeContextId: string | null,
): HTMLElement | null => {
  const activeContainer = getActiveChartSource()?.container;
  const fromSource = activeContainer?.closest<HTMLElement>('.rtx-chart-wrapper');
  if (fromSource && parentEl.contains(fromSource)) {
    return fromSource;
  }
  if (activeContextId) {
    const wrappers = parentEl.querySelectorAll<HTMLElement>('.rtx-chart-wrapper[data-chart-context-id]');
    for (const wrapper of wrappers) {
      if (wrapper.dataset.chartContextId === activeContextId) {
        return wrapper;
      }
    }
  }
  return parentEl.querySelector<HTMLElement>('.rtx-chart-wrapper');
};

const measureChartPriceAxisWidth = (chartWrapperEl: HTMLElement | null): number => {
  if (chartWrapperEl) {
    const rightAxisCell = chartWrapperEl.querySelector<HTMLElement>(
      '.tv-lightweight-charts table tr:first-child td:last-child',
    );
    const measuredWidth = rightAxisCell?.getBoundingClientRect().width ?? 0;
    if (measuredWidth >= 36 && measuredWidth <= 180) {
      return Math.ceil(measuredWidth);
    }
  }
  return Math.max(readChartPriceScaleMinWidth(), FALLBACK_PRICE_AXIS_WIDTH_PX);
};

const measureChartTimeAxisHeight = (chartWrapperEl: HTMLElement | null): number => {
  if (chartWrapperEl) {
    const rows = chartWrapperEl.querySelectorAll<HTMLElement>(
      '.tv-lightweight-charts table tr',
    );
    if (rows.length >= 2) {
      const timeAxisRow = rows[rows.length - 1];
      const measuredHeight = timeAxisRow?.getBoundingClientRect().height ?? 0;
      if (measuredHeight >= 16 && measuredHeight <= 64) {
        return Math.ceil(measuredHeight);
      }
    }
  }
  return FALLBACK_TIME_AXIS_HEIGHT_PX;
};

const resolveChartSurfaceElement = (chartWrapperEl: HTMLElement | null): HTMLElement | null => {
  if (!chartWrapperEl) return null;
  const tvHost = chartWrapperEl.querySelector<HTMLElement>('.tv-lightweight-charts');
  if (tvHost) {
    const tvRect = tvHost.getBoundingClientRect();
    if (tvRect.width > 0 && tvRect.height > 0) {
      return tvHost;
    }
  }
  return chartWrapperEl;
};

interface PickerLayoutState {
  placement: 'above' | 'below';
  align: 'left' | 'right';
  maxHeight: number;
}

interface ActiveFavoriteToolState {
  tool: FavoriteDrawingCommandTool;
  subtype?: string;
}

const matchesEntry = (
  active: ActiveFavoriteToolState | null,
  entry: FavoriteDrawingToolEntry,
): boolean => {
  if (!active) return false;
  if (active.tool !== entry.tool) {
    if (!active.subtype) {
      return (
        (active.tool === 'rectangle' && entry.tool === 'shapes' && entry.subtype === 'rectangle')
        || (active.tool === 'ellipse' && entry.tool === 'shapes' && entry.subtype === 'ellipse')
        || (active.tool === 'callout' && entry.tool === 'text' && entry.subtype === 'callout')
      );
    }
    return false;
  }
  if (entry.subtype !== undefined) {
    if (active.subtype === entry.subtype) return true;
    // Match default aliases (e.g. `trendline` with no subtype matches `trendline:trendline`).
    if (!active.subtype) {
      return (
        (entry.tool === 'trendline' && entry.trendToolId === 'trendline')
        || (entry.tool === 'hline' && entry.trendToolId === 'horizontal_line')
        || (entry.tool === 'vline' && entry.trendToolId === 'vertical_line')
        || (entry.tool === 'channel' && entry.trendToolId === 'parallel_channel')
        || (entry.tool === 'fibonacci' && entry.subtype === 'fib_retracement')
        || (entry.tool === 'text' && entry.subtype === 'text')
      );
    }
    return false;
  }
  return active.subtype === undefined;
};

/**
 * TradingView-parity horizontal floating Favorite Drawing Tools toolbar.
 *
 * - Automatically mounts when `>= 1` favorite tool exists and `toolbarVisible` is true.
 * - Immediately hides/unmounts when the last favorite is removed (`0` favorites) or
 *   when toggled off via the left rail's bottom star button.
 * - Remains visible and functional even when the left drawing tools rail is hidden.
 * - Supports pointer dragging with bounds clamping and persisted coordinates.
 */
export function FavoriteDrawingToolsToolbar() {
  const tr = useUiTranslation();
  const isReplayActive = useReplayStore((state) => state.status !== 'idle');
  const replayToolbarMode = useReplayStore((state) => state.toolbarMode);
  const replayToolbarHidden = useReplayStore((state) => state.toolbarHidden);
  const dockLayout = useDockLayoutStore((state) => state.layout);
  const maximizedPanelId = useDockLayoutStore((state) => state.maximizedPanelId);
  const favorites = useFavoriteDrawingToolsStore((state) => state.favorites);
  const toolbarVisible = useFavoriteDrawingToolsStore((state) => state.toolbarVisible);
  const savedPosition = useFavoriteDrawingToolsStore((state) => state.position);
  const setSavedPosition = useFavoriteDrawingToolsStore((state) => state.setPosition);

  const currentChartSourceId = useSyncExternalStore(
    subscribeActiveChartSource,
    getActiveChartSourceId,
    () => null,
  );

  const [activeTool, setActiveTool] = useState<ActiveFavoriteToolState | null>(null);
  const [activeTargetContextId, setActiveTargetContextId] = useState<string | null>(null);
  const [defaultPosition, setDefaultPosition] = useState<{ x: number; y: number } | null>(null);
  const [dragPosition, setDragPosition] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerLayout, setPickerLayout] = useState<PickerLayoutState>({
    placement: 'below',
    align: 'right',
    maxHeight: PICKER_PREFERRED_MAX_HEIGHT_PX,
  });

  const toolbarRef = useRef<HTMLDivElement>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement>(null);
  const pendingToolRef = useRef<ActiveFavoriteToolState | null>(null);
  useKeepDrawingController(!isFramelessElectronDesktopShell());
  const wasReplayActiveRef = useRef(isReplayActive);
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    originX: number;
    originY: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } | null>(null);
  const latestDragPosRef = useRef<{ x: number; y: number } | null>(null);

  const entries = useMemo(
    () => favorites
      .map((key) => resolveFavoriteDrawingTool(key))
      .filter((entry): entry is FavoriteDrawingToolEntry => entry !== undefined),
    [favorites],
  );

  const isVisible = toolbarVisible && (entries.length > 0 || pickerOpen);

  const computeDefaultPosition = useCallback((): { x: number; y: number } | null => {
    const barEl = toolbarRef.current;
    const parentEl = barEl?.parentElement;
    if (!barEl || !parentEl) return null;

    const parentRect = parentEl.getBoundingClientRect();
    if (parentRect.width <= 0 || parentRect.height <= 0) return null;

    const barRect = barEl.getBoundingClientRect();
    const barWidth = barRect.width > 0 ? barRect.width : barEl.offsetWidth;
    const barHeight = barRect.height > 0 ? barRect.height : (barEl.offsetHeight || 36);
    if (barWidth <= 0) return null;

    const chartWrapperEl = resolveTargetChartWrapper(parentEl, currentChartSourceId);
    const chartSurfaceEl = resolveChartSurfaceElement(chartWrapperEl);
    const surfaceRect = chartSurfaceEl?.getBoundingClientRect();
    const priceAxisWidth = measureChartPriceAxisWidth(chartWrapperEl);
    const timeAxisHeight = measureChartTimeAxisHeight(chartWrapperEl);
    const maxParentX = Math.max(EDGE_PADDING_PX, parentRect.width - barWidth - EDGE_PADDING_PX);
    const maxParentY = Math.max(EDGE_PADDING_PX, parentRect.height - barHeight - EDGE_PADDING_PX);

    if (surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0) {
      const plotLeft = surfaceRect.left - parentRect.left;
      const plotRight = Math.max(plotLeft, surfaceRect.right - parentRect.left - priceAxisWidth);
      const surfaceTop = surfaceRect.top - parentRect.top;
      let surfaceBottom = surfaceRect.bottom - parentRect.top;

      // Fallback when `.tv-lightweight-charts` has not reported geometry yet (e.g. initial mount / jsdom)
      // while a docked Replay toolbar sits inside the chart wrapper.
      if (chartWrapperEl && chartSurfaceEl === chartWrapperEl) {
        const dockedReplayEl = chartWrapperEl.querySelector<HTMLElement>(
          '[data-testid="bar-replay-toolbar"][data-toolbar-mode="docked"]',
        );
        const dockedReplayRect = dockedReplayEl?.getBoundingClientRect();
        if (dockedReplayRect && dockedReplayRect.height > 0) {
          surfaceBottom = Math.min(surfaceBottom, dockedReplayRect.top - parentRect.top);
        }
      }

      const minChartX = Math.max(EDGE_PADDING_PX, plotLeft + EDGE_PADDING_PX);
      const maxChartX = Math.min(maxParentX, Math.max(minChartX, plotRight - EDGE_PADDING_PX - barWidth));
      const idealX = plotLeft + (plotRight - plotLeft - barWidth) / 2;
      const clampedX = Math.round(Math.max(minChartX, Math.min(maxChartX, idealX)));

      const minChartY = Math.max(EDGE_PADDING_PX, surfaceTop + EDGE_PADDING_PX);
      const idealY = surfaceBottom - timeAxisHeight - CHART_BOTTOM_GAP_PX - barHeight;
      const clampedY = Math.round(Math.max(minChartY, Math.min(maxParentY, idealY)));
      return { x: clampedX, y: clampedY };
    }

    return {
      x: Math.round(Math.max(EDGE_PADDING_PX, Math.min(maxParentX, (parentRect.width - barWidth) / 2))),
      y: Math.round(Math.max(
        EDGE_PADDING_PX,
        Math.min(maxParentY, parentRect.height - FALLBACK_TIME_AXIS_HEIGHT_PX - CHART_BOTTOM_GAP_PX - barHeight),
      )),
    };
  }, [currentChartSourceId]);

  useLayoutEffect(() => {
    if (!isVisible || savedPosition !== null || isDragging) return;

    const syncDefaultPosition = () => {
      const next = computeDefaultPosition();
      if (!next) return;
      setDefaultPosition((prev) => (prev && prev.x === next.x && prev.y === next.y ? prev : next));
    };

    syncDefaultPosition();
    let frameId = window.requestAnimationFrame(syncDefaultPosition);

    const barEl = toolbarRef.current;
    const parentEl = barEl?.parentElement ?? null;
    const chartWrapperEl = parentEl ? resolveTargetChartWrapper(parentEl, currentChartSourceId) : null;
    const chartSurfaceEl = chartWrapperEl?.querySelector<HTMLElement>('.tv-lightweight-charts') ?? null;

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(syncDefaultPosition);
      if (parentEl) resizeObserver.observe(parentEl);
      if (barEl) resizeObserver.observe(barEl);
      if (chartWrapperEl) resizeObserver.observe(chartWrapperEl);
      if (chartSurfaceEl) resizeObserver.observe(chartSurfaceEl);
    }

    let mutationObserver: MutationObserver | null = null;
    if (parentEl && (!chartWrapperEl || !chartSurfaceEl) && typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        const discovered = resolveTargetChartWrapper(parentEl, currentChartSourceId);
        const discoveredSurface = discovered?.querySelector<HTMLElement>('.tv-lightweight-charts') ?? null;
        if (discovered) {
          resizeObserver?.observe(discovered);
          if (discoveredSurface) {
            resizeObserver?.observe(discoveredSurface);
            mutationObserver?.disconnect();
            mutationObserver = null;
          }
          syncDefaultPosition();
        }
      });
      mutationObserver.observe(parentEl, { childList: true, subtree: true });
    }

    const unsubscribeWorkspaceReset = subscribeWorkspaceViewReset(() => {
      syncDefaultPosition();
      window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(syncDefaultPosition);
    });

    window.addEventListener('resize', syncDefaultPosition);
    return () => {
      window.cancelAnimationFrame(frameId);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      unsubscribeWorkspaceReset();
      window.removeEventListener('resize', syncDefaultPosition);
    };
  }, [
    computeDefaultPosition,
    currentChartSourceId,
    dockLayout,
    entries.length,
    isDragging,
    isReplayActive,
    isVisible,
    maximizedPanelId,
    replayToolbarHidden,
    replayToolbarMode,
    savedPosition,
  ]);

  useEffect(() => {
    if (!isVisible && pickerOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- close chooser automatically when toolbar hides
      setPickerOpen(false);
    }
  }, [isVisible, pickerOpen]);

  useEffect(() => {
    const exitedReplay = wasReplayActiveRef.current && !isReplayActive;
    wasReplayActiveRef.current = isReplayActive;
    if (!exitedReplay) return;
    pendingToolRef.current = null;
    setActiveTool(null);
    setActiveTargetContextId(null);
  }, [isReplayActive]);

  const computePickerLayout = useCallback((): PickerLayoutState => {
    const fallback: PickerLayoutState = {
      placement: 'below',
      align: 'right',
      maxHeight: PICKER_PREFERRED_MAX_HEIGHT_PX,
    };
    const barEl = toolbarRef.current;
    const parentEl = barEl?.parentElement;
    if (!barEl || !parentEl) return fallback;

    const parentRect = parentEl.getBoundingClientRect();
    const barRect = barEl.getBoundingClientRect();
    if (parentRect.width <= 0 || parentRect.height <= 0 || barRect.height <= 0) {
      return fallback;
    }

    const chartWrapperEl = resolveTargetChartWrapper(parentEl, currentChartSourceId);
    const chartRect = chartWrapperEl?.getBoundingClientRect();
    const replayBarEl = parentEl.querySelector<HTMLElement>(
      '[data-testid="bar-replay-toolbar"], [data-testid="bar-replay-show-toolbar"]',
    );
    const replayBarRect = replayBarEl?.getBoundingClientRect();

    const topBoundary = Math.max(
      parentRect.top,
      chartRect && chartRect.height > 0 ? chartRect.top : parentRect.top,
    ) + EDGE_PADDING_PX;

    const chartBottom = chartRect && chartRect.height > 0
      ? Math.min(parentRect.bottom, chartRect.bottom)
      : parentRect.bottom;

    const bottomBoundary = replayBarRect
      && replayBarRect.height > 0
      && replayBarRect.top > topBoundary + 80
      ? Math.min(chartBottom, replayBarRect.top)
      : chartBottom;

    const spaceBelow = Math.max(0, bottomBoundary - barRect.bottom - PICKER_GAP_PX);
    const spaceAbove = Math.max(0, barRect.top - topBoundary - PICKER_GAP_PX);

    let placement: 'above' | 'below' = 'below';
    let availableVertical = spaceBelow;
    if (spaceBelow < PICKER_PREFERRED_MAX_HEIGHT_PX && spaceAbove > spaceBelow) {
      placement = 'above';
      availableVertical = spaceAbove;
    }

    const clampedMaxHeight = Math.max(
      PICKER_MIN_HEIGHT_PX,
      Math.min(PICKER_PREFERRED_MAX_HEIGHT_PX, Math.floor(availableVertical)),
    );

    const triggerRect = pickerTriggerRef.current?.getBoundingClientRect() ?? barRect;
    const align: 'left' | 'right' = triggerRect.right - PICKER_WIDTH_PX < parentRect.left + EDGE_PADDING_PX
      ? 'left'
      : 'right';

    return {
      placement,
      align,
      maxHeight: clampedMaxHeight,
    };
  }, [currentChartSourceId]);

  useEffect(() => {
    if (!pickerOpen) return;

    const syncPickerLayout = () => {
      setPickerLayout(computePickerLayout());
    };
    window.addEventListener('resize', syncPickerLayout);

    const handlePointerDownOutside = (event: PointerEvent) => {
      const target = event.target;
      if (toolbarRef.current && target instanceof Node && !toolbarRef.current.contains(target)) {
        setPickerOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setPickerOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDownOutside, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('resize', syncPickerLayout);
      document.removeEventListener('pointerdown', handlePointerDownOutside, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [computePickerLayout, pickerOpen]);

  // Keep active highlight synced with SELECT_TOOL and drawing lifecycle events,
  // even when the left drawing tools rail itself is collapsed/unmounted.
  useEffect(() => {
    const unsubscribeSelectTool = commandBus.subscribe('SELECT_TOOL', (payload) => {
      const currentTargetContextId = getActiveChartSource()?.id;
      if (payload.targetContextId && currentTargetContextId && payload.targetContextId !== currentTargetContextId) {
        return;
      }
      if (payload.tool === 'cursor') {
        pendingToolRef.current = null;
        setActiveTool(null);
        setActiveTargetContextId(null);
        return;
      }
      setActiveTool({ tool: payload.tool, subtype: payload.subtype });
      setActiveTargetContextId(payload.targetContextId ?? currentTargetContextId ?? null);
    });

    const handleDrawingFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ contextId?: string; type?: string }>).detail;
      if (activeTargetContextId && detail?.contextId && activeTargetContextId !== detail.contextId) {
        return;
      }
      if (!isFramelessElectronDesktopShell() && event.type === 'drawing:saved' && detail?.type === 'freehand') return;
      if (!isFramelessElectronDesktopShell() && event.type === 'drawing:saved' && useDrawingToolPreferencesStore.getState().keepDrawing) {
        return;
      }
      pendingToolRef.current = null;
      setActiveTool(null);
      setActiveTargetContextId(null);
    };

    const handleDrawingCancelled = (event: Event) => {
      const contextId = (event as CustomEvent<{ contextId?: string }>).detail?.contextId;
      queueMicrotask(() => {
        if (!drawingManager.getActiveDrawing(contextId)) {
          handleDrawingFinished(event);
        }
      });
    };

    const handleAnnotationEditorClosed = (event: Event) => {
      const detail = (event as CustomEvent<AnnotationEditorClosedDetail>).detail;
      if (!detail?.isNew) return;
      if (activeTargetContextId && detail.contextId && activeTargetContextId !== detail.contextId) {
        return;
      }
      if (
        !isFramelessElectronDesktopShell()
        && detail.saved
        && useDrawingToolPreferencesStore.getState().keepDrawing
      ) {
        return;
      }
      pendingToolRef.current = null;
      setActiveTool(null);
      setActiveTargetContextId(null);
    };

    window.addEventListener('drawing:saved', handleDrawingFinished);
    window.addEventListener('drawing:cancelled', handleDrawingCancelled);
    window.addEventListener(ANNOTATION_EDITOR_CLOSED_EVENT, handleAnnotationEditorClosed);
    return () => {
      unsubscribeSelectTool();
      window.removeEventListener('drawing:saved', handleDrawingFinished);
      window.removeEventListener('drawing:cancelled', handleDrawingCancelled);
      window.removeEventListener(ANNOTATION_EDITOR_CLOSED_EVENT, handleAnnotationEditorClosed);
    };
  }, [activeTargetContextId]);

  // If the user arms a tool from the horizontal favorites bar while the left rail
  // is hidden and clicks any chart pane, ensure that clicked pane receives SELECT_TOOL.
  useEffect(() => {
    if (!isVisible) return;
    const handleChartPointerDown = (event: PointerEvent) => {
      const pending = pendingToolRef.current;
      if (!pending) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const chartWrapper = target.closest<HTMLElement>('.rtx-chart-wrapper');
      if (!chartWrapper || target.closest('button, input, select, textarea, [contenteditable="true"], [role="button"]')) {
        return;
      }
      if (event.button !== undefined && event.button !== 0) return;

      const clickedContextId = chartWrapper.dataset.chartContextId;
      const targetContextId = clickedContextId
        ? activateActiveChartSource(clickedContextId)?.id
        : getActiveChartSource()?.id;
      if (!targetContextId) return;
      pendingToolRef.current = null;
      setActiveTargetContextId(targetContextId);

      const armed = drawingManager.getActiveDrawing(targetContextId);
      if (armed?.type === pending.tool && armed.subtype === pending.subtype) return;
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: { ...pending, targetContextId },
      });
    };

    document.addEventListener('pointerdown', handleChartPointerDown, true);
    return () => document.removeEventListener('pointerdown', handleChartPointerDown, true);
  }, [isVisible]);

  useEffect(() => {
    if (!isDragging) return;

    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragStartRef.current;
      if (!drag) return;
      const nextX = Math.round(
        Math.max(drag.minX, Math.min(drag.maxX, drag.originX + (event.clientX - drag.clientX))),
      );
      const nextY = Math.round(
        Math.max(drag.minY, Math.min(drag.maxY, drag.originY + (event.clientY - drag.clientY))),
      );
      const next = { x: nextX, y: nextY };
      latestDragPosRef.current = next;
      setDragPosition(next);
    };

    const handlePointerUp = () => {
      const finalPos = latestDragPosRef.current;
      dragStartRef.current = null;
      latestDragPosRef.current = null;
      setIsDragging(false);
      setDragPosition(null);
      if (finalPos) {
        setSavedPosition(finalPos);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('pointerup', handlePointerUp, true);
    window.addEventListener('pointercancel', handlePointerUp, true);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('pointerup', handlePointerUp, true);
      window.removeEventListener('pointercancel', handlePointerUp, true);
    };
  }, [isDragging, setSavedPosition]);

  const visibleActiveTool = activeTargetContextId
    && currentChartSourceId
    && activeTargetContextId !== currentChartSourceId
    ? null
    : activeTool;

  const handleSelectFavoriteTool = useCallback((entry: FavoriteDrawingToolEntry) => {
    setPickerOpen(false);
    const targetContextId = getActiveChartSource()?.id;
    if (matchesEntry(visibleActiveTool, entry)) {
      pendingToolRef.current = null;
      setActiveTool(null);
      setActiveTargetContextId(null);
      commandBus.dispatch({
        type: 'SELECT_TOOL',
        payload: {
          tool: 'cursor',
          targetContextId,
        },
      });
      return;
    }
    const nextTool: ActiveFavoriteToolState = { tool: entry.tool, subtype: entry.subtype };
    pendingToolRef.current = nextTool;
    if (entry.trendToolId) {
      try {
        window.localStorage.setItem(LAST_TOOL_STORAGE_KEY, entry.trendToolId);
      } catch {
        // Ignore storage restrictions.
      }
    }
    setActiveTool(nextTool);
    setActiveTargetContextId(targetContextId ?? null);
    commandBus.dispatch({
      type: 'SELECT_TOOL',
      payload: {
        tool: entry.tool,
        subtype: entry.subtype,
        targetContextId,
      },
    });
  }, [visibleActiveTool]);

  const handleDragStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    setPickerOpen(false);

    const barEl = toolbarRef.current;
    const parentEl = barEl?.parentElement;
    const measuredOrigin = (() => {
      if (!barEl || !parentEl) return null;
      const parentRect = parentEl.getBoundingClientRect();
      const barRect = barEl.getBoundingClientRect();
      if (parentRect.width <= 0 || barRect.width <= 0) return null;
      return {
        x: Math.round(barRect.left - parentRect.left),
        y: Math.round(barRect.top - parentRect.top),
      };
    })();
    const origin = savedPosition ?? defaultPosition ?? measuredOrigin ?? {
      x: EDGE_PADDING_PX,
      y: EDGE_PADDING_PX,
    };
    const originX = origin.x;
    const originY = origin.y;

    let maxX = 1200;
    let maxY = 800;
    if (barEl && parentEl) {
      const parentRect = parentEl.getBoundingClientRect();
      const barRect = barEl.getBoundingClientRect();
      if (parentRect.width > 0 && parentRect.height > 0) {
        maxX = Math.max(EDGE_PADDING_PX, parentRect.width - barRect.width - EDGE_PADDING_PX);
        maxY = Math.max(EDGE_PADDING_PX, parentRect.height - barRect.height - EDGE_PADDING_PX);
      }
    }

    dragStartRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      originX,
      originY,
      minX: EDGE_PADDING_PX,
      maxX,
      minY: EDGE_PADDING_PX,
      maxY,
    };
    latestDragPosRef.current = { x: originX, y: originY };
    setDragPosition({ x: originX, y: originY });
    setIsDragging(true);
  }, [defaultPosition, savedPosition]);

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  if (!isVisible) return null;

  const pos = dragPosition ?? savedPosition ?? defaultPosition;
  const positionStyle: React.CSSProperties = pos
    ? { left: `${pos.x}px`, top: `${pos.y}px` }
    : {
      left: '50%',
      bottom: `${FALLBACK_TIME_AXIS_HEIGHT_PX + CHART_BOTTOM_GAP_PX}px`,
      transform: 'translateX(-50%)',
    };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-orientation="horizontal"
      aria-label={tr('Favorite drawing tools')}
      data-testid="favorite-drawing-tools-toolbar"
      data-dragging={isDragging ? 'true' : 'false'}
      className="favorite-drawing-tools-toolbar"
      style={positionStyle}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onWheel={stopPropagation}
    >
      <div
        role="presentation"
        data-testid="favorite-drawing-tools-drag-handle"
        title={tr('Drag toolbar')}
        className="favorite-drawing-tools-toolbar__drag"
        onPointerDown={handleDragStart}
      >
        <GripVertical size={13} strokeWidth={2} aria-hidden="true" />
      </div>

      <div className="favorite-drawing-tools-toolbar__items">
        {entries.map((entry) => {
          const isActive = matchesEntry(visibleActiveTool, entry);
          const translatedLabel = tr(entry.label);
          const tooltip = entry.shortcut
            ? `${translatedLabel} (${formatShortcutString(entry.shortcut)})`
            : translatedLabel;
          return (
            <button
              key={entry.key}
              type="button"
              className="favorite-drawing-tools-toolbar__button"
              data-testid={`favorite-drawing-tool-${entry.key}`}
              data-favorite-tool-key={entry.key}
              data-active={isActive ? 'true' : 'false'}
              aria-label={translatedLabel}
              aria-pressed={isActive}
              title={tooltip}
              onClick={() => handleSelectFavoriteTool(entry)}
            >
              <FavoriteDrawingToolIcon entry={entry} size={19} />
            </button>
          );
        })}
      </div>

      {entries.length > 0 && (
        <span className="favorite-drawing-tools-toolbar__divider" aria-hidden="true" />
      )}

      <div className="favorite-drawing-tools-toolbar__picker-anchor">
        <button
          ref={pickerTriggerRef}
          type="button"
          className="favorite-drawing-tools-toolbar__button favorite-drawing-tools-toolbar__favorites-btn"
          data-testid="favorite-drawing-tools-picker-trigger"
          data-active={pickerOpen ? 'true' : 'false'}
          aria-label={tr('Choose favorite drawing tools')}
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          title={tr('Choose favorite drawing tools')}
          onClick={() => {
            if (!pickerOpen) {
              setPickerLayout(computePickerLayout());
              setPickerOpen(true);
            } else {
              setPickerOpen(false);
            }
          }}
        >
          <Star size={15} strokeWidth={1.85} fill="currentColor" aria-hidden="true" />
        </button>

        {pickerOpen && (
          <FavoriteDrawingToolsPicker
            placement={pickerLayout.placement}
            align={pickerLayout.align}
            maxHeight={pickerLayout.maxHeight}
            onClose={() => setPickerOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
