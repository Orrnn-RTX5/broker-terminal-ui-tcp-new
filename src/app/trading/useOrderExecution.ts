import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { api } from '../../services/api';
import {
  getActiveBinaryTcpOrderCount,
  isBinaryTcpOrderEnabled,
  normalizeBinaryOrderFillPolicy,
  resolvePlacePendingExpiryType,
  type BinaryOrderFillPolicyInput,
} from '../../services/binaryTcpOrderClient';
import type { DepthOrderRequest } from '../../components/DepthOfMarket';
import type { SymbolMarketStatusState } from '../../hooks/useSymbolMarketStatus';
import { getCachedSymbolMarketStatus } from '../../hooks/useSymbolMarketStatus';
import { captureTradeOrderIntent } from '../../services/orderLatencyTelemetry';
import { requireTradingAuth } from '../../services/tradingAuthGate';
import { getPositionsAuthoritativeSeq, useAppStore, type Position } from '../../store/useAppStore';
import { isReadOnlyAccountSession } from '../../services/readOnlySession';
import { isReplayLiveTradingBlocked, REPLAY_TRADING_DISABLED_TOOLTIP } from '../../features/bar-replay/liveOrderGuard';
import { formatOrderError } from '../../utils/orderError';
import { playSystemSound } from '../../utils/audio';
import {
  createUnavailableMarketStatus,
  getMarketStatusTradeBlockMessage,
  shouldBlockSymbolTrading,
} from '../../utils/marketStatus';
import { normalizeSymbolName } from '../../utils/symbolEligibility';
import { feedbackLabel, feedbackSymbol, feedbackValue } from '../../utils/uiFeedback';
import {
  commitIfCurrentTradeOperation,
  type TradeOperationContext,
} from '../../features/trading/session/tradeOperationContext';
import {
  getChartEntryPriceForSymbol,
  normalizePositions,
  upsertImmediatePosition,
} from './positionRuntime';
import type { RefreshPositionsOptions } from './tradeRuntimeContracts';
import { publishOrderFeedback } from './orderFeedback';
import {
  createHistoryFreshnessOwner,
  disposeHistoryFreshnessOwner,
  refreshHistoryAfterFill,
  type HistoryFreshnessOwner,
} from './tradeHistoryFreshness';

/**
 * Admits a market-order result as an immediate row only for a NEW ticket.
 * A result whose position ticket is already an open row is a netting add,
 * reduce or close: its price/volume describe the deal, not the re-averaged
 * position, so merging it would flash the deal price/volume on the row and the
 * chart line. The position stream (and the REST refresh that follows) carries
 * the authoritative row. Hedging fills always get a new ticket: unchanged.
 */
const admitImmediateOrderResultPosition = (position: Position | undefined): void => {
  if (!position) return;
  const ticket = String(position.id);
  const symbol = normalizeSymbolName(position.symbol);
  const positions = useAppStore.getState().positions as unknown as Position[];
  const targetsExistingRow = positions.some((existing) => String(existing.id) === ticket
    && normalizeSymbolName(existing.symbol) === symbol);
  if (targetsExistingRow) return;
  upsertImmediatePosition(position);
};

/**
 * True when a market fill only OPENED a position, so closed-trade history cannot have changed.
 * The result must be a new ticket (a known ticket is a netting add/reduce/close), and no open
 * position on the symbol may sit on the opposite side (a netting flip or reduce closes volume).
 * Anything unclear returns false so history is still refreshed.
 */
const isPureOpenFill = (position: Position | undefined, side: string, symbol: string): boolean => {
  if (!position) return false;
  // No broker positions snapshot yet: the open-position list cannot be trusted, so refresh history.
  if (getPositionsAuthoritativeSeq() === 0) return false;
  const ticket = String(position.id);
  const normalizedSymbol = normalizeSymbolName(symbol);
  const wantedSide = String(side).toUpperCase();
  const positions = useAppStore.getState().positions as unknown as Position[];
  for (let i = 0; i < positions.length; i += 1) {
    const existing = positions[i];
    if (normalizeSymbolName(existing.symbol) !== normalizedSymbol) continue;
    if (String(existing.id) === ticket) return false;
    if (String(existing.side).toUpperCase() !== wantedSide) return false;
  }
  return true;
};

