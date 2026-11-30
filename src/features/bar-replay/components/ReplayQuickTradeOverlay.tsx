import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatPriceParts } from '../../../components/ui/PriceDisplay';
import {
  formatTradeVolume,
  isTradeVolumeDraftSyntax,
  isTradeVolumeValid,
  normalizeTradeVolume,
  parseTradeVolumeDraft,
  resolveTradeVolumeConstraints,
} from '../../../utils/tradeVolume';
import { isReplayTradingEnabled, REPLAY_ALLOW_TRADING_WHILE_PAUSED } from '../flags';
import type { SimulatedSide } from '../types';
import { useReplayStore } from '../useReplayStore';

export interface ReplayQuickTradeOverlayProps {
  panelId: string;
}

const PAUSED_TRADING_TOOLTIP = 'Simulated trading is only available while replay is playing';

const extractActionError = (result: unknown): string | null => {
  if (!result || typeof result !== 'object') return null;
  const record = result as { ok?: unknown; error?: unknown; message?: unknown };
  if (record.ok === false) {
    if (typeof record.error === 'string' && record.error.trim()) return record.error;
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
    return 'Simulated order rejected';
  }
  if (typeof record.error === 'string' && record.error.trim()) return record.error;
  return null;
};

const stopChartEvent = (event: React.SyntheticEvent): void => {
  event.stopPropagation();
};

