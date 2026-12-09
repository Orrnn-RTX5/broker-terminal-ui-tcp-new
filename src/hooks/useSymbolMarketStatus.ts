import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { marketV2Api } from '../api/trade';
import {
  createUnavailableMarketStatus,
  normalizeMarketStatus,
  type NormalizedMarketStatus,
} from '../utils/marketStatus';
import { recordBrokerServerTime } from '../services/brokerServerClock';
import { getCommittedBrokerAccountSessionScope, getCommittedBrokerAccountSessionScopeKey, onCommittedBrokerAccountSessionScopeChange } from '../services/brokerSession';
import { useBrokerAccountSessionScope } from './useBrokerAccountSessionScope';
import { useLiveSymbolTradingStatus } from './useLiveSymbolTradingStatus';

export interface SymbolMarketStatusState extends NormalizedMarketStatus {
  loading: boolean;
  error: string | null;
  refreshedAt: number | null;
  sessionScope?: string;
}

interface UseSymbolMarketStatusOptions {
  enabled?: boolean;
  pollMs?: number;
}

interface FetchSymbolMarketStatusOptions {
  force?: boolean;
}

const CACHE_TTL_MS = 15_000;
const DEFAULT_POLL_MS = 60_000;
const MIN_VISIBLE_POLL_MS = 1_000;
const TRANSIENT_ERROR_RETRY_DELAY_MS = 1_200;
const MAX_TRANSIENT_ERROR_RETRIES = 2;

const statusCache = new Map<string, { status: NormalizedMarketStatus; refreshedAt: number }>();
const inflightRequests = new Map<string, Promise<NormalizedMarketStatus>>();
let scopeGeneration = 0;
onCommittedBrokerAccountSessionScopeChange(() => {
  scopeGeneration += 1;
  statusCache.clear();
  inflightRequests.clear();
});

const normalizeSymbolKey = (symbol: unknown): string => String(symbol ?? '').trim().toUpperCase();
const currentScope = () => getCommittedBrokerAccountSessionScopeKey(getCommittedBrokerAccountSessionScope());
const cacheKey = (symbol: string, scope = currentScope()) => `${scope}:${normalizeSymbolKey(symbol)}`;

const toState = (
  status: NormalizedMarketStatus,
  overrides: Partial<Pick<SymbolMarketStatusState, 'loading' | 'error' | 'refreshedAt'>> = {},
): SymbolMarketStatusState => ({
  ...status,
  loading: overrides.loading ?? false,
  error: overrides.error ?? null,
  refreshedAt: overrides.refreshedAt ?? null,
  sessionScope: currentScope(),
});

export const getCachedSymbolMarketStatus = (symbol: string): SymbolMarketStatusState | null => {
  const key = normalizeSymbolKey(symbol);
  if (!key) return null;
  const cached = statusCache.get(cacheKey(key));
  if (cached && Date.now() - cached.refreshedAt >= CACHE_TTL_MS) return null;
  return cached ? toState(cached.status, { refreshedAt: cached.refreshedAt }) : null;
};

export const fetchSymbolMarketStatus = async (
  symbol: string,
  options: FetchSymbolMarketStatusOptions = {},
): Promise<NormalizedMarketStatus> => {
  const key = normalizeSymbolKey(symbol);
  if (!key) return createUnavailableMarketStatus(symbol);

  const scope = currentScope();
  const generation = scopeGeneration;
  const requestKey = cacheKey(key, scope);
  const cached = statusCache.get(requestKey);
  if (!options.force && cached && Date.now() - cached.refreshedAt < CACHE_TTL_MS) {
    return cached.status;
  }

  const existingRequest = inflightRequests.get(requestKey);
  if (existingRequest) return existingRequest;

  const requestStartedAt = Date.now();
  const request = marketV2Api.getSymbolStatus(key)
    .then(payload => {
      if (generation !== scopeGeneration || currentScope() !== scope) return createUnavailableMarketStatus(key);
      recordBrokerServerTime((payload as { server_time?: unknown } | null)?.server_time, requestStartedAt);
      const normalized = normalizeMarketStatus(payload, { symbol: key });
      statusCache.set(requestKey, { status: normalized, refreshedAt: Date.now() });
      return normalized;
    })
    .finally(() => {
      if (inflightRequests.get(requestKey) === request) inflightRequests.delete(requestKey);
    });

  inflightRequests.set(requestKey, request);
  return request;
};

