import React from 'react';
import { Rewind } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';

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

  const label = tr('Bar Replay');
  const tooltip = disabled && disabledTooltip ? tr(disabledTooltip) : label;

  const baseStyle: DesktopAppRegionStyle = {
    WebkitAppRegion: 'no-drag',
    ...(active
      ? {
          backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)',
          borderColor: 'color-mix(in srgb, var(--drawing-tool-accent) 55%, transparent)',
          color: 'var(--drawing-tool-accent)',
        }
      : {
          backgroundColor: 'transparent',
          borderColor: 'transparent',
          color: disabled ? 'var(--text-tertiary)' : 'var(--text-secondary)',
        }),
  };

  return (
    <button
      type="button"
      data-testid="bar-replay-header-button"
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      title={tooltip}
      onClick={() => {
        if (!disabled) {
          onClick();
        }
      }}
      className={[
        'inline-flex h-7 min-w-7 items-center justify-center rounded border px-1.5 transition-colors select-none',
        'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]',
        disabled
          ? 'cursor-not-allowed opacity-45'
          : active
            ? 'cursor-pointer'
            : 'cursor-pointer hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={baseStyle}
    >
      <Rewind size={15} strokeWidth={1.85} aria-hidden="true" />
    </button>
  );
};
