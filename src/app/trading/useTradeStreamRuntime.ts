import { useEffect, useRef } from 'react';
import { formatPrice } from '../../utils/symbolUtils';
import { readRegisteredSymbolPriceSpec } from '../../services/dailyChangePriceModeRegistry';
import { extractBackendAccountRecord, isBackendAccountForLogin, isOtherBrokerId } from '../../services/backendAccountMetrics';
import {
  getActiveBinaryTcpOrderCount,
  isBinaryTcpOrderEnabled,
} from '../../services/binaryTcpOrderClient';
import { getCommittedBrokerAccountSessionScope, getCommittedBrokerAccountSessionScopeKey } from '../../services/brokerSession';
import { createStateInvalidator } from '../../services/stateInvalidation';
import { enqueueLiveTick } from '../../services/liveTickDispatcher';
import { isEnhancedStoreHandledTickFrame, type WebSocketMessage } from '../../services/websocket-enhanced';
import { isTradeSubscriptionControlFrame, normalizeTradeChannelName } from '../../services/tradeStreamMessage';
import { decodePositionStreamMessage, getPositionStreamTicket } from '../../services/tradePositionStream';
import {
  markPositionsStreamFrameIfStructural,
  requestPositionSnapshotRevalidation,
} from '../../services/positionSnapshotSafety';
import {
  isDeletedPositionStreamMessage,
  POSITION_CLOSED_EVENTS,
  readPositionBulkCloseEvent,
  readPositionStreamBatch,
  readPositionStreamEvent,
  reconcilePositionBulkClose,
  reconcilePositionStreamBatch,
} from '../../services/positionStream';
import { invalidateTerminalHistory } from '../../services/terminalHistory';
import { dispatchTradeOverlayCloseState } from '../../services/tradeOverlayHistory';
import { markPositionsClosed, useAppStore, type Account, type Position } from '../../store/useAppStore';
import { useAlertStore } from '../../store/useAlertStore';
import { useMarketDataStore, type CandleUpdate } from '../../store/useMarketDataStore';
import { useNotificationStore } from '../../store/useNotificationStore';
import { createPendingLifecycleDeduper, parsePendingOrderLifecycleFrame } from '../../services/pendingOrderStream';
import { normalizeRealtimeTick, parseTickPayloadContexts, toNumber, WS_DEBUG } from '../../features/trading/runtime/marketTickNormalization';
import { publishOrderFeedback } from './orderFeedback';
import {
  extractAccountMetrics,
  getPositionEventName,
  getPositionEventTicket,
  normalizeAccountSummary,
} from './positionRuntime';
import { createHistoryPurgeCoalescer, createStreamHistoryCoalescer } from './tradeHistoryFreshness';

type Subscribe = (channel: string, callback: (data: unknown) => void) => () => void;
type UnknownRecord = Record<string, unknown>;

/** True only for a deal frame that explicitly reports an entry-in deal (a position open or add). */
const isEntryInDealFrame = (frame: unknown): boolean => {
  const outer = asRecord(asRecord(frame)?.data) ?? asRecord(frame);
  const inner = asRecord(outer?.data) ?? outer;
  const entry = String(inner?.entry ?? inner?.entry_kind ?? '').trim().toLowerCase();
  return entry === 'in' || entry === 'entry_in';
};

const PENDING_LIFECYCLE_NO_HISTORY_STATUSES = new Set([
  'placed', 'pending', 'new', 'accepted', 'modified', 'cancelled', 'canceled', 'rejected', 'expired', 'limit_activated',
]);
const PENDING_LIFECYCLE_TERMINAL_HISTORY_STATUSES = new Set(['filled', 'triggered', 'executed']);
const PENDING_LIFECYCLE_NO_HISTORY_EVENTS = new Set([
  'order_created', 'order_placed', 'order_modified', 'order_updated', 'order_canceled', 'order_cancelled',
  'pending_created', 'pending_placed', 'pending_modified', 'pending_updated', 'pending_canceled', 'pending_cancelled',
  'pending_order_created', 'pending_order_placed', 'pending_order_modified', 'pending_order_updated',
  'pending_order_canceled', 'pending_order_cancelled',
  'pending_order_limit_activated', 'stop_limit_activated',
  'order_expired', 'pending_order_expired', 'order_rejected', 'pending_order_rejected',
]);

/** True only for an orders.* frame that reports a known pending-order lifecycle status or event that cannot touch closed history. */
const isKnownPendingLifecycleFrame = (frame: unknown): boolean => {
  const root = asRecord(frame);
  const outer = asRecord(root?.data) ?? root;
  const inner = asRecord(outer?.data) ?? asRecord(outer?.order) ?? outer;
  const status = String(inner?.status ?? outer?.status ?? root?.status ?? '').trim().toLowerCase();
  if (PENDING_LIFECYCLE_TERMINAL_HISTORY_STATUSES.has(status)) return false;
  if (PENDING_LIFECYCLE_NO_HISTORY_STATUSES.has(status)) return true;
  const eventName = String(
    inner?.event ?? inner?.type ?? outer?.event ?? outer?.type ?? root?.event ?? root?.type ?? '',
  ).trim().toLowerCase();
  if (PENDING_LIFECYCLE_NO_HISTORY_EVENTS.has(eventName)) return true;
  const entity = String(inner?.entity ?? outer?.entity ?? root?.entity ?? '').trim().toLowerCase();
  return entity === 'orders' || entity === 'pending_orders';
};

const asRecord = (value: unknown): UnknownRecord | null => (
  value !== null && typeof value === 'object' ? value as UnknownRecord : null
);

const isDeletedPendingOrderFrame = (frame: unknown): boolean => {
  const root = asRecord(frame);
  const outer = asRecord(root?.data) ?? root;
  const inner = asRecord(outer?.data) ?? asRecord(outer?.order) ?? outer;
  if (inner?.deleted === true || outer?.deleted === true || root?.deleted === true) return true;
  const candidates = [
    inner?.type, inner?.event, inner?.status,
    outer?.type, outer?.event, outer?.status,
    root?.type, root?.event,
  ];
  return candidates.some((value) => {
    const normalized = String(value ?? '').trim().toLowerCase();
    return normalized === 'pending_deleted' || normalized === 'order_deleted';
  });
};

