import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getStoredAccountLogin } from '../../../api/tradeGateway';
import { ContextMenu, type ContextMenuItemConfig } from '../../../components/ui/ContextMenu';
import { Icon } from '../../../components/ui/Icon';
import { useUiTranslation } from '../../../hooks/useUiTranslation';
import { useBrokerAccountSessionScope } from '../../../hooks/useBrokerAccountSessionScope';
import { useDialogFocusScope } from '../../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../../hooks/useDraggableSheet';
import { useChartSettingsStore } from '../../../store/useChartSettingsStore';
import { useAppStore, type Trade } from '../../../store/useAppStore';
import { formatPrice, resolveSpecDigits } from '../../../utils/symbolUtils';
import { lookupStoreCatalogPriceDigits, resolveMarketWatchPriceDigits } from '../../../components/market-watch/marketWatchPanelModel';
import { safeReadBoolean, safeReadJson, safeReadString } from '../preferences';
import {
  readSessionJson,
  readSessionString,
  SESSION_VIEW_KEYS,
  subscribeWorkspaceViewReset,
  writeSessionJson,
  writeSessionString,
} from '../../../services/sessionViewState';
import { escapeHtml } from '../reporting';
import { normalizeTradeSymbol } from '../sessionScope';
import {
  COPYABLE_CELL_CLASS,
  handleCopyableCellContextMenu,
  isCopyableCellValue,
  stopCopyableCellDoubleClick,
} from '../ticketSelection';
import {
  createDefaultHistoryCustomPeriod,
  getHistoryPeriodStart,
  getHistoryRowTime,
  HISTORY_PERIOD_LABELS,
  HISTORY_PERIOD_PRESETS,
  parseLocalDateBoundary,
  type HistoryCustomPeriod,
  type HistoryPeriodFilter,
} from './historyFilters';
import { useHistoryDataController } from './useHistoryDataController';
import { useHistoryVirtualWindow } from './useHistoryVirtualWindow';
import { calculateHistoryFinancialSummary } from './historyFinancialSummary';
import type { HistoryBalanceOperation } from './balanceHistory';
import './history-summary.css';
import './history-status.css';
import {
  DEFAULT_HISTORY_COLUMNS,
  getHistoryStatusBadgeClass,
  HISTORY_AUTO_ARRANGE_STORAGE_KEY,
  HISTORY_COLUMN_DEFS,
  HISTORY_COLUMN_STORAGE_KEY,
  HISTORY_GRID_STORAGE_KEY,
  HISTORY_SHOW_MILLISECONDS_STORAGE_KEY,
  HISTORY_SHOW_ON_CHARTS_AUTO_UPDATE_STORAGE_KEY,
  HISTORY_VOLUME_MODE_STORAGE_KEY,
  isCanceledDeal,
  resolveHistoryDealDirection,
  resolveHistoryRowProfit,
  resolveHistoryRowStatus,
  resolveHistoryRowTypeLabel,
  type HistoryColumnKey,
  type HistoryColumnVisibility,
  type HistoryContextMenuState,
  type HistorySymbolFilter,
  type HistoryViewMode,
  type HistoryVolumeMode,
} from './historyTabModel';

type HistoryTabProps = {
    active?: boolean;
    formatMoney: (value: number | undefined | null) => string;
    instrumentCatalog?: readonly unknown[];
    accountBalance?: number | null;
};

type HistoryTableRow =
    | { kind: 'trade'; trade: Trade; sortTime: number; sortId: number; key: string }
    | { kind: 'balance'; operation: HistoryBalanceOperation; sortTime: number; sortId: number; key: string };

type IndexedHistoryTrade = {
    trade: Trade;
    openTimeMs: number;
    closeTimeMs: number;
    sortTime: number;
    sortId: number;
    normalizedSymbol: string;
    trimmedSymbol: string;
    isOrderRow: boolean;
    key: string;
    tradeRow: Extract<HistoryTableRow, { kind: 'trade' }>;
};

const fastCompareDesc = (left: { sortTime: number; sortId: number; key: string }, right: { sortTime: number; sortId: number; key: string }): number => {
    const timeDiff = right.sortTime - left.sortTime;
    if (timeDiff !== 0) return timeDiff;
    if (right.sortId !== left.sortId) return right.sortId - left.sortId;
    return right.key === left.key ? 0 : right.key > left.key ? 1 : -1;
};

const TIMESTAMP_FORMAT_CACHE_MAX = 2000;
const formattedTsCache = new Map<string, string>();
const formattedBalanceTsCache = new Map<string, string>();

const pad2 = (value: number): string => (value >= 0 && value < 10 ? `0${value}` : String(value));
const pad3 = (value: number): string => (
    value >= 0 && value < 10 ? `00${value}` : value >= 10 && value < 100 ? `0${value}` : String(value)
);

const formatDateTimestamp = (date: Date, showMilliseconds: boolean): string => {
    const milliseconds = showMilliseconds ? `.${pad3(date.getMilliseconds())}` : '';
    return `${date.getFullYear()}.${pad2(date.getMonth() + 1)}.${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}${milliseconds}`;
};

const setBoundedCacheEntry = (cache: Map<string, string>, key: string, value: string): void => {
    if (cache.size >= TIMESTAMP_FORMAT_CACHE_MAX) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, value);
};

const SUMMARY_TRAILING_COLUMN_KEYS: readonly HistoryColumnKey[] = [
    'commission',
    'swap',
    'fee',
    'changePercent',
    'magicNumber',
    'comment',
];

const HISTORY_COL_WIDTHS = {
    openTime: 150,
    openTimeMs: 174,
    symbol: 84,
    ticket: 90,
    type: 84,
    direction: 82,
    volume: 74,
    openPrice: 90,
    sl: 74,
    tp: 74,
    closeTime: 150,
    closeTimeMs: 174,
    closePrice: 90,
    status: 84,
    marketValue: 110,
    commission: 92,
    swap: 72,
    fee: 72,
    profit: 100,
    changePercent: 88,
    magicNumber: 108,
    comment: 136,
} as const;

const buildTradeRowKey = (activeScopeKey: string, trade: Trade): string => (
    `${activeScopeKey}:${trade.historySource ?? trade.type}:${trade.entry ?? ''}:${trade.side ?? ''}:${trade.volume ?? ''}:${trade.openPrice ?? ''}:${trade.closePrice ?? ''}:${trade.positionId ?? ''}:${trade.dealTicket ?? ''}:${trade.orderTicket ?? ''}:${trade.id}:${trade.openTime}:${trade.closeTime ?? ''}`
);

const indexHistoryTrades = (
    trades: readonly Trade[],
    activeScopeKey: string,
    mode: HistoryViewMode,
): IndexedHistoryTrade[] => {
    const indexed = trades.map((trade): IndexedHistoryTrade => {
        const openTimeMs = trade.openTime ? Date.parse(trade.openTime) : Number.NaN;
        const closeTimeMs = trade.closeTime ? Date.parse(trade.closeTime) : Number.NaN;
        const sortTime = Number.isFinite(closeTimeMs)
            ? closeTimeMs
            : (Number.isFinite(openTimeMs) ? openTimeMs : 0);
        const rawTicket = mode === 'positions'
            ? (trade.positionId ?? trade.id)
            : trade.historySource === 'deal'
                ? (trade.dealTicket ?? trade.id)
                : trade.historySource === 'order'
                    ? (trade.orderTicket ?? trade.id)
                    : trade.id;
        const numericTicket = Number(rawTicket);
        const sortId = Number.isFinite(numericTicket) ? numericTicket : 0;
        const key = buildTradeRowKey(activeScopeKey, trade);
        const trimmedSymbol = String(trade.symbol ?? '').trim();
        return {
            trade,
            openTimeMs,
            closeTimeMs,
            sortTime,
            sortId,
            normalizedSymbol: normalizeTradeSymbol(trimmedSymbol),
            trimmedSymbol,
            isOrderRow: mode === 'orders' || (mode === 'orders-and-deals' && trade.historySource === 'order'),
            key,
            tradeRow: {
                kind: 'trade',
                trade,
                key,
                sortTime,
                sortId,
            },
        };
    });
    indexed.sort(fastCompareDesc);
    return indexed;
};

const HISTORY_VIEW_MODES: readonly HistoryViewMode[] = ['positions', 'deals', 'orders', 'orders-and-deals'];
const HISTORY_PERIOD_FILTERS: readonly HistoryPeriodFilter[] = [
    'today',
    'last-hour',
    'last-three-hours',
    'last-six-hours',
    'last-twelve-hours',
    'last-24-hours',
    'last-three-days',
    'last-seven-days',
    'last-fourteen-days',
    'last-thirty-days',
    'last-month',
    'last-three-months',
    'last-six-months',
    'all',
    'custom',
];

const readPersistedHistorySymbolFilter = (): HistorySymbolFilter => {
    const parsed = readSessionJson<unknown>(SESSION_VIEW_KEYS.historySymbolFilter, null);
    if (parsed && typeof parsed === 'object') {
        const record = parsed as { mode?: unknown; symbol?: unknown };
        if (record.mode === 'symbol' && typeof record.symbol === 'string' && record.symbol.trim()) {
            return { mode: 'symbol', symbol: record.symbol };
        }
    }
    return { mode: 'all' };
};

const readPersistedHistoryCustomPeriod = (): HistoryCustomPeriod => {
    const fallback = createDefaultHistoryCustomPeriod();
    const parsed = readSessionJson<unknown>(SESSION_VIEW_KEYS.historyCustomPeriod, null);
    if (parsed && typeof parsed === 'object') {
        const record = parsed as { from?: unknown; to?: unknown };
        if (typeof record.from === 'string' && typeof record.to === 'string' && record.from && record.to) {
            return { from: record.from, to: record.to };
        }
    }
    return fallback;
};

const isRawBalanceDeal = (trade: Trade): boolean => {
    const normalized = String(trade.dealType || trade.side || trade.type || '').trim().toLowerCase()
        .replace(/^deal_(?:type_)?/, '')
        .replace(/[\s-]+/g, '_');
    return normalized === 'balance' || normalized === 'deposit' || normalized === 'withdrawal';
};

const formatBalanceStatus = (status?: string): { label: string; toneClass: string; isNonCompleted: boolean } => {
    const normalized = (status ?? 'completed').trim().toLowerCase();
    if (normalized === 'rejected' || normalized === 'failed' || normalized === 'cancelled' || normalized === 'canceled') {
        return {
            label: normalized.charAt(0).toUpperCase() + normalized.slice(1),
            toneClass: 'text-loss',
            isNonCompleted: true,
        };
    }
    if (normalized === 'pending' || normalized === 'processing' || normalized === 'requested' || normalized === 'queued') {
        return {
            label: normalized.charAt(0).toUpperCase() + normalized.slice(1),
            toneClass: 'text-amber-300',
            isNonCompleted: true,
        };
    }
    return {
        label: normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'Completed',
        toneClass: 'text-profit',
        isNonCompleted: false,
    };
};

const formatBalanceNote = (operation: HistoryBalanceOperation): string => (
    operation.method && operation.comment && operation.method !== operation.comment
        ? `${operation.method} — ${operation.comment}`
        : (operation.method || operation.comment || '-')
);

