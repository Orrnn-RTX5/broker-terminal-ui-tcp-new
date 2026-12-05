import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Flag,
  GripVertical,
  Link2,
  Loader2,
  PanelBottom,
  Pause,
  PictureInPicture2,
  Play,
  Scissors,
  Shuffle,
  SkipForward,
  StepBack,
  StepForward,
  X,
} from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatShortcutInTooltip } from '../../../utils/platformShortcut';
import type { Timeframe } from '../../../types/chart';
import {
  formatUpdateIntervalLabel,
  getSupportedUpdateIntervals,
  ORDERED_UPDATE_INTERVALS,
} from '../aggregation';
import { REPLAY_SPEED_OPTIONS, type ReplaySpeed, type ReplayStartMode, type ReplayUpdateInterval } from '../types';
import { useReplayStore } from '../useReplayStore';
import './replay-trading-tab.css';

export interface ReplayToolbarProps {
  panelId: string;
  timeframe: Timeframe;
  onOpenSettings?: () => void;
  showSettingsButton?: boolean;
}

type OpenMenuKind = 'start' | 'speed' | 'interval' | null;

const ICON_BTN_BASE =
  'inline-flex h-7 w-7 items-center justify-center rounded transition-colors select-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]';

const PILL_BTN_BASE =
  'inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium transition-colors select-none whitespace-nowrap tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]';

const MENU_ITEM_BASE =
  'flex w-full cursor-pointer items-center justify-between gap-3 whitespace-nowrap rounded px-2 py-1 text-left text-xs transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]';

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatSpeedRateLabel = (speed: ReplaySpeed): string => {
  if (speed >= 1) {
    return `${speed} upd / 1s`;
  }
  const secondsPerUpdate = Math.round(1 / speed);
  return `1 upd / ${secondsPerUpdate}s`;
};

const START_MODE_META: Record<ReplayStartMode, { label: string; title: string }> = {
  bar: { label: 'Select bar', title: 'Select starting bar' },
  date: { label: 'Select date', title: 'Select date' },
  'first-available': { label: 'Select first available date', title: 'Jump to first available date' },
  random: { label: 'Select random bar', title: 'Jump to random historical bar' },
};

