import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  FastForward,
  Gauge,
  Pause,
  Play,
  SkipForward,
  StepForward,
  X,
} from 'lucide-react';
import { useUiTranslation } from '../../hooks/useUiTranslation';
import {
  VISUAL_REPLAY_SPEED_PRESETS,
  type VisualReplayController,
  type VisualReplayPlaybackState,
  type VisualReplayPlaybackStatus,
} from './VisualReplayController';

export interface VisualReplayToolbarProps {
  controller?: VisualReplayController;
  status?: VisualReplayPlaybackStatus;
  speed?: number;
  replayTimeMs?: number;
  progress?: number;
  symbol?: string;
  timeframe?: string;
  bid?: number | null;
  ask?: number | null;
  disabled?: boolean;
  enableKeyboardShortcuts?: boolean;
  onPlayPause?: () => void;
  onStepBar?: () => void;
  onStepTick?: () => void;
  onSpeedChange?: (speed: number) => void;
  onSkipToDate?: (targetTimestampMs: number) => void;
  onClose?: () => void;
}

const pad2 = (value: number): string => String(Math.trunc(value)).padStart(2, '0');

export const formatReplayTimestamp = (epochMs: number): string => {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return '—';
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getUTCFullYear()}.${pad2(date.getUTCMonth() + 1)}.${pad2(date.getUTCDate())} ${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`;
};

const toDateTimeLocalInputValue = (epochMs: number): string => {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return '';
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
};

const parseSkipDateInput = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoCandidate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(trimmed)
    ? `${trimmed}Z`
    : /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
      ? `${trimmed}T00:00:00Z`
      : trimmed;
  const parsed = Date.parse(isoCandidate);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const isInteractiveTextTarget = (target: EventTarget | null): boolean => {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const element = target as HTMLElement;
  const tag = element.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable;
};

export const VisualReplayToolbar: React.FC<VisualReplayToolbarProps> = ({
  controller,
  status: statusProp,
  speed: speedProp,
  replayTimeMs: replayTimeMsProp,
  progress: progressProp,
  symbol: symbolProp,
  timeframe: timeframeProp,
  bid: bidProp,
  ask: askProp,
  disabled = false,
  enableKeyboardShortcuts = true,
  onPlayPause,
  onStepBar,
  onStepTick,
  onSpeedChange,
  onSkipToDate,
  onClose,
}) => {
  const tr = useUiTranslation();
  const [controllerState, setControllerState] = useState<VisualReplayPlaybackState | null>(() => (
    controller ? controller.getPlaybackState() : null
  ));

  useEffect(() => {
    if (!controller) {
      setControllerState(null);
      return undefined;
    }
    return controller.subscribePlayback((next) => {
      setControllerState(next);
    });
  }, [controller]);

  const status = statusProp ?? controllerState?.status ?? 'idle';
  const speed = Math.max(1, Math.min(100, Math.round(speedProp ?? controllerState?.speed ?? 1)));
  const replayTimeMs = replayTimeMsProp ?? controllerState?.replayTimeMs ?? 0;
  const progress = Math.max(0, Math.min(1, progressProp ?? controllerState?.progress ?? 0));
  const symbol = symbolProp ?? controllerState?.symbol ?? '';
  const timeframe = timeframeProp ?? controllerState?.timeframe ?? '';
  const bid = bidProp !== undefined ? bidProp : (controllerState?.bid ?? null);
  const ask = askProp !== undefined ? askProp : (controllerState?.ask ?? null);
  const isPlaying = status === 'playing';

  const [skipDateInput, setSkipDateInput] = useState<string>(() => toDateTimeLocalInputValue(replayTimeMs));

  const handlePlayPause = useCallback(() => {
    if (disabled) return;
    if (onPlayPause) {
      onPlayPause();
    } else {
      controller?.togglePlayPause();
    }
  }, [controller, disabled, onPlayPause]);

  const handleStepBar = useCallback(() => {
    if (disabled) return;
    if (onStepBar) {
      onStepBar();
    } else {
      controller?.stepBar();
    }
  }, [controller, disabled, onStepBar]);

  const handleStepTick = useCallback(() => {
    if (disabled) return;
    if (onStepTick) {
      onStepTick();
    } else {
      controller?.stepTick();
    }
  }, [controller, disabled, onStepTick]);

  const handleSpeedChange = useCallback((nextSpeed: number) => {
    if (disabled) return;
    const clamped = Math.max(1, Math.min(100, Math.round(nextSpeed)));
    if (onSpeedChange) {
      onSpeedChange(clamped);
    } else {
      controller?.setSpeed(clamped);
    }
  }, [controller, disabled, onSpeedChange]);

  const handleSkipToDate = useCallback((event?: React.FormEvent) => {
    if (event) event.preventDefault();
    if (disabled) return;
    const targetMs = parseSkipDateInput(skipDateInput);
    if (targetMs === null) return;
    if (onSkipToDate) {
      onSkipToDate(targetMs);
    } else {
      controller?.skipToDate(targetMs);
    }
  }, [controller, disabled, onSkipToDate, skipDateInput]);

  useEffect(() => {
    if (!enableKeyboardShortcuts || disabled || typeof window === 'undefined') return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;

      if (event.key === 'F12') {
        event.preventDefault();
        if (event.shiftKey) {
          handleStepTick();
        } else {
          handleStepBar();
        }
        return;
      }

      if (event.code === 'Space' || event.key === ' ') {
        if (isInteractiveTextTarget(event.target)) return;
        event.preventDefault();
        handlePlayPause();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled, enableKeyboardShortcuts, handlePlayPause, handleStepBar, handleStepTick]);

  const controlButtonStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-quaternary)',
    borderColor: 'var(--border-secondary)',
    color: 'var(--text-primary)',
    borderRadius: 'var(--radius-sm)',
    fontFamily: 'var(--font-sans)',
  };

  const progressPercent = Math.round(progress * 100);

  return (
    <div
      role="toolbar"
      aria-label={tr('Visual Replay Controls')}
      data-testid="visual-replay-toolbar"
      className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 border-b select-none"
      style={{
        backgroundColor: 'var(--bg-tertiary)',
        borderColor: 'var(--border-primary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
    >
      {(symbol || timeframe) && (
        <div
          className="inline-flex items-center gap-1.5 px-2 py-0.5 border text-[12px] font-medium"
          style={{
            backgroundColor: 'var(--bg-secondary)',
            borderColor: 'var(--border-primary)',
            borderRadius: 'var(--radius-sm)',
            color: 'var(--text-primary)',
          }}
        >
          {symbol && <span>{symbol}</span>}
          {timeframe && (
            <span
              className="font-mono text-[11px]"
              style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
            >
              {timeframe}
            </span>
          )}
        </div>
      )}

      <div className="inline-flex items-center gap-1">
        <button
          type="button"
          data-testid="replay-play-pause"
          disabled={disabled}
          aria-pressed={isPlaying}
          aria-label={isPlaying ? tr('Pause (Space)') : tr('Play (Space)')}
          title={isPlaying ? tr('Pause (Space)') : tr('Play (Space)')}
          onClick={handlePlayPause}
          className="inline-flex h-7 items-center gap-1.5 border px-2.5 text-[12px] transition-colors disabled:opacity-50"
          style={{
            ...controlButtonStyle,
            borderColor: isPlaying ? 'var(--color-info)' : 'var(--border-secondary)',
          }}
        >
          {isPlaying ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{isPlaying ? tr('Pause') : tr('Play')}</span>
        </button>

        <button
          type="button"
          data-testid="replay-step-bar"
          disabled={disabled}
          aria-label={tr('Step 1 Bar (F12)')}
          title={tr('Step 1 Bar (F12)')}
          onClick={handleStepBar}
          className="inline-flex h-7 items-center gap-1 border px-2 text-[12px] transition-colors disabled:opacity-50"
          style={controlButtonStyle}
        >
          <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{tr('Bar')}</span>
        </button>

        <button
          type="button"
          data-testid="replay-step-tick"
          disabled={disabled}
          aria-label={tr('Step 1 Tick (Shift+F12)')}
          title={tr('Step 1 Tick (Shift+F12)')}
          onClick={handleStepTick}
          className="inline-flex h-7 items-center gap-1 border px-2 text-[12px] transition-colors disabled:opacity-50"
          style={controlButtonStyle}
        >
          <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{tr('Tick')}</span>
        </button>
      </div>

      <div
        className="inline-flex items-center gap-1.5 border px-2 h-7"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-primary)',
          borderRadius: 'var(--radius-sm)',
        }}
      >
        <Gauge className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
        <label htmlFor="visual-replay-speed-slider" className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          {tr('Speed')}
        </label>
        <input
          id="visual-replay-speed-slider"
          data-testid="replay-speed-slider"
          type="range"
          min={1}
          max={100}
          step={1}
          value={speed}
          disabled={disabled}
          aria-label={tr('Replay speed multiplier')}
          onChange={(e) => handleSpeedChange(Number(e.target.value))}
          className="w-20 cursor-pointer"
        />
        <select
          data-testid="replay-speed-select"
          aria-label={tr('Replay speed preset')}
          value={VISUAL_REPLAY_SPEED_PRESETS.includes(speed as (typeof VISUAL_REPLAY_SPEED_PRESETS)[number]) ? String(speed) : ''}
          disabled={disabled}
          onChange={(e) => {
            if (e.target.value) handleSpeedChange(Number(e.target.value));
          }}
          className="h-5 border px-1 text-[11px] font-mono"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderColor: 'var(--border-secondary)',
            color: 'var(--text-primary)',
            fontFamily: 'var(--font-mono)',
            borderRadius: 'var(--radius-sm)',
          }}
        >
          {!VISUAL_REPLAY_SPEED_PRESETS.includes(speed as (typeof VISUAL_REPLAY_SPEED_PRESETS)[number]) && (
            <option value="">{`${speed}x`}</option>
          )}
          {VISUAL_REPLAY_SPEED_PRESETS.map((preset) => (
            <option key={preset} value={String(preset)}>
              {`${preset}x`}
            </option>
          ))}
        </select>
        <span
          data-testid="replay-speed-value"
          className="min-w-[34px] text-right font-mono text-[11px] tabular-nums"
          style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
        >
          {`${speed}x`}
        </span>
      </div>

      <form onSubmit={handleSkipToDate} className="inline-flex items-center gap-1">
        <div
          className="inline-flex items-center gap-1 border px-1.5 h-7"
          style={{
            backgroundColor: 'var(--bg-secondary)',
            borderColor: 'var(--border-primary)',
            borderRadius: 'var(--radius-sm)',
          }}
        >
          <Calendar className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
          <input
            type="datetime-local"
            data-testid="replay-skip-date-input"
            aria-label={tr('Skip to Date')}
            value={skipDateInput}
            disabled={disabled}
            onChange={(e) => setSkipDateInput(e.target.value)}
            className="h-5 border-0 bg-transparent px-0.5 text-[11px] font-mono outline-none"
            style={{
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-mono)',
            }}
          />
        </div>
        <button
          type="submit"
          data-testid="replay-skip-date-submit"
          disabled={disabled || parseSkipDateInput(skipDateInput) === null}
          title={tr('Skip to Date')}
          aria-label={tr('Fast-forward to date')}
          className="inline-flex h-7 items-center gap-1 border px-2 text-[12px] transition-colors disabled:opacity-45"
          style={controlButtonStyle}
        >
          <FastForward className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{tr('Skip')}</span>
        </button>
      </form>

      <div className="ml-auto inline-flex items-center gap-3 text-[11px] tabular-nums">
        {bid !== null && (
          <span className="font-mono" style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
            {tr('Bid')}: <strong style={{ color: 'var(--text-primary)' }}>{bid}</strong>
            {ask !== null && (
              <>
                {' / '}
                {tr('Ask')}: <strong style={{ color: 'var(--text-primary)' }}>{ask}</strong>
              </>
            )}
          </span>
        )}
        <span
          data-testid="replay-clock"
          className="font-mono"
          style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
        >
          {formatReplayTimestamp(replayTimeMs)}
        </span>
        <div
          className="inline-flex items-center gap-1.5"
          aria-label={tr('Replay progress')}
        >
          <div
            className="h-1.5 w-20 overflow-hidden border"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              borderColor: 'var(--border-primary)',
              borderRadius: 'var(--radius-full)',
            }}
          >
            <div
              className="h-full transition-all"
              style={{
                width: `${progressPercent}%`,
                backgroundColor: 'var(--color-info)',
              }}
            />
          </div>
          <span
            data-testid="replay-progress-label"
            className="min-w-[32px] text-right font-mono"
            style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
          >
            {`${progressPercent}%`}
          </span>
        </div>

        {onClose && (
          <button
            type="button"
            data-testid="replay-close-btn"
            aria-label={tr('Close Visual Replay')}
            title={tr('Close Visual Replay')}
            onClick={() => {
              controller?.dispose();
              onClose();
            }}
            className="inline-flex h-6 w-6 items-center justify-center border transition-colors"
            style={controlButtonStyle}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
};