export function HistoryTab({ active = true, formatMoney, instrumentCatalog = [], accountBalance = null }: HistoryTabProps) {
    const tr = useUiTranslation();
    const accountId = useAppStore((state) => state.accountId);
    const isAuthenticated = useAppStore((state) => state.isAuthenticated);
    const committedSessionScope = useBrokerAccountSessionScope();
    const activeChartSymbol = useAppStore((state) => state.selectedSymbol);
    const activeLogin = accountId
        ? Number.parseInt(String(accountId), 10)
        : (isAuthenticated ? Number.parseInt(String(getStoredAccountLogin() ?? ''), 10) : Number.NaN);
    const activeScopeKey = committedSessionScope;
    const {
        historyData,
        historyLoadedAt,
        loading,
        balanceLoading,
        ordersPending,
        dealsPending,
        error,
        sessionResetVersion,
        fetchHistory,
        financialDealsAvailable,
        balanceHistory,
        balanceHistoryError,
    } = useHistoryDataController(activeLogin, activeScopeKey, {
        liveWithdrawalSync: true,
    });
    const [historyView, setHistoryView] = useState<HistoryViewMode>(() => (
        readSessionString(SESSION_VIEW_KEYS.historyView, HISTORY_VIEW_MODES, 'positions')
    ));
    const [periodFilter, setPeriodFilter] = useState<HistoryPeriodFilter>(() => (
        readSessionString(SESSION_VIEW_KEYS.historyPeriod, HISTORY_PERIOD_FILTERS, 'all')
    ));
    const [symbolFilter, setSymbolFilter] = useState<HistorySymbolFilter>(readPersistedHistorySymbolFilter);
    const [customPeriod, setCustomPeriod] = useState<HistoryCustomPeriod>(readPersistedHistoryCustomPeriod);
    const [customPeriodDraft, setCustomPeriodDraft] = useState<HistoryCustomPeriod>(readPersistedHistoryCustomPeriod);
    useEffect(() => {
        writeSessionString(SESSION_VIEW_KEYS.historyView, historyView);
    }, [historyView]);
    useEffect(() => {
        writeSessionString(SESSION_VIEW_KEYS.historyPeriod, periodFilter);
    }, [periodFilter]);
    useEffect(() => {
        writeSessionJson(SESSION_VIEW_KEYS.historySymbolFilter, symbolFilter);
    }, [symbolFilter]);
    useEffect(() => {
        writeSessionJson(SESSION_VIEW_KEYS.historyCustomPeriod, customPeriod);
    }, [customPeriod]);
    useEffect(() => subscribeWorkspaceViewReset(() => {
        const defaults = createDefaultHistoryCustomPeriod();
        setHistoryView('positions');
        setPeriodFilter('all');
        setSymbolFilter({ mode: 'all' });
        setCustomPeriod(defaults);
        setCustomPeriodDraft(defaults);
    }), []);
    const [customPeriodDialogOpen, setCustomPeriodDialogOpen] = useState(false);
    const customPeriodDialogRef = useRef<HTMLFormElement>(null);
    useDialogFocusScope({
        isOpen: customPeriodDialogOpen,
        dialogRef: customPeriodDialogRef,
        onClose: () => setCustomPeriodDialogOpen(false),
    });
    const customPeriodDrag = useDraggableSheet({
        isOpen: customPeriodDialogOpen,
        elementRef: customPeriodDialogRef,
    });
    const [customPeriodError, setCustomPeriodError] = useState<string | null>(null);
    const [historyContextMenu, setHistoryContextMenu] = useState<HistoryContextMenuState | null>(null);
    const [selectedTradeKey, setSelectedTradeKey] = useState<string | null>(null);
    const [columnVisibility, setColumnVisibility] = useState<HistoryColumnVisibility>(() => (
        safeReadJson(HISTORY_COLUMN_STORAGE_KEY, DEFAULT_HISTORY_COLUMNS)
    ));
    const [volumeMode, setVolumeMode] = useState<HistoryVolumeMode>(() => (
        safeReadString(HISTORY_VOLUME_MODE_STORAGE_KEY, ['lots', 'amounts'] as const, 'lots')
    ));
    const [showMilliseconds, setShowMilliseconds] = useState(() => (
        safeReadBoolean(HISTORY_SHOW_MILLISECONDS_STORAGE_KEY, false)
    ));
    const [autoArrange, setAutoArrange] = useState(() => (
        safeReadBoolean(HISTORY_AUTO_ARRANGE_STORAGE_KEY, true)
    ));
    const [showGrid, setShowGrid] = useState(() => (
        safeReadBoolean(HISTORY_GRID_STORAGE_KEY, true)
    ));
    const [showOnChartsAutoUpdate, setShowOnChartsAutoUpdate] = useState(() => (
        safeReadBoolean(HISTORY_SHOW_ON_CHARTS_AUTO_UPDATE_STORAGE_KEY, true)
    ));
    const [isLightSkin, setIsLightSkin] = useState(false);
    const [filterNow, setFilterNow] = useState(Date.now);
    useEffect(() => {
        if (!active || periodFilter === 'all' || periodFilter === 'custom') return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- resyncs current cutoff timestamp immediately when switching back to History tab
        setFilterNow(Date.now());
        const timer = window.setInterval(() => setFilterNow(Date.now()), 60_000);
        return () => window.clearInterval(timer);
    }, [active, periodFilter]);
    const selectPeriod = useCallback((period: HistoryPeriodFilter) => {
        setFilterNow(Date.now());
        setPeriodFilter(period);
    }, []);
    const periodRange = useMemo(() => {
        const now = Math.max(filterNow, historyLoadedAt);
        return {
            start: periodFilter === 'custom' ? parseLocalDateBoundary(customPeriod.from, false)
                : getHistoryPeriodStart(periodFilter, now),
            end: periodFilter === 'custom' ? parseLocalDateBoundary(customPeriod.to, true) : now,
        };
    }, [customPeriod, filterNow, historyLoadedAt, periodFilter]);

    useEffect(() => {
        if (sessionResetVersion === 0) return;
        // A broker-session reset intentionally resets all locally selected History controls.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setHistoryContextMenu(null);
        setSelectedTradeKey(null);
        setHistoryView('positions');
        setSymbolFilter({ mode: 'all' });
        setPeriodFilter('all');
    }, [sessionResetVersion]);
    useEffect(() => {
        const root = document.documentElement;
        const check = () => setIsLightSkin(root.classList.contains('rtx-skin-untitled-light'));
        check();
        const observer = new MutationObserver(check);
        observer.observe(root, { attributes: true, attributeFilter: ['class'] });
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        window.localStorage.setItem(HISTORY_COLUMN_STORAGE_KEY, JSON.stringify(columnVisibility));
    }, [columnVisibility]);
    useEffect(() => {
        window.localStorage.setItem(HISTORY_VOLUME_MODE_STORAGE_KEY, volumeMode);
    }, [volumeMode]);
    useEffect(() => {
        window.localStorage.setItem(HISTORY_SHOW_MILLISECONDS_STORAGE_KEY, String(showMilliseconds));
    }, [showMilliseconds]);
    useEffect(() => {
        window.localStorage.setItem(HISTORY_AUTO_ARRANGE_STORAGE_KEY, String(autoArrange));
    }, [autoArrange]);
    useEffect(() => {
        window.localStorage.setItem(HISTORY_GRID_STORAGE_KEY, String(showGrid));
    }, [showGrid]);
    useEffect(() => {
        window.localStorage.setItem(HISTORY_SHOW_ON_CHARTS_AUTO_UPDATE_STORAGE_KEY, String(showOnChartsAutoUpdate));
    }, [showOnChartsAutoUpdate]);

    const visibleOrderHistoryRows = useMemo(
        () => historyData.orders.filter((order) => (
            resolveHistoryRowStatus(order) !== 'REJECTED'
            && !order.placementErrorCode
            && !order.placementErrorMessage
        )),
        [historyData.orders],
    );

    const visibleDealRows = useMemo(() => (
        balanceHistory === null
            ? historyData.deals
            : historyData.deals.filter((deal) => !isRawBalanceDeal(deal))
    ), [balanceHistory, historyData.deals]);

    const indexedPositions = useMemo(
        () => indexHistoryTrades(historyData.positions, activeScopeKey, 'positions'),
        [activeScopeKey, historyData.positions],
    );

    const indexedViewRows = useMemo(() => {
        if (historyView === 'positions') {
            return indexedPositions.filter((entry) => !isCanceledDeal(entry.trade));
        }
        const rows = historyView === 'deals'
            ? visibleDealRows
            : historyView === 'orders'
                ? visibleOrderHistoryRows
                : [...visibleOrderHistoryRows, ...visibleDealRows];
        return indexHistoryTrades(rows, activeScopeKey, historyView);
    }, [activeScopeKey, historyView, indexedPositions, visibleDealRows, visibleOrderHistoryRows]);

    const indexedFinancialDeals = useMemo(() => {
        let allDealTimesAvailable = true;
        let oldestDealTimeMs = Number.POSITIVE_INFINITY;
        const entries: Array<{ deal: Trade; timeMs: number; normalizedSymbol: string }> = new Array(historyData.deals.length);
        for (let i = 0; i < historyData.deals.length; i += 1) {
            const deal = historyData.deals[i];
            const timeMs = getHistoryRowTime(deal);
            if (!(timeMs > 0)) {
                allDealTimesAvailable = false;
            } else if (timeMs < oldestDealTimeMs) {
                oldestDealTimeMs = timeMs;
            }
            entries[i] = {
                deal,
                timeMs,
                normalizedSymbol: normalizeTradeSymbol(deal.symbol),
            };
        }
        return {
            entries,
            allDealTimesAvailable,
            oldestDealTimeMs: Number.isFinite(oldestDealTimeMs) ? oldestDealTimeMs : null,
        };
    }, [historyData.deals]);

    const availableSymbols = useMemo(() => {
        const symbols = new Map<string, string>();
        const collectSymbols = (trades: readonly Trade[]) => {
            for (let i = 0; i < trades.length; i += 1) {
                const display = String(trades[i].symbol ?? '').trim();
                const normalized = normalizeTradeSymbol(display);
                if (normalized && !symbols.has(normalized)) symbols.set(normalized, display || normalized);
            }
        };
        collectSymbols(historyData.positions);
        collectSymbols(historyData.deals);
        collectSymbols(visibleOrderHistoryRows);
        return Array.from(symbols.entries())
            .sort((left, right) => left[0].localeCompare(right[0]))
            .map(([normalized, display]) => ({ normalized, display }));
    }, [historyData.deals, historyData.positions, visibleOrderHistoryRows]);

    const { contractSizeBySymbol, digitsBySymbol } = useMemo(() => {
        const sizes = new Map<string, number>();
        const digitsMap = new Map<string, number>();
        instrumentCatalog.forEach((instrument) => {
            if (!instrument || typeof instrument !== 'object') return;
            const record = instrument as Record<string, unknown>;
            const specification = record.brokerSpecification && typeof record.brokerSpecification === 'object'
                ? record.brokerSpecification as Record<string, unknown>
                : {};
            const symbol = normalizeTradeSymbol(record.symbol ?? record.name ?? specification.symbol);
            const size = Number(record.contractSize ?? record.contract_size ?? specification.contract_size ?? specification.contractSize);
            if (symbol && Number.isFinite(size) && size > 0) sizes.set(symbol, size);
            const resolvedDigits = resolveSpecDigits(record.digits, specification.digits);
            if (symbol && resolvedDigits !== null && !digitsMap.has(symbol)) {
                digitsMap.set(symbol, resolvedDigits);
            }
        });
        return { contractSizeBySymbol: sizes, digitsBySymbol: digitsMap };
    }, [instrumentCatalog]);

    const currentSymbol = normalizeTradeSymbol(activeChartSymbol);
    const selectedFilterSymbol = useMemo(() => (
        symbolFilter.mode === 'current'
            ? currentSymbol
            : symbolFilter.mode === 'symbol'
                ? normalizeTradeSymbol(symbolFilter.symbol)
                : ''
    ), [currentSymbol, symbolFilter]);

    const matchesIndexedHistoryFilters = useCallback((entry: IndexedHistoryTrade, forcePositionTimes = false) => {
        if (symbolFilter.mode !== 'all' && (!selectedFilterSymbol || entry.normalizedSymbol !== selectedFilterSymbol)) {
            return false;
        }
        if (periodFilter === 'all') return true;
        const { start, end } = periodRange;
        if (periodFilter === 'custom') {
            if (start === null || end === null) return false;
            if (entry.isOrderRow && !forcePositionTimes) {
                return Number.isFinite(entry.openTimeMs) && entry.openTimeMs >= start && entry.openTimeMs <= end;
            }
            return (
                (Number.isFinite(entry.openTimeMs) && entry.openTimeMs >= start && entry.openTimeMs <= end)
                || (Number.isFinite(entry.closeTimeMs) && entry.closeTimeMs >= start && entry.closeTimeMs <= end)
            );
        }
        if (start === null) return true;
        if (end === null) return false;
        if (entry.isOrderRow && !forcePositionTimes) {
            return Number.isFinite(entry.openTimeMs) && entry.openTimeMs >= start && entry.openTimeMs <= end;
        }
        return (
            (Number.isFinite(entry.openTimeMs) && entry.openTimeMs >= start && entry.openTimeMs <= end)
            || (Number.isFinite(entry.closeTimeMs) && entry.closeTimeMs >= start && entry.closeTimeMs <= end)
        );
    }, [periodFilter, periodRange, selectedFilterSymbol, symbolFilter.mode]);

    const filteredIndexedTradeRows = useMemo(
        () => indexedViewRows.filter((entry) => matchesIndexedHistoryFilters(entry)),
        [indexedViewRows, matchesIndexedHistoryFilters],
    );

    const filteredPositionHistory = useMemo(
        () => indexedPositions
            .filter((entry) => matchesIndexedHistoryFilters(entry, true))
            .map((entry) => entry.trade),
        [indexedPositions, matchesIndexedHistoryFilters],
    );

    const filteredBalanceOperations = useMemo(() => {
        if (historyView === 'orders' || symbolFilter.mode !== 'all') return [];
        const { start, end } = periodRange;
        return (balanceHistory ?? []).filter((operation) => {
            if (operation.type !== 'deposit' && operation.type !== 'withdrawal') return false;
            if (periodFilter === 'all') return true;
            return (
                operation.time !== null
                && end !== null
                && (start === null || operation.time >= start)
                && operation.time <= end
            );
        });
    }, [balanceHistory, historyView, periodFilter, periodRange, symbolFilter.mode]);

    const getTradeKey = useCallback(
        (trade: Trade) => buildTradeRowKey(activeScopeKey, trade),
        [activeScopeKey],
    );

    const { filteredRows, filteredRowKeySet } = useMemo<{
        filteredRows: HistoryTableRow[];
        filteredRowKeySet: Set<string>;
    }>(() => {
        const tradeRows: HistoryTableRow[] = filteredIndexedTradeRows.map((entry) => entry.tradeRow);
        let mergedRows: HistoryTableRow[];
        if (filteredBalanceOperations.length === 0) {
            mergedRows = tradeRows;
        } else {
            const balanceRows: HistoryTableRow[] = filteredBalanceOperations.map((operation) => {
                const numericId = Number(operation.id);
                return {
                    kind: 'balance',
                    operation,
                    key: `${activeScopeKey}:balance:${operation.type}:${operation.id}:${operation.time ?? 'na'}`,
                    sortTime: operation.time ?? 0,
                    sortId: Number.isFinite(numericId) ? numericId : 0,
                };
            });
            balanceRows.sort(fastCompareDesc);
            mergedRows = new Array<HistoryTableRow>(tradeRows.length + balanceRows.length);
            let tradeIndex = 0;
            let balanceIndex = 0;
            let outIndex = 0;
            while (tradeIndex < tradeRows.length && balanceIndex < balanceRows.length) {
                if (fastCompareDesc(tradeRows[tradeIndex], balanceRows[balanceIndex]) <= 0) {
                    mergedRows[outIndex++] = tradeRows[tradeIndex++];
                } else {
                    mergedRows[outIndex++] = balanceRows[balanceIndex++];
                }
            }
            while (tradeIndex < tradeRows.length) mergedRows[outIndex++] = tradeRows[tradeIndex++];
            while (balanceIndex < balanceRows.length) mergedRows[outIndex++] = balanceRows[balanceIndex++];
        }
        const seenKeys = new Map<string, number>();
        const rowKeySet = new Set<string>();
        for (let i = 0; i < mergedRows.length; i += 1) {
            const row = mergedRows[i];
            const count = seenKeys.get(row.key) ?? 0;
            seenKeys.set(row.key, count + 1);
            if (count !== 0) {
                const dedupedKey = `${row.key}#${count}`;
                mergedRows[i] = { ...row, key: dedupedKey };
                rowKeySet.add(dedupedKey);
            } else {
                rowKeySet.add(row.key);
            }
        }
        return { filteredRows: mergedRows, filteredRowKeySet: rowKeySet };
    }, [activeScopeKey, filteredBalanceOperations, filteredIndexedTradeRows]);

    // For bounded time filters (e.g. Today, Last 3 Days), newest-first pagination
    // already covers the entire requested window once the oldest loaded deal is
    // strictly older than the window start.
    const periodCoveredByLoadedDeals = periodFilter !== 'all'
        && periodRange.start !== null
        && indexedFinancialDeals.allDealTimesAvailable
        && indexedFinancialDeals.entries.length > 0
        && indexedFinancialDeals.oldestDealTimeMs !== null
        && indexedFinancialDeals.oldestDealTimeMs < periodRange.start;

    const financialSummary = useMemo(() => {
        const { start, end } = periodRange;
        // Execution time governs financial totals in every table view. Position
        // aggregates and orders never contribute again to the deal totals.
        const dealTimesAvailable = periodFilter === 'all' || indexedFinancialDeals.allDealTimesAvailable;
        let deals: readonly Trade[] | null = null;
        if ((financialDealsAvailable || periodCoveredByLoadedDeals) && dealTimesAvailable) {
            if (periodFilter === 'all' && symbolFilter.mode === 'all') {
                deals = historyData.deals;
            } else {
                const matched: Trade[] = [];
                for (let i = 0; i < indexedFinancialDeals.entries.length; i += 1) {
                    const entry = indexedFinancialDeals.entries[i];
                    if (
                        (periodFilter === 'all' || (entry.timeMs > 0 && end !== null && (start === null || entry.timeMs >= start) && entry.timeMs <= end))
                        && (symbolFilter.mode === 'all' || (selectedFilterSymbol !== '' && entry.normalizedSymbol === selectedFilterSymbol))
                    ) {
                        matched.push(entry.deal);
                    }
                }
                deals = matched;
            }
        }
        // Cash movements have no instrument; filter them by period only in a single pass.
        let operations: readonly HistoryBalanceOperation[] | null = null;
        if (balanceHistory) {
            if (periodFilter === 'all') {
                operations = balanceHistory;
            } else {
                const matchedOps: HistoryBalanceOperation[] = [];
                let cashTimesAvailable = true;
                for (let i = 0; i < balanceHistory.length; i += 1) {
                    const operation = balanceHistory[i];
                    if (operation.time === null) {
                        cashTimesAvailable = false;
                        break;
                    }
                    if (end !== null && (start === null || operation.time >= start) && operation.time <= end) {
                        matchedOps.push(operation);
                    }
                }
                operations = cashTimesAvailable ? matchedOps : null;
            }
        }
        return calculateHistoryFinancialSummary(deals, operations);
    }, [balanceHistory, financialDealsAvailable, historyData.deals, indexedFinancialDeals, periodCoveredByLoadedDeals, periodFilter, periodRange, selectedFilterSymbol, symbolFilter.mode]);

    // Older-page deal errors (e.g. a failure thousands of deals back) do not affect a
    // bounded window like Today once loaded deals already extend past periodRange.start.
    const effectiveDealError = periodCoveredByLoadedDeals ? null : historyData.errors.deals;
    const effectivePositionError = periodCoveredByLoadedDeals && historyData.errors.positions === historyData.errors.deals
        ? null
        : historyData.errors.positions;
    const viewError = historyView === 'positions'
        ? effectivePositionError
        : historyView === 'deals'
            ? effectiveDealError
            : historyView === 'orders'
                ? historyData.errors.orders
                : [historyData.errors.orders, effectiveDealError].filter(Boolean).join(' · ') || null;
    const displayError = error ?? viewError;

    useEffect(() => {
        if (!selectedTradeKey) return;
        if (!filteredRowKeySet.has(selectedTradeKey)) {
            // The selected row disappeared from the externally refreshed history result.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setSelectedTradeKey(null);
            setHistoryContextMenu(null);
        }
    }, [filteredRowKeySet, selectedTradeKey]);

    const formatTs = (value?: string) => {
        if (!value) return '-';
        const cacheKey = `${showMilliseconds ? '1:' : '0:'}${value}`;
        const cached = formattedTsCache.get(cacheKey);
        if (cached !== undefined) return cached;
        const date = new Date(value);
        const formatted = Number.isNaN(date.getTime()) ? value : formatDateTimestamp(date, showMilliseconds);
        setBoundedCacheEntry(formattedTsCache, cacheKey, formatted);
        return formatted;
    };

    const formatBalanceTs = (timeMs: number | null) => {
        if (timeMs === null || !Number.isFinite(timeMs)) return '—';
        const cacheKey = `${showMilliseconds ? '1:' : '0:'}${timeMs}`;
        const cached = formattedBalanceTsCache.get(cacheKey);
        if (cached !== undefined) return cached;
        const date = new Date(timeMs);
        const formatted = Number.isNaN(date.getTime()) ? '—' : formatDateTimestamp(date, showMilliseconds);
        setBoundedCacheEntry(formattedBalanceTsCache, cacheKey, formatted);
        return formatted;
    };

    const ticksBySymbol = (useAppStore.getState().ticks ?? {}) as Record<string, { digits?: unknown } | undefined>;
    const storeCatalogDigitsCache = useMemo(() => {
        const fallback = new Map<string, number | null>();
        for (const { normalized } of availableSymbols) {
            if (!digitsBySymbol.has(normalized)) {
                fallback.set(normalized, lookupStoreCatalogPriceDigits(normalized));
            }
        }
        return fallback;
    }, [availableSymbols, digitsBySymbol]);

    const tickDigitsMemo = new Map<string, {
        baseDigits: number | null;
        resolvedSymbol: string;
        catalogDigits: unknown;
        tickDigits: unknown;
    }>();

    // Spec digits only (broker catalog, registered spec, then live tick); unknown renders raw (never guessed).
    const lookupHistoryTickDigits = (symbol: string, observedPrice?: number, tradeDigits?: unknown): number | null => {
        const tradeDigitsKey = tradeDigits === undefined || tradeDigits === null ? '' : String(tradeDigits);
        const memoKey = `${symbol}\0${tradeDigitsKey}`;
        let entry = tickDigitsMemo.get(memoKey);
        if (entry === undefined) {
            const normalized = normalizeTradeSymbol(symbol);
            const tick = ticksBySymbol[symbol] ?? ticksBySymbol[normalized];
            let catalogDigits = digitsBySymbol.get(normalized);
            if (catalogDigits === undefined) {
                const cacheKey = normalized || symbol;
                if (storeCatalogDigitsCache.has(cacheKey)) {
                    catalogDigits = storeCatalogDigitsCache.get(cacheKey) ?? undefined;
                } else {
                    catalogDigits = lookupStoreCatalogPriceDigits(cacheKey) ?? undefined;
                }
            }
            const resolvedSymbol = normalized || symbol;
            const resolvedCatalogDigits = resolveSpecDigits(tradeDigits, catalogDigits);
            const tickDigits = tick?.digits;
            const baseDigits = resolveMarketWatchPriceDigits(
                resolvedSymbol,
                resolvedCatalogDigits,
                tickDigits,
            );
            entry = {
                baseDigits,
                resolvedSymbol,
                catalogDigits: resolvedCatalogDigits,
                tickDigits,
            };
            tickDigitsMemo.set(memoKey, entry);
        }
        if (
            entry.baseDigits !== null
            && entry.baseDigits <= 2
            && observedPrice !== undefined
            && observedPrice > 0
            && observedPrice < 1
        ) {
            return resolveMarketWatchPriceDigits(
                entry.resolvedSymbol,
                entry.catalogDigits,
                entry.tickDigits,
                observedPrice,
            );
        }
        return entry.baseDigits;
    };

    const formatPriceCell = (value: number | undefined, symbol: string, tradeDigits?: unknown) => {
        const price = Number(value);
        if (!Number.isFinite(price) || price <= 0) return '-';
        const digits = lookupHistoryTickDigits(symbol, price, tradeDigits);
        return digits !== null
            ? formatPrice(price, digits)
            : formatPrice(Number(price.toFixed(8)), undefined);
    };

    const formatLevelCell = (value: number | undefined, symbol: string, tradeDigits?: unknown) => {
        const price = Number(value);
        if (!Number.isFinite(price) || price <= 0) return '0.00';
        const digits = lookupHistoryTickDigits(symbol, price, tradeDigits);
        return digits !== null
            ? formatPrice(price, digits)
            : formatPrice(Number(price.toFixed(8)), undefined);
    };

    const moneyColor = (value: number | undefined | null) => {
        const numeric = Number(value ?? 0);
        if (numeric > 0) return 'text-profit';
        if (numeric < 0) return 'text-loss';
        return 'text-zinc-100';
    };

    const isColumnVisible = (key: HistoryColumnKey) => columnVisibility[key] !== false;
    const { visibleColumnCount, summaryTrailingColumns, visibleColumnWidths, visibleHistoryTableMinWidth } = useMemo(() => {
        let optionalVisible = 0;
        for (let i = 0; i < HISTORY_COLUMN_DEFS.length; i += 1) {
            if (columnVisibility[HISTORY_COLUMN_DEFS[i].key] !== false) optionalVisible += 1;
        }
        let trailingVisible = 1;
        for (let i = 0; i < SUMMARY_TRAILING_COLUMN_KEYS.length; i += 1) {
            if (columnVisibility[SUMMARY_TRAILING_COLUMN_KEYS[i]] !== false) trailingVisible += 1;
        }
        const timeWidth = showMilliseconds ? HISTORY_COL_WIDTHS.openTimeMs : HISTORY_COL_WIDTHS.openTime;
        const widths: number[] = [
            timeWidth,
            HISTORY_COL_WIDTHS.symbol,
            ...(columnVisibility.ticket !== false ? [HISTORY_COL_WIDTHS.ticket] : []),
            HISTORY_COL_WIDTHS.type,
            ...(columnVisibility.direction !== false ? [HISTORY_COL_WIDTHS.direction] : []),
            HISTORY_COL_WIDTHS.volume,
            HISTORY_COL_WIDTHS.openPrice,
            HISTORY_COL_WIDTHS.sl,
            HISTORY_COL_WIDTHS.tp,
            timeWidth,
            HISTORY_COL_WIDTHS.closePrice,
            ...(columnVisibility.status !== false ? [HISTORY_COL_WIDTHS.status] : []),
            ...(columnVisibility.marketValue !== false ? [HISTORY_COL_WIDTHS.marketValue] : []),
            ...(columnVisibility.commission !== false ? [HISTORY_COL_WIDTHS.commission] : []),
            ...(columnVisibility.swap !== false ? [HISTORY_COL_WIDTHS.swap] : []),
            ...(columnVisibility.fee !== false ? [HISTORY_COL_WIDTHS.fee] : []),
            HISTORY_COL_WIDTHS.profit,
            ...(columnVisibility.changePercent !== false ? [HISTORY_COL_WIDTHS.changePercent] : []),
            ...(columnVisibility.magicNumber !== false ? [HISTORY_COL_WIDTHS.magicNumber] : []),
            ...(columnVisibility.comment !== false ? [HISTORY_COL_WIDTHS.comment] : []),
        ];
        const minWidth = widths.reduce((sum, width) => sum + width, 0);
        return {
            visibleColumnCount: 10 + optionalVisible,
            summaryTrailingColumns: trailingVisible,
            visibleColumnWidths: widths,
            visibleHistoryTableMinWidth: minWidth,
        };
    }, [columnVisibility, showMilliseconds]);
    const formatSummaryMoney = (value: number | null) => value === null || !Number.isFinite(value) ? '—' : formatMoney(value);
    const toggleColumn = (key: HistoryColumnKey) => {
        setColumnVisibility(current => ({ ...current, [key]: current[key] === false }));
    };

    const getHistoryTicket = (trade: Trade): number | string => {
        if (historyView === 'positions') return trade.positionId ?? trade.id ?? '-';
        if (trade.historySource === 'deal') return trade.dealTicket ?? trade.id ?? '-';
        if (trade.historySource === 'order') return trade.orderTicket ?? trade.id ?? '-';
        return trade.id ?? '-';
    };

    const getHistoryContractSize = (trade: Trade): number | null => {
        const explicit = Number(trade.contractSize);
        if (Number.isFinite(explicit) && explicit > 0) return explicit;
        return contractSizeBySymbol.get(normalizeTradeSymbol(trade.symbol)) ?? null;
    };

    const numberFormatters = useMemo(() => ({
        lots: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8 }),
        money: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        amount: new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }),
    }), []);
    const formatGroupedNumber = (value: number, minimumFractionDigits = 0, maximumFractionDigits = 2): string => (
        (maximumFractionDigits === 8 ? numberFormatters.lots
            : minimumFractionDigits === 2 ? numberFormatters.money : numberFormatters.amount)
            .format(value).replace(/,/g, ' ')
    );

    const formatHistoryVolume = (trade: Trade): string => {
        const lots = Number(trade.volume);
        if (!Number.isFinite(lots)) return '-';
        if (volumeMode === 'lots') return formatGroupedNumber(lots, 2, 8);
        const contractSize = getHistoryContractSize(trade);
        return contractSize === null ? '\u2014' : formatGroupedNumber(lots * contractSize, 0, 2);
    };

    const getHistoryMarketValue = (trade: Trade): number | null => {
        const price = Number(trade.openPrice);
        const lots = Number(trade.volume);
        const contractSize = getHistoryContractSize(trade);
        if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(lots) || contractSize === null) return null;
        const value = price * lots * contractSize;
        return Number.isFinite(value) ? value : null;
    };

    const getHistoryChangePercent = (trade: Trade): number | null => {
        const openPrice = Number(trade.openPrice);
        const closePrice = Number(trade.closePrice);
        if (!Number.isFinite(openPrice) || !Number.isFinite(closePrice) || openPrice <= 0 || closePrice <= 0) return null;
        const value = ((closePrice - openPrice) / openPrice) * 100;
        return Number.isFinite(value) ? value : null;
    };

    const formatHistoryPercent = (trade: Trade): string => {
        const value = getHistoryChangePercent(trade);
        return value === null ? '\u2014' : `${value.toFixed(2)} %`;
    };

    const getHistoryRowSymbol = (trade?: Trade): string => {
        const rowSymbol = String(trade?.symbol ?? '').trim();
        if (trade) return rowSymbol;
        if (symbolFilter.mode === 'symbol') return symbolFilter.symbol;
        if (symbolFilter.mode === 'current') return activeChartSymbol;
        return activeChartSymbol || availableSymbols[0]?.display || '';
    };

    const openCustomPeriodDialog = () => {
        setCustomPeriodDraft(customPeriod);
        setCustomPeriodError(null);
        setCustomPeriodDialogOpen(true);
    };

    const applyCustomPeriod = () => {
        const start = parseLocalDateBoundary(customPeriodDraft.from, false);
        const end = parseLocalDateBoundary(customPeriodDraft.to, true);
        if (start === null || end === null || start > end) {
            setCustomPeriodError('Choose a valid date range');
            return;
        }
        setCustomPeriod(customPeriodDraft);
        setPeriodFilter('custom');
        setCustomPeriodDialogOpen(false);
        setCustomPeriodError(null);
    };

    const historyViewLabel = historyView === 'positions'
        ? 'Positions'
        : historyView === 'deals'
            ? 'Deals'
            : historyView === 'orders'
                ? 'Orders'
                : 'Orders & Deals';

    const periodFilterLabel = periodFilter === 'custom'
        ? `${customPeriod.from} - ${customPeriod.to}`
        : HISTORY_PERIOD_LABELS[periodFilter];

    const symbolFilterLabel = symbolFilter.mode === 'all'
        ? 'All Symbols'
        : symbolFilter.mode === 'current'
            ? (currentSymbol || 'Current Symbol')
            : symbolFilter.symbol;

    const downloadTextFile = (content: string, filename: string, type: string) => {
        const url = URL.createObjectURL(new Blob([content], { type }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    };

    const getHistoryReportColumns = () => [
        { label: 'Time', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? formatBalanceTs(row.operation.time) : formatTs(row.trade.openTime)) },
        { label: 'Symbol', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : row.trade.symbol || '-') },
        ...(isColumnVisible('ticket') ? [{ label: 'Ticket', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? row.operation.id : getHistoryTicket(row.trade)) }] : []),
        { label: 'Type', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? row.operation.type : resolveHistoryRowTypeLabel(row.trade)) },
        ...(isColumnVisible('direction') ? [{ label: 'Direction', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '—' : resolveHistoryDealDirection(row.trade)) }] : []),
        { label: 'Volume', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : formatHistoryVolume(row.trade)) },
        { label: 'Price', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : formatPriceCell(row.trade.openPrice, row.trade.symbol, row.trade.digits)) },
        { label: 'S/L', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : formatLevelCell(row.trade.sl, row.trade.symbol, row.trade.digits)) },
        { label: 'T/P', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : formatLevelCell(row.trade.tp, row.trade.symbol, row.trade.digits)) },
        { label: 'Time', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : formatTs(row.trade.closeTime)) },
        { label: 'Price', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : formatPriceCell(row.trade.closePrice, row.trade.symbol, row.trade.digits)) },
        ...(isColumnVisible('marketValue') ? [{ label: 'Market Value', value: (row: HistoryTableRow): string | number => {
            if (row.kind === 'balance') return '\u2014';
            const value = getHistoryMarketValue(row.trade);
            return value === null ? '\u2014' : formatGroupedNumber(value, 2, 2);
        } }] : []),
        ...(isColumnVisible('commission') ? [{ label: 'Commission', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '\u2014' : formatMoney(row.trade.commission)) }] : []),
        ...(isColumnVisible('swap') ? [{ label: 'Swap', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '\u2014' : formatMoney(row.trade.swap)) }] : []),
        ...(isColumnVisible('fee') ? [{ label: 'Fee', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '\u2014' : formatMoney(row.trade.fee)) }] : []),
        { label: 'Profit', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? formatMoney(row.operation.amount) : formatMoney(resolveHistoryRowProfit(row.trade))) },
        ...(isColumnVisible('changePercent') ? [{ label: 'Change %', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '\u2014' : formatHistoryPercent(row.trade)) }] : []),
        ...(isColumnVisible('magicNumber') ? [{ label: 'Magic Number', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? '-' : row.trade.magicNumber ?? '-') }] : []),
        ...(isColumnVisible('comment') ? [{ label: 'Comment', value: (row: HistoryTableRow): string | number => (row.kind === 'balance' ? formatBalanceNote(row.operation) : row.trade.comment || '-') }] : []),
    ];

    const buildHistoryReportHtml = (title: string) => {
        const columns = getHistoryReportColumns();
        const header = columns.map(column => `<th>${escapeHtml(column.label)}</th>`).join('');
        const body = filteredRows.map(row => (
            `<tr>${columns.map(column => `<td>${escapeHtml(column.value(row))}</td>`).join('')}</tr>`
        )).join('');
        return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
body{font-family:Segoe UI,Tahoma,Arial,sans-serif;font-size:12px;color:#111;background:#fff;margin:18px}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #bdbdbd;padding:4px 6px;text-align:center;white-space:nowrap}
th{background:#ececec;font-weight:600}
.summary{margin:0 0 12px 0;font-weight:600}
</style>
</head>
<body>
<div class="summary">${escapeHtml(title)} - ${filteredRows.length} record(s)</div>
<table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>
</body>
</html>`;
    };

    const openHistoryOverview = () => {
        const url = URL.createObjectURL(new Blob([buildHistoryReportHtml('History Overview')], { type: 'text/html' }));
        window.open(url, '_blank', 'noopener,noreferrer');
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    };

    const downloadHistoryHtml = () => {
        downloadTextFile(buildHistoryReportHtml('History Report'), 'history-report.html', 'text/html');
    };

    const downloadHistoryXml = () => {
        const columns = getHistoryReportColumns();
        const rows = filteredRows.map(row => (
            `<Row>${columns.map(column => `<Cell><Data ss:Type="String">${escapeHtml(column.value(row))}</Data></Cell>`).join('')}</Row>`
        )).join('');
        const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Worksheet ss:Name="History">
<Table>
<Row>${columns.map(column => `<Cell><Data ss:Type="String">${escapeHtml(column.label)}</Data></Cell>`).join('')}</Row>
${rows}
</Table>
</Worksheet>
</Workbook>`;
        downloadTextFile(xml, 'history-report.xml', 'application/vnd.ms-excel');
    };

    const setTradeHistoryForSymbol = (symbol: string, visible: boolean) => {
        if (!symbol) return;
        const store = useChartSettingsStore.getState();
        store.updateSymbolProperty(symbol, 'showTradeHistory', visible);
        store.updateSymbolProperty(symbol, 'showTradeHistoryArrows', visible);
        window.dispatchEvent(new CustomEvent(visible ? 'rtx:refresh-trade-overlay' : 'rtx:flush-trade-overlay', { detail: { symbol } }));
    };

    const deleteAllTradeHistoryFromCharts = () => {
        const store = useChartSettingsStore.getState();
        store.updateGlobalProperty('showTradeHistory', false);
        store.updateGlobalProperty('showTradeHistoryArrows', false);
        const symbols = new Set([
            ...Object.keys(store.symbolProperties),
            ...availableSymbols.map(({ display }) => display),
        ]);
        symbols.forEach(symbol => {
            store.updateSymbolProperty(symbol, 'showTradeHistory', false);
            store.updateSymbolProperty(symbol, 'showTradeHistoryArrows', false);
        });
        setShowOnChartsAutoUpdate(false);
        window.dispatchEvent(new CustomEvent('rtx:flush-trade-overlay'));
    };

    const enableTradeHistoryAutoUpdate = () => {
        const store = useChartSettingsStore.getState();
        store.updateGlobalProperty('showTradeHistory', true);
        store.updateGlobalProperty('showTradeHistoryArrows', true);
        filteredPositionHistory.forEach(order => {
            const symbol = String(order.symbol ?? '').trim();
            if (!symbol) return;
            store.updateSymbolProperty(symbol, 'showTradeHistory', true);
            store.updateSymbolProperty(symbol, 'showTradeHistoryArrows', true);
        });
        setShowOnChartsAutoUpdate(true);
        window.dispatchEvent(new CustomEvent('rtx:refresh-trade-overlay'));
    };

    useEffect(() => {
        if (!showOnChartsAutoUpdate || filteredPositionHistory.length === 0) return;
        const store = useChartSettingsStore.getState();
        const uniqueSymbols = new Set<string>();
        const missingSymbols: string[] = [];
        for (let i = 0; i < filteredPositionHistory.length; i += 1) {
            const symbol = String(filteredPositionHistory[i].symbol ?? '').trim();
            if (!symbol || uniqueSymbols.has(symbol)) continue;
            uniqueSymbols.add(symbol);
            const properties = store.symbolProperties[symbol] ?? store.globalProperties;
            if (properties.showTradeHistory !== true || properties.showTradeHistoryArrows !== true) {
                missingSymbols.push(symbol);
            }
        }
        // Opening History must not redraw the chart when entry and close
        // markers are already enabled for these symbols.
        if (missingSymbols.length === 0) return;
        const frame = window.requestAnimationFrame(() => {
            const latestStore = useChartSettingsStore.getState();
            for (let i = 0; i < missingSymbols.length; i += 1) {
                const symbol = missingSymbols[i];
                const properties = latestStore.symbolProperties[symbol] ?? latestStore.globalProperties;
                if (properties.showTradeHistory !== true) latestStore.updateSymbolProperty(symbol, 'showTradeHistory', true);
                if (properties.showTradeHistoryArrows !== true) latestStore.updateSymbolProperty(symbol, 'showTradeHistoryArrows', true);
            }
            window.dispatchEvent(new CustomEvent('rtx:refresh-trade-overlay'));
        });
        return () => window.cancelAnimationFrame(frame);
    }, [filteredPositionHistory, showOnChartsAutoUpdate]);

    const buildHistoryContextMenuItems = (trade?: Trade): ContextMenuItemConfig[] => {
        const symbol = getHistoryRowSymbol(trade);
        const symbolsSubmenu: ContextMenuItemConfig[] = [
            { label: 'All Symbols', checked: symbolFilter.mode === 'all', action: () => setSymbolFilter({ mode: 'all' }) },
            {
                label: 'Current Symbol',
                checked: symbolFilter.mode === 'current',
                disabled: !currentSymbol,
                action: () => setSymbolFilter({ mode: 'current' }),
            },
            { divider: true },
            ...availableSymbols.map(({ normalized, display }) => ({
                label: display,
                checked: symbolFilter.mode === 'symbol' && normalizeTradeSymbol(symbolFilter.symbol) === normalized,
                action: () => setSymbolFilter({ mode: 'symbol', symbol: display }),
            })),
        ];
        return [
            {
                label: 'New Order',
                shortcut: 'F9',
                icon: <Icon name="plus" size="xs" />,
                disabled: !symbol,
                action: () => window.dispatchEvent(new CustomEvent('openOrderDialog', { detail: { symbol } })),
            },
            { label: 'Positions', checked: historyView === 'positions', action: () => setHistoryView('positions') },
            { label: 'Deals', checked: historyView === 'deals', action: () => setHistoryView('deals') },
            { label: 'Orders', checked: historyView === 'orders', action: () => setHistoryView('orders') },
            { label: 'Orders & Deals', checked: historyView === 'orders-and-deals', action: () => setHistoryView('orders-and-deals') },
            { divider: true },
            { label: 'Symbols', submenu: symbolsSubmenu },
            {
                label: 'Volumes',
                submenu: [
                    { label: 'Lots', checked: volumeMode === 'lots', action: () => setVolumeMode('lots'), autoClose: false },
                    { label: 'Amounts', checked: volumeMode === 'amounts', action: () => setVolumeMode('amounts'), autoClose: false },
                ],
            },
            { divider: true },
            ...HISTORY_PERIOD_PRESETS.map(([period, label]) => ({
                label, checked: periodFilter === period, action: () => selectPeriod(period),
            })),
            {
                label: 'All History',
                checked: periodFilter === 'all',
                action: () => selectPeriod('all'),
            },
            {
                label: 'Custom Period',
                checked: periodFilter === 'custom',
                icon: <Icon name="settings" size="xs" />,
                action: openCustomPeriodDialog,
            },
            { divider: true },
            {
                label: 'Report',
                submenu: [
                    { label: 'Overview', shortcut: 'Alt+E', action: openHistoryOverview },
                    { label: 'Open XML (MS Office Excel 2007)', action: downloadHistoryXml },
                    { label: 'HTML (Internet Explorer)', action: downloadHistoryHtml },
                ],
            },
            {
                label: 'Show on Charts',
                submenu: [
                    { label: `Add ${symbol} Deals`, disabled: !symbol, action: () => setTradeHistoryForSymbol(symbol, true) },
                    { label: 'Delete All Deals', action: deleteAllTradeHistoryFromCharts },
                    {
                        label: 'Auto Update',
                        checked: showOnChartsAutoUpdate,
                        action: () => {
                            if (showOnChartsAutoUpdate) deleteAllTradeHistoryFromCharts();
                            else enableTradeHistoryAutoUpdate();
                        },
                        autoClose: false,
                    },
                ],
            },
            { label: 'Register as Signal', disabled: true },
            { divider: true },
            {
                label: 'Show Milliseconds',
                checked: showMilliseconds,
                action: () => setShowMilliseconds(current => !current),
                autoClose: false,
            },
            {
                label: 'Auto Arrange',
                checked: autoArrange,
                shortcut: 'A',
                action: () => setAutoArrange(current => !current),
                autoClose: false,
            },
            {
                label: 'Grid',
                checked: showGrid,
                shortcut: 'G',
                action: () => setShowGrid(current => !current),
                autoClose: false,
            },
            { divider: true },
            {
                label: 'Columns',
                submenu: HISTORY_COLUMN_DEFS.map(column => ({
                    label: column.label,
                    checked: isColumnVisible(column.key),
                    action: () => toggleColumn(column.key),
                    autoClose: false,
                })),
            },
        ];
    };

    const handleHistoryContextMenu = (event: React.MouseEvent<HTMLElement>, trade?: Trade, rowKey?: string) => {
        event.preventDefault();
        event.stopPropagation();
        if (rowKey) setSelectedTradeKey(rowKey);
        else if (trade) setSelectedTradeKey(getTradeKey(trade));
        setHistoryContextMenu({ x: event.clientX, y: event.clientY, ...(trade ? { trade } : {}) });
    };

    const historyViewportReset = useMemo(() => ({ historyView, periodFilter, symbolFilter, customPeriod, activeScopeKey, activeLogin }),
        [historyView, periodFilter, symbolFilter, customPeriod, activeScopeKey, activeLogin]);
    const { scrollRef: historyScrollRef, window: historyVirtualWindow, onScroll: syncHistoryViewport }
        = useHistoryVirtualWindow(filteredRows.length, historyViewportReset);
    const historyHeaderShellRef = useRef<HTMLDivElement>(null);
    const historyHeaderBarRef = useRef<HTMLDivElement>(null);
    const historyHeaderTableRef = useRef<HTMLTableElement>(null);
    const historyTableRef = useRef<HTMLTableElement>(null);
    const historySummaryBarRef = useRef<HTMLDivElement>(null);
    const historySummaryTableRef = useRef<HTMLTableElement>(null);
    const historySummaryColgroupRef = useRef<HTMLTableColElement>(null);

    const syncHistoryHorizontalScroll = useCallback(() => {
        const scroller = historyScrollRef.current;
        if (!scroller) return;
        const left = scroller.scrollLeft;
        const headerBar = historyHeaderBarRef.current;
        if (headerBar && headerBar.scrollLeft !== left) {
            headerBar.scrollLeft = left;
        }
        const summaryBar = historySummaryBarRef.current;
        if (summaryBar && summaryBar.scrollLeft !== left) {
            summaryBar.scrollLeft = left;
        }
    }, [historyScrollRef]);

    const handleHistoryScroll = useCallback(() => {
        syncHistoryViewport();
        syncHistoryHorizontalScroll();
    }, [syncHistoryViewport, syncHistoryHorizontalScroll]);

    const handleHistoryHeaderWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
        const scroller = historyScrollRef.current;
        if (!scroller || event.deltaX === 0) return;
        scroller.scrollLeft += event.deltaX;
        syncHistoryHorizontalScroll();
    }, [historyScrollRef, syncHistoryHorizontalScroll]);

    const summaryLayoutCacheRef = useRef<{
        gutter: number;
        tableWidth: number;
        colWidths: number[];
    } | null>(null);

    const syncHistorySummaryLayout = useCallback(() => {
        const scroller = historyScrollRef.current;
        const headerShell = historyHeaderShellRef.current;
        const headerBar = historyHeaderBarRef.current;
        const headerTable = historyHeaderTableRef.current;
        const table = historyTableRef.current;
        const summaryBar = historySummaryBarRef.current;
        const summaryTable = historySummaryTableRef.current;
        const colgroup = historySummaryColgroupRef.current;
        if (!scroller || !table || !summaryBar || !summaryTable || !colgroup) return;

        // Read scroller & body table metrics first so fixed header and summary bars match exact width.
        const scrollbarGutter = Math.max(0, scroller.offsetWidth - scroller.clientWidth);
        const scrollLeft = scroller.scrollLeft;
        const tableWidth = table.getBoundingClientRect().width;
        const gutterPadding = scrollbarGutter > 0 ? `${scrollbarGutter}px` : '';

        if (headerShell && headerShell.style.paddingRight !== gutterPadding) {
            headerShell.style.paddingRight = gutterPadding;
        }
        if (headerBar && headerTable) {
            const nextHeaderWidth = tableWidth > 0 ? `${tableWidth}px` : (autoArrange ? '100%' : `${visibleHistoryTableMinWidth}px`);
            const nextHeaderMinWidth = tableWidth > 0 ? `${tableWidth}px` : `${visibleHistoryTableMinWidth}px`;
            if (headerTable.style.width !== nextHeaderWidth) {
                headerTable.style.width = nextHeaderWidth;
            }
            if (headerTable.style.minWidth !== nextHeaderMinWidth) {
                headerTable.style.minWidth = nextHeaderMinWidth;
            }
            if (headerBar.scrollLeft !== scrollLeft) {
                headerBar.scrollLeft = scrollLeft;
            }
        }

        const headerSource = headerTable ?? table;
        const headerCells = headerSource.querySelectorAll<HTMLTableCellElement>('thead tr th');
        const summaryCols = colgroup.querySelectorAll<HTMLTableColElement>('col');
        const leadingColumnCount = visibleColumnCount - summaryTrailingColumns;
        const canAlignColumns = tableWidth > 0
            && headerCells.length === visibleColumnCount
            && summaryCols.length === summaryTrailingColumns + 1;
        const nextColWidths: number[] = [];
        if (canAlignColumns) {
            let leadingWidth = 0;
            for (let index = 0; index < leadingColumnCount; index += 1) {
                leadingWidth += headerCells[index].getBoundingClientRect().width;
            }
            nextColWidths.push(leadingWidth);
            for (let index = 0; index < summaryTrailingColumns; index += 1) {
                nextColWidths.push(headerCells[leadingColumnCount + index].getBoundingClientRect().width);
            }
        }

        const prev = summaryLayoutCacheRef.current;
        const widthsUnchanged = prev !== null
            && prev.gutter === scrollbarGutter
            && prev.tableWidth === (canAlignColumns ? tableWidth : -1)
            && prev.colWidths.length === nextColWidths.length
            && prev.colWidths.every((width, idx) => width === nextColWidths[idx]);

        if (!widthsUnchanged) {
            summaryBar.style.paddingRight = gutterPadding;
            if (canAlignColumns) {
                summaryTable.style.width = `${tableWidth}px`;
                summaryTable.style.minWidth = `${tableWidth}px`;
                for (let index = 0; index < summaryCols.length; index += 1) {
                    summaryCols[index].style.width = `${nextColWidths[index]}px`;
                }
            } else {
                summaryTable.style.width = '';
                summaryTable.style.minWidth = '';
                for (let index = 0; index < summaryCols.length; index += 1) {
                    summaryCols[index].style.width = '';
                }
            }
            summaryLayoutCacheRef.current = {
                gutter: scrollbarGutter,
                tableWidth: canAlignColumns ? tableWidth : -1,
                colWidths: nextColWidths,
            };
        }

        if (summaryBar.scrollLeft !== scrollLeft) {
            summaryBar.scrollLeft = scrollLeft;
        }
    }, [autoArrange, historyScrollRef, summaryTrailingColumns, visibleColumnCount, visibleHistoryTableMinWidth]);

    const summaryLayoutFrameRef = useRef<number | null>(null);
    const scheduleHistorySummaryLayout = useCallback(() => {
        if (summaryLayoutFrameRef.current !== null) return;
        summaryLayoutFrameRef.current = window.requestAnimationFrame(() => {
            summaryLayoutFrameRef.current = null;
            syncHistorySummaryLayout();
        });
    }, [syncHistorySummaryLayout]);

    useLayoutEffect(() => {
        const scroller = historyScrollRef.current;
        const table = historyTableRef.current;
        if (!scroller || !table) return undefined;

        syncHistorySummaryLayout();
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleHistorySummaryLayout) : null;
        observer?.observe(scroller);
        observer?.observe(table);
        return () => {
            observer?.disconnect();
            if (summaryLayoutFrameRef.current !== null) {
                window.cancelAnimationFrame(summaryLayoutFrameRef.current);
                summaryLayoutFrameRef.current = null;
            }
        };
    }, [autoArrange, historyScrollRef, scheduleHistorySummaryLayout, syncHistorySummaryLayout]);

    useEffect(() => {
        if (!active) return;
        scheduleHistorySummaryLayout();
    }, [
        active,
        columnVisibility,
        filteredRows.length,
        historyLoadedAt,
        historyView,
        loading,
        ordersPending,
        scheduleHistorySummaryLayout,
        visibleHistoryTableMinWidth,
    ]);
    const visibleHistoryRows = filteredRows.slice(historyVirtualWindow.startIndex, historyVirtualWindow.endIndex);
    const historyRowsLoading = filteredRows.length === 0 && (
        loading
        || (dealsPending && historyView !== 'orders')
        || (ordersPending && (historyView === 'orders' || historyView === 'orders-and-deals'))
    );

    const headerDividerClass = '';
    const cellDividerClass = '';
    const rowDividerClass = 'divide-y divide-zinc-800/90';

    const activeToolbarLoading = loading || balanceLoading;
    const activeToolbarCount = filteredRows.length;
    const activeToolbarSummary = `${tr(historyViewLabel)} · ${tr(symbolFilterLabel)} · ${tr(periodFilterLabel)}`;

    return (
        <div
            className="rtx-history-tab h-full flex flex-col relative bg-[#131316] overflow-hidden"
            onContextMenu={(event) => handleHistoryContextMenu(event)}
        >
            <div className="rtx-history-toolbar rtx-trade-view-bar" role="tablist" aria-label={tr('History time filters')} data-dock-inner-header="true">
                <div className="rtx-history-toolbar__periods flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden whitespace-nowrap">
                        {HISTORY_PERIOD_PRESETS.map(([period, label]) => (
                            <button
                                key={period}
                                type="button"
                                role="tab"
                                aria-selected={periodFilter === period}
                                onClick={() => selectPeriod(periodFilter === period ? 'all' : period)}
                                className="rtx-history-time-btn rtx-trade-subtab-btn"
                            >
                                {tr(label)}
                            </button>
                        ))}
                </div>
                <div className="rtx-history-toolbar__meta ml-auto flex h-full min-w-0 flex-initial shrink items-center gap-1.5 overflow-hidden whitespace-nowrap">
                    <span className="rtx-history-toolbar__summary hidden h-[22px] min-w-0 shrink items-center truncate text-[11.5px] leading-[20px] font-normal text-zinc-400 xl:inline-flex" title={activeToolbarSummary}>{activeToolbarSummary}</span>
                    <span className="rtx-history-toolbar__count inline-flex h-[22px] shrink-0 items-center whitespace-nowrap text-[11.5px] leading-[20px] font-normal text-zinc-400">{activeToolbarCount} {tr(" records")}</span>
                    <button
                        type="button"
                        onClick={() => void fetchHistory({ force: true })}
                        disabled={activeToolbarLoading}
                        className="rtx-history-refresh-btn inline-flex h-[22px] shrink-0 items-center gap-1 px-1.5 py-0 text-[11.5px] leading-[20px] font-normal rounded-sm bg-zinc-800 hover:bg-zinc-700 text-zinc-300 disabled:cursor-wait disabled:opacity-50"
                    >
                        <Icon name="refresh" size="xs" className={activeToolbarLoading ? 'animate-spin' : ''} />
                        {activeToolbarLoading ? tr("Loading…") : tr("Refresh")}
                    </button>
                </div>
            </div>

            {displayError && filteredRows.length > 0 && (
                <div
                    role="status"
                    className="rtx-history-status-warning shrink-0 border-b border-amber-700/50 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-300"
                >
                    {tr('Partial history data')}: {displayError}
                </div>
            )}

            <div
                ref={historyHeaderShellRef}
                className="rtx-history-header-shell shrink-0 z-10 overflow-hidden"
                onWheel={handleHistoryHeaderWheel}
                onContextMenu={(event) => handleHistoryContextMenu(event)}
            >
                <div
                    ref={historyHeaderBarRef}
                    className="rtx-history-header-bar w-full overflow-hidden"
                >
                    <table
                        ref={historyHeaderTableRef}
                        className="rtx-trade-table rtx-history-table rtx-history-header-table w-full shrink-0 text-center border-collapse"
                        data-auto-arrange={autoArrange ? 'true' : 'false'}
                        data-grid={showGrid ? 'true' : 'false'}
                        style={{
                            width: autoArrange ? '100%' : visibleHistoryTableMinWidth,
                            minWidth: visibleHistoryTableMinWidth,
                            fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif',
                            fontVariantNumeric: 'tabular-nums',
                            tableLayout: 'fixed',
                        }}
                    >
                        <colgroup>
                            {visibleColumnWidths.map((width, colIndex) => (
                                <col
                                    key={colIndex}
                                    style={{
                                        width: autoArrange && visibleHistoryTableMinWidth > 0
                                            ? `${(width / visibleHistoryTableMinWidth) * 100}%`
                                            : `${width}px`,
                                    }}
                                />
                            ))}
                        </colgroup>
                        <thead className="rtx-trade-table__head bg-[#17181c] text-[#c9cfdb] font-normal text-[12px] leading-[18px] uppercase border-y border-zinc-700/70 select-none shadow-[0_1px_0_0_rgba(255,255,255,0.04)]">
                            <tr className="h-[30px]">
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Time")}</th>
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Symbol")}</th>
                                {isColumnVisible('ticket') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Ticket")}</th>}
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Type")}</th>
                                {isColumnVisible('direction') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Direction")}</th>}
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr(volumeMode === 'lots' ? "Volume" : "Amount")}</th>
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Price")}</th>
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>S/L</th>
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>T/P</th>
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Time")}</th>
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Price")}</th>
                                {isColumnVisible('status') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Status")}</th>}
                                {isColumnVisible('marketValue') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Market Value")}</th>}
                                {isColumnVisible('commission') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Commission")}</th>}
                                {isColumnVisible('swap') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Swap")}</th>}
                                {isColumnVisible('fee') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Fee")}</th>}
                                <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Profit")}</th>
                                {isColumnVisible('changePercent') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Change %")}</th>}
                                {isColumnVisible('magicNumber') && <th className={`px-1.5 py-[3px] text-center whitespace-nowrap ${headerDividerClass}`}>{tr("Magic Number")}</th>}
                                {isColumnVisible('comment') && <th className="px-1.5 py-[3px] text-center whitespace-nowrap">{tr("Comment")}</th>}
                            </tr>
                        </thead>
                    </table>
                </div>
            </div>

            <div
                ref={historyScrollRef}
                className="rtx-trade-scroll flex flex-1 min-h-0 flex-col overflow-auto overscroll-y-none scrollbar-thin scrollbar-thumb-zinc-700"
                aria-label={tr('History records')}
                onScroll={handleHistoryScroll}
                onContextMenu={(event) => handleHistoryContextMenu(event)}
            >
                <table
                    ref={historyTableRef}
                    className="rtx-trade-table rtx-history-table w-full shrink-0 text-center border-collapse"
                    aria-rowcount={filteredRows.length + 1}
                    data-auto-arrange={autoArrange ? 'true' : 'false'}
                    data-grid={showGrid ? 'true' : 'false'}
                    style={{
                        width: autoArrange ? '100%' : visibleHistoryTableMinWidth,
                        minWidth: visibleHistoryTableMinWidth,
                        fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif',
                        fontVariantNumeric: 'tabular-nums',
                        tableLayout: 'fixed',
                    }}
                >
                    <colgroup>
                        {visibleColumnWidths.map((width, colIndex) => (
                            <col
                                key={colIndex}
                                style={{
                                    width: autoArrange && visibleHistoryTableMinWidth > 0
                                        ? `${(width / visibleHistoryTableMinWidth) * 100}%`
                                        : `${width}px`,
                                }}
                            />
                        ))}
                    </colgroup>
                    <tbody className={`${rowDividerClass} text-[#d8dde8] text-[13px] leading-[19.5px] font-normal`}>
                        {filteredRows.length === 0 && (
                            <tr>
                                <td colSpan={Math.max(1, visibleColumnCount)} className="h-16 text-center text-zinc-600 text-xs italic">
                                    {historyRowsLoading ? tr("Loading trade history…") : displayError ? displayError : tr("No history records for the selected filters")}
                                </td>
                            </tr>
                        )}
                        {historyVirtualWindow.topSpacerHeight > 0 && (
                            <tr aria-hidden="true" data-rtx-spacer="true" className="rtx-history-spacer-row" style={{ height: historyVirtualWindow.topSpacerHeight }}>
                                <td colSpan={Math.max(1, visibleColumnCount)} style={{ height: historyVirtualWindow.topSpacerHeight, padding: 0, border: 0, lineHeight: 0 }} />
                            </tr>
                        )}
                        {visibleHistoryRows.map((row, visibleIndex) => {
                            const index = historyVirtualWindow.startIndex + visibleIndex;
                            const isSelected = row.key === selectedTradeKey;
                            if (row.kind === 'balance') {
                                const op = row.operation;
                                const isDeposit = op.type === 'deposit';
                                const timeLabel = formatBalanceTs(op.time);
                                const statusInfo = formatBalanceStatus(op.status);
                                const note = formatBalanceNote(op);
                                const amountLabel = formatMoney(op.amount);
                                const amountWithCurrency = op.currency ? `${amountLabel} ${op.currency}` : amountLabel;
                                const typeLabel = isDeposit ? 'Deposit' : 'Withdrawal';
                                return (
                                    <Fragment key={row.key}>
                                        <tr
                                            aria-selected={isSelected}
                                            data-history-row-kind={op.type}
                                            data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                                            className={`rtx-trade-row rtx-history-row rtx-history-row--${op.type} h-[30px] transition-colors cursor-default ${isSelected ? 'rtx-trade-row--selected' : ''}`}
                                            title={note !== '-' ? note : undefined}
                                            onClick={() => setSelectedTradeKey(row.key)}
                                            onContextMenu={(event) => handleHistoryContextMenu(event, undefined, row.key)}
                                        >
                                            {(() => {
                                                const isSelectableTime = isCopyableCellValue(timeLabel);
                                                return (
                                                    <td
                                                        className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap${isSelectableTime ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
                                                        title={tr("Time: {{value0}}", { value0: timeLabel })}
                                                        onDoubleClick={isSelectableTime ? stopCopyableCellDoubleClick : undefined}
                                                        onContextMenu={isSelectableTime ? handleCopyableCellContextMenu : undefined}
                                                    >
                                                        {timeLabel}
                                                    </td>
                                                );
                                            })()}
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 whitespace-nowrap`} title={note !== '-' ? note : undefined}>—</td>
                                            {isColumnVisible('ticket') && (() => {
                                                const isSelectableTicket = isCopyableCellValue(op.id);
                                                return (
                                                    <td
                                                        className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap${isSelectableTicket ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
                                                        title={tr("Ticket: {{value0}}", { value0: op.id })}
                                                        onDoubleClick={isSelectableTicket ? stopCopyableCellDoubleClick : undefined}
                                                        onContextMenu={isSelectableTicket ? handleCopyableCellContextMenu : undefined}
                                                    >
                                                        {op.id}
                                                    </td>
                                                );
                                            })()}
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal text-[13px] whitespace-nowrap`} title={note !== '-' ? `${tr(typeLabel)}: ${note}` : tr("Type: {{value0}}", { value0: tr(typeLabel) })}>
                                                <div className="flex items-center justify-center gap-1">
                                                    <span className={isDeposit ? 'text-profit' : 'text-loss'}>{tr(typeLabel)}</span>
                                                    {statusInfo.isNonCompleted && !isColumnVisible('status') && (
                                                        <span className={`text-[11px] font-normal ${statusInfo.toneClass}`}>({tr(statusInfo.label)})</span>
                                                    )}
                                                </div>
                                            </td>
                                            {isColumnVisible('direction') && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>}
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>
                                            {isColumnVisible('status') && (
                                                <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center whitespace-nowrap`} title={tr("Status: {{value0}}", { value0: tr(statusInfo.label) })}>
                                                    <span className={`rtx-history-status-label inline-flex items-center text-[11px] font-normal ${statusInfo.toneClass}`}>{tr(statusInfo.label)}</span>
                                                </td>
                                            )}
                                            {isColumnVisible('marketValue') && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>}
                                            {isColumnVisible('commission') && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>}
                                            {isColumnVisible('swap') && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>}
                                            {isColumnVisible('fee') && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>}
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal tabular-nums whitespace-nowrap ${op.amount < 0 ? 'text-loss' : 'text-profit'}`} title={tr("Amount: {{value0}}", { value0: amountWithCurrency })}>{amountWithCurrency}</td>
                                            {isColumnVisible('changePercent') && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>}
                                            {isColumnVisible('magicNumber') && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-500 tabular-nums whitespace-nowrap`}>—</td>}
                                            {isColumnVisible('comment') && <td className="px-1.5 py-[2px] text-center text-zinc-100 whitespace-nowrap" title={tr("Comment: {{value0}}", { value0: note })}>{note}</td>}
                                        </tr>
                                    </Fragment>
                                );
                            }
                            const order = row.trade;
                            const showTicketCol = isColumnVisible('ticket');
                            const showDirectionCol = isColumnVisible('direction');
                            const showStatusCol = isColumnVisible('status');
                            const showMarketValueCol = isColumnVisible('marketValue');
                            const showCommissionCol = isColumnVisible('commission');
                            const showSwapCol = isColumnVisible('swap');
                            const showFeeCol = isColumnVisible('fee');
                            const showChangePercentCol = isColumnVisible('changePercent');
                            const showMagicNumberCol = isColumnVisible('magicNumber');
                            const showCommentCol = isColumnVisible('comment');
                            const sideLabel = resolveHistoryRowTypeLabel(order);
                            const tradeKey = row.key;
                            const openTimeLabel = formatTs(order.openTime);
                            const closeTimeLabel = formatTs(order.closeTime);
                            const volumeLabel = formatHistoryVolume(order);
                            const openPriceLabel = formatPriceCell(order.openPrice, order.symbol, order.digits);
                            const marketValue = showMarketValueCol ? getHistoryMarketValue(order) : null;
                            const marketValueLabel = showMarketValueCol
                                ? (marketValue === null ? '\u2014' : formatGroupedNumber(marketValue, 2, 2))
                                : '';
                            const changePercent = showChangePercentCol ? getHistoryChangePercent(order) : null;
                            const changePercentLabel = showChangePercentCol
                                ? (changePercent === null ? '\u2014' : `${changePercent.toFixed(2)} %`)
                                : '';
                            const displayProfit = resolveHistoryRowProfit(order);
                            const profitLabel = formatMoney(displayProfit);
                            const rowStatus = resolveHistoryRowStatus(order);
                            const ticket = showTicketCol ? getHistoryTicket(order) : '';
                            const closePriceCellLabel = rowStatus !== 'FILLED' && !(Number(order.closePrice) > 0)
                                ? '—'
                                : formatPriceCell(order.closePrice, order.symbol, order.digits);
                            const slCellLabel = formatLevelCell(order.sl, order.symbol, order.digits);
                            const tpCellLabel = formatLevelCell(order.tp, order.symbol, order.digits);
                            const commissionLabel = showCommissionCol ? formatMoney(order.commission) : '';
                            const swapLabel = showSwapCol ? formatMoney(order.swap) : '';
                            const feeLabel = showFeeCol ? formatMoney(order.fee) : '';
                            const hasClosePrice = Number(order.closePrice) > 0;
                            const hasTp = (order.tp ?? 0) > 0;
                            const hasSl = (order.sl ?? 0) > 0;
                            const commentLower = hasClosePrice && (hasTp || hasSl)
                                ? String(order.comment ?? '').toLowerCase()
                                : '';
                            const isTpHit = hasTp && hasClosePrice && (
                                commentLower.includes('[tp')
                                || tpCellLabel === closePriceCellLabel
                            );
                            const isSlHit = !isTpHit && hasSl && hasClosePrice && (
                                commentLower.includes('[sl')
                                || slCellLabel === closePriceCellLabel
                            );
                            return (
                                <Fragment key={tradeKey}>
                                    <tr
                                        aria-selected={isSelected}
                                        data-row-parity={index % 2 === 0 ? 'odd' : 'even'}
                                        className={`rtx-trade-row rtx-history-row h-[30px] transition-colors cursor-default ${isSelected ? 'rtx-trade-row--selected' : ''}`}
                                        onClick={() => setSelectedTradeKey(tradeKey)}
                                        onContextMenu={(event) => handleHistoryContextMenu(event, order, tradeKey)}
                                    >
                                        {(() => {
                                            const isSelectableOpenTime = isCopyableCellValue(openTimeLabel);
                                            return (
                                                <td
                                                    className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap${isSelectableOpenTime ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
                                                    title={tr("Open time: {{value0}}", { value0: openTimeLabel })}
                                                    onDoubleClick={isSelectableOpenTime ? stopCopyableCellDoubleClick : undefined}
                                                    onContextMenu={isSelectableOpenTime ? handleCopyableCellContextMenu : undefined}
                                                >
                                                    {openTimeLabel}
                                                </td>
                                            );
                                        })()}
                                        {(() => {
                                            const historySymbol = order.symbol || '-';
                                            const isSelectableSymbol = isCopyableCellValue(historySymbol);
                                            return (
                                                <td
                                                    className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal text-zinc-100 whitespace-nowrap${isSelectableSymbol ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
                                                    title={tr("Symbol: {{value0}}", { value0: historySymbol })}
                                                    onDoubleClick={isSelectableSymbol ? stopCopyableCellDoubleClick : undefined}
                                                    onContextMenu={isSelectableSymbol ? handleCopyableCellContextMenu : undefined}
                                                >
                                                    {historySymbol}
                                                </td>
                                            );
                                        })()}
                                        {showTicketCol && (() => {
                                            const isSelectableTicket = isCopyableCellValue(ticket);
                                            return (
                                                <td
                                                    className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap${isSelectableTicket ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
                                                    title={tr("Ticket: {{value0}}", { value0: ticket })}
                                                    onDoubleClick={isSelectableTicket ? stopCopyableCellDoubleClick : undefined}
                                                    onContextMenu={isSelectableTicket ? handleCopyableCellContextMenu : undefined}
                                                >
                                                    {ticket}
                                                </td>
                                            );
                                        })()}
                                        <td className={`text-zinc-100 px-1.5 py-[2px] ${cellDividerClass} text-center font-normal text-[13px] whitespace-nowrap`} title={tr("Type: {{value0}}", { value0: tr(sideLabel) })}>
                                            <div className="flex items-center justify-center"><span>{tr(sideLabel)}</span></div>
                                        </td>
                                        {showDirectionCol && (() => {
                                            const directionLabel = resolveHistoryDealDirection(order);
                                            return (
                                                <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-300 whitespace-nowrap`} title={tr("Direction: {{value0}}", { value0: directionLabel })}>
                                                    {directionLabel}
                                                </td>
                                            );
                                        })()}
                                        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal text-zinc-100 tabular-nums whitespace-nowrap`} title={tr(volumeMode === 'lots' ? "Volume: {{value0}}" : "Amount: {{value0}}", { value0: volumeLabel })}>{volumeLabel}</td>
                                        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap`} title={tr("Open price: {{value0}}", { value0: openPriceLabel })}>{openPriceLabel}</td>
                                        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center tabular-nums whitespace-nowrap${isSlHit ? ' rtx-history-cell--sl-hit' : ''}`} title={tr("Stop Loss: {{value0}}", { value0: slCellLabel })}>
                                            <span className={(order.sl ?? 0) > 0 && !isSlHit ? "text-[#ff7676] bg-red-950/20 px-1 rounded-sm font-normal" : "text-zinc-100 font-normal"}>{slCellLabel}</span>
                                        </td>
                                        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center tabular-nums whitespace-nowrap${isTpHit ? ' rtx-history-cell--tp-hit' : ''}`} title={tr("Take Profit: {{value0}}", { value0: tpCellLabel })}>
                                            <span className={(order.tp ?? 0) > 0 && !isTpHit ? "rtx-history-tp-value text-profit px-1 rounded-sm font-normal" : "text-zinc-100 font-normal"}>{tpCellLabel}</span>
                                        </td>
                                        {(() => {
                                            const isSelectableCloseTime = isCopyableCellValue(closeTimeLabel);
                                            return (
                                                <td
                                                    className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap${isSelectableCloseTime ? ` ${COPYABLE_CELL_CLASS}` : ''}`}
                                                    title={tr("Close time: {{value0}}", { value0: closeTimeLabel })}
                                                    onDoubleClick={isSelectableCloseTime ? stopCopyableCellDoubleClick : undefined}
                                                    onContextMenu={isSelectableCloseTime ? handleCopyableCellContextMenu : undefined}
                                                >
                                                    {closeTimeLabel}
                                                </td>
                                            );
                                        })()}
                                        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap`} title={tr("Close price: {{value0}}", { value0: closePriceCellLabel })}>{closePriceCellLabel}</td>
                                        {showStatusCol && (
                                            <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center whitespace-nowrap`} data-testid={`history-row-status-${order.id}`} title={rowStatus === 'FILLED' ? undefined : tr("Status: {{value0}}", { value0: tr(rowStatus) })}>
                                                {rowStatus === 'FILLED' ? (
                                                    <span className="text-zinc-500">—</span>
                                                ) : (
                                                    <span className={getHistoryStatusBadgeClass(rowStatus)}>{tr(rowStatus)}</span>
                                                )}
                                            </td>
                                        )}
                                        {showMarketValueCol && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap`} title={tr("Market Value: {{value0}}", { value0: marketValueLabel })}>{marketValueLabel}</td>}
                                        {showCommissionCol && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center tabular-nums whitespace-nowrap ${moneyColor(order.commission)}`} title={tr("Commission: {{value0}}", { value0: commissionLabel })}>{commissionLabel}</td>}
                                        {showSwapCol && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center tabular-nums whitespace-nowrap ${moneyColor(order.swap)}`} title={tr("Swap: {{value0}}", { value0: swapLabel })}>{swapLabel}</td>}
                                        {showFeeCol && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center tabular-nums whitespace-nowrap ${moneyColor(order.fee)}`} title={tr("Fee: {{value0}}", { value0: feeLabel })}>{feeLabel}</td>}
                                        <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center font-normal tabular-nums whitespace-nowrap ${moneyColor(displayProfit)}`} title={tr("Profit: {{value0}}", { value0: profitLabel })}>{profitLabel}</td>
                                        {showChangePercentCol && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center tabular-nums whitespace-nowrap ${moneyColor(changePercent)}`} title={tr("Change %: {{value0}}", { value0: changePercentLabel })}>{changePercentLabel}</td>}
                                        {showMagicNumberCol && <td className={`px-1.5 py-[2px] ${cellDividerClass} text-center text-zinc-100 tabular-nums whitespace-nowrap`} title={tr("Magic Number: {{value0}}", { value0: order.magicNumber ?? '-' })}>{order.magicNumber ?? '-'}</td>}
                                        {showCommentCol && <td className="px-1.5 py-[2px] text-center text-zinc-100 whitespace-nowrap" title={tr("Comment: {{value0}}", { value0: order.comment || '-' })}>{order.comment || '-'}</td>}
                                    </tr>
                                </Fragment>
                            );
                        })}
                        {historyVirtualWindow.bottomSpacerHeight > 0 && (
                            <tr aria-hidden="true" data-rtx-spacer="true" className="rtx-history-spacer-row" style={{ height: historyVirtualWindow.bottomSpacerHeight }}>
                                <td colSpan={Math.max(1, visibleColumnCount)} style={{ height: historyVirtualWindow.bottomSpacerHeight, padding: 0, border: 0, lineHeight: 0 }} />
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            <div
                ref={historySummaryBarRef}
                className="rtx-history-summary-bar shrink-0 z-10 overflow-hidden"
            >
                <table
                    ref={historySummaryTableRef}
                    className="rtx-history-table rtx-history-summary-table w-full text-center border-collapse"
                    style={{
                        fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif',
                        fontVariantNumeric: 'tabular-nums',
                        tableLayout: 'fixed',
                    }}
                >
                    <colgroup ref={historySummaryColgroupRef}>
                        <col />
                        {isColumnVisible('commission') && <col />}
                        {isColumnVisible('swap') && <col />}
                        {isColumnVisible('fee') && <col />}
                        <col />
                        {isColumnVisible('changePercent') && <col />}
                        {isColumnVisible('magicNumber') && <col />}
                        {isColumnVisible('comment') && <col />}
                    </colgroup>
                    <tfoot className="rtx-history-table__foot">
                        <tr className="rtx-history-summary-row">
                            <td>
                                <div role="group" aria-label={tr('History financial summary')} className="rtx-history-summary-values">
                                    <span className="rtx-history-summary-status" aria-hidden="true">
                                        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
                                            <circle cx="6" cy="6" r="4.5" stroke="currentColor" />
                                            <path d="M3.5 6h5" stroke="currentColor" />
                                        </svg>
                                    </span>
                                    {([
                                        ['Profit', financialSummary.profit],
                                        ['Credit', financialSummary.credit],
                                        ['Deposit', financialSummary.deposit],
                                        ['Withdrawal', financialSummary.withdrawal],
                                        ['Balance', accountBalance],
                                    ] as const).map(([label, value]) => (
                                        <span key={label} className="rtx-history-summary-metric" title={value === null ? (
                                            label === 'Balance' ? tr('Account balance unavailable')
                                                : label === 'Profit' ? tr(dealsPending ? 'Loading complete deal history' : 'Complete backend deal history unavailable')
                                                    : balanceHistoryError ?? tr(balanceHistory === null ? 'Balance history loading' : 'Balance history timestamps unavailable')
                                        ) : undefined}>
                                            <span className="rtx-history-summary-label">{tr(label)}:</span>{' '}
                                            <span className="rtx-history-summary-value">{formatSummaryMoney(value)}</span>{' '}
                                        </span>
                                    ))}
                                </div>
                            </td>
                            {isColumnVisible('commission') && <td className={moneyColor(financialSummary.commission)} aria-label={tr('Total commission')}>{formatSummaryMoney(financialSummary.commission)}</td>}
                            {isColumnVisible('swap') && <td className={moneyColor(financialSummary.swap)} aria-label={tr('Total swap')}>{formatSummaryMoney(financialSummary.swap)}</td>}
                            {isColumnVisible('fee') && <td className={moneyColor(financialSummary.fee)} aria-label={tr('Total fee')}>{formatSummaryMoney(financialSummary.fee)}</td>}
                            <td className={moneyColor(financialSummary.grossProfit)} aria-label={tr('Total gross profit')}>{formatSummaryMoney(financialSummary.grossProfit)}</td>
                            {isColumnVisible('changePercent') && <td />}
                            {isColumnVisible('magicNumber') && <td />}
                            {isColumnVisible('comment') && <td />}
                        </tr>
                    </tfoot>
                </table>
            </div>

            {historyContextMenu && (
                <ContextMenu
                    variant={isLightSkin ? 'mt5-light' : 'mt5-dark'}
                    density="compact"
                    items={buildHistoryContextMenuItems(historyContextMenu.trade)}
                    position={{ x: historyContextMenu.x, y: historyContextMenu.y }}
                    onClose={() => setHistoryContextMenu(null)}
                />
            )}

            {customPeriodDialogOpen && (
                <div
                    className="rtx-history-period-backdrop fixed inset-0 z-[4100] flex items-center justify-center bg-transparent"
                    onMouseDown={(event) => {
                        if (event.target === event.currentTarget) setCustomPeriodDialogOpen(false);
                    }}
                >
                    <form
                        ref={customPeriodDialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-label={tr('Custom history period')}
                        tabIndex={-1}
                        style={customPeriodDrag.dragStyle}
                        className="rtx-history-period-dialog w-[360px] rounded-sm border border-zinc-600 bg-[#202126] p-4 text-[12px] text-zinc-200 shadow-2xl"
                        onSubmit={(event) => {
                            event.preventDefault();
                            applyCustomPeriod();
                        }}
                    >
                        <div className="mb-3 text-[13px] font-semibold" {...customPeriodDrag.dragHandleProps}>{tr('Custom Period')}</div>
                        <div className="grid grid-cols-2 gap-3">
                            <label className="flex flex-col gap-1">
                                <span>{tr('From')}</span>
                                <input
                                    aria-label={tr('From')}
                                    type="date"
                                    value={customPeriodDraft.from}
                                    onChange={(event) => setCustomPeriodDraft(current => ({ ...current, from: event.target.value }))}
                                    className="rtx-history-period-input rounded-sm border border-zinc-600 bg-[#15161a] px-2 py-1.5 text-zinc-100"
                                />
                            </label>
                            <label className="flex flex-col gap-1">
                                <span>{tr('To')}</span>
                                <input
                                    aria-label={tr('To')}
                                    type="date"
                                    value={customPeriodDraft.to}
                                    onChange={(event) => setCustomPeriodDraft(current => ({ ...current, to: event.target.value }))}
                                    className="rtx-history-period-input rounded-sm border border-zinc-600 bg-[#15161a] px-2 py-1.5 text-zinc-100"
                                />
                            </label>
                        </div>
                        {customPeriodError && <div role="alert" className="mt-2 text-[#ff7676]">{tr(customPeriodError)}</div>}
                        <div className="mt-4 flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setCustomPeriodDialogOpen(false)}
                                className="rounded-sm border border-zinc-600 px-3 py-1.5 hover:bg-zinc-700/60"
                            >
                                {tr('Cancel')}
                            </button>
                            <button
                                type="submit"
                                className="rtx-history-period-apply rounded-sm bg-[#0078d4] px-3 py-1.5 text-white hover:bg-[#1686d9]"
                            >
                                {tr('Apply')}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}
