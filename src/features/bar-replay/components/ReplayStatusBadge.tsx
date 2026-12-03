import React, { useCallback } from 'react';
import { AlertCircle, Loader2, Rewind, X } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { Timeframe } from '../../../types/chart';
import type { ReplayNotice, ReplayStatus } from '../types';

export interface ReplayStatusBadgeProps {
  status: ReplayStatus;
  cursorSec: number | null;
  timeframe: Timeframe;
  speed?: number;
  notice: ReplayNotice | null;
  isSimulatedTradingActive: boolean;
  isSyncedPanel?: boolean;
  onDismissNotice: () => void;
}

const getNoticeAccentColor = (kind: ReplayNotice['kind']): string => {
  switch (kind) {
    case 'error':
      return 'var(--color-loss)';
    case 'warning':
      return 'var(--color-warning, #c9963a)';
    default:
      return 'var(--drawing-tool-accent)';
  }
};

/**
 * Minimal, TradingView-clean Replay indicator.
 *
 * Keeps the chart completely uncluttered during normal playback:
 * - Shows only a tiny circular accent `<<` replay indicator icon while replay is active
 *   (hidden once replay ends or is idle), plus compact inline text ONLY for `Buffering…` / `Error`.
 * - Renders the bottom-left `"Data point unavailable"` notice or error toast when triggered.
 */
export const ReplayStatusBadge: React.FC<ReplayStatusBadgeProps> = ({
  status,
  notice,
  isSyncedPanel = false,
  onDismissNotice,
}) => {
  const tr = useUiTranslation();

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const showIndicator = status !== 'idle' && status !== 'ended';
  if (!showIndicator && !notice) return null;

  const noticeAccent = notice ? getNoticeAccentColor(notice.kind) : 'var(--drawing-tool-accent)';
  const showStateText = status === 'buffering' || status === 'error' || isSyncedPanel;

  return (
    <>
      {showIndicator && (
        <div
          data-testid={isSyncedPanel ? 'bar-replay-synced-badge' : 'bar-replay-status-badge'}
          role="status"
          aria-live="polite"
          aria-label={isSyncedPanel ? tr('Synced Replay') : tr('Replay mode')}
          title={isSyncedPanel ? tr('Synced with active Bar Replay') : tr('Replay mode')}
          className="pointer-events-none absolute top-2 right-[74px] z-[28] flex items-center gap-1.5 select-none"
        >
          <span
            className="inline-flex h-5 w-5 items-center justify-center rounded-full shadow-sm"
            style={{
              backgroundColor: status === 'error' ? 'var(--color-loss)' : 'var(--drawing-tool-accent)',
              color: '#ffffff',
            }}
          >
            {status === 'buffering' ? (
              <Loader2 size={11} strokeWidth={2.2} className="animate-spin" aria-hidden="true" />
            ) : (
              <Rewind size={11} strokeWidth={2.2} aria-hidden="true" />
            )}
          </span>

          {showStateText && (
            <span
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium shadow-sm"
              style={{
                backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
                border: `1px solid ${status === 'error' ? 'var(--color-loss)' : 'var(--border-secondary)'}`,
                color: status === 'error' ? 'var(--color-loss)' : 'var(--text-primary)',
              }}
            >
              {status === 'buffering' && <span>{tr('Buffering…')}</span>}
              {status === 'error' && (
                <>
                  <AlertCircle size={11} strokeWidth={2} aria-hidden="true" />
                  <span>{tr('Error')}</span>
                </>
              )}
              {isSyncedPanel && status !== 'buffering' && status !== 'error' && (
                <span>{tr('Synced Replay')}</span>
              )}
            </span>
          )}
        </div>
      )}

      {/* Bottom-left notice (e.g. "Data point unavailable") */}
      {notice && notice.placement === 'bottom-left' && (
        <div
          data-testid="bar-replay-notice-bottom-left"
          role="alert"
          className="pointer-events-auto absolute bottom-[44px] left-3 z-[29] flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs shadow-md"
          style={{
            backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
            borderColor: noticeAccent,
            color: 'var(--ctx-text, var(--text-primary))',
          }}
          onPointerDown={stopPropagation}
          onMouseDown={stopPropagation}
          onClick={stopPropagation}
        >
          <AlertCircle
            size={13}
            strokeWidth={2}
            aria-hidden="true"
            style={{ color: noticeAccent, flexShrink: 0 }}
          />
          <span>{tr(notice.message)}</span>
          <button
            type="button"
            aria-label={tr('Dismiss notice')}
            onClick={onDismissNotice}
            className="ml-1 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-tertiary)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={11} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Top-center dismissible toast for standard notices/errors */}
      {notice && notice.placement !== 'bottom-left' && (
        <div
          data-testid="bar-replay-notice-top"
          role="alert"
          className="pointer-events-auto absolute top-3 left-1/2 z-[29] flex -translate-x-1/2 items-center gap-2 rounded-md border px-3 py-1.5 text-xs shadow-md"
          style={{
            backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
            borderColor: noticeAccent,
            color: 'var(--ctx-text, var(--text-primary))',
          }}
          onPointerDown={stopPropagation}
          onMouseDown={stopPropagation}
          onClick={stopPropagation}
        >
          <AlertCircle
            size={13}
            strokeWidth={2}
            aria-hidden="true"
            style={{ color: noticeAccent, flexShrink: 0 }}
          />
          <span>{tr(notice.message)}</span>
          <button
            type="button"
            aria-label={tr('Dismiss notice')}
            onClick={onDismissNotice}
            className="ml-1 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-tertiary)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={11} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
};
