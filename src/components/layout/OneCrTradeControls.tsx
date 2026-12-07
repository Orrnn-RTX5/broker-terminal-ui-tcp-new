import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import { Hash, Pause, Play, RotateCcw, Square, X, Zap } from 'lucide-react';
import { getStoredAccountLogin } from '../../api/tradeGateway';
import { isReplayLiveTradingBlocked, REPLAY_TRADING_DISABLED_TOOLTIP } from '../../features/bar-replay/liveOrderGuard';
import { readRegisteredSymbolVolumeSpec } from '../../services/dailyChangePriceModeRegistry';
import {
  createOneCrTradeRunner,
  DEFAULT_ONE_CR_CONCURRENCY,
  DEFAULT_ONE_CR_MAX_CONSECUTIVE_ERRORS,
  formatOneCrTargetLabel,
  MAX_ONE_CR_CONCURRENCY,
  MIN_ONE_CR_CONCURRENCY,
  ONE_CR_COUNT_TARGET_PRESETS,
  ONE_CR_TRADE_TARGET,
  TEN_LAKH_TRADE_STEP,
  type OneCrOrderExecutor,
  type OneCrSideMode,
  type OneCrTradeRunner,
  type OneCrTradeSnapshot,
} from '../../services/oneCrTradeService';
import { requireTradingAuth } from '../../services/tradingAuthGate';
import { useAppStore } from '../../store/useAppStore';
import {
  formatTradeVolume,
  normalizeTradeVolume,
  parseTradeVolumeDraft,
  resolveTradeVolumeConstraints,
} from '../../utils/tradeVolume';
import './OneCrTradeControls.css';

export interface OneCrTradeControlsProps {
  symbol: string;
  isReadOnly?: boolean;
  /** Optional overrides for unit testing. */
  steppedRunner?: OneCrTradeRunner;
  countingRunner?: OneCrTradeRunner;
  executeSteppedOrder?: OneCrOrderExecutor;
  executeCountOrder?: OneCrOrderExecutor;
  steppedTarget?: number;
  steppedMilestoneSize?: number;
  countTarget?: number;
}

type ActivePopover = 'stepped' | 'count' | null;
type HoveredButton = 'stepped' | 'count' | null;

const POPOVER_WIDTH = 356;
const TOOLTIP_WIDTH = 285;

const formatInt = (value: number): string => value.toLocaleString('en-US');

const formatDuration = (seconds: number | null): string => {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const totalSec = Math.ceil(seconds);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
};

const computeFloatingPosition = (anchor: HTMLElement | null, panelWidth: number): { top: number; left: number } => {
  if (typeof window === 'undefined') return { top: 46, left: 8 };
  const padding = 8;
  const rect = anchor?.getBoundingClientRect();
  const top = (rect?.bottom ?? 40) + 6;
  const maxLeft = Math.max(padding, window.innerWidth - panelWidth - padding);
  const left = Math.max(padding, Math.min(rect?.left ?? padding, maxLeft));
  return { top, left };
};