export interface OrderPanelSubmission {
  type: 'buy' | 'sell';
  orderKind?: 'market' | 'pending';
  pendingType?: 'buy_limit' | 'sell_limit' | 'buy_stop' | 'sell_stop' | 'buy_stop_limit' | 'sell_stop_limit';
  volume: number;
  symbol: string;
  orderType?: 'Market Execution' | 'Limit Order' | 'Stop Order' | 'Stop Limit Order' | 'Buy Limit' | 'Sell Limit' | 'Buy Stop' | 'Sell Stop' | 'Buy Stop Limit' | 'Sell Stop Limit';
  price?: number;
  stopLimitPrice?: number;
  priceLimit?: number;
  priceSl?: number;
  priceTp?: number;
  sl?: number;
  tp?: number;
  fillPolicy?: 'Fill or Kill' | 'Immediate or Cancel' | 'Return' | 'Book or Cancel';
  filling?: BinaryOrderFillPolicyInput;
  deviation?: number;
  executionMode?: 'Market' | 'Instant' | 'Request' | 'Exchange';
  expiration?: string;
  expirationTimestamp?: number;
  expiry?: number;
  expiryType?: number | null;
  comment?: string;
  intentAtMs?: number;
}

export interface OrderProtection {
  priceSl?: number;
  priceTp?: number;
  intentAtMs?: number;
}

export type PlaceOrder = (
  side: 'BUY' | 'SELL',
  requestedSymbol?: string,
  requestedVolume?: number,
  protection?: OrderProtection,
) => Promise<void>;

interface UseOrderExecutionOptions {
  selectedMarketStatus: SymbolMarketStatusState;
  selectedSymbol: string;
  volume: number;
  setVolume: Dispatch<SetStateAction<number>>;
  domSymbol: string;
  orderPanelSymbol: string;
  getAllowedSymbol: (symbol: unknown) => string;
  getLiveTradingLogin: () => number | null;
  captureTradeOperationContext: (expectedLogin?: number) => TradeOperationContext | null;
  isTradeOperationContextCurrent: (expected: TradeOperationContext) => boolean;
  refreshPositions: (login?: number, options?: RefreshPositionsOptions) => Promise<void>;
  refreshOrdersAndHistory: (login?: number, options?: { skipHistory?: boolean }) => Promise<void>;
}

interface OrderExecutionController {
  placeOrder: PlaceOrder;
  handleDepthOrder: (request: DepthOrderRequest) => Promise<void>;
  handleOrderPanelSubmit: (order: OrderPanelSubmission) => Promise<void>;
}

const BINARY_TCP_POSITIONS_REFRESH_DEBOUNCE_MS = 1200;

