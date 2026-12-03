import { GripVertical, Star } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useReplayStore } from '../features/bar-replay/useReplayStore';
import { useUiTranslation } from '../hooks/useUiTranslation';
import {
  activateActiveChartSource,
  getActiveChartSource,
  getActiveChartSourceId,
  subscribeActiveChartSource,
} from '../services/activeChartSource';
import { commandBus } from '../services/commandBus';
import { drawingManager } from '../services/drawingManager';
import { useDrawingToolPreferencesStore } from '../store/useDrawingToolPreferencesStore';
import { useFavoriteDrawingToolsStore } from '../store/useFavoriteDrawingToolsStore';
import { formatShortcutString } from '../utils/platformShortcut';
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
const DEFAULT_OFFSET_X = 12;
const DEFAULT_OFFSET_Y = 48;
const PICKER_WIDTH_PX = 248;
const PICKER_PREFERRED_MAX_HEIGHT_PX = 252;
const PICKER_MIN_HEIGHT_PX = 148;
const PICKER_GAP_PX = 10;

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
  if (active.tool !== entry.tool) return false;
  if (entry.subtype !== undefined) {
    if (active.subtype === entry.subtype) return true;
    // Match default aliases (e.g. `trendline` with no subtype matches `trendline:trendline`).
    if (!active.subtype && entry.trendToolId) {
      return (
        (entry.tool === 'trendline' && entry.trendToolId === 'trendline')
        || (entry.tool === 'hline' && entry.trendToolId === 'horizontal_line')
        || (entry.tool === 'vline' && entry.trendToolId === 'vertical_line')
        || (entry.tool === 'channel' && entry.trendToolId === 'parallel_channel')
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

  const isVisible = isReplayActive && toolbarVisible && (entries.length > 0 || pickerOpen);

  useEffect(() => {
    if (!isVisible && pickerOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- close chooser automatically when Replay exits or toolbar hides
      setPickerOpen(false);
    }
  }, [isVisible, pickerOpen]);

  useEffect(() => {
    if (isReplayActive) return;
    pendingToolRef.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear armed favorite tool state when Replay exits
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

    const chartWrapperEl = parentEl.querySelector<HTMLElement>('.rtx-chart-wrapper');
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
  }, []);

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
      if (event.type === 'drawing:saved' && detail?.type === 'freehand') return;
      if (event.type === 'drawing:saved' && useDrawingToolPreferencesStore.getState().keepDrawing) {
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

    window.addEventListener('drawing:saved', handleDrawingFinished);
    window.addEventListener('drawing:cancelled', handleDrawingCancelled);
    return () => {
      unsubscribeSelectTool();
      window.removeEventListener('drawing:saved', handleDrawingFinished);
      window.removeEventListener('drawing:cancelled', handleDrawingCancelled);
    };
  }, [activeTargetContextId]);

  // If the user arms a tool from the horizontal favorites bar while the left rail
  // is hidden and clicks any chart pane, ensure that clicked pane receives SELECT_TOOL.
  useEffect(() => {
    if (!isReplayActive) return;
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
  }, [isReplayActive]);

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

  const handleSelectFavoriteTool = useCallback((entry: FavoriteDrawingToolEntry) => {
    setPickerOpen(false);
    const targetContextId = getActiveChartSource()?.id;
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
  }, []);

  const handleDragStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    setPickerOpen(false);

    const barEl = toolbarRef.current;
    const parentEl = barEl?.parentElement;
    const originX = savedPosition?.x ?? DEFAULT_OFFSET_X;
    const originY = savedPosition?.y ?? DEFAULT_OFFSET_Y;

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
  }, [savedPosition]);

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  if (!isVisible) return null;

  const visibleActiveTool = activeTargetContextId
    && currentChartSourceId
    && activeTargetContextId !== currentChartSourceId
    ? null
    : activeTool;

  const pos = dragPosition ?? savedPosition ?? { x: DEFAULT_OFFSET_X, y: DEFAULT_OFFSET_Y };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-orientation="horizontal"
      aria-label={tr('Favorite drawing tools')}
      data-testid="favorite-drawing-tools-toolbar"
      data-dragging={isDragging ? 'true' : 'false'}
      className="favorite-drawing-tools-toolbar"
      style={{
        left: `${pos.x}px`,
        top: `${pos.y}px`,
      }}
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
