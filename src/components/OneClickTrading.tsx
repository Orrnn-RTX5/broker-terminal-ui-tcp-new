import { useUiTranslation } from '../hooks/useUiTranslation';
/**
 * MT5-Style One-Click Trading Panel
 * Premium compact overlay — exact MT5 replica with Red SELL / Blue BUY
 * Toggled by Alt+T, sits on top-left of chart
 */

import React, { useState, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react';
import { useAppStore, type Position } from '../store/useAppStore';
import { useLastSymbolStore } from '../store/useLastSymbolStore';
import api from '../services/api';
import { getTradeEntryPriceFromQuote } from '../services/chartPriceGuards';
import { captureTradeOrderIntent } from '../services/orderLatencyTelemetry';
import { accountMetricProvided } from '../services/accountMetrics';
import { resolvePositionOpenTime } from '../services/tradePositionTime';
import {
    createUnavailableMarketStatus,
    getMarketStatusTradeBlockMessage,
    shouldBlockSymbolTrading,
    type NormalizedMarketStatus,
} from '../utils/marketStatus';
import { resolveSpecDigits } from '../utils/symbolUtils';
import { resolveMarketWatchPriceDigits } from './market-watch/marketWatchPanelModel';
import { formatOrderError, isStaleOrderError } from '../utils/orderError';
import { refreshHistoryAfterFill } from '../app/trading/tradeHistoryFreshness';
import { TradeUnavailableDialog } from './TradeUnavailableDialog';
import {
    formatTradeVolume,
    isTradeVolumeDraftSyntax,
    isTradeVolumeValid,
    normalizeTradeVolume,
    parseTradeVolumeDraft,
    resolveTradeVolumeConstraints,
} from '../utils/tradeVolume';
import { formatPriceParts } from './ui/PriceDisplay';
import { resolveExactBrokerSymbolValue } from '../utils/exactBrokerSymbol';
import { getCommittedBrokerAccountSessionScope, getCommittedBrokerAccountSessionScopeKey } from '../services/brokerSession';
import {
    getActiveBinaryTcpOrderCount,
    isBinaryTcpOrderEnabled,
} from '../services/binaryTcpOrderClient';
import { resolveDefaultTradeVolume, useSettingsStore } from '../store/useSettingsStore';
import { isOneClickTradingAccepted, useOneClickDisclaimerStore } from '../store/useOneClickDisclaimerStore';
import { OneClickDisclaimerDialog } from './ui/OneClickDisclaimerDialog';
import './OneClickTrading.css';
import { hasAuthenticatedTradingSession, requireTradingAuth } from '../services/tradingAuthGate';
import { MT5_QUOTE_TICK_STALE_MS, useQuoteTickDirection } from '../hooks/useQuoteTickDirection';
import { isReplayLiveTradingBlocked, REPLAY_TRADING_DISABLED_TOOLTIP } from '../features/bar-replay/liveOrderGuard';

export interface OneClickTradingBounds {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

interface OneClickTradingProps {
    symbol: string;
    visible: boolean;
    timeframe: string;
    tradeAllowed?: boolean;
    marketStatus?: NormalizedMarketStatus & { loading?: boolean };
    priceDigits?: number;
    minVolume?: number;
    maxVolume?: number;
    volumeStep?: number;
    onBoundsChange?: (bounds: OneClickTradingBounds | null) => void;
}

export const MT5_ONE_CLICK_STALE_MS = MT5_QUOTE_TICK_STALE_MS;

type LooseRecord = Record<string, unknown>;

const toNumber = (value: unknown, fallback = 0): number => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
};

const pickPositiveOpenPrice = (...values: unknown[]): number => {
    for (const value of values) {
        const numeric = Number(value);
        if (Number.isFinite(numeric) && numeric > 0) return numeric;
    }
    return 0;
};

const normalizeImmediatePosition = (
    raw: unknown,
    fallback: {
        symbol: string;
        side: 'BUY' | 'SELL';
        volume: number;
        chartEntryPrice?: number;
        chartEntryTime: string;
    },
): Position | null => {
    const record = raw && typeof raw === 'object' ? raw as LooseRecord : {};
    const id = Number.parseInt(String(record.position_ticket ?? record.position_id ?? record.ticket ?? record.id ?? ''), 10);
    if (!Number.isFinite(id) || id <= 0) return null;

    const openPrice = pickPositiveOpenPrice(
        record.price_open,
        record.open_price,
        record.openPrice,
        record.fill_price,
        record.price,
        fallback.chartEntryPrice,
    );
    const rawCurrentPrice = record.price_current ?? record.current_price ?? record.currentPrice;
    const parsedCurrentPrice = Number(rawCurrentPrice);
    const hasBackendCurrentPrice = record.hasBackendCurrentPrice !== false
        && record.pnl_available !== false
        && rawCurrentPrice !== undefined
        && rawCurrentPrice !== null
        && rawCurrentPrice !== ''
        && Number.isFinite(parsedCurrentPrice)
        && parsedCurrentPrice > 0;
    const currentPrice = hasBackendCurrentPrice ? parsedCurrentPrice : 0;
    const rawProfit = record.profit ?? record.unrealized_pl ?? record.unrealizedPnL;
    const parsedProfit = Number(rawProfit);
    const hasBackendProfit = record.hasBackendProfit !== false
        && record.pnl_available !== false
        && rawProfit !== undefined
        && rawProfit !== null
        && rawProfit !== ''
        && Number.isFinite(parsedProfit);
    const profit = hasBackendProfit ? parsedProfit : 0;
    const rawSide = String(record.side ?? fallback.side).toLowerCase();
    const volume = toNumber(record.volume ?? record.quantity, fallback.volume);
    const openTime = resolvePositionOpenTime(record, fallback.chartEntryTime);

    return {
        id,
        symbol: String(record.symbol ?? fallback.symbol),
        side: rawSide === 'sell' || rawSide === 'short' ? 'SELL' : 'BUY',
        volume,
        quantity: volume,
        openPrice,
        open_price: openPrice,
        price_open: openPrice,
        currentPrice,
        current_price: currentPrice,
        price_current: currentPrice,
        hasBackendCurrentPrice,
        hasBackendProfit,
        openTime,
        time_create: openTime,
        open_time: openTime,
        time: openTime,
        sl: toNumber(record.price_sl ?? record.sl, 0),
        tp: toNumber(record.price_tp ?? record.tp, 0),
        swap: toNumber(record.swap, 0),
        commission: toNumber(record.commission, 0),
        unrealizedPnL: profit,
        profit,
        chartEntryPrice: fallback.chartEntryPrice,
        chartEntryTime: fallback.chartEntryTime,
    };
};

const sameSymbol = (left: unknown, right: unknown): boolean =>
    String(left ?? '').trim().toUpperCase() === String(right ?? '').trim().toUpperCase();

let pendingImmediatePositions: Position[] = [];
let immediatePositionsFlushRaf: number | null = null;

const flushImmediatePositions = () => {
    immediatePositionsFlushRaf = null;
    if (pendingImmediatePositions.length === 0) return;
    const batch = pendingImmediatePositions;
    pendingImmediatePositions = [];
    const touchedTickets = batch.map(p => p.id);
    React.startTransition(() => {
        const store = useAppStore.getState();
        let nextPositions = store.positions;
        for (const position of batch) {
            if (nextPositions.some((existing) => String(existing.id) === String(position.id)
                && sameSymbol(existing.symbol, position.symbol))) continue;
            const existingIndex = nextPositions.findIndex((existing) => existing.id === position.id);
            nextPositions = existingIndex >= 0
                ? nextPositions.map((existing, index) => index === existingIndex ? { ...existing, ...position } : existing)
                : [position, ...nextPositions];
        }
        store.setPositions(nextPositions, { touchedTickets });
    });
};

const upsertImmediatePosition = (position: Position) => {
    const store = useAppStore.getState();
    // A result whose ticket is already an open row is a netting add/reduce/close:
    // its price/volume describe the deal, not the re-averaged position. Keep the
    // row; the position stream (and the forced refresh) carries the real one.
    // Hedging fills always get a new ticket and are admitted at once.
    if (store.positions.some((existing) => String(existing.id) === String(position.id)
        && sameSymbol(existing.symbol, position.symbol))) return;
    if (isBinaryTcpOrderEnabled() && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        pendingImmediatePositions.push(position);
        if (immediatePositionsFlushRaf === null) {
            immediatePositionsFlushRaf = window.requestAnimationFrame(flushImmediatePositions);
        }
        return;
    }
    const existingIndex = store.positions.findIndex((existing) => existing.id === position.id);
    const nextPositions = existingIndex >= 0
        ? store.positions.map((existing, index) => index === existingIndex ? { ...existing, ...position } : existing)
        : [position, ...store.positions];

    store.setPositions(nextPositions, { touchedTickets: [position.id] });
};

export const OneClickTrading: React.FC<OneClickTradingProps> = ({
    symbol,
    visible,
    tradeAllowed = false,
    marketStatus,
    priceDigits,
    minVolume,
    maxVolume,
    volumeStep,
    onBoundsChange,
}) => {
    const tr = useUiTranslation();
    const disclaimerOwnerId = useId();
    const volumeConstraints = useMemo(() => resolveTradeVolumeConstraints({
        minVolume,
        maxVolume,
        volumeStep,
    }), [maxVolume, minVolume, volumeStep]);
    // FIX: Keep the user's editable text separate from the executable number.
    // A numeric-only controlled state rejected the temporary empty value needed
    // to replace 0.01, so the leading zero was restored before typing 1 or more.
    // SUI-T8: seed the lot input from the Options trade defaults (`default`
    // mode uses the configured default volume, `last-used` prefers the ticket's
    // last lot size), clamped to this symbol's broker lot grid.
    const settingsDefaultVolume = useSettingsStore((state) => state.trade.defaultVolume);
    const settingsDefaultVolumeMode = useSettingsStore((state) => state.trade.defaultVolumeMode);
    const [volumeDraft, setVolumeDraft] = useState(() => {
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
    });
    useEffect(() => {
        if (settingsDefaultVolumeMode !== 'default') return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs volumeDraft when defaultVolumeMode is 'default' on live trade default changes while preserving 'last-used' drafts
        setVolumeDraft(formatTradeVolume(
            normalizeTradeVolume(
                resolveDefaultTradeVolume(useSettingsStore.getState().trade),
                volumeConstraints,
            ),
            volumeConstraints,
        ));
    }, [settingsDefaultVolumeMode, settingsDefaultVolume, volumeConstraints]);
    const [flashSide, setFlashSide] = useState<'buy' | 'sell' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [blockedMessage, setBlockedMessage] = useState<string | null>(null);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clears stale per-symbol blocked/error banners immediately when the chart symbol changes
    useEffect(() => { setBlockedMessage(null); setError(null); }, [symbol]);
    const panelRef = useRef<HTMLDivElement>(null);
    const [compact, setCompact] = useState(false);
    const [panelPosition, setPanelPosition] = useState<{ left: number; top: number } | null>(null);
    const [isDraggingPanel, setIsDraggingPanel] = useState(false);

    const reportPanelBounds = useCallback(() => {
        if (!onBoundsChange) return;
        const el = panelRef.current;
        if (!visible || !symbol || !el) {
            onBoundsChange(null);
            return;
        }
        const left = panelPosition ? panelPosition.left : el.offsetLeft || 10;
        const top = panelPosition ? panelPosition.top : el.offsetTop || 28;
        onBoundsChange({
            left,
            top,
            right: left + el.offsetWidth,
            bottom: top + el.offsetHeight,
        });
    }, [onBoundsChange, panelPosition, symbol, visible]);

    useLayoutEffect(() => {
        reportPanelBounds();
    }, [reportPanelBounds, error, blockedMessage, compact]);

    useEffect(() => () => {
        onBoundsChange?.(null);
    }, [onBoundsChange]);

    useEffect(() => {
        const el = panelRef.current;
        const parent = el?.parentElement;
        if (!parent || !el || !visible) return;
        const syncLayout = () => {
            const width = parent.getBoundingClientRect().width;
            if (width > 0) setCompact(width < 290);
            setPanelPosition((prev) => {
                if (!prev) return null;
                const maxLeft = Math.max(4, parent.clientWidth - el.offsetWidth - 4);
                const maxTop = Math.max(4, parent.clientHeight - el.offsetHeight - 4);
                const nextLeft = Math.max(4, Math.min(maxLeft, prev.left));
                const nextTop = Math.max(4, Math.min(maxTop, prev.top));
                if (nextLeft === prev.left && nextTop === prev.top) return prev;
                return { left: nextLeft, top: nextTop };
            });
            reportPanelBounds();
        };
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', syncLayout);
            return () => window.removeEventListener('resize', syncLayout);
        }
        const observer = new ResizeObserver(() => syncLayout());
        observer.observe(parent);
        observer.observe(el);
        return () => observer.disconnect();
    }, [visible, symbol, reportPanelBounds]);

    const handlePanelDragStart = useCallback((event: React.PointerEvent) => {
        if (event.button !== 0) return;
        const el = panelRef.current;
        const parent = el?.parentElement;
        if (!el || !parent) return;
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startY = event.clientY;
        const originLeft = el.offsetLeft;
        const originTop = el.offsetTop;
        setIsDraggingPanel(true);

        const onPointerMove = (moveEvent: PointerEvent) => {
            const maxLeft = Math.max(4, parent.clientWidth - el.offsetWidth - 4);
            const maxTop = Math.max(4, parent.clientHeight - el.offsetHeight - 4);
            const nextLeft = Math.round(Math.max(4, Math.min(maxLeft, originLeft + (moveEvent.clientX - startX))));
            const nextTop = Math.round(Math.max(4, Math.min(maxTop, originTop + (moveEvent.clientY - startY))));
            setPanelPosition({ left: nextLeft, top: nextTop });
        };

        const onPointerUp = () => {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
            setIsDraggingPanel(false);
        };

        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerUp);
    }, []);
    const authIdentity = useAppStore((state) => `${state.isAuthenticated}:${state.accountId}:${state.authToken}`);
    const hasTradingSession = Boolean(authIdentity) && hasAuthenticatedTradingSession();

    // FIX: Broker symbols are opaque execution identities. Exact lookup avoids
    // trading EURUSD.r/XAUUSD.raw with a similarly named instrument's quote.
    const tick = useAppStore((s) => {
        return resolveExactBrokerSymbolValue(s.ticks, symbol) ?? null;
    });
    const bid = tick?.bid || 0;
    const ask = tick?.ask || 0;
    const accountId = useAppStore((s) => s.accountId);
    const isAuthenticated = useAppStore((s) => s.isAuthenticated);
    const account = useAppStore((s) => s.account);
    const hasInsufficientAccountFunds = Boolean(
        hasTradingSession
        && account
        && (
            (Number.isFinite(account.balance) && account.balance <= 0 && (accountMetricProvided(account, 'freeMargin') ?? 1) <= 0)
            || ((accountMetricProvided(account, 'freeMargin') ?? 1) <= 0 && (accountMetricProvided(account, 'margin') ?? 0) > 0)
        ),
    );

    // Official MT5 One-Click Trading tick direction:
    // Each button tracks its own quote (Bid for SELL, Ask for BUY):
    // - Blue (`up`): current price > previous price
    // - Red (`down`): current price < previous price
    // - Gray (`flat`): price unchanged for 15 seconds (or before first tick delta)
    const { bidDir, askDir, bidFlash, askFlash } = useQuoteTickDirection(symbol, bid, ask);

    const [isAdvancedMode, setIsAdvancedMode] = useState(false);
    useEffect(() => {
        const root = document.documentElement;
        const check = () => setIsAdvancedMode(root.classList.contains('rtx-advanced-view'));
        check();
        const obs = new MutationObserver(check);
        obs.observe(root, { attributes: true, attributeFilter: ['class'] });
        return () => obs.disconnect();
    }, []);

    // Spec digits from chart/catalog/tick; unknown precision renders raw downstream.
    const digits = resolveMarketWatchPriceDigits(symbol, resolveSpecDigits(priceDigits), tick?.digits, bid, ask);

    const formatPrice = useCallback((price: number, d: number | null) => {
        const parts = formatPriceParts(price, symbol, d ?? undefined);
        return { ...parts, pip: '' };
    }, [symbol]);

    const getAccountLogin = useCallback((): number => {
        const storeLogin = Number.parseInt(String(accountId || ''), 10);
        if (Number.isFinite(storeLogin) && storeLogin > 0) return storeLogin;
        if (typeof window === 'undefined') return 0;
        try {
            const saved = window.localStorage.getItem('rtx_saved_username') || window.localStorage.getItem('rtx_last_login');
            const savedLogin = Number.parseInt(String(saved || ''), 10);
            return Number.isFinite(savedLogin) && savedLogin > 0 ? savedLogin : 0;
        } catch {
            return 0;
        }
    }, [accountId]);

    useEffect(() => {
        // FIX: A chart symbol change may bring a different broker lot grid.
        // Re-commit the visible draft to that exact min/max/step contract.
        // eslint-disable-next-line react-hooks/set-state-in-effect -- re-commits existing volumeDraft to the new symbol's broker min/max/step lot grid when volumeConstraints changes
        setVolumeDraft((currentDraft) => formatTradeVolume(
            parseTradeVolumeDraft(currentDraft) ?? volumeConstraints.min,
            volumeConstraints,
        ));
    }, [volumeConstraints]);

    const parsedVolumeDraft = parseTradeVolumeDraft(volumeDraft);
    const isVolumeValid = parsedVolumeDraft !== null
        && isTradeVolumeValid(parsedVolumeDraft, volumeConstraints);
    const volume = isVolumeValid
        ? normalizeTradeVolume(parsedVolumeDraft, volumeConstraints)
        : Number.NaN;
    const commitVolumeDraft = () => {
        setVolumeDraft(formatTradeVolume(
            parsedVolumeDraft ?? volumeConstraints.min,
            volumeConstraints,
        ));
    };
    const adjustVolume = (direction: -1 | 1) => {
        const baseVolume = parsedVolumeDraft === null
            ? volumeConstraints.min
            : normalizeTradeVolume(parsedVolumeDraft, volumeConstraints);
        setVolumeDraft(formatTradeVolume(
            baseVolume + direction * volumeConstraints.step,
            volumeConstraints,
        ));
    };
    const hasExecutablePrice = bid > 0 && ask > 0;
    const effectiveMarketStatus = marketStatus ?? createUnavailableMarketStatus(symbol);
    const isMarketStatusLoading = Boolean(marketStatus?.loading) && effectiveMarketStatus.status === 'unknown';
    const marketBlockedMessage = effectiveMarketStatus.label;
    const marketOpenForTrading = isMarketStatusLoading || !shouldBlockSymbolTrading(effectiveMarketStatus, symbol);
    const staleQuoteMessage = tr('Cannot place this trade because the quote for {{symbol}} is stale. Please wait for a fresh quote and try again.', { symbol });
    const replayTradingBlocked = isReplayLiveTradingBlocked();
    const canSubmitOrder = !replayTradingBlocked && tradeAllowed && marketOpenForTrading && isVolumeValid && hasExecutablePrice;
    const tradeControlDisabled = replayTradingBlocked || (hasTradingSession && !canSubmitOrder);
    const orderBlockedReason = replayTradingBlocked
        ? tr(REPLAY_TRADING_DISABLED_TOOLTIP)
        : !tradeAllowed
        ? hasExecutablePrice ? staleQuoteMessage : tr('No live quote is available for {{symbol}}. Please wait for a fresh quote and try again.', { symbol })
        : !marketOpenForTrading
            ? marketBlockedMessage
            : !isVolumeValid
                ? 'Invalid volume'
                : !hasExecutablePrice
                    ? 'Waiting for a valid bid/ask price'
                    : undefined;

    const positionsRefreshTimerRef = useRef<number | null>(null);
    const isMountedRef = useRef(true);
    const latestOrderStateRef = useRef({
        visible,
        symbol,
        volume,
        isVolumeValid,
        tradeAllowed,
        marketOpenForTrading,
        effectiveMarketStatus,
        hasExecutablePrice,
        isAuthenticated,
        tick,
        orderBlockedReason,
        staleQuoteMessage,
        getAccountLogin,
    });

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        latestOrderStateRef.current = {
            visible,
            symbol,
            volume,
            isVolumeValid,
            tradeAllowed,
            marketOpenForTrading,
            effectiveMarketStatus,
            hasExecutablePrice,
            isAuthenticated,
            tick,
            orderBlockedReason,
            staleQuoteMessage,
            getAccountLogin,
        };
    });

    useEffect(() => () => {
        if (positionsRefreshTimerRef.current !== null) {
            window.clearTimeout(positionsRefreshTimerRef.current);
            positionsRefreshTimerRef.current = null;
        }
    }, []);

    const scheduleIdlePositionsReconcile = useCallback(() => {
        if (!isBinaryTcpOrderEnabled()) {
            window.dispatchEvent(new Event('rtx:force-refresh-positions'));
            return;
        }
        if (positionsRefreshTimerRef.current !== null) {
            window.clearTimeout(positionsRefreshTimerRef.current);
        }
        const fireWhenIdle = () => {
            if (getActiveBinaryTcpOrderCount() > 0) {
                positionsRefreshTimerRef.current = window.setTimeout(fireWhenIdle, 500);
                return;
            }
            positionsRefreshTimerRef.current = null;
            window.dispatchEvent(new Event('rtx:force-refresh-positions'));
        };
        positionsRefreshTimerRef.current = window.setTimeout(fireWhenIdle, 1500);
    }, []);

    const placeOrder = useCallback(async (side: 'buy' | 'sell') => {
        if (isReplayLiveTradingBlocked()) return;
        let intentAtMs = captureTradeOrderIntent();
        if (!requireTradingAuth({
            source: 'one-click-trading',
            side: side.toUpperCase() as 'BUY' | 'SELL',
            symbol,
            volume,
            bid,
            ask,
        })) return;
        if (!isAuthenticated) {
            window.dispatchEvent(new Event('rtx:requestTradeLogin'));
            return;
        }
        let orderState: typeof latestOrderStateRef.current = {
            visible,
            symbol,
            volume,
            isVolumeValid,
            tradeAllowed,
            marketOpenForTrading,
            effectiveMarketStatus,
            hasExecutablePrice,
            isAuthenticated,
            tick,
            orderBlockedReason,
            staleQuoteMessage,
            getAccountLogin,
        };
        if (!isOneClickTradingAccepted()) {
            // If the user canceled the One-Click disclaimer in this session, open the
            // Order sheet (Market Execution prefilled with symbol and side) on subsequent
            // chart BUY/SELL clicks until they agree to One-Click Trading again.
            if (useOneClickDisclaimerStore.getState().declinedInSession) {
                const upperSide = side.toUpperCase() as 'BUY' | 'SELL';
                window.dispatchEvent(new CustomEvent('openNewOrder', {
                    detail: {
                        symbol,
                        side: upperSide,
                        draft: { side: upperSide },
                    },
                }));
                return;
            }
            // Prevent a rapid double-click before the modal backdrop mounts
            // from queuing a second trade behind the same disclaimer prompt.
            if (useOneClickDisclaimerStore.getState().isOpen) return;
            const clickedSymbol = symbol;
            const preAcceptSessionScope = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
            const accepted = await useOneClickDisclaimerStore.getState().requestOneClickAcceptance(disclaimerOwnerId);
            if (!accepted || !isMountedRef.current) return;
            const postAcceptState = latestOrderStateRef.current;
            if (!postAcceptState.visible || postAcceptState.symbol !== clickedSymbol) return;
            if (getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope()) !== preAcceptSessionScope) {
                return;
            }
            if (!isOneClickTradingAccepted()) return;
            intentAtMs = captureTradeOrderIntent();
            orderState = postAcceptState;
        }
        if (!orderState.tradeAllowed) {
            setBlockedMessage(orderState.orderBlockedReason || orderState.staleQuoteMessage);
            return;
        }
        // The rendered status is already refreshed in the background. Never
        // put an HTTP market-status request in front of a one-click order;
        // the backend still performs the authoritative execution validation.
        if (!orderState.marketOpenForTrading) {
            setBlockedMessage(getMarketStatusTradeBlockMessage(orderState.effectiveMarketStatus, orderState.symbol));
            return;
        }
        if (!orderState.symbol.trim()) {
            setBlockedMessage(tr('Please select a symbol before placing a trade.'));
            return;
        }
        if (!orderState.isVolumeValid) {
            setBlockedMessage(tr('The volume is invalid. Check the lot size and try again.'));
            return;
        }
        if (!orderState.hasExecutablePrice) {
            setBlockedMessage(tr('No live quote is available for {{symbol}}. Please wait for a fresh quote and try again.', { symbol: orderState.symbol }));
            return;
        }
        if (!orderState.isAuthenticated) {
            setBlockedMessage(tr('Please sign in to place an order.'));
            return;
        }
        const login = orderState.getAccountLogin();
        if (!login) {
            setBlockedMessage(tr('No trading account is selected. Please sign in again.'));
            return;
        }
        const orderSessionScope = getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
        const ownsOrderSession = () => {
            const current = useAppStore.getState();
            return current.isAuthenticated && String(current.accountId) === String(login)
                && getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope()) === orderSessionScope;
        };
        const binaryFastPath = isBinaryTcpOrderEnabled();
        try {
            const orderPromise = api.orders.placeMarketOrder({
                side,
                symbol: orderState.symbol,
                volume: orderState.volume,
                login,
            }, { intentAtMs });
            // Avoid synchronous React SyncLane state re-renders while the sub-1ms
            // Binary TCP order frame is in flight so `ws.onmessage` lands with
            // zero main-thread DOM contention.
            if (!binaryFastPath) {
                setError(null);
                setFlashSide(side);
            }
            const chartEntryPrice = getTradeEntryPriceFromQuote(orderState.tick, side.toUpperCase() as 'BUY' | 'SELL');
            const chartEntryTime = new Date().toISOString();
            const result = await orderPromise;
            if (!ownsOrderSession()) return;
            if (binaryFastPath) {
                setFlashSide(side);
            }
            refreshHistoryAfterFill(login);
            // Concurrent clicks settle independently. If an earlier order was
            // rejected while this newer one was still executing, the newer
            // success must clear that stale banner immediately; it must never
            // leave BUY/SELL looking blocked after a confirmed fill.
            setError(null);
            const immediatePosition = normalizeImmediatePosition(result, {
                symbol: orderState.symbol,
                side: side.toUpperCase() as 'BUY' | 'SELL',
                volume: orderState.volume,
                chartEntryPrice: chartEntryPrice ?? undefined,
                chartEntryTime,
            });
            if (immediatePosition) {
                upsertImmediatePosition(immediatePosition);
            }
            useLastSymbolStore.getState().setLastSymbol(orderState.symbol, side.toUpperCase() as 'BUY' | 'SELL');
            import('../utils/audio').then((m) => m.playSystemSound(side === 'sell' ? 'sell' : 'buy')).catch(() => undefined);
            scheduleIdlePositionsReconcile();
        } catch (err: unknown) {
            if (!ownsOrderSession()) return;
            if (binaryFastPath) {
                setFlashSide(side);
            }
            console.error('[OneClick] Trade failed:', err);
            setError(formatOrderError(err));
            if (isStaleOrderError(err)) setBlockedMessage(orderState.staleQuoteMessage);
            setTimeout(() => setError(null), 5000);
        } finally {
            setTimeout(() => setFlashSide(null), 500);
        }
    }, [disclaimerOwnerId, visible, isAuthenticated, tradeAllowed, marketOpenForTrading, effectiveMarketStatus, isVolumeValid, hasExecutablePrice, volume, symbol, getAccountLogin, tick, bid, ask, tr, orderBlockedReason, staleQuoteMessage, scheduleIdlePositionsReconcile]);

    if (!visible || !symbol) return null;

    const bidPrice = formatPrice(bid, digits);
    const askPrice = formatPrice(ask, digits);

    const btnWidth = isAdvancedMode ? 110 : 104;
    const btnHeight = 34;
    const centerWidth = isAdvancedMode ? 114 : 110;

    // Shared button style for BUY and SELL — identical structure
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
        const price = isBuy ? askPrice : bidPrice;
        const priceText = `${price.small}${price.big}${price.pip}`;
        const priceFlash = isBuy ? askFlash : bidFlash;
        const buttonDir: 'up' | 'down' | 'flat' = isBuy ? askDir : bidDir;
        const priceFlashColor = priceFlash === 'down'
            ? '#ff6b6b'
            : '#6b9fff';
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
                className="rtx-oct-trade-button"
                data-side={side}
                data-dir={buttonDir}
                data-active={flashSide === side}
                onClick={() => placeOrder(side)}
                disabled={tradeControlDisabled}
                title={hasTradingSession ? tr(orderBlockedReason) : tr('Login required to trade')}
                aria-label={tr("{{value0}} {{value1}} at {{value2}}", { value0: tr(label), value1: symbol, value2: priceText })}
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
            className="rtx-oct absolute z-30 select-none drop-shadow-2xl"
            data-compact={compact}
            data-insufficient-margin={hasInsufficientAccountFunds ? 'true' : 'false'}
            style={{
                top: panelPosition ? panelPosition.top : 28,
                left: panelPosition ? panelPosition.left : 10,
                pointerEvents: 'auto',
                fontFamily: 'var(--font-sans)',
                display: 'inline-block',
                width: 'fit-content',
                maxWidth: 'calc(100% - 20px)',
            }}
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
                <div
                    role="presentation"
                    data-testid="one-click-drag-handle"
                    title={tr('Drag to move (double-click to reset)')}
                    aria-label={tr('Move One-Click Trading panel')}
                    onPointerDown={handlePanelDragStart}
                    onDoubleClick={(event) => {
                        event.stopPropagation();
                        setPanelPosition(null);
                    }}
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: 14,
                        minWidth: 14,
                        height: btnHeight,
                        background: 'linear-gradient(180deg, #1f2937 0%, #111827 100%)',
                        borderRight: '1px solid rgba(255,255,255,0.12)',
                        color: '#9ca3af',
                        cursor: isDraggingPanel ? 'grabbing' : 'grab',
                        touchAction: 'none',
                        flexShrink: 0,
                    }}
                >
                    <GripVertical size={12} aria-hidden="true" />
                </div>
                {renderTradeButton('sell')}

                {/* ── Volume Control (Center) ── */}
                <div
                    className="rtx-oct-volume-control"
                    data-testid="one-click-volume-control"
                    style={{
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 3,
                        padding: 3,
                        width: centerWidth,
                        minWidth: centerWidth,
                        maxWidth: centerWidth,
                        height: btnHeight,
                        minHeight: btnHeight,
                        maxHeight: btnHeight,
                        background: 'linear-gradient(180deg, #1f2937 0%, #111827 100%)',
                        borderLeft: '1px solid rgba(255,255,255,0.22)',
                        borderRight: '1px solid rgba(255,255,255,0.22)',
                        boxSizing: 'border-box',
                    }}
                >
                    <button
                        type="button"
                        aria-label={tr("Decrease lot size")}
                        title={tr("Decrease lot size")}
                        data-at-min={!isVolumeValid || volume <= volumeConstraints.min}
                        onClick={() => adjustVolume(-1)}
                        style={{
                            background: 'none', border: 'none', color: '#b8c1d1', cursor: 'pointer',
                            width: 24, height: 28, minWidth: 24,
                            display: 'grid', placeItems: 'center', padding: 0,
                        }}
                        onMouseEnter={(e) => e.currentTarget.style.color = '#ffffff'}
                        onMouseLeave={(e) => e.currentTarget.style.color = '#b8c1d1'}
                    >
                        <ChevronDown size={14} strokeWidth={2.5} aria-hidden="true" />
                    </button>
                    <input
                        className="rtx-oct-lot-input"
                        aria-label={tr("Lot size")}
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
                            // FIX: Preserve empty and partial decimal drafts while
                            // the trader edits; validation happens on commit.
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
                            width: 48, height: 24,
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
                            textAlign: 'center',
                            outline: 'none',
                            padding: 0,
                        }}
                    />
                    <button
                        type="button"
                        aria-label={tr("Increase lot size")}
                        title={tr("Increase lot size")}
                        onClick={() => adjustVolume(1)}
                        style={{
                            background: 'none', border: 'none', color: '#b8c1d1', cursor: 'pointer',
                            width: 24, height: 28, minWidth: 24,
                            display: 'grid', placeItems: 'center', padding: 0,
                        }}
                        onMouseEnter={(e) => e.currentTarget.style.color = '#ffffff'}
                        onMouseLeave={(e) => e.currentTarget.style.color = '#b8c1d1'}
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
                    {tr("⚠ Invalid volume (min ")}{formatTradeVolume(volumeConstraints.min, volumeConstraints)})
                </div>
            )}
            {tradeAllowed && marketOpenForTrading && !hasExecutablePrice && !error && (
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
                    {tr("Waiting for a valid bid/ask price")}</div>
            )}
            {tradeAllowed && !marketOpenForTrading && !isMarketStatusLoading && !error && (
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
                    {tr(marketBlockedMessage || effectiveMarketStatus.label)}
                </div>
            )}
            {blockedMessage && <TradeUnavailableDialog message={blockedMessage} onClose={() => setBlockedMessage(null)} />}
            <OneClickDisclaimerDialog ownerId={disclaimerOwnerId} />
            {error && (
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
                    {tr(error)}
                </div>
            )}
        </div>
    );
};
