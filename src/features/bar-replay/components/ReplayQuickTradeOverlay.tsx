import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { useQuoteTickDirection } from '../../../hooks/useQuoteTickDirection';
import { formatPriceParts } from '../../../components/ui/PriceDisplay';
import '../../../components/OneClickTrading.css';
import { resolveDefaultTradeVolume, useSettingsStore } from '../../../store/useSettingsStore';
import {
  formatTradeVolume,
  isTradeVolumeDraftSyntax,
  isTradeVolumeValid,
  normalizeTradeVolume,
  parseTradeVolumeDraft,
  resolveLotInputChars,
  resolveTradeVolumeConstraints,
} from '../../../utils/tradeVolume';
import { isReplayTradingEnabled, isReplayTradingWhilePausedAllowed } from '../flags';
import type { SimulatedSide } from '../types';
import { useReplayStore } from '../useReplayStore';

export interface ReplayQuickTradeOverlayProps {
  panelId: string;
  visible?: boolean;
  priceDigits?: number;
  minVolume?: number;
  maxVolume?: number;
  volumeStep?: number;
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

export const ReplayQuickTradeOverlay: React.FC<ReplayQuickTradeOverlayProps> = ({
  panelId,
  visible = true,
  priceDigits,
  minVolume,
  maxVolume,
  volumeStep,
}) => {
  const tr = useUiTranslation();
  const tradingEnabled = isReplayTradingEnabled();

  const activePanelId = useReplayStore((s) => (tradingEnabled ? s.activePanelId : null));
  const status = useReplayStore((s) => (tradingEnabled ? s.status : 'idle'));
  const symbol = useReplayStore((s) => (tradingEnabled ? s.symbol : null));
  const simQuote = useReplayStore((s) => (tradingEnabled ? s.simQuote : null));
  const simSymbolSnapshot = useReplayStore((s) => (tradingEnabled ? s.simSymbolSnapshot : null));
  const simPlaceMarketOrder = useReplayStore((s) => s.simPlaceMarketOrder);

  const isVisible = (
    visible
    && tradingEnabled
    && activePanelId === panelId
    && status !== 'idle'
    && status !== 'selecting'
  );

  const volumeConstraints = useMemo(
    () => resolveTradeVolumeConstraints({
      minVolume: simSymbolSnapshot?.minVolume ?? minVolume,
      maxVolume: simSymbolSnapshot?.maxVolume ?? maxVolume,
      volumeStep: simSymbolSnapshot?.volumeStep ?? volumeStep,
    }),
    [
      maxVolume,
      minVolume,
      simSymbolSnapshot?.maxVolume,
      simSymbolSnapshot?.minVolume,
      simSymbolSnapshot?.volumeStep,
      volumeStep,
    ],
  );

  const settingsDefaultVolume = useSettingsStore((state) => state.trade.defaultVolume);
  const settingsDefaultVolumeMode = useSettingsStore((state) => state.trade.defaultVolumeMode);

  const initialVolumeText = useMemo(() => {
    let lastUsedVolume: unknown;
    try {
      lastUsedVolume = typeof window !== 'undefined' ? window.localStorage.getItem('lastLotSize') : undefined;
    } catch {
      lastUsedVolume = undefined;
    }
    return formatTradeVolume(
      normalizeTradeVolume(
        resolveDefaultTradeVolume(useSettingsStore.getState().trade, {
          lastUsedVolume,
          emptyVolumeSeed: volumeConstraints.min,
        }),
        volumeConstraints,
      ),
      volumeConstraints,
    );
  }, [volumeConstraints]);

  const snapshotKey = `${simSymbolSnapshot?.symbol ?? symbol ?? ''}|${volumeConstraints.min}|${volumeConstraints.step}|${volumeConstraints.max ?? ''}`;
  const [volumeState, setVolumeState] = useState<{ key: string; draft: string }>({
    key: snapshotKey,
    draft: initialVolumeText,
  });
  const [flashSide, setFlashSide] = useState<'buy' | 'sell' | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  const [isAdvancedMode, setIsAdvancedMode] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const volumeDraft = volumeState.key === snapshotKey ? volumeState.draft : initialVolumeText;
  const setVolumeDraft = useCallback(
    (nextDraft: string) => {
      setVolumeState({ key: snapshotKey, draft: nextDraft });
    },
    [snapshotKey],
  );

  useEffect(() => {
    if (settingsDefaultVolumeMode !== 'default') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirrors OneClickTrading default-volume sync while preserving last-used edits
    setVolumeState({
      key: snapshotKey,
      draft: formatTradeVolume(
        normalizeTradeVolume(
          resolveDefaultTradeVolume(useSettingsStore.getState().trade),
          volumeConstraints,
        ),
        volumeConstraints,
      ),
    });
  }, [settingsDefaultVolumeMode, settingsDefaultVolume, snapshotKey, volumeConstraints]);

  useEffect(() => {
    const parent = panelRef.current?.parentElement;
    if (!parent || !isVisible) return;
    const update = (width: number) => {
      if (width > 0) setCompact(width < 320);
    };
    update(parent.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => update(parent.getBoundingClientRect().width);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries.find((item) => item.target === parent);
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [isVisible, symbol]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const check = () => setIsAdvancedMode(root.classList.contains('rtx-advanced-view'));
    check();
    const obs = new MutationObserver(check);
    obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => () => {
    if (errorTimerRef.current !== null) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
    if (flashTimerRef.current !== null) {
      clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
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
    }, 4500);
  }, []);

  const activeSymbol = simSymbolSnapshot?.symbol ?? symbol ?? '';
  const hasQuote = Boolean(
    simQuote
    && Number.isFinite(simQuote.bid)
    && Number.isFinite(simQuote.ask)
    && simQuote.bid > 0
    && simQuote.ask > 0,
  );
  const bid = hasQuote && simQuote ? simQuote.bid : 0;
  const ask = hasQuote && simQuote ? simQuote.ask : 0;

  const { bidDir, askDir, bidFlash, askFlash } = useQuoteTickDirection(activeSymbol, bid, ask);

  const parsedVolume = parseTradeVolumeDraft(volumeDraft);
  const isVolumeValid = parsedVolume !== null && isTradeVolumeValid(parsedVolume, volumeConstraints);
  const volume = isVolumeValid
    ? normalizeTradeVolume(parsedVolume, volumeConstraints)
    : Number.NaN;

  const commitVolumeDraft = useCallback(() => {
    setVolumeDraft(formatTradeVolume(
      parsedVolume ?? volumeConstraints.min,
      volumeConstraints,
    ));
  }, [parsedVolume, setVolumeDraft, volumeConstraints]);

  const adjustVolume = useCallback((direction: -1 | 1) => {
    const baseVolume = parsedVolume === null
      ? volumeConstraints.min
      : normalizeTradeVolume(parsedVolume, volumeConstraints);
    setVolumeDraft(formatTradeVolume(
      baseVolume + direction * volumeConstraints.step,
      volumeConstraints,
    ));
    setInlineError(null);
  }, [parsedVolume, setVolumeDraft, volumeConstraints]);

  const isPlaying = status === 'playing';
  const isPausedOrReady = status === 'paused' || status === 'ready';
  const tradingAllowed = isPlaying || (isReplayTradingWhilePausedAllowed() && isPausedOrReady);

  const disabledReason = !tradingAllowed
    ? tr(PAUSED_TRADING_TOOLTIP)
    : !hasQuote
      ? tr('Waiting for a valid bid/ask price')
      : !isVolumeValid
        ? tr('Invalid volume')
        : undefined;

  const tradeControlDisabled = disabledReason !== undefined;

  const handlePlaceOrder = useCallback((side: SimulatedSide) => {
    if (!tradingAllowed) {
      showTransientError(tr(PAUSED_TRADING_TOOLTIP));
      return;
    }
    const parsed = parseTradeVolumeDraft(volumeDraft);
    if (parsed === null || !isTradeVolumeValid(parsed, volumeConstraints)) {
      showTransientError(
        tr('Invalid volume (min {{min}}, step {{step}})', {
          min: formatTradeVolume(volumeConstraints.min, volumeConstraints),
          step: formatTradeVolume(volumeConstraints.step, volumeConstraints),
        }),
      );
      return;
    }
    if (!hasQuote) {
      showTransientError(tr('Waiting for a valid bid/ask price'));
      return;
    }

    const lowerSide = side === 'BUY' ? 'buy' : 'sell';
    setFlashSide(lowerSide);
    if (flashTimerRef.current !== null) {
      clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = setTimeout(() => {
      setFlashSide(null);
      flashTimerRef.current = null;
    }, 350);

    const result: unknown = simPlaceMarketOrder({
      side,
      volume: normalizeTradeVolume(parsed, volumeConstraints),
    });
    const errorMessage = extractActionError(result);
    if (errorMessage) {
      showTransientError(tr(errorMessage));
    } else {
      setInlineError(null);
      import('../../../utils/audio')
        .then((m) => m.playSystemSound(lowerSide))
        .catch(() => undefined);
    }
  }, [
    hasQuote,
    showTransientError,
    simPlaceMarketOrder,
    tr,
    tradingAllowed,
    volumeConstraints,
    volumeDraft,
  ]);

  if (!isVisible || !activeSymbol) return null;

  const digits = simSymbolSnapshot?.digits ?? priceDigits ?? 5;
  const bidPriceParts = hasQuote
    ? formatPriceParts(bid, activeSymbol, digits)
    : { small: '—', big: '' };
  const askPriceParts = hasQuote
    ? formatPriceParts(ask, activeSymbol, digits)
    : { small: '—', big: '' };

  const btnWidth = isAdvancedMode ? 110 : 104;
  const btnHeight = 34;
  const centerWidth = isAdvancedMode ? 114 : 110;
  const lotDisplayChars = resolveLotInputChars(volumeDraft);

  const sharedButtonStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: '5px 10px',
    width: 'auto',
    minWidth: btnWidth,
    flexShrink: 0,
    height: btnHeight,
    minHeight: btnHeight,
    maxHeight: btnHeight,
    border: '1px solid rgba(255,255,255,0.1)',
    cursor: tradeControlDisabled ? 'not-allowed' : 'pointer',
    position: 'relative',
    opacity: 1,
    filter: tradeControlDisabled ? 'brightness(0.78) saturate(0.75)' : 'none',
    transition: 'background 150ms ease, filter 150ms ease',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12)',
    boxSizing: 'border-box',
    fontVariantNumeric: 'tabular-nums',
  };

  const bannerStyleBase: React.CSSProperties = {
    width: 0,
    minWidth: '100%',
    maxWidth: '100%',
    boxSizing: 'border-box',
    fontSize: 10,
    lineHeight: 1.35,
    textAlign: 'center',
    padding: '3px 8px',
    borderRadius: 0,
    borderTop: 'none',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  };

  const renderTradeButton = (side: 'buy' | 'sell') => {
    const isBuy = side === 'buy';
    const price = isBuy ? askPriceParts : bidPriceParts;
    const priceText = `${price.small}${price.big}`;
    const priceFlash = isBuy ? askFlash : bidFlash;
    const buttonDir: 'up' | 'down' | 'flat' = isBuy ? askDir : bidDir;
    const priceFlashColor = priceFlash === 'down' ? '#ff6b6b' : '#6b9fff';
    const restingBackground = buttonDir === 'up'
      ? '#4597ff'
      : buttonDir === 'down'
        ? '#ff5858'
        : '#6b7280';
    const activeBackground = buttonDir === 'up'
      ? '#2563eb'
      : buttonDir === 'down'
        ? '#dc2626'
        : '#4b5563';
    const label = isBuy ? 'BUY' : 'SELL';

    return (
      <button
        type="button"
        data-testid={isBuy ? 'replay-quick-buy-btn' : 'replay-quick-sell-btn'}
        className="rtx-oct-trade-button"
        data-side={side}
        data-dir={buttonDir}
        data-active={flashSide === side}
        onClick={() => handlePlaceOrder(isBuy ? 'BUY' : 'SELL')}
        disabled={tradeControlDisabled}
        title={disabledReason ?? tr('{{value0}} {{value1}} at {{value2}}', {
          value0: tr(label),
          value1: activeSymbol,
          value2: priceText,
        })}
        aria-label={tr('{{value0}} {{value1}} at {{value2}}', {
          value0: tr(label),
          value1: activeSymbol,
          value2: priceText,
        })}
        style={{
          ...sharedButtonStyle,
          background: flashSide === side ? activeBackground : restingBackground,
          borderRadius: 0,
        }}
      >
        {isBuy && <span className="rtx-oct-side-label">{tr(label)}</span>}
        <span
          className="rtx-oct-price"
          style={{
            textShadow: priceFlash
              ? `0 0 8px ${priceFlashColor}`
              : '0 1px 2px rgba(0,0,0,0.45)',
          }}
        >
          {priceText}
        </span>
        {!isBuy && <span className="rtx-oct-side-label">{tr(label)}</span>}
      </button>
    );
  };

  return (
    <div
      ref={panelRef}
      data-testid="bar-replay-quick-trade-overlay"
      data-panel-id={panelId}
      data-trading-allowed={tradingAllowed ? 'true' : 'false'}
      data-compact={compact}
      className="rtx-oct absolute top-[28px] left-[10px] z-30 select-none drop-shadow-2xl"
      style={{
        pointerEvents: 'auto',
        fontFamily: 'var(--font-sans)',
        display: 'inline-block',
        width: 'fit-content',
        maxWidth: 'calc(100% - 20px)',
      }}
      onPointerDown={stopChartEvent}
      onMouseDown={stopChartEvent}
      onClick={stopChartEvent}
      onDoubleClick={stopChartEvent}
      onWheel={stopChartEvent}
    >
      <div
        data-testid="one-click-trading-row"
        style={{
          display: 'flex',
          background: '#111827',
          backdropFilter: 'none',
          WebkitBackdropFilter: 'none',
          border: '1px solid rgba(255,255,255,0.18)',
          borderRadius: '3px',
          overflow: 'hidden',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08), 0 6px 20px rgba(0,0,0,0.42)',
        }}
      >
        {renderTradeButton('sell')}

        {/* Volume Control (Center) — matches live One-Click Trading */}
        <div
          className="rtx-oct-volume-control"
          data-testid="one-click-volume-control"
          style={{
            '--rtx-oct-lot-ch': String(lotDisplayChars),
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 3,
            padding: 3,
            width: 'auto',
            minWidth: centerWidth,
            maxWidth: 'none',
            flexShrink: 0,
            height: btnHeight,
            minHeight: btnHeight,
            maxHeight: btnHeight,
            background: 'linear-gradient(180deg, #1f2937 0%, #111827 100%)',
            borderLeft: '1px solid rgba(255,255,255,0.22)',
            borderRight: '1px solid rgba(255,255,255,0.22)',
            boxSizing: 'border-box',
          } as React.CSSProperties}
        >
          <button
            type="button"
            aria-label={tr('Decrease lot size')}
            title={tr('Decrease lot size')}
            data-at-min={!isVolumeValid || volume <= volumeConstraints.min}
            onClick={() => adjustVolume(-1)}
            style={{
              background: 'none',
              border: 'none',
              color: '#b8c1d1',
              cursor: 'pointer',
              width: 24,
              height: 28,
              minWidth: 24,
              flexShrink: 0,
              display: 'grid',
              placeItems: 'center',
              padding: 0,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = '#ffffff'; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = '#b8c1d1'; }}
          >
            <ChevronDown size={14} strokeWidth={2.5} aria-hidden="true" />
          </button>
          <input
            data-testid="replay-quick-vol-input"
            className="rtx-oct-lot-input"
            aria-label={tr('Lot size')}
            type="text"
            role="spinbutton"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            aria-valuemin={volumeConstraints.min}
            aria-valuemax={volumeConstraints.max}
            aria-valuenow={isVolumeValid ? volume : undefined}
            aria-invalid={!isVolumeValid}
            value={volumeDraft}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(e) => {
              const nextDraft = e.currentTarget.value.replace(',', '.');
              if (isTradeVolumeDraftSyntax(nextDraft)) {
                setVolumeDraft(nextDraft);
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
            style={{
              width: 'calc(var(--rtx-oct-lot-ch, 4) * 1ch + 10px)',
              minWidth: 48,
              height: 24,
              flex: '1 0 auto',
              boxSizing: 'border-box',
              background: 'transparent',
              border: 'none',
              borderRadius: '0px',
              appearance: 'none',
              WebkitAppearance: 'none',
              MozAppearance: 'textfield',
              color: '#fff',
              fontSize: 12,
              fontFamily: 'monospace',
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
              textAlign: 'center',
              outline: 'none',
              padding: '0 2px',
            }}
          />
          <button
            type="button"
            aria-label={tr('Increase lot size')}
            title={tr('Increase lot size')}
            onClick={() => adjustVolume(1)}
            style={{
              background: 'none',
              border: 'none',
              color: '#b8c1d1',
              cursor: 'pointer',
              width: 24,
              height: 28,
              minWidth: 24,
              flexShrink: 0,
              display: 'grid',
              placeItems: 'center',
              padding: 0,
            }}
            onMouseEnter={(e) => { e.currentTarget.style.color = '#ffffff'; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = '#b8c1d1'; }}
          >
            <ChevronUp size={14} strokeWidth={2.5} aria-hidden="true" />
          </button>
        </div>

        {renderTradeButton('buy')}
      </div>

      {/* Invalid volume warning */}
      {!isVolumeValid && (
        <div
          className="rtx-oct-banner rtx-oct-banner--error"
          role="status"
          style={{
            ...bannerStyleBase,
            color: '#f87171',
            background: '#7f1d1d',
            border: '1px solid #7f1d1d',
            borderTop: 'none',
          }}
        >
          {tr('⚠ Invalid volume (min ')}{formatTradeVolume(volumeConstraints.min, volumeConstraints)})
        </div>
      )}

      {/* Waiting for simulated quote */}
      {tradingAllowed && !hasQuote && !inlineError && (
        <div
          className="rtx-oct-banner rtx-oct-banner--warning"
          role="status"
          style={{
            ...bannerStyleBase,
            color: '#fbbf24',
            background: '#78350f',
            border: '1px solid rgba(245, 158, 11, 0.45)',
            borderTop: 'none',
          }}
        >
          {tr('Waiting for a valid bid/ask price')}
        </div>
      )}

      {/* Simulated order rejection error */}
      {inlineError && (
        <div
          className="rtx-oct-banner rtx-oct-banner--error"
          role="alert"
          style={{
            ...bannerStyleBase,
            color: '#fecaca',
            background: '#7f1d1d',
            border: '1px solid #7f1d1d',
            borderTop: 'none',
          }}
        >
          {inlineError}
        </div>
      )}
    </div>
  );
};

export default ReplayQuickTradeOverlay;
