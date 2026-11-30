import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  Rewind,
  RotateCcw,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { ChartType, Timeframe } from '../../../types/chart';
import { getActiveChartCommandTarget, getPanelIdFromChartContextId } from '../../../services/chartCommandTarget';
import { getCommittedBrokerAccountSessionScope, getCommittedBrokerAccountSessionScopeKey } from '../../../services/brokerSession';
import { useAppStore } from '../../../store/useAppStore';
import { formatAccountAmount, resolveAccountCurrencyDigits } from '../../../utils/accountCurrency';
import {
  formatTradeVolume,
  isTradeVolumeDraftSyntax,
  isTradeVolumeValid,
  normalizeTradeVolume,
  parseTradeVolumeDraft,
  resolveTradeVolumeConstraints,
} from '../../../utils/tradeVolume';
import { getReplayUnsupportedReason } from '../aggregation';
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

const APP_TIMEFRAME_TO_CHART_TIMEFRAME: Record<string, Timeframe> = {
  '1m': 'M1',
  '5m': 'M5',
  '15m': 'M15',
  '30m': 'M30',
  '1h': 'H1',
  '4h': 'H4',
  '1d': 'D1',
  '1w': 'W1',
};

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
      className="px-3 py-2 shrink-0 flex flex-col gap-2"
      style={{
        backgroundColor: 'var(--bg-primary)',
        borderBottom: '1px solid var(--border-primary)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          {tr('Simulated Broker Settings')}
        </span>
        <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
          {tr('Contract size ({{size}}) is always inherited from symbol specification.', {
            size: formatAccountAmount(inheritedContractSize, 0),
          })}
        </span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {/* Starting Virtual Balance */}
        <label className="flex flex-col gap-0.5">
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
            className="h-6 px-2 rounded-[3px] text-[11.5px] font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional Leverage Override */}
        <label className="flex flex-col gap-0.5">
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
            className="h-6 px-2 rounded-[3px] text-[11.5px] font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional Spread Override */}
        <label className="flex flex-col gap-0.5">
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
            className="h-6 px-2 rounded-[3px] text-[11.5px] font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional Commission Override */}
        <label className="flex flex-col gap-0.5">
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
            className="h-6 px-2 rounded-[3px] text-[11.5px] font-mono tabular-nums outline-none"
            style={inputStyle}
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px]" style={{ color: 'var(--color-loss)' }}>
          {settingsError ?? ''}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClose}
            className="h-6 px-2.5 rounded-[3px] text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-85"
            style={{
              backgroundColor: 'var(--bg-tertiary)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-primary)',
            }}
          >
            {tr('Cancel')}
          </button>
          <button
            type="button"
            data-testid="replay-settings-apply-btn"
            onClick={() => handleSubmit(false)}
            className="h-6 px-2.5 rounded-[3px] text-[11px] font-semibold cursor-pointer transition-opacity hover:opacity-90"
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
            className="h-6 px-2.5 rounded-[3px] text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-85"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-loss) 12%, transparent)',
              color: 'var(--color-loss)',
              border: '1px solid color-mix(in srgb, var(--color-loss) 35%, transparent)',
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

  const openReplay = useReplayStore((s) => s.openReplay);
  const play = useReplayStore((s) => s.play);
  const pause = useReplayStore((s) => s.pause);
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

  const handleStartReplay = useCallback(() => {
    const appState = useAppStore.getState();
    const fallbackTf = APP_TIMEFRAME_TO_CHART_TIMEFRAME[appState.timeframe] ?? 'M5';
    const target = getActiveChartCommandTarget(appState.selectedSymbol || 'EURUSD', fallbackTf);
    const targetPanelId = getPanelIdFromChartContextId(target.targetContextId) || 'main-chart';
    const targetSymbol = target.symbol || appState.selectedSymbol || 'EURUSD';
    const targetTimeframe = (target.timeframe as Timeframe | undefined) || fallbackTf;
    const chartType: ChartType = appState.chartType || 'candlestick';

    const unsupportedReason = getReplayUnsupportedReason({
      symbol: targetSymbol,
      chartType,
      timeframe: targetTimeframe,
    });
    if (unsupportedReason) {
      showFeedback('error', tr(unsupportedReason));
      return;
    }

    const scopeKey = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
    const tickSymbols = Object.keys(appState.ticks || {});
    const availableSymbols = tickSymbols.length > 0
      ? new Set(tickSymbols.map((sym) => sym.trim().toUpperCase()))
      : null;

    openReplay({
      panelId: targetPanelId,
      symbol: targetSymbol,
      timeframe: targetTimeframe,
      chartType,
      accountScopeKey: scopeKey,
      isSymbolAvailable: availableSymbols
        ? (candidate) => availableSymbols.has(candidate.trim().toUpperCase())
        : undefined,
    });
  }, [openReplay, showFeedback, tr]);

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
        className="rtx-trade-tab h-full w-full flex flex-col overflow-hidden select-none text-xs"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          color: 'var(--text-primary)',
          fontFamily: 'var(--font-sans)',
        }}
      >
        {/* Native RTX5 dock sub-header matching Trade / History tabs */}
        <div className="rtx-trade-view-bar" data-dock-inner-header="true">
          <span
            className="rtx-trade-subtab-btn"
            aria-selected="true"
            style={{ cursor: 'default' }}
          >
            {tr('Replay Trading')}
          </span>
          <div className="ml-auto flex items-center gap-2 pr-7 pt-0.5 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span>{tr('Virtual Funds Only')}</span>
          </div>
        </div>

        {/* Clean horizontal launch panel */}
        <div className="flex-1 min-h-0 flex items-center justify-center px-5 py-3 overflow-auto">
          <div
            className="w-full max-w-[660px] flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 rounded-md px-5 py-3.5"
            style={{
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-primary)',
            }}
          >
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 14%, var(--bg-tertiary))',
                  border: '1px solid color-mix(in srgb, var(--drawing-tool-accent) 30%, transparent)',
                  color: 'var(--drawing-tool-accent)',
                }}
              >
                <Rewind className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </div>

              <div className="min-w-0 text-left">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="text-[13px] font-semibold leading-tight"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    {tr('Bar Replay Trading')}
                  </span>
                  <span
                    data-testid="replay-sim-banner"
                    title={tr('SIMULATED REPLAY TRADING — Virtual Funds Only')}
                    className="inline-flex items-center px-1.5 py-[1px] rounded-sm text-[10px] font-semibold uppercase tracking-wider"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--drawing-tool-accent) 14%, transparent)',
                      color: 'var(--drawing-tool-accent)',
                    }}
                  >
                    {tr('SIMULATED')}
                  </span>
                </div>

                <p
                  className="mt-1 text-[11.5px] leading-snug"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {tr('Replay historical candles and practice orders with virtual funds. Live broker trading stays locked.')}
                </p>

                <div
                  className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <span className="inline-flex items-center gap-1">
                    <span style={{ color: 'var(--text-tertiary)' }}>{tr('Starting Balance')}:</span>
                    <strong className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
                      {formatMoney(simOverrides.initialBalance, currency, currencyDigits)}
                    </strong>
                  </span>
                  <span aria-hidden="true" style={{ color: 'var(--border-secondary)' }}>·</span>
                  <span>{tr('Inherited symbol specs')}</span>
                  <span aria-hidden="true" style={{ color: 'var(--border-secondary)' }}>·</span>
                  <span>{tr('Zero live risk')}</span>
                </div>
              </div>
            </div>

            <div className="shrink-0 flex flex-col items-end gap-1">
              <button
                type="button"
                data-testid="replay-tab-start-btn"
                onClick={handleStartReplay}
                className="inline-flex h-8 items-center gap-1.5 rounded px-3.5 text-[12px] font-semibold whitespace-nowrap cursor-pointer transition-opacity hover:opacity-90 active:opacity-80"
                style={{
                  backgroundColor: 'var(--drawing-tool-accent)',
                  color: '#ffffff',
                  border: '1px solid transparent',
                }}
              >
                <Rewind className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tr('Start Bar Replay')}</span>
              </button>
              {orderFeedback && (
                <span
                  role="alert"
                  data-testid="replay-order-feedback"
                  className="text-[11px]"
                  style={{ color: 'var(--color-loss)' }}
                >
                  {orderFeedback.message}
                </span>
              )}
            </div>
          </div>
        </div>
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

  const canTogglePlayback = status === 'playing' || status === 'paused';
  const statusLabel = status === 'selecting'
    ? tr('Select bar')
    : status === 'buffering'
      ? tr('Buffering…')
      : status === 'ended'
        ? tr('Ended')
        : status === 'error'
          ? tr('Error')
          : isPlaying
            ? tr('Playing')
            : tr('Paused');

  return (
    <div
      data-testid="bar-replay-trading-tab"
      className="rtx-trade-tab h-full w-full flex flex-col overflow-hidden select-none text-xs"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-sans)',
      }}
    >
      {/* Unified Native RTX5 Subtab & Status Bar (matches TradeTab .rtx-trade-view-bar) */}
      <div
        className="rtx-trade-view-bar"
        role="tablist"
        aria-label={tr('Simulated replay trade views')}
        data-dock-inner-header="true"
      >
        {(
          [
            {
              id: 'positions',
              label: simPositions.length > 0
                ? `${tr('Positions')} (${simPositions.length})`
                : tr('Positions'),
            },
            {
              id: 'pending',
              label: simPendingOrders.length > 0
                ? `${tr('Pending Orders')} (${simPendingOrders.length})`
                : tr('Pending Orders'),
            },
            {
              id: 'closed',
              label: simClosedTrades.length > 0
                ? `${tr('Closed Trades')} (${simClosedTrades.length})`
                : tr('Closed Trades'),
            },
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
              className="rtx-trade-subtab-btn"
            >
              {tab.label}
            </button>
          );
        })}

        {/* Compact inline SIM status + instrument + quick Play/Pause */}
        <div className="ml-2.5 flex items-center gap-2 min-w-0 pt-0.5">
          <span
            data-testid="replay-sim-banner"
            title={tr('SIMULATED REPLAY TRADING — Virtual Funds Only')}
            className="inline-flex h-[18px] items-center rounded-sm px-1.5 text-[10px] font-semibold uppercase tracking-wider shrink-0"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--color-warning, #c9963a) 16%, transparent)',
              color: 'var(--color-warning, #c9963a)',
              border: '1px solid color-mix(in srgb, var(--color-warning, #c9963a) 35%, transparent)',
            }}
          >
            {tr('SIMULATED')}
          </span>

          {activeSymbol && (
            <span
              className="text-[11px] font-mono font-medium truncate"
              style={{ color: 'var(--text-primary)' }}
            >
              {activeSymbol}{timeframe ? ` · ${timeframe}` : ''}
            </span>
          )}

          {canTogglePlayback ? (
            <button
              type="button"
              data-testid="replay-tab-play-btn"
              onClick={() => (isPlaying ? pause() : play())}
              title={isPlaying ? tr('Pause') : tr('Resume replay playback')}
              className="inline-flex h-[18px] items-center gap-1 rounded-sm px-1.5 text-[10.5px] font-medium shrink-0 cursor-pointer transition-opacity hover:opacity-85"
              style={{
                backgroundColor: isPlaying
                  ? 'color-mix(in srgb, var(--color-profit) 16%, transparent)'
                  : 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)',
                color: isPlaying ? 'var(--color-profit)' : 'var(--drawing-tool-accent)',
                border: '1px solid transparent',
              }}
            >
              {isPlaying ? (
                <Pause className="h-2.5 w-2.5" aria-hidden="true" />
              ) : (
                <Play className="h-2.5 w-2.5" aria-hidden="true" />
              )}
              <span>{isPlaying ? tr('Playing') : tr('Play')}</span>
            </button>
          ) : (
            <span
              className="text-[10.5px] font-medium shrink-0"
              style={{ color: 'var(--text-secondary)' }}
            >
              {statusLabel}
            </span>
          )}
        </div>

        {/* Right utility actions — pr-7 cleanly clears BottomDock top-right close button */}
        <div className="ml-auto flex items-center gap-1 pr-7 pt-0.5 shrink-0">
          <button
            type="button"
            data-testid="replay-settings-toggle-btn"
            aria-expanded={settingsOpen}
            title={tr('Replay Settings')}
            onClick={() => setSettingsOpen(!settingsOpen)}
            className="inline-flex h-[20px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] font-medium cursor-pointer transition-colors hover:bg-[var(--bg-secondary)]"
            style={{
              backgroundColor: settingsOpen
                ? 'color-mix(in srgb, var(--drawing-tool-accent) 16%, transparent)'
                : 'transparent',
              color: settingsOpen ? 'var(--drawing-tool-accent)' : 'var(--text-secondary)',
              border: settingsOpen
                ? '1px solid color-mix(in srgb, var(--drawing-tool-accent) 40%, transparent)'
                : '1px solid transparent',
            }}
          >
            <Settings className="h-3 w-3" aria-hidden="true" />
            <span>{tr('Settings')}</span>
          </button>

          <button
            type="button"
            data-testid="replay-reset-account-btn"
            onClick={handleResetAccount}
            title={tr('Reset simulated balance and clear simulated trades')}
            className="inline-flex h-[20px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] font-medium cursor-pointer transition-colors hover:bg-[var(--bg-secondary)]"
            style={{
              backgroundColor: 'transparent',
              color: 'var(--text-secondary)',
              border: '1px solid transparent',
            }}
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>{tr('Reset')}</span>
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
            className="inline-flex h-[20px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] font-medium transition-opacity disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
            style={{
              backgroundColor: tradingAllowed && simPositions.length > 0
                ? 'color-mix(in srgb, var(--color-loss) 16%, transparent)'
                : 'transparent',
              color: tradingAllowed && simPositions.length > 0 ? 'var(--color-loss)' : 'var(--text-secondary)',
              border: tradingAllowed && simPositions.length > 0
                ? '1px solid color-mix(in srgb, var(--color-loss) 35%, transparent)'
                : '1px solid transparent',
            }}
          >
            <X className="h-3 w-3" aria-hidden="true" />
            <span>{tr('Close All')}</span>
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

      {/* Compact Single-Line Simulated Order Entry Bar */}
      <div
        data-testid="replay-order-entry-strip"
        className="flex flex-wrap items-center gap-2 px-2.5 py-1 shrink-0"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderBottom: '1px solid var(--border-primary)',
        }}
      >
        {/* Order Type */}
        <label className="flex items-center gap-1">
          <span className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
            {tr('Type')}
          </span>
          <select
            data-testid="replay-order-type-select"
            value={orderType}
            onChange={(event) => handleOrderTypeChange(event.currentTarget.value as OrderEntryType)}
            className="h-6 px-1.5 rounded-[3px] text-[11.5px] outline-none cursor-pointer"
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
          <span className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
            {tr('Vol')}
          </span>
          <div
            className="flex items-center rounded-[3px] overflow-hidden h-6"
            style={inputStyle}
          >
            <button
              type="button"
              aria-label={tr('Decrease volume')}
              disabled={effectiveVolume <= volumeConstraints.min}
              onClick={() => adjustVolume(-1)}
              className="w-5 h-full flex items-center justify-center cursor-pointer hover:bg-[var(--bg-tertiary)] disabled:opacity-35 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'transparent', color: 'var(--text-secondary)', border: 'none' }}
            >
              <Minus className="w-2.5 h-2.5" aria-hidden="true" />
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
              className="w-12 h-full text-center font-mono text-[11.5px] font-medium tabular-nums outline-none"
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
              className="w-5 h-full flex items-center justify-center cursor-pointer hover:bg-[var(--bg-tertiary)] disabled:opacity-35 disabled:cursor-not-allowed"
              style={{ backgroundColor: 'transparent', color: 'var(--text-secondary)', border: 'none' }}
            >
              <Plus className="w-2.5 h-2.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Pending Price Input */}
        {orderType !== 'MARKET' && (
          <label className="flex items-center gap-1">
            <span className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
              {tr('Price')}
            </span>
            <input
              data-testid="replay-entry-price-input"
              type="text"
              inputMode="decimal"
              value={entryPriceDraft}
              onChange={(event) => setEntryPriceDraft(event.currentTarget.value)}
              placeholder={hasQuote && simQuote ? simQuote.bid.toFixed(digits) : '0.00000'}
              className="h-6 w-22 px-1.5 rounded-[3px] font-mono text-[11.5px] tabular-nums outline-none"
              style={inputStyle}
            />
          </label>
        )}

        {/* Optional SL */}
        <label className="flex items-center gap-1">
          <span className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
            {tr('SL')}
          </span>
          <input
            data-testid="replay-entry-sl-input"
            type="text"
            inputMode="decimal"
            value={slDraft}
            onChange={(event) => setSlDraft(event.currentTarget.value)}
            placeholder="—"
            className="h-6 w-20 px-1.5 rounded-[3px] font-mono text-[11.5px] tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        {/* Optional TP */}
        <label className="flex items-center gap-1">
          <span className="text-[10.5px]" style={{ color: 'var(--text-secondary)' }}>
            {tr('TP')}
          </span>
          <input
            data-testid="replay-entry-tp-input"
            type="text"
            inputMode="decimal"
            value={tpDraft}
            onChange={(event) => setTpDraft(event.currentTarget.value)}
            placeholder="—"
            className="h-6 w-20 px-1.5 rounded-[3px] font-mono text-[11.5px] tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

        <span
          aria-hidden="true"
          className="h-4 w-px shrink-0"
          style={{ backgroundColor: 'var(--border-primary)' }}
        />

        {/* Submit Actions */}
        {orderType === 'MARKET' ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="replay-entry-sell-btn"
              disabled={marketDisabledReason !== null}
              aria-label={tr('Place simulated SELL market order')}
              title={marketDisabledReason ?? tr('Place simulated SELL market order')}
              onClick={() => handleMarketOrder('SELL')}
              className="inline-flex h-6 items-center gap-1.5 rounded-[3px] px-2.5 text-[11.5px] font-semibold font-mono tabular-nums transition-opacity hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              style={{
                backgroundColor: marketDisabledReason === null
                  ? 'var(--color-loss)'
                  : 'color-mix(in srgb, var(--color-loss) 16%, transparent)',
                color: marketDisabledReason === null ? '#ffffff' : 'var(--text-secondary)',
                border: '1px solid transparent',
              }}
            >
              <span>{tr('SELL')}</span>
              <span>{hasQuote && simQuote ? formatPrice(simQuote.bid, digits) : '—'}</span>
            </button>
            <button
              type="button"
              data-testid="replay-entry-buy-btn"
              disabled={marketDisabledReason !== null}
              aria-label={tr('Place simulated BUY market order')}
              title={marketDisabledReason ?? tr('Place simulated BUY market order')}
              onClick={() => handleMarketOrder('BUY')}
              className="inline-flex h-6 items-center gap-1.5 rounded-[3px] px-2.5 text-[11.5px] font-semibold font-mono tabular-nums transition-opacity hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              style={{
                backgroundColor: marketDisabledReason === null
                  ? 'var(--color-profit)'
                  : 'color-mix(in srgb, var(--color-profit) 16%, transparent)',
                color: marketDisabledReason === null ? '#ffffff' : 'var(--text-secondary)',
                border: '1px solid transparent',
              }}
            >
              <span>{tr('BUY')}</span>
              <span>{hasQuote && simQuote ? formatPrice(simQuote.ask, digits) : '—'}</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            data-testid="replay-entry-place-pending-btn"
            disabled={pendingDisabledReason !== null}
            aria-label={tr('Place simulated pending order')}
            title={pendingDisabledReason ?? tr('Place simulated pending order')}
            onClick={handlePlacePendingOrder}
            className="inline-flex h-6 items-center rounded-[3px] px-2.5 text-[11.5px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
            style={{
              backgroundColor: pendingDisabledReason === null
                ? 'var(--drawing-tool-accent)'
                : 'var(--bg-tertiary)',
              color: pendingDisabledReason === null ? '#ffffff' : 'var(--text-secondary)',
              border: '1px solid transparent',
            }}
          >
            {tr('Place Order')}
          </button>
        )}

        {/* Inline order error / info message or paused trading hint */}
        {orderFeedback ? (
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
        ) : !tradingAllowed && status === 'paused' ? (
          <span
            className="ml-auto text-[11px]"
            style={{ color: 'var(--text-secondary)' }}
          >
            {tr('Press Play to place simulated orders')}
          </span>
        ) : null}
      </div>

      {/* Main Scrollable Table Area */}
      <div className="flex-1 min-h-0 overflow-auto">
        {innerTab === 'positions' && (
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr
                className="sticky top-0 z-10"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-primary)',
                }}
              >
                <th className="px-2.5 py-1 text-left font-normal">{tr('Ticket')}</th>
                <th className="px-2 py-1 text-left font-normal">{tr('Symbol')}</th>
                <th className="px-2 py-1 text-center font-normal">{tr('Side')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Volume')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Open Price')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Current Price')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('SL')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('TP')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Commission')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Floating P&L')}</th>
                <th className="px-2.5 py-1 text-right font-normal">{tr('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {simPositions.length === 0 ? (
                <tr>
                  <td
                    colSpan={11}
                    className="py-5 text-center text-[11.5px]"
                    style={{ color: 'var(--text-secondary)' }}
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
                      className="transition-colors hover:bg-[var(--bg-tertiary)]"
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
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr
                className="sticky top-0 z-10"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-primary)',
                }}
              >
                <th className="px-2.5 py-1 text-left font-normal">{tr('Ticket')}</th>
                <th className="px-2 py-1 text-left font-normal">{tr('Symbol')}</th>
                <th className="px-2 py-1 text-center font-normal">{tr('Type')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Volume')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Entry Price')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('SL')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('TP')}</th>
                <th className="px-2.5 py-1 text-right font-normal">{tr('Action')}</th>
              </tr>
            </thead>
            <tbody>
              {simPendingOrders.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-5 text-center text-[11.5px]"
                    style={{ color: 'var(--text-secondary)' }}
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
                      className="transition-colors hover:bg-[var(--bg-tertiary)]"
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
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr
                className="sticky top-0 z-10"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                  borderBottom: '1px solid var(--border-primary)',
                }}
              >
                <th className="px-2.5 py-1 text-left font-normal">{tr('Ticket')}</th>
                <th className="px-2 py-1 text-left font-normal">{tr('Symbol')}</th>
                <th className="px-2 py-1 text-center font-normal">{tr('Side')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Volume')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Open Price')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Close Price')}</th>
                <th className="px-2 py-1 text-center font-normal">{tr('Reason')}</th>
                <th className="px-2 py-1 text-right font-normal">{tr('Commission')}</th>
                <th className="px-2.5 py-1 text-right font-normal">{tr('Realized P&L')}</th>
              </tr>
            </thead>
            <tbody>
              {simClosedTrades.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="py-5 text-center text-[11.5px]"
                    style={{ color: 'var(--text-secondary)' }}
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
                      className="transition-colors hover:bg-[var(--bg-tertiary)]"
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
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-2.5 py-1 shrink-0 text-[11.5px] tabular-nums"
        style={{
          backgroundColor: 'var(--bg-tertiary)',
          borderTop: '1px solid var(--border-primary)',
        }}
      >
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-0.5">
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('SIM Balance')}:</span>
            <span className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(balanceVal, currency, currencyDigits)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Equity')}:</span>
            <span className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(equityVal, currency, currencyDigits)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Margin')}:</span>
            <span className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(marginVal, currency, currencyDigits)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Free Margin')}:</span>
            <span className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
              {formatMoney(freeMarginVal, currency, currencyDigits)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Margin Level')}:</span>
            <span className="font-mono font-medium" style={{ color: 'var(--text-primary)' }}>
              {marginLevelVal !== null ? `${marginLevelVal.toFixed(2)}%` : '—'}
            </span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span style={{ color: 'var(--text-secondary)' }}>{tr('Max DD')}:</span>
            <span
              className="font-mono font-medium"
              style={{ color: maxDdVal > 0 ? 'var(--color-loss)' : 'var(--text-secondary)' }}
            >
              {maxDdVal > 0 ? '-' : ''}{formatMoney(maxDdVal, currency, currencyDigits)} ({maxDdPctVal.toFixed(2)}%)
            </span>
          </span>
        </div>

        <span className="inline-flex items-center gap-1.5 ml-auto">
          <span style={{ color: 'var(--text-secondary)' }}>{tr('Floating P&L')}:</span>
          <strong
            className="font-mono font-semibold"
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
