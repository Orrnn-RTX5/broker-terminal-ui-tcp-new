import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  ChevronDown,
  Flag,
  Pause,
  Play,
  Scissors,
  Shuffle,
  SkipForward,
  SlidersHorizontal,
  StepBack,
  StepForward,
  X,
} from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { Timeframe } from '../../../types/chart';
import {
  formatUpdateIntervalLabel,
  getSupportedUpdateIntervals,
  ORDERED_UPDATE_INTERVALS,
} from '../aggregation';
import { isReplayTradingEnabled } from '../flags';
import { REPLAY_SPEED_OPTIONS, type ReplayUpdateInterval } from '../types';
import { useReplayStore } from '../useReplayStore';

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
  'inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium transition-colors select-none whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]';

const MENU_ITEM_BASE =
  'flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]';

export const ReplayToolbar: React.FC<ReplayToolbarProps> = ({
  panelId,
  timeframe,
  onOpenSettings,
  showSettingsButton,
}) => {
  const tr = useUiTranslation();

  const activePanelId = useReplayStore((s) => s.activePanelId);
  const status = useReplayStore((s) => s.status);
  const speed = useReplayStore((s) => s.speed);
  const updateInterval = useReplayStore((s) => s.updateInterval);
  const autoSelectInterval = useReplayStore((s) => s.autoSelectInterval);
  const availableIntervals = useReplayStore((s) => s.availableIntervals);
  const canStepBack = useReplayStore((s) => s.canStepBack);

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
  const jumpToRealtime = useReplayStore((s) => s.jumpToRealtime);
  const exitReplay = useReplayStore((s) => s.exitReplay);
  const setSettingsOpen = useReplayStore((s) => s.setSettingsOpen);

  const [openMenu, setOpenMenu] = useState<OpenMenuKind>(null);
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
  const stepBackDisabled = !canStepBack || playbackDisabled;
  const shouldShowSettings = showSettingsButton ?? isReplayTradingEnabled();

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
      className="absolute bottom-9 left-1/2 z-[29] flex -translate-x-1/2 items-center gap-1 rounded-lg border px-1.5 py-1 shadow-lg select-none"
      style={{
        backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
        borderColor: 'var(--ctx-border, var(--border-secondary))',
        color: 'var(--ctx-text, var(--text-primary))',
        boxShadow: 'var(--shadow-lg)',
      }}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onWheel={stopPropagation}
      onContextMenu={handleContextMenu}
    >
      {/* Start-point split button & dropdown */}
      <div className="relative flex items-center">
        <div
          className="flex items-center overflow-hidden rounded border"
          style={{
            borderColor: isSelecting
              ? 'color-mix(in srgb, var(--drawing-tool-accent) 60%, transparent)'
              : 'var(--border-secondary)',
            backgroundColor: isSelecting
              ? 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)'
              : 'var(--bg-tertiary)',
          }}
        >
          <button
            type="button"
            data-testid="bar-replay-select-bar-button"
            aria-label={tr('Select bar')}
            aria-pressed={isSelecting}
            title={tr('Select starting bar')}
            onClick={() => {
              setOpenMenu(null);
              void enterSelectionMode();
            }}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 px-2 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{
              color: isSelecting ? 'var(--drawing-tool-accent)' : 'var(--ctx-text, var(--text-primary))',
            }}
          >
            <Scissors size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>{tr('Select bar')}</span>
          </button>
          <span
            aria-hidden="true"
            className="h-4 w-px"
            style={{ backgroundColor: 'var(--border-secondary)' }}
          />
          <button
            type="button"
            data-testid="bar-replay-start-menu-trigger"
            aria-label={tr('Select starting point')}
            aria-haspopup="menu"
            aria-expanded={openMenu === 'start'}
            title={tr('Select starting point')}
            onClick={() => setOpenMenu((prev) => (prev === 'start' ? null : 'start'))}
            className="inline-flex h-7 w-6 cursor-pointer items-center justify-center transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        {openMenu === 'start' && (
          <div
            role="menu"
            aria-label={tr('Select starting point')}
            data-testid="bar-replay-start-menu"
            className="absolute bottom-full left-0 mb-1.5 min-w-[196px] rounded-lg border p-1"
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

      {/* Divider */}
      <span
        aria-hidden="true"
        className="mx-0.5 h-5 w-px shrink-0"
        style={{ backgroundColor: 'var(--border-secondary)' }}
      />

      {/* Step Back */}
      <button
        type="button"
        data-testid="bar-replay-step-back"
        aria-label={tr('Step back')}
        title={tr('Step back')}
        disabled={stepBackDisabled}
        onClick={() => {
          void stepBack();
        }}
        className={[
          ICON_BTN_BASE,
          stepBackDisabled
            ? 'cursor-not-allowed opacity-40'
            : 'cursor-pointer hover:bg-[var(--bg-tertiary)]',
        ].join(' ')}
        style={{ color: stepBackDisabled ? 'var(--text-tertiary)' : 'var(--ctx-text, var(--text-primary))' }}
      >
        <StepBack size={15} strokeWidth={1.9} aria-hidden="true" />
      </button>

      {/* Play / Pause */}
      <button
        type="button"
        data-testid="bar-replay-play-pause"
        aria-label={isPlaying ? tr('Pause') : tr('Play')}
        aria-pressed={isPlaying}
        title={`${tr('Play / Pause')} (Shift+↓)`}
        disabled={playbackDisabled}
        onClick={() => {
          void togglePlayPause();
        }}
        className={[
          ICON_BTN_BASE,
          playbackDisabled
            ? 'cursor-not-allowed opacity-40'
            : 'cursor-pointer hover:bg-[var(--bg-tertiary)]',
        ].join(' ')}
        style={
          isPlaying
            ? {
                backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 18%, transparent)',
                color: 'var(--drawing-tool-accent)',
              }
            : {
                color: playbackDisabled ? 'var(--text-tertiary)' : 'var(--ctx-text, var(--text-primary))',
              }
        }
      >
        {isPlaying ? (
          <Pause size={15} strokeWidth={2} aria-hidden="true" />
        ) : (
          <Play size={15} strokeWidth={2} aria-hidden="true" />
        )}
      </button>

      {/* Forward step */}
      <button
        type="button"
        data-testid="bar-replay-step-forward"
        aria-label={tr('Forward')}
        title={`${tr('Forward')} (Shift+→)`}
        disabled={playbackDisabled}
        onClick={() => {
          void stepForward();
        }}
        className={[
          ICON_BTN_BASE,
          playbackDisabled
            ? 'cursor-not-allowed opacity-40'
            : 'cursor-pointer hover:bg-[var(--bg-tertiary)]',
        ].join(' ')}
        style={{ color: playbackDisabled ? 'var(--text-tertiary)' : 'var(--ctx-text, var(--text-primary))' }}
      >
        <StepForward size={15} strokeWidth={1.9} aria-hidden="true" />
      </button>

      {/* Speed dropdown pill */}
      <div className="relative">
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
            color: 'var(--ctx-text, var(--text-primary))',
            fontFamily: 'var(--font-mono)',
          }}
        >
          <span>{`${speed}x`}</span>
          <ChevronDown size={12} strokeWidth={2} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
        </button>

        {openMenu === 'speed' && (
          <div
            role="menu"
            aria-label={tr('Playback speed')}
            data-testid="bar-replay-speed-menu"
            className="absolute bottom-full left-1/2 mb-1.5 min-w-[148px] -translate-x-1/2 rounded-lg border p-1"
            style={popoverStyle}
          >
            <div
              className="px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--text-tertiary)' }}
            >
              {tr('Speed')}
            </div>
            {REPLAY_SPEED_OPTIONS.map((option) => {
              const isSelected = speed === option;
              return (
                <button
                  key={option}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  data-testid={`bar-replay-speed-option-${option}`}
                  className={MENU_ITEM_BASE}
                  style={
                    isSelected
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
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{`${option}x`}</span>
                  <span
                    className="text-[11px]"
                    style={{
                      color: isSelected ? 'var(--drawing-tool-accent)' : 'var(--text-tertiary)',
                    }}
                  >
                    {`${option} ${tr('steps/s')}`}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Update interval dropdown pill */}
      <div className="relative">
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
            color: 'var(--ctx-text, var(--text-primary))',
            fontFamily: 'var(--font-mono)',
          }}
        >
          <span>{currentIntervalLabel}</span>
          <ChevronDown size={12} strokeWidth={2} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
        </button>

        {openMenu === 'interval' && (
          <div
            role="menu"
            aria-label={tr('Update interval')}
            data-testid="bar-replay-interval-menu"
            className="absolute bottom-full right-0 mb-1.5 min-w-[208px] rounded-lg border p-1"
            style={popoverStyle}
          >
            {/* Auto select interval toggle row */}
            <div className="flex items-center justify-between gap-3 px-2.5 py-1.5">
              <span
                className="text-xs font-medium"
                style={{ color: 'var(--ctx-text, var(--text-primary))' }}
              >
                {tr('Auto select interval')}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={autoSelectInterval}
                aria-label={tr('Auto select interval')}
                data-testid="bar-replay-auto-interval-toggle"
                onClick={() => setAutoSelectInterval(!autoSelectInterval)}
                className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
                style={{
                  backgroundColor: autoSelectInterval
                    ? 'var(--drawing-tool-accent)'
                    : 'var(--border-secondary)',
                }}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform"
                  style={{
                    transform: autoSelectInterval ? 'translateX(18px)' : 'translateX(3px)',
                  }}
                />
              </button>
            </div>

            <div
              className="my-1 h-px w-full"
              style={{ backgroundColor: 'var(--border-primary)' }}
            />

            <div
              className="px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase"
              style={{ color: 'var(--text-tertiary)' }}
            >
              {tr('Update interval')}
            </div>

            {concreteIntervals.map((interval) => {
              const label = formatUpdateIntervalLabel(interval, timeframe);
              const isSelected = autoSelectInterval
                ? label === effectiveAutoLabel
                : updateInterval === interval;
              return (
                <button
                  key={interval}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  data-testid={`bar-replay-interval-option-${interval}`}
                  className={MENU_ITEM_BASE}
                  style={
                    isSelected
                      ? {
                          backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)',
                          color: 'var(--drawing-tool-accent)',
                          fontWeight: 600,
                        }
                      : undefined
                  }
                  onClick={() => {
                    setUpdateInterval(interval);
                    setOpenMenu(null);
                  }}
                >
                  <span style={{ fontFamily: 'var(--font-mono)' }}>{label}</span>
                  {isSelected && autoSelectInterval && (
                    <span
                      className="text-[10px] font-medium uppercase"
                      style={{ color: 'var(--drawing-tool-accent)' }}
                    >
                      {tr('Auto')}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Divider */}
      <span
        aria-hidden="true"
        className="mx-0.5 h-5 w-px shrink-0"
        style={{ backgroundColor: 'var(--border-secondary)' }}
      />

      {/* Jump to real-time chart */}
      <button
        type="button"
        data-testid="bar-replay-jump-realtime"
        aria-label={tr('Jump to real-time chart')}
        title={tr('Jump to real-time chart')}
        onClick={() => {
          setOpenMenu(null);
          void jumpToRealtime();
        }}
        className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
        style={{ color: 'var(--ctx-text, var(--text-primary))' }}
      >
        <SkipForward size={15} strokeWidth={1.9} aria-hidden="true" />
      </button>

      {/* Optional Replay Settings button (Phase 2) */}
      {shouldShowSettings && (
        <button
          type="button"
          data-testid="bar-replay-settings-button"
          aria-label={tr('Replay Settings')}
          title={tr('Replay Settings')}
          onClick={() => {
            setOpenMenu(null);
            if (onOpenSettings) {
              onOpenSettings();
            } else {
              setSettingsOpen(true);
            }
          }}
          className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
          style={{ color: 'var(--ctx-text, var(--text-primary))' }}
        >
          <SlidersHorizontal size={14} strokeWidth={1.9} aria-hidden="true" />
        </button>
      )}

      {/* Exit Bar Replay */}
      <button
        type="button"
        data-testid="bar-replay-close"
        aria-label={tr('Exit Bar Replay')}
        title={tr('Exit Bar Replay')}
        onClick={() => {
          setOpenMenu(null);
          void exitReplay();
        }}
        className={`${ICON_BTN_BASE} cursor-pointer hover:bg-[var(--bg-tertiary)]`}
        style={{ color: 'var(--text-secondary)' }}
      >
        <X size={15} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
};
