import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Minus,
  Pencil,
  Plus,
  Rewind,
  RotateCcw,
  Settings,
  X,
} from 'lucide-react';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import type { ChartType, Timeframe } from '../../../types/chart';
import { getActiveChartCommandTarget, getPanelIdFromChartContextId } from '../../../services/chartCommandTarget';
import { getCommittedBrokerAccountSessionScope, getCommittedBrokerAccountSessionScopeKey } from '../../../services/brokerSession';
import { requireBarReplayAuth } from '../../../services/tradingAuthGate';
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
import { isReplayTradingWhilePausedAllowed } from '../flags';
import type {
  ReplayBrokerOverrides,
  SimulatedClosedTrade,
  SimulatedPendingOrder,
  SimulatedPendingOrderType,
  SimulatedPosition,
} from '../types';
import { useReplayStore } from '../useReplayStore';
import './replay-trading-tab.css';

type ReplayInnerTab = 'positions' | 'pending' | 'closed';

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
  BUY_LIMIT: 'buy limit',
  SELL_LIMIT: 'sell limit',
  BUY_STOP: 'buy stop',
  SELL_STOP: 'sell stop',
};

const CLOSE_REASON_LABELS: Record<SimulatedClosedTrade['closeReason'], string> = {
  manual: 'Manual',
  sl: 'SL',
  tp: 'TP',
  session_end: 'Session End',
};

const REPLAY_POSITIONS_COLS = {
  symbol: 92,
  time: 144,
  type: 68,
  volume: 72,
  priceOpen: 94,
  sl: 90,
  tp: 90,
  priceCurrent: 102,
  commission: 84,
  profit: 94,
  actions: 124,
} as const;

const REPLAY_POSITIONS_TABLE_WIDTH = Object.values(REPLAY_POSITIONS_COLS).reduce((sum, w) => sum + w, 0);
const REPLAY_FOOTER_PROFIT_WIDTH = `${(REPLAY_POSITIONS_COLS.profit / REPLAY_POSITIONS_TABLE_WIDTH) * 100}%`;
const REPLAY_FOOTER_ACTIONS_WIDTH = `${(REPLAY_POSITIONS_COLS.actions / REPLAY_POSITIONS_TABLE_WIDTH) * 100}%`;

const REPLAY_PENDING_COLS = {
  symbol: 96,
  time: 148,
  type: 96,
  volume: 76,
  price: 98,
  priceCurrent: 104,
  sl: 94,
  tp: 94,
  actions: 94,
} as const;

const REPLAY_PENDING_TABLE_WIDTH = Object.values(REPLAY_PENDING_COLS).reduce((sum, w) => sum + w, 0);

const REPLAY_CLOSED_COLS = {
  symbol: 92,
  openTime: 142,
  type: 68,
  volume: 72,
  priceOpen: 94,
  closeTime: 142,
  priceClose: 94,
  reason: 92,
  commission: 92,
  profit: 126,
} as const;

const REPLAY_CLOSED_TABLE_WIDTH = Object.values(REPLAY_CLOSED_COLS).reduce((sum, w) => sum + w, 0);

const toColPercent = (width: number, total: number): string => `${(width / total) * 100}%`;

