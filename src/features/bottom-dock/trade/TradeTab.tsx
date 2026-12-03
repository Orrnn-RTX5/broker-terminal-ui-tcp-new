import { lazy, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getLiveQuotesVersion, subscribeLiveQuotes } from '../../../services/liveQuotes';
import { applyLiveQuoteToPosition, getLivePositionProfit } from '../../../services/livePositionMetrics';
import { getPositionAggregatesForArray } from '../../../services/livePositionAggregates';
import { RetainedLazyFeature } from '../../../startup/RetainedLazyFeature';
import { translateUi, useUiTranslation } from '../../../hooks/useUiTranslation';
import { useDialogFocusScope } from '../../../hooks/useDialogFocusScope';
import { useDraggableSheet } from '../../../hooks/useDraggableSheet';
import { useAppStore, type Account } from '../../../store/useAppStore';
import { useIsReadOnlySession } from '../../../services/readOnlySession';
import { useChartSettingsStore } from '../../../store/useChartSettingsStore';
import { useOneClickTrading } from '../../../store/useSettingsStore';
import { isOneClickTradingAccepted, useOneClickDisclaimerStore } from '../../../store/useOneClickDisclaimerStore';
import type { ToolboxTradePosition } from '../../../hooks/useToolboxTradeData';
import { ContextMenu, type ContextMenuItemConfig } from '../../../components/ui/ContextMenu';
import { Icon } from '../../../components/ui/Icon';
import { resolveSymbolPriceDigits } from '../../../components/market-watch/marketWatchPanelModel';
import { formatPrice } from '../../../utils/symbolUtils';
import { rememberTradeHistoryPositionLevels } from '../../../utils/tradeHistoryLevelCache';
import {
  resolveTradeAccountMetrics,
  resolveTradeProfit,
  toBackendFinancialNumber,
} from '../../../components/BottomDock.trade';
import { getExposureContractSize } from '../../../components/BottomDock.exposure';
import { onCommittedBrokerAccountSessionScopeChange } from '../../../services/brokerSession';
import { TRADE_MODIFIED_EVENT, type TradeModifiedEventDetail } from '../../../contracts/terminalEvents';
import type {
  BulkCancelOrdersAction,
  CancelOrderAction,
  CancelOrderWithoutConfirmAction,
  CloseBulkPositionsAction,
  ClosePositionAction,
  ModifyPositionAction,
} from '../../../contracts/tradeActions';
import { PendingOrdersPanel, type PendingOrderView } from './PendingOrdersPanel';
import { safeReadBoolean, safeReadJson, safeReadString } from '../preferences';
import {
  readSessionString,
  SESSION_VIEW_KEYS,
  subscribeWorkspaceViewReset,
  writeSessionString,
} from '../../../services/sessionViewState';
import { escapeHtml } from '../reporting';
import { getCurrentBrokerAccountSessionScopeKey, normalizeTradeSymbol } from '../sessionScope';
import { TradeTable } from './TradeTable';
import { closePositionsBy, buildCloseByPairKey, findCloseByCounterpart, readCloseByLegTicket } from '../../../api/closeBy';
import { handleStalePositionRefusal, requestPositionsRefresh } from '../../../utils/stalePositionRefusal';
import { publishOrderFeedback } from '../../../app/trading/orderFeedback';
import { useConfirmStore } from '../../../store/useConfirmStore';
import { feedbackLabel, feedbackValue } from '../../../utils/uiFeedback';
import { formatOrderError } from '../../../utils/orderError';
import { dispatchChartPositionAction } from '../../../utils/chartTradeControls';
import { BINARY_ORDER_TRAILING_MAX_POINTS } from '../../../services/binaryTcpOrderClient';
import { api } from '../../../services/api';
import {
  ALL_TRADE_COLUMNS,
  clampTradeColumnWidth,
  computeTradeChangePercent,
  computeTradeMarketValue,
  DEFAULT_TRADE_COLUMNS,
  DEFAULT_TRADE_COLUMN_WIDTHS,
  DEFAULT_TRADE_FOOTER_METRICS,
  formatTradeChangePercentValue,
  formatTradeGroupedNumber,
  formatTradeTimestamp,
  METRIC_UNAVAILABLE,
  normalizeTradeColumnWidths,
  readTradeMagicNumber,
  TRADE_AUTO_ARRANGE_STORAGE_KEY,
  TRADE_COLUMN_DEFS,
  TRADE_COLUMN_STORAGE_KEY,
  TRADE_COLUMN_WIDTH_STORAGE_KEY,
  TRADE_DEFAULT_SORT_DIRECTION,
  TRADE_FOOTER_METRIC_DEFS,
  TRADE_FOOTER_METRIC_STORAGE_KEY,
  TRADE_GRID_STORAGE_KEY,
  TRADE_PROFIT_MODE_STORAGE_KEY,
  TRADE_SHOW_MILLISECONDS_STORAGE_KEY,
  TRADE_SHOW_ON_CHARTS_AUTO_UPDATE_STORAGE_KEY,
  TRADE_VOLUME_MODE_STORAGE_KEY,
  type TradeColumnKey,
  type TradeColumnVisibility,
  type TradeColumnWidthKey,
  type TradeColumnWidths,
  type TradeFooterMetricKey,
  type TradeFooterMetricVisibility,
  type TradeProfitMode,
  type TradeSortColumn,
  type TradeSortState,
  type TradeVolumeMode,
} from './tradeTabModel';

const ModifyPositionDialog = lazy(() => import('../../../components/ModifyPositionDialog').then(module => ({ default: module.ModifyPositionDialog })));
const EMPTY_PENDING_POSITIONS: ToolboxTradePosition[] = [];
const TRAILING_STOP_PRESETS = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95] as const;

type ModifyPositionContext = {
  position: ToolboxTradePosition;
  sessionScope: string;
  kind: 'position' | 'pending-order';
  mode?: 'modify' | 'close';
};

type CustomTrailingContext = {
  ticket: number;
  symbol: string;
  sessionScope: string;
};

type TradeTabProps = {
  positions: ToolboxTradePosition[];
  pendingPositions?: ToolboxTradePosition[];
  account: Account | null;
  instrumentCatalog?: readonly unknown[];
  onClosePosition: ClosePositionAction;
  onModifyPosition: ModifyPositionAction;
  onCancelOrder?: CancelOrderAction;
  onCancelBulkOrders?: BulkCancelOrdersAction;
  onCancelOrderWithoutConfirm?: CancelOrderWithoutConfirmAction;
  onCloseBulk?: CloseBulkPositionsAction;
  formatMoney: (value: number | null | undefined) => string;
  loading: boolean;
  error: string | null;
};

// Pass only displayed data and actions. Transport timestamps/status otherwise
// defeat memo() and repaint the entire table when no trade values changed.
const noopSubscribe = () => () => {};
const zeroSnapshot = () => 0;

const readPositionKeyToken = (value: unknown): string => {
    if (value === undefined || value === null) return '';
    const text = String(value).trim();
    if (!text) return '';
    const numeric = Number(text);
    return Number.isFinite(numeric) && numeric === 0 ? '' : text;
};

const resolvePositionTicket = (pos?: ToolboxTradePosition | null): number | null => {
    if (!pos) return null;
    const idNum = Number(pos.id);
    if (Number.isSafeInteger(idNum) && idNum > 0) return idNum;
    const ticketNum = Number(pos.ticket);
    if (Number.isSafeInteger(ticketNum) && ticketNum > 0) return ticketNum;
    return null;
};

const isSupportedOpenPosition = (pos?: ToolboxTradePosition | null): pos is ToolboxTradePosition => {
    if (!pos) return false;
    const placementState = pos.placementState;
    if (placementState && !['filled', 'confirmed'].includes(placementState)) return false;
    return resolvePositionTicket(pos) !== null;
};