export const OneCrTradeControls: React.FC<OneCrTradeControlsProps> = ({
  symbol,
  isReadOnly = false,
  steppedRunner: externalSteppedRunner,
  countingRunner: externalCountingRunner,
  executeSteppedOrder,
  executeCountOrder,
  steppedTarget = ONE_CR_TRADE_TARGET,
  steppedMilestoneSize = TEN_LAKH_TRADE_STEP,
  countTarget = ONE_CR_TRADE_TARGET,
}) => {
  const normalizedSymbol = symbol && symbol !== 'STALE' ? symbol.trim() : '';

  const [ownedSteppedRunner] = useState<OneCrTradeRunner | null>(() => (
    externalSteppedRunner ? null : createOneCrTradeRunner()
  ));
  const [ownedCountingRunner] = useState<OneCrTradeRunner | null>(() => (
    externalCountingRunner ? null : createOneCrTradeRunner()
  ));
  const activeSteppedRunner = externalSteppedRunner ?? ownedSteppedRunner!;
  const activeCountingRunner = externalCountingRunner ?? ownedCountingRunner!;

  const [steppedSnap, setSteppedSnap] = useState<OneCrTradeSnapshot>(() => activeSteppedRunner.getSnapshot());
  const [countSnap, setCountSnap] = useState<OneCrTradeSnapshot>(() => activeCountingRunner.getSnapshot());

  const [openPopover, setOpenPopover] = useState<ActivePopover>(null);
  const [hoveredButton, setHoveredButton] = useState<HoveredButton>(null);
  const [popoverPosition, setPopoverPosition] = useState<{ top: number; left: number }>({ top: 46, left: 8 });
  const [tooltipPosition, setTooltipPosition] = useState<{ top: number; left: number }>({ top: 46, left: 8 });
  const [notice, setNotice] = useState<string | null>(null);

  const [sideMode, setSideMode] = useState<OneCrSideMode>('buy');
  const [concurrency, setConcurrency] = useState<number>(DEFAULT_ONE_CR_CONCURRENCY);
  const [maxConsecutiveErrors, setMaxConsecutiveErrors] = useState<number>(DEFAULT_ONE_CR_MAX_CONSECUTIVE_ERRORS);
  const [customVolumeDraft, setCustomVolumeDraft] = useState<string | null>(null);
  const [selectedCountTarget, setSelectedCountTarget] = useState<number>(countTarget);

  const steppedBtnRef = useRef<HTMLButtonElement>(null);
  const countBtnRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const accountId = useAppStore((s) => s.accountId);
  const isAuthenticated = useAppStore((s) => s.isAuthenticated);

  const volumeConstraints = useMemo(() => {
    const spec = normalizedSymbol ? readRegisteredSymbolVolumeSpec(normalizedSymbol) : {};
    return resolveTradeVolumeConstraints(spec);
  }, [normalizedSymbol]);

  const defaultVolumeDraft = useMemo(
    () => formatTradeVolume(volumeConstraints.min, volumeConstraints),
    [volumeConstraints],
  );
  const volumeDraft = customVolumeDraft ?? defaultVolumeDraft;

  useEffect(() => {
    const unsubStepped = activeSteppedRunner.subscribe(setSteppedSnap);
    return () => {
      unsubStepped();
      if (!externalSteppedRunner) {
        activeSteppedRunner.stop();
      }
    };
  }, [activeSteppedRunner, externalSteppedRunner]);

  useEffect(() => {
    const unsubCount = activeCountingRunner.subscribe(setCountSnap);
    return () => {
      unsubCount();
      if (!externalCountingRunner) {
        activeCountingRunner.stop();
      }
    };
  }, [activeCountingRunner, externalCountingRunner]);

  useEffect(() => {
    if (!openPopover) return;
    const anchor = openPopover === 'stepped' ? steppedBtnRef.current : countBtnRef.current;
    const updatePosition = () => {
      setPopoverPosition(computeFloatingPosition(anchor, POPOVER_WIDTH));
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        steppedBtnRef.current?.contains(target)
        || countBtnRef.current?.contains(target)
        || popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpenPopover(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenPopover(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [openPopover]);

  const resolveAccountLogin = useCallback((): number => {
    const fromStore = Number.parseInt(String(accountId || ''), 10);
    if (Number.isFinite(fromStore) && fromStore > 0) return fromStore;
    const stored = getStoredAccountLogin();
    return stored && stored > 0 ? stored : 0;
  }, [accountId]);

  const resolveExecutableVolume = useCallback((): number => {
    const parsed = parseTradeVolumeDraft(volumeDraft);
    const candidate = parsed !== null && parsed > 0 ? parsed : volumeConstraints.min;
    return normalizeTradeVolume(candidate, volumeConstraints);
  }, [volumeConstraints, volumeDraft]);

  const openAnchoredPopover = useCallback((kind: Exclude<ActivePopover, null>) => {
    const anchor = kind === 'stepped' ? steppedBtnRef.current : countBtnRef.current;
    setPopoverPosition(computeFloatingPosition(anchor, POPOVER_WIDTH));
    setOpenPopover(kind);
    setHoveredButton(null);
  }, []);

  const ensureCanPlaceOrder = useCallback((kind: Exclude<ActivePopover, null>, actionLabel: string): number | null => {
    setNotice(null);
    if (isReadOnly) {
      setNotice('Trading is disabled in read-only investor mode.');
      openAnchoredPopover(kind);
      return null;
    }
    if (isReplayLiveTradingBlocked()) {
      setNotice(REPLAY_TRADING_DISABLED_TOOLTIP);
      openAnchoredPopover(kind);
      return null;
    }
    if (!normalizedSymbol) {
      setNotice('Select a chart symbol first.');
      openAnchoredPopover(kind);
      return null;
    }
    if (!requireTradingAuth({
      kind: 'mutation',
      source: 'new-order',
      actionLabel,
      symbol: normalizedSymbol,
    })) {
      return null;
    }
    if (!isAuthenticated) {
      window.dispatchEvent(new Event('rtx:requestTradeLogin'));
      return null;
    }
    const login = resolveAccountLogin();
    if (!login) {
      setNotice('No active trading account login found. Sign in and retry.');
      openAnchoredPopover(kind);
      return null;
    }
    return login;
  }, [isAuthenticated, isReadOnly, normalizedSymbol, openAnchoredPopover, resolveAccountLogin]);

  const startSteppedOneCr = useCallback(() => {
    const login = ensureCanPlaceOrder('stepped', 'For 1 Cr trade');
    if (!login) return;
    const volume = resolveExecutableVolume();
    openAnchoredPopover('stepped');
    activeSteppedRunner.start({
      symbol: normalizedSymbol,
      accountLogin: login,
      volume,
      sideMode,
      targetCount: steppedTarget,
      milestoneStepCount: steppedMilestoneSize,
      concurrency,
      maxConsecutiveErrors,
      ...(executeSteppedOrder ? { executeOrder: executeSteppedOrder } : {}),
    });
  }, [
    activeSteppedRunner,
    concurrency,
    ensureCanPlaceOrder,
    executeSteppedOrder,
    maxConsecutiveErrors,
    normalizedSymbol,
    openAnchoredPopover,
    resolveExecutableVolume,
    sideMode,
    steppedMilestoneSize,
    steppedTarget,
  ]);

  const startCountingOneCr = useCallback(() => {
    const login = ensureCanPlaceOrder('count', 'For 1 Cr counting trade');
    if (!login) return;
    const volume = resolveExecutableVolume();
    openAnchoredPopover('count');
    activeCountingRunner.start({
      symbol: normalizedSymbol,
      accountLogin: login,
      volume,
      sideMode,
      targetCount: selectedCountTarget,
      concurrency,
      maxConsecutiveErrors,
      ...(executeCountOrder ? { executeOrder: executeCountOrder } : {}),
    });
  }, [
    activeCountingRunner,
    concurrency,
    ensureCanPlaceOrder,
    executeCountOrder,
    maxConsecutiveErrors,
    normalizedSymbol,
    openAnchoredPopover,
    resolveExecutableVolume,
    selectedCountTarget,
    sideMode,
  ]);

  const isSteppedRunning = steppedSnap.status === 'running';
  const isSteppedPaused = steppedSnap.status === 'paused';
  const isSteppedActive = isSteppedRunning || isSteppedPaused;

  const isCountRunning = countSnap.status === 'running';
  const isCountPaused = countSnap.status === 'paused';
  const isCountActive = isCountRunning || isCountPaused;

  // Clicking either toolbar button opens/toggles its panel in idle/ready state
  // so trades NEVER auto-start until the user explicitly clicks Start inside the panel.
  const handleSteppedButtonClick = () => {
    setNotice(null);
    if (openPopover === 'stepped') setOpenPopover(null);
    else openAnchoredPopover('stepped');
  };

  const handleCountButtonClick = () => {
    setNotice(null);
    if (openPopover === 'count') setOpenPopover(null);
    else openAnchoredPopover('count');
  };

  const showHoverTooltip = (kind: Exclude<HoveredButton, null>) => {
    const anchor = kind === 'stepped' ? steppedBtnRef.current : countBtnRef.current;
    setTooltipPosition(computeFloatingPosition(anchor, TOOLTIP_WIDTH));
    setHoveredButton(kind);
  };

  const steppedButtonLabel = isSteppedRunning
    ? (steppedSnap.completedLakhs > 0 ? `${steppedSnap.completedLakhs} Lakh` : '→ 10 Lakh')
    : isSteppedPaused
      ? `${steppedSnap.completedLakhs} Lakh (Paused)`
      : steppedSnap.status === 'completed'
        ? '100 Lakh (1 Cr)'
        : '1 Cr Trade';

  const countButtonLabel = isCountRunning
    ? `Count: ${formatInt(countSnap.placed)}`
    : isCountPaused
      ? `Count: ${formatInt(countSnap.placed)} (Paused)`
      : 'Count 1→1Cr';

  const displayedCountTarget = isCountActive || countSnap.attempted > 0
    ? countSnap.targetCount
    : selectedCountTarget;
  const selectedCountLabel = formatOneCrTargetLabel(selectedCountTarget);

  const steppedProgressPct = steppedSnap.targetCount > 0
    ? Math.min(100, (steppedSnap.placed / steppedSnap.targetCount) * 100)
    : 0;
  const countProgressPct = displayedCountTarget > 0
    ? Math.min(100, (countSnap.attempted / displayedCountTarget) * 100)
    : 0;

  const renderSharedSettings = (prefix: 'stepped' | 'count', disabled: boolean) => (
    <div className="rtx-one-cr-settings">
      <div className="rtx-one-cr-field">
        <label htmlFor={`rtx-one-cr-${prefix}-side`}>Side</label>
        <select
          id={`rtx-one-cr-${prefix}-side`}
          value={sideMode}
          disabled={disabled}
          onChange={(event) => setSideMode(event.currentTarget.value as OneCrSideMode)}
        >
          <option value="buy">BUY</option>
          <option value="sell">SELL</option>
          <option value="alternate">BUY / SELL</option>
        </select>
      </div>

      <div className="rtx-one-cr-field">
        <label htmlFor={`rtx-one-cr-${prefix}-volume`}>Lot size / trade</label>
        <input
          id={`rtx-one-cr-${prefix}-volume`}
          type="text"
          inputMode="decimal"
          value={volumeDraft}
          disabled={disabled}
          onChange={(event) => setCustomVolumeDraft(event.currentTarget.value.replace(',', '.'))}
          onBlur={() => setCustomVolumeDraft(formatTradeVolume(resolveExecutableVolume(), volumeConstraints))}
        />
      </div>

      <div className="rtx-one-cr-field">
        <label htmlFor={`rtx-one-cr-${prefix}-concurrency`}>Concurrency (1–{MAX_ONE_CR_CONCURRENCY})</label>
        <input
          id={`rtx-one-cr-${prefix}-concurrency`}
          type="number"
          min={MIN_ONE_CR_CONCURRENCY}
          max={MAX_ONE_CR_CONCURRENCY}
          value={concurrency}
          disabled={disabled}
          onChange={(event) => {
            const next = Number.parseInt(event.currentTarget.value, 10);
            if (Number.isFinite(next)) {
              setConcurrency(Math.max(MIN_ONE_CR_CONCURRENCY, Math.min(MAX_ONE_CR_CONCURRENCY, next)));
            }
          }}
        />
      </div>

      <div className="rtx-one-cr-field">
        <label htmlFor={`rtx-one-cr-${prefix}-err-limit`}>Auto-pause errors (0=off)</label>
        <input
          id={`rtx-one-cr-${prefix}-err-limit`}
          type="number"
          min={0}
          max={10000}
          value={maxConsecutiveErrors}
          disabled={disabled}
          onChange={(event) => {
            const next = Number.parseInt(event.currentTarget.value, 10);
            if (Number.isFinite(next) && next >= 0) {
              setMaxConsecutiveErrors(next);
            }
          }}
        />
      </div>
    </div>
  );

  return (
    <>
      {/* Button 1: 1 Cr Trades in 10 Lakh Trade Milestones (10 Lakh -> 20 Lakh -> ... -> 100 Lakh trades) */}
      <button
        ref={steppedBtnRef}
        type="button"
        disabled={isReadOnly}
        data-testid="one-cr-stepped-button"
        data-status={steppedSnap.status}
        className="rtx-toolbar-action rtx-one-cr-btn text-[13px] font-normal font-segoe disabled:opacity-45 disabled:cursor-not-allowed"
        title="For 1 Cr trade (10 Lakh → 20 Lakh → … → 100 Lakh trades)"
        aria-label="For 1 Cr trade"
        aria-haspopup="dialog"
        aria-expanded={openPopover === 'stepped'}
        onMouseEnter={() => showHoverTooltip('stepped')}
        onMouseLeave={() => setHoveredButton((cur) => (cur === 'stepped' ? null : cur))}
        onFocus={() => showHoverTooltip('stepped')}
        onBlur={() => setHoveredButton((cur) => (cur === 'stepped' ? null : cur))}
        onClick={handleSteppedButtonClick}
      >
        {isSteppedActive ? (
          <span
            className={`rtx-one-cr-dot ${isSteppedRunning ? 'rtx-one-cr-dot--running' : 'rtx-one-cr-dot--paused'}`}
            aria-hidden="true"
          />
        ) : (
          <Zap size={13} strokeWidth={2} aria-hidden="true" />
        )}
        <span className="rtx-toolbar-action__label">{steppedButtonLabel}</span>
      </button>

      {/* Button 2: Counting 1, 2, 3, 4 ... 1 Cr Trades */}
      <button
        ref={countBtnRef}
        type="button"
        disabled={isReadOnly}
        data-testid="one-cr-count-button"
        data-status={countSnap.status}
        className="rtx-toolbar-action rtx-one-cr-btn rtx-one-cr-btn--count text-[13px] font-normal font-segoe disabled:opacity-45 disabled:cursor-not-allowed"
        title="For 1 Cr counting trade (1, 2, 3, 4... 1 Cr trades)"
        aria-label="For 1 Cr counting trade"
        aria-haspopup="dialog"
        aria-expanded={openPopover === 'count'}
        onMouseEnter={() => showHoverTooltip('count')}
        onMouseLeave={() => setHoveredButton((cur) => (cur === 'count' ? null : cur))}
        onFocus={() => showHoverTooltip('count')}
        onBlur={() => setHoveredButton((cur) => (cur === 'count' ? null : cur))}
        onClick={handleCountButtonClick}
      >
        {isCountActive ? (
          <span
            className={`rtx-one-cr-dot ${isCountRunning ? 'rtx-one-cr-dot--running' : 'rtx-one-cr-dot--paused'}`}
            aria-hidden="true"
          />
        ) : (
          <Hash size={13} strokeWidth={2} aria-hidden="true" />
        )}
        <span className="rtx-toolbar-action__label">{countButtonLabel}</span>
      </button>

      {/* Hover Tooltips */}
      {hoveredButton === 'stepped' && openPopover !== 'stepped' && typeof document !== 'undefined' && ReactDOM.createPortal(
        <div
          role="tooltip"
          data-testid="one-cr-stepped-tooltip"
          className="rtx-one-cr-tooltip"
          style={tooltipPosition}
        >
          <div className="rtx-one-cr-tooltip__title">For 1 Cr trade</div>
          <div className="rtx-one-cr-tooltip__meta">
            {isSteppedActive
              ? `${steppedSnap.completedLakhs} Lakh / 100 Lakh trades — click to manage`
              : `Click to open • 10 Lakh → 20 Lakh → … → 100 Lakh trades (1 Cr)`}
          </div>
        </div>,
        document.body,
      )}

      {hoveredButton === 'count' && openPopover !== 'count' && typeof document !== 'undefined' && ReactDOM.createPortal(
        <div
          role="tooltip"
          data-testid="one-cr-count-tooltip"
          className="rtx-one-cr-tooltip"
          style={tooltipPosition}
        >
          <div className="rtx-one-cr-tooltip__title">For 1 Cr counting trade</div>
          <div className="rtx-one-cr-tooltip__meta">
            {isCountActive
              ? `${formatInt(countSnap.placed)} / ${formatInt(countSnap.targetCount)} trades — click to manage`
              : `Click to choose target (1L–100L) & count 1, 2, 3, 4… trades`}
          </div>
        </div>,
        document.body,
      )}

      {/* Popover 1: 10 Lakh -> 20 Lakh -> 30 Lakh -> ... -> 100 Lakh Trades (1 Cr) */}
      {openPopover === 'stepped' && typeof document !== 'undefined' && ReactDOM.createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="1 Cr Trades (10 Lakh to 100 Lakh)"
          data-testid="one-cr-stepped-popover"
          className="rtx-menu-surface rtx-one-cr-popover"
          style={popoverPosition}
        >
          <div className="rtx-one-cr-popover__header">
            <div className="rtx-one-cr-popover__title-group">
              <Zap size={14} strokeWidth={2} aria-hidden="true" />
              <span className="rtx-one-cr-popover__title">1 Cr Trades (10L → 100L)</span>
            </div>
            <button
              type="button"
              className="rtx-one-cr-popover__close"
              aria-label="Hide 1 Cr Trade panel"
              title="Hide panel (continues in background)"
              onClick={() => setOpenPopover(null)}
            >
              <X size={14} />
            </button>
          </div>

          <div className="rtx-one-cr-hero">
            <span className="rtx-one-cr-hero__value" data-testid="one-cr-stepped-lakh-value">
              {steppedSnap.completedLakhs === 100
                ? '100 Lakh (1 Cr)'
                : `${steppedSnap.completedLakhs} Lakh`}
            </span>
            <span className="rtx-one-cr-hero__sub">
              {steppedSnap.activeTargetLakh
                ? `Next: ${steppedSnap.activeTargetLakh} Lakh trades`
                : `${steppedSnap.symbol || normalizedSymbol} • 10L trades/step`}
            </span>
          </div>

          <div className="rtx-one-cr-progress-track" aria-hidden="true">
            <div className="rtx-one-cr-progress-fill" style={{ width: `${steppedProgressPct}%` }} />
          </div>

          <div className="rtx-one-cr-milestones" data-testid="one-cr-milestones">
            {steppedSnap.milestones.map((milestone) => (
              <div
                key={milestone.lakh}
                className="rtx-one-cr-milestone"
                data-state={milestone.state}
                data-lakh={milestone.lakh}
                title={`${milestone.label} (${formatInt(milestone.requiredTrades)} trades)`}
              >
                <span>{milestone.label}</span>
              </div>
            ))}
          </div>

          <div className="rtx-one-cr-stats">
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">Current 10L Batch</div>
              <div className="rtx-one-cr-stat__value" data-testid="one-cr-stepped-batch">
                {formatInt(steppedSnap.currentBatchPlaced)} / {formatInt(steppedSnap.milestoneStepCount)}
              </div>
            </div>
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">Failed</div>
              <div className={`rtx-one-cr-stat__value ${steppedSnap.failed > 0 ? 'rtx-one-cr-stat__value--danger' : ''}`}>
                {formatInt(steppedSnap.failed)}
              </div>
            </div>
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">Speed</div>
              <div className="rtx-one-cr-stat__value">
                {steppedSnap.ordersPerSec > 0 ? `${Math.round(steppedSnap.ordersPerSec).toLocaleString('en-US')} /s` : '—'}
              </div>
            </div>
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">ETA / Elapsed</div>
              <div className="rtx-one-cr-stat__value">
                {isSteppedRunning
                  ? formatDuration(steppedSnap.etaSeconds)
                  : formatDuration(steppedSnap.elapsedMs > 0 ? steppedSnap.elapsedMs / 1000 : null)}
              </div>
            </div>
          </div>

          {steppedSnap.status === 'completed' && (
            <div className="rtx-one-cr-success" role="status" data-testid="one-cr-stepped-complete">
              Completed 100 Lakh (1 Cr) trades on {steppedSnap.symbol}.
            </div>
          )}

          {(notice || steppedSnap.pauseReason || steppedSnap.lastError) && (
            <div className="rtx-one-cr-alert" role="alert" data-testid="one-cr-stepped-error">
              {notice || steppedSnap.pauseReason || steppedSnap.lastError}
            </div>
          )}

          <div className="rtx-one-cr-actions">
            {isSteppedRunning && (
              <button
                type="button"
                className="rtx-one-cr-action-btn"
                onClick={() => activeSteppedRunner.pause()}
              >
                <Pause size={13} />
                <span>Pause</span>
              </button>
            )}
            {isSteppedPaused && (
              <button
                type="button"
                className="rtx-one-cr-action-btn rtx-one-cr-action-btn--buy"
                onClick={() => activeSteppedRunner.resume()}
              >
                <Play size={13} />
                <span>Resume</span>
              </button>
            )}
            {isSteppedActive ? (
              <button
                type="button"
                className="rtx-one-cr-action-btn rtx-one-cr-action-btn--danger"
                onClick={() => activeSteppedRunner.stop()}
              >
                <Square size={12} />
                <span>Stop</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="one-cr-stepped-start-button"
                  className="rtx-one-cr-action-btn rtx-one-cr-action-btn--buy"
                  disabled={isReadOnly}
                  onClick={startSteppedOneCr}
                >
                  <Play size={13} />
                  <span>{steppedSnap.attempted > 0 ? 'Restart 1 Cr' : 'Start 1 Cr (10L–100L)'}</span>
                </button>
                {steppedSnap.attempted > 0 && (
                  <button
                    type="button"
                    className="rtx-one-cr-action-btn"
                    onClick={() => {
                      setNotice(null);
                      activeSteppedRunner.reset();
                    }}
                  >
                    <RotateCcw size={13} />
                    <span>Reset</span>
                  </button>
                )}
              </>
            )}
          </div>

          {renderSharedSettings('stepped', isSteppedActive)}
        </div>,
        document.body,
      )}

      {/* Popover 2: Counting 1, 2, 3, 4 ... 1 Cr Trades */}
      {openPopover === 'count' && typeof document !== 'undefined' && ReactDOM.createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="1 Cr Counting Trade Runner"
          data-testid="one-cr-count-popover"
          className="rtx-menu-surface rtx-one-cr-popover"
          style={popoverPosition}
        >
          <div className="rtx-one-cr-popover__header">
            <div className="rtx-one-cr-popover__title-group">
              <Hash size={14} strokeWidth={2} aria-hidden="true" />
              <span className="rtx-one-cr-popover__title">Counting Trade (1 → 1 Cr)</span>
            </div>
            <button
              type="button"
              className="rtx-one-cr-popover__close"
              aria-label="Hide 1 Cr Counting panel"
              title="Hide panel (counting continues in background)"
              onClick={() => setOpenPopover(null)}
            >
              <X size={14} />
            </button>
          </div>

          <div className="rtx-one-cr-hero">
            <span className="rtx-one-cr-hero__value" data-testid="one-cr-count-live-value">
              {formatInt(countSnap.placed)}
            </span>
            <span className="rtx-one-cr-hero__sub" data-testid="one-cr-count-target-value">
              / {formatInt(displayedCountTarget)} ({countProgressPct.toFixed(2)}%)
            </span>
          </div>

          <div className="rtx-one-cr-progress-track" aria-hidden="true">
            <div className="rtx-one-cr-progress-fill" style={{ width: `${countProgressPct}%` }} />
          </div>

          <div className="rtx-one-cr-presets-section">
            <div className="rtx-one-cr-presets-label">Target Trades (1 Lakh – 100 Lakh / 1 Cr)</div>
            <div className="rtx-one-cr-presets" data-testid="one-cr-count-presets">
              {ONE_CR_COUNT_TARGET_PRESETS.map((preset) => {
                const isSelected = selectedCountTarget === preset.trades;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isCountActive}
                    data-testid={`one-cr-count-preset-${preset.id}`}
                    data-selected={isSelected ? 'true' : 'false'}
                    aria-pressed={isSelected}
                    className="rtx-one-cr-preset-btn"
                    title={`${preset.label} (${formatInt(preset.trades)} trades)`}
                    onClick={() => {
                      setSelectedCountTarget(preset.trades);
                      if (!isCountActive && countSnap.attempted > 0) {
                        setNotice(null);
                        activeCountingRunner.reset();
                      }
                    }}
                  >
                    {preset.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rtx-one-cr-stats">
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">Status / Transport</div>
              <div className="rtx-one-cr-stat__value">
                {countSnap.status} • {countSnap.transport === 'binary-tcp' ? 'Binary TCP' : 'REST'}
              </div>
            </div>
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">Failed</div>
              <div
                className={`rtx-one-cr-stat__value ${countSnap.failed > 0 ? 'rtx-one-cr-stat__value--danger' : ''}`}
                data-testid="one-cr-count-failed"
              >
                {formatInt(countSnap.failed)}
              </div>
            </div>
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">Speed</div>
              <div className="rtx-one-cr-stat__value">
                {countSnap.ordersPerSec > 0 ? `${Math.round(countSnap.ordersPerSec).toLocaleString('en-US')} /s` : '—'}
              </div>
            </div>
            <div className="rtx-one-cr-stat">
              <div className="rtx-one-cr-stat__label">ETA / Elapsed</div>
              <div className="rtx-one-cr-stat__value">
                {isCountRunning
                  ? formatDuration(countSnap.etaSeconds)
                  : formatDuration(countSnap.elapsedMs > 0 ? countSnap.elapsedMs / 1000 : null)}
              </div>
            </div>
          </div>

          {(notice || countSnap.pauseReason || countSnap.lastError) && (
            <div className="rtx-one-cr-alert" role="alert">
              {notice || countSnap.pauseReason || countSnap.lastError}
            </div>
          )}

          <div className="rtx-one-cr-actions">
            {isCountRunning && (
              <button
                type="button"
                className="rtx-one-cr-action-btn"
                onClick={() => activeCountingRunner.pause()}
              >
                <Pause size={13} />
                <span>Pause</span>
              </button>
            )}
            {isCountPaused && (
              <button
                type="button"
                className="rtx-one-cr-action-btn rtx-one-cr-action-btn--buy"
                onClick={() => activeCountingRunner.resume()}
              >
                <Play size={13} />
                <span>Resume</span>
              </button>
            )}
            {isCountActive ? (
              <button
                type="button"
                className="rtx-one-cr-action-btn rtx-one-cr-action-btn--danger"
                onClick={() => activeCountingRunner.stop()}
              >
                <Square size={12} />
                <span>Stop</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="one-cr-count-start-button"
                  className="rtx-one-cr-action-btn rtx-one-cr-action-btn--buy"
                  disabled={isReadOnly}
                  onClick={startCountingOneCr}
                >
                  <Play size={13} />
                  <span>
                    {countSnap.attempted > 0
                      ? `Restart ${selectedCountLabel}`
                      : `Start ${selectedCountLabel}`}
                  </span>
                </button>
                {countSnap.attempted > 0 && (
                  <button
                    type="button"
                    className="rtx-one-cr-action-btn"
                    onClick={() => {
                      setNotice(null);
                      activeCountingRunner.reset();
                    }}
                  >
                    <RotateCcw size={13} />
                    <span>Reset</span>
                  </button>
                )}
              </>
            )}
          </div>

          {renderSharedSettings('count', isCountActive)}
        </div>,
        document.body,
      )}
    </>
  );
};

export default OneCrTradeControls;