const formatReplayTradeTime = (valueSec?: number | null): string => {
  if (typeof valueSec !== 'number' || !Number.isFinite(valueSec) || valueSec <= 0) return '-';
  const date = new Date(valueSec > 1_000_000_000_000 ? valueSec : valueSec * 1000);
  if (Number.isNaN(date.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}.${pad(date.getUTCMonth() + 1)}.${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
};

const formatTradeLevel = (price: number | null | undefined, digits: number): string => {
  if (price === null || price === undefined || !Number.isFinite(price) || price <= 0) return '0.00';
  const safeDigits = Math.max(0, Math.min(8, Math.trunc(digits)));
  return price.toFixed(safeDigits);
};

const formatSimulatedTicket = (rawId: string): string => {
  const match = /(\d+)$/.exec(rawId.trim());
  if (match) {
    const numeric = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(numeric) && numeric > 0) {
      return String(numeric);
    }
  }
  return rawId;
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
            className="rtx-replay-primary-btn h-6 px-2.5 rounded-[3px] text-[11px] font-semibold cursor-pointer"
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
  const isPausedOrReady = status === 'paused' || status === 'ready';
  const tradingAllowed = isPlaying || (isReplayTradingWhilePausedAllowed() && isPausedOrReady);
  const pausedTooltip = tr(PAUSED_TRADING_TOOLTIP);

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
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const footerScrollRef = useRef<HTMLDivElement | null>(null);

  const syncFooterHorizontalScroll = useCallback(() => {
    const scroller = scrollContainerRef.current;
    const footer = footerScrollRef.current;
    if (!scroller || !footer) return;
    footer.scrollLeft = scroller.scrollLeft;
  }, []);

  useLayoutEffect(() => {
    const scroller = scrollContainerRef.current;
    const footer = footerScrollRef.current;
    if (!scroller || !footer) return undefined;

    const syncFooterLayout = () => {
      const scrollbarGutter = Math.max(0, scroller.offsetWidth - scroller.clientWidth);
      footer.style.paddingRight = scrollbarGutter > 0 ? `${scrollbarGutter}px` : '';
      footer.scrollLeft = scroller.scrollLeft;
    };

    syncFooterLayout();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncFooterLayout) : null;
    observer?.observe(scroller);
    if (tableRef.current) observer?.observe(tableRef.current);
    return () => observer?.disconnect();
  }, [innerTab, isReplayActive]);

  // Quick pending order entry state keyed by symbol/volume constraints so switching symbol resets drafts cleanly.
  const snapshotKey = `${simSymbolSnapshot?.symbol ?? symbol ?? ''}|${volumeConstraints.min}|${volumeConstraints.step}|${volumeConstraints.max ?? ''}`;
  const [orderType, setOrderType] = useState<SimulatedPendingOrderType>('BUY_LIMIT');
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

  const handleOrderTypeChange = useCallback((nextType: SimulatedPendingOrderType) => {
    setOrderType(nextType);
    if (simQuote) {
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

  const handlePlacePendingOrder = useCallback(() => {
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

  const handleReversePosition = (pos: SimulatedPosition) => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    const closeResult: unknown = simClosePosition(pos.id);
    const closeErr = extractActionError(closeResult);
    if (closeErr) {
      showFeedback('error', tr(closeErr));
      return;
    }
    const oppositeSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
    const openResult: unknown = simPlaceMarketOrder({
      side: oppositeSide,
      volume: pos.volume,
    });
    const openErr = extractActionError(openResult);
    if (openErr) showFeedback('error', tr(openErr));
  };

  const handleDoublePosition = (pos: SimulatedPosition) => {
    if (!tradingAllowed) {
      showFeedback('error', pausedTooltip);
      return;
    }
    const result: unknown = simPlaceMarketOrder({
      side: pos.side,
      volume: pos.volume,
    });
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
    if (!requireBarReplayAuth(targetSymbol)) {
      return;
    }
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
          <div className="ml-auto flex items-center gap-2 pr-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <span>{tr('Virtual Funds Only')}</span>
          </div>
        </div>

        {/* Professional institutional launch sheet */}
        <div className="rtx-replay-launch">
          <div className="rtx-replay-launch__sheet">
            <div className="rtx-replay-launch__header">
              <div className="rtx-replay-launch__identity">
                <div className="rtx-replay-launch__icon">
                  <Rewind className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                </div>

                <div className="rtx-replay-launch__copy">
                  <div className="rtx-replay-launch__title-row">
                    <span className="rtx-replay-launch__title">
                      {tr('Bar Replay Trading')}
                    </span>
                  </div>

                  <p className="rtx-replay-launch__desc">
                    {tr('Replay historical candles and practice orders with virtual funds. Live broker trading stays locked.')}
                  </p>
                </div>
              </div>

              <div className="rtx-replay-launch__action">
                <button
                  type="button"
                  data-testid="replay-tab-start-btn"
                  onClick={handleStartReplay}
                  className="rtx-replay-launch__cta"
                >
                  <Rewind className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{tr('Start Bar Replay')}</span>
                </button>
                {orderFeedback && (
                  <span
                    role="alert"
                    data-testid="replay-order-feedback"
                    className="rtx-replay-launch__feedback"
                  >
                    {orderFeedback.message}
                  </span>
                )}
              </div>
            </div>

            <div className="rtx-replay-launch__footer">
              <span className="rtx-replay-launch__spec">
                <span className="rtx-replay-launch__spec-label">{tr('Starting Balance')}:</span>
                <strong className="rtx-replay-launch__spec-value">
                  {formatMoney(simOverrides.initialBalance, currency, currencyDigits)}
                </strong>
              </span>
              <span className="rtx-replay-launch__spec">{tr('Inherited symbol specs')}</span>
              <span className="rtx-replay-launch__spec">{tr('Zero live risk')}</span>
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

  const statusLabel = status === 'selecting'
    ? tr('Select bar')
    : status === 'buffering'
      ? tr('Buffering…')
      : status === 'ended'
        ? tr('Ended')
        : status === 'error'
          ? tr('Error')
          : null;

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

        {/* Compact inline replay status (selecting / buffering / ended / error) */}
        {statusLabel && (
          <div className="ml-2.5 flex items-center gap-2 min-w-0 pt-0.5">
            <span
              className="text-[10.5px] font-medium shrink-0"
              style={{ color: 'var(--text-secondary)' }}
            >
              {statusLabel}
            </span>
          </div>
        )}

        {/* Right utility actions — toolbar padding cleanly clears BottomDock top-right close button */}
        <div className="ml-auto flex items-center gap-1 pr-1 shrink-0">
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
            className="inline-flex h-[20px] items-center gap-1 rounded-[3px] px-1.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-secondary)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
            style={{
              backgroundColor: 'transparent',
              color: tradingAllowed && simPositions.length > 0 ? 'var(--color-loss)' : 'var(--text-secondary)',
              border: '1px solid transparent',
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
            onChange={(event) => handleOrderTypeChange(event.currentTarget.value as SimulatedPendingOrderType)}
            className="h-6 px-1.5 rounded-[3px] text-[11.5px] outline-none cursor-pointer"
            style={inputStyle}
          >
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
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                handlePlacePendingOrder();
              }
            }}
            placeholder={hasQuote && simQuote ? simQuote.bid.toFixed(digits) : '0.00000'}
            className="h-6 w-22 px-1.5 rounded-[3px] font-mono text-[11.5px] tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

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
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                handlePlacePendingOrder();
              }
            }}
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
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                handlePlacePendingOrder();
              }
            }}
            placeholder="—"
            className="h-6 w-20 px-1.5 rounded-[3px] font-mono text-[11.5px] tabular-nums outline-none"
            style={inputStyle}
          />
        </label>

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

      {/* Main Scrollable Table Area (RTX5 TradeTable parity) */}
      <div className="rtx-trade-table-panel flex flex-1 min-h-0 flex-col overflow-hidden">
        <div
          ref={scrollContainerRef}
          onScroll={syncFooterHorizontalScroll}
          className={`rtx-trade-scroll flex flex-1 min-h-0 flex-col ${
            (innerTab === 'positions' && simPositions.length === 0)
            || (innerTab === 'pending' && simPendingOrders.length === 0)
            || (innerTab === 'closed' && simClosedTrades.length === 0)
              ? 'overflow-x-auto overflow-y-hidden'
              : 'overflow-auto'
          } scrollbar-thin scrollbar-thumb-zinc-700`}
        >
          {innerTab === 'positions' && (
            <>
              <table
                ref={tableRef}
                className="rtx-trade-table w-full shrink-0 text-center border-collapse table-fixed"
                style={{
                  minWidth: REPLAY_POSITIONS_TABLE_WIDTH,
                  fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <colgroup>
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.symbol, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.time, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.type, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.volume, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.priceOpen, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.sl, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.tp, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.priceCurrent, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.commission, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.profit, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_POSITIONS_COLS.actions, REPLAY_POSITIONS_TABLE_WIDTH) }} />
                </colgroup>
                <thead className="rtx-trade-table__head sticky top-0 bg-[#17181c] text-[#c9cfdb] z-10 font-normal text-[12px] leading-[18px] uppercase border-y border-zinc-700/70 select-none shadow-[0_1px_0_0_rgba(255,255,255,0.04)]">
                  <tr className="h-[30px]">
                    <th className="pl-4 pr-1.5 py-[3px] text-left font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Symbol')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Time')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Type')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Volume')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Price Open')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('S / L')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('T / P')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Current Price')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Commission')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap">{tr('Profit')}</th>
                    <th className="pl-2.5 pr-4 py-[3px] text-center font-normal whitespace-nowrap">{tr('Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/90 text-[#d8dde8] text-[13px] leading-[19.5px] font-normal">
                  {simPositions.map((pos, index) => {
                    const rowKey = `pos:${pos.id}`;
                    const isSelected = selectedRowKey === rowKey;
                    const ticketLabel = formatSimulatedTicket(pos.id);
                    const sideLabel = pos.side.toLowerCase();
                    const volumeLabel = formatVolumeDisplay(pos.volume);
                    const timeLabel = formatReplayTradeTime(pos.openTimeSec);
                    const openPriceLabel = formatPrice(pos.openPrice, pos.digits);
                    const currentPriceLabel = formatPrice(pos.currentPrice, pos.digits);
                    const stopLossLabel = formatTradeLevel(pos.sl, pos.digits);
                    const takeProfitLabel = formatTradeLevel(pos.tp, pos.digits);
                    const commissionVal = -Math.abs(pos.commission);
                    const commissionLabel = formatAccountAmount(commissionVal, currencyDigits);
                    const profitLabel = formatAccountAmount(pos.unrealizedPnL, currencyDigits);
                    const profitIsPositive = pos.unrealizedPnL >= 0;
                    const isEditingSl = editingLevel?.positionId === pos.id && editingLevel.field === 'sl';
                    const isEditingTp = editingLevel?.positionId === pos.id && editingLevel.field === 'tp';
                    const sameSideDirection = pos.side === 'SELL' ? tr('Sell') : tr('Buy');
                    const oppositeSideDirection = pos.side === 'SELL' ? tr('Buy') : tr('Sell');
                    const reverseTitle = tradingAllowed
                      ? `${tr('Reverse position')} (${tr('Trade')} ${volumeLabel} ${tr('Lots')} ${oppositeSideDirection})`
                      : pausedTooltip;
                    const doubleTitle = tradingAllowed
                      ? `${tr('Double position')} (${tr('Trade')} ${volumeLabel} ${tr('Lots')} ${sameSideDirection})`
                      : pausedTooltip;
                    const closeTitle = tradingAllowed
                      ? tr('Close position {{value0}}', { value0: ticketLabel })
                      : pausedTooltip;

                    return (
                      <tr
                        key={pos.id}
                        data-testid={`replay-pos-row-${pos.id}`}
                        data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                        aria-selected={isSelected}
                        onClick={() => setSelectedRowKey(rowKey)}
                        className={`rtx-trade-row h-[30px] ${isSelected ? 'rtx-trade-row--selected' : ''} transition-colors group cursor-default`}
                      >
                        <td className="pl-4 pr-1.5 py-[2px] border-r border-zinc-800 text-left font-normal text-zinc-100 whitespace-nowrap" title={tr('Symbol: {{value0}}', { value0: pos.symbol })}>
                          <span>{pos.symbol}</span>
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 whitespace-nowrap tabular-nums" title={tr('Open time: {{value0}}', { value0: timeLabel })}>
                          {timeLabel}
                        </td>
                        <td className="rtx-trade-side-cell px-1.5 py-[2px] border-r border-zinc-800 text-center font-normal text-[13px] text-zinc-100" title={tr('Type: {{value0}}', { value0: tr(sideLabel) })}>
                          <div className="flex items-center justify-center">
                            <span>{tr(sideLabel)}</span>
                          </div>
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center font-normal text-zinc-100 tabular-nums" title={tr('Volume: {{value0}} lots', { value0: volumeLabel })}>
                          {volumeLabel}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 tabular-nums" title={tr('Open price: {{value0}}', { value0: openPriceLabel })}>
                          {openPriceLabel}
                        </td>

                        {/* Inline Editable SL */}
                        <td
                          className="rtx-trade-sl-cell px-0 py-[2px] border-r border-zinc-800 text-center tabular-nums"
                          title={tradingAllowed ? `${tr('Stop Loss: {{value0}}', { value0: stopLossLabel })} · ${tr('Edit simulated SL')}` : pausedTooltip}
                        >
                          {isEditingSl && editingLevel ? (
                            <div className="inline-flex items-center justify-center gap-0.5 px-1" onClick={(event) => event.stopPropagation()}>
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
                                className="w-16 h-5 px-1 rounded text-center font-mono text-[11px] outline-none"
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
                            <div className="inline-flex w-full items-center justify-center gap-0.5">
                              <button
                                type="button"
                                disabled={!tradingAllowed}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedRowKey(rowKey);
                                  handleStartEditLevel(pos, 'sl');
                                }}
                                className={`rtx-trade-sl-value cursor-pointer bg-transparent px-1 text-center font-normal disabled:cursor-not-allowed disabled:opacity-60 ${pos.sl !== null && pos.sl > 0 ? 'text-[#ff7676]' : 'text-zinc-100'}`}
                              >
                                {stopLossLabel}
                              </button>
                              {pos.sl !== null && (
                                <button
                                  type="button"
                                  disabled={!tradingAllowed}
                                  title={tradingAllowed ? tr('Clear SL') : pausedTooltip}
                                  aria-label={tr('Clear SL')}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleClearPositionLevel(pos, 'sl');
                                  }}
                                  className="p-0.5 rounded opacity-65 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                  style={{ color: 'var(--text-tertiary)', backgroundColor: 'transparent', border: 'none' }}
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Inline Editable TP */}
                        <td
                          className="rtx-trade-tp-cell px-0 py-[2px] border-r border-zinc-800 text-center tabular-nums"
                          title={tradingAllowed ? `${tr('Take Profit: {{value0}}', { value0: takeProfitLabel })} · ${tr('Edit simulated TP')}` : pausedTooltip}
                        >
                          {isEditingTp && editingLevel ? (
                            <div className="inline-flex items-center justify-center gap-0.5 px-1" onClick={(event) => event.stopPropagation()}>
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
                                className="w-16 h-5 px-1 rounded text-center font-mono text-[11px] outline-none"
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
                            <div className="inline-flex w-full items-center justify-center gap-0.5">
                              <button
                                type="button"
                                disabled={!tradingAllowed}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedRowKey(rowKey);
                                  handleStartEditLevel(pos, 'tp');
                                }}
                                className={`rtx-trade-tp-value cursor-pointer bg-transparent px-1 text-center font-normal disabled:cursor-not-allowed disabled:opacity-60 ${pos.tp !== null && pos.tp > 0 ? 'text-profit' : 'text-zinc-100'}`}
                              >
                                {takeProfitLabel}
                              </button>
                              {pos.tp !== null && (
                                <button
                                  type="button"
                                  disabled={!tradingAllowed}
                                  title={tradingAllowed ? tr('Clear TP') : pausedTooltip}
                                  aria-label={tr('Clear TP')}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleClearPositionLevel(pos, 'tp');
                                  }}
                                  className="p-0.5 rounded opacity-65 hover:opacity-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                  style={{ color: 'var(--text-tertiary)', backgroundColor: 'transparent', border: 'none' }}
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 font-normal tabular-nums" title={tr('Current price: {{value0}}', { value0: currentPriceLabel })}>
                          {currentPriceLabel}
                        </td>
                        <td
                          className={`px-1.5 py-[2px] border-r border-zinc-800 text-center tabular-nums ${commissionVal < 0 ? 'text-[#f87171]' : 'text-zinc-100'}`}
                          title={tr('Commission: {{value0}}', { value0: commissionLabel })}
                        >
                          {commissionLabel}
                        </td>
                        <td
                          className={`px-1.5 py-[2px] text-center font-normal tabular-nums ${profitIsPositive ? 'rtx-trade-profit-value--positive text-profit' : 'rtx-trade-profit-value--negative text-loss'}`}
                          title={`${tr('Profit')}: ${profitLabel}`}
                        >
                          {profitLabel}
                        </td>
                        <td
                          className="pl-2.5 pr-4 py-[2px] text-center whitespace-nowrap"
                          onDoubleClick={(event) => event.stopPropagation()}
                        >
                          <div className="rtx-trade-row-actions flex items-center justify-center gap-[7px]">
                            <button
                              type="button"
                              data-testid={`replay-reverse-pos-${pos.id}`}
                              aria-label={reverseTitle}
                              title={reverseTitle}
                              disabled={!tradingAllowed}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleReversePosition(pos);
                              }}
                              className="rtx-trade-action-button rtx-trade-reverse-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-zinc-100 transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 disabled:cursor-default disabled:opacity-45"
                            >
                              <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M4.5 12.5V7a3.5 3.5 0 0 1 7 0v4.5" />
                                <path d="M9.25 9.5 11.5 11.75 13.75 9.5" />
                              </svg>
                            </button>

                            <button
                              type="button"
                              data-testid={`replay-double-pos-${pos.id}`}
                              aria-label={doubleTitle}
                              title={doubleTitle}
                              disabled={!tradingAllowed}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleDoublePosition(pos);
                              }}
                              className="rtx-trade-action-button rtx-trade-double-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-zinc-100 transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 disabled:cursor-default disabled:opacity-45"
                            >
                              <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M5.5 12.5V3.5" />
                                <path d="M3.5 5.5 5.5 3.5 7.5 5.5" />
                                <path d="M11.5 12.5V3.5" />
                                <path d="M9.5 5.5 11.5 3.5 13.5 5.5" />
                              </svg>
                            </button>

                            <button
                              type="button"
                              data-testid={`replay-close-pos-${pos.id}`}
                              aria-label={closeTitle}
                              title={closeTitle}
                              disabled={!tradingAllowed}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleClosePosition(pos.id);
                              }}
                              className="rtx-trade-action-button rtx-trade-close-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-[13px] font-normal leading-none text-zinc-100 transition-colors hover:border-red-500/70 hover:bg-[#dc2626] hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-red-400 disabled:cursor-default disabled:opacity-45"
                            >
                              <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round">
                                <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                              </svg>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {simPositions.length === 0 && (
                <div
                  className="rtx-trade-empty-state flex flex-1 min-h-0 w-max min-w-full items-center justify-center text-center text-xs italic text-zinc-400"
                  style={{ minWidth: `max(100%, ${REPLAY_POSITIONS_TABLE_WIDTH}px)` }}
                >
                  {tr('No open simulated positions')}
                </div>
              )}
            </>
          )}

          {innerTab === 'pending' && (
            <>
              <table
                ref={tableRef}
                className="rtx-trade-table w-full shrink-0 text-center border-collapse table-fixed"
                style={{
                  minWidth: REPLAY_PENDING_TABLE_WIDTH,
                  fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <colgroup>
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.symbol, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.time, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.type, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.volume, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.price, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.priceCurrent, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.sl, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.tp, REPLAY_PENDING_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_PENDING_COLS.actions, REPLAY_PENDING_TABLE_WIDTH) }} />
                </colgroup>
                <thead className="rtx-trade-table__head sticky top-0 bg-[#17181c] text-[#c9cfdb] z-10 font-normal text-[12px] leading-[18px] uppercase border-y border-zinc-700/70 select-none shadow-[0_1px_0_0_rgba(255,255,255,0.04)]">
                  <tr className="h-[30px]">
                    <th className="pl-4 pr-1.5 py-[3px] text-left font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Symbol')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Time')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Type')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Volume')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Price')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Current Price')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('S / L')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('T / P')}</th>
                    <th className="pl-2.5 pr-4 py-[3px] text-center font-normal whitespace-nowrap">{tr('Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/90 text-[#d8dde8] text-[13px] leading-[19.5px] font-normal">
                  {simPendingOrders.map((order, index) => {
                    const rowKey = `order:${order.id}`;
                    const isSelected = selectedRowKey === rowKey;
                    const isEditing = editingOrder?.orderId === order.id;
                    const currentMarket = simQuote
                      ? (order.side === 'BUY' ? simQuote.ask : simQuote.bid)
                      : null;

                    return (
                      <tr
                        key={order.id}
                        data-testid={`replay-order-row-${order.id}`}
                        data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                        aria-selected={isSelected}
                        onClick={() => setSelectedRowKey(rowKey)}
                        className={`rtx-trade-row h-[30px] ${isSelected ? 'rtx-trade-row--selected' : ''} transition-colors group cursor-default`}
                      >
                        <td className="pl-4 pr-1.5 py-[2px] border-r border-zinc-800 text-left font-normal text-zinc-100 whitespace-nowrap">
                          <span>{order.symbol}</span>
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 whitespace-nowrap tabular-nums">
                          {formatReplayTradeTime(order.createdTimeSec)}
                        </td>
                        <td className="rtx-trade-side-cell px-1.5 py-[2px] border-r border-zinc-800 text-center font-normal text-[13px] text-zinc-100 whitespace-nowrap">
                          {tr(PENDING_TYPE_LABELS[order.type])}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center font-normal text-zinc-100 tabular-nums">
                          {formatVolumeDisplay(order.volume)}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 tabular-nums">
                          {isEditing && editingOrder ? (
                            <input
                              type="text"
                              inputMode="decimal"
                              value={editingOrder.priceDraft}
                              onClick={(event) => event.stopPropagation()}
                              onChange={(event) => setEditingOrder({ ...editingOrder, priceDraft: event.currentTarget.value })}
                              className="w-20 h-5 px-1 rounded text-center font-mono text-[11px] outline-none"
                              style={inputStyle}
                            />
                          ) : (
                            formatPrice(order.price, order.digits)
                          )}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 tabular-nums">
                          {formatPrice(currentMarket, order.digits)}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center tabular-nums">
                          {isEditing && editingOrder ? (
                            <input
                              type="text"
                              inputMode="decimal"
                              value={editingOrder.slDraft}
                              onClick={(event) => event.stopPropagation()}
                              onChange={(event) => setEditingOrder({ ...editingOrder, slDraft: event.currentTarget.value })}
                              className="w-20 h-5 px-1 rounded text-center font-mono text-[11px] outline-none"
                              style={inputStyle}
                            />
                          ) : (
                            <span className={order.sl !== null && order.sl > 0 ? 'text-[#ff7676]' : 'text-zinc-100'}>
                              {formatTradeLevel(order.sl, order.digits)}
                            </span>
                          )}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center tabular-nums">
                          {isEditing && editingOrder ? (
                            <input
                              type="text"
                              inputMode="decimal"
                              value={editingOrder.tpDraft}
                              onClick={(event) => event.stopPropagation()}
                              onChange={(event) => setEditingOrder({ ...editingOrder, tpDraft: event.currentTarget.value })}
                              className="w-20 h-5 px-1 rounded text-center font-mono text-[11px] outline-none"
                              style={inputStyle}
                            />
                          ) : (
                            <span className={order.tp !== null && order.tp > 0 ? 'text-profit' : 'text-zinc-100'}>
                              {formatTradeLevel(order.tp, order.digits)}
                            </span>
                          )}
                        </td>
                        <td className="pl-2.5 pr-4 py-[2px] text-center whitespace-nowrap">
                          <div className="rtx-trade-row-actions flex items-center justify-center gap-[7px]">
                            {isEditing ? (
                              <>
                                <button
                                  type="button"
                                  aria-label={tr('Save pending order')}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleCommitPendingOrder(order);
                                  }}
                                  className="rtx-trade-action-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-profit transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262]"
                                >
                                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={tr('Cancel edit')}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setEditingOrder(null);
                                  }}
                                  className="rtx-trade-action-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-zinc-100 transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262]"
                                >
                                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={!tradingAllowed}
                                  title={tradingAllowed ? tr('Modify pending order') : pausedTooltip}
                                  aria-label={tr('Modify pending order')}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleStartEditPendingOrder(order);
                                  }}
                                  className="rtx-trade-action-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-zinc-100 transition-colors hover:border-zinc-500/70 hover:bg-[#4b5262] hover:text-white disabled:cursor-default disabled:opacity-45"
                                >
                                  <Pencil className="w-3 h-3" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  data-testid={`replay-cancel-order-${order.id}`}
                                  disabled={!tradingAllowed}
                                  aria-label={tradingAllowed ? tr('Cancel simulated pending order') : pausedTooltip}
                                  title={tradingAllowed ? tr('Cancel simulated pending order') : pausedTooltip}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleCancelOrder(order.id);
                                  }}
                                  className="rtx-trade-action-button rtx-trade-close-button flex h-[24px] w-[24px] shrink-0 cursor-default items-center justify-center rounded-[3px] border border-zinc-600/50 bg-[#383d48] text-[13px] font-normal leading-none text-zinc-100 transition-colors hover:border-red-500/70 hover:bg-[#dc2626] hover:text-white disabled:cursor-default disabled:opacity-45"
                                >
                                  <svg width="16" height="16" viewBox="0 0 16 16" shapeRendering="geometricPrecision" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round">
                                    <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                                  </svg>
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {simPendingOrders.length === 0 && (
                <div
                  className="rtx-trade-empty-state flex flex-1 min-h-0 w-max min-w-full items-center justify-center text-center text-xs italic text-zinc-400"
                  style={{ minWidth: `max(100%, ${REPLAY_PENDING_TABLE_WIDTH}px)` }}
                >
                  {tr('No simulated pending orders')}
                </div>
              )}
            </>
          )}

          {innerTab === 'closed' && (
            <>
              <table
                ref={tableRef}
                className="rtx-trade-table w-full shrink-0 text-center border-collapse table-fixed"
                style={{
                  minWidth: REPLAY_CLOSED_TABLE_WIDTH,
                  fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <colgroup>
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.symbol, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.openTime, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.type, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.volume, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.priceOpen, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.closeTime, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.priceClose, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.reason, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.commission, REPLAY_CLOSED_TABLE_WIDTH) }} />
                  <col style={{ width: toColPercent(REPLAY_CLOSED_COLS.profit, REPLAY_CLOSED_TABLE_WIDTH) }} />
                </colgroup>
                <thead className="rtx-trade-table__head sticky top-0 bg-[#17181c] text-[#c9cfdb] z-10 font-normal text-[12px] leading-[18px] uppercase border-y border-zinc-700/70 select-none shadow-[0_1px_0_0_rgba(255,255,255,0.04)]">
                  <tr className="h-[30px]">
                    <th className="pl-4 pr-1.5 py-[3px] text-left font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Symbol')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Open Time')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Type')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Volume')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Price Open')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Close Time')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Price Close')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Reason')}</th>
                    <th className="px-1.5 py-[3px] text-center font-normal whitespace-nowrap border-r border-zinc-700/70">{tr('Commission')}</th>
                    <th className="pl-1.5 pr-4 py-[3px] text-center font-normal whitespace-nowrap">{tr('Profit')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/90 text-[#d8dde8] text-[13px] leading-[19.5px] font-normal">
                  {simClosedTrades.map((trade, index) => {
                    const rowKey = `closed:${trade.id}`;
                    const isSelected = selectedRowKey === rowKey;
                    const sideLabel = trade.side.toLowerCase();
                    const commissionVal = -Math.abs(trade.commission);
                    const profitIsPositive = trade.realizedPnL >= 0;

                    return (
                      <tr
                        key={trade.id}
                        data-testid={`replay-closed-row-${trade.id}`}
                        data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                        aria-selected={isSelected}
                        onClick={() => setSelectedRowKey(rowKey)}
                        className={`rtx-trade-row h-[30px] ${isSelected ? 'rtx-trade-row--selected' : ''} transition-colors group cursor-default`}
                      >
                        <td className="pl-4 pr-1.5 py-[2px] border-r border-zinc-800 text-left font-normal text-zinc-100 whitespace-nowrap">
                          <span>{trade.symbol}</span>
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 whitespace-nowrap tabular-nums">
                          {formatReplayTradeTime(trade.openTimeSec)}
                        </td>
                        <td className="rtx-trade-side-cell px-1.5 py-[2px] border-r border-zinc-800 text-center font-normal text-[13px] text-zinc-100">
                          <div className="flex items-center justify-center">
                            <span>{tr(sideLabel)}</span>
                          </div>
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center font-normal text-zinc-100 tabular-nums">
                          {formatVolumeDisplay(trade.volume)}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 tabular-nums">
                          {formatPrice(trade.openPrice, trade.digits)}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 whitespace-nowrap tabular-nums">
                          {formatReplayTradeTime(trade.closeTimeSec)}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 tabular-nums">
                          {formatPrice(trade.closePrice, trade.digits)}
                        </td>
                        <td className="px-1.5 py-[2px] border-r border-zinc-800 text-center text-zinc-100 whitespace-nowrap">
                          {tr(CLOSE_REASON_LABELS[trade.closeReason])}
                        </td>
                        <td className={`px-1.5 py-[2px] border-r border-zinc-800 text-center tabular-nums ${commissionVal < 0 ? 'text-[#f87171]' : 'text-zinc-100'}`}>
                          {formatAccountAmount(commissionVal, currencyDigits)}
                        </td>
                        <td className={`pl-1.5 pr-4 py-[2px] text-center font-normal tabular-nums ${profitIsPositive ? 'rtx-trade-profit-value--positive text-profit' : 'rtx-trade-profit-value--negative text-loss'}`}>
                          {formatAccountAmount(trade.realizedPnL, currencyDigits)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {simClosedTrades.length === 0 && (
                <div
                  className="rtx-trade-empty-state flex flex-1 min-h-0 w-max min-w-full items-center justify-center text-center text-xs italic text-zinc-400"
                  style={{ minWidth: `max(100%, ${REPLAY_CLOSED_TABLE_WIDTH}px)` }}
                >
                  {tr('No closed simulated trades yet')}
                </div>
              )}
            </>
          )}
        </div>

        {/* Bottom Simulated Account Metrics Footer (exact RTX5 TradeTableFooter parity) */}
        <div
          ref={footerScrollRef}
          data-testid="replay-account-metrics-footer"
          className="rtx-trade-footer z-10 shrink-0 overflow-hidden bg-[#191a1e] border-t border-zinc-700 w-full text-[13px] font-normal text-zinc-300 tabular-nums"
        >
          <div
            className="rtx-trade-footer-inner flex w-max min-w-full items-center py-1"
            style={{
              minWidth: innerTab === 'positions'
                ? `max(100%, ${REPLAY_POSITIONS_TABLE_WIDTH}px)`
                : '100%',
            }}
          >
            <div className="rtx-trade-footer-metrics flex min-w-0 items-center gap-3 px-1.5">
              <span
                className="rtx-trade-footer-metric"
                title={`${tr('Balance')}: ${formatAccountAmount(balanceVal, currencyDigits)} ${currency}`}
              >
                <span className="rtx-trade-metric-label text-zinc-500">{tr('Balance')}</span>
                <span>{formatAccountAmount(balanceVal, currencyDigits)}</span>
              </span>
              <span
                className="rtx-trade-footer-metric"
                title={`${tr('Equity')}: ${formatAccountAmount(equityVal, currencyDigits)} ${currency}`}
              >
                <span className="rtx-trade-metric-label text-zinc-500">{tr('Equity')}</span>
                <span>{formatAccountAmount(equityVal, currencyDigits)}</span>
              </span>
              <span
                className="rtx-trade-footer-metric"
                title={`${tr('Margin')}: ${formatAccountAmount(marginVal, currencyDigits)} ${currency}`}
              >
                <span className="rtx-trade-metric-label text-zinc-500">{tr('Margin')}</span>
                <span>{formatAccountAmount(marginVal, currencyDigits)}</span>
              </span>
              <span
                className="rtx-trade-footer-metric"
                title={`${tr('Free margin')}: ${formatAccountAmount(freeMarginVal, currencyDigits)} ${currency}`}
              >
                <span className="rtx-trade-metric-label text-zinc-500">{tr('Free margin')}</span>
                <span>{formatAccountAmount(freeMarginVal, currencyDigits)}</span>
              </span>
              <span
                className="rtx-trade-footer-metric"
                title={`${tr('Level')}: ${marginLevelVal !== null ? `${marginLevelVal.toFixed(2)}%` : '0.00%'}`}
              >
                <span className="rtx-trade-metric-label text-zinc-500">{tr('Level')}</span>
                <span>{marginLevelVal !== null ? `${marginLevelVal.toFixed(2)}%` : '0.00%'}</span>
              </span>
              {maxDdVal > 0 && (
                <span
                  className="rtx-trade-footer-metric"
                  title={`${tr('Max DD')}: -${formatAccountAmount(maxDdVal, currencyDigits)} ${currency} (${maxDdPctVal.toFixed(2)}%)`}
                >
                  <span className="rtx-trade-metric-label text-zinc-500">{tr('Max DD')}</span>
                  <span className="text-loss">
                    -{formatAccountAmount(maxDdVal, currencyDigits)} ({maxDdPctVal.toFixed(2)}%)
                  </span>
                </span>
              )}
            </div>
            <div className="min-w-2 flex-1" />
            <span
              className={`rtx-trade-footer-floating ${innerTab === 'positions' ? 'rtx-trade-footer-floating--profit justify-center' : 'justify-end pr-3'} inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-center font-normal leading-none ${
                floatingPnLVal > 0 ? 'text-profit' : floatingPnLVal < 0 ? 'text-loss' : 'text-zinc-100'
              }`}
              style={innerTab === 'positions'
                ? { width: REPLAY_FOOTER_PROFIT_WIDTH, flex: `0 0 ${REPLAY_FOOTER_PROFIT_WIDTH}` }
                : undefined}
              title={tr('Floating P/L: {{value0}} {{value1}}', {
                value0: formatAccountAmount(floatingPnLVal, currencyDigits),
                value1: currency,
              })}
            >
              <span>{formatAccountAmount(floatingPnLVal, currencyDigits)}</span>
              <span className="rtx-trade-footer-currency">{currency}</span>
            </span>
            {innerTab === 'positions' && (
              <span
                className="rtx-trade-footer-close-spacer shrink-0"
                style={{ width: REPLAY_FOOTER_ACTIONS_WIDTH, flex: `0 0 ${REPLAY_FOOTER_ACTIONS_WIDTH}` }}
                aria-hidden="true"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ReplayTradingTab;