export const useOrderExecution = ({
  selectedMarketStatus,
  selectedSymbol,
  volume,
  setVolume,
  domSymbol,
  orderPanelSymbol,
  getAllowedSymbol,
  getLiveTradingLogin,
  captureTradeOperationContext,
  isTradeOperationContextCurrent,
  refreshPositions,
  refreshOrdersAndHistory,
}: UseOrderExecutionOptions): OrderExecutionController => {
  const positionsRefreshTimerRef = useRef<number | null>(null);
  const refreshPositionsRef = useRef(refreshPositions);
  // eslint-disable-next-line react-hooks/refs -- sync latest callback/getter into ref for post-order async timer without adding effect closures or changing order-path timing
  refreshPositionsRef.current = refreshPositions;
  const getLiveTradingLoginRef = useRef(getLiveTradingLogin);
  // eslint-disable-next-line react-hooks/refs -- sync latest callback/getter into ref for post-order async timer without adding effect closures or changing order-path timing
  getLiveTradingLoginRef.current = getLiveTradingLogin;

  useEffect(() => () => {
    if (positionsRefreshTimerRef.current !== null) {
      window.clearTimeout(positionsRefreshTimerRef.current);
      positionsRefreshTimerRef.current = null;
    }
  }, []);

  const scheduleRefreshPositions = useCallback((loginId: number) => {
    if (!isBinaryTcpOrderEnabled()) {
      if (getLiveTradingLoginRef.current() !== loginId) return;
      void Promise.resolve(refreshPositionsRef.current(loginId)).catch((error) => {
        console.error('[Trade] Failed to refresh positions:', error);
      });
      return;
    }
    if (positionsRefreshTimerRef.current !== null) {
      window.clearTimeout(positionsRefreshTimerRef.current);
    }
    const run = () => {
      if (getActiveBinaryTcpOrderCount() > 0) {
        positionsRefreshTimerRef.current = window.setTimeout(run, 400);
        return;
      }
      positionsRefreshTimerRef.current = null;
      if (getLiveTradingLoginRef.current() !== loginId) return;
      void Promise.resolve(refreshPositionsRef.current(loginId)).catch((error) => {
        console.error('[Trade] Failed to refresh positions:', error);
      });
    };
    positionsRefreshTimerRef.current = window.setTimeout(run, BINARY_TCP_POSITIONS_REFRESH_DEBOUNCE_MS);
  }, []);

  // Owner of this hook's ACK history fallbacks. Created on mount, reads the latest
  // props through a ref, and unmount clears any pending fallback.
  const latestHistoryDepsRef = useRef({ refreshOrdersAndHistory, getLiveTradingLogin });
  const historyOwnerRef = useRef<HistoryFreshnessOwner | null>(null);
  useEffect(() => {
    latestHistoryDepsRef.current = { refreshOrdersAndHistory, getLiveTradingLogin };
  }, [refreshOrdersAndHistory, getLiveTradingLogin]);
  useEffect(() => {
    const owner = createHistoryFreshnessOwner(
      (login, options) => latestHistoryDepsRef.current.refreshOrdersAndHistory(login, options),
      (login) => latestHistoryDepsRef.current.getLiveTradingLogin() === login,
    );
    historyOwnerRef.current = owner;
    return () => {
      disposeHistoryFreshnessOwner(owner);
      historyOwnerRef.current = null;
    };
  }, []);

  const ensureMarketOpenForOrder = useCallback((symbol: string): boolean => {
    const normalizedSymbol = normalizeSymbolName(symbol);
    const marketStatus = normalizeSymbolName(selectedMarketStatus.symbol) === normalizedSymbol
      ? selectedMarketStatus
      : getCachedSymbolMarketStatus(normalizedSymbol) ?? createUnavailableMarketStatus(normalizedSymbol);

    if (shouldBlockSymbolTrading(marketStatus, symbol)) {
      publishOrderFeedback(getMarketStatusTradeBlockMessage(marketStatus, symbol));
      return false;
    }
    return true;
  }, [selectedMarketStatus]);

  const placeOrder = useCallback<PlaceOrder>(async (
    side,
    requestedSymbol,
    requestedVolume,
    protection,
  ) => {
    if (isReadOnlyAccountSession()) {
      publishOrderFeedback([feedbackLabel('Read-only investor session — trading is disabled')], 'warning');
      return;
    }
    const intentAtMs = typeof protection?.intentAtMs === 'number' && Number.isFinite(protection.intentAtMs)
      ? protection.intentAtMs
      : captureTradeOrderIntent();
    const authSymbol = normalizeSymbolName(requestedSymbol || selectedSymbol);
    const authTick = useAppStore.getState().ticks[authSymbol];
    if (!requireTradingAuth({
      source: 'quick-trade',
      side,
      symbol: authSymbol,
      volume: requestedVolume ?? volume,
      bid: authTick?.bid,
      ask: authTick?.ask,
    })) return;

    try {
      const loginId = getLiveTradingLogin();
      if (!loginId) {
        window.dispatchEvent(new Event('rtx:requestTradeLogin'));
        publishOrderFeedback('No trading account is selected. Please sign in again.');
        return;
      }
      const operationContext = captureTradeOperationContext(loginId);
      if (!operationContext) return;
      const requestedOrderSymbol = normalizeSymbolName(requestedSymbol || selectedSymbol);
      const submitSymbol = getAllowedSymbol(requestedOrderSymbol);
      if (!submitSymbol) {
        publishOrderFeedback([
          feedbackSymbol(requestedOrderSymbol),
          feedbackValue(': '),
          feedbackLabel('Live tradable quote unavailable - order not sent'),
        ]);
        return;
      }
      if (!ensureMarketOpenForOrder(submitSymbol)) return;

      const orderPromise = api.orders.placeMarketOrder({
        symbol: submitSymbol,
        side,
        volume: requestedVolume ?? volume,
        login: loginId,
        ...(protection?.priceSl ? { price_sl: protection.priceSl } : {}),
        ...(protection?.priceTp ? { price_tp: protection.priceTp } : {}),
      }, { intentAtMs });
      const chartEntryPrice = getChartEntryPriceForSymbol(submitSymbol, side);
      const chartEntryTime = new Date().toISOString();
      const result = await orderPromise;
      let opensOnly = false;
      const resultCommitted = commitIfCurrentTradeOperation(
        operationContext,
        () => captureTradeOperationContext(),
        () => {
          console.log('[Trade] Order executed via trading API:', result);
          const [immediatePosition] = normalizePositions([{
            symbol: submitSymbol,
            side,
            volume: requestedVolume ?? volume,
            ...result,
            chartEntryPrice,
            chartEntryTime,
          }]);
          opensOnly = isPureOpenFill(immediatePosition, side, submitSymbol);
          admitImmediateOrderResultPosition(immediatePosition);
        },
      );
      if (!resultCommitted) return;
      playSystemSound(side.toLowerCase() === 'sell' ? 'sell' : 'buy');
      scheduleRefreshPositions(loginId);
      refreshHistoryAfterFill(loginId, historyOwnerRef.current, opensOnly ? { skipHistory: true } : undefined);
    } catch (error) {
      publishOrderFeedback(formatOrderError(error));
    }
  }, [
    captureTradeOperationContext,
    ensureMarketOpenForOrder,
    getAllowedSymbol,
    getLiveTradingLogin,
    historyOwnerRef,
    scheduleRefreshPositions,
    selectedSymbol,
    volume,
  ]);

  const handleDepthOrder = useCallback(async (request: DepthOrderRequest) => {
    if (isReadOnlyAccountSession()) {
      publishOrderFeedback([feedbackLabel('Read-only investor session — trading is disabled')], 'warning');
      return;
    }
    const intentAtMs = captureTradeOrderIntent();
    if (!requireTradingAuth({
      source: 'order-panel',
      side: request.side,
      symbol: domSymbol,
      volume: request.volume,
    })) return;
    setVolume(request.volume);
    console.log(
      `[DOM] ${request.execution === 'limit' ? 'Pending' : 'Market'} order: ${request.side} ${request.volume} @ ${request.price}`,
    );

    if (request.execution === 'market') {
      await placeOrder(request.side, domSymbol, request.volume, {
        priceSl: request.priceSl,
        priceTp: request.priceTp,
        intentAtMs,
      });
      return;
    }

    try {
      const loginId = getLiveTradingLogin();
      if (!loginId) {
        window.dispatchEvent(new Event('rtx:requestTradeLogin'));
        publishOrderFeedback('No trading account is selected. Please sign in again.');
        return;
      }
      const operationContext = captureTradeOperationContext(loginId);
      if (!operationContext) return;
      const submitSymbol = getAllowedSymbol(normalizeSymbolName(domSymbol));
      if (!submitSymbol) {
        publishOrderFeedback([
          feedbackSymbol(domSymbol),
          feedbackValue(': '),
          feedbackLabel('Live tradable quote unavailable - order not sent'),
        ]);
        return;
      }
      if (!Number.isFinite(request.price) || request.price <= 0) {
        publishOrderFeedback([
          feedbackLabel('Invalid price'),
          feedbackValue(`: ${request.price} · `),
          feedbackLabel('Order failed'),
        ]);
        return;
      }
      if (!Number.isFinite(request.volume) || request.volume <= 0) {
        publishOrderFeedback([
          feedbackLabel('Invalid volume'),
          feedbackValue(`: ${request.volume} · `),
          feedbackLabel('Order failed'),
        ]);
        return;
      }
      if (!ensureMarketOpenForOrder(submitSymbol)) return;

      const side = request.side.toLowerCase() as 'buy' | 'sell';
      const pendingKind = (request.execution as string) === 'stop' ? 'stop' : 'limit';
      await api.orders.placePendingOrder({
        login: loginId,
        symbol: submitSymbol,
        side,
        volume: request.volume,
        type: `${side}_${pendingKind}` as 'buy_limit' | 'sell_limit' | 'buy_stop' | 'sell_stop',
        price: request.price,
        ...(request.priceSl ? { price_sl: request.priceSl } : {}),
        ...(request.priceTp ? { price_tp: request.priceTp } : {}),
      }, { intentAtMs });
      if (!isTradeOperationContextCurrent(operationContext)) return;
      playSystemSound(side === 'sell' ? 'sell' : 'buy');
      // A placed pending order changes the orders list, not closed history.
      refreshHistoryAfterFill(loginId, historyOwnerRef.current, { skipHistory: true });
    } catch (error) {
      publishOrderFeedback(formatOrderError(error));
    }
  }, [
    captureTradeOperationContext,
    domSymbol,
    ensureMarketOpenForOrder,
    getAllowedSymbol,
    getLiveTradingLogin,
    historyOwnerRef,
    isTradeOperationContextCurrent,
    placeOrder,
    setVolume,
  ]);

  const handleOrderPanelSubmit = useCallback(async (order: OrderPanelSubmission) => {
    if (isReplayLiveTradingBlocked()) {
      publishOrderFeedback([feedbackLabel(REPLAY_TRADING_DISABLED_TOOLTIP)], 'warning');
      return;
    }
    if (isReadOnlyAccountSession()) {
      publishOrderFeedback([feedbackLabel('Read-only investor session — trading is disabled')], 'warning');
      return;
    }
    const intentAtMs = typeof order.intentAtMs === 'number' && Number.isFinite(order.intentAtMs)
      ? order.intentAtMs
      : captureTradeOrderIntent();
    const authSymbol = normalizeSymbolName(order.symbol || orderPanelSymbol);
    const authTick = useAppStore.getState().ticks[authSymbol];
    if (!requireTradingAuth({
      source: 'order-panel',
      side: order.type.toUpperCase() as 'BUY' | 'SELL',
      symbol: authSymbol,
      volume: order.volume,
      bid: authTick?.bid,
      ask: authTick?.ask,
    })) return;

    try {
      const side = order.type.toUpperCase() as 'BUY' | 'SELL';
      const lowerSide = order.type.toLowerCase() as 'buy' | 'sell';
      const requestedOrderPanelSymbol = normalizeSymbolName(order.symbol || orderPanelSymbol);
      const submitSymbol = getAllowedSymbol(requestedOrderPanelSymbol);
      if (!submitSymbol) {
        publishOrderFeedback([
          feedbackSymbol(requestedOrderPanelSymbol),
          feedbackValue(': '),
          feedbackLabel('Live tradable quote unavailable - order not sent'),
        ]);
        return;
      }
      const loginId = getLiveTradingLogin();
      if (!loginId) {
        window.dispatchEvent(new Event('rtx:requestTradeLogin'));
        publishOrderFeedback('No trading account is selected. Please sign in again.');
        return;
      }
      const operationContext = captureTradeOperationContext(loginId);
      if (!operationContext || !ensureMarketOpenForOrder(submitSymbol)) return;

      const isPendingOrder = Boolean(
        (order.orderKind === 'pending' && order.pendingType)
        || (order.orderType && order.orderType !== 'Market Execution'),
      );

      if (isPendingOrder) {
        const orderPrice = Number(order.price);
        if (!Number.isFinite(orderPrice) || orderPrice <= 0) {
          publishOrderFeedback([
            feedbackLabel('Invalid price'),
            feedbackValue(`: ${order.price ?? 0} · `),
            feedbackLabel('Order failed'),
          ]);
          return;
        }
        const orderTypeName = String(order.orderType || order.pendingType || '').toLowerCase();
        const isStopLimitOrder = orderTypeName.includes('stop') && orderTypeName.includes('limit');
        const pendingKind = isStopLimitOrder
          ? 'stop_limit'
          : (orderTypeName.includes('stop') ? 'stop' : 'limit');
        const pendingType = (order.pendingType || `${lowerSide}_${pendingKind}`) as 'buy_limit' | 'sell_limit' | 'buy_stop' | 'sell_stop' | 'buy_stop_limit' | 'sell_stop_limit';
        let stopLimitPrice: number | undefined;
        if (isStopLimitOrder) {
          stopLimitPrice = Number(order.stopLimitPrice ?? order.priceLimit);
          if (!Number.isFinite(stopLimitPrice) || stopLimitPrice <= 0) {
            publishOrderFeedback([
              feedbackLabel('Invalid stop limit price'),
              feedbackValue(`: ${order.stopLimitPrice ?? order.priceLimit ?? 0} · `),
              feedbackLabel('Order failed'),
            ]);
            return;
          }
        }
        // The dialog sends `expiration` as a display string ('GTC', date text)
        // while other callers send `expirationTimestamp` (epoch seconds or ms).
        // Normalize to whole epoch SECONDS; empty/invalid is omitted (never 0/NaN).
        const toPendingExpirySeconds = (value: unknown): number | undefined => {
          if (value === undefined || value === null) return undefined;
          const text = typeof value === 'string' ? value.trim() : value;
          if (text === '') return undefined;
          const numeric = typeof text === 'number' ? text : Number(text);
          if (!Number.isFinite(numeric) || numeric <= 0) return undefined;
          const seconds = numeric >= 1e12 ? Math.floor(numeric / 1000) : Math.floor(numeric);
          return seconds > 0 ? seconds : undefined;
        };
        const pendingExpiry = toPendingExpirySeconds(order.expirationTimestamp ?? order.expiry ?? order.expiration);
        const expiryType = resolvePlacePendingExpiryType(
          order.expiryType,
          undefined,
          typeof order.expiration === 'string' ? order.expiration : undefined,
        );
        const resolvedSl = order.priceSl ?? order.sl;
        const resolvedTp = order.priceTp ?? order.tp;
        await api.orders.placePendingOrder({
          login: loginId,
          symbol: submitSymbol,
          side: lowerSide,
          volume: order.volume,
          type: pendingType,
          price: orderPrice,
          // Backend wire name is `price_limit`. No fill_policy is sent: the
          // gateway REST decoder has no fill-policy concept (IOC/FOK refused).
          ...(stopLimitPrice !== undefined ? { price_limit: stopLimitPrice } : {}),
          ...(resolvedSl && resolvedSl > 0 ? { price_sl: resolvedSl } : {}),
          ...(resolvedTp && resolvedTp > 0 ? { price_tp: resolvedTp } : {}),
          ...(pendingExpiry !== undefined ? { expiration: pendingExpiry } : {}),
          ...(expiryType !== undefined ? { expiryType } : {}),
          ...(order.comment ? { comment: order.comment } : {}),
        }, { intentAtMs });
        if (!isTradeOperationContextCurrent(operationContext)) return;
        playSystemSound(lowerSide === 'sell' ? 'sell' : 'buy');
        if (isBinaryTcpOrderEnabled()) {
          void Promise.resolve(refreshOrdersAndHistory(loginId, { skipHistory: true })).catch(() => undefined);
        }
        // A placed pending order changes the orders list, not closed history.
        refreshHistoryAfterFill(loginId, historyOwnerRef.current, { skipHistory: true });
        return;
      }

      const resolvedSl = order.priceSl ?? order.sl;
      const resolvedTp = order.priceTp ?? order.tp;
      const rawFilling = order.filling ?? order.fillPolicy;
      const resolvedFilling = rawFilling !== undefined && rawFilling !== null
        ? normalizeBinaryOrderFillPolicy(rawFilling)
        : null;
      const resolvedPrice = typeof order.price === 'number' && Number.isFinite(order.price) && order.price > 0
        ? order.price
        : undefined;
      const resolvedDeviation = typeof order.deviation === 'number' && Number.isFinite(order.deviation) && order.deviation >= 0
        ? Math.trunc(order.deviation)
        : undefined;
      const orderPromise = api.orders.placeMarketOrder({
        symbol: submitSymbol,
        side,
        volume: order.volume,
        login: loginId,
        ...(resolvedPrice !== undefined ? { price: resolvedPrice } : {}),
        ...(resolvedDeviation !== undefined ? { deviation: resolvedDeviation } : {}),
        ...(resolvedSl && resolvedSl > 0 ? { price_sl: resolvedSl } : {}),
        ...(resolvedTp && resolvedTp > 0 ? { price_tp: resolvedTp } : {}),
        ...(resolvedFilling !== null && resolvedFilling > 0 ? { filling: resolvedFilling } : {}),
        ...(order.comment ? { comment: order.comment } : {}),
      }, { intentAtMs });
      const chartEntryPrice = getChartEntryPriceForSymbol(submitSymbol, side);
      const chartEntryTime = new Date().toISOString();
      const result = await orderPromise;
      let opensOnly = false;
      const resultCommitted = commitIfCurrentTradeOperation(
        operationContext,
        () => captureTradeOperationContext(),
        () => {
          console.log('[Trade] Order executed from dialog via trading API:', result);
          const [immediatePosition] = normalizePositions([{
            symbol: submitSymbol,
            side,
            volume: order.volume,
            ...result,
            chartEntryPrice,
            chartEntryTime,
          }]);
          opensOnly = isPureOpenFill(immediatePosition, side, submitSymbol);
          admitImmediateOrderResultPosition(immediatePosition);
        },
      );
      if (!resultCommitted) return;
      playSystemSound(side.toLowerCase() === 'sell' ? 'sell' : 'buy');
      scheduleRefreshPositions(loginId);
      refreshHistoryAfterFill(loginId, historyOwnerRef.current, opensOnly ? { skipHistory: true } : undefined);
    } catch (error) {
      const failureMessage = formatOrderError(error);
      publishOrderFeedback(failureMessage);
      throw new Error(failureMessage, { cause: error });
    }
  }, [
    captureTradeOperationContext,
    ensureMarketOpenForOrder,
    getAllowedSymbol,
    getLiveTradingLogin,
    isTradeOperationContextCurrent,
    historyOwnerRef,
    orderPanelSymbol,
    refreshOrdersAndHistory,
    scheduleRefreshPositions,
  ]);

  return { placeOrder, handleDepthOrder, handleOrderPanelSubmit };
};
