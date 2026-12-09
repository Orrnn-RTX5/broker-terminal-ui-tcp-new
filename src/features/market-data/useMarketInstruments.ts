import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ApiError } from '../../api/client';
import { marketV2Api } from '../../api/trade';
import { loadSharedAuthenticatedInstruments } from '../../services/authenticatedInstruments';
import {
  getCurrentDailyChangePriceModeScopeKey,
  registerDailyChangePriceModes,
} from '../../services/dailyChangePriceModeRegistry';
import { loadPublicMarketCatalog } from '../../services/publicMarketCatalog';
import * as brokerSession from '../../services/brokerSession';
import {
  clearAccountSpreadMarkups,
  setAccountSpreadMarkups,
} from '../../services/accountSpreadMarkup';
import { useAppStore } from '../../store/useAppStore';
import {
  mergeAccountCatalogWithPublic,
  type AccountCatalogStatus,
} from '../../utils/accountSymbolUniverse';
import {
  captureApiSession,
  getApiSessionDescriptor,
  getCapturedRequestOptions,
  getStoredBrokerId,
  useBrokerSessionRevision,
  type CapturedApiSession,
} from './marketDataSession';
import {
  buildAccountSpreadMarkupMap,
  extractInstrumentRows,
  normalizeInstrument,
  normalizeSymbol,
  snapshotBrokerSpecification,
  uniqueSymbols,
  upsertInstrumentTickSnapshots,
} from './marketDataNormalization';
import type {
  MarketInstrument,
  MarketInstrumentsSnapshot,
} from './marketDataTypes';
import { setRemoteWatchlistCatalog } from './useRemoteWatchlistSync';

interface ScopedValue<T> {
  scope: string | null;
  marketScope?: string | null;
  value: T;
}

const isSameMarketOriginScope = (
  previous: string | null | undefined,
  next: string | null | undefined,
): boolean => {
  if (!previous || !next) return false;
  if (previous === next) return true;
  const prevSep = previous.lastIndexOf('|');
  const nextSep = next.lastIndexOf('|');
  if (prevSep < 0 || nextSep < 0) return false;
  const prevOrigin = previous.slice(0, prevSep);
  const nextOrigin = next.slice(0, nextSep);
  const prevBroker = previous.slice(prevSep + 1);
  const nextBroker = next.slice(nextSep + 1);
  if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) return false;
  if (prevBroker && nextBroker && prevBroker !== nextBroker) return false;
  return Boolean((prevOrigin && prevOrigin === nextOrigin) || (prevBroker && prevBroker === nextBroker));
};

const EMPTY_MARKET_INSTRUMENTS: MarketInstrument[] = [];
const ACCOUNT_CATALOG_RETRY_DELAYS_MS = [600, 1500, 3000] as const;

const isSameCapturedSession = (
  previous: CapturedApiSession | null,
  next: CapturedApiSession | null,
): boolean => {
  if (previous === next) return true;
  if (!previous || !next) return false;
  return previous.runtimeKey === next.runtimeKey
    && previous.storageScopeKey === next.storageScopeKey
    && previous.v2BaseUrl === next.v2BaseUrl
    && previous.apiRootBaseUrl === next.apiRootBaseUrl
    && previous.accountId === next.accountId
    && previous.brokerId === next.brokerId
    && previous.authToken === next.authToken
    && previous.requestContext?.refreshToken === next.requestContext?.refreshToken;
};

const isTerminalAuthorizationError = (error: unknown): boolean => (
  error instanceof ApiError && (error.status === 401 || error.status === 403)
);

