import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { IChartApi, Logical, Time } from 'lightweight-charts';
import { Calendar, Scissors } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { drawingManager } from '../../../services/drawingManager';
import type { Candle, Timeframe } from '../../../types/chart';
import type { ReplayToolbarMode } from '../types';

export interface ReplayBarSelectorOverlayProps {
  active: boolean;
  chart: IChartApi | null;
  containerRef: RefObject<HTMLDivElement | null>;
  timeframe: Timeframe;
  candles: readonly Candle[];
  toolbarMode?: ReplayToolbarMode;
  toolbarHidden?: boolean;
  onSelectBarTime: (timeSec: number) => void;
  onOpenDatePicker?: () => void;
  onCancel: () => void;
}

interface HoverBarState {
  x: number;
  timeSec: number;
  plotWidth: number;
  containerWidth: number;
  timeScaleHeight: number;
}

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const CLICK_DRAG_THRESHOLD_PX = 5;
const RIGHT_PRICE_SCALE_GUTTER_FALLBACK_PX = 64;
const BOTTOM_TIME_SCALE_GUTTER_FALLBACK_PX = 28;
const DOCKED_TOOLBAR_HEIGHT_PX = 36;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatSelectorTime = (timeSec: number, timeframe: Timeframe): string => {
  const date = new Date(timeSec * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const dow = SHORT_DAYS[date.getUTCDay()];
  const day = pad2(date.getUTCDate());
  const month = SHORT_MONTHS[date.getUTCMonth()];
  const yearShort = String(date.getUTCFullYear()).slice(-2);
  if (timeframe === 'D1' || timeframe === 'W1' || timeframe === 'MN') {
    return `${dow} ${day} ${month} '${yearShort}`;
  }
  const hours = pad2(date.getUTCHours());
  const minutes = pad2(date.getUTCMinutes());
  return `${dow} ${day} ${month} '${yearShort} ${hours}:${minutes}`;
};

const toUnixSeconds = (rawTime: Time | null): number | null => {
  if (rawTime === null || rawTime === undefined) return null;
  if (typeof rawTime === 'number') {
    return Number.isFinite(rawTime) ? rawTime : null;
  }
  if (typeof rawTime === 'string') {
    const parsedMs = Date.parse(rawTime);
    return Number.isFinite(parsedMs) ? Math.floor(parsedMs / 1000) : null;
  }
  if (typeof rawTime === 'object' && 'year' in rawTime && 'month' in rawTime && 'day' in rawTime) {
    return Math.floor(Date.UTC(rawTime.year, rawTime.month - 1, rawTime.day) / 1000);
  }
  return null;
};

const readTimeScaleHeight = (chart: IChartApi | null): number => {
  if (!chart) return BOTTOM_TIME_SCALE_GUTTER_FALLBACK_PX;
  try {
    const scale = typeof chart.timeScale === 'function' ? chart.timeScale() : null;
    const height = scale && typeof scale.height === 'function' ? scale.height() : 0;
    if (typeof height === 'number' && Number.isFinite(height) && height > 0) {
      return Math.round(height);
    }
  } catch {
    // Ignore disposed chart safely.
  }
  return BOTTOM_TIME_SCALE_GUTTER_FALLBACK_PX;
};

const findNearestCandleIndex = (candles: readonly Candle[], targetSec: number): number => {
  const count = candles.length;
  if (count === 0) return -1;
  if (targetSec <= candles[0].time) return 0;
  if (targetSec >= candles[count - 1].time) return count - 1;

  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const midTime = candles[mid].time;
    if (midTime === targetSec) return mid;
    if (midTime < targetSec) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const leftIdx = Math.max(0, hi);
  const rightIdx = Math.min(count - 1, lo);
  return Math.abs(candles[leftIdx].time - targetSec) <= Math.abs(candles[rightIdx].time - targetSec)
    ? leftIdx
    : rightIdx;
};

/**
 * Interactive TradingView-style Bar Replay start-point selector overlay.
 *
 * Uses `pointer-events: none` on the visual layer while listening directly on the
 * chart container so traders can freely pan left/right and mouse-wheel zoom to find
 * any historical candle — a clean click (< 5px pointer travel) cuts at that bar.
 */
const ReplayBarSelectorOverlayContent: React.FC<Omit<ReplayBarSelectorOverlayProps, 'active'>> = ({
  chart,
  containerRef,
  timeframe,
  candles,
  toolbarMode = 'docked',
  toolbarHidden = false,
  onSelectBarTime,
  onOpenDatePicker,
  onCancel,
}) => {
  const tr = useUiTranslation();
  const [hover, setHover] = useState<HoverBarState | null>(null);
  const hoverRef = useRef<HoverBarState | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingClientXRef = useRef<number | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  useEffect(() => {
    hoverRef.current = hover;
  }, [hover]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onCancel]);

  const resolveBarAtClientX = useCallback(
    (clientX: number): HoverBarState | null => {
      const container = containerRef.current;
      if (!container || candles.length === 0) return null;

      const rect = container.getBoundingClientRect();
      const containerWidth = rect.width;
      const timeScaleHeight = readTimeScaleHeight(chart);
      let plotWidth = containerWidth;
      if (chart) {
        try {
          const tsWidth = chart.timeScale().width();
          if (typeof tsWidth === 'number' && Number.isFinite(tsWidth) && tsWidth > 0) {
            plotWidth = Math.min(containerWidth, tsWidth);
          } else {
            plotWidth = Math.max(0, containerWidth - RIGHT_PRICE_SCALE_GUTTER_FALLBACK_PX);
          }
        } catch {
          plotWidth = Math.max(0, containerWidth - RIGHT_PRICE_SCALE_GUTTER_FALLBACK_PX);
        }
      }

      const rawLocalX = clientX - rect.left;
      if (rawLocalX < 0 || (plotWidth > 0 && rawLocalX > plotWidth)) {
        return null;
      }
      const localX = Math.max(0, Math.min(plotWidth, rawLocalX));

      let candleIndex = -1;
      let snappedX: number | null = null;

      if (chart) {
        try {
          const timeScale = chart.timeScale();
          const timeAtPointer = toUnixSeconds(timeScale.coordinateToTime(localX));
          if (timeAtPointer !== null) {
            candleIndex = findNearestCandleIndex(candles, timeAtPointer);
          }

          if (candleIndex < 0) {
            const logical = timeScale.coordinateToLogical(localX);
            if (typeof logical === 'number' && Number.isFinite(logical)) {
              candleIndex = Math.max(0, Math.min(candles.length - 1, Math.round(logical)));
            }
          }

          if (candleIndex >= 0) {
            const matched = candles[candleIndex];
            const fromTime = timeScale.timeToCoordinate(matched.time as Time);
            if (typeof fromTime === 'number' && Number.isFinite(fromTime)) {
              snappedX = fromTime;
            } else {
              const fromLogical = timeScale.logicalToCoordinate(candleIndex as Logical);
              if (typeof fromLogical === 'number' && Number.isFinite(fromLogical)) {
                snappedX = fromLogical;
              }
            }
          }
        } catch {
          // Chart may be disposing; fall through safely.
        }
      }

      if (candleIndex < 0) {
        if (plotWidth > 0) {
          const ratio = Math.max(0, Math.min(1, localX / plotWidth));
          candleIndex = Math.round(ratio * (candles.length - 1));
        } else {
          candleIndex = candles.length - 1;
        }
      }

      const candle = candles[candleIndex];
      if (!candle) return null;

      const resolvedX = snappedX !== null ? snappedX : localX;
      const clampedX = plotWidth > 0 ? Math.max(0, Math.min(plotWidth, resolvedX)) : Math.max(0, resolvedX);

      return {
        x: clampedX,
        timeSec: candle.time,
        plotWidth,
        containerWidth,
        timeScaleHeight,
      };
    },
    [candles, chart, containerRef],
  );

  // Bind non-blocking pointer listeners on the chart container so pan & wheel-zoom stay native!
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const prevCursor = container.style.cursor;
    container.style.cursor = 'crosshair';

    const flushHover = () => {
      rafRef.current = null;
      if (pendingClientXRef.current === null) return;
      const next = resolveBarAtClientX(pendingClientXRef.current);
      setHover(next);
    };

    const handlePointerMove = (event: PointerEvent) => {
      pendingClientXRef.current = event.clientX;
      if (rafRef.current === null && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafRef.current = window.requestAnimationFrame(flushHover);
      } else if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        flushHover();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (drawingManager.getActiveDrawing()) return;
      const rect = container.getBoundingClientRect();
      const localY = event.clientY - rect.top;
      const timeScaleHeight = readTimeScaleHeight(chart);
      if (rect.height > timeScaleHeight && localY > rect.height - timeScaleHeight) {
        return; // Allow dragging bottom time axis to scale without selecting a bar.
      }
      pointerDownRef.current = {
        x: event.clientX,
        y: event.clientY,
        pointerId: event.pointerId,
      };
    };

    const handlePointerUp = (event: PointerEvent) => {
      const start = pointerDownRef.current;
      pointerDownRef.current = null;
      if (!start || start.pointerId !== event.pointerId) return;
      if (drawingManager.getActiveDrawing()) return;

      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.hypot(dx, dy) > CLICK_DRAG_THRESHOLD_PX) {
        return; // User panned the chart — do not cut yet.
      }

      const snapped = resolveBarAtClientX(event.clientX) ?? hoverRef.current;
      if (snapped) {
        onSelectBarTime(snapped.timeSec);
      }
    };

    const handlePointerLeave = () => {
      pendingClientXRef.current = null;
      pointerDownRef.current = null;
      setHover(null);
    };

    container.addEventListener('pointermove', handlePointerMove, { passive: true });
    container.addEventListener('pointerdown', handlePointerDown);
    container.addEventListener('pointerup', handlePointerUp);
    container.addEventListener('pointerleave', handlePointerLeave);

    return () => {
      container.style.cursor = prevCursor;
      container.removeEventListener('pointermove', handlePointerMove);
      container.removeEventListener('pointerdown', handlePointerDown);
      container.removeEventListener('pointerup', handlePointerUp);
      container.removeEventListener('pointerleave', handlePointerLeave);
      if (rafRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [chart, containerRef, onSelectBarTime, resolveBarAtClientX]);

  const stopBannerEvent = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const dockedOffsetPx = !toolbarHidden && toolbarMode === 'docked' ? DOCKED_TOOLBAR_HEIGHT_PX : 0;
  const activeTimeScaleHeight = hover?.timeScaleHeight ?? readTimeScaleHeight(chart);
  const plotBottomOffsetPx = dockedOffsetPx + activeTimeScaleHeight;
  const pillBottomOffsetPx = dockedOffsetPx + Math.max(2, Math.round((activeTimeScaleHeight - 20) / 2));

  const rightShroudWidth = hover ? Math.max(0, hover.plotWidth - hover.x) : 0;
  const pillHalfWidth = 84;
  const pillLeft = hover
    ? hover.plotWidth > pillHalfWidth * 2
      ? Math.max(pillHalfWidth, Math.min(hover.plotWidth - pillHalfWidth, hover.x))
      : hover.x
    : 0;

  return (
    <div
      role="region"
      aria-label={tr('Select starting bar for replay')}
      data-testid="bar-replay-selector-overlay"
      className="pointer-events-none absolute inset-0 z-[26] select-none overflow-hidden"
    >
      {/* TradingView-style top selection hint banner */}
      <div
        data-testid="bar-replay-selector-banner"
        className="pointer-events-auto absolute top-2.5 left-1/2 z-[27] flex -translate-x-1/2 items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium shadow-md whitespace-nowrap"
        style={{
          backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
          borderColor: 'color-mix(in srgb, var(--drawing-tool-accent) 50%, var(--border-secondary))',
          color: 'var(--text-primary)',
        }}
        onPointerDown={stopBannerEvent}
        onMouseDown={stopBannerEvent}
        onClick={stopBannerEvent}
      >
        <Scissors size={12} strokeWidth={2} aria-hidden="true" style={{ color: 'var(--drawing-tool-accent)' }} />
        <span>{tr('Click on the chart to choose where replay starts')}</span>
        {onOpenDatePicker && (
          <button
            type="button"
            data-testid="bar-replay-selector-date-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpenDatePicker();
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors hover:bg-[var(--bg-tertiary)]"
            style={{ color: 'var(--drawing-tool-accent)' }}
          >
            <Calendar size={11} strokeWidth={2} aria-hidden="true" />
            <span>{tr('Date...')}</span>
          </button>
        )}
      </div>

      {hover && (
        <>
          {/* Dimmed future-bar shroud confined precisely to plot area */}
          <div
            data-testid="bar-replay-selector-shroud"
            className="pointer-events-none absolute top-0"
            style={{
              bottom: `${plotBottomOffsetPx}px`,
              left: `${hover.x}px`,
              width: `${rightShroudWidth}px`,
              backgroundColor: 'color-mix(in srgb, var(--bg-primary) 54%, transparent)',
            }}
          />

          {/* Vertical accent cut line */}
          <div
            data-testid="bar-replay-selector-line"
            className="pointer-events-none absolute top-0 w-[2px]"
            style={{
              bottom: `${plotBottomOffsetPx}px`,
              transform: `translate3d(${hover.x - 1}px, 0, 0)`,
              backgroundColor: 'var(--drawing-tool-accent)',
            }}
          />

          {/* Centered scissors icon on the vertical cut line */}
          <div
            className="pointer-events-none absolute flex h-6 w-6 items-center justify-center rounded-full shadow-sm"
            style={{
              top: `calc((100% - ${plotBottomOffsetPx}px) / 2)`,
              left: 0,
              transform: `translate3d(${hover.x - 12}px, -50%, 0)`,
              backgroundColor: 'var(--bg-primary)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-secondary)',
            }}
          >
            <Scissors size={13} strokeWidth={1.85} aria-hidden="true" />
          </div>

          {/* Bottom time-axis timestamp pill aligned dynamically onto the time scale */}
          <div
            data-testid="bar-replay-selector-time-pill"
            className="pointer-events-none absolute rounded px-2 py-0.5 text-[11px] font-medium shadow-sm whitespace-nowrap tabular-nums"
            style={{
              bottom: `${pillBottomOffsetPx}px`,
              left: 0,
              transform: `translate3d(${pillLeft}px, 0, 0) translateX(-50%)`,
              backgroundColor: 'var(--drawing-tool-accent)',
              color: '#ffffff',
              fontFamily: 'var(--font-mono)',
            }}
          >
            {`Re: ${formatSelectorTime(hover.timeSec, timeframe)}`}
          </div>
        </>
      )}
    </div>
  );
};

export const ReplayBarSelectorOverlay: React.FC<ReplayBarSelectorOverlayProps> = ({
  active,
  ...rest
}) => {
  if (!active) return null;
  return <ReplayBarSelectorOverlayContent {...rest} />;
};
