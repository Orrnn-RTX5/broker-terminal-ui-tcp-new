import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Minus,
  Pencil,
  PlayCircle,
  Plus,
  RotateCcw,
  Settings,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import {
  formatTradeVolume,
  isTradeVolumeDraftSyntax,
  isTradeVolumeValid,
  normalizeTradeVolume,
  parseTradeVolumeDraft,
  resolveTradeVolumeConstraints,
} from '../../../utils/tradeVolume';
import { REPLAY_ALLOW_TRADING_WHILE_PAUSED } from '../flags';
import type {
  ReplayBrokerOverrides,
  SimulatedClosedTrade,
  SimulatedPendingOrder,
  SimulatedPendingOrderType,
  SimulatedPosition,
  SimulatedSide,
} from '../types';
import { useReplayStore } from '../useReplayStore';

type ReplayInnerTab = 'positions' | 'pending' | 'closed';
type OrderEntryType = 'MARKET' | SimulatedPendingOrderType;

interface EditingPositionLevel {
  positionId: string;
  field: 'sl' | 'tp';
  draft: string;
}

interface EditingPendingOrder {
  orderId: string;
  priceDraft: string;
  slDraft: string;
  tpDraft: string;
}

const PAUSED_TRADING_TOOLTIP = 'Simulated trading is only available while replay is playing';

const PENDING_TYPE_LABELS: Record<SimulatedPendingOrderType, string> = {
  BUY_LIMIT: 'Buy Limit',
  SELL_LIMIT: 'Sell Limit',
  BUY_STOP: 'Buy Stop',
  SELL_STOP: 'Sell Stop',
};

const CLOSE_REASON_LABELS: Record<SimulatedClosedTrade['closeReason'], string> = {
  manual: 'Manual',
  sl: 'SL',
  tp: 'TP',
  session_end: 'Session End',
};

const extractActionError = (result: unknown): string | null => {
  if (!result || typeof result !== 'object') return null;
  const record = result as { ok?: unknown; error?: unknown; message?: unknown };
  if (record.ok === false) {
    if (typeof record.error === 'string' && record.error.trim()) return record.error;
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
    return 'Simulated trading action rejected';
  }
  if (typeof record.error === 'string' && record.error.trim()) return record.error;
  return null;
};

const formatPrice = (price: number | null | undefined, digits: number): string => {
  if (price === null || price === undefined || !Number.isFinite(price) || price <= 0) return '—';
  const safeDigits = Math.max(0, Math.min(8, Math.trunc(digits)));
  return price.toFixed(safeDigits);
};

const formatVolumeDisplay = (volume: number): string => {
  if (!Number.isFinite(volume)) return '0';
  return Number(volume.toFixed(4)).toString();
};