const readPendingOrderTicket = (frame: unknown): number | null => {
  const root = asRecord(frame);
  const outer = asRecord(root?.data) ?? root;
  const inner = asRecord(outer?.data) ?? asRecord(outer?.order) ?? outer;
  const candidate = Number(
    inner?.ticket ?? inner?.order_ticket ?? inner?.order_id ?? inner?.id
    ?? outer?.ticket ?? outer?.order_ticket ?? outer?.order_id ?? outer?.id
    ?? root?.ticket ?? root?.order_ticket ?? root?.id,
  );
  return Number.isSafeInteger(candidate) && candidate > 0 ? candidate : null;
};

const isHistoryPurgeDealFrame = (frame: unknown): boolean => {
  const root = asRecord(frame);
  const outer = asRecord(root?.data) ?? root;
  const inner = asRecord(outer?.data) ?? outer;
  if (inner?.deleted === true || outer?.deleted === true || root?.deleted === true) return true;
  const entity = String(inner?.entity ?? outer?.entity ?? root?.entity ?? '').trim().toLowerCase();
  if (entity === 'history') return true;
  const eventType = String(
    inner?.type ?? inner?.event ?? outer?.type ?? outer?.event ?? root?.type ?? root?.event ?? '',
  ).trim().toLowerCase();
  return eventType === 'deal_deleted' || eventType === 'deal_canceled' || eventType === 'deal_cancelled';
};

interface UseTradeStreamRuntimeOptions {
  isAuthenticated: boolean;
  subscribe: Subscribe;
  isSessionActive: () => boolean;
  getAcceptedChannelLogin: (channel?: string) => number | null;
  getLiveTradingLogin: () => number | null;
  incrementPositionsStreamVersion: () => void;
  hasServerClosedTicket: (ticket: number) => boolean;
  markServerClosedTickets: (ticketIds?: number[]) => void;
  markTradeWsMessage: () => void;
  reconcileOptimisticClosedPositions: (positions: Position[]) => Position[];
  refreshOrdersAndHistory: (login?: number, options?: { skipHistory?: boolean; full?: boolean }) => Promise<void>;
  reloadMarketSymbols: () => void | Promise<unknown>;
}

const playAlertSound = (): void => {
  const audio = new Audio('data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbq2EcBj+a2/LDciUFLIHO8tiJNwgZaLvt559NEAxQp+PwtmMcBjiR1/LMeSwFJHfH8N2QQAoUXrTp66hVFApGn+DyvmwhBTGH0fPTgjMGHm7A7+OZUQ0PVKvn77BfGAg+ltvy0H0pBSl+zPLaizsIGGS56+OZUQ4OUKXi8LaHMwU2jdXzz38qBSl9y/Lai0YIDVmw6+6cUw8LTqPf87acPQU0itbyynspBCt7y+/aijsIGWO56+OaUA0OUKXi8LWHMwU2jdXzz38qBSl9y/Lai0YIDVmw6+6cUw8LTqPf87acPQU0itbyynspBCt7y+/aijsI');
  audio.volume = 0.3;
  void audio.play().catch(() => undefined);
};

