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
  containerWidth: number;
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatSelectorTime = (timeSec: number, timeframe: Timeframe): string => {
  const date = new Date(timeSec * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const day = pad2(date.getUTCDate());
  const month = SHORT_MONTHS[date.getUTCMonth()];
  const yearShort = String(date.getUTCFullYear()).slice(-2);
  if (timeframe === 'D1' || timeframe === 'W1' || timeframe === 'MN') {
    return `${day} ${month} '${yearShort}`;
  }
  const hours = pad2(date.getUTCHours());
  const minutes = pad2(date.getUTCMinutes());
  return `${day} ${month} '${yearShort} ${hours}:${minutes}`;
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
  const length = candles.length;
  if (length === 0) return -1;
  if (targetSec <= candles[0].time) return 0;
  if (targetSec >= candles[length - 1].time) return length - 1;

  let lo = 0;
  let hi = length - 1;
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
  const rightIdx = Math.min(length - 1, lo);
  return Math.abs(candles[leftIdx].time - targetSec) <= Math.abs(candles[rightIdx].time - targetSec)
    ? leftIdx
    : rightIdx;
};

const ReplayBarSelectorOverlayContent: React.FC<Omit<ReplayBarSelectorOverlayProps, 'active'>> = ({
  chart,
  containerRef,
  timeframe,
  candles,
  onSelectBarTime,
  onCancel,
}) => {
  const tr = useUiTranslation();
  const overlayRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverBarState | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onCancel]);

  const resolveBarAtClientX = useCallback(
    (clientX: number): HoverBarState | null => {
      if (candles.length === 0) return null;
      const targetEl = containerRef.current ?? overlayRef.current;
      const rect = targetEl?.getBoundingClientRect();
      const left = rect ? rect.left : 0;
      const width = rect ? rect.width : 0;
      const rawLocalX = clientX - left;
      const localX = width > 0 ? Math.max(0, Math.min(width, rawLocalX)) : Math.max(0, rawLocalX);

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
          // Chart instance may be disposed during rapid teardown; fall through safely.
        }
      }

      if (candleIndex < 0) {
        if (width > 0) {
          const ratio = Math.max(0, Math.min(1, localX / width));
          candleIndex = Math.round(ratio * (candles.length - 1));
        } else {
          candleIndex = candles.length - 1;
        }
      }

      const candle = candles[candleIndex];
      if (!candle) return null;

      const resolvedX = snappedX !== null ? snappedX : localX;
      const clampedX = width > 0 ? Math.max(0, Math.min(width, resolvedX)) : Math.max(0, resolvedX);

      return {
        x: clampedX,
        timeSec: candle.time,
        containerWidth: width,
      };
    },
    [candles, chart, containerRef],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      const next = resolveBarAtClientX(event.clientX);
      setHover(next);
    },
    [resolveBarAtClientX],
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      const snapped = resolveBarAtClientX(event.clientX) ?? hover;
      if (snapped) {
        onSelectBarTime(snapped.timeSec);
      }
    },
    [hover, onSelectBarTime, resolveBarAtClientX],
  );

  const handlePointerLeave = useCallback(() => {
    setHover(null);
  }, []);

  const stopEvent = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const handleContextMenu = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const pillLeft = hover
    ? hover.containerWidth > 140
      ? Math.max(70, Math.min(hover.containerWidth - 70, hover.x))
      : hover.x
    : 0;

  return (
    <div
      ref={overlayRef}
      role="region"
      aria-label={tr('Select starting bar for replay')}
      data-testid="bar-replay-selector-overlay"
      className="absolute inset-0 z-[26] cursor-crosshair select-none touch-none"
      onPointerMove={handlePointerMove}
      onPointerDown={handlePointerDown}
      onPointerLeave={handlePointerLeave}
      onMouseDown={stopEvent}
      onClick={stopEvent}
      onDoubleClick={stopEvent}
      onContextMenu={handleContextMenu}
    >
      {/* Top selection hint pill */}
      <div
        className="pointer-events-none absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium shadow-md whitespace-nowrap"
        style={{
          backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
          borderColor: 'var(--ctx-border, var(--border-secondary))',
          color: 'var(--ctx-text, var(--text-primary))',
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
          {/* Semi-transparent dimmed future-bar shroud to the right of the vertical line */}
          <div
            data-testid="bar-replay-selector-shroud"
            className="pointer-events-none absolute top-0 right-0 bottom-0"
            style={{
              left: `${hover.x}px`,
              backgroundColor: 'color-mix(in srgb, var(--bg-primary) 26%, rgba(15, 23, 42, 0.16))',
            }}
          />

          {/* Vertical accent cut line */}
          <div
            data-testid="bar-replay-selector-line"
            className="pointer-events-none absolute top-0 bottom-0 w-[2px]"
            style={{
              left: `${hover.x}px`,
              transform: 'translateX(-1px)',
              backgroundColor: 'var(--drawing-tool-accent)',
            }}
          />

          {/* Centered scissors badge on the vertical line */}
          <div
            className="pointer-events-none absolute top-1/2 flex h-7 w-7 items-center justify-center rounded-full shadow-md"
            style={{
              left: `${hover.x}px`,
              transform: 'translate(-50%, -50%)',
              backgroundColor: 'var(--drawing-tool-accent)',
              color: '#ffffff',
              border: '2px solid var(--bg-primary)',
            }}
          >
            <Scissors size={14} strokeWidth={2} aria-hidden="true" />
          </div>

          {/* Bottom timestamp pill */}
          <div
            data-testid="bar-replay-selector-time-pill"
            className="pointer-events-none absolute bottom-1 rounded px-2 py-0.5 text-[11px] font-medium shadow-sm whitespace-nowrap"
            style={{
              left: `${pillLeft}px`,
              transform: 'translateX(-50%)',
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