export function useMarketInstruments(enabled = true): MarketInstrumentsSnapshot {
  // Every published list/status is tagged with the catalog scope and broker
  // market origin that produced it, so same-broker login/logout keeps Market
  // Watch continuous while switching brokers clears immediately.
  const [symbolsState, setSymbolsState] = useState<ScopedValue<MarketInstrument[]>>(
    { scope: null, marketScope: null, value: EMPTY_MARKET_INSTRUMENTS },
  );
  const [authorizedInstruments, setAuthorizedInstruments] = useState<MarketInstrument[]>([]);
  const [authorizedSymbols, setAuthorizedSymbols] = useState<string[]>([]);
  const [disabledSymbols, setDisabledSymbols] = useState<string[]>([]);
  const [authorizationSettled, setAuthorizationSettled] = useState(false);
  const [completedCatalogScope, setCompletedCatalogScope] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const [accountCatalogState, setAccountCatalogState] = useState<ScopedValue<AccountCatalogStatus>>(
    { scope: null, value: 'none' },
  );
  const accountId = useAppStore((state) => state.accountId);
  const storeAuthToken = useAppStore((state) => state.authToken);
  const storeRefreshToken = useAppStore((state) => state.refreshToken);
  const sessionRevision = useBrokerSessionRevision();
  const requestGenerationRef = useRef(0);
  const requestAbortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);
  const lastRequestSessionRef = useRef<CapturedApiSession | null>(null);
  const reloadLatestRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const sessionDescriptor = useMemo(
    () => {
      void sessionRevision;
      return isAuthenticated && accountId
        ? getApiSessionDescriptor(accountId)
        : null;
    },
    [accountId, isAuthenticated, sessionRevision],
  );
  const requestSession = useMemo(
    () => {
      const next = sessionDescriptor
        ? captureApiSession(sessionDescriptor, storeAuthToken, storeRefreshToken)
        : null;
      // eslint-disable-next-line react-hooks/refs -- stabilizes identical captured sessions so duplicate sessionRevision bumps do not abort an in-flight /api/v2/instruments load
      if (isSameCapturedSession(lastRequestSessionRef.current, next)) {
        return lastRequestSessionRef.current;
      }
      // eslint-disable-next-line react-hooks/refs
      lastRequestSessionRef.current = next;
      return next;
    },
    [sessionDescriptor, storeAuthToken, storeRefreshToken],
  );
  const publicApiRootBaseUrl = useMemo(
    () => {
      void sessionRevision;
      return getApiSessionDescriptor(accountId || 'public').apiRootBaseUrl;
    },
    [accountId, sessionRevision],
  );
  // Quote display survives a refresh or same-broker auth transition. Never
  // reuse another broker's catalog, and keep trade authorization strictly gated.
  const storedBrokerId = getStoredBrokerId();
  const marketOriginKey = publicApiRootBaseUrl || getApiSessionDescriptor(accountId || 'public').v2BaseUrl;
  const committedBrokerId = typeof brokerSession.getCommittedBrokerAccountSessionScope === 'function'
    ? brokerSession.getCommittedBrokerAccountSessionScope().brokerId
    : '';
  const marketOriginBrokerId = (storedBrokerId || committedBrokerId || '').trim().toLowerCase();
  const marketOriginScope = (marketOriginKey || marketOriginBrokerId)
    ? `${marketOriginKey}|${marketOriginBrokerId}`
    : '';
  const catalogScope = `${publicApiRootBaseUrl}|${storedBrokerId}|${isAuthenticated ? accountId || 'authenticated' : 'public'}`;
  const retainedCatalogRef = useRef<{
    scope: string;
    marketScope: string;
    symbols: MarketInstrument[];
    source: 'public' | 'account';
  } | null>(null);

  const reload = useCallback(async () => {
    if (!enabled) return;
    const dailyChangePriceModeScopeKey = getCurrentDailyChangePriceModeScopeKey();
    const setSymbols = (value: MarketInstrument[]) => (
      setSymbolsState({ scope: catalogScope, marketScope: marketOriginScope, value })
    );
    const setAccountCatalogStatus = (value: AccountCatalogStatus) => (
      setAccountCatalogState({ scope: catalogScope, value })
    );
    const requestGeneration = ++requestGenerationRef.current;
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;

    const controller = new AbortController();
    requestAbortRef.current = controller;
    const retained = retainedCatalogRef.current?.scope === catalogScope
      ? retainedCatalogRef.current
      : null;
    const retainedSameMarket = !retained
      && isSameMarketOriginScope(retainedCatalogRef.current?.marketScope, marketOriginScope)
      && (retainedCatalogRef.current?.symbols.length ?? 0) > 0
      ? retainedCatalogRef.current
      : null;
    const retainedCatalog = retained?.symbols ?? [];
    if (retainedCatalog.length === 0 && !retainedSameMarket) {
      retainedCatalogRef.current = null;
      setSymbols([]);
    }
    const loadsAccountCatalog = isAuthenticated && Boolean(requestSession);
    setLoading(retainedCatalog.length === 0 && !retainedSameMarket);
    setError(null);
    // A logged-in account's symbol universe is its own catalogue. Until it is
    // known the universe stays empty (or the same account's retained catalogue)
    // so the public broker list is never flashed to the account.
    setAccountCatalogStatus(
      !isAuthenticated
        ? 'none'
        : retained?.source === 'public' ? 'failed' : 'loading',
    );
    // Never retain trade authorization from the previous request/session while
    // the current authenticated catalog is still being verified.
    setAuthorizedSymbols([]);
    setDisabledSymbols([]);
    setAuthorizedInstruments([]);
    setAuthorizationSettled(false);
    setCompletedCatalogScope(null);

    const isCurrentRequest = () => requestGeneration === requestGenerationRef.current
      && !controller.signal.aborted;
    // The public catalogue carries prices/specifications. For a logged-in
    // account it only enriches the account rows; its failure must not block
    // the account catalogue.
    let publicCatalog: MarketInstrument[] = [];
    let publicCatalogError: unknown = null;
    // Assigned by the concurrent requests below (a plain `null` initializer
    // would make TypeScript narrow it to null after the await).
    let authenticatedCatalog = null as MarketInstrument[] | null;
    let accountCatalogError: unknown = null;

    const publishPublicCatalog = (catalog: MarketInstrument[]) => {
      registerDailyChangePriceModes(catalog, dailyChangePriceModeScopeKey);
      retainedCatalogRef.current = { scope: catalogScope, marketScope: marketOriginScope, symbols: catalog, source: 'public' };
      setSymbols(catalog);
      upsertInstrumentTickSnapshots(catalog);
      setLoading(false);
    };
    const publishAccountUniverse = (authorizedCatalog: MarketInstrument[], session: CapturedApiSession) => {
      // The backend already filters this list by the account's group and
      // returns it in the group's order: it is the account symbol universe.
      const accountUniverse = mergeAccountCatalogWithPublic(authorizedCatalog, publicCatalog);
      // Publish the group's spread markup before seeding quotes so the seed
      // and every later tick are widened; a changed markup (new catalogue
      // revision) re-widens the already cached quotes.
      setAccountSpreadMarkups(
        session.accountId,
        buildAccountSpreadMarkupMap(authorizedCatalog, accountUniverse),
      );
      registerDailyChangePriceModes(accountUniverse, dailyChangePriceModeScopeKey);
      retainedCatalogRef.current = { scope: catalogScope, marketScope: marketOriginScope, symbols: accountUniverse, source: 'account' };
      setSymbols(accountUniverse);
      upsertInstrumentTickSnapshots(accountUniverse);
      setLoading(false);
    };

    // Neither catalog depends on the other. Start both together so a slow or
    // unavailable public endpoint cannot delay the broker's authorized list.
    const publicRequest = (async () => {
      try {
        const response = await loadPublicMarketCatalog(publicApiRootBaseUrl, controller.signal);
        if (!isCurrentRequest()) return;

        const catalog = extractInstrumentRows(response)
          .map(normalizeInstrument)
          .filter(Boolean) as MarketInstrument[];
        if (catalog.length === 0) {
          throw new ApiError(0, 'No symbols returned by the configured public market API');
        }
        publicCatalog = catalog;

        if (!loadsAccountCatalog) {
          // Guests (and an authenticated state without a usable session) never
          // carry an account's spread markup.
          clearAccountSpreadMarkups();
          publishPublicCatalog(catalog);
          if (!isAuthenticated) {
            setCompletedCatalogScope(catalogScope);
          } else {
            // Authenticated without a usable session: read-only public fallback,
            // trading stays disabled (no authorized symbols).
            setAccountCatalogStatus('failed');
          }
        } else if (authenticatedCatalog && requestSession) {
          // The account universe arrived first: enrich it with the public
          // prices/specifications without widening it to the public list.
          publishAccountUniverse(authenticatedCatalog, requestSession);
        }
      } catch (err) {
        if (!isCurrentRequest()) return;
        publicCatalogError = err;
      } finally {
        if (isCurrentRequest() && !loadsAccountCatalog) {
          setAuthorizationSettled(true);
        }
      }
    })();

    const authorizationRequest = (async () => {
      if (!loadsAccountCatalog || !requestSession) return;
      const session = requestSession;
      try {
        const authorizedResponse = await loadSharedAuthenticatedInstruments(
          getCapturedRequestOptions(session, session.v2BaseUrl, controller.signal),
          session,
        );
        if (!isCurrentRequest()) return;
        const authorizedCatalog = extractInstrumentRows(authorizedResponse)
          .map(normalizeInstrument)
          .filter(Boolean) as MarketInstrument[];
        authenticatedCatalog = authorizedCatalog;
        publishAccountUniverse(authorizedCatalog, session);
        // FIX: Retain authenticated broker specifications, not only their names,
        // so order controls can enforce each exact symbol's volume grid.
        setAuthorizedInstruments(authorizedCatalog);
        const disabled = authorizedCatalog
          .filter((instrument) => instrument.tradingEnabled === false)
          .map((instrument) => instrument.symbol);
        const tradable = authorizedCatalog
          .filter((instrument) => instrument.tradingEnabled !== false)
          .map((instrument) => instrument.symbol);
        setRemoteWatchlistCatalog(
          session.runtimeKey,
          authorizedCatalog.map((instrument) => instrument.symbol),
        );
        setAuthorizedSymbols(uniqueSymbols(tradable));
        setDisabledSymbols(uniqueSymbols(disabled));
        setAccountCatalogStatus('loaded');
        retryAttemptRef.current = 0;
      } catch (err) {
        if (!isCurrentRequest()) return;
        accountCatalogError = err;
        // Trading actions stay disabled until the authenticated catalog can
        // prove that a symbol is authorized.
        setAuthorizedSymbols([]);
        setDisabledSymbols([]);
        setAuthorizedInstruments([]);
      } finally {
        if (isCurrentRequest()) {
          setAuthorizationSettled(true);
        }
      }
    })();

    try {
      await Promise.all([publicRequest, authorizationRequest]);
      if (!isCurrentRequest()) return;
      if (loadsAccountCatalog) {
        if (authenticatedCatalog) {
          // Preserve saved pane selections until both sources settle before
          // allowing reconciliation against the account universe.
          setCompletedCatalogScope(catalogScope);
        } else {
          if (retained?.source === 'account') {
            // Keep this account's last known universe; never widen it to the
            // public list. Trading stays disabled until authorization succeeds.
            setSymbols(retained.symbols);
            setAccountCatalogStatus('loaded');
          } else if (publicCatalog.length > 0) {
            // Fallback: read-only public catalogue. Trading actions stay disabled
            // until the authenticated catalog can prove that a symbol is authorized.
            publishPublicCatalog(publicCatalog);
            setAccountCatalogStatus('failed');
          } else {
            const err = publicCatalogError ?? accountCatalogError;
            setSymbols(retainedCatalog);
            setAccountCatalogStatus('failed');
            setError(err instanceof Error ? err.message : 'Failed to load symbols');
          }
          // Transient failures during login (e.g. brief abort/network race)
          // must recover automatically so trading controls do not stay locked.
          if (
            !isTerminalAuthorizationError(accountCatalogError)
            && retryAttemptRef.current < ACCOUNT_CATALOG_RETRY_DELAYS_MS.length
            && typeof window !== 'undefined'
          ) {
            const delayMs = ACCOUNT_CATALOG_RETRY_DELAYS_MS[retryAttemptRef.current];
            retryAttemptRef.current += 1;
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null;
              if (requestGeneration !== requestGenerationRef.current) return;
              void reloadLatestRef.current();
            }, delayMs);
          }
        }
      } else if (publicCatalogError) {
        setSymbols(retainedCatalog);
        if (isAuthenticated) {
          setAccountCatalogStatus(retained?.source === 'account' ? 'loaded' : 'failed');
        }
        setError(publicCatalogError instanceof Error ? publicCatalogError.message : 'Failed to load symbols');
      }
    } finally {
      if (isCurrentRequest()) {
        requestAbortRef.current = null;
        setLoading(false);
      }
    }
  }, [catalogScope, enabled, isAuthenticated, marketOriginScope, publicApiRootBaseUrl, requestSession]);

  const loadSymbolSpecification = useCallback(async (
    symbol: string,
    signal?: AbortSignal,
  ): Promise<Readonly<Record<string, unknown>> | null> => {
    const normalized = normalizeSymbol(symbol);
    if (!enabled || !normalized || !requestSession) return null;
    const instrument = await marketV2Api.getInstrumentSpecification(
      normalized,
      requestSession.accountId,
      getCapturedRequestOptions(requestSession, requestSession.v2BaseUrl, signal),
    );
    return snapshotBrokerSpecification(instrument);
  }, [enabled, requestSession]);

  useEffect(() => {
    reloadLatestRef.current = reload;
  }, [reload]);

  useEffect(() => {
    retryAttemptRef.current = 0;
    if (!enabled) return;
    void reload();
    return () => {
      requestGenerationRef.current += 1;
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      requestAbortRef.current?.abort();
      requestAbortRef.current = null;
    };
  }, [enabled, reload]);

  // Derive synchronously: keep same-broker symbols displayed during login/logout
  // while the new scope's catalog settles in the background, and clear
  // immediately whenever switching to a different broker origin.
  const effectiveAccountCatalogStatus: AccountCatalogStatus = !isAuthenticated
    ? 'none'
    : accountCatalogState.scope === catalogScope && accountCatalogState.value !== 'none'
      ? accountCatalogState.value
      : 'loading';

  const accountCatalogStatusRef = useRef<AccountCatalogStatus>(effectiveAccountCatalogStatus);
  // eslint-disable-next-line react-hooks/refs -- keeps latest status for recovery event handlers without re-binding listeners
  accountCatalogStatusRef.current = effectiveAccountCatalogStatus;

  useEffect(() => {
    if (!enabled || !isAuthenticated || typeof window === 'undefined') return undefined;
    const handleRecovery = () => {
      if (accountCatalogStatusRef.current !== 'failed') return;
      retryAttemptRef.current = 0;
      void reloadLatestRef.current();
    };
    window.addEventListener('online', handleRecovery);
    window.addEventListener('rtx:trade-stream-recovered', handleRecovery);
    return () => {
      window.removeEventListener('online', handleRecovery);
      window.removeEventListener('rtx:trade-stream-recovered', handleRecovery);
    };
  }, [enabled, isAuthenticated]);
  const sameMarketSymbolsRetained = symbolsState.scope !== catalogScope
    && isSameMarketOriginScope(symbolsState.marketScope, marketOriginScope)
    && symbolsState.value.length > 0;
  const visibleSymbols = symbolsState.scope === catalogScope || sameMarketSymbolsRetained
    ? symbolsState.value
    : EMPTY_MARKET_INSTRUMENTS;

  return useMemo(() => ({
    symbols: visibleSymbols,
    authorizedInstruments: enabled ? authorizedInstruments : [],
    authorizedSymbols: enabled ? authorizedSymbols : [],
    disabledSymbols: enabled ? disabledSymbols : [],
    authorizationSettled: enabled && authorizationSettled,
    chartCatalogCurrent: enabled && completedCatalogScope === catalogScope && authorizationSettled,
    accountCatalogStatus: effectiveAccountCatalogStatus,
    loading: !enabled || loading || (effectiveAccountCatalogStatus === 'loading' && visibleSymbols.length === 0),
    error,
    reload,
    loadSymbolSpecification,
  }), [visibleSymbols, enabled, authorizedInstruments, authorizedSymbols, disabledSymbols,
    authorizationSettled, completedCatalogScope, catalogScope, effectiveAccountCatalogStatus,
    loading, error, reload, loadSymbolSpecification]);
}
