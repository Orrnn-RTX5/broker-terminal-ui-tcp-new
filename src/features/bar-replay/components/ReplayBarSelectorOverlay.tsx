import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { IChartApi, Logical, Time } from 'lightweight-charts';
import { Scissors } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { Candle, Timeframe } from '../../../types/chart';

export interface ReplayBarSelectorOverlayProps {
  active: boolean;
  chart: IChartApi | null;
  containerRef: RefObject<HTMLDivElement | null>;
  timeframe: Timeframe;
  candles: readonly Candle[];
  onSelectBarTime: (timeSec: number) => void;
  onCancel: () => void;
}

interface HoverBarState {
  x: number;
  timeSec: number;
  plotWidth: number;
  containerWidth: number;
}

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const CLICK_DRAG_THRESHOLD_PX = 5;
const RIGHT_PRICE_SCALE_GUTTER_FALLBACK_PX = 64;
const BOTTOM_TIME_SCALE_GUTTER_PX = 28;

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
 * Interactive Bar Replay start-point selector overlay.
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
  onSelectBarTime,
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
      const rect = container.getBoundingClientRect();
      const localY = event.clientY - rect.top;
      if (rect.height > BOTTOM_TIME_SCALE_GUTTER_PX && localY > rect.height - BOTTOM_TIME_SCALE_GUTTER_PX) {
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
  }, [containerRef, onSelectBarTime, resolveBarAtClientX]);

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
      {/* Top selection hint pill */}
      <div
        className="pointer-events-none absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium shadow-md whitespace-nowrap"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--ctx-bg, var(--bg-elevated)) 92%, transparent)',
          borderColor: 'color-mix(in srgb, var(--drawing-tool-accent) 40%, var(--ctx-border, var(--border-secondary)))',
          color: 'var(--ctx-text, var(--text-primary))',
          backdropFilter: 'blur(8px)',
        }}
      >
        <Scissors
          size={13}
          strokeWidth={2}
          aria-hidden="true"
          style={{ color: 'var(--drawing-tool-accent)' }}
        />
        <span>{tr('Click a bar to start replay (Esc to cancel)')}</span>
      </div>

      {hover && (
        <>
          {/* Dimmed future-bar shroud confined to plot area (stops before right price scale) */}
          <div
            data-testid="bar-replay-selector-shroud"
            className="pointer-events-none absolute top-0 bottom-[26px]"
            style={{
              left: `${hover.x}px`,
              width: `${rightShroudWidth}px`,
              backgroundColor: 'color-mix(in srgb, var(--bg-primary) 54%, transparent)',
            }}
          />

          {/* Vertical RTX5 accent cut line */}
          <div
            data-testid="bar-replay-selector-line"
            className="pointer-events-none absolute top-0 bottom-[26px] w-[2px]"
            style={{
              transform: `translate3d(${hover.x - 1}px, 0, 0)`,
              backgroundColor: 'var(--drawing-tool-accent)',
              boxShadow: '0 0 8px color-mix(in srgb, var(--drawing-tool-accent) 55%, transparent)',
            }}
          />

          {/* Centered scissors badge on the vertical cut line */}
          <div
            className="pointer-events-none absolute top-1/2 flex h-7 w-7 items-center justify-center rounded-full shadow-md"
            style={{
              left: 0,
              transform: `translate3d(${hover.x - 14}px, -50%, 0)`,
              backgroundColor: 'var(--drawing-tool-accent)',
              color: '#ffffff',
              border: '2px solid var(--bg-primary)',
            }}
          >
            <Scissors size={14} strokeWidth={2} aria-hidden="true" />
          </div>

          {/* Bottom axis timestamp pill (aligned cleanly with time scale) */}
          <div
            data-testid="bar-replay-selector-time-pill"
            className="pointer-events-none absolute bottom-1 rounded px-2 py-0.5 text-[11px] font-medium shadow-sm whitespace-nowrap tabular-nums"
            style={{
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