export const ReplayQuickTradeOverlay: React.FC<ReplayQuickTradeOverlayProps> = ({ panelId }) => {
  const tr = useUiTranslation();
  const tradingEnabled = isReplayTradingEnabled();

  const activePanelId = useReplayStore((s) => (tradingEnabled ? s.activePanelId : null));
  const status = useReplayStore((s) => (tradingEnabled ? s.status : 'idle'));
  const symbol = useReplayStore((s) => (tradingEnabled ? s.symbol : null));
  const simQuote = useReplayStore((s) => (tradingEnabled ? s.simQuote : null));
  const simSymbolSnapshot = useReplayStore((s) => (tradingEnabled ? s.simSymbolSnapshot : null));
  const simPlaceMarketOrder = useReplayStore((s) => s.simPlaceMarketOrder);

  const isVisible = (
    tradingEnabled
    && activePanelId === panelId
    && status !== 'idle'
    && status !== 'selecting'
  );

  const volumeConstraints = useMemo(
    () => resolveTradeVolumeConstraints({
      minVolume: simSymbolSnapshot?.minVolume,
      maxVolume: simSymbolSnapshot?.maxVolume,
      volumeStep: simSymbolSnapshot?.volumeStep,
    }),
    [simSymbolSnapshot?.minVolume, simSymbolSnapshot?.maxVolume, simSymbolSnapshot?.volumeStep],
  );

  const defaultVolumeText = useMemo(
    () => formatTradeVolume(volumeConstraints.min, volumeConstraints),
    [volumeConstraints],
  );

  const snapshotKey = `${simSymbolSnapshot?.symbol ?? symbol ?? ''}|${volumeConstraints.min}|${volumeConstraints.step}|${volumeConstraints.max ?? ''}`;
  const [volumeState, setVolumeState] = useState<{ key: string; draft: string }>({
    key: snapshotKey,
    draft: defaultVolumeText,
  });
  const [inlineError, setInlineError] = useState<string | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const volumeDraft = volumeState.key === snapshotKey ? volumeState.draft : defaultVolumeText;
  const setVolumeDraft = useCallback(
    (nextDraft: string) => {
      setVolumeState({ key: snapshotKey, draft: nextDraft });
    },
    [snapshotKey],
  );

  useEffect(() => () => {
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  }, []);

  const showTransientError = useCallback((message: string) => {
    setInlineError(message);
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = setTimeout(() => {
      setInlineError(null);
      errorTimerRef.current = null;
    }, 4000);
  }, []);

  const parsedVolume = parseTradeVolumeDraft(volumeDraft);
  const volumeValid = parsedVolume !== null && isTradeVolumeValid(parsedVolume, volumeConstraints);
  const effectiveVolume = parsedVolume ?? volumeConstraints.min;

  const commitVolumeDraft = useCallback(() => {
    const parsed = parseTradeVolumeDraft(volumeDraft);
    if (parsed === null) {
      setVolumeDraft(defaultVolumeText);
      return;
    }
    const normalized = normalizeTradeVolume(parsed, volumeConstraints);
    setVolumeDraft(formatTradeVolume(normalized, volumeConstraints));
  }, [defaultVolumeText, setVolumeDraft, volumeConstraints, volumeDraft]);

  const adjustVolume = useCallback((direction: 1 | -1) => {
    const current = parseTradeVolumeDraft(volumeDraft) ?? volumeConstraints.min;
    const next = normalizeTradeVolume(current + direction * volumeConstraints.step, volumeConstraints);
    setVolumeDraft(formatTradeVolume(next, volumeConstraints));
    setInlineError(null);
  }, [setVolumeDraft, volumeConstraints, volumeDraft]);

  const isPlaying = status === 'playing';
  const tradingAllowed = isPlaying || REPLAY_ALLOW_TRADING_WHILE_PAUSED;
  const hasQuote = Boolean(
    simQuote
    && Number.isFinite(simQuote.bid)
    && Number.isFinite(simQuote.ask)
    && simQuote.bid > 0
    && simQuote.ask > 0,
  );

  const disabledReason = !tradingAllowed
    ? tr(PAUSED_TRADING_TOOLTIP)
    : !hasQuote
      ? tr('Waiting for simulated replay quote')
      : !volumeValid
        ? tr('Invalid volume (min {{min}})', { min: defaultVolumeText })
        : null;

  const buttonsDisabled = disabledReason !== null;

  const handlePlaceOrder = useCallback((side: SimulatedSide) => {
    if (!tradingAllowed) {
      showTransientError(tr(PAUSED_TRADING_TOOLTIP));
      return;
    }
    const parsed = parseTradeVolumeDraft(volumeDraft);
    if (parsed === null || !isTradeVolumeValid(parsed, volumeConstraints)) {
      showTransientError(
        tr('Invalid volume (min {{min}}, step {{step}})', {
          min: defaultVolumeText,
          step: formatTradeVolume(volumeConstraints.step, volumeConstraints),
        }),
      );
      return;
    }
    if (!hasQuote) {
      showTransientError(tr('Waiting for simulated replay quote'));
      return;
    }

    const result: unknown = simPlaceMarketOrder({
      side,
      volume: parsed,
    });
    const errorMessage = extractActionError(result);
    if (errorMessage) {
      showTransientError(tr(errorMessage));
    } else {
      setInlineError(null);
    }
  }, [
    defaultVolumeText,
    hasQuote,
    showTransientError,
    simPlaceMarketOrder,
    tr,
    tradingAllowed,
    volumeConstraints,
    volumeDraft,
  ]);

  if (!isVisible) return null;

  const activeSymbol = simSymbolSnapshot?.symbol ?? symbol ?? '';
  const digits = simSymbolSnapshot?.digits ?? 5;
  const bidParts = hasQuote && simQuote
    ? formatPriceParts(simQuote.bid, activeSymbol, digits)
    : { small: '—', big: '' };
  const askParts = hasQuote && simQuote
    ? formatPriceParts(simQuote.ask, activeSymbol, digits)
    : { small: '—', big: '' };
  const spreadPoints = simQuote?.spreadPoints ?? simSymbolSnapshot?.spreadPoints ?? 0;

  return (
    <div
      data-testid="bar-replay-quick-trade-overlay"
      data-panel-id={panelId}
      data-trading-allowed={tradingAllowed ? 'true' : 'false'}
      className="absolute top-[52px] left-[10px] z-30 select-none flex flex-col"
      style={{
        pointerEvents: 'auto',
        fontFamily: 'var(--font-sans)',
        width: 'fit-content',
        maxWidth: 'calc(100% - 20px)',
      }}
      onPointerDown={stopChartEvent}
      onMouseDown={stopChartEvent}
      onClick={stopChartEvent}
      onDoubleClick={stopChartEvent}
      onWheel={stopChartEvent}
    >
      {/* Top SIMULATED identifier & spread strip */}
      <div
        className="flex items-center justify-between gap-2 px-2 py-1 rounded-t text-[10px]"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          border: '1px solid var(--ctx-border, var(--border-secondary))',
          borderBottom: 'none',
          color: 'var(--text-secondary)',
        }}
      >
        <div className="flex items-center gap-1.5">
          <span
            className="inline-flex items-center px-1.5 py-0.25 rounded text-[9px] font-bold uppercase tracking-wider"
            style={{
              backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.2))',
              color: 'var(--color-warning, #c9963a)',
              border: '1px solid var(--color-warning, #c9963a)',
            }}
          >
            {tr('SIMULATED')}
          </span>
          {!tradingAllowed && (
            <span
              className="text-[9px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-tertiary)' }}
            >
              {tr('Paused')}
            </span>
          )}
        </div>

        <span
          className="font-mono tabular-nums text-[10px]"
          style={{ color: 'var(--text-secondary)' }}
          title={tr('Simulated spread in points')}
        >
          {tr('Spread')}: {Math.round(spreadPoints)} {tr('pts')}
        </span>
      </div>

      {/* Main Sell | Volume | Buy Row */}
      <div
        className="flex items-stretch overflow-hidden rounded-b"
        style={{
          backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
          border: '1px solid var(--ctx-border, var(--border-secondary))',
          boxShadow: 'var(--shadow-lg)',
        }}
      >
        {/* [SIM] SELL Button */}
        <button
          type="button"
          data-testid="replay-quick-sell-btn"
          disabled={buttonsDisabled}
          title={disabledReason ?? tr('Simulated SELL {{symbol}}', { symbol: activeSymbol })}
          aria-label={tr('Simulated SELL {{symbol}}', { symbol: activeSymbol })}
          onClick={() => handlePlaceOrder('SELL')}
          className="flex flex-col items-start justify-center px-2.5 py-1 min-w-[96px] transition-opacity"
          style={{
            backgroundColor: buttonsDisabled
              ? 'var(--color-loss-dimmer, rgba(255, 77, 79, 0.14))'
              : 'var(--color-loss)',
            color: buttonsDisabled ? 'var(--text-tertiary)' : '#ffffff',
            cursor: buttonsDisabled ? 'not-allowed' : 'pointer',
            border: 'none',
            opacity: buttonsDisabled ? 0.72 : 1,
          }}
        >
          <span className="text-[9px] font-bold uppercase tracking-wider opacity-90">
            [SIM] {tr('SELL')}
          </span>
          <span className="font-mono tabular-nums leading-tight flex items-baseline">
            <span className="text-[11px] font-medium">{bidParts.small}</span>
            {bidParts.big && <span className="text-[14px] font-bold">{bidParts.big}</span>}
          </span>
        </button>

        {/* Center Volume Control */}
        <div
          className="flex items-center justify-center gap-0.5 px-1"
          style={{
            backgroundColor: 'var(--bg-primary)',
            borderLeft: '1px solid var(--border-primary)',
            borderRight: '1px solid var(--border-primary)',
          }}
        >
          <button
            type="button"
            data-testid="replay-quick-vol-dec"
            aria-label={tr('Decrease volume')}
            title={tr('Decrease volume')}
            disabled={effectiveVolume <= volumeConstraints.min}
            onClick={() => adjustVolume(-1)}
            className="w-5 h-7 flex items-center justify-center rounded transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'transparent',
              color: 'var(--text-secondary)',
              border: 'none',
            }}
          >
            <Minus className="w-3 h-3" aria-hidden="true" />
          </button>

          <input
            data-testid="replay-quick-vol-input"
            aria-label={tr('Simulated volume')}
            type="text"
            role="spinbutton"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            aria-valuemin={volumeConstraints.min}
            aria-valuemax={volumeConstraints.max}
            aria-valuenow={volumeValid ? parsedVolume : undefined}
            aria-invalid={!volumeValid}
            value={volumeDraft}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              const next = event.currentTarget.value.replace(',', '.');
              if (isTradeVolumeDraftSyntax(next)) {
                setVolumeDraft(next);
                setInlineError(null);
              }
            }}
            onBlur={commitVolumeDraft}
            onKeyDown={(event) => {
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                adjustVolume(event.key === 'ArrowUp' ? 1 : -1);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            className="w-12 h-7 text-center font-mono text-xs font-bold tabular-nums outline-none"
            style={{
              backgroundColor: 'transparent',
              color: volumeValid ? 'var(--text-primary)' : 'var(--color-loss)',
              border: 'none',
            }}
          />

          <button
            type="button"
            data-testid="replay-quick-vol-inc"
            aria-label={tr('Increase volume')}
            title={tr('Increase volume')}
            disabled={volumeConstraints.max !== undefined && effectiveVolume >= volumeConstraints.max}
            onClick={() => adjustVolume(1)}
            className="w-5 h-7 flex items-center justify-center rounded transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'transparent',
              color: 'var(--text-secondary)',
              border: 'none',
            }}
          >
            <Plus className="w-3 h-3" aria-hidden="true" />
          </button>
        </div>

        {/* [SIM] BUY Button */}
        <button
          type="button"
          data-testid="replay-quick-buy-btn"
          disabled={buttonsDisabled}
          title={disabledReason ?? tr('Simulated BUY {{symbol}}', { symbol: activeSymbol })}
          aria-label={tr('Simulated BUY {{symbol}}', { symbol: activeSymbol })}
          onClick={() => handlePlaceOrder('BUY')}
          className="flex flex-col items-end justify-center px-2.5 py-1 min-w-[96px] transition-opacity"
          style={{
            backgroundColor: buttonsDisabled
              ? 'var(--color-profit-dimmer, rgba(69, 151, 255, 0.14))'
              : 'var(--color-profit)',
            color: buttonsDisabled ? 'var(--text-tertiary)' : '#ffffff',
            cursor: buttonsDisabled ? 'not-allowed' : 'pointer',
            border: 'none',
            opacity: buttonsDisabled ? 0.72 : 1,
          }}
        >
          <span className="text-[9px] font-bold uppercase tracking-wider opacity-90">
            [SIM] {tr('BUY')}
          </span>
          <span className="font-mono tabular-nums leading-tight flex items-baseline">
            <span className="text-[11px] font-medium">{askParts.small}</span>
            {askParts.big && <span className="text-[14px] font-bold">{askParts.big}</span>}
          </span>
        </button>
      </div>

      {/* Inline validation or margin error banner */}
      {(inlineError || !volumeValid) && (
        <div
          role="alert"
          data-testid="replay-quick-trade-error"
          className="mt-1 px-2 py-1 rounded text-[10px] font-medium text-center"
          style={{
            backgroundColor: 'var(--ctx-bg, var(--bg-secondary))',
            border: '1px solid var(--color-loss)',
            color: 'var(--color-loss)',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          {inlineError
            ?? tr('Invalid volume (min {{min}}, step {{step}})', {
              min: defaultVolumeText,
              step: formatTradeVolume(volumeConstraints.step, volumeConstraints),
            })}
        </div>
      )}
    </div>
  );
};

export default ReplayQuickTradeOverlay;
