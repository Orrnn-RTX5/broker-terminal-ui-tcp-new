import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronDown,
  Flag,
  Loader2,
  Pause,
  Play,
  Scissors,
  Shuffle,
  SkipForward,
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
import { REPLAY_SPEED_OPTIONS, type ReplayUpdateInterval } from '../types';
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
  'flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]';

/**
 * Clean, minimal TradingView-style docked bottom Replay strip styled in RTX5 theme.
 */
export const ReplayToolbar: React.FC<ReplayToolbarProps> = ({
  panelId,
  timeframe,
}) => {
  const tr = useUiTranslation();

  const activePanelId = useReplayStore((s) => s.activePanelId);
  const status = useReplayStore((s) => s.status);
  const speed = useReplayStore((s) => s.speed);
  const updateInterval = useReplayStore((s) => s.updateInterval);
  const autoSelectInterval = useReplayStore((s) => s.autoSelectInterval);
  const availableIntervals = useReplayStore((s) => s.availableIntervals);

  const enterSelectionMode = useReplayStore((s) => s.enterSelectionMode);
  const setDatePickerOpen = useReplayStore((s) => s.setDatePickerOpen);
  const selectFirstAvailableDay = useReplayStore((s) => s.selectFirstAvailableDay);
  const selectRandomBar = useReplayStore((s) => s.selectRandomBar);
  const togglePlayPause = useReplayStore((s) => s.togglePlayPause);
  const stepForward = useReplayStore((s) => s.stepForward);
  const setSpeed = useReplayStore((s) => s.setSpeed);
  const setUpdateInterval = useReplayStore((s) => s.setUpdateInterval);
  const setAutoSelectInterval = useReplayStore((s) => s.setAutoSelectInterval);
  const jumpToRealtime = useReplayStore((s) => s.jumpToRealtime);
  const exitReplay = useReplayStore((s) => s.exitReplay);

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(null);
  const [startLabelMode, setStartLabelMode] = useState<'bar' | 'date'>('bar');
  const toolbarRef = useRef<HTMLDivElement>(null);

  const isVisible = activePanelId === panelId && status !== 'idle';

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
  const playbackDisabled = isSelecting || isBuffering;

  const currentIntervalLabel = formatUpdateIntervalLabel(
    autoSelectInterval ? 'auto' : updateInterval,
    timeframe,
  );
  const effectiveAutoLabel = formatUpdateIntervalLabel('auto', timeframe);

  const popoverStyle: React.CSSProperties = {
    backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
    borderColor: 'var(--ctx-border, var(--border-secondary))',
    color: 'var(--ctx-text, var(--text-primary))',
    boxShadow: 'var(--shadow-lg)',
  };

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={tr('Bar Replay controls')}
      data-testid="bar-replay-toolbar"
      className="absolute inset-x-0 bottom-0 z-[29] flex h-[36px] items-center justify-center border-t px-3 select-none"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        borderColor: 'var(--border-primary)',
        color: 'var(--text-primary)',
      }}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onWheel={stopPropagation}
      onContextMenu={handleContextMenu}
    >
      {/* Centered minimal playback controls */}
      <div className="flex items-center gap-1.5">
        {/* Start-point trigger & dropdown */}
        <div className="relative flex items-center">
          <button
            type="button"
            data-testid="bar-replay-select-bar-button"
            aria-label={startLabelMode === 'date' ? tr('Select date') : tr('Select bar')}
            aria-pressed={isSelecting}
            title={startLabelMode === 'date' ? tr('Select date') : tr('Select starting bar')}
            onClick={() => {
              setOpenMenu(null);
              if (startLabelMode === 'date') {
                setDatePickerOpen(true);
              } else {
                void enterSelectionMode();
              }
            }}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-l px-2 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{
              backgroundColor: isSelecting
                ? 'color-mix(in srgb, var(--drawing-tool-accent) 14%, transparent)'
                : 'transparent',
              color: isSelecting ? 'var(--drawing-tool-accent)' : 'var(--text-primary)',
            }}
          >
            {startLabelMode === 'date' ? (
              <Calendar size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Scissors size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{startLabelMode === 'date' ? tr('Select date') : tr('Select bar')}</span>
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
              className="absolute bottom-full left-0 mb-2 min-w-[200px] rounded-lg border p-1"
              style={popoverStyle}
            >
              <div
                className="px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {tr('SELECT STARTING POINT')}
              </div>
              <button
                type="button"
                role="menuitem"
                data-testid="bar-replay-start-option-bar"
                className={MENU_ITEM_BASE}
                onClick={() => {
                  setStartLabelMode('bar');
                  setOpenMenu(null);
                  void enterSelectionMode();
                }}
              >
                <span className="flex items-center gap-2">
                  <Scissors size={14} strokeWidth={1.8} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
                  <span>{tr('Bar')}</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="bar-replay-start-option-date"
                className={MENU_ITEM_BASE}
                onClick={() => {
                  setStartLabelMode('date');
                  setOpenMenu(null);
                  setDatePickerOpen(true);
                }}
              >
                <span className="flex items-center gap-2">
                  <Calendar size={14} strokeWidth={1.8} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
                  <span>{tr('Date...')}</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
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
              </button>
              <button
                type="button"
                role="menuitem"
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
              </button>
            </div>
          )}
        </div>

        {/* Hairline divider */}
        <span
          aria-hidden="true"
          className="mx-1 h-4 w-px shrink-0"
          style={{ backgroundColor: 'var(--border-primary)' }}
        />

        {/* Play / Pause toggle */}
        <button
          type="button"
          data-testid="bar-replay-play-pause"
          aria-label={isPlaying ? tr('Pause') : tr('Play')}
          aria-pressed={isPlaying}
          aria-busy={isBuffering || undefined}
          title={formatShortcutInTooltip(tr('Play / Pause (Shift+↓)'))}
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
              className="absolute bottom-full left-1/2 mb-2 min-w-[120px] -translate-x-1/2 rounded-lg border p-1"
              style={popoverStyle}
            >
              <div
                className="px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {tr('SPEED')}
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
                    <span className="text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                      {tr('steps/s')}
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
              className="absolute bottom-full left-1/2 mb-2 min-w-[192px] -translate-x-1/2 rounded-lg border p-1"
              style={popoverStyle}
            >
              <div
                className="px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase"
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

        {/* Hairline divider */}
        <span
          aria-hidden="true"
          className="mx-1 h-4 w-px shrink-0"
          style={{ backgroundColor: 'var(--border-primary)' }}
        />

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
      </div>

      {/* Far-right Close (Exit Replay) button — matching TradingView's clean layout */}
      <div className="absolute right-2.5 flex items-center">
        <button
          type="button"
          data-testid="bar-replay-close"
          aria-label={tr('Exit Bar Replay')}
          title={tr('Exit Bar Replay')}
          onClick={() => {
            setOpenMenu(null);
            exitReplay({ saveSession: true, showSummary: true });
          }}
          className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
          style={{ color: 'var(--text-secondary)' }}
        >
          <X size={15} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