export const useSymbolMarketStatus = (
  symbol: string,
  options: UseSymbolMarketStatusOptions = {},
): SymbolMarketStatusState => {
  const enabled = options.enabled ?? true;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const visiblePollMs = pollMs > 0 ? Math.max(MIN_VISIBLE_POLL_MS, pollMs) : 0;
  const normalizedSymbol = useMemo(() => normalizeSymbolKey(symbol), [symbol]);
  const sessionScope = useBrokerAccountSessionScope();
  const feedTradable = useLiveSymbolTradingStatus(normalizedSymbol, sessionScope);
  const requestSeqRef = useRef(0);
  const [state, setState] = useState<SymbolMarketStatusState>(() => (
    getCachedSymbolMarketStatus(normalizedSymbol)
    ?? toState(createUnavailableMarketStatus(normalizedSymbol), {
      loading: Boolean(enabled && normalizedSymbol),
    })
  ));

  const refresh = useCallback(async (force = false): Promise<{ status: NormalizedMarketStatus; failed: boolean }> => {
    const requestId = requestSeqRef.current + 1;
    requestSeqRef.current = requestId;

    if (!enabled || !normalizedSymbol) {
      const unavailable = createUnavailableMarketStatus(normalizedSymbol);
      setState(toState(unavailable));
      return { status: unavailable, failed: false };
    }

    const cached = !force ? getCachedSymbolMarketStatus(normalizedSymbol) : null;
    if (cached) {
      setState(cached);
      return { status: cached, failed: false };
    }

    setState(prev => (
      normalizeSymbolKey(prev.symbol) === normalizedSymbol
        ? {
          ...prev,
          loading: true,
          error: null,
        }
        : toState(createUnavailableMarketStatus(normalizedSymbol), { loading: true })
    ));

    try {
      const nextStatus = await fetchSymbolMarketStatus(normalizedSymbol, { force });
      const refreshedAt = Date.now();
      if (requestSeqRef.current === requestId && currentScope() === sessionScope) {
        setState(toState(nextStatus, { refreshedAt }));
      }
      return { status: nextStatus, failed: false };
    } catch (error) {
      const unavailable = createUnavailableMarketStatus(normalizedSymbol);
      if (requestSeqRef.current === requestId && currentScope() === sessionScope) {
        setState(toState(unavailable, {
          error: error instanceof Error ? error.message : 'Failed to load market status',
          refreshedAt: Date.now(),
        }));
      }
      return { status: unavailable, failed: true };
    }
  }, [enabled, normalizedSymbol, sessionScope]);

  useEffect(() => {
    if (!enabled || !normalizedSymbol) {
      // Preserve the last authoritative state while a mounted chart tab is
      // hidden, but invalidate any in-flight result owned by that tab.
      requestSeqRef.current += 1;
      return undefined;
    }

    let disposed = false;
    let intervalId: number | null = null;
    let retryTimerId: number | null = null;
    let retryCount = 0;
    let isVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';

    const stopRetry = () => {
      if (retryTimerId === null) return;
      window.clearTimeout(retryTimerId);
      retryTimerId = null;
    };

    const runRefresh = (force: boolean) => {
      stopRetry();
      void refresh(force).then((result) => {
        if (disposed || !isVisible) return;
        if (!result.failed) {
          retryCount = 0;
          return;
        }
        if (visiblePollMs <= 0 || retryCount >= MAX_TRANSIENT_ERROR_RETRIES) return;
        retryCount += 1;
        retryTimerId = window.setTimeout(() => {
          retryTimerId = null;
          if (!disposed && isVisible && document.visibilityState !== 'hidden') {
            runRefresh(true);
          }
        }, TRANSIENT_ERROR_RETRY_DELAY_MS);
      });
    };

    const stopPolling = () => {
      if (intervalId === null) return;
      window.clearInterval(intervalId);
      intervalId = null;
    };

    const startPolling = () => {
      if (disposed || !isVisible || visiblePollMs <= 0 || intervalId !== null) return;
      intervalId = window.setInterval(() => {
        if (!disposed && isVisible && document.visibilityState !== 'hidden') {
          runRefresh(true);
        }
      }, visiblePollMs);
    };

    // Refresh on activation without synchronously cascading a state update from
    // the effect body. Cleanup invalidates both the queued and in-flight work.
    if (isVisible) {
      void Promise.resolve().then(() => {
        if (!disposed && isVisible) runRefresh(false);
      });
    }
    startPolling();

    const handleVisibilityChange = () => {
      const nextVisible = document.visibilityState !== 'hidden';
      if (nextVisible === isVisible) return;

      isVisible = nextVisible;
      if (!isVisible) {
        stopRetry();
        stopPolling();
        return;
      }

      // One recovery snapshot per hidden -> visible transition.
      retryCount = 0;
      runRefresh(true);
      startPolling();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      disposed = true;
      requestSeqRef.current += 1;
      stopRetry();
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, normalizedSymbol, refresh, visiblePollMs]);

  const selectedState = normalizeSymbolKey(state.symbol) !== normalizedSymbol || state.sessionScope !== sessionScope
    ? getCachedSymbolMarketStatus(normalizedSymbol)
      ?? toState(createUnavailableMarketStatus(normalizedSymbol), {
        loading: Boolean(enabled && normalizedSymbol),
      })
    : state;
  // A fresh explicit hub permission resolves missing schedules; a price alone
  // never grants permission and a known closed/pre/after session still wins.
  return selectedState.status === 'unknown' && feedTradable === true
    ? { ...selectedState, status: 'open', isOpen: true, isTradeBlocked: false, label: 'Market Open' }
    : selectedState;
};