export const useTradeStreamRuntime = ({
  isAuthenticated,
  subscribe,
  isSessionActive,
  getAcceptedChannelLogin,
  getLiveTradingLogin,
  incrementPositionsStreamVersion,
  hasServerClosedTicket,
  markServerClosedTickets,
  markTradeWsMessage,
  reconcileOptimisticClosedPositions,
  refreshOrdersAndHistory,
  reloadMarketSymbols,
}: UseTradeStreamRuntimeOptions): void => {
  const historyRefreshTimerRef = useRef<number | null>(null);
  const openRefreshTimerRef = useRef<number | null>(null);
  const catalogueRefreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isAuthenticated) return undefined;

    let configurationChanged = false;
    let historyPurgeScheduled = false;
    let lastCatalogueRevision = '';
    const scheduleCatalogueReload = (message: unknown): void => {
      if (!isSessionActive() || isTradeSubscriptionControlFrame(message)) return;
      const data = asRecord(message);
      const payloadData = asRecord(data?.data);
      const rawChannel = typeof data?.channel === 'string' && data.channel.trim()
        ? normalizeTradeChannelName(data.channel)
        : '';
      const eventType = String(payloadData?.type ?? data?.type ?? '').trim().toLowerCase();
      const isCatalogueChannel = rawChannel === 'catalogue' || rawChannel.startsWith('catalogue.');
      if (rawChannel && !isCatalogueChannel && eventType !== 'instrument_catalogue_changed') {
        return;
      }
      if (!rawChannel && eventType && eventType !== 'instrument_catalogue_changed') {
        return;
      }
      const rawRevision = payloadData?.revision ?? data?.revision;
      const revision = typeof rawRevision === 'string' || typeof rawRevision === 'number'
        ? String(rawRevision).trim()
        : '';
      if (revision && revision === lastCatalogueRevision) {
        return;
      }
      if (revision) {
        lastCatalogueRevision = revision;
      }
      if (catalogueRefreshTimerRef.current !== null) {
        window.clearTimeout(catalogueRefreshTimerRef.current);
      }
      catalogueRefreshTimerRef.current = window.setTimeout(() => {
        catalogueRefreshTimerRef.current = null;
        if (!isSessionActive()) return;
        void reloadMarketSymbols();
      }, 200);
    };
    const changedEntities = new Set<string>();
    const invalidator = createStateInvalidator((login) => {
      if (!isSessionActive() || getLiveTradingLogin() !== login) return;
      const entities = [...changedEntities];
      changedEntities.clear();
      const purgeScheduled = historyPurgeScheduled;
      historyPurgeScheduled = false;
      const targetedRefreshOnly = entities.length > 0 && entities.every(
        (item) => item === 'history' || item === 'orders' || item === 'pending_orders',
      );
      if (!targetedRefreshOnly) {
        window.dispatchEvent(new Event('rtx:trade-stream-recovered'));
      }
      if (entities.includes('positions') || entities.includes('*')) {
        requestPositionSnapshotRevalidation();
      }
      window.dispatchEvent(new CustomEvent('rtx:state-changed', {
        detail: {
          entities,
          login,
          ...(purgeScheduled ? { historyPurgeScheduled: true } : {}),
        },
      }));
      if (configurationChanged) {
        configurationChanged = false;
        void reloadMarketSymbols();
      }
    });

    const historyPurgeCoalescer = createHistoryPurgeCoalescer({
      refresh: (login) => {
        invalidateTerminalHistory();
        return refreshOrdersAndHistory(login, { full: true });
      },
      isCurrent: (login) => isSessionActive() && getLiveTradingLogin() === login,
    });

    // Stream-driven History refetches: leading + trailing + close fallback, see tradeHistoryFreshness.
    const historyCoalescer = createStreamHistoryCoalescer({
      refresh: (login) => refreshOrdersAndHistory(login),
      isCurrent: (login) => isSessionActive() && getLiveTradingLogin() === login,
    });
    // Frames that cannot change closed history (position opens, pending-order lifecycle) refresh
    // orders and account metrics only, through their own coalescer so they never replace a
    // pending closed-history refetch.
    const openCoalescer = createStreamHistoryCoalescer({
      refresh: (login) => refreshOrdersAndHistory(login, { skipHistory: true }),
      isCurrent: (login) => isSessionActive() && getLiveTradingLogin() === login,
    });
    const pendingLifecycleDeduper = createPendingLifecycleDeduper(256, {
      persistKey: 'rtx5_seen_pending_lifecycle_v1',
    });
    const streamMountedAtMs = Date.now();

    // High-frequency position delta coalescing: single trades and closes apply synchronously
    // with 0ms latency, while bursts (>1 frame per 100ms or during bulk order execution) batch
    // into a single reconcile + store commit to avoid O(N*M) main-thread freezes at 10k+ rows.
    const STREAM_POSITION_BURST_WINDOW_MS = 100;
    let lastStreamPositionCommitAt = 0;
    let pendingPositionBatchLogin: number | null = null;
    let pendingPositionBatchTimer: number | null = null;
    const pendingPositionRecords = new Map<number, UnknownRecord>();
    const pendingTouchedTickets = new Set<number>();
    let pendingNeedsRevalidation = false;
    let pendingQuietRevalidation = false;

    const flushPendingPositionDeltas = () => {
      if (pendingPositionBatchTimer !== null) {
        window.clearTimeout(pendingPositionBatchTimer);
        pendingPositionBatchTimer = null;
      }
      if (pendingPositionRecords.size === 0) {
        pendingPositionBatchLogin = null;
        return;
      }
      const targetLogin = pendingPositionBatchLogin;
      const queuedRecords = Array.from(pendingPositionRecords.values());
      const queuedTouched = Array.from(pendingTouchedTickets);
      const needsRevalidation = pendingNeedsRevalidation;
      const quietRevalidation = pendingQuietRevalidation;
      pendingPositionRecords.clear();
      pendingTouchedTickets.clear();
      pendingPositionBatchLogin = null;
      pendingNeedsRevalidation = false;
      pendingQuietRevalidation = false;

      if (!targetLogin || !isSessionActive() || getLiveTradingLogin() !== targetLogin) return;

      lastStreamPositionCommitAt = Date.now();
      const result = reconcilePositionStreamBatch(useAppStore.getState().positions, {
        mode: 'delta',
        positions: queuedRecords,
      });
      markPositionsClosed(result.closedTickets);
      const normalized = reconcileOptimisticClosedPositions(result.positions as Position[]);
      if (!isSessionActive() || getLiveTradingLogin() !== targetLogin) return;
      useAppStore.getState().setPositions(normalized, {
        closedTickets: result.closedTickets,
        touchedTickets: queuedTouched,
      });
      if (needsRevalidation || result.needsRevalidation) {
        requestPositionSnapshotRevalidation();
      } else if (quietRevalidation) {
        requestPositionSnapshotRevalidation({ quietWindowMs: 2_500 });
      }
      if (result.closedTickets.length > 0) {
        const openTickets = new Set((useAppStore.getState().positions as Position[]).map((pos) => pos.id));
        const confirmedClosed = result.closedTickets.filter((closedTicket) => (
          !hasServerClosedTicket(closedTicket) && !openTickets.has(closedTicket)
        ));
        if (confirmedClosed.length > 0) {
          markServerClosedTickets(confirmedClosed);
          dispatchTradeOverlayCloseState(confirmedClosed, 'confirmed');
          scheduleStreamHistoryRefresh(targetLogin, 'close');
        }
      }
    };

    const queuePositionDeltaRecords = (
      targetLogin: number,
      records: UnknownRecord[],
      touched: number[],
      options: { needsRevalidation?: boolean; quietRevalidation?: boolean } = {},
    ) => {
      if (pendingPositionBatchLogin !== null && pendingPositionBatchLogin !== targetLogin) {
        flushPendingPositionDeltas();
      }
      pendingPositionBatchLogin = targetLogin;
      for (let i = 0; i < records.length; i += 1) {
        const rec = records[i];
        const recTicket = getPositionStreamTicket(rec);
        if (recTicket !== null) {
          const prev = pendingPositionRecords.get(recTicket);
          pendingPositionRecords.set(recTicket, prev ? { ...prev, ...rec } : rec);
        }
      }
      for (let i = 0; i < touched.length; i += 1) {
        pendingTouchedTickets.add(touched[i]);
      }
      if (options.needsRevalidation) pendingNeedsRevalidation = true;
      if (options.quietRevalidation) pendingQuietRevalidation = true;
      if (pendingPositionBatchTimer === null) {
        pendingPositionBatchTimer = window.setTimeout(flushPendingPositionDeltas, STREAM_POSITION_BURST_WINDOW_MS);
      }
    };

    const scheduleStreamHistoryRefresh = (targetLogin: number, kind: 'close' | 'order', opensOnly = false): void => {
      if (opensOnly) {
        if (isBinaryTcpOrderEnabled() && getActiveBinaryTcpOrderCount() > 0) {
          if (openRefreshTimerRef.current !== null) window.clearTimeout(openRefreshTimerRef.current);
          const runOpen = () => {
            if (getActiveBinaryTcpOrderCount() > 0) {
              openRefreshTimerRef.current = window.setTimeout(runOpen, 600);
              return;
            }
            openRefreshTimerRef.current = null;
            if (!isSessionActive() || getLiveTradingLogin() !== targetLogin) return;
            void refreshOrdersAndHistory(targetLogin, { skipHistory: true }).catch((error) => console.error('[WS ORDERS REFRESH ERROR]', error));
          };
          openRefreshTimerRef.current = window.setTimeout(runOpen, 1200);
          return;
        }
        if (openRefreshTimerRef.current !== null) {
          window.clearTimeout(openRefreshTimerRef.current);
          openRefreshTimerRef.current = null;
        }
        openCoalescer.onFrame(targetLogin, kind);
        return;
      }
      if (isBinaryTcpOrderEnabled() && getActiveBinaryTcpOrderCount() > 0) {
        if (historyRefreshTimerRef.current !== null) {
          window.clearTimeout(historyRefreshTimerRef.current);
        }
        const run = () => {
          if (getActiveBinaryTcpOrderCount() > 0) {
            historyRefreshTimerRef.current = window.setTimeout(run, 600);
            return;
          }
          historyRefreshTimerRef.current = null;
          if (!isSessionActive() || getLiveTradingLogin() !== targetLogin) return;
          void refreshOrdersAndHistory(targetLogin).catch((error) => console.error('[WS HISTORY REFRESH ERROR]', error));
        };
        historyRefreshTimerRef.current = window.setTimeout(run, 1200);
        return;
      }
      if (historyRefreshTimerRef.current !== null) {
        window.clearTimeout(historyRefreshTimerRef.current);
        historyRefreshTimerRef.current = null;
      }
      historyCoalescer.onFrame(targetLogin, kind);
    };

    const unsubscribeCatalogue = subscribe('catalogue', scheduleCatalogueReload);
    const unsubscribe = subscribe('*', (message: unknown) => {
      try {
        const data = (asRecord(message) ?? {}) as WebSocketMessage;
        const normalizedChannel = typeof data.channel === 'string' && data.channel.trim()
          ? normalizeTradeChannelName(data.channel)
          : '';
        const cataloguePayload = asRecord(data.data);
        const catalogueEventType = String(cataloguePayload?.type ?? data.type ?? '').trim().toLowerCase();
        if (
          normalizedChannel === 'catalogue'
          || normalizedChannel.startsWith('catalogue.')
          || catalogueEventType === 'instrument_catalogue_changed'
        ) {
          scheduleCatalogueReload(data);
          return;
        }
        const isTickLikeUpdate = data.type === 'update' && (
          Number.isFinite(Number(data?.bid))
          || Number.isFinite(Number(data?.ask))
          || Number.isFinite(Number(data?.price))
          || Number.isFinite(Number(data?.last))
          || Number.isFinite(Number(data?.lastPrice))
        );
        const isLiveQuote = normalizedChannel.startsWith('quotes.');

        const isStateChannel = Boolean(
          normalizedChannel.startsWith('state.')
          || (!normalizedChannel && data.type === 'state_changed'),
        );
        if (isStateChannel) {
          const payloadData = asRecord(data.data);
          const entityData = asRecord(payloadData?.data) ?? payloadData;
          let login: number | null = normalizedChannel.startsWith('state.')
            ? getAcceptedChannelLogin(normalizedChannel)
            : null;
          if (!login) {
            const candidateLogin = Number(
              data.account_login ?? data.login
              ?? payloadData?.account_login ?? payloadData?.login
              ?? entityData?.account_login ?? entityData?.login,
            );
            if (Number.isSafeInteger(candidateLogin) && candidateLogin > 0) {
              login = getAcceptedChannelLogin(`state.${candidateLogin}`);
            }
          }
          if (!login) return;
          const rawEntity = entityData?.entity ?? payloadData?.entity ?? data.entity;
          const entity = typeof rawEntity === 'string' && rawEntity.trim()
            ? rawEntity.trim().toLowerCase()
            : '*';
          changedEntities.add(entity);
          if (['groups', 'group_symbol_settings', 'instruments', 'brokers'].includes(entity)) {
            configurationChanged = true;
          }
          if (entity === 'history' && isSessionActive() && getLiveTradingLogin() === login) {
            invalidateTerminalHistory();
            historyPurgeCoalescer.trigger(login);
            historyPurgeScheduled = true;
          }
          if ((entity === 'orders' || entity === 'pending_orders') && isSessionActive() && getLiveTradingLogin() === login) {
            scheduleStreamHistoryRefresh(login, 'order', true);
          }
          invalidator.invalidate(login);
          return;
        }

        if (
          normalizedChannel.startsWith('account.')
          || normalizedChannel.startsWith('metrics.')
          || (
            normalizedChannel.startsWith('positions.')
            && ((data.data as { type?: unknown } | undefined)?.type === 'metrics_update' || (data.data as { type?: unknown } | undefined)?.type === 'account_metrics')
          )
        ) {
          const acceptedLogin = getAcceptedChannelLogin(normalizedChannel);
          if (!acceptedLogin) return;
          if (
            isBackendAccountForLogin(data, acceptedLogin, getCommittedBrokerAccountSessionScope().brokerId)
            && extractBackendAccountRecord(data)
          ) {
            markTradeWsMessage();
            const accountData = extractAccountMetrics(data);
            const previousAccount = useAppStore.getState().account as Account | null | undefined;
            const next = normalizeAccountSummary(accountData, previousAccount, {
              partial: !accountData.publication_token,
              login: acceptedLogin,
              scope: getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope()),
            });
            if (!isSessionActive() || getLiveTradingLogin() !== acceptedLogin) return;
            useAppStore.getState().setAccount(next);
          }
          if (normalizedChannel.startsWith('metrics.') || !decodePositionStreamMessage(data)) {
            return;
          }
        }

        if (normalizedChannel.startsWith('positions.') || normalizedChannel.startsWith('account.')) {
          const acceptedLogin = getAcceptedChannelLogin(normalizedChannel);
          if (!acceptedLogin) return;
          const bulkClose = readPositionBulkCloseEvent(data);
          if (bulkClose) {
            if (bulkClose.account_login !== undefined && String(bulkClose.account_login) !== String(acceptedLogin)) return;
            const brokerId = getCommittedBrokerAccountSessionScope().brokerId;
            if (isOtherBrokerId(bulkClose.broker_id, brokerId)) return;
            if (!isSessionActive() || getLiveTradingLogin() !== acceptedLogin) return;

            markTradeWsMessage();
            incrementPositionsStreamVersion();
            try {
              flushPendingPositionDeltas();
              if (bulkClose.closed_tickets.length === 0) {
                requestPositionSnapshotRevalidation();
                invalidator.invalidate(acceptedLogin);
                scheduleStreamHistoryRefresh(acceptedLogin, 'close');
                return;
              }
              const currentPositions = useAppStore.getState().positions as Position[];
              const { positions: nextPositions, closedTickets } = reconcilePositionBulkClose(currentPositions, bulkClose);
              const allClosedTickets = closedTickets.length > 0 ? closedTickets : bulkClose.closed_tickets;
              markPositionsStreamFrameIfStructural([], allClosedTickets);
              if (allClosedTickets.length > 0) {
                markPositionsClosed(allClosedTickets);
                markServerClosedTickets(allClosedTickets);
                dispatchTradeOverlayCloseState(allClosedTickets, 'confirmed');
              }
              useAppStore.getState().setPositions(nextPositions, {
                closedTickets: allClosedTickets,
                removedTickets: allClosedTickets,
              });
              if (allClosedTickets.length > 0) {
                scheduleStreamHistoryRefresh(acceptedLogin, 'close');
              }
            } catch (error) {
              console.error('[WS POSITIONS BULK CLOSE ERROR]', error);
            }
            return;
          }
          const decoded = decodePositionStreamMessage(data);
          if (!decoded) return;
          if (decoded.rows.some((row) => row.account_login !== undefined && String(row.account_login) !== String(acceptedLogin))) return;
          const brokerId = getCommittedBrokerAccountSessionScope().brokerId;
          if (decoded.rows.some((row) => isOtherBrokerId(row.broker_id, brokerId))) return;
          if (!isSessionActive() || getLiveTradingLogin() !== acceptedLogin) return;

          markTradeWsMessage();
          markPositionsStreamFrameIfStructural(decoded.rows, decoded.closedTickets);
          incrementPositionsStreamVersion();
          try {
            markPositionsClosed(decoded.closedTickets);
            const batch = readPositionStreamBatch(data);
            const eventName = getPositionEventName(data);
            const ticket = getPositionEventTicket(data);
            if (!isSessionActive() || getLiveTradingLogin() !== acceptedLogin) return;

            const touchedTickets = decoded.rows
              .filter((row) => row.update_kind !== 'pnl')
              .map((row) => getPositionStreamTicket(row))
              .filter((value): value is number => value !== null);
            let batchClosedTickets: number[] = [];
            const nowMs = Date.now();
            const isBurstingPositionStream = pendingPositionRecords.size > 0
              || (nowMs - lastStreamPositionCommitAt < STREAM_POSITION_BURST_WINDOW_MS && useAppStore.getState().positions.length >= 25);
            if ((POSITION_CLOSED_EVENTS.has(eventName) || POSITION_CLOSED_EVENTS.has(decoded.event)) && ticket) {
              flushPendingPositionDeltas();
              const isDeletedPosition = decoded.deleted === true || isDeletedPositionStreamMessage(data);
              const { position } = readPositionStreamEvent(data);
              const closeResult = reconcilePositionStreamBatch(useAppStore.getState().positions, {
                mode: 'delta',
                positions: [{ ...position, ticket, id: ticket, closed: true }],
              });
              if (!closeResult.closedTickets.includes(ticket)) return;
              markServerClosedTickets(closeResult.closedTickets);
              dispatchTradeOverlayCloseState(
                closeResult.closedTickets,
                'confirmed',
                isDeletedPosition ? { deleted: true } : undefined,
              );
              useAppStore.getState().setPositions(
                useAppStore.getState().positions.filter((position) => position.id !== ticket),
                { closedTickets: closeResult.closedTickets },
              );
              requestPositionSnapshotRevalidation();
              if (isDeletedPosition) {
                invalidateTerminalHistory();
                historyPurgeCoalescer.trigger(acceptedLogin);
              } else {
                scheduleStreamHistoryRefresh(acceptedLogin, 'close');
              }
              return;
            } else if (batch) {
              const hasClosedInBatch = (batch.closedTickets?.length ?? 0) > 0 || decoded.closedTickets.length > 0;
              if (isBurstingPositionStream && !hasClosedInBatch && batch.positions.length > 0) {
                queuePositionDeltaRecords(acceptedLogin, batch.positions, touchedTickets);
                return;
              }
              flushPendingPositionDeltas();
              lastStreamPositionCommitAt = nowMs;
              const result = reconcilePositionStreamBatch(useAppStore.getState().positions, batch);
              batchClosedTickets = result.closedTickets;
              markPositionsClosed(result.closedTickets);
              const normalized = reconcileOptimisticClosedPositions(result.positions as Position[]);
              if (!isSessionActive() || getLiveTradingLogin() !== acceptedLogin) return;
              // A stream snapshot merges rows and never removes the tickets it omits
              // (no complete-account marker exists; removal needs a close record or a REST read).
              useAppStore.getState().setPositions(normalized, { closedTickets: result.closedTickets, touchedTickets });
              if (result.needsRevalidation) requestPositionSnapshotRevalidation();
            } else {
              const { position } = readPositionStreamEvent(data);
              if (!position) return;
              const isReductionEvent = eventName === 'position_partial_close' || eventName === 'position_reduced';
              if (isBurstingPositionStream && !isReductionEvent && decoded.closedTickets.length === 0) {
                queuePositionDeltaRecords(acceptedLogin, [position], touchedTickets, {
                  quietRevalidation: eventName === 'position_opened' || eventName === 'position_increased',
                });
                return;
              }
              flushPendingPositionDeltas();
              lastStreamPositionCommitAt = nowMs;
              const currentPositions = useAppStore.getState().positions;
              const eventTicket = Number(position.ticket ?? position.position_ticket ?? position.id ?? ticket ?? 0);
              const prevVolume = eventTicket > 0
                ? Number(currentPositions.find((item) => Number(item.id) === eventTicket)?.volume ?? 0)
                : 0;
              const result = reconcilePositionStreamBatch(currentPositions, {
                mode: 'delta',
                positions: [position],
              });
              batchClosedTickets = result.closedTickets;
              markPositionsClosed(result.closedTickets);
              useAppStore.getState().setPositions(
                reconcileOptimisticClosedPositions(result.positions as Position[]),
                { closedTickets: result.closedTickets, touchedTickets },
              );
              const nextVolume = eventTicket > 0
                ? Number(result.positions.find((item) => Number(item.id) === eventTicket)?.volume ?? 0)
                : 0;
              const volumeReduced = prevVolume > 0 && nextVolume > 0 && nextVolume < prevVolume - 1e-8;
              if (result.needsRevalidation || isReductionEvent || volumeReduced) {
                requestPositionSnapshotRevalidation();
              } else if (eventName === 'position_opened' || eventName === 'position_increased') {
                // Coalesce REST snapshot verification until after opens settle so rapid
                // bursts do not flood /positions and /metrics on every single fill.
                requestPositionSnapshotRevalidation({ quietWindowMs: 2_500 });
              }
              if (isReductionEvent || volumeReduced) {
                scheduleStreamHistoryRefresh(acceptedLogin, 'close');
              }
            }

            const candidateClosedTickets = (decoded.closedTickets.length > 0 || batchClosedTickets.length > 0)
              ? Array.from(new Set([...decoded.closedTickets, ...batchClosedTickets]))
              : [];
            const confirmedClosedTickets = candidateClosedTickets.length > 0
              ? (() => {
                const openTickets = new Set((useAppStore.getState().positions as Position[]).map((position) => position.id));
                return candidateClosedTickets.filter((closedTicket) => (
                  !hasServerClosedTicket(closedTicket) && !openTickets.has(closedTicket)
                ));
              })()
              : [];
            if (confirmedClosedTickets.length) {
              const isDeletedPosition = decoded.deleted === true || isDeletedPositionStreamMessage(data);
              markServerClosedTickets(confirmedClosedTickets);
              dispatchTradeOverlayCloseState(
                confirmedClosedTickets,
                'confirmed',
                isDeletedPosition ? { deleted: true } : undefined,
              );
              if (isDeletedPosition) {
                invalidateTerminalHistory();
                historyPurgeCoalescer.trigger(acceptedLogin);
              } else {
                scheduleStreamHistoryRefresh(acceptedLogin, 'close');
              }
            }
          } catch (error) {
            console.error('[WS POSITIONS ERROR]', error);
          }
          return;
        }

        if (normalizedChannel.startsWith('orders.') || normalizedChannel.startsWith('deals.')) {
          const login = getAcceptedChannelLogin(normalizedChannel);
          if (!login || isTradeSubscriptionControlFrame(data)) return;
          markTradeWsMessage();
          // History is skipped only for frames positively known not to change it.
          let frameMayChangeHistory = !normalizedChannel.startsWith('deals.') && !isKnownPendingLifecycleFrame(data);
          if (normalizedChannel.startsWith('orders.')) {
            if (isDeletedPendingOrderFrame(data)) {
              const deletedTicket = readPendingOrderTicket(data);
              if (deletedTicket !== null) {
                const currentOrders = useAppStore.getState().orders;
                const nextOrders = currentOrders.filter(
                  (ord) => Number((ord as unknown as UnknownRecord)?.ticket ?? ord.id) !== deletedTicket
                    && Number(ord.id) !== deletedTicket,
                );
                if (nextOrders.length !== currentOrders.length) {
                  useAppStore.getState().setOrders(nextOrders);
                }
              }
              invalidateTerminalHistory();
              historyPurgeCoalescer.trigger(login);
              return;
            }
            const currentOrders = (useAppStore.getState().orders ?? []) as unknown as ReadonlyArray<Record<string, unknown>>;
            const notice = parsePendingOrderLifecycleFrame(normalizedChannel, data.data ?? data, currentOrders);
            if (notice) {
              const wasKnownPendingOrder = currentOrders.some(
                (ord) => String(ord.ticket ?? ord.id ?? '') === notice.ticket,
              );
              const payloadRecord = asRecord(data.data) ?? asRecord(data);
              const nestedRecord = asRecord(payloadRecord?.data) ?? asRecord(payloadRecord?.order) ?? payloadRecord;
              const rawTs = Number(
                nestedRecord?.filled_at
                ?? nestedRecord?.triggered_at
                ?? nestedRecord?.updated_at
                ?? nestedRecord?.timestamp
                ?? payloadRecord?.timestamp
                ?? data.timestamp
                ?? 0,
              );
              const eventTimeMs = Number.isFinite(rawTs) && rawTs > 0
                ? (rawTs > 1_000_000_000_000 ? rawTs : rawTs * 1_000)
                : 0;
              const isStaleHistoricalReplay =
                (eventTimeMs > 0 && eventTimeMs < streamMountedAtMs - 5_000)
                || (!wasKnownPendingOrder && Date.now() - streamMountedAtMs < 6_000);
              if (isStaleHistoricalReplay) {
                pendingLifecycleDeduper.markSeen(notice.dedupeKey);
              }
            }
            // A pending order that fills can reduce or close a netting position: keep history then.
            if (notice && (notice.status === 'filled' || notice.status === 'triggered')) frameMayChangeHistory = true;
            else if (notice && PENDING_LIFECYCLE_NO_HISTORY_STATUSES.has(notice.status)) frameMayChangeHistory = false;
            if (notice && pendingLifecycleDeduper.shouldEmit(notice.dedupeKey)) {
              const specDigits = readRegisteredSymbolPriceSpec(notice.symbol)?.digits;
              const priceLabel = notice.price > 0 ? formatPrice(notice.price, specDigits ?? undefined) : '';
              const volumeLabel = notice.volume > 0
                ? (Number.isInteger(Math.round(notice.volume * 10000) / 100)
                    ? notice.volume.toFixed(2)
                    : String(Number(notice.volume.toFixed(4))))
                : undefined;
              const displaySymbol = notice.symbol && notice.symbol !== 'UNKNOWN' ? notice.symbol : undefined;
              if (notice.status === 'filled' || notice.status === 'triggered') {
                const msg = `${notice.orderType} #${notice.ticket} filled: ${notice.side} ${notice.volume} ${notice.symbol}${priceLabel ? ` @ ${priceLabel}` : ''}`;
                publishOrderFeedback(msg, 'success', {
                  title: 'Pending Order Filled',
                  description: msg,
                  meta: `#${notice.ticket}`,
                  metaIcon: 'check-circle',
                  placement: 'chart-bottom-left',
                  execution: {
                    side: notice.side,
                    orderType: notice.orderType,
                    symbol: displaySymbol,
                    volume: volumeLabel,
                    price: priceLabel || undefined,
                    ticket: notice.ticket,
                  },
                });
                useNotificationStore.getState().addNotification({
                  type: 'trading',
                  severity: 'info',
                  title: 'Pending Order Filled',
                  message: msg,
                });
                playAlertSound();
              } else if (notice.status === 'limit_activated') {
                const msg = `Stop-Limit #${notice.ticket} triggered: Limit order active${priceLabel ? ` @ ${priceLabel}` : ''}`;
                publishOrderFeedback(msg, 'success', {
                  title: 'Stop-Limit Triggered',
                  description: msg,
                  meta: `#${notice.ticket}`,
                  metaIcon: 'clock',
                  placement: 'chart-bottom-left',
                  execution: {
                    side: notice.side,
                    orderType: notice.orderType || 'STOP LIMIT',
                    symbol: displaySymbol,
                    volume: volumeLabel,
                    price: priceLabel || undefined,
                    ticket: notice.ticket,
                    detail: 'Limit active',
                  },
                });
                useNotificationStore.getState().addNotification({
                  type: 'trading',
                  severity: 'info',
                  title: 'Stop-Limit Triggered',
                  message: msg,
                });
              } else if (notice.status === 'expired') {
                const msg = `Pending order #${notice.ticket} (${notice.symbol}) expired`;
                publishOrderFeedback(msg, 'error', {
                  title: 'Pending Order Expired',
                  description: msg,
                  meta: `#${notice.ticket}`,
                  metaIcon: 'clock',
                  placement: 'chart-bottom-left',
                  execution: {
                    side: notice.side,
                    orderType: notice.orderType,
                    symbol: displaySymbol,
                    volume: volumeLabel,
                    price: priceLabel || undefined,
                    ticket: notice.ticket,
                    detail: 'Expired',
                  },
                });
                useNotificationStore.getState().addNotification({
                  type: 'trading',
                  severity: 'warning',
                  title: 'Pending Order Expired',
                  message: msg,
                });
              } else if (notice.status === 'rejected') {
                const msg = `Pending order #${notice.ticket} rejected at trigger${notice.reason ? `: ${notice.reason}` : ''}`;
                publishOrderFeedback(msg, 'error', {
                  title: 'Pending Fill Rejected',
                  description: msg,
                  meta: `#${notice.ticket}`,
                  metaIcon: 'alert-triangle',
                  hint: notice.reason,
                  placement: 'chart-bottom-left',
                  execution: {
                    side: notice.side,
                    orderType: notice.orderType,
                    symbol: displaySymbol,
                    volume: volumeLabel,
                    price: priceLabel || undefined,
                    ticket: notice.ticket,
                  },
                });
                useNotificationStore.getState().addNotification({
                  type: 'trading',
                  severity: 'error',
                  title: 'Pending Fill Rejected',
                  message: msg,
                });
              }
            }
          }
          if (normalizedChannel.startsWith('deals.') && isHistoryPurgeDealFrame(data)) {
            invalidateTerminalHistory();
            historyPurgeCoalescer.trigger(login);
            return;
          }
          if (normalizedChannel.startsWith('deals.') && !isEntryInDealFrame(data)) frameMayChangeHistory = true;
          scheduleStreamHistoryRefresh(login, 'order', !frameMayChangeHistory);
          return;
        }

        if (data.type === 'tick' || isTickLikeUpdate || isLiveQuote || normalizedChannel.startsWith('ticks.') || normalizedChannel === 'prices') {
          const alreadyEnqueuedBySocketService = isEnhancedStoreHandledTickFrame(data);
          const tickPayload: unknown = (isLiveQuote || normalizedChannel.startsWith('ticks.') || normalizedChannel === 'prices') && data.data
            ? data.data
            : data;
          const payloadContexts = alreadyEnqueuedBySocketService ? [] : parseTickPayloadContexts(tickPayload);
          if (!alreadyEnqueuedBySocketService && payloadContexts.length === 0) return;
          const currentStore = useAppStore.getState().ticks;

          payloadContexts.forEach(({ payload: parsedTickData, envelopes }) => {
            const tickData = parsedTickData;
            const channelSymbol = normalizedChannel.startsWith('ticks.') ? normalizedChannel.slice('ticks.'.length).trim() : '';
            const envelopeSymbol = envelopes.find((candidate) => (
              typeof candidate.symbol === 'string' && candidate.symbol.trim()
            ))?.symbol;
            const rawSymbol = channelSymbol
              || (typeof tickData.symbol === 'string' ? tickData.symbol.trim() : '')
              || (typeof envelopeSymbol === 'string' ? envelopeSymbol.trim() : '');
            if (!rawSymbol) return;
            const exactSymbol = rawSymbol.toUpperCase();
            const envelopeLayers = [...envelopes];
            if (data !== parsedTickData && !envelopeLayers.some((candidate) => candidate === data)) {
              envelopeLayers.push(data);
            }
            const normalizedTick = normalizeRealtimeTick(
              { ...tickData, symbol: exactSymbol },
              currentStore[exactSymbol],
              envelopeLayers[0],
              envelopeLayers.slice(1),
            );
            if (normalizedTick) enqueueLiveTick(normalizedTick.symbol, normalizedTick);
            else if (WS_DEBUG) console.log(`[DEBUG WS] normalizeRealtimeTick returned null for ${exactSymbol}`, tickData);
          });

          const alertState = useAlertStore.getState();
          if (!alertState.alerts.some((alert) => alert.enabled && alert.status === 'active')) return;
          const priceMap: Record<string, { bid: number; ask: number; last?: number }> = {};
          Object.entries(useAppStore.getState().ticks).forEach(([symbol, tick]) => {
            if (!Number.isFinite(tick?.bid) || !Number.isFinite(tick?.ask)) return;
            priceMap[symbol] = { bid: tick.bid, ask: tick.ask, last: tick.last };
          });
          alertState.checkAlerts(priceMap).forEach((alert) => {
            const message = alert.message || `${alert.symbol} ${alert.condition.replace('_', ' ')} ${formatPrice(alert.price, readRegisteredSymbolPriceSpec(alert.symbol).digits)}`;
            useNotificationStore.getState().addNotification({
              type: 'trading',
              severity: 'warning',
              title: 'Price Alert Triggered',
              message,
            });
            if (alert.notifyMethod === 'sound' || alert.notifyMethod === 'both') playAlertSound();
          });
          return;
        }

        const candle = asRecord(data.candle);
        if (data.type === 'update' && candle && typeof data.symbol === 'string') {
          const rawTime = Number(candle?.time ?? candle?.Time ?? data?.time ?? data?.timestamp);
          const normalizedTime = Number.isFinite(rawTime) && rawTime > 0
            ? (rawTime > 1_000_000_000_000 ? Math.floor(rawTime / 1000) : rawTime)
            : Math.floor(Date.now() / 1000);
          useMarketDataStore.getState().updateCandle({
            symbol: data.symbol,
            timeframe: String(data?.timeframe || 'M1'),
            open: toNumber(candle?.open ?? candle?.Open, 0),
            high: toNumber(candle?.high ?? candle?.High, 0),
            low: toNumber(candle?.low ?? candle?.Low, 0),
            close: toNumber(candle?.close ?? candle?.Close, 0),
            volume: toNumber(candle?.volume ?? candle?.Volume, 0),
            time: normalizedTime,
            source: 'server',
            sourceTimestamp: toNumber(
              candle?.sourceTimestamp ?? candle?.source_timestamp ?? candle?.updated_at
                ?? data?.sourceTimestamp ?? data?.source_timestamp ?? data?.event_timestamp ?? data?.server_timestamp,
              Number.NaN,
            ),
          });
          return;
        }

        if (data.type === 'candle_update') {
          const candleUpdate = data as unknown as Omit<CandleUpdate, 'source' | 'sourceTimestamp'>;
          useMarketDataStore.getState().updateCandle({
            ...candleUpdate,
            source: 'server',
            sourceTimestamp: toNumber(
              data?.sourceTimestamp ?? data?.source_timestamp ?? data?.event_timestamp ?? data?.server_timestamp,
              Number.NaN,
            ),
          });
        }
      } catch (error) {
        console.error('[WS] Parse error:', error);
      }
    });

    return () => {
      if (pendingPositionBatchTimer !== null) {
        window.clearTimeout(pendingPositionBatchTimer);
        pendingPositionBatchTimer = null;
      }
      pendingPositionRecords.clear();
      pendingTouchedTickets.clear();
      invalidator.dispose();
      unsubscribeCatalogue();
      unsubscribe();
      historyCoalescer.dispose();
      historyPurgeCoalescer.dispose();
      openCoalescer.dispose();
      if (openRefreshTimerRef.current !== null) {
        window.clearTimeout(openRefreshTimerRef.current);
        openRefreshTimerRef.current = null;
      }
      if (historyRefreshTimerRef.current !== null) {
        window.clearTimeout(historyRefreshTimerRef.current);
        historyRefreshTimerRef.current = null;
      }
      if (catalogueRefreshTimerRef.current !== null) {
        window.clearTimeout(catalogueRefreshTimerRef.current);
        catalogueRefreshTimerRef.current = null;
      }
    };
  }, [
    getAcceptedChannelLogin,
    getLiveTradingLogin,
    hasServerClosedTicket,
    incrementPositionsStreamVersion,
    isAuthenticated,
    isSessionActive,
    markServerClosedTickets,
    markTradeWsMessage,
    reconcileOptimisticClosedPositions,
    refreshOrdersAndHistory,
    reloadMarketSymbols,
    subscribe,
  ]);
};
