import React, { useCallback, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Rewind, X } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { Timeframe } from '../../../types/chart';
import { formatUpdateIntervalLabel } from '../aggregation';
import type { ReplaySavedSession } from '../types';

export interface ReplayResumeModalProps {
  session: ReplaySavedSession | null;
  onContinue: () => void;
  onStartNew: () => void;
  onCancel: () => void;
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatSavedCursorDateTime = (cursorSec: number, timeframe: Timeframe): string => {
  const date = new Date(cursorSec * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  const day = pad2(date.getUTCDate());
  const month = SHORT_MONTHS[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  if (timeframe === 'D1' || timeframe === 'W1' || timeframe === 'MN') {
    return `${day} ${month} ${year}`;
  }
  const hours = pad2(date.getUTCHours());
  const minutes = pad2(date.getUTCMinutes());
  return `${day} ${month} ${year}, ${hours}:${minutes} UTC`;
};

const ReplayResumeDialogContent: React.FC<{
  session: ReplaySavedSession;
  onContinue: () => void;
  onStartNew: () => void;
  onCancel: () => void;
}> = ({ session, onContinue, onStartNew, onCancel }) => {
  const tr = useUiTranslation();
  const titleId = useId();
  const descriptionId = useId();
  const continueButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    continueButtonRef.current?.focus({ preventScroll: true });
  }, []);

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

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const intervalDisplay = session.autoSelectInterval
    ? `${formatUpdateIntervalLabel('auto', session.timeframe)} (${tr('Auto')})`
    : formatUpdateIntervalLabel(session.updateInterval, session.timeframe);

  const cursorDisplay = formatSavedCursorDateTime(session.cursorSec, session.timeframe);

  const dialog = (
    <div
      className="fixed inset-0 z-[1050] flex items-center justify-center p-3"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.48)' }}
      onPointerDown={stopPropagation}
      onMouseDown={stopPropagation}
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-testid="bar-replay-resume-modal"
        className="w-[380px] max-w-[calc(100vw-24px)] rounded-xl border p-4 select-none"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-secondary)',
          color: 'var(--text-primary)',
          boxShadow: 'var(--shadow-xl)',
        }}
        onClick={stopPropagation}
        onPointerDown={stopPropagation}
        onMouseDown={stopPropagation}
      >
        {/* Header */}
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className="inline-flex h-7 w-7 items-center justify-center rounded-md"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)',
                color: 'var(--drawing-tool-accent)',
              }}
            >
              <Rewind size={15} strokeWidth={2} aria-hidden="true" />
            </span>
            <h2
              id={titleId}
              className="text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {tr('Resume Bar Replay?')}
            </h2>
          </div>
          <button
            type="button"
            aria-label={tr('Close')}
            title={tr('Close')}
            onClick={onCancel}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>

        <p
          id={descriptionId}
          className="mb-3 text-xs leading-relaxed"
          style={{ color: 'var(--text-secondary)' }}
        >
          {tr('A saved Bar Replay session is available. Continue from where you left off or start a new session.')}
        </p>

        {/* Saved session details */}
        <dl
          className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg border p-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-tertiary)',
            borderColor: 'var(--border-primary)',
          }}
        >
          <dt style={{ color: 'var(--text-secondary)' }}>{tr('Symbol')}</dt>
          <dd
            data-testid="bar-replay-resume-symbol"
            className="text-right font-semibold"
            style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
          >
            {session.symbol}
          </dd>

          <dt style={{ color: 'var(--text-secondary)' }}>{tr('Timeframe')}</dt>
          <dd
            data-testid="bar-replay-resume-timeframe"
            className="text-right font-medium"
            style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
          >
            {session.timeframe}
          </dd>

          <dt style={{ color: 'var(--text-secondary)' }}>{tr('Replay position')}</dt>
          <dd
            data-testid="bar-replay-resume-cursor"
            className="text-right font-medium"
            style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
          >
            {cursorDisplay}
          </dd>

          <dt style={{ color: 'var(--text-secondary)' }}>{tr('Speed')}</dt>
          <dd
            data-testid="bar-replay-resume-speed"
            className="text-right font-medium"
            style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
          >
            {`${session.speed}x`}
          </dd>

          <dt style={{ color: 'var(--text-secondary)' }}>{tr('Update interval')}</dt>
          <dd
            data-testid="bar-replay-resume-interval"
            className="text-right font-medium"
            style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}
          >
            {intervalDisplay}
          </dd>
        </dl>

        {/* Action footer */}
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            data-testid="bar-replay-resume-start-new"
            onClick={onStartNew}
            className="h-8 cursor-pointer rounded-md border px-3 text-xs font-medium transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{
              backgroundColor: 'transparent',
              borderColor: 'var(--border-secondary)',
              color: 'var(--text-primary)',
            }}
          >
            {tr('Start new')}
          </button>
          <button
            ref={continueButtonRef}
            type="button"
            data-testid="bar-replay-resume-continue"
            onClick={onContinue}
            className="h-8 cursor-pointer rounded-md px-4 text-xs font-semibold transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{
              backgroundColor: 'var(--drawing-tool-accent)',
              color: '#ffffff',
            }}
          >
            {tr('Continue')}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(dialog, document.body);
  }
  return dialog;
};

export const ReplayResumeModal: React.FC<ReplayResumeModalProps> = ({
  session,
  onContinue,
  onStartNew,
  onCancel,
}) => {
  if (!session) return null;
  return (
    <ReplayResumeDialogContent
      session={session}
      onContinue={onContinue}
      onStartNew={onStartNew}
      onCancel={onCancel}
    />
  );
};