const formatToolbarCursorTime = (cursorSec: number, timeframe: Timeframe): string => {
  const date = new Date(cursorSec * 1000);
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

/**
 * TradingView-parity Bar Replay toolbar supporting both docked bottom bar and
 * draggable floating pill mode, step back/forward, slow-motion speeds, cursor
 * timestamp readout, and multi-chart sync toggle.
 */
export const ReplayToolbar: React.FC<ReplayToolbarProps> = ({
  panelId,
  timeframe,
}) => {
  const tr = useUiTranslation();

  const activePanelId = useReplayStore((s) => s.activePanelId);
  const status = useReplayStore((s) => s.status);
  const startMode = useReplayStore((s) => s.startMode);
  const cursorSec = useReplayStore((s) => s.cursorSec);
  const speed = useReplayStore((s) => s.speed);
  const updateInterval = useReplayStore((s) => s.updateInterval);
  const autoSelectInterval = useReplayStore((s) => s.autoSelectInterval);
  const availableIntervals = useReplayStore((s) => s.availableIntervals);
  const canStepBack = useReplayStore((s) => s.canStepBack);
  const toolbarMode = useReplayStore((s) => s.toolbarMode);
  const toolbarHidden = useReplayStore((s) => s.toolbarHidden);
  const syncAllPanels = useReplayStore((s) => s.syncAllPanels);
  const mountedPanelCount = useReplayStore((s) => s.mountedPanelCount);

  const enterSelectionMode = useReplayStore((s) => s.enterSelectionMode);
  const setDatePickerOpen = useReplayStore((s) => s.setDatePickerOpen);
  const selectFirstAvailableDay = useReplayStore((s) => s.selectFirstAvailableDay);
  const selectRandomBar = useReplayStore((s) => s.selectRandomBar);
  const togglePlayPause = useReplayStore((s) => s.togglePlayPause);
  const stepForward = useReplayStore((s) => s.stepForward);
  const stepBack = useReplayStore((s) => s.stepBack);
  const setSpeed = useReplayStore((s) => s.setSpeed);
  const setUpdateInterval = useReplayStore((s) => s.setUpdateInterval);
  const setAutoSelectInterval = useReplayStore((s) => s.setAutoSelectInterval);
  const toggleToolbarMode = useReplayStore((s) => s.toggleToolbarMode);
  const setToolbarHidden = useReplayStore((s) => s.setToolbarHidden);
  const toggleSyncAllPanels = useReplayStore((s) => s.toggleSyncAllPanels);
  const jumpToRealtime = useReplayStore((s) => s.jumpToRealtime);
  const requestExitReplay = useReplayStore((s) => s.requestExitReplay);

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(null);
  const [floatingOffset, setFloatingOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDraggingBar, setIsDraggingBar] = useState(false);

  const toolbarRef = useRef<HTMLDivElement>(null);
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

  const isVisible = activePanelId === panelId && status !== 'idle';
  const isFloating = toolbarMode === 'floating';

  useEffect(() => {
    if (!openMenu) return;

    const handlePointerDownOutside = (event: PointerEvent) => {
      const target = event.target;
      if (toolbarRef.current && target instanceof Node && !toolbarRef.current.contains(target)) {
        setOpenMenu(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpenMenu(null);
      }
    };

    document.addEventListener('pointerdown', handlePointerDownOutside, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDownOutside, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!isDraggingBar) return;

    const handlePointerMove = (event: PointerEvent) => {
      const drag = dragStartRef.current;
      if (!drag) return;
      const nextX = Math.max(drag.minX, Math.min(drag.maxX, drag.originX + (event.clientX - drag.clientX)));
      const nextY = Math.max(drag.minY, Math.min(drag.maxY, drag.originY + (event.clientY - drag.clientY)));
      setFloatingOffset({ x: Math.round(nextX), y: Math.round(nextY) });
    };

    const stopDrag = () => {
      dragStartRef.current = null;
      setIsDraggingBar(false);
    };

    window.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('pointerup', stopDrag, true);
    window.addEventListener('pointercancel', stopDrag, true);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('pointerup', stopDrag, true);
      window.removeEventListener('pointercancel', stopDrag, true);
    };
  }, [isDraggingBar]);

  const handleStartDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!isFloating) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    setOpenMenu(null);

    const barEl = toolbarRef.current;
    const parentEl = barEl?.parentElement;
    let minX = -320;
    let maxX = 320;
    let minY = -480;
    let maxY = 12;

    if (barEl && parentEl) {
      const parentRect = parentEl.getBoundingClientRect();
      const barRect = barEl.getBoundingClientRect();
      const halfSpanX = Math.max(0, (parentRect.width - barRect.width) / 2 - 8);
      minX = -halfSpanX;
      maxX = halfSpanX;
      const maxUp = Math.max(0, parentRect.height - barRect.height - 48);
      minY = -maxUp;
      maxY = 24;
    }

    dragStartRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      originX: floatingOffset.x,
      originY: floatingOffset.y,
      minX,
      maxX,
      minY,
      maxY,
    };
    setIsDraggingBar(true);
  }, [floatingOffset.x, floatingOffset.y, isFloating]);

  const concreteIntervals = useMemo(() => {
    const source: readonly ReplayUpdateInterval[] =
      availableIntervals.length > 0
        ? availableIntervals
        : getSupportedUpdateIntervals([timeframe]);
    const allowed = new Set<ReplayUpdateInterval>(source);
    return ORDERED_UPDATE_INTERVALS.filter((item) => allowed.has(item));
  }, [availableIntervals, timeframe]);

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const handleContextMenu = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  }, []);

  if (!isVisible) return null;

  const isSelecting = status === 'selecting';
  const isBuffering = status === 'buffering';
  const isPlaying = status === 'playing';
  const isEnded = status === 'ended';

  if (toolbarHidden) {
    return (
      <button
        type="button"
        data-testid="bar-replay-show-toolbar"
        aria-label={tr('Show replay bar')}
        title={tr('Show replay bar')}
        onPointerDown={stopPropagation}
        onMouseDown={stopPropagation}
        onClick={(event) => {
          event.stopPropagation();
          setToolbarHidden(false);
        }}
        onDoubleClick={stopPropagation}
        onWheel={stopPropagation}
        onContextMenu={handleContextMenu}
        className="absolute bottom-0 left-1/2 z-[29] inline-flex h-[20px] -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-t-md border border-b-0 px-2.5 text-[11px] font-medium whitespace-nowrap shadow-sm transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)] select-none"
        style={{
          backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
          borderColor: 'var(--ctx-border, var(--border-secondary))',
          color: 'var(--text-secondary)',
        }}
      >
        <Eye
          size={12}
          strokeWidth={1.9}
          aria-hidden="true"
          style={isPlaying ? { color: 'var(--drawing-tool-accent)' } : undefined}
        />
        <span>{tr('Replay')}</span>
        <ChevronUp size={12} strokeWidth={2} aria-hidden="true" />
      </button>
    );
  }

  const playbackDisabled = isSelecting || isBuffering || isEnded;
  const stepBackDisabled = isSelecting || isBuffering || !canStepBack;
  const startMeta = START_MODE_META[startMode] ?? START_MODE_META.bar;

  const currentIntervalLabel = formatUpdateIntervalLabel(
    autoSelectInterval ? 'auto' : updateInterval,
    timeframe,
  );
  const effectiveAutoLabel = formatUpdateIntervalLabel('auto', timeframe);
  const cursorTimeLabel = cursorSec !== null && !isSelecting
    ? formatToolbarCursorTime(cursorSec, timeframe)
    : '';
  const showSyncToggle = mountedPanelCount > 1;

  const popoverStyle: React.CSSProperties = {
    backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
    borderColor: 'var(--ctx-border, var(--border-secondary))',
    color: 'var(--ctx-text, var(--text-primary))',
    boxShadow: 'var(--shadow-lg)',
  };

  const containerClassName = isFloating
    ? 'absolute bottom-[40px] left-1/2 z-[29] flex h-[38px] max-w-[calc(100%-16px)] items-center gap-1 rounded-lg border px-2 shadow-xl select-none'
    : 'absolute inset-x-0 bottom-0 z-[29] flex h-[36px] items-center justify-center border-t px-3 select-none';

  const containerStyle: React.CSSProperties = isFloating
    ? {
        backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
        borderColor: 'var(--ctx-border, var(--border-secondary))',
        color: 'var(--text-primary)',
        transform: `translate3d(calc(-50% + ${floatingOffset.x}px), ${floatingOffset.y}px, 0)`,
        boxShadow: 'var(--shadow-xl, 0 10px 28px rgba(0, 0, 0, 0.38))',
      }
    : {
        backgroundColor: 'var(--bg-secondary)',
        borderColor: 'var(--border-primary)',
        color: 'var(--text-primary)',
      };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={tr('Bar Replay controls')}
      data-testid="bar-replay-toolbar"
      data-toolbar-mode={toolbarMode}
      className={containerClassName}
      style={containerStyle}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onWheel={stopPropagation}
      onContextMenu={handleContextMenu}
    >
      {/* Drag grip handle in TradingView floating pill mode */}
      {isFloating && (
        <div
          data-testid="bar-replay-drag-handle"
          role="presentation"
          title={tr('Drag toolbar')}
          onPointerDown={handleStartDrag}
          className="inline-flex h-7 w-4 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--bg-tertiary)]"
          style={{
            color: 'var(--text-tertiary)',
            cursor: isDraggingBar ? 'grabbing' : 'grab',
            touchAction: 'none',
          }}
        >
          <GripVertical size={13} strokeWidth={2} aria-hidden="true" />
        </div>
      )}

      {/* Centered playback controls */}
      <div className="flex items-center gap-1">
        {/* Start-point trigger & dropdown */}
        <div className="relative flex items-center">
          <button
            type="button"
            data-testid="bar-replay-select-bar-button"
            data-start-mode={startMode}
            aria-label={tr(startMeta.label)}
            aria-pressed={startMode === 'bar' && isSelecting}
            title={tr(startMeta.title)}
            onClick={() => {
              setOpenMenu(null);
              if (startMode === 'date') {
                setDatePickerOpen(true);
              } else if (startMode === 'first-available') {
                void selectFirstAvailableDay();
              } else if (startMode === 'random') {
                void selectRandomBar();
              } else {
                void enterSelectionMode();
              }
            }}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-l bg-transparent px-2 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{
              color: isSelecting ? 'var(--drawing-tool-accent)' : 'var(--text-primary)',
            }}
          >
            {startMode === 'date' ? (
              <Calendar size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : startMode === 'first-available' ? (
              <Flag size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : startMode === 'random' ? (
              <Shuffle size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Scissors size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{tr(startMeta.label)}</span>
          </button>

          <button
            type="button"
            data-testid="bar-replay-start-menu-trigger"
            aria-label={tr('Select starting point')}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'start'}
            title={tr('Select starting point')}
            onClick={() => setOpenMenu((prev) => (prev === 'start' ? null : 'start'))}
            className="inline-flex h-7 w-5 cursor-pointer items-center justify-center rounded-r transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <ChevronDown
              size={13}
              strokeWidth={1.9}
              aria-hidden="true"
              className={`transition-transform duration-150 ${openMenu === 'start' ? 'rotate-180' : ''}`}
            />
          </button>

          {openMenu === 'start' && (
            <div
              role="menu"
              aria-label={tr('Select starting point')}
              data-testid="bar-replay-start-menu"
              className="absolute bottom-full left-0 mb-2 w-max max-w-[calc(100vw-16px)] rounded-lg border p-1"
              style={popoverStyle}
            >
              <div
                className="px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase whitespace-nowrap"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {tr('SELECT STARTING POINT')}
              </div>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={startMode === 'bar'}
                data-testid="bar-replay-start-option-bar"
                className={MENU_ITEM_BASE}
                onClick={() => {
                  setOpenMenu(null);
                  void enterSelectionMode();
                }}
              >
                <span className="flex items-center gap-2">
                  <Scissors size={14} strokeWidth={1.8} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
                  <span>{tr('Bar')}</span>
                </span>
                {startMode === 'bar' && <Check size={12} strokeWidth={2.4} aria-hidden="true" style={{ color: 'var(--drawing-tool-accent)' }} />}
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={startMode === 'date'}
                data-testid="bar-replay-start-option-date"
                className={MENU_ITEM_BASE}
                onClick={() => {
                  setOpenMenu(null);
                  setDatePickerOpen(true);
                }}
              >
                <span className="flex items-center gap-2">
                  <Calendar size={14} strokeWidth={1.8} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
                  <span>{tr('Date...')}</span>
                </span>
                {startMode === 'date' && <Check size={12} strokeWidth={2.4} aria-hidden="true" style={{ color: 'var(--drawing-tool-accent)' }} />}
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={startMode === 'first-available'}
                data-testid="bar-replay-start-option-first"
                className={MENU_ITEM_BASE}
                onClick={() => {
                  setOpenMenu(null);
                  void selectFirstAvailableDay();
                }}
              >
                <span className="flex items-center gap-2">
                  <Flag size={14} strokeWidth={1.8} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
                  <span>{tr('First available date')}</span>
                </span>
                {startMode === 'first-available' && <Check size={12} strokeWidth={2.4} aria-hidden="true" style={{ color: 'var(--drawing-tool-accent)' }} />}
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={startMode === 'random'}
                data-testid="bar-replay-start-option-random"
                className={MENU_ITEM_BASE}
                onClick={() => {
                  setOpenMenu(null);
                  void selectRandomBar();
                }}
              >
                <span className="flex items-center gap-2">
                  <Shuffle size={14} strokeWidth={1.8} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
                  <span>{tr('Random bar')}</span>
                </span>
                {startMode === 'random' && <Check size={12} strokeWidth={2.4} aria-hidden="true" style={{ color: 'var(--drawing-tool-accent)' }} />}
              </button>
            </div>
          )}
        </div>

        {/* Hairline divider */}
        <span
          aria-hidden="true"
          className="mx-0.5 h-4 w-px shrink-0"
          style={{ backgroundColor: 'var(--border-primary)' }}
        />

        {/* Step back one bar */}
        <button
          type="button"
          data-testid="bar-replay-step-back"
          aria-label={tr('Step back')}
          title={formatShortcutInTooltip(tr('Step back (Shift+←)'))}
          disabled={stepBackDisabled}
          onClick={() => {
            if (!stepBackDisabled) {
              setOpenMenu(null);
              void stepBack();
            }
          }}
          className={[
            ICON_BTN_BASE,
            stepBackDisabled
              ? 'cursor-not-allowed opacity-40'
              : 'cursor-pointer hover:bg-[var(--bg-tertiary)]',
          ].join(' ')}
          style={{ color: 'var(--text-primary)' }}
        >
          <StepBack size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>

        {/* Play / Pause toggle */}
        <button
          type="button"
          data-testid="bar-replay-play-pause"
          aria-label={isPlaying ? tr('Pause') : tr('Play')}
          aria-pressed={isPlaying}
          aria-busy={isBuffering || undefined}
          title={formatShortcutInTooltip(tr('Play / Pause (Shift+↓ / Space)'))}
          disabled={playbackDisabled}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            if (!playbackDisabled) {
              setOpenMenu(null);
              togglePlayPause();
            }
          }}
          className={[
            ICON_BTN_BASE,
            'rtx-replay-toolbar-play-btn',
            playbackDisabled
              ? 'cursor-not-allowed opacity-40'
              : 'cursor-pointer',
          ].join(' ')}
          style={{
            backgroundColor: 'transparent',
            color: isPlaying ? 'var(--drawing-tool-accent)' : 'var(--text-primary)',
          }}
        >
          {isBuffering ? (
            <Loader2 size={15} strokeWidth={2} className="animate-spin" aria-hidden="true" />
          ) : isPlaying ? (
            <Pause size={15} strokeWidth={2} fill="currentColor" aria-hidden="true" />
          ) : (
            <Play size={15} strokeWidth={1.9} aria-hidden="true" />
          )}
        </button>

        {/* Forward one step */}
        <button
          type="button"
          data-testid="bar-replay-forward"
          aria-label={tr('Forward')}
          title={formatShortcutInTooltip(tr('Forward (Shift+→)'))}
          disabled={playbackDisabled}
          onClick={() => {
            if (!playbackDisabled) {
              setOpenMenu(null);
              void stepForward();
            }
          }}
          className={[
            ICON_BTN_BASE,
            playbackDisabled
              ? 'cursor-not-allowed opacity-40'
              : 'cursor-pointer hover:bg-[var(--bg-tertiary)]',
          ].join(' ')}
          style={{ color: 'var(--text-primary)' }}
        >
          <StepForward size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>

        {/* Speed pill */}
        <div className="relative flex items-center">
          <button
            type="button"
            data-testid="bar-replay-speed-trigger"
            aria-label={tr('Playback speed')}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'speed'}
            title={tr('Playback speed')}
            onClick={() => setOpenMenu((prev) => (prev === 'speed' ? null : 'speed'))}
            className={`${PILL_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
            style={{
              color: openMenu === 'speed' ? 'var(--drawing-tool-accent)' : 'var(--text-primary)',
              backgroundColor: openMenu === 'speed'
                ? 'color-mix(in srgb, var(--drawing-tool-accent) 14%, transparent)'
                : 'transparent',
            }}
          >
            <span>{`${speed}x`}</span>
          </button>

          {openMenu === 'speed' && (
            <div
              role="menu"
              aria-label={tr('Playback speed')}
              data-testid="bar-replay-speed-menu"
              className="absolute bottom-full left-1/2 mb-2 w-max max-w-[calc(100vw-16px)] -translate-x-1/2 rounded-lg border p-1"
              style={popoverStyle}
            >
              <div
                className="px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase whitespace-nowrap"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {tr('REPLAY SPEED')}
              </div>
              {REPLAY_SPEED_OPTIONS.map((option) => {
                const selected = option === speed;
                return (
                  <button
                    key={option}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    data-testid={`bar-replay-speed-option-${option}`}
                    className={`${MENU_ITEM_BASE} tabular-nums`}
                    style={
                      selected
                        ? {
                            backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)',
                            color: 'var(--drawing-tool-accent)',
                            fontWeight: 600,
                          }
                        : undefined
                    }
                    onClick={() => {
                      setSpeed(option);
                      setOpenMenu(null);
                    }}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="inline-flex w-3 items-center justify-center">
                        {selected && <Check size={12} strokeWidth={2.4} aria-hidden="true" />}
                      </span>
                      <span>{`${option}x`}</span>
                    </span>
                    <span className="text-[10px] whitespace-nowrap" style={{ color: 'var(--text-tertiary)' }}>
                      {formatSpeedRateLabel(option)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Update interval pill */}
        <div className="relative flex items-center">
          <button
            type="button"
            data-testid="bar-replay-interval-trigger"
            aria-label={tr('Update interval')}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'interval'}
            title={tr('Update interval')}
            onClick={() => setOpenMenu((prev) => (prev === 'interval' ? null : 'interval'))}
            className={`${PILL_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
            style={{
              color: openMenu === 'interval' ? 'var(--drawing-tool-accent)' : 'var(--text-primary)',
              backgroundColor: openMenu === 'interval'
                ? 'color-mix(in srgb, var(--drawing-tool-accent) 14%, transparent)'
                : 'transparent',
            }}
          >
            <span>{currentIntervalLabel}</span>
          </button>

          {openMenu === 'interval' && (
            <div
              role="menu"
              aria-label={tr('Update interval')}
              data-testid="bar-replay-interval-menu"
              className="absolute bottom-full left-1/2 mb-2 w-max max-w-[calc(100vw-16px)] -translate-x-1/2 rounded-lg border p-1"
              style={popoverStyle}
            >
              <div
                className="px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase whitespace-nowrap"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {tr('UPDATE INTERVAL')}
              </div>

              {concreteIntervals.map((item) => {
                const selected = !autoSelectInterval && updateInterval === item;
                const itemLabel = formatUpdateIntervalLabel(item, timeframe);
                return (
                  <button
                    key={item}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    data-testid={`bar-replay-interval-option-${item}`}
                    className={`${MENU_ITEM_BASE} tabular-nums`}
                    style={
                      selected
                        ? {
                            backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)',
                            color: 'var(--drawing-tool-accent)',
                            fontWeight: 600,
                          }
                        : undefined
                    }
                    onClick={() => {
                      setAutoSelectInterval(false);
                      setUpdateInterval(item);
                      setOpenMenu(null);
                    }}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="inline-flex w-3 items-center justify-center">
                        {selected && <Check size={12} strokeWidth={2.4} aria-hidden="true" />}
                      </span>
                      <span>{itemLabel}</span>
                    </span>
                  </button>
                );
              })}

              <div
                className="my-1 h-px"
                style={{ backgroundColor: 'var(--border-secondary)' }}
              />

              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={autoSelectInterval}
                data-testid="bar-replay-auto-interval-toggle"
                className={MENU_ITEM_BASE}
                onClick={() => {
                  const nextAuto = !autoSelectInterval;
                  setAutoSelectInterval(nextAuto);
                  if (nextAuto) {
                    setUpdateInterval('auto');
                  }
                }}
              >
                <span className="flex flex-col">
                  <span>{tr('Auto select interval')}</span>
                  <span className="text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                    {`${tr('Same as chart')} (${effectiveAutoLabel})`}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors"
                  style={{
                    backgroundColor: autoSelectInterval
                      ? 'var(--drawing-tool-accent)'
                      : 'var(--border-secondary)',
                  }}
                >
                  <span
                    className="inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform"
                    style={{
                      transform: autoSelectInterval ? 'translateX(14px)' : 'translateX(2px)',
                    }}
                  />
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Current replay cursor timestamp readout */}
        {cursorTimeLabel && (
          <>
            <span
              aria-hidden="true"
              className="mx-0.5 h-4 w-px shrink-0"
              style={{ backgroundColor: 'var(--border-primary)' }}
            />
            <span
              data-testid="bar-replay-cursor-time"
              title={tr('Current replay bar time (UTC)')}
              className="hidden px-1.5 text-[11px] font-medium whitespace-nowrap tabular-nums sm:inline-flex"
              style={{
                color: 'var(--text-secondary)',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {cursorTimeLabel}
            </span>
          </>
        )}

        {/* Hairline divider */}
        <span
          aria-hidden="true"
          className="mx-0.5 h-4 w-px shrink-0"
          style={{ backgroundColor: 'var(--border-primary)' }}
        />

        {/* Multi-chart sync toggle (visible when 2+ chart panels are open) */}
        {showSyncToggle && (
          <button
            type="button"
            data-testid="bar-replay-sync-charts"
            aria-label={tr('Sync all charts')}
            aria-pressed={syncAllPanels}
            title={syncAllPanels ? tr('Synced across all open charts (click to disable)') : tr('Sync replay across all open charts')}
            onClick={() => {
              setOpenMenu(null);
              toggleSyncAllPanels();
            }}
            className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
            style={{
              backgroundColor: syncAllPanels
                ? 'color-mix(in srgb, var(--drawing-tool-accent) 14%, transparent)'
                : 'transparent',
              color: syncAllPanels ? 'var(--drawing-tool-accent)' : 'var(--text-secondary)',
            }}
          >
            <Link2 size={14} strokeWidth={1.9} aria-hidden="true" />
          </button>
        )}

        {/* Jump to real-time chart */}
        <button
          type="button"
          data-testid="bar-replay-jump-realtime"
          aria-label={tr('Jump to real-time chart')}
          title={tr('Jump to real-time chart')}
          onClick={() => {
            setOpenMenu(null);
            jumpToRealtime();
          }}
          className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
          style={{ color: 'var(--text-primary)' }}
        >
          <SkipForward size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>

        {/* Float / Dock toggle */}
        <button
          type="button"
          data-testid="bar-replay-toolbar-mode-toggle"
          aria-label={isFloating ? tr('Dock replay bar') : tr('Float replay bar')}
          aria-pressed={isFloating}
          title={isFloating ? tr('Dock replay bar to bottom') : tr('Switch to floating draggable bar')}
          onClick={() => {
            setOpenMenu(null);
            setFloatingOffset({ x: 0, y: 0 });
            toggleToolbarMode();
          }}
          className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
          style={{ color: 'var(--text-secondary)' }}
        >
          {isFloating ? (
            <PanelBottom size={14} strokeWidth={1.9} aria-hidden="true" />
          ) : (
            <PictureInPicture2 size={14} strokeWidth={1.9} aria-hidden="true" />
          )}
        </button>

        {/* Hide replay bar */}
        <button
          type="button"
          data-testid="bar-replay-hide-toolbar"
          aria-label={tr('Hide replay bar')}
          title={tr('Hide replay bar')}
          onClick={() => {
            setOpenMenu(null);
            setToolbarHidden(true);
          }}
          className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
          style={{ color: 'var(--text-secondary)' }}
        >
          <EyeOff size={14} strokeWidth={1.9} aria-hidden="true" />
        </button>

        {/* Close button inline in floating mode */}
        {isFloating && (
          <button
            type="button"
            data-testid="bar-replay-close"
            aria-label={tr('Exit Bar Replay')}
            title={tr('Exit Bar Replay')}
            onClick={() => {
              setOpenMenu(null);
              requestExitReplay();
            }}
            className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={15} strokeWidth={1.9} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Far-right Close (Exit Replay) button in docked mode */}
      {!isFloating && (
        <div className="absolute right-2.5 flex items-center">
          <button
            type="button"
            data-testid="bar-replay-close"
            aria-label={tr('Exit Bar Replay')}
            title={tr('Exit Bar Replay')}
            onClick={() => {
              setOpenMenu(null);
              requestExitReplay();
            }}
            className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={15} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
};
