import React from 'react';
import { Rewind } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { useReplayStore } from '../useReplayStore';
import './replay-trading-tab.css';

export interface ReplayHeaderButtonProps {
  active: boolean;
  disabled: boolean;
  disabledTooltip?: string | null;
  onClick: () => void;
  className?: string;
}

type DesktopAppRegionStyle = React.CSSProperties & {
  WebkitAppRegion?: 'no-drag' | 'drag';
};

export const ReplayHeaderButton: React.FC<ReplayHeaderButtonProps> = ({
  active,
  disabled,
  disabledTooltip,
  onClick,
  className = '',
}) => {
  const tr = useUiTranslation();
  const isPlaying = useReplayStore((state) => active && state.status === 'playing');

  const label = tr('Bar Replay');
  const tooltip = disabled && disabledTooltip ? tr(disabledTooltip) : label;

  const buttonStyle: DesktopAppRegionStyle = {
    WebkitAppRegion: 'no-drag',
    position: 'relative',
  };

  return (
    <button
      type="button"
      data-testid="bar-replay-header-button"
      aria-label={label}
      aria-pressed={active}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      title={tooltip}
      onClick={() => {
        if (!disabled) {
          onClick();
        }
      }}
      className={[
        'rtx-toolbar-action',
        'rtx-replay-header-button',
        'text-[13px] font-normal font-segoe',
        disabled ? 'cursor-not-allowed opacity-45' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={buttonStyle}
    >
      <Rewind size={17} strokeWidth={1.5} aria-hidden="true" />
      <span className="rtx-toolbar-action__label">{tr('Replay')}</span>
      {isPlaying && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-[3px] right-[3px] h-1.5 w-1.5 animate-pulse rounded-full"
          style={{ backgroundColor: 'var(--drawing-tool-accent)' }}
        />
      )}
    </button>
  );
};