const readPositionTrailingStop = (pos?: ToolboxTradePosition | null): number => {
    if (!pos) return 0;
    const raw = (pos as { trailing_stop?: unknown; trailingStop?: unknown }).trailing_stop
        ?? (pos as { trailingStop?: unknown }).trailingStop
        ?? 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const canReverseOpenPosition = (pos?: ToolboxTradePosition | null): boolean => {
    if (!isSupportedOpenPosition(pos)) return false;
    const symbol = String(pos.symbol ?? '').trim();
    if (!symbol || symbol === '-') return false;
    const side = String(pos.side ?? '').trim().toUpperCase();
    if (side !== 'BUY' && side !== 'SELL') return false;
    const volume = Number(pos.volume ?? (pos as { quantity?: unknown }).quantity);
    return Number.isFinite(volume) && volume > 0;
};

export const TradeTab = memo(function TradeTab({
    positions,
    pendingPositions = EMPTY_PENDING_POSITIONS,
    account,
    instrumentCatalog,
    onClosePosition,
    onCancelOrder,
    onCancelBulkOrders,
    onCancelOrderWithoutConfirm,
    onCloseBulk,
    formatMoney,
    loading,
    error,
}: TradeTabProps) {
    const tr = useUiTranslation();
    const accountId = useAppStore(s => s.accountId);
    const isReadOnly = useIsReadOnlySession();
    const oneClickTradingSetting = useOneClickTrading();
    const acceptedInSession = useOneClickDisclaimerStore(s => s.acceptedInSession);
    const oneClickTrading = oneClickTradingSetting && acceptedInSession;
    const [modifyPositionContext, setModifyPositionContext] = useState<ModifyPositionContext | null>(null);
    const modifyPosition = modifyPositionContext?.position ?? null;
    const [sortState, setSortState] = useState<TradeSortState>(null);
    const [tradeContextMenu, setTradeContextMenu] = useState<{ x: number; y: number; position?: ToolboxTradePosition } | null>(null);
    const [footerMetricMenu, setFooterMetricMenu] = useState<{
        x: number;
        y: number;
        trigger: HTMLButtonElement;
    } | null>(null);
    const [columnVisibility, setColumnVisibility] = useState<TradeColumnVisibility>(() => safeReadJson(TRADE_COLUMN_STORAGE_KEY, DEFAULT_TRADE_COLUMNS));
    const [columnWidths, setColumnWidths] = useState<TradeColumnWidths>(() => normalizeTradeColumnWidths(safeReadJson(TRADE_COLUMN_WIDTH_STORAGE_KEY, DEFAULT_TRADE_COLUMN_WIDTHS)));
    const [footerMetricVisibility, setFooterMetricVisibility] = useState<TradeFooterMetricVisibility>(() => safeReadJson(TRADE_FOOTER_METRIC_STORAGE_KEY, DEFAULT_TRADE_FOOTER_METRICS));
    const [profitMode, setProfitMode] = useState<TradeProfitMode>(() => safeReadString(TRADE_PROFIT_MODE_STORAGE_KEY, ['money', 'points'] as const, 'money'));
    const [volumeMode, setVolumeMode] = useState<TradeVolumeMode>(() => safeReadString(TRADE_VOLUME_MODE_STORAGE_KEY, ['lots', 'amounts'] as const, 'lots'));
    const [showMilliseconds, setShowMilliseconds] = useState<boolean>(() => safeReadBoolean(TRADE_SHOW_MILLISECONDS_STORAGE_KEY, false));
    const [autoArrange, setAutoArrange] = useState<boolean>(() => safeReadBoolean(TRADE_AUTO_ARRANGE_STORAGE_KEY, true));
    const [showGrid, setShowGrid] = useState<boolean>(() => safeReadBoolean(TRADE_GRID_STORAGE_KEY, true));
    const [showOnChartsAutoUpdate, setShowOnChartsAutoUpdate] = useState<boolean>(() => safeReadBoolean(TRADE_SHOW_ON_CHARTS_AUTO_UPDATE_STORAGE_KEY, true));
    const [selectedPositionKey, setSelectedPositionKey] = useState<string | null>(null);
    const [customTrailingContext, setCustomTrailingContext] = useState<CustomTrailingContext | null>(null);
    const [customTrailingDraft, setCustomTrailingDraft] = useState('');
    const [customTrailingError, setCustomTrailingError] = useState<string | null>(null);
    const [isSubmittingCustomTrailing, setIsSubmittingCustomTrailing] = useState(false);
    const customTrailingDialogRef = useRef<HTMLFormElement>(null);
    const customTrailingInputRef = useRef<HTMLInputElement>(null);
    const tradeTabRef = useRef<HTMLDivElement>(null);

    const closeCustomTrailingDialog = useCallback(() => {
        setCustomTrailingContext(null);
        setCustomTrailingDraft('');
        setCustomTrailingError(null);
        setIsSubmittingCustomTrailing(false);
    }, []);

    useDialogFocusScope({
        isOpen: customTrailingContext !== null,
        dialogRef: customTrailingDialogRef,
        initialFocusRef: customTrailingInputRef,
        onClose: closeCustomTrailingDialog,
    });

    const customTrailingDrag = useDraggableSheet({
        isOpen: customTrailingContext !== null,
        elementRef: customTrailingDialogRef,
    });
    const [resizingColumn, setResizingColumn] = useState<TradeColumnWidthKey | null>(null);
    const columnResizeRef = useRef<{ key: TradeColumnWidthKey; startX: number; startWidth: number } | null>(null);

    // Local trade overrides: track modified fields since the Gateway API can lag after modification.
    const [tradeOverrides, setTradeOverrides] = useState<Record<number, {
        sl: number;
        tp: number;
        comment?: string;
        updatedAt?: number;
        baseSl?: number;
        baseTp?: number;
    }>>({});

    const openModifyPosition = useCallback((position: ToolboxTradePosition) => {
        if (isReadOnly) return;
        setModifyPositionContext({
            position,
            sessionScope: getCurrentBrokerAccountSessionScopeKey(),
            kind: 'position',
            mode: 'modify',
        });
    }, [isReadOnly]);

    const openClosePosition = useCallback((position: ToolboxTradePosition) => {
        if (isReadOnly) return;
        setModifyPositionContext({
            position,
            sessionScope: getCurrentBrokerAccountSessionScopeKey(),
            kind: 'position',
            mode: 'close',
        });
    }, [isReadOnly]);

    const [tradeView, setTradeView] = useState<'positions' | 'pending'>(() => (
        readSessionString(SESSION_VIEW_KEYS.tradeView, ['positions', 'pending'] as const, 'positions')
    ));
    useEffect(() => {
        writeSessionString(SESSION_VIEW_KEYS.tradeView, tradeView);
    }, [tradeView]);
    useEffect(() => subscribeWorkspaceViewReset(() => {
        setTradeView('positions');
    }), []);
    const [pendingHeaderActionsHost, setPendingHeaderActionsHost] = useState<HTMLDivElement | null>(null);
    const pendingCount = useAppStore((s) => s.orders?.length ?? 0);

    const openModifyPendingOrder = useCallback((order: PendingOrderView) => {
        if (isReadOnly) return;
        const position = {
            id: order.ticket,
            symbol: order.symbol,
            side: order.side,
            volume: order.volume,
            openPrice: order.price,
            sl: order.sl,
            tp: order.tp,
            orderType: order.orderType,
            limitPrice: order.limitPrice ?? null,
            expiry: order.expiry ?? null,
            timeInForce: order.timeInForce ?? 'GTC',
            ...(order.digits !== undefined ? { digits: order.digits } : {}),
        } as unknown as ToolboxTradePosition;
        setModifyPositionContext({
            position,
            sessionScope: getCurrentBrokerAccountSessionScopeKey(),
            kind: 'pending-order',
        });
    }, [isReadOnly]);

    // Position and placement updates arrive directly from useToolboxTradeData;
    // quote ticks do not subscribe this table or delay confirmed trade changes.

    useEffect(() => {
        const handleTradeModified = (event: Event) => {
            const detail = (event as CustomEvent<TradeModifiedEventDetail>).detail;
            const id = Number(detail?.id);
            const symbol = normalizeTradeSymbol(detail?.symbol);
            const sl = Number(detail?.sl);
            const tp = Number(detail?.tp);
            const comment = typeof detail?.comment === 'string' ? detail.comment : undefined;
            const sessionScope = String(detail?.sessionScope ?? '');
            if (
                !Number.isSafeInteger(id)
                || id <= 0
                || !symbol
                || !Number.isFinite(sl)
                || !Number.isFinite(tp)
                || sessionScope !== getCurrentBrokerAccountSessionScopeKey()
            ) return;

            const existingPosition = useAppStore.getState().positions.find(position => (
                position.id === id
                && normalizeTradeSymbol(position.symbol) === symbol
            ));
            if (!existingPosition) return;
            const baseSl = Number(existingPosition.price_sl ?? existingPosition.sl ?? 0);
            const baseTp = Number(existingPosition.price_tp ?? existingPosition.tp ?? 0);
            rememberTradeHistoryPositionLevels([
                { ...existingPosition, id, sl, tp, price_sl: sl, price_tp: tp },
            ], useAppStore.getState().accountId);
            setTradeOverrides(prev => ({
                ...prev,
                [id]: {
                    sl,
                    tp,
                    comment: comment ?? prev[id]?.comment,
                    updatedAt: Date.now(),
                    baseSl,
                    baseTp,
                },
            }));
        };
        window.addEventListener(TRADE_MODIFIED_EVENT, handleTradeModified);
        return () => window.removeEventListener(TRADE_MODIFIED_EVENT, handleTradeModified);
    }, []);

    useEffect(() => {
        setTradeOverrides(prev => {
            const entries = Object.entries(prev);
            if (entries.length === 0) return prev;
            let changed = false;
            const next = { ...prev };
            for (const [key, override] of entries) {
                const ticketId = Number(key);
                const pos = positions.find(p => Number(p?.id) === ticketId);
                if (!pos) {
                    delete next[ticketId];
                    changed = true;
                    continue;
                }
                const backendSl = Number(pos?.price_sl ?? pos?.sl ?? 0);
                const backendTp = Number(pos?.price_tp ?? pos?.tp ?? 0);
                const matchesOverride = Math.abs(backendSl - override.sl) <= 1e-8
                    && Math.abs(backendTp - override.tp) <= 1e-8;
                const changedFromBase = (
                    (override.baseSl !== undefined && Math.abs(backendSl - override.baseSl) > 1e-8)
                    || (override.baseTp !== undefined && Math.abs(backendTp - override.baseTp) > 1e-8)
                );
                if (matchesOverride || changedFromBase) {
                    delete next[ticketId];
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [positions]);

    useEffect(() => onCommittedBrokerAccountSessionScopeChange(() => {
        setModifyPositionContext(null);
        closeCustomTrailingDialog();
        setTradeOverrides({});
        setSelectedPositionKey(null);
        setTradeContextMenu(null);
    }), [closeCustomTrailingDialog]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_COLUMN_STORAGE_KEY, JSON.stringify(columnVisibility));
    }, [columnVisibility]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_COLUMN_WIDTH_STORAGE_KEY, JSON.stringify(columnWidths));
    }, [columnWidths]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_FOOTER_METRIC_STORAGE_KEY, JSON.stringify(footerMetricVisibility));
    }, [footerMetricVisibility]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_PROFIT_MODE_STORAGE_KEY, profitMode);
    }, [profitMode]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_VOLUME_MODE_STORAGE_KEY, volumeMode);
    }, [volumeMode]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_SHOW_MILLISECONDS_STORAGE_KEY, String(showMilliseconds));
    }, [showMilliseconds]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_AUTO_ARRANGE_STORAGE_KEY, String(autoArrange));
    }, [autoArrange]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_GRID_STORAGE_KEY, String(showGrid));
    }, [showGrid]);

    useEffect(() => {
        window.localStorage.setItem(TRADE_SHOW_ON_CHARTS_AUTO_UPDATE_STORAGE_KEY, String(showOnChartsAutoUpdate));
    }, [showOnChartsAutoUpdate]);

    const [isLightSkin, setIsLightSkin] = useState(false);
    useEffect(() => {
        const root = document.documentElement;
        const check = () => setIsLightSkin(root.classList.contains('rtx-skin-untitled-light'));
        check();
        const obs = new MutationObserver(check);
        obs.observe(root, { attributes: true, attributeFilter: ['class'] });
        return () => obs.disconnect();
    }, []);

    const activeCount = positions.length;
    // Per-symbol aggregates are cached per positions array: O(N) once per backend write, not per tick.
    const activeAgg = useMemo(() => getPositionAggregatesForArray(positions), [positions]);

    // Level signature (not the array identity) gates the history cache write, as before.
    const positionLevelSignature = useMemo(() => (
        positions
            .map((pos: ToolboxTradePosition) => [
                pos?.id ?? '',
                pos?.symbol ?? '',
                pos?.side ?? '',
                pos?.volume ?? '',
                pos?.openPrice ?? pos?.price_open ?? '',
                pos?.openTime ?? pos?.time_create ?? '',
                pos?.price_sl ?? pos?.sl ?? '',
                pos?.price_tp ?? pos?.tp ?? '',
            ].join(':'))
            .join('|')
    ), [positions]);

    useEffect(() => {
        rememberTradeHistoryPositionLevels(positions, accountId);
    // The stable signature intentionally prevents store object churn from rewriting the cache.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [accountId, positionLevelSignature]);

    const totalSwap = activeAgg.totalSwap;
    const totalCommission = activeAgg.totalCommission;
    const [metricsNow, setMetricsNow] = useState(Date.now);
    const isAccountActive = account !== null;
    useEffect(() => {
        if (!isAccountActive) return undefined;
        setMetricsNow((prev) => {
            const now = Date.now();
            return now > prev ? now : prev;
        });
        const timer = window.setInterval(() => setMetricsNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [isAccountActive, account]);
    const effectiveMetricsNow = metricsNow;
    const baseAccountResolution = useMemo(
        () => resolveTradeAccountMetrics(account, effectiveMetricsNow),
        [account, effectiveMetricsNow],
    );
    const accountCredit = baseAccountResolution.credit;
    useEffect(() => {
        if (!account?.publicationToken) return;
        let nextFrame = 0;
        const frame = window.requestAnimationFrame(() => {
            nextFrame = window.requestAnimationFrame(() => {
                window.dispatchEvent(new CustomEvent('rtx:account-metrics-rendered', {
                    detail: { publication_token: account.publicationToken, rendered_at: performance.now() },
                }));
            });
        });
        return () => { window.cancelAnimationFrame(frame); window.cancelAnimationFrame(nextFrame); };
    }, [account?.publicationToken, account?.metricsScope]);

    const formatMarginLevel = useCallback((value: number | null | undefined) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) return METRIC_UNAVAILABLE;
        return `${value.toFixed(2)}%`;
    }, []);

    const formatTradeTime = useCallback((value?: number | string | null) => (
        formatTradeTimestamp(value, showMilliseconds)
    ), [showMilliseconds]);

    // Spec digits only (position, registered catalog, live tick, store catalog); unknown renders raw (never guessed).
    const lookupTradeTickDigits = useCallback((symbol: string, positionDigits?: unknown): number | null => {
        return resolveSymbolPriceDigits(symbol, positionDigits);
    }, []);

    const formatTradePrice = useCallback((value: unknown, symbol: string, positionDigits?: unknown) => {
        const price = Number(value);
        return Number.isFinite(price) && price > 0 ? formatPrice(price, lookupTradeTickDigits(symbol, positionDigits) ?? undefined) : '-';
    }, [lookupTradeTickDigits]);

    const formatTradeLevel = useCallback((value: unknown, symbol: string, positionDigits?: unknown) => {
        const price = Number(value);
        return Number.isFinite(price) && price > 0 ? formatPrice(price, lookupTradeTickDigits(symbol, positionDigits) ?? undefined) : '—';
    }, [lookupTradeTickDigits]);

    const getTradeTimeValue = useCallback((value?: number | string | null) => {
        if (value === undefined || value === null || value === '' || value === 0) return 0;
        const numericValue = Number(String(value).trim());
        if (Number.isFinite(numericValue)) return numericValue > 1_000_000_000_000 ? numericValue : numericValue * 1000;
        const parsed = new Date(String(value)).getTime();
        return Number.isFinite(parsed) ? parsed : 0;
    }, []);

    const getSortValue = useCallback((pos: ToolboxTradePosition, column: TradeSortColumn): string | number => {
        switch (column) {
            case 'symbol':
                return String(pos.symbol ?? '').toUpperCase();
            case 'ticket':
                return Number(pos.ticket ?? pos.id ?? 0);
            case 'time_create':
                return getTradeTimeValue(pos.time_create ?? pos.openTime ?? pos.open_time ?? pos.time);
            case 'profit': {
                const fallbackProfit = Number(pos.profit ?? pos.unrealizedPnL ?? 0);
                return getLivePositionProfit(pos) ?? (Number.isFinite(fallbackProfit) ? fallbackProfit : 0);
            }
            default:
                return '';
        }
    }, [getTradeTimeValue]);

    const toggleSort = useCallback((column: TradeSortColumn) => {
        setSortState(prev => {
            if (!prev || prev.column !== column) {
                return { column, direction: TRADE_DEFAULT_SORT_DIRECTION[column] };
            }
            return { column, direction: prev.direction === 'asc' ? 'desc' : 'asc' };
        });
    }, []);

    const isColumnVisible = useCallback((key: TradeColumnKey) => columnVisibility[key] !== false, [columnVisibility]);

    const toggleColumn = useCallback((key: TradeColumnKey) => {
        setColumnVisibility(prev => ({ ...prev, [key]: prev[key] === false }));
    }, []);

    const showAllTradeColumns = useCallback(() => {
        setColumnVisibility(ALL_TRADE_COLUMNS);
    }, []);

    const resetTradeColumns = useCallback(() => {
        setColumnVisibility(DEFAULT_TRADE_COLUMNS);
        setColumnWidths(DEFAULT_TRADE_COLUMN_WIDTHS);
    }, []);

    const isFooterMetricVisible = useCallback((key: TradeFooterMetricKey) => footerMetricVisibility[key] !== false, [footerMetricVisibility]);

    const toggleFooterMetric = useCallback((key: TradeFooterMetricKey) => {
        setFooterMetricVisibility(prev => ({ ...prev, [key]: prev[key] === false }));
    }, []);

    const resetFooterMetrics = useCallback(() => {
        setFooterMetricVisibility({ ...DEFAULT_TRADE_FOOTER_METRICS });
    }, []);

    const toggleFooterMetricMenu = useCallback((trigger: HTMLButtonElement, position?: { x: number; y: number }) => {
        const rect = trigger.getBoundingClientRect();
        setFooterMetricMenu(prev => (
            prev ? null : { x: position?.x ?? rect.left, y: position?.y ?? rect.bottom + 2, trigger }
        ));
    }, []);

    const footerMetricMenuItems = useMemo<ContextMenuItemConfig[]>(() => [
        { label: 'Reset Metrics', action: resetFooterMetrics, autoClose: false },
        { divider: true, label: '' },
        ...TRADE_FOOTER_METRIC_DEFS.map(metric => ({
            label: metric.label,
            checked: isFooterMetricVisible(metric.key),
            action: () => toggleFooterMetric(metric.key),
            autoClose: false,
        })),
    ], [isFooterMetricVisible, resetFooterMetrics, toggleFooterMetric]);

    const visibleFooterMetrics = useMemo(
        () => TRADE_FOOTER_METRIC_DEFS.filter(metric => (
            isFooterMetricVisible(metric.key)
            && (metric.key !== 'credit' || accountCredit !== 0)
        )),
        [accountCredit, isFooterMetricVisible]
    );



    const visibleTradeColumns = useMemo(
        () => TRADE_COLUMN_DEFS.filter(column => isColumnVisible(column.key)),
        [isColumnVisible]
    );

    const visibleTradeTableWidth = useMemo(() => {
        const effectiveCloseWidth = clampTradeColumnWidth('close', columnWidths.close);
        return (
            columnWidths.symbol
            + visibleTradeColumns.reduce((total, column) => total + columnWidths[column.key], 0)
            + effectiveCloseWidth
        );
    }, [columnWidths, visibleTradeColumns]);
    const footerProfitColumnWidth = `${(columnWidths.profit / visibleTradeTableWidth) * 100}%`;
    const footerCloseColumnWidth = `${(clampTradeColumnWidth('close', columnWidths.close) / visibleTradeTableWidth) * 100}%`;

    const visibleOptionalColumnCount = useMemo(
        () => visibleTradeColumns.length,
        [visibleTradeColumns]
    );

    const startColumnResize = useCallback((event: React.MouseEvent, key: TradeColumnWidthKey) => {
        event.preventDefault();
        event.stopPropagation();
        columnResizeRef.current = {
            key,
            startX: event.clientX,
            startWidth: columnWidths[key],
        };
        setResizingColumn(key);
    }, [columnWidths]);

    useEffect(() => {
        if (!resizingColumn) return undefined;

        const previousCursor = document.body.style.cursor;
        const previousUserSelect = document.body.style.userSelect;
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';

        const handleMouseMove = (event: MouseEvent) => {
            const resizeState = columnResizeRef.current;
            if (!resizeState) return;
            const nextWidth = resizeState.startWidth + event.clientX - resizeState.startX;
            setColumnWidths(prev => ({
                ...prev,
                [resizeState.key]: clampTradeColumnWidth(resizeState.key, nextWidth),
            }));
        };

        const handleMouseUp = () => {
            columnResizeRef.current = null;
            setResizingColumn(null);
        };

        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        return () => {
            document.body.style.cursor = previousCursor;
            document.body.style.userSelect = previousUserSelect;
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [resizingColumn]);

    const getPositionKey = useCallback((pos: ToolboxTradePosition) => {
        const primaryId = readPositionKeyToken(pos.id) || readPositionKeyToken(pos.ticket);
        return [
            pos.account_login ?? '',
            pos.clientOrderId ?? '',
            primaryId,
            pos.symbol ?? '',
            pos.side ?? '',
            pos.time_create ?? pos.openTime ?? '',
        ].join(':');
    }, []);

    // Subscribe to liveQuotes inside TradeTab ONLY while Sort-by-Profit is active.
    const isProfitSortActive = sortState?.column === 'profit' && activeCount > 0;
    const profitSortQuotesVersion = useSyncExternalStore(
        isProfitSortActive ? subscribeLiveQuotes : noopSubscribe,
        isProfitSortActive ? getLiveQuotesVersion : zeroSnapshot,
        zeroSnapshot,
    );
    const profitSortVersion = isProfitSortActive ? profitSortQuotesVersion : 0;

    const sortedArrayPositions = useMemo(() => {
        if (!sortState) return positions;
        const directionMultiplier = sortState.direction === 'asc' ? 1 : -1;
        const column = sortState.column;
        if (column === 'profit') {
            const keyed = positions.map((pos, index) => ({
                pos,
                index,
                val: Number(getSortValue(pos, 'profit')),
            }));
            keyed.sort((a, b) => {
                const diff = a.val - b.val;
                return diff !== 0 ? diff * directionMultiplier : a.index - b.index;
            });
            return keyed.map((entry) => entry.pos);
        }
        return [...positions].sort((a: ToolboxTradePosition, b: ToolboxTradePosition) => {
            const aValue = getSortValue(a, column);
            const bValue = getSortValue(b, column);
            const comparison = typeof aValue === 'string' || typeof bValue === 'string'
                ? String(aValue).localeCompare(String(bValue), undefined, { numeric: true })
                : Number(aValue) - Number(bValue);
            return comparison * directionMultiplier;
        });
    // profitSortVersion re-sorts on quote batches, only while Sort-by-Profit is active.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [positions, sortState, getSortValue, profitSortVersion]);

    const displayedLivePositions = useMemo(() => {
        if (pendingPositions.length === 0) return sortedArrayPositions;
        return [...pendingPositions, ...sortedArrayPositions];
    }, [pendingPositions, sortedArrayPositions]);

    useEffect(() => {
        if (!selectedPositionKey) return;
        if (!positions.some((position: ToolboxTradePosition) => getPositionKey(position) === selectedPositionKey)) {
            setSelectedPositionKey(null);
        }
    }, [getPositionKey, positions, selectedPositionKey]);

    useEffect(() => {
        if (!selectedPositionKey) return;
        const clearSelection = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element) {
                const row = target.closest('.rtx-trade-row');
                if (row && tradeTabRef.current?.contains(row)) return;
                // The Trade context menu is portalled outside this panel.
                if (tradeContextMenu && target.closest('[role="menu"]')) return;
            }
            setSelectedPositionKey(null);
        };
        document.addEventListener('pointerdown', clearSelection, true);
        return () => document.removeEventListener('pointerdown', clearSelection, true);
    }, [selectedPositionKey, tradeContextMenu]);

    const getTradePointsValue = useCallback((pos: ToolboxTradePosition) => {
        const openPrice = Number(pos.price_open ?? pos.open_price ?? pos.openPrice ?? pos.entryPrice ?? pos.price);
        const currentPrice = Number(pos.price_current ?? pos.current_price ?? pos.currentPrice ?? pos.livePrice);
        if (pos.hasBackendCurrentPrice === false || !Number.isFinite(openPrice) || !Number.isFinite(currentPrice) || openPrice <= 0 || currentPrice <= 0) return null;
        // Spec digits only (position, registered catalog, live tick); unknown precision
        // cannot express points — return null (renders METRIC_UNAVAILABLE).
        const symbol = pos.symbol ?? '';
        const specDigits = lookupTradeTickDigits(symbol, (pos as { digits?: unknown })?.digits);
        if (specDigits === null) return null;
        const pointSize = Math.pow(10, -specDigits);
        const direction = String(pos.side).toUpperCase() === 'BUY' ? 1 : -1;
        const points = ((currentPrice - openPrice) / pointSize) * direction;
        return Number.isFinite(points) ? points : null;
    }, [lookupTradeTickDigits]);

    const formatTradePoints = useCallback((pos: ToolboxTradePosition) => {
        const points = getTradePointsValue(pos);
        if (points === null) return METRIC_UNAVAILABLE;
        const absPoints = Math.abs(points);
        const fractionDigits = absPoints > 0 && absPoints < 10 ? 1 : 0;
        return points.toLocaleString('en-US', {
            minimumFractionDigits: fractionDigits,
            maximumFractionDigits: 1,
        }).replace(/,/g, ' ');
    }, [getTradePointsValue]);

    const contractSizeBySymbol = useMemo(() => {
        const sizes = new Map<string, number>();
        if (!Array.isArray(instrumentCatalog)) return sizes;
        instrumentCatalog.forEach((instrument) => {
            if (!instrument || typeof instrument !== 'object') return;
            const record = instrument as Record<string, unknown>;
            const specification = record.brokerSpecification && typeof record.brokerSpecification === 'object'
                ? record.brokerSpecification as Record<string, unknown>
                : {};
            const symbol = normalizeTradeSymbol(record.symbol ?? record.name ?? specification.symbol);
            const size = Number(record.contractSize ?? record.contract_size ?? specification.contract_size ?? specification.contractSize);
            if (symbol && Number.isFinite(size) && size > 0) sizes.set(symbol, size);
        });
        return sizes;
    }, [instrumentCatalog]);

    const getTradeContractSize = useCallback((pos: ToolboxTradePosition): number | null => {
        const explicit = Number(pos.contractSize ?? pos.contract_size);
        if (Number.isFinite(explicit) && explicit > 0) return explicit;
        const fromCatalog = contractSizeBySymbol.get(normalizeTradeSymbol(pos.symbol));
        if (fromCatalog !== undefined && Number.isFinite(fromCatalog) && fromCatalog > 0) return fromCatalog;
        return getExposureContractSize(pos);
    }, [contractSizeBySymbol]);

    const formatTradeVolume = useCallback((pos: ToolboxTradePosition) => {
        const rawVolume: unknown = pos?.volume;
        let parsedLots: number | null = null;
        if (typeof rawVolume === 'number') {
            parsedLots = Number.isFinite(rawVolume) ? rawVolume : null;
        } else if (typeof rawVolume === 'string') {
            const trimmed = rawVolume.trim();
            if (trimmed) {
                const parsed = Number(trimmed);
                parsedLots = Number.isFinite(parsed) ? parsed : null;
            }
        }
        if (volumeMode === 'lots') {
            return parsedLots === null ? '0.00' : parsedLots.toFixed(2);
        }
        if (parsedLots === null) return METRIC_UNAVAILABLE;
        const contractSize = getTradeContractSize(pos);
        if (contractSize === null) return METRIC_UNAVAILABLE;
        const amount = parsedLots * contractSize;
        return Number.isFinite(amount) ? formatTradeGroupedNumber(amount, 0) : METRIC_UNAVAILABLE;
    }, [getTradeContractSize, volumeMode]);

    const downloadTextFile = useCallback((content: string, filename: string, type: string) => {
        const url = URL.createObjectURL(new Blob([content], { type }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }, []);

    const getVisibleReportColumns = () => {
        const columns: { label: string; value: (pos: ToolboxTradePosition) => string | number }[] = [
            { label: 'Symbol', value: pos => pos.symbol ?? '-' },
        ];
        if (isColumnVisible('ticket')) columns.push({ label: 'Ticket', value: pos => pos.ticket ?? pos.id ?? '-' });
        if (isColumnVisible('time')) columns.push({ label: 'Time', value: pos => formatTradeTime(pos.time_create ?? pos.openTime ?? pos.open_time ?? pos.time) });
        if (isColumnVisible('side')) columns.push({ label: 'Type', value: pos => String(pos.side ?? '').toLowerCase() || '-' });
        if (isColumnVisible('volume')) columns.push({ label: volumeMode === 'lots' ? 'Volume' : 'Amount', value: pos => formatTradeVolume(pos) });
        if (isColumnVisible('priceOpen')) columns.push({ label: 'Price Open', value: pos => formatTradePrice(pos.price_open ?? pos.open_price ?? pos.openPrice, pos.symbol ?? '', pos.digits) });
        if (isColumnVisible('sl')) columns.push({ label: 'S / L', value: pos => formatTradeLevel(pos.price_sl ?? pos.sl, pos.symbol ?? '', pos.digits) });
        if (isColumnVisible('tp')) columns.push({ label: 'T / P', value: pos => formatTradeLevel(pos.price_tp ?? pos.tp, pos.symbol ?? '', pos.digits) });
        if (isColumnVisible('priceCurrent')) columns.push({ label: 'Current Price', value: pos => formatTradePrice(pos.price_current ?? pos.current_price ?? pos.currentPrice ?? pos.livePrice, pos.symbol ?? '', pos.digits) });
        if (isColumnVisible('marketValue')) {
            columns.push({
                label: 'Market Value',
                value: (pos) => {
                    const currentPrice = pos.hasBackendCurrentPrice === false
                        ? null
                        : toBackendFinancialNumber(pos.price_current ?? pos.current_price ?? pos.currentPrice ?? pos.livePrice);
                    const openPrice = Number(pos.price_open ?? pos.open_price ?? pos.openPrice ?? pos.entryPrice ?? pos.price);
                    const price = currentPrice !== null && Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : openPrice;
                    const value = computeTradeMarketValue(price, pos.volume, getTradeContractSize(pos));
                    return value === null ? METRIC_UNAVAILABLE : formatTradeGroupedNumber(value, 2);
                },
            });
        }
        if (isColumnVisible('commission')) columns.push({ label: 'Commission', value: pos => formatMoney(pos.commission) });
        if (isColumnVisible('swap')) columns.push({ label: 'Swap', value: pos => formatMoney(pos.swap) });
        if (isColumnVisible('accountLogin')) columns.push({ label: 'Account Login', value: pos => pos.account_login ?? '-' });
        if (isColumnVisible('timeUpdate')) columns.push({ label: 'Time Update', value: pos => formatTradeTime(pos.time_update) });
        if (isColumnVisible('changePercent')) {
            columns.push({
                label: 'Change %',
                value: (pos) => {
                    const currentPrice = pos.hasBackendCurrentPrice === false
                        ? null
                        : toBackendFinancialNumber(pos.price_current ?? pos.current_price ?? pos.currentPrice ?? pos.livePrice);
                    const openPrice = Number(pos.price_open ?? pos.open_price ?? pos.openPrice ?? pos.entryPrice ?? pos.price);
                    return formatTradeChangePercentValue(computeTradeChangePercent(openPrice, currentPrice));
                },
            });
        }
        if (isColumnVisible('magicNumber')) columns.push({ label: 'Magic Number', value: pos => readTradeMagicNumber(pos as never) });
        if (isColumnVisible('comment')) columns.push({ label: 'Comment', value: pos => pos.comment || '-' });
        if (isColumnVisible('profit')) {
            columns.push({
                label: profitMode === 'points' ? 'Profit Points' : 'Profit',
                value: pos => profitMode === 'points'
                    ? formatTradePoints(pos)
                    // MERGE: HEAD's self-contained form. origin/main read the memoized
                    // `pos.profitSource` / `pos.profit` instead; both yield the same output
                    // because livePositions stores `profit: livePnL` (null when unavailable)
                    // alongside `profitSource`. Resolving here keeps the report correct for
                    // any row shape and does not depend on `profitSource` being declared on
                    // ToolboxTradePosition.
                    : resolveTradeProfit(pos).value === null ? METRIC_UNAVAILABLE : formatMoney(resolveTradeProfit(pos).value),
            });
        }
        return columns;
    };

    const getLiveReportPositions = (): ToolboxTradePosition[] => {
        // Rows carry the latest live price/profit at export time.
        return sortedArrayPositions.map((pos) => applyLiveQuoteToPosition(pos, tradeOverrides[pos?.id]));
    };

    const buildTradeReportHtml = (title: string) => {
        const columns = getVisibleReportColumns();
        const reportPositions = getLiveReportPositions();
        const header = columns.map(column => `<th>${escapeHtml(column.label)}</th>`).join('');
        const body = reportPositions.map(position => (
            `<tr>${columns.map(column => `<td>${escapeHtml(column.value(position))}</td>`).join('')}</tr>`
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
<div class="summary">${escapeHtml(title)} - ${reportPositions.length} position(s)</div>
<table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>
</body>
</html>`;
    };

    const openTradeOverview = () => {
        const url = URL.createObjectURL(new Blob([buildTradeReportHtml('Trade Overview')], { type: 'text/html' }));
        window.open(url, '_blank', 'noopener,noreferrer');
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    };

    const downloadTradeHtml = () => {
        downloadTextFile(buildTradeReportHtml('Trade Report'), 'trade-report.html', 'text/html');
    };

    const downloadTradeXml = () => {
        const columns = getVisibleReportColumns();
        const reportPositions = getLiveReportPositions();
        const rows = reportPositions.map(position => (
            `<Row>${columns.map(column => `<Cell><Data ss:Type="String">${escapeHtml(column.value(position))}</Data></Cell>`).join('')}</Row>`
        )).join('');
        const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Worksheet ss:Name="Trade">
<Table>
<Row>${columns.map(column => `<Cell><Data ss:Type="String">${escapeHtml(column.label)}</Data></Cell>`).join('')}</Row>
${rows}
</Table>
</Worksheet>
</Workbook>`;
        downloadTextFile(xml, 'trade-report.xml', 'application/vnd.ms-excel');
    };

    const setShowTradeLevelsForSymbol = (symbol: string, visible: boolean) => {
        const store = useChartSettingsStore.getState();
        store.updateSymbolProperty(symbol, 'showTradeLevels', visible);
        window.dispatchEvent(new CustomEvent(visible ? 'rtx:refresh-trade-overlay' : 'rtx:flush-trade-overlay', { detail: { symbol } }));
    };

    const ensureTradeLevelsVisibleForSymbols = useCallback((symbols: readonly string[]) => {
        if (symbols.length === 0) return;

        const store = useChartSettingsStore.getState();
        symbols.forEach(symbol => {
            const visible = store.symbolProperties[symbol]?.showTradeLevels ?? store.globalProperties.showTradeLevels;
            if (visible === false) {
                store.updateSymbolProperty(symbol, 'showTradeLevels', true);
            }
        });
    }, []);

    const closeByInFlightRef = useRef<Set<string>>(new Set());

    // Close-by: net this row against its opposite-side same-symbol counterpart.
    // Fail-closed: without a counterpart nothing is offered (menu item hidden)
    // and nothing is sent; the confirm dialog is the existing themed confirm
    // flow; positions are re-read from the backend after the call and every
    // failure is surfaced as user-visible feedback.
    const handleCloseByPosition = useCallback(async (position: ToolboxTradePosition): Promise<boolean> => {
        const counterpart = findCloseByCounterpart(position, positions);
        const rowTicket = readCloseByLegTicket(position);
        const pairTicket = counterpart ? readCloseByLegTicket(counterpart) : null;
        if (!counterpart || !rowTicket || !pairTicket) {
            publishOrderFeedback(
                [feedbackLabel('Close by'), feedbackValue(` #${String(position.ticket ?? position.id ?? '?')}: `), feedbackLabel('Failed'), feedbackValue(' — No opposite-side position for this symbol is available.')],
                'error',
            );
            return false;
        }
        const pairKey = buildCloseByPairKey(rowTicket, pairTicket);
        // Guard against double-click: skip if this pair is already closing.
        if (closeByInFlightRef.current.has(pairKey)) return false;
        const symbol = String(position.symbol ?? '').trim();
        const confirmed = await useConfirmStore.getState().showConfirm(
            `Close by #${rowTicket} and #${pairTicket}`,
            `Close positions #${rowTicket} and #${pairTicket} (${symbol}) against each other at the current market price? This action cannot be undone.`,
            { confirmLabel: 'Close by', danger: true },
        );
        if (!confirmed) return false;
        closeByInFlightRef.current.add(pairKey);
        try {
            // account_login rides in the body (gateway requires it in-body).
            await closePositionsBy(position, counterpart, { account_login: accountId ?? undefined });
            import('../../../utils/audio').then((m) => m.playSystemSound('close-single')).catch(() => undefined);
            // Authoritative refresh through the trade-refresh controller
            // (it maps rows to the store shape; no direct setPositions cast).
            window.dispatchEvent(new Event('rtx:force-refresh-positions'));
            return true;
        } catch (err) {
            console.error('Failed to close positions by each other:', err);
            // Either leg already closed on the broker (the 409 names the closed leg): plain message.
            const staleMessage = handleStalePositionRefusal(err, Number(rowTicket), { refresh: requestPositionsRefresh, tr: translateUi });
            if (staleMessage) {
                publishOrderFeedback([feedbackValue(staleMessage)], 'error');
                return false;
            }
            publishOrderFeedback(
                [feedbackLabel('Close by'), feedbackValue(` #${rowTicket} / #${pairTicket}: `), feedbackLabel('Failed'), feedbackValue(` — ${formatOrderError(err)}`)],
                'error',
            );
            // Converge with backend truth best-effort; the original error is already surfaced.
            window.dispatchEvent(new Event('rtx:force-refresh-positions'));
            return false;
        } finally {
            closeByInFlightRef.current.delete(pairKey);
        }
    }, [positions, accountId]);

    const applyPositionTrailingStop = useCallback(async (
        targetPosition: ToolboxTradePosition,
        points: number,
    ): Promise<{ ok: boolean; error?: string }> => {
        const ticketId = resolvePositionTicket(targetPosition);
        if (ticketId === null || !isSupportedOpenPosition(targetPosition)) {
            return { ok: false, error: 'Position is unavailable for trailing stop.' };
        }
        if (!Number.isInteger(points) || points < 0 || points > BINARY_ORDER_TRAILING_MAX_POINTS) {
            return { ok: false, error: `Enter a whole number between 0 and ${BINARY_ORDER_TRAILING_MAX_POINTS} points.` };
        }
        try {
            await api.positions.modifyPosition(ticketId, {
                trailing_stop: points,
                trailing_step: 0,
            });
            window.dispatchEvent(new Event('rtx:force-refresh-positions'));
            return { ok: true };
        } catch (err) {
            const message = formatOrderError(err);
            publishOrderFeedback(
                [feedbackLabel('Trailing Stop'), feedbackValue(` #${ticketId}: `), feedbackLabel('Failed'), feedbackValue(` — ${message}`)],
                'error',
            );
            return { ok: false, error: message };
        }
    }, []);

    const clearAllTrailingStops = useCallback(async () => {
        for (const p of positions) {
            if (!isSupportedOpenPosition(p)) continue;
            const ticketId = resolvePositionTicket(p);
            if (ticketId === null) continue;
            if (readPositionTrailingStop(p) > 0) {
                try {
                    await api.positions.modifyPosition(ticketId, { trailing_stop: 0, trailing_step: 0 });
                } catch {
                    // best-effort clear across positions
                }
            }
        }
        window.dispatchEvent(new Event('rtx:force-refresh-positions'));
    }, [positions]);

    const openCustomTrailingDialog = useCallback((position: ToolboxTradePosition) => {
        const ticket = resolvePositionTicket(position);
        if (ticket === null || !isSupportedOpenPosition(position)) return;
        const currentTrail = readPositionTrailingStop(position);
        setCustomTrailingContext({
            ticket,
            symbol: String(position.symbol ?? '').trim(),
            sessionScope: getCurrentBrokerAccountSessionScopeKey(),
        });
        setCustomTrailingDraft(currentTrail > 0 ? String(Math.round(currentTrail)) : '');
        setCustomTrailingError(null);
        setIsSubmittingCustomTrailing(false);
    }, []);

    const submitCustomTrailingStop = useCallback(async () => {
        if (!customTrailingContext || isSubmittingCustomTrailing) return;
        if (customTrailingContext.sessionScope !== getCurrentBrokerAccountSessionScopeKey()) {
            closeCustomTrailingDialog();
            return;
        }
        const currentPosition = positions.find((p) => resolvePositionTicket(p) === customTrailingContext.ticket);
        if (!currentPosition || !isSupportedOpenPosition(currentPosition)) {
            setCustomTrailingError('Position is no longer open.');
            return;
        }
        const trimmed = customTrailingDraft.trim();
        const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
        if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > BINARY_ORDER_TRAILING_MAX_POINTS) {
            setCustomTrailingError(`Enter a whole number between 1 and ${BINARY_ORDER_TRAILING_MAX_POINTS} points.`);
            return;
        }
        setCustomTrailingError(null);
        setIsSubmittingCustomTrailing(true);
        try {
            const result = await applyPositionTrailingStop(currentPosition, parsed);
            if (result.ok) {
                closeCustomTrailingDialog();
            } else {
                setCustomTrailingError(result.error ?? 'Failed to update trailing stop.');
            }
        } finally {
            setIsSubmittingCustomTrailing(false);
        }
    }, [applyPositionTrailingStop, closeCustomTrailingDialog, customTrailingContext, customTrailingDraft, isSubmittingCustomTrailing, positions]);

    const handleTradeContextMenu = useCallback((event: React.MouseEvent<HTMLElement>, position?: ToolboxTradePosition) => {
        event.preventDefault();
        event.stopPropagation();
        if (position) setSelectedPositionKey(getPositionKey(position));
        setTradeContextMenu({ x: event.clientX, y: event.clientY, position });
    }, [getPositionKey]);

    const buildTradeContextMenuItems = (position?: ToolboxTradePosition): ContextMenuItemConfig[] => {
        const activeChartSymbol = String(useAppStore.getState().selectedSymbol || '').trim();
        const requestedTicket = resolvePositionTicket(position);
        const livePosition = requestedTicket !== null
            ? (positions.find((candidate) => resolvePositionTicket(candidate) === requestedTicket) ?? null)
            : null;
        const targetPosition = livePosition;
        const symbol = String(targetPosition?.symbol ?? position?.symbol ?? (activeChartSymbol || positions[0]?.symbol || '')).trim();
        const supportedPositions = positions.filter(isSupportedOpenPosition);
        const hasPositions = supportedPositions.length > 0;
        const canModifyTarget = !isReadOnly && isSupportedOpenPosition(targetPosition);
        const targetTicket = targetPosition ? resolvePositionTicket(targetPosition) : null;
        const targetSymbol = String(targetPosition?.symbol ?? '').trim();
        const canReverseTarget = !isReadOnly && canReverseOpenPosition(targetPosition);
        const closeByCounterpart = canModifyTarget && targetPosition ? findCloseByCounterpart(targetPosition, positions) : null;
        const closeByTicket = closeByCounterpart ? readCloseByLegTicket(closeByCounterpart) : null;
        const currentTrail = canModifyTarget && targetPosition ? readPositionTrailingStop(targetPosition) : 0;
        const hasAnyTrail = !isReadOnly && supportedPositions.some((p) => readPositionTrailingStop(p) > 0);
        const isCustomTrailActive = canModifyTarget
            && currentTrail > 0
            && !TRAILING_STOP_PRESETS.includes(currentTrail as (typeof TRAILING_STOP_PRESETS)[number]);
        const isTrailingMenuDisabled = isReadOnly || !hasPositions || (!canModifyTarget && !hasAnyTrail);
        return [
            {
                label: 'New Order',
                shortcut: 'F9',
                icon: <Icon name="plus" size="xs" />,
                disabled: !symbol || isReadOnly,
                action: () => { if (!isReadOnly && symbol) window.dispatchEvent(new CustomEvent('openOrderDialog', { detail: { symbol } })); },
            },
            {
                label: 'Close Position',
                icon: <Icon name="check" size="xs" />,
                disabled: !canModifyTarget,
                action: () => {
                    if (!canModifyTarget || !targetPosition) return;
                    if (!oneClickTrading || !isOneClickTradingAccepted()) {
                        openClosePosition(targetPosition);
                        return;
                    }
                    onClosePosition(targetTicket ?? targetPosition.id);
                },
            },
            ...(closeByTicket && targetPosition ? [{
                label: `Close by #${closeByTicket}`,
                icon: <Icon name="check" size="xs" />,
                action: () => void handleCloseByPosition(targetPosition),
            } satisfies ContextMenuItemConfig] : []),
            {
                label: 'Reverse Position',
                icon: <Icon name="refresh" size="xs" />,
                disabled: !canReverseTarget,
                action: () => {
                    if (!canReverseTarget || targetTicket === null) return;
                    dispatchChartPositionAction({
                        action: 'reverse',
                        ticket: targetTicket,
                        symbol: targetSymbol,
                    });
                },
            },
            {
                label: 'Modify or Delete',
                icon: <Icon name="settings" size="xs" />,
                disabled: !canModifyTarget,
                action: () => { if (canModifyTarget && targetPosition) openModifyPosition(targetPosition); },
            },
            { divider: true },
            {
                label: 'Bulk Operations',
                submenu: [
                    { label: 'Close All', disabled: isReadOnly || !hasPositions, action: () => onCloseBulk?.('ALL') },
                    { label: 'Close In-Profit', disabled: isReadOnly || !hasPositions, action: () => onCloseBulk?.('WINNERS') },
                    { label: 'Close In-Loss', disabled: isReadOnly || !hasPositions, action: () => onCloseBulk?.('LOSERS') },
                    ...(symbol ? [{ label: `Close All ${symbol}`, disabled: isReadOnly || !activeAgg.heldSymbols.has(symbol.toUpperCase()), action: () => onCloseBulk?.('ALL', symbol) }] : []),
                ],
            },
            { divider: true },
            {
                label: 'Depth of Market',
                shortcut: 'B',
                icon: <Icon name="box" size="xs" />,
                disabled: !symbol,
                action: () => { if (symbol) window.dispatchEvent(new CustomEvent('openDepthOfMarket', { detail: { symbol } })); },
            },
            {
                label: 'Open Chart',
                shortcut: 'Space',
                icon: <Icon name="line-chart" size="xs" />,
                disabled: !symbol,
                action: () => { if (symbol) window.dispatchEvent(new CustomEvent('openChart', { detail: { symbol } })); },
            },
            { divider: true },
            {
                label: 'Trailing Stop',
                disabled: isTrailingMenuDisabled,
                submenu: [
                    {
                        label: 'Delete All',
                        disabled: !hasAnyTrail,
                        action: () => { void clearAllTrailingStops(); },
                    },
                    {
                        label: 'None',
                        checked: canModifyTarget && currentTrail <= 0,
                        disabled: !canModifyTarget,
                        action: () => {
                            if (targetPosition) void applyPositionTrailingStop(targetPosition, 0);
                        },
                    },
                    { divider: true },
                    ...TRAILING_STOP_PRESETS.map(points => ({
                        label: `${points} points`,
                        checked: canModifyTarget && currentTrail === points,
                        disabled: !canModifyTarget,
                        action: () => {
                            if (targetPosition) void applyPositionTrailingStop(targetPosition, points);
                        },
                    })),
                    { divider: true },
                    {
                        label: 'Custom...',
                        checked: isCustomTrailActive,
                        disabled: !canModifyTarget,
                        action: () => {
                            if (targetPosition) openCustomTrailingDialog(targetPosition);
                        },
                    },
                ],
            },
            {
                label: 'Volumes',
                submenu: [
                    {
                        label: 'Lots',
                        checked: volumeMode === 'lots',
                        action: () => setVolumeMode('lots'),
                        autoClose: false,
                    },
                    {
                        label: 'Amounts',
                        checked: volumeMode === 'amounts',
                        action: () => setVolumeMode('amounts'),
                        autoClose: false,
                    },
                ],
            },
            {
                label: 'Profit',
                submenu: [
                    {
                        label: 'as Money',
                        checked: profitMode === 'money',
                        action: () => setProfitMode('money'),
                        autoClose: false,
                    },
                    {
                        label: 'as Points',
                        checked: profitMode === 'points',
                        action: () => setProfitMode('points'),
                        autoClose: false,
                    },
                ],
            },
            { divider: true },
            { label: 'Deposit', icon: <Icon name="download" size="xs" />, disabled: true },
            { label: 'Withdrawal', icon: <Icon name="download" size="xs" />, disabled: true },
            { divider: true },
            {
                label: 'Report',
                submenu: [
                    { label: 'Overview', shortcut: 'Alt+E', action: openTradeOverview },
                    { label: 'Open XML (MS Office Excel 2007)', action: downloadTradeXml },
                    { label: 'HTML (Internet Explorer)', action: downloadTradeHtml },
                ],
            },
            {
                label: 'Show on Charts',
                submenu: [
                    {
                        label: `Add ${symbol} Deals`,
                        disabled: !symbol,
                        action: () => { if (symbol) setShowTradeLevelsForSymbol(symbol, true); },
                    },
                    {
                        label: 'Delete All Deals',
                        action: () => {
                            useChartSettingsStore.getState().updateGlobalProperty('showTradeLevels', false);
                            window.dispatchEvent(new CustomEvent('rtx:flush-trade-overlay'));
                        },
                    },
                    {
                        label: 'Auto Update',
                        checked: showOnChartsAutoUpdate,
                        action: () => {
                            setShowOnChartsAutoUpdate(prev => {
                                const next = !prev;
                                window.dispatchEvent(new CustomEvent(next ? 'rtx:refresh-trade-overlay' : 'rtx:flush-trade-overlay'));
                                return next;
                            });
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
                submenu: [
                    { label: 'Show All Columns', action: showAllTradeColumns, autoClose: false },
                    { label: 'Reset Columns', action: resetTradeColumns, autoClose: false },
                    { divider: true },
                    ...TRADE_COLUMN_DEFS.map(column => ({
                        label: column.label,
                        checked: isColumnVisible(column.key),
                        action: () => toggleColumn(column.key),
                        autoClose: false,
                    })),
                ],
            },
        ];
    };

    const handleTradeTabKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
        if (tradeView !== 'positions') return;
        if (tradeContextMenu !== null || customTrailingContext !== null || modifyPositionContext !== null) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target as HTMLElement | null;
        if (target && (
            target.tagName === 'INPUT'
            || target.tagName === 'TEXTAREA'
            || target.tagName === 'SELECT'
            || target.isContentEditable
        )) {
            return;
        }
        const key = event.key.toLowerCase();
        if (key === 'a') {
            event.preventDefault();
            setAutoArrange(current => !current);
        } else if (key === 'g') {
            event.preventDefault();
            setShowGrid(current => !current);
        }
    }, [customTrailingContext, modifyPositionContext, tradeContextMenu, tradeView]);

    useEffect(() => {
        if (showOnChartsAutoUpdate && activeCount > 0) {
            ensureTradeLevelsVisibleForSymbols(activeAgg.symbols);
            window.dispatchEvent(new CustomEvent('rtx:refresh-trade-overlay'));
        }
    }, [ensureTradeLevelsVisibleForSymbols, showOnChartsAutoUpdate, activeAgg.symbols, activeCount]);

    const handleContainerContextMenu = useCallback((event: React.MouseEvent<HTMLElement>) => {
        handleTradeContextMenu(event);
    }, [handleTradeContextMenu]);

    return (
        <div
            ref={tradeTabRef}
            tabIndex={-1}
            onKeyDown={handleTradeTabKeyDown}
            className="rtx-trade-tab h-full cursor-default flex flex-col relative bg-[#131316] overflow-hidden outline-none"
            onContextMenu={handleContainerContextMenu}
        >
            <div className="rtx-trade-view-bar" role="tablist" aria-label="Trade views" data-dock-inner-header="true">
                <button
                    type="button"
                    role="tab"
                    aria-selected={tradeView === 'positions'}
                    onClick={() => setTradeView('positions')}
                    className="rtx-trade-subtab-btn"
                >
                    {tr('Positions')}
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={tradeView === 'pending'}
                    onClick={() => setTradeView('pending')}
                    className="rtx-trade-subtab-btn"
                >
                    {tr('Pending Orders')}{pendingCount > 0 ? ` (${pendingCount})` : ''}
                </button>
                <div ref={setPendingHeaderActionsHost} className="rtx-pending-header-actions ml-auto flex items-center" />
            </div>
            {isReadOnly && (
                <div
                    data-testid="trade-readonly-banner"
                    role="status"
                    className="flex shrink-0 items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1 text-[11px] font-medium text-amber-300"
                >
                    <span>{tr('Read-Only (Investor) — Trading, order modifications, and account actions are disabled.')}</span>
                </div>
            )}
            {tradeView === 'pending' ? (
                <PendingOrdersPanel
                    readOnly={isReadOnly}
                    onModifyOrder={openModifyPendingOrder}
                    onCancelOrder={async (ticket) => { await onCancelOrder?.(ticket); }}
                    onCancelBulkOrders={onCancelBulkOrders}
                    onCancelOrderWithoutConfirm={onCancelOrderWithoutConfirm}
                    headerActionsHost={pendingHeaderActionsHost}
                    onEmptyContextMenu={handleContainerContextMenu}
                />
            ) : (
            <TradeTable
                readOnly={isReadOnly}
                account={account}
                autoArrange={autoArrange}
                columnWidths={columnWidths}
                displayedLivePositions={displayedLivePositions}
                metricsPositions={positions}
                tradeOverrides={tradeOverrides}
                metricsNow={effectiveMetricsNow}
                totalSwap={totalSwap}
                totalCommission={totalCommission}
                openCount={activeCount}
                formatMarginLevel={formatMarginLevel}
                error={error}
                footerCloseColumnWidth={footerCloseColumnWidth}
                footerMetricMenuOpen={footerMetricMenu !== null}
                footerProfitColumnWidth={footerProfitColumnWidth}
                formatMoney={formatMoney}
                formatTradeLevel={formatTradeLevel}
                formatTradePoints={formatTradePoints}
                formatTradePrice={formatTradePrice}
                formatTradeTime={formatTradeTime}
                formatTradeVolume={formatTradeVolume}
                getPositionKey={getPositionKey}
                getTradeContractSize={getTradeContractSize}
                getTradePointsValue={getTradePointsValue}
                handleTradeContextMenu={handleTradeContextMenu}
                isColumnVisible={isColumnVisible}
                loading={loading}
                onClosePosition={onClosePosition}
                onOpenCloseDialog={openClosePosition}
                oneClickTrading={oneClickTrading}
                openModifyPosition={openModifyPosition}
                profitMode={profitMode}
                resizingColumn={resizingColumn}
                selectedPositionKey={selectedPositionKey}
                setColumnWidths={setColumnWidths}
                setSelectedPositionKey={setSelectedPositionKey}
                showGrid={showGrid}
                sortState={sortState}
                startColumnResize={startColumnResize}
                toggleFooterMetricMenu={toggleFooterMetricMenu}
                toggleSort={toggleSort}
                visibleFooterMetrics={visibleFooterMetrics}
                visibleOptionalColumnCount={visibleOptionalColumnCount}
                visibleTradeColumns={visibleTradeColumns}
                visibleTradeTableWidth={visibleTradeTableWidth}
                volumeMode={volumeMode}
            />
            )}
            {footerMetricMenu && (
                <ContextMenu
                    variant={isLightSkin ? "mt5-light" : "mt5-dark"}
                    items={footerMetricMenuItems}
                    position={footerMetricMenu}
                    onClose={() => setFooterMetricMenu(null)}
                    ignoredElements={[footerMetricMenu.trigger]}
                />
            )}
            {tradeContextMenu && (
                <ContextMenu
                    variant={isLightSkin ? "mt5-light" : "mt5-dark"}
                    items={buildTradeContextMenuItems(tradeContextMenu.position)}
                    position={{ x: tradeContextMenu.x, y: tradeContextMenu.y }}
                    onClose={() => setTradeContextMenu(null)}
                />
            )}
            {/* Modify Position Dialog */}
            <RetainedLazyFeature active={modifyPosition !== null}>
            <ModifyPositionDialog
                isOpen={modifyPosition !== null}
                kind={modifyPositionContext?.kind ?? 'position'}
                initialMode={modifyPositionContext?.mode ?? 'modify'}
                onClosePosition={(id, volume) => onClosePosition(id, volume)}
                onClose={(modifiedSl?: number, modifiedTp?: number, modifiedComment?: string) => {
                    const closingContext = modifyPositionContext;
                    const currentPosition = closingContext
                        ? useAppStore.getState().positions.find(position => (
                            position.id === Number(closingContext.position.id)
                            && normalizeTradeSymbol(position.symbol) === normalizeTradeSymbol(closingContext.position.symbol)
                        ))
                        : null;
                    // Capture modified values in local overrides while the backend refresh catches up.
                    if (
                        closingContext
                        && currentPosition
                        && closingContext.sessionScope === getCurrentBrokerAccountSessionScopeKey()
                        && modifiedSl !== undefined
                        && modifiedTp !== undefined
                    ) {
                        setTradeOverrides(prev => ({
                            ...prev,
                            [closingContext.position.id]: { sl: modifiedSl, tp: modifiedTp, comment: modifiedComment ?? '' }
                        }));
                    }
                    setModifyPositionContext(current => current === closingContext ? null : current);
                }}
                position={modifyPosition}
            />
            </RetainedLazyFeature>
            {customTrailingContext && (
                <div
                    className="rtx-trailing-custom-backdrop fixed inset-0 z-[4100] flex items-center justify-center bg-transparent"
                    onMouseDown={(event) => {
                        if (event.target === event.currentTarget && !isSubmittingCustomTrailing) {
                            closeCustomTrailingDialog();
                        }
                    }}
                >
                    <form
                        ref={customTrailingDialogRef}
                        noValidate
                        role="dialog"
                        aria-modal="true"
                        aria-label={tr('Custom Trailing Stop')}
                        tabIndex={-1}
                        style={customTrailingDrag.dragStyle}
                        className="rtx-trailing-custom-dialog w-[320px] rounded-sm border border-zinc-600 bg-[#202126] p-4 text-[12px] text-zinc-200 shadow-2xl"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void submitCustomTrailingStop();
                        }}
                    >
                        <div className="mb-3 text-[13px] font-semibold" {...customTrailingDrag.dragHandleProps}>
                            {tr('Trailing Stop')} · #{customTrailingContext.ticket} {customTrailingContext.symbol}
                        </div>
                        <label className="flex flex-col gap-1">
                            <span>{tr('Points')}</span>
                            <input
                                ref={customTrailingInputRef}
                                aria-label={tr('Trailing Stop (points)')}
                                type="number"
                                min={1}
                                max={BINARY_ORDER_TRAILING_MAX_POINTS}
                                step={1}
                                inputMode="numeric"
                                placeholder={`1 - ${BINARY_ORDER_TRAILING_MAX_POINTS}`}
                                value={customTrailingDraft}
                                onChange={(event) => {
                                    setCustomTrailingDraft(event.target.value);
                                    if (customTrailingError) setCustomTrailingError(null);
                                }}
                                className="rtx-trailing-custom-input rounded-sm border border-zinc-600 bg-[#15161a] px-2 py-1.5 text-zinc-100"
                            />
                        </label>
                        {customTrailingError && (
                            <div role="alert" className="mt-2 text-[#ff7676]">
                                {tr(customTrailingError)}
                            </div>
                        )}
                        <div className="mt-4 flex justify-end gap-2">
                            <button
                                type="button"
                                disabled={isSubmittingCustomTrailing}
                                onClick={closeCustomTrailingDialog}
                                className="rounded-sm border border-zinc-600 px-3 py-1.5 hover:bg-zinc-700/60 disabled:opacity-50"
                            >
                                {tr('Cancel')}
                            </button>
                            <button
                                type="submit"
                                disabled={isSubmittingCustomTrailing}
                                className="rtx-trailing-custom-apply rounded-sm bg-[#0078d4] px-3 py-1.5 text-white hover:bg-[#1686d9] disabled:opacity-50"
                            >
                                {tr('Apply')}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
});