const parseOptionalPositiveNumber = (draft: string): { valid: boolean; value: number | null } => {
  const trimmed = draft.trim().replace(',', '.');
  if (!trimmed) return { valid: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return { valid: false, value: null };
  return { valid: true, value: parsed };
};

const parseOptionalNonNegativeNumber = (draft: string): { valid: boolean; value: number | null } => {
  const trimmed = draft.trim().replace(',', '.');
  if (!trimmed) return { valid: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return { valid: false, value: null };
  return { valid: true, value: parsed };
};

const formatSignedMoney = (amount: number, currency: string, digits: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = formatAccountAmount(Math.abs(safe), digits);
  const sign = safe > 0 ? '+' : safe < 0 ? '-' : '';
  return `${sign}${formatted} ${currency}`;
};

const formatMoney = (amount: number, currency: string, digits: number): string => {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${formatAccountAmount(safe, digits)} ${currency}`;
};

interface ReplaySettingsDrawerProps {
  simOverrides: ReplayBrokerOverrides;
  currency: string;
  currencyDigits: number;
  inheritedLeverage: number;
  inheritedSpread: number;
  inheritedCommission: number;
  inheritedContractSize: number;
  onApply: (overrides: ReplayBrokerOverrides, andReset: boolean) => string | null;
  onClose: () => void;
}

const ReplaySettingsDrawer: React.FC<ReplaySettingsDrawerProps> = ({
  simOverrides,
  currency,
  currencyDigits,
  inheritedLeverage,
  inheritedSpread,
  inheritedCommission,
  inheritedContractSize,
  onApply,
  onClose,
}) => {
  const tr = useUiTranslation();

  const [balanceDraft, setBalanceDraft] = useState<string>(String(simOverrides.initialBalance));
  const [leverageDraft, setLeverageDraft] = useState<string>(
    simOverrides.leverageOverride !== null ? String(simOverrides.leverageOverride) : '',
  );
  const [spreadDraft, setSpreadDraft] = useState<string>(
    simOverrides.spreadPointsOverride !== null ? String(simOverrides.spreadPointsOverride) : '',
  );
  const [commissionDraft, setCommissionDraft] = useState<string>(
    simOverrides.commissionPerLotOverride !== null ? String(simOverrides.commissionPerLotOverride) : '',
  );
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const inputStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-secondary)',
  };

  const handleSubmit = (andReset: boolean) => {
    const balanceParsed = parseOptionalPositiveNumber(balanceDraft);
    if (!balanceParsed.valid || balanceParsed.value === null) {
      setSettingsError(tr('Starting virtual balance must be a positive number'));
      return;
    }
    const leverageParsed = parseOptionalPositiveNumber(leverageDraft);
    if (!leverageParsed.valid) {
      setSettingsError(tr('Leverage override must be a positive number (or blank to inherit)'));
      return;
    }
    const spreadParsed = parseOptionalNonNegativeNumber(spreadDraft);
    if (!spreadParsed.valid) {
      setSettingsError(tr('Spread override must be 0 or greater (or blank to inherit)'));
      return;
    }
    const commissionParsed = parseOptionalNonNegativeNumber(commissionDraft);
    if (!commissionParsed.valid) {
      setSettingsError(tr('Commission override must be 0 or greater (or blank to inherit)'));
      return;
    }

    setSettingsError(null);
    const err = onApply(
      {
        initialBalance: balanceParsed.value,
        leverageOverride: leverageParsed.value,
        spreadPointsOverride: spreadParsed.value,
        commissionPerLotOverride: commissionParsed.value,
      },
      andReset,
    );
    if (err) {
      setSettingsError(tr(err));
    }
  };

  return (
    <div
      data-testid="replay-settings-panel"
      className="px-3 py-2.5 shrink-0 flex flex-col gap-2"
      style={{
        backgroundColor: 'var(--ctx-bg, var(--bg-elevated))',
        borderBottom: '1px solid var(--ctx-border, var(--border-secondary))',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-primary)' }}>
          {tr('Simulated Broker Settings')}
        </span>
        <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
          {tr('Contract size ({{size}}) is always inherited from symbol specification.', {
            size: formatAccountAmount(inheritedContractSize, 0),
          })}
        </span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        {/* Starting Virtual Balance */}
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {tr('Starting Virtual Balance')} ({currency})
          </span>
          <input
            data-testid="replay-setting-balance"
            type="text"
            inputMode="decimal"
            value={balanceDraft}
            onChange={(event) => setBalanceDraft(event.currentTarget.value)}
            placeholder="10000"
            className="h-7 px-2 rounded text-xs font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional Leverage Override */}
        <label className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              {tr('Leverage Override')}
            </span>
            <span className="text-[10px] font-mono" style={{ color: 'var(--text-tertiary)' }}>
              {leverageDraft.trim()
                ? `1:${leverageDraft.trim()}`
                : tr('Inherited (1:{{leverage}})', { leverage: inheritedLeverage })}
            </span>
          </div>
          <input
            data-testid="replay-setting-leverage"
            type="text"
            inputMode="numeric"
            value={leverageDraft}
            onChange={(event) => setLeverageDraft(event.currentTarget.value)}
            placeholder={tr('Inherited (1:{{leverage}})', { leverage: inheritedLeverage })}
            className="h-7 px-2 rounded text-xs font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional Spread Override */}
        <label className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              {tr('Spread Override (pts)')}
            </span>
            <span className="text-[10px] font-mono" style={{ color: 'var(--text-tertiary)' }}>
              {spreadDraft.trim()
                ? `${spreadDraft.trim()} ${tr('pts')}`
                : tr('Inherited ({{spread}} pts)', { spread: Math.round(inheritedSpread) })}
            </span>
          </div>
          <input
            data-testid="replay-setting-spread"
            type="text"
            inputMode="decimal"
            value={spreadDraft}
            onChange={(event) => setSpreadDraft(event.currentTarget.value)}
            placeholder={tr('Inherited ({{spread}} pts)', { spread: Math.round(inheritedSpread) })}
            className="h-7 px-2 rounded text-xs font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional Commission Override */}
        <label className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              {tr('Commission Override (/lot)')}
            </span>
            <span className="text-[10px] font-mono" style={{ color: 'var(--text-tertiary)' }}>
              {commissionDraft.trim()
                ? `${commissionDraft.trim()} ${currency}`
                : tr('Inherited ({{comm}})', {
                  comm: formatMoney(inheritedCommission, currency, currencyDigits),
                })}
            </span>
          </div>
          <input
            data-testid="replay-setting-commission"
            type="text"
            inputMode="decimal"
            value={commissionDraft}
            onChange={(event) => setCommissionDraft(event.currentTarget.value)}
            placeholder={tr('Inherited ({{comm}})', {
              comm: formatMoney(inheritedCommission, currency, currencyDigits),
            })}
            className="h-7 px-2 rounded text-xs font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="text-[11px]" style={{ color: 'var(--color-loss)' }}>
          {settingsError ?? ''}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-primary)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-secondary)',
            }}
          >
            {tr('Cancel')}
          </button>
          <button
            type="button"
            data-testid="replay-settings-apply-btn"
            onClick={() => handleSubmit(false)}
            className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--drawing-tool-accent)',
              color: '#ffffff',
              border: '1px solid transparent',
            }}
          >
            {tr('Apply')}
          </button>
          <button
            type="button"
            data-testid="replay-settings-apply-reset-btn"
            onClick={() => handleSubmit(true)}
            className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.2))',
              color: 'var(--color-warning, #c9963a)',
              border: '1px solid var(--color-warning, #c9963a)',
            }}
          >
            {tr('Apply & Reset')}
          </button>
        </div>
      </div>
    </div>
  );
};

export const ReplayTradingTab: React.FC = () => {
  const tr = useUiTranslation();

  const activePanelId = useReplayStore((s) => s.activePanelId);
  const symbol = useReplayStore((s) => s.symbol);
  const timeframe = useReplayStore((s) => s.timeframe);
  const status = useReplayStore((s) => s.status);
  const settingsOpen = useReplayStore((s) => s.settingsOpen);
  const simQuote = useReplayStore((s) => s.simQuote);
  const simSymbolSnapshot = useReplayStore((s) => s.simSymbolSnapshot);
  const simOverrides = useReplayStore((s) => s.simOverrides);
  const simMetrics = useReplayStore((s) => s.simMetrics);
  const simPositions = useReplayStore((s) => s.simPositions);
  const simPendingOrders = useReplayStore((s) => s.simPendingOrders);
  const simClosedTrades = useReplayStore((s) => s.simClosedTrades);

  const simPlaceMarketOrder = useReplayStore((s) => s.simPlaceMarketOrder);
  const simPlacePendingOrder = useReplayStore((s) => s.simPlacePendingOrder);
  const simModifyPosition = useReplayStore((s) => s.simModifyPosition);
  const simClosePosition = useReplayStore((s) => s.simClosePosition);
  const simCloseAllPositions = useReplayStore((s) => s.simCloseAllPositions);
  const simModifyPendingOrder = useReplayStore((s) => s.simModifyPendingOrder);
  const simCancelPendingOrder = useReplayStore((s) => s.simCancelPendingOrder);
  const simUpdateOverrides = useReplayStore((s) => s.simUpdateOverrides);
  const simResetAccount = useReplayStore((s) => s.simResetAccount);
  const setSettingsOpen = useReplayStore((s) => s.setSettingsOpen);

  const isReplayActive = Boolean(activePanelId) && status !== 'idle';
  const isPlaying = status === 'playing';
  const tradingAllowed = isPlaying || REPLAY_ALLOW_TRADING_WHILE_PAUSED;
  const pausedTooltip = tr(PAUSED_TRADING_TOOLTIP);

  const activeSymbol = simSymbolSnapshot?.symbol ?? symbol ?? '';
  const digits = simSymbolSnapshot?.digits ?? 5;
  const currency = simMetrics?.currency ?? simSymbolSnapshot?.accountCurrency ?? 'USD';
  const currencyDigits = useMemo(() => resolveAccountCurrencyDigits({ currency }), [currency]);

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

  // Inner tab state
  const [innerTab, setInnerTab] = useState<ReplayInnerTab>('positions');

  // Quick order entry state keyed by symbol/volume constraints so switching symbol resets drafts cleanly.
  const snapshotKey = `${simSymbolSnapshot?.symbol ?? symbol ?? ''}|${volumeConstraints.min}|${volumeConstraints.step}|${volumeConstraints.max ?? ''}`;
  const [orderType, setOrderType] = useState<OrderEntryType>('MARKET');
  const [entryDrafts, setEntryDrafts] = useState<{
    key: string;
    volume: string;
    entryPrice: string;
    sl: string;
    tp: string;
  }>({
    key: snapshotKey,
    volume: defaultVolumeText,
    entryPrice: '',
    sl: '',
    tp: '',
  });
  const [orderFeedback, setOrderFeedback] = useState<{ kind: 'error' | 'info'; message: string } | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isSameSnapshot = entryDrafts.key === snapshotKey;
  const volumeDraft = isSameSnapshot ? entryDrafts.volume : defaultVolumeText;
  const entryPriceDraft = isSameSnapshot ? entryDrafts.entryPrice : '';
  const slDraft = isSameSnapshot ? entryDrafts.sl : '';
  const tpDraft = isSameSnapshot ? entryDrafts.tp : '';

  const updateEntryDraft = useCallback(
    (patch: Partial<{ volume: string; entryPrice: string; sl: string; tp: string }>) => {
      setEntryDrafts((prev) => {
        const base = prev.key === snapshotKey
          ? prev
          : { key: snapshotKey, volume: defaultVolumeText, entryPrice: '', sl: '', tp: '' };
        return { ...base, ...patch };
      });
    },
    [defaultVolumeText, snapshotKey],
  );

  const setVolumeDraft = useCallback((volume: string) => updateEntryDraft({ volume }), [updateEntryDraft]);
  const setEntryPriceDraft = useCallback((entryPrice: string) => updateEntryDraft({ entryPrice }), [updateEntryDraft]);
  const setSlDraft = useCallback((sl: string) => updateEntryDraft({ sl }), [updateEntryDraft]);
  const setTpDraft = useCallback((tp: string) => updateEntryDraft({ tp }), [updateEntryDraft]);

  // Inline row editing state
  const [editingLevel, setEditingLevel] = useState<EditingPositionLevel | null>(null);
  const [editingOrder, setEditingOrder] = useState<EditingPendingOrder | null>(null);

  useEffect(() => () => {
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, []);

  const showFeedback = useCallback((kind: 'error' | 'info', message: string) => {
    setOrderFeedback({ kind, message });
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = setTimeout(() => {
      setOrderFeedback(null);
      feedbackTimerRef.current = null;
    }, 4500);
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
  }, [setVolumeDraft, volumeConstraints, volumeDraft]);

  const handleOrderTypeChange = useCallback((nextType: OrderEntryType) => {
    setOrderType(nextType);
    if (nextType !== 'MARKET' && simQuote) {
      const point = 10 ** -digits;
      const offset = Math.max(10, simQuote.spreadPoints || 10) * point;
      const suggested = nextType === 'BUY_LIMIT'
        ? Math.max(point, simQuote.ask - offset)
        : nextType === 'SELL_LIMIT'
          ? simQuote.bid + offset
          : nextType === 'BUY_STOP'
            ? simQuote.ask + offset
            : Math.max(point, simQuote.bid - offset);
      setEntryPriceDraft(suggested.toFixed(digits));
    }
  }, [digits, setEntryPriceDraft, simQuote]);

  const handleMarketOrder = useCallback((side: SimulatedSide) => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    if (!volumeValid || parsedVolume === null) {
      showFeedback('error', tr('Invalid volume (min {{min}})', { min: defaultVolumeText }));
      return;
    }
    const slParsed = parseOptionalPositiveNumber(slDraft);
    if (!slParsed.valid) {
      showFeedback('error', tr('Stop Loss must be a positive price'));
      return;
    }
    const tpParsed = parseOptionalPositiveNumber(tpDraft);
    if (!tpParsed.valid) {
      showFeedback('error', tr('Take Profit must be a positive price'));
      return;
    }
    const result: unknown = simPlaceMarketOrder({
      side,
      volume: parsedVolume,
      sl: slParsed.value,
      tp: tpParsed.value,
    });
    const err = extractActionError(result);
    if (err) {
      showFeedback('error', tr(err));
    } else {
      setOrderFeedback(null);
    }
  }, [
    defaultVolumeText,
    parsedVolume,
    pausedTooltip,
    showFeedback,
    simPlaceMarketOrder,
    slDraft,
    tpDraft,
    tr,
    tradingAllowed,
    volumeValid,
  ]);

  const handlePlacePendingOrder = useCallback(() => {
    if (orderType === 'MARKET') return;
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    if (!volumeValid || parsedVolume === null) {
      showFeedback('error', tr('Invalid volume (min {{min}})', { min: defaultVolumeText }));
      return;
    }
    const priceParsed = parseOptionalPositiveNumber(entryPriceDraft);
    if (!priceParsed.valid || priceParsed.value === null) {
      showFeedback('error', tr('Entry price must be a positive number'));
      return;
    }
    const slParsed = parseOptionalPositiveNumber(slDraft);
    if (!slParsed.valid) {
      showFeedback('error', tr('Stop Loss must be a positive price'));
      return;
    }
    const tpParsed = parseOptionalPositiveNumber(tpDraft);
    if (!tpParsed.valid) {
      showFeedback('error', tr('Take Profit must be a positive price'));
      return;
    }

    const result: unknown = simPlacePendingOrder({
      type: orderType,
      volume: parsedVolume,
      price: priceParsed.value,
      sl: slParsed.value,
      tp: tpParsed.value,
    });
    const err = extractActionError(result);
    if (err) {
      showFeedback('error', tr(err));
    } else {
      setOrderFeedback(null);
      setInnerTab('pending');
    }
  }, [
    defaultVolumeText,
    entryPriceDraft,
    orderType,
    parsedVolume,
    pausedTooltip,
    showFeedback,
    simPlacePendingOrder,
    slDraft,
    tpDraft,
    tr,
    tradingAllowed,
    volumeValid,
  ]);

  const handleApplySettings = useCallback((
    nextOverrides: ReplayBrokerOverrides,
    andReset: boolean,
  ): string | null => {
    const result: unknown = andReset
      ? simResetAccount(nextOverrides)
      : simUpdateOverrides(nextOverrides);
    const err = extractActionError(result);
    if (err) return err;
    setSettingsOpen(false);
    return null;
  }, [setSettingsOpen, simResetAccount, simUpdateOverrides]);

  const handleStartEditLevel = (pos: SimulatedPosition, field: 'sl' | 'tp') => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    const current = field === 'sl' ? pos.sl : pos.tp;
    setEditingLevel({
      positionId: pos.id,
      field,
      draft: current !== null && current > 0 ? current.toFixed(pos.digits) : '',
    });
  };

  const handleCommitLevel = (pos: SimulatedPosition) => {
    if (!editingLevel || editingLevel.positionId !== pos.id) return;
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      setEditingLevel(null);
      return;
    }
    const parsed = parseOptionalPositiveNumber(editingLevel.draft);
    if (!parsed.valid) {
      showFeedback('error', tr('SL/TP must be a positive price or blank to clear'));
      return;
    }
    const result: unknown = simModifyPosition({
      positionId: pos.id,
      sl: editingLevel.field === 'sl' ? parsed.value : pos.sl,
      tp: editingLevel.field === 'tp' ? parsed.value : pos.tp,
    });
    const err = extractActionError(result);
    if (err) {
      showFeedback('error', tr(err));
    } else {
      setEditingLevel(null);
    }
  };

  const handleClearPositionLevel = (pos: SimulatedPosition, field: 'sl' | 'tp') => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    const result: unknown = simModifyPosition({
      positionId: pos.id,
      sl: field === 'sl' ? null : pos.sl,
      tp: field === 'tp' ? null : pos.tp,
    });
    const err = extractActionError(result);
    if (err) {
      showFeedback('error', tr(err));
    }
    if (editingLevel?.positionId === pos.id && editingLevel.field === field) {
      setEditingLevel(null);
    }
  };

  const handleStartEditPendingOrder = (order: SimulatedPendingOrder) => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    setEditingOrder({
      orderId: order.id,
      priceDraft: order.price.toFixed(order.digits),
      slDraft: order.sl !== null && order.sl > 0 ? order.sl.toFixed(order.digits) : '',
      tpDraft: order.tp !== null && order.tp > 0 ? order.tp.toFixed(order.digits) : '',
    });
  };

  const handleCommitPendingOrder = (order: SimulatedPendingOrder) => {
    if (!editingOrder || editingOrder.orderId !== order.id) return;
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      setEditingOrder(null);
      return;
    }
    const priceParsed = parseOptionalPositiveNumber(editingOrder.priceDraft);
    if (!priceParsed.valid || priceParsed.value === null) {
      showFeedback('error', tr('Entry price must be a positive number'));
      return;
    }
    const slParsed = parseOptionalPositiveNumber(editingOrder.slDraft);
    if (!slParsed.valid) {
      showFeedback('error', tr('Stop Loss must be a positive price or blank'));
      return;
    }
    const tpParsed = parseOptionalPositiveNumber(editingOrder.tpDraft);
    if (!tpParsed.valid) {
      showFeedback('error', tr('Take Profit must be a positive price or blank'));
      return;
    }
    const result: unknown = simModifyPendingOrder({
      orderId: order.id,
      price: priceParsed.value,
      sl: slParsed.value,
      tp: tpParsed.value,
    });
    const err = extractActionError(result);
    if (err) {
      showFeedback('error', tr(err));
    } else {
      setEditingOrder(null);
    }
  };

  const handleClosePosition = (positionId: string) => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    const result: unknown = simClosePosition(positionId);
    const err = extractActionError(result);
    if (err) showFeedback('error', tr(err));
  };

  const handleCloseAll = () => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    const result: unknown = simCloseAllPositions();
    const err = extractActionError(result);
    if (err) showFeedback('error', tr(err));
  };

  const handleCancelOrder = (orderId: string) => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    const result: unknown = simCancelPendingOrder(orderId);
    const err = extractActionError(result);
    if (err) showFeedback('error', tr(err));
  };

  const handleResetAccount = () => {
    const result: unknown = simResetAccount();
    const err = extractActionError(result);
    if (err) {
      showFeedback('error', tr(err));
    } else {
      setEditingLevel(null);
      setEditingOrder(null);
      showFeedback('info', tr('Simulated replay account reset'));
    }
  };

  // Empty state when Bar Replay is not active
  if (!isReplayActive) {
    return (
      <div
        data-testid="bar-replay-trading-tab"
        className="h-full w-full flex flex-col items-center justify-center gap-2.5 p-6 text-center select-none"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          color: 'var(--text-secondary)',
          fontFamily: 'var(--font-sans)',
        }}
      >
        <div
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-bold uppercase tracking-wider"
          style={{
            backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.18))',
            color: 'var(--color-warning, #c9963a)',
            border: '1px solid var(--color-warning, #c9963a)',
          }}
        >
          <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
          {tr('SIMULATED REPLAY TRADING — Virtual Funds Only')}
        </div>
        <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
          <PlayCircle className="w-4 h-4" style={{ color: 'var(--drawing-tool-accent)' }} aria-hidden="true" />
          <span>{tr('Bar Replay is not active')}</span>
        </div>
        <p className="text-xs max-w-md" style={{ color: 'var(--text-tertiary)' }}>
          {tr('Start Bar Replay from the chart toolbar to practice trading historical bars with virtual funds. Simulated orders never touch your live broker account.')}
        </p>
      </div>
    );
  }

  const hasQuote = Boolean(
    simQuote
    && Number.isFinite(simQuote.bid)
    && Number.isFinite(simQuote.ask)
    && simQuote.bid > 0
    && simQuote.ask > 0,
  );
  const marketDisabledReason = !tradingAllowed
    ? pausedTooltip
    : !hasQuote
      ? tr('Waiting for simulated replay quote')
      : !volumeValid
        ? tr('Invalid volume (min {{min}})', { min: defaultVolumeText })
        : null;
  const pendingDisabledReason = !tradingAllowed
    ? pausedTooltip
    : !volumeValid
      ? tr('Invalid volume (min {{min}})', { min: defaultVolumeText })
      : null;

  const inheritedLeverage = simSymbolSnapshot?.leverage ?? 100;
  const inheritedSpread = simSymbolSnapshot?.spreadPoints ?? 10;
  const inheritedCommission = simSymbolSnapshot?.commissionPerLot ?? 0;
  const inheritedContractSize = simSymbolSnapshot?.contractSize ?? 100_000;

  const balanceVal = simMetrics?.balance ?? simOverrides.initialBalance;
  const equityVal = simMetrics?.equity ?? balanceVal;
  const marginVal = simMetrics?.margin ?? 0;
  const freeMarginVal = simMetrics?.freeMargin ?? equityVal;
  const marginLevelVal = simMetrics?.marginLevel ?? null;
  const floatingPnLVal = simMetrics?.floatingPnL ?? 0;
  const maxDdVal = simMetrics?.maxDrawdown ?? 0;
  const maxDdPctVal = simMetrics?.maxDrawdownPercent ?? 0;

  const inputStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-secondary)',
  };

  return (
    <div
      data-testid="bar-replay-trading-tab"
      className="h-full w-full flex flex-col overflow-hidden select-none text-xs"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
    >
      {/* Top Status Banner */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 shrink-0"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span
            data-testid="replay-sim-banner"
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider"
            style={{
              backgroundColor: 'var(--color-warning-dim, rgba(201, 150, 58, 0.2))',
              color: 'var(--color-warning, #c9963a)',
              border: '1px solid var(--color-warning, #c9963a)',
            }}
          >
            <ShieldAlert className="w-3 h-3 shrink-0" aria-hidden="true" />
            {tr('SIMULATED REPLAY TRADING — Virtual Funds Only')}
          </span>

          {activeSymbol && (
            <span
              className="px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold"
              style={{
                backgroundColor: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-primary)',
              }}
            >
              {activeSymbol}{timeframe ? ` · ${timeframe}` : ''}
            </span>
          )}

          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide"
            style={{
              backgroundColor: isPlaying
                ? 'var(--color-profit-dimmer, rgba(69, 151, 255, 0.16))'
                : 'var(--bg-primary)',
              color: isPlaying ? 'var(--color-profit)' : 'var(--text-secondary)',
              border: `1px solid ${isPlaying ? 'var(--color-profit)' : 'var(--border-primary)'}`,
            }}
          >
            {isPlaying ? tr('Playing') : tr(status)}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="replay-settings-toggle-btn"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen(!settingsOpen)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors"
            style={{
              backgroundColor: settingsOpen
                ? 'color-mix(in srgb, var(--drawing-tool-accent) 18%, var(--bg-primary))'
                : 'var(--bg-primary)',
              color: settingsOpen ? 'var(--drawing-tool-accent)' : 'var(--text-primary)',
              border: `1px solid ${settingsOpen ? 'var(--drawing-tool-accent)' : 'var(--border-secondary)'}`,
            }}
          >
            <Settings className="w-3.5 h-3.5" aria-hidden="true" />
            {tr('Settings')}
          </button>

          <button
            type="button"
            data-testid="replay-reset-account-btn"
            onClick={handleResetAccount}
            title={tr('Reset simulated balance and clear simulated trades')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-85"
            style={{
              backgroundColor: 'var(--bg-primary)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-secondary)',
            }}
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            {tr('Reset Account')}
          </button>

          <button
            type="button"
            data-testid="replay-close-all-btn"
            disabled={!tradingAllowed || simPositions.length === 0}
            title={!tradingAllowed
              ? pausedTooltip
              : simPositions.length === 0
                ? tr('No open simulated positions')
                : tr('Close all open simulated positions')}
            onClick={handleCloseAll}
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold transition-opacity disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            style={{
              backgroundColor: tradingAllowed && simPositions.length > 0
                ? 'var(--color-loss)'
                : 'var(--bg-primary)',
              color: tradingAllowed && simPositions.length > 0 ? '#ffffff' : 'var(--text-tertiary)',
              border: `1px solid ${tradingAllowed && simPositions.length > 0 ? 'var(--color-loss)' : 'var(--border-primary)'}`,
            }}
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            {tr('Close All')}
          </button>
        </div>
      </div>

      {/* Collapsible Inline Replay Settings Panel */}
      {settingsOpen && (
        <ReplaySettingsDrawer
          key={`${simOverrides.initialBalance}|${simOverrides.leverageOverride ?? ''}|${simOverrides.spreadPointsOverride ?? ''}|${simOverrides.commissionPerLotOverride ?? ''}`}
          simOverrides={simOverrides}
          currency={currency}
          currencyDigits={currencyDigits}
          inheritedLeverage={inheritedLeverage}
          inheritedSpread={inheritedSpread}
          inheritedCommission={inheritedCommission}
          inheritedContractSize={inheritedContractSize}
          onApply={handleApplySettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* Quick Order Entry Strip */}
      <div
        data-testid="replay-order-entry-strip"
        className="flex flex-wrap items-center gap-2 px-3 py-1.5 shrink-0"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        {/* Order Type */}
        <label className="flex items-center gap-1">
          <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {tr('Type')}
          </span>
          <select
            data-testid="replay-order-type-select"
            value={orderType}
            onChange={(event) => handleOrderTypeChange(event.currentTarget.value as OrderEntryType)}
            className="h-7 px-1.5 rounded text-xs outline-none cursor-pointer"
            style={inputStyle}
          >
            <option value="MARKET">{tr('Market')}</option>
            <option value="BUY_LIMIT">{tr('Buy Limit')}</option>
            <option value="SELL_LIMIT">{tr('Sell Limit')}</option>
            <option value="BUY_STOP">{tr('Buy Stop')}</option>
            <option value="SELL_STOP">{tr('Sell Stop')}</option>
          </select>
        </label>

        {/* Volume Stepper */}
        <div className="flex items-center gap-1">
          <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {tr('Volume')}
          </span>
          <div
            className="flex items-center rounded overflow-hidden h-7"
            style={inputStyle}
          >
            <button
              type="button"
              aria-label={tr('Decrease volume')}
              disabled={effectiveVolume <= volumeConstraints.min}
              onClick={() => adjustVolume(-1)}
              className="w-6 h-full flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'transparent', color: 'var(--text-secondary)', border: 'none' }}
            >
              <Minus className="w-3 h-3" aria-hidden="true" />
            </button>
            <input
              data-testid="replay-entry-vol-input"
              aria-label={tr('Volume')}
              type="text"
              inputMode="decimal"
              value={volumeDraft}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                const next = event.currentTarget.value.replace(',', '.');
                if (isTradeVolumeDraftSyntax(next)) {
                  setVolumeDraft(next);
                }
              }}
              onBlur={commitVolumeDraft}
              className="w-14 h-full text-center font-mono text-xs font-semibold tabular-nums outline-none"
              style={{
                backgroundColor: 'transparent',
                color: volumeValid ? 'var(--text-primary)' : 'var(--color-loss)',
                border: 'none',
              }}
            />
            <button
              type="button"
              aria-label={tr('Increase volume')}
              disabled={volumeConstraints.max !== undefined && effectiveVolume >= volumeConstraints.max}
              onClick={() => adjustVolume(1)}
              className="w-6 h-full flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'transparent', color: 'var(--text-secondary)', border: 'none' }}
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Pending Price Input */}
        {orderType !== 'MARKET' && (
          <label className="flex items-center gap-1">
            <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              {tr('Price')}
            </span>
            <input
              data-testid="replay-entry-price-input"
              type="text"
              inputMode="decimal"
              value={entryPriceDraft}
              onChange={(event) => setEntryPriceDraft(event.currentTarget.value)}
              placeholder={hasQuote && simQuote ? simQuote.bid.toFixed(digits) : '0.00000'}
              className="h-7 w-24 px-2 rounded font-mono text-xs tabular-nums outline-none"
              style={inputStyle}
            />
          </label>
        )}

        {/* Optional SL */}
        <label className="flex items-center gap-1">
          <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {tr('SL')}
          </span>
          <input
            data-testid="replay-entry-sl-input"
            type="text"
            inputMode="decimal"
            value={slDraft}
            onChange={(event) => setSlDraft(event.currentTarget.value)}
            placeholder={tr('Optional')}
            className="h-7 w-22 px-2 rounded font-mono text-xs tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional TP */}
        <label className="flex items-center gap-1">
          <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            {tr('TP')}
          </span>
          <input
            data-testid="replay-entry-tp-input"
            type="text"
            inputMode="decimal"
            value={tpDraft}
            onChange={(event) => setTpDraft(event.currentTarget.value)}
            placeholder={tr('Optional')}
            className="h-7 w-22 px-2 rounded font-mono text-xs tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Submit Actions */}
        {orderType === 'MARKET' ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="replay-entry-sell-btn"
              disabled={marketDisabledReason !== null}
              title={marketDisabledReason ?? tr('Place simulated SELL market order')}
              onClick={() => handleMarketOrder('SELL')}
              className="h-7 px-3 rounded text-xs font-bold font-mono tabular-nums transition-opacity disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              style={{
                backgroundColor: marketDisabledReason === null
                  ? 'var(--color-loss)'
                  : 'var(--color-loss-dimmer, rgba(255, 77, 79, 0.14))',
                color: marketDisabledReason === null ? '#ffffff' : 'var(--text-tertiary)',
                border: '1px solid transparent',
              }}
            >
              [SIM] {tr('SELL')} {hasQuote && simQuote ? formatPrice(simQuote.bid, digits) : '—'}
            </button>
            <button
              type="button"
              data-testid="replay-entry-buy-btn"
              disabled={marketDisabledReason !== null}
              title={marketDisabledReason ?? tr('Place simulated BUY market order')}
              onClick={() => handleMarketOrder('BUY')}
              className="h-7 px-3 rounded text-xs font-bold font-mono tabular-nums transition-opacity disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              style={{
                backgroundColor: marketDisabledReason === null
                  ? 'var(--color-profit)'
                  : 'var(--color-profit-dimmer, rgba(69, 151, 255, 0.14))',
                color: marketDisabledReason === null ? '#ffffff' : 'var(--text-tertiary)',
                border: '1px solid transparent',
              }}
            >
              [SIM] {tr('BUY')} {hasQuote && simQuote ? formatPrice(simQuote.ask, digits) : '—'}
            </button>
          </div>
        ) : (
          <button
            type="button"
            data-testid="replay-entry-place-pending-btn"
            disabled={pendingDisabledReason !== null}
            title={pendingDisabledReason ?? tr('Place simulated pending order')}
            onClick={handlePlacePendingOrder}
            className="h-7 px-3 rounded text-xs font-bold transition-opacity disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            style={{
              backgroundColor: pendingDisabledReason === null
                ? 'var(--drawing-tool-accent)'
                : 'var(--bg-tertiary)',
              color: pendingDisabledReason === null ? '#ffffff' : 'var(--text-tertiary)',
              border: '1px solid transparent',
            }}
          >
            [SIM] {tr('Place Order')}
          </button>
        )}

        {/* Inline order error / info message */}
        {orderFeedback && (
          <span
            role="alert"
            data-testid="replay-order-feedback"
            className="ml-auto text-[11px] font-medium"
            style={{
              color: orderFeedback.kind === 'error' ? 'var(--color-loss)' : 'var(--color-profit)',
            }}
          >
            {orderFeedback.message}
          </span>
        )}
      </div>

      {/* Inner Tab Bar */}
      <div
        role="tablist"
        aria-label={tr('Simulated replay trade views')}
        className="flex items-center gap-1 px-3 shrink-0"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        {(
          [
            { id: 'positions', label: `${tr('Open Positions')} (${simPositions.length})` },
            { id: 'pending', label: `${tr('Pending Orders')} (${simPendingOrders.length})` },
            { id: 'closed', label: `${tr('Closed Trades')} (${simClosedTrades.length})` },
          ] as const
        ).map((tab) => {
          const active = innerTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`replay-subtab-${tab.id}`}
              onClick={() => setInnerTab(tab.id)}
              className="px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer transition-colors"
              style={{
                backgroundColor: 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                border: 'none',
                borderBottom: active
                  ? '2px solid var(--drawing-tool-accent)'
                  : '2px solid transparent',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Main Scrollable Table Area */}
      <div className="flex-1 min-h-0 overflow-auto">
        {innerTab === 'positions' && (
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr
                className="sticky top-0 z-10"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-primary)',
                }}
              >
                <th className="px-2.5 py-1.5 text-left font-medium">{tr('Ticket')}</th>
                <th className="px-2 py-1.5 text-left font-medium">{tr('Symbol')}</th>
                <th className="px-2 py-1.5 text-center font-medium">{tr('Side')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Volume')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Open Price')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Current Price')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('SL')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('TP')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Commission')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Floating P&L')}</th>
                <th className="px-2.5 py-1.5 text-right font-medium">{tr('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {simPositions.length === 0 ? (
                <tr>
                  <td
                    colSpan={11}
                    className="py-6 text-center text-xs"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {tr('No open simulated positions')}
                  </td>
                </tr>
              ) : (
                simPositions.map((pos) => {
                  const pnlColor = pos.unrealizedPnL >= 0 ? 'var(--color-profit)' : 'var(--color-loss)';
                  const sideColor = pos.side === 'BUY' ? 'var(--color-profit)' : 'var(--color-loss)';
                  const isEditingSl = editingLevel?.positionId === pos.id && editingLevel.field === 'sl';
                  const isEditingTp = editingLevel?.positionId === pos.id && editingLevel.field === 'tp';

                  return (
                    <tr
                      key={pos.id}
                      data-testid={`replay-pos-row-${pos.id}`}
                      style={{ borderBottom: '1px solid var(--border-primary)' }}
                    >
                      <td className="px-2.5 py-1 font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {pos.id}
                      </td>
                      <td className="px-2 py-1 font-semibold">{pos.symbol}</td>
                      <td className="px-2 py-1 text-center font-bold" style={{ color: sideColor }}>
                        {tr(pos.side)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {formatVolumeDisplay(pos.volume)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {formatPrice(pos.openPrice, pos.digits)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {formatPrice(pos.currentPrice, pos.digits)}
                      </td>

                      {/* Inline Editable SL */}
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {isEditingSl && editingLevel ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              autoFocus
                              value={editingLevel.draft}
                              onChange={(event) => setEditingLevel({ ...editingLevel, draft: event.currentTarget.value })}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') handleCommitLevel(pos);
                                if (event.key === 'Escape') setEditingLevel(null);
                              }}
                              className="w-20 h-5 px-1 rounded text-right font-mono text-[11px] outline-none"
                              style={inputStyle}
                            />
                            <button
                              type="button"
                              aria-label={tr('Save SL')}
                              onClick={() => handleCommitLevel(pos)}
                              className="p-0.5 rounded cursor-pointer"
                              style={{ color: 'var(--color-profit)', backgroundColor: 'transparent', border: 'none' }}
                            >
                              <Check className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={tr('Cancel edit')}
                              onClick={() => setEditingLevel(null)}
                              className="p-0.5 rounded cursor-pointer"
                              style={{ color: 'var(--text-tertiary)', backgroundColor: 'transparent', border: 'none' }}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              disabled={!tradingAllowed}
                              title={tradingAllowed ? tr('Edit simulated SL') : pausedTooltip}
                              onClick={() => handleStartEditLevel(pos, 'sl')}
                              className="font-mono tabular-nums hover:underline disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                              style={{
                                color: pos.sl !== null ? 'var(--color-loss)' : 'var(--text-tertiary)',
                                backgroundColor: 'transparent',
                                border: 'none',
                              }}
                            >
                              {formatPrice(pos.sl, pos.digits)}
                            </button>
                            {pos.sl !== null && (
                              <button
                                type="button"
                                disabled={!tradingAllowed}
                                title={tradingAllowed ? tr('Clear SL') : pausedTooltip}
                                aria-label={tr('Clear SL')}
                                onClick={() => handleClearPositionLevel(pos, 'sl')}
                                className="p-0.5 rounded opacity-70 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                style={{ color: 'var(--text-tertiary)', backgroundColor: 'transparent', border: 'none' }}
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Inline Editable TP */}
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {isEditingTp && editingLevel ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              autoFocus
                              value={editingLevel.draft}
                              onChange={(event) => setEditingLevel({ ...editingLevel, draft: event.currentTarget.value })}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') handleCommitLevel(pos);
                                if (event.key === 'Escape') setEditingLevel(null);
                              }}
                              className="w-20 h-5 px-1 rounded text-right font-mono text-[11px] outline-none"
                              style={inputStyle}
                            />
                            <button
                              type="button"
                              aria-label={tr('Save TP')}
                              onClick={() => handleCommitLevel(pos)}
                              className="p-0.5 rounded cursor-pointer"
                              style={{ color: 'var(--color-profit)', backgroundColor: 'transparent', border: 'none' }}
                            >
                              <Check className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={tr('Cancel edit')}
                              onClick={() => setEditingLevel(null)}
                              className="p-0.5 rounded cursor-pointer"
                              style={{ color: 'var(--text-tertiary)', backgroundColor: 'transparent', border: 'none' }}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              disabled={!tradingAllowed}
                              title={tradingAllowed ? tr('Edit simulated TP') : pausedTooltip}
                              onClick={() => handleStartEditLevel(pos, 'tp')}
                              className="font-mono tabular-nums hover:underline disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
                              style={{
                                color: pos.tp !== null ? 'var(--color-profit)' : 'var(--text-tertiary)',
                                backgroundColor: 'transparent',
                                border: 'none',
                              }}
                            >
                              {formatPrice(pos.tp, pos.digits)}
                            </button>
                            {pos.tp !== null && (
                              <button
                                type="button"
                                disabled={!tradingAllowed}
                                title={tradingAllowed ? tr('Clear TP') : pausedTooltip}
                                aria-label={tr('Clear TP')}
                                onClick={() => handleClearPositionLevel(pos, 'tp')}
                                className="p-0.5 rounded opacity-70 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                style={{ color: 'var(--text-tertiary)', backgroundColor: 'transparent', border: 'none' }}
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {formatMoney(-Math.abs(pos.commission), currency, currencyDigits)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums font-bold" style={{ color: pnlColor }}>
                        {formatSignedMoney(pos.unrealizedPnL, currency, currencyDigits)}
                      </td>
                      <td className="px-2.5 py-1 text-right">
                        <button
                          type="button"
                          data-testid={`replay-close-pos-${pos.id}`}
                          disabled={!tradingAllowed}
                          title={tradingAllowed ? tr('Close simulated position') : pausedTooltip}
                          onClick={() => handleClosePosition(pos.id)}
                          className="px-2 py-0.5 rounded text-[10px] font-semibold transition-opacity disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-tertiary)',
                            color: 'var(--color-loss)',
                            border: '1px solid var(--border-secondary)',
                          }}
                        >
                          {tr('Close')}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {innerTab === 'pending' && (
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr
                className="sticky top-0 z-10"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-primary)',
                }}
              >
                <th className="px-2.5 py-1.5 text-left font-medium">{tr('Ticket')}</th>
                <th className="px-2 py-1.5 text-left font-medium">{tr('Symbol')}</th>
                <th className="px-2 py-1.5 text-center font-medium">{tr('Type')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Volume')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Entry Price')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('SL')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('TP')}</th>
                <th className="px-2.5 py-1.5 text-right font-medium">{tr('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {simPendingOrders.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-6 text-center text-xs"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {tr('No simulated pending orders')}
                  </td>
                </tr>
              ) : (
                simPendingOrders.map((order) => {
                  const isEditing = editingOrder?.orderId === order.id;
                  const sideColor = order.side === 'BUY' ? 'var(--color-profit)' : 'var(--color-loss)';

                  return (
                    <tr
                      key={order.id}
                      data-testid={`replay-order-row-${order.id}`}
                      style={{ borderBottom: '1px solid var(--border-primary)' }}
                    >
                      <td className="px-2.5 py-1 font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {order.id}
                      </td>
                      <td className="px-2 py-1 font-semibold">{order.symbol}</td>
                      <td className="px-2 py-1 text-center font-semibold" style={{ color: sideColor }}>
                        {tr(PENDING_TYPE_LABELS[order.type])}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {formatVolumeDisplay(order.volume)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {isEditing && editingOrder ? (
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editingOrder.priceDraft}
                            onChange={(event) => setEditingOrder({ ...editingOrder, priceDraft: event.currentTarget.value })}
                            className="w-20 h-5 px-1 rounded text-right font-mono text-[11px] outline-none"
                            style={inputStyle}
                          />
                        ) : (
                          formatPrice(order.price, order.digits)
                        )}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {isEditing && editingOrder ? (
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editingOrder.slDraft}
                            onChange={(event) => setEditingOrder({ ...editingOrder, slDraft: event.currentTarget.value })}
                            className="w-20 h-5 px-1 rounded text-right font-mono text-[11px] outline-none"
                            style={inputStyle}
                          />
                        ) : (
                          <span style={{ color: order.sl !== null ? 'var(--color-loss)' : 'var(--text-tertiary)' }}>
                            {formatPrice(order.sl, order.digits)}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {isEditing && editingOrder ? (
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editingOrder.tpDraft}
                            onChange={(event) => setEditingOrder({ ...editingOrder, tpDraft: event.currentTarget.value })}
                            className="w-20 h-5 px-1 rounded text-right font-mono text-[11px] outline-none"
                            style={inputStyle}
                          />
                        ) : (
                          <span style={{ color: order.tp !== null ? 'var(--color-profit)' : 'var(--text-tertiary)' }}>
                            {formatPrice(order.tp, order.digits)}
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-1 text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                aria-label={tr('Save pending order')}
                                onClick={() => handleCommitPendingOrder(order)}
                                className="p-1 rounded cursor-pointer"
                                style={{ color: 'var(--color-profit)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-secondary)' }}
                              >
                                <Check className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={tr('Cancel edit')}
                                onClick={() => setEditingOrder(null)}
                                className="p-1 rounded cursor-pointer"
                                style={{ color: 'var(--text-secondary)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-secondary)' }}
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={!tradingAllowed}
                                title={tradingAllowed ? tr('Modify pending order') : pausedTooltip}
                                aria-label={tr('Modify pending order')}
                                onClick={() => handleStartEditPendingOrder(order)}
                                className="p-1 rounded disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                style={{
                                  backgroundColor: 'var(--bg-tertiary)',
                                  color: 'var(--text-secondary)',
                                  border: '1px solid var(--border-secondary)',
                                }}
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                data-testid={`replay-cancel-order-${order.id}`}
                                disabled={!tradingAllowed}
                                title={tradingAllowed ? tr('Cancel simulated pending order') : pausedTooltip}
                                onClick={() => handleCancelOrder(order.id)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                style={{
                                  backgroundColor: 'var(--bg-tertiary)',
                                  color: 'var(--color-loss)',
                                  border: '1px solid var(--border-secondary)',
                                }}
                              >
                                <Trash2 className="w-2.5 h-2.5" aria-hidden="true" />
                                {tr('Cancel')}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}

        {innerTab === 'closed' && (
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr
                className="sticky top-0 z-10"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-primary)',
                }}
              >
                <th className="px-2.5 py-1.5 text-left font-medium">{tr('Ticket')}</th>
                <th className="px-2 py-1.5 text-left font-medium">{tr('Symbol')}</th>
                <th className="px-2 py-1.5 text-center font-medium">{tr('Side')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Volume')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Open Price')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Close Price')}</th>
                <th className="px-2 py-1.5 text-center font-medium">{tr('Reason')}</th>
                <th className="px-2 py-1.5 text-right font-medium">{tr('Commission')}</th>
                <th className="px-2.5 py-1.5 text-right font-medium">{tr('Realized P&L')}</th>
              </tr>
            </thead>
            <tbody>
              {simClosedTrades.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="py-6 text-center text-xs"
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    {tr('No closed simulated trades yet')}
                  </td>
                </tr>
              ) : (
                simClosedTrades.map((trade) => {
                  const pnlColor = trade.realizedPnL >= 0 ? 'var(--color-profit)' : 'var(--color-loss)';
                  const sideColor = trade.side === 'BUY' ? 'var(--color-profit)' : 'var(--color-loss)';
                  const reasonColor = trade.closeReason === 'tp'
                    ? 'var(--color-profit)'
                    : trade.closeReason === 'sl'
                      ? 'var(--color-loss)'
                      : 'var(--text-secondary)';

                  return (
                    <tr
                      key={trade.id}
                      data-testid={`replay-closed-row-${trade.id}`}
                      style={{ borderBottom: '1px solid var(--border-primary)' }}
                    >
                      <td className="px-2.5 py-1 font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {trade.id}
                      </td>
                      <td className="px-2 py-1 font-semibold">{trade.symbol}</td>
                      <td className="px-2 py-1 text-center font-bold" style={{ color: sideColor }}>
                        {tr(trade.side)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {formatVolumeDisplay(trade.volume)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {formatPrice(trade.openPrice, trade.digits)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums">
                        {formatPrice(trade.closePrice, trade.digits)}
                      </td>
                      <td className="px-2 py-1 text-center">
                        <span
                          className="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold"
                          style={{
                            backgroundColor: 'var(--bg-tertiary)',
                            color: reasonColor,
                            border: '1px solid var(--border-primary)',
                          }}
                        >
                          {tr(CLOSE_REASON_LABELS[trade.closeReason])}
                        </span>
                      </td>
                      <td className="px-2 py-1 text-right font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {formatMoney(-Math.abs(trade.commission), currency, currencyDigits)}
                      </td>
                      <td className="px-2.5 py-1 text-right font-mono tabular-nums font-bold" style={{ color: pnlColor }}>
                        {formatSignedMoney(trade.realizedPnL, currency, currencyDigits)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* Bottom Simulated Account Metrics Footer (RTX5 TradeTab rhythm) */}
      <div
        data-testid="replay-account-metrics-footer"
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-1.5 shrink-0 text-[11px] tabular-nums"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderTop: '1px solid var(--border-primary)',
        }}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('SIM Balance')}:</span>
            <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(balanceVal, currency, currencyDigits)}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('SIM Equity')}:</span>
            <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(equityVal, currency, currencyDigits)}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Margin')}:</span>
            <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(marginVal, currency, currencyDigits)}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Free Margin')}:</span>
            <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(freeMarginVal, currency, currencyDigits)}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Margin Level')}:</span>
            <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>
              {marginLevelVal !== null ? `${marginLevelVal.toFixed(2)}%` : '—'}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Max DD')}:</span>
            <strong
              className="font-mono"
              style={{ color: maxDdVal > 0 ? 'var(--color-loss)' : 'var(--text-secondary)' }}
            >
              {maxDdVal > 0 ? '-' : ''}{formatMoney(maxDdVal, currency, currencyDigits)} ({maxDdPctVal.toFixed(2)}%)
            </strong>
          </span>
        </div>

        <span className="inline-flex items-center gap-1.5 ml-auto">
          <span style={{ color: 'var(--text-secondary)' }}>{tr('Floating P&L')}:</span>
          <strong
            className="font-mono font-bold"
            style={{ color: floatingPnLVal >= 0 ? 'var(--color-profit)' : 'var(--color-loss)' }}
          >
            {formatSignedMoney(floatingPnLVal, currency, currencyDigits)}
          </strong>
        </span>
      </div>
    </div>
  );
};

export default ReplayTradingTab;
