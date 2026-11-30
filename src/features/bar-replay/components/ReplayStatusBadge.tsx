import React, { useCallback } from 'react';
import { AlertCircle, Loader2, X } from 'lucide-react';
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
  onDismissNotice: () => void;
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

const pad2 = (value: number): string => String(value).padStart(2, '0');

const formatCursorTime = (cursorSec: number | null, timeframe: Timeframe): string | null => {
  if (typeof cursorSec !== 'number' || !Number.isFinite(cursorSec) || cursorSec <= 0) {
    return null;
  }
  const date = new Date(cursorSec * 1000);
  if (Number.isNaN(date.getTime())) return null;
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

export const ReplayStatusBadge: React.FC<ReplayStatusBadgeProps> = ({
  status,
  cursorSec,
  timeframe,
  speed,
  notice,
  isSimulatedTradingActive,
  onDismissNotice,
}) => {
  const tr = useUiTranslation();

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation();
  }, []);

  const showStatusPill = status !== 'idle';
  if (!showStatusPill && !notice) return null;

  const formattedTime = formatCursorTime(cursorSec, timeframe);
  const noticeAccent = notice ? getNoticeAccentColor(notice.kind) : 'var(--drawing-tool-accent)';

  return (
    <>
      {/* Top-right HUD-adjacent REPLAY status pill */}
      {showStatusPill && (
        <div
          data-testid="bar-replay-status-badge"
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-2 right-[76px] z-[28] flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs shadow-md select-none"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--ctx-bg, var(--bg-elevated)) 92%, transparent)',
            borderColor:
              status === 'error'
                ? 'var(--color-loss)'
                : 'color-mix(in srgb, var(--drawing-tool-accent) 45%, var(--ctx-border, var(--border-secondary)))',
            color: 'var(--ctx-text, var(--text-primary))',
            backdropFilter: 'blur(8px)',
          }}
        >
          {/* Primary REPLAY tag */}
          <span
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wider uppercase"
            style={{
              backgroundColor:
                status === 'error' ? 'var(--color-loss)' : 'var(--drawing-tool-accent)',
              color: '#ffffff',
            }}
          >
            {status === 'playing' && (
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-white"
              />
            )}
            <span>{tr('REPLAY')}</span>
            {status === 'playing' && typeof speed === 'number' && Number.isFinite(speed) && (
              <span className="tabular-nums opacity-90">{`${speed}x`}</span>
            )}
          </span>

          {/* Status-specific state readout */}
          {status === 'buffering' && (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Loader2
                size={12}
                strokeWidth={2}
                aria-hidden="true"
                className="animate-spin"
                style={{ color: 'var(--drawing-tool-accent)' }}
              />
              <span>{tr('Buffering…')}</span>
            </span>
          )}

          {status === 'selecting' && (
            <span
              className="text-[11px] font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              {tr('Select bar')}
            </span>
          )}

          {status === 'ended' && (
            <span
              data-testid="bar-replay-ended-badge"
              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-warning, #c9963a) 18%, transparent)',
                color: 'var(--color-warning, #c9963a)',
              }}
            >
              {tr('End of replay')}
            </span>
          )}

          {status === 'error' && (
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium"
              style={{ color: 'var(--color-loss)' }}
            >
              <AlertCircle size={12} strokeWidth={2} aria-hidden="true" />
              <span>{tr('Error')}</span>
            </span>
          )}

          {formattedTime && status !== 'selecting' && status !== 'buffering' && (
            <span
              data-testid="bar-replay-cursor-time"
              className="text-[11px] font-medium whitespace-nowrap"
              style={{
                color: 'var(--ctx-text, var(--text-primary))',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {formattedTime}
            </span>
          )}

          {/* Distinct SIMULATED sub-tag when replay trading is active */}
          {isSimulatedTradingActive && (
            <span
              data-testid="bar-replay-simulated-tag"
              className="rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wider uppercase"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-warning, #c9963a) 16%, transparent)',
                borderColor: 'color-mix(in srgb, var(--color-warning, #c9963a) 45%, transparent)',
                color: 'var(--color-warning, #c9963a)',
              }}
            >
              {tr('SIMULATED')}
            </span>
          )}
        </div>
      )}

      {/* Bottom-left notice toast (e.g. "Data point unavailable") */}
      {notice && notice.placement === 'bottom-left' && (
        <div
          data-testid="bar-replay-notice-bottom-left"
          role={notice.kind === 'error' ? 'alert' : 'status'}
          aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
          className="pointer-events-auto absolute bottom-10 left-3 z-[29] flex max-w-[320px] items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs shadow-lg select-none"
          style={{
            backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
            borderColor: `color-mix(in srgb, ${noticeAccent} 50%, var(--ctx-border, var(--border-secondary)))`,
            color: 'var(--ctx-text, var(--text-primary))',
          }}
          onPointerDown={stopPropagation}
          onMouseDown={stopPropagation}
          onClick={stopPropagation}
        >
          <AlertCircle
            size={14}
            strokeWidth={2}
            aria-hidden="true"
            className="shrink-0"
            style={{ color: noticeAccent }}
          />
          <span className="leading-snug">{tr(notice.message)}</span>
          <button
            type="button"
            aria-label={tr('Dismiss notice')}
            title={tr('Dismiss')}
            onClick={onDismissNotice}
            className="ml-0.5 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Standard top-center dismissible notice/error toast */}
      {notice && notice.placement !== 'bottom-left' && (
        <div
          data-testid="bar-replay-notice-top"
          role={notice.kind === 'error' ? 'alert' : 'status'}
          aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
          className="pointer-events-auto absolute top-11 left-1/2 z-[29] flex max-w-[420px] -translate-x-1/2 items-center gap-2 rounded-md border px-3 py-1.5 text-xs shadow-lg select-none"
          style={{
            backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
            borderColor: `color-mix(in srgb, ${noticeAccent} 55%, var(--ctx-border, var(--border-secondary)))`,
            color: 'var(--ctx-text, var(--text-primary))',
          }}
          onPointerDown={stopPropagation}
          onMouseDown={stopPropagation}
          onClick={stopPropagation}
        >
          <AlertCircle
            size={14}
            strokeWidth={2}
            aria-hidden="true"
            className="shrink-0"
            style={{ color: noticeAccent }}
          />
          <span className="leading-snug">{tr(notice.message)}</span>
          <button
            type="button"
            aria-label={tr('Dismiss notice')}
            title={tr('Dismiss')}
            onClick={onDismissNotice}
            className="ml-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded transition-colors hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}
    </>
  );
};
