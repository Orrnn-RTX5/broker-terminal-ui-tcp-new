import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Play, Plus } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatPriceParts } from '../../../components/ui/PriceDisplay';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import {
  formatTradeVolume,
  isTradeVolumeDraftSyntax,
  isTradeVolumeValid,
  normalizeTradeVolume,
  parseTradeVolumeDraft,
  resolveTradeVolumeConstraints,
} from '../../../utils/tradeVolume';
import { isReplayTradingEnabled, REPLAY_ALLOW_TRADING_WHILE_PAUSED } from '../flags';
import type { SimulatedPosition, SimulatedSide } from '../types';
import { useReplayStore } from '../useReplayStore';

export interface ReplayQuickTradeOverlayProps {
  panelId: string;
}

const EMPTY_POSITIONS: SimulatedPosition[] = [];
const PAUSED_TRADING_TOOLTIP = 'Simulated trading is only available while replay is playing';

const formatSignedPnL = (pnl: number, currency: string, currencyDigits: number): string => {
  const safe = Number.isFinite(pnl) ? pnl : 0;
  const formatted = formatAccountAmount(Math.abs(safe), currencyDigits);
  const sign = safe > 0 ? '+' : safe < 0 ? '-' : '';
  const prefix = currency === 'USD' ? '$' : '';
  const suffix = currency === 'USD' ? '' : ` ${currency}`;
  return `${sign}${prefix}${formatted}${suffix}`;
};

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
  const simPositions = useReplayStore((s) => (tradingEnabled ? s.simPositions : EMPTY_POSITIONS));
  const simMetrics = useReplayStore((s) => (tradingEnabled ? s.simMetrics : null));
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
  const canQuickPlay = !tradingAllowed && (status === 'paused' || status === 'ready');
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

  const handleQuickPlay = useCallback(() => {
    setInlineError(null);
    useReplayStore.getState().play();
  }, []);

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

  const accountCurrency = simMetrics?.currency ?? simSymbolSnapshot?.accountCurrency ?? 'USD';
  const currencyDigits = resolveAccountCurrencyDigits({ currency: accountCurrency });
  const floatingPnL = simMetrics && Number.isFinite(simMetrics.floatingPnL)
    ? simMetrics.floatingPnL
    : simPositions.reduce(
      (sum, pos) => sum + (Number.isFinite(pos.unrealizedPnL) ? pos.unrealizedPnL : 0),
      0,
    );
  const formattedFloatingPnL = formatSignedPnL(floatingPnL, accountCurrency, currencyDigits);

  return (
    <div
      data-testid="bar-replay-quick-trade-overlay"
      data-panel-id={panelId}
      data-trading-allowed={tradingAllowed ? 'true' : 'false'}
      className="absolute top-[34px] left-[8px] z-30 select-none flex flex-col"
      style={{
        pointerEvents: 'auto',
        fontFamily: 'var(--font-sans)',
        width: 'fit-content',
        maxWidth: 'calc(100% - 16px)',
      }}
      onPointerDown={stopChartEvent}
      onMouseDown={stopChartEvent}
      onClick={stopChartEvent}
      onDoubleClick={stopChartEvent}
      onWheel={stopChartEvent}
    >
      {/* Unified RTX5 frosted one-click card */}
      <div
        className="overflow-hidden rounded-[5px]"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--ctx-bg, var(--bg-secondary)) 90%, transparent)',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
          border: '1px solid var(--ctx-border, var(--border-secondary))',
          boxShadow: 'var(--shadow-md)',
        }}
      >
        {/* Top SIMULATED identifier, inline Play, floating P&L & spread strip */}
        <div
          className="flex items-center justify-between gap-2 px-2 py-[3px] text-[10px]"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-tertiary) 86%, transparent)',
            borderBottom: '1px solid var(--border-primary)',
            color: 'var(--text-secondary)',
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="inline-flex items-center px-1.5 py-[1px] rounded-[3px] text-[9px] font-bold uppercase tracking-wider leading-tight shrink-0"
              style={{
                backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.2))',
                color: 'var(--color-warning, #c9963a)',
                border: '1px solid color-mix(in srgb, var(--color-warning, #c9963a) 55%, transparent)',
              }}
            >
              {tr('SIMULATED')}
            </span>
            {!tradingAllowed && (
              <span
                className="text-[9px] font-semibold uppercase tracking-wide shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                {tr('Paused')}
              </span>
            )}
            {canQuickPlay && (
              <button
                type="button"
                data-testid="replay-quick-play-btn"
                onClick={handleQuickPlay}
                title={tr('Resume replay to enable simulated trading')}
                aria-label={tr('Play replay')}
                className="inline-flex items-center gap-0.5 rounded-[3px] px-1.5 py-[1px] text-[9px] font-semibold leading-tight tracking-wide cursor-pointer shrink-0 transition-all duration-100 hover:brightness-110 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--drawing-tool-accent)]"
                style={{
                  backgroundColor: 'var(--drawing-tool-accent)',
                  color: '#ffffff',
                  border: 'none',
                }}
              >
                <Play className="w-2.5 h-2.5 fill-current shrink-0" aria-hidden="true" />
                <span>{tr('Play')}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {simPositions.length > 0 && (
              <span
                data-testid="replay-quick-floating-pnl"
                className="inline-flex items-center gap-1 rounded-[3px] px-1.5 py-[1px] font-mono tabular-nums text-[9px] font-semibold leading-tight whitespace-nowrap"
                style={{
                  backgroundColor: floatingPnL > 0
                    ? 'var(--color-profit-dimmer)'
                    : floatingPnL < 0
                      ? 'var(--color-loss-dimmer)'
                      : 'var(--bg-elevated)',
                  color: floatingPnL > 0
                    ? 'var(--color-profit)'
                    : floatingPnL < 0
                      ? 'var(--color-loss)'
                      : 'var(--text-secondary)',
                  border: floatingPnL > 0
                    ? '1px solid color-mix(in srgb, var(--color-profit) 38%, transparent)'
                    : floatingPnL < 0
                      ? '1px solid color-mix(in srgb, var(--color-loss) 38%, transparent)'
                      : '1px solid var(--border-secondary)',
                }}
                title={tr('Simulated open positions and floating P&L')}
              >
                <span>{tr('{{count}} pos', { count: simPositions.length })}</span>
                <span aria-hidden="true" className="opacity-60">·</span>
                <span>{formattedFloatingPnL}</span>
              </span>
            )}

            <span
              className="font-mono tabular-nums text-[10px] leading-tight whitespace-nowrap"
              style={{ color: 'var(--text-secondary)' }}
              title={tr('Simulated spread in points')}
            >
              {tr('Spread')}: {Math.round(spreadPoints)} {tr('pts')}
            </span>
          </div>
        </div>

        {/* Main Sell | Volume | Buy Row */}
        <div className="flex items-stretch h-[40px]">
          {/* [SIM] SELL Button */}
          <button
            type="button"
            data-testid="replay-quick-sell-btn"
            disabled={buttonsDisabled}
            title={disabledReason ?? tr('Simulated SELL {{symbol}}', { symbol: activeSymbol })}
            aria-label={tr('Simulated SELL {{symbol}}', { symbol: activeSymbol })}
            onClick={() => handlePlaceOrder('SELL')}
            className="flex flex-1 flex-col items-start justify-center px-2.5 py-0.5 min-w-[92px] h-full transition-all duration-100 hover:brightness-110 disabled:hover:brightness-100 active:scale-[0.98] disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--text-primary)]"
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
            <span className="text-[9px] font-bold uppercase tracking-wider leading-none opacity-90">
              [SIM] {tr('SELL')}
            </span>
            <span className="font-mono tabular-nums leading-none mt-0.5 flex items-baseline">
              <span className="text-[11px] font-medium">{bidParts.small}</span>
              {bidParts.big && <span className="text-[15px] font-bold tracking-tight">{bidParts.big}</span>}
            </span>
          </button>

          {/* Center Volume Control */}
          <div
            className="flex shrink-0 items-center justify-center gap-0.5 px-1 h-full"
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
              className="w-5 h-6 flex items-center justify-center rounded transition-all duration-100 cursor-pointer bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[var(--text-secondary)] disabled:active:scale-100"
              style={{ border: 'none' }}
            >
              <Minus className="w-3 h-3" strokeWidth={2.25} aria-hidden="true" />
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
              className="w-[46px] h-6 text-center font-mono text-[11px] font-bold tabular-nums outline-none"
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
              className="w-5 h-6 flex items-center justify-center rounded transition-all duration-100 cursor-pointer bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-[var(--text-secondary)] disabled:active:scale-100"
              style={{ border: 'none' }}
            >
              <Plus className="w-3 h-3" strokeWidth={2.25} aria-hidden="true" />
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
            className="flex flex-1 flex-col items-end justify-center px-2.5 py-0.5 min-w-[92px] h-full transition-all duration-100 hover:brightness-110 disabled:hover:brightness-100 active:scale-[0.98] disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--text-primary)]"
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
            <span className="text-[9px] font-bold uppercase tracking-wider leading-none opacity-90">
              [SIM] {tr('BUY')}
            </span>
            <span className="font-mono tabular-nums leading-none mt-0.5 flex items-baseline">
              <span className="text-[11px] font-medium">{askParts.small}</span>
              {askParts.big && <span className="text-[15px] font-bold tracking-tight">{askParts.big}</span>}
            </span>
          </button>
        </div>
      </div>

      {/* Inline validation or margin error banner */}
      {(inlineError || !volumeValid) && (
        <div
          role="alert"
          data-testid="replay-quick-trade-error"
          className="mt-1 px-2 py-1 rounded-[4px] text-[10px] font-medium text-center"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--ctx-bg, var(--bg-secondary)) 92%, transparent)',
            backdropFilter: 'blur(8px)',
            WebkitBackdropFilter: 'blur(8px)',
            border: '1px solid var(--color-loss)',
            color: 'var(--color-loss)',
            boxShadow: 'var(--shadow-md)',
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
