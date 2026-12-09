import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { api } from '../../services/api';
import { brokerApi } from '../../api/brokerApi';
import { hasRecoverablePasswordRoute, isSessionChangedError, isTerminalTokenRefreshError } from '../../api/client';
import { chartDataService } from '../../services/chartDataService';
import { abortActiveSessionRequests, commitBrokerAccountSessionScope, getAccessToken, getRefreshToken, getCommittedBrokerAccountSessionScope, invalidateBrokerSessionHotCache } from '../../services/brokerSession';
import { ensureConfiguredWebSession } from '../../startup/configuredWebSession';
import { seedValidatedSessionAccountSummary } from '../../services/tradeStartupSnapshot';
import { updateDynamicUrls } from '../../config/api';
import { useAppStore } from '../../store/useAppStore';
import type { AuthenticatedSessionHandoff } from '../../startup/authenticatedSessionHandoff';
import {
  getStoredAuthToken,
  getStoredTokenExpiryMs,
  hasTokenExpiryElapsed,
  parseStoredTokenExpiryMs,
} from './authSessionStorage';
import { PROACTIVE_REFRESH_RETRY_MS, startProactiveTokenRefresh } from './proactiveTokenRefresh';
import { parsePositiveLogin, readStoredActiveAccountLogin } from './sessionIdentity';

interface UseAppSessionLifecycleOptions {
  freshSessionHandoff: AuthenticatedSessionHandoff | null;
  isAuthenticated: boolean;
  setIsAuthenticated: Dispatch<SetStateAction<boolean>>;
  setIsAutoAuthenticating: Dispatch<SetStateAction<boolean>>;
  accountId: string;
  setAccountId: Dispatch<SetStateAction<string>>;
  accountIdRef: MutableRefObject<string>;
  isAuthenticatedRef: MutableRefObject<boolean>;
  lastObservedAuthTokenRef: MutableRefObject<string | null>;
  sessionRestoreStartedRef: MutableRefObject<boolean>;
  authSessionGenerationRef: MutableRefObject<number>;
  clearLocalAccountState: () => void;
  onSessionEnded?: () => void;
}

interface AppSessionLifecycle {
  handleLoginSuccess: (nextAccountId: string) => void;
}

const COLD_START_RESTORE_MAX_RETRIES = 5;

const getErrorMessage = (error: unknown): string => (
  error instanceof Error ? error.message : String(error)
);

const normalizeSessionAccountId = (value: string | null | undefined): string => {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return '';
  return String(parsePositiveLogin(trimmed) ?? trimmed);
};

const readCrossTabStoredAccountLogin = (): string | null => {
  const ssoLogin = readStoredActiveAccountLogin();
  if (ssoLogin) return ssoLogin;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem('account_login') || window.sessionStorage.getItem('account_login');
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    const parsed = parsePositiveLogin(trimmed);
    return parsed ? String(parsed) : trimmed;
  } catch {
    return null;
  }
};

export const useAppSessionLifecycle = ({
  freshSessionHandoff,
  isAuthenticated,
  setIsAuthenticated,
  setIsAutoAuthenticating,
  accountId,
  setAccountId,
  accountIdRef,
  isAuthenticatedRef,
  lastObservedAuthTokenRef,
  sessionRestoreStartedRef,
  authSessionGenerationRef,
  clearLocalAccountState,
  onSessionEnded,
}: UseAppSessionLifecycleOptions): AppSessionLifecycle => {
  const [, setAutoAuthError] = useState<string | null>(null);
  const [tokenSessionVersion, setTokenSessionVersion] = useState(0);
  const recoveryRefreshInFlightRef = useRef<Promise<void> | null>(null);
  const lastTransientRecoveryFailureAtRef = useRef(0);
  const isPerformingLogoutRef = useRef(false);
  const isUnmountedRef = useRef(false);
  const coldStartRetryTimerRef = useRef<number | null>(null);
  const storeTokenExpiresAt = useAppStore((state) => state.tokenExpiresAt);
  const storeAccountId = useAppStore((state) => state.accountId);
  const storeIsAuthenticated = useAppStore((state) => state.isAuthenticated);

  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      if (coldStartRetryTimerRef.current !== null) {
        window.clearTimeout(coldStartRetryTimerRef.current);
        coldStartRetryTimerRef.current = null;
      }
    };
  }, []);

  // eslint-disable-next-line react-hooks/refs -- mirrors latest auth/account props into caller-owned refs synchronously before child effects or async callbacks read them
  accountIdRef.current = accountId;
  // eslint-disable-next-line react-hooks/refs -- mirrors latest auth/account props into caller-owned refs synchronously before child effects or async callbacks read them
  isAuthenticatedRef.current = isAuthenticated;

  const syncStoreTokensFromStorage = useCallback(() => {
    const latestToken = getStoredAuthToken();
    const latestRefreshToken = getRefreshToken();
    const latestExpiresAt = getStoredTokenExpiryMs();
    const store = useAppStore.getState();
    if (!latestToken || !store.isAuthenticated) return;

    const storedAccountLogin = normalizeSessionAccountId(readCrossTabStoredAccountLogin());
    const currentAccountId = normalizeSessionAccountId(store.accountId);
    if (storedAccountLogin && currentAccountId && storedAccountLogin !== currentAccountId) {
      return;
    }

    const updates: Partial<{ authToken: string; refreshToken: string | null; tokenExpiresAt: number | null }> = {};
    if (store.authToken !== latestToken) updates.authToken = latestToken;
    if (latestRefreshToken && store.refreshToken !== latestRefreshToken) {
      updates.refreshToken = latestRefreshToken;
    }
    if (latestExpiresAt !== null) {
      if (store.tokenExpiresAt !== latestExpiresAt) updates.tokenExpiresAt = latestExpiresAt;
    } else if (store.authToken !== latestToken && store.tokenExpiresAt !== null) {
      updates.tokenExpiresAt = null;
    }
    if (Object.keys(updates).length > 0) {
      useAppStore.setState(updates);
    }
  }, []);

  const performSessionExpiredLogout = useCallback((reason = 'session_expired') => {
    if (isPerformingLogoutRef.current) return;
    isPerformingLogoutRef.current = true;
    try {
      console.warn(`[App] Logging out session: ${reason}`);
      authSessionGenerationRef.current += 1;
      isAuthenticatedRef.current = false;
      accountIdRef.current = '';
      lastObservedAuthTokenRef.current = null;
      recoveryRefreshInFlightRef.current = null;
      lastTransientRecoveryFailureAtRef.current = 0;
      if (coldStartRetryTimerRef.current !== null) {
        window.clearTimeout(coldStartRetryTimerRef.current);
        coldStartRetryTimerRef.current = null;
      }
      // Abort active authenticated REST calls & sockets before clearing storage tokens.
      abortActiveSessionRequests(reason);
      clearLocalAccountState();
      setIsAuthenticated(false);
      setIsAutoAuthenticating(false);
      setAccountId('');
      // Logout clears tokens only; the remembered login and saved accounts are kept for every reason.
      useAppStore.getState().logout();
      onSessionEnded?.();
    } finally {
      isPerformingLogoutRef.current = false;
    }
  }, [
    accountIdRef,
    authSessionGenerationRef,
    clearLocalAccountState,
    isAuthenticatedRef,
    lastObservedAuthTokenRef,
    onSessionEnded,
    setAccountId,
    setIsAuthenticated,
    setIsAutoAuthenticating,
  ]);

  const validateStoredAuthSession = useCallback((reason = 'auth_token_missing'): boolean => {
    const token = getStoredAuthToken();
    if (token) {
      lastObservedAuthTokenRef.current = token;
      const expiryMs = parseStoredTokenExpiryMs(useAppStore.getState().tokenExpiresAt) || getStoredTokenExpiryMs();
      if (hasTokenExpiryElapsed(expiryMs)) {
        const refreshToken = getRefreshToken();
        if (!refreshToken) {
          performSessionExpiredLogout('token_expired');
          return false;
        }
        const now = Date.now();
        if (!recoveryRefreshInFlightRef.current && now - lastTransientRecoveryFailureAtRef.current >= PROACTIVE_REFRESH_RETRY_MS) {
          const sessionGeneration = authSessionGenerationRef.current;
          const pending = brokerApi.checkAndProactiveRefresh()
            .then((refreshed) => {
              if (authSessionGenerationRef.current !== sessionGeneration) return;
              if (!refreshed) {
                performSessionExpiredLogout('token_expired');
                return;
              }
              lastTransientRecoveryFailureAtRef.current = 0;
              syncStoreTokensFromStorage();
            })
            .catch((error: unknown) => {
              if (authSessionGenerationRef.current !== sessionGeneration || isSessionChangedError(error)) return;
              if (isTerminalTokenRefreshError(error) || !getRefreshToken()) {
                performSessionExpiredLogout('token_expired');
                return;
              }
              lastTransientRecoveryFailureAtRef.current = Date.now();
            })
            .finally(() => {
              if (recoveryRefreshInFlightRef.current === pending) {
                recoveryRefreshInFlightRef.current = null;
              }
            });
          recoveryRefreshInFlightRef.current = pending;
        }
        return true;
      }
      return true;
    }

    const storeState = useAppStore.getState();
    const hadActiveSession = Boolean(
      isAuthenticatedRef.current
      || storeState.isAuthenticated
      || lastObservedAuthTokenRef.current
    );
    if (hadActiveSession) {
      performSessionExpiredLogout(reason);
      return false;
    }
    return true;
  }, [authSessionGenerationRef, isAuthenticatedRef, lastObservedAuthTokenRef, performSessionExpiredLogout, syncStoreTokensFromStorage]);

  const handleLoginSuccess = useCallback((nextAccountId: string) => {
    const loginId = parsePositiveLogin(nextAccountId);
    const token = getStoredAuthToken();
    if (!loginId || !token) {
      performSessionExpiredLogout('login_missing_token');
      return;
    }

    lastObservedAuthTokenRef.current = token;
    authSessionGenerationRef.current += 1;
    isAuthenticatedRef.current = true;
    accountIdRef.current = String(loginId);
    setIsAuthenticated(true);
    setAccountId(String(loginId));
    const storeState = useAppStore.getState();
    if (!storeState.isAuthenticated || storeState.accountId !== String(loginId)) {
      const refreshToken = getRefreshToken() || undefined;
      const expiresAt = getStoredTokenExpiryMs() || undefined;
      storeState.setAuthenticated(true, String(loginId), token, refreshToken, expiresAt);
    }
  }, [
    accountIdRef,
    authSessionGenerationRef,
    isAuthenticatedRef,
    lastObservedAuthTokenRef,
    performSessionExpiredLogout,
    setAccountId,
    setIsAuthenticated,
  ]);

  useEffect(() => {
    const handleLogoutEvent = () => performSessionExpiredLogout('manual_logout');
    window.addEventListener('rtx:logout', handleLogoutEvent);
    return () => window.removeEventListener('rtx:logout', handleLogoutEvent);
  }, [performSessionExpiredLogout]);

  useEffect(() => {
    const handleUnauthorizedEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ staleRequest?: boolean; reason?: string }>).detail;
      if (detail?.staleRequest) {
        console.warn('[App] Ignoring stale unauthorized response for an older session token.');
        return;
      }
      console.warn('[App] Session expired or unauthorized request. Performing global logout.');
      performSessionExpiredLogout(detail?.reason || 'unauthorized');
    };
    window.addEventListener('auth:unauthorized', handleUnauthorizedEvent);
    return () => window.removeEventListener('auth:unauthorized', handleUnauthorizedEvent);
  }, [performSessionExpiredLogout]);

  useEffect(() => {
    const handleTokenUpdated = () => {
      syncStoreTokensFromStorage();
      setTokenSessionVersion((value) => value + 1);
      validateStoredAuthSession('auth_token_missing');
    };
    window.addEventListener('auth:token-updated', handleTokenUpdated);
    return () => window.removeEventListener('auth:token-updated', handleTokenUpdated);
  }, [syncStoreTokensFromStorage, validateStoredAuthSession]);

  useEffect(() => {
    const authStorageKeys = new Set(['auth_token', 'refresh_token', 'token_expires_at', 'account_login']);
    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorage && event.storageArea !== sessionStorage) return;
      if (event.key && !authStorageKeys.has(event.key)) return;
      invalidateBrokerSessionHotCache();
      const storeState = useAppStore.getState();
      const currentAccountId = normalizeSessionAccountId(storeState.accountId || accountIdRef.current);
      const storedAccountLogin = normalizeSessionAccountId(readCrossTabStoredAccountLogin());
      if (storedAccountLogin && currentAccountId && storedAccountLogin !== currentAccountId) {
        if (isAuthenticatedRef.current || storeState.isAuthenticated) {
          performSessionExpiredLogout('account_switched_in_another_tab');
        }
        return;
      }
      syncStoreTokensFromStorage();
      setTokenSessionVersion((value) => value + 1);
      validateStoredAuthSession(event.key === 'auth_token' && !event.newValue
        ? 'auth_token_removed'
        : 'auth_storage_changed');
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [accountIdRef, isAuthenticatedRef, performSessionExpiredLogout, syncStoreTokensFromStorage, validateStoredAuthSession]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const intervalId = window.setInterval(() => validateStoredAuthSession('auth_token_removed'), 1000);
    return () => window.clearInterval(intervalId);
  }, [isAuthenticated, tokenSessionVersion, validateStoredAuthSession]);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const expiryMs = parseStoredTokenExpiryMs(storeTokenExpiresAt) || getStoredTokenExpiryMs();
    if (!expiryMs) return undefined;

    let cancelled = false;
    let timerId: number | undefined;
    const sessionGeneration = authSessionGenerationRef.current;

    const handleExpiry = async () => {
      if (cancelled || authSessionGenerationRef.current !== sessionGeneration) return;
      const currentExpiryMs = parseStoredTokenExpiryMs(useAppStore.getState().tokenExpiresAt) || getStoredTokenExpiryMs();
      if (currentExpiryMs && currentExpiryMs > Date.now()) {
        scheduleAt(currentExpiryMs - Date.now());
        return;
      }
      if (!getRefreshToken()) {
        performSessionExpiredLogout('token_expired');
        return;
      }
      try {
        const refreshed = await brokerApi.checkAndProactiveRefresh();
        if (cancelled || authSessionGenerationRef.current !== sessionGeneration) return;
        if (!refreshed) {
          performSessionExpiredLogout('token_expired');
          return;
        }
        syncStoreTokensFromStorage();
      } catch (error) {
        if (cancelled || authSessionGenerationRef.current !== sessionGeneration || isSessionChangedError(error)) return;
        if (isTerminalTokenRefreshError(error) || !getRefreshToken()) {
          performSessionExpiredLogout('token_expired');
          return;
        }
        console.warn('[App] Token expiry refresh failed transiently; scheduling retry:', error);
        timerId = window.setTimeout(() => { void handleExpiry(); }, PROACTIVE_REFRESH_RETRY_MS);
      }
    };

    const scheduleAt = (remainingMs: number) => {
      if (remainingMs <= 0) {
        if (!getRefreshToken()) {
          performSessionExpiredLogout('token_expired');
          return;
        }
        void handleExpiry();
        return;
      }
      timerId = window.setTimeout(
        () => { void handleExpiry(); },
        Math.min(remainingMs, 2_147_483_647),
      );
    };

    scheduleAt(expiryMs - Date.now());
    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [authSessionGenerationRef, isAuthenticated, performSessionExpiredLogout, storeTokenExpiresAt, syncStoreTokensFromStorage, tokenSessionVersion]);

  // Renew the token before it expires (quote streams issue no REST calls that
  // would trigger the reactive 401 refresh). Re-armed for every new token/expiry;
  // cleared on logout, account switch and any token change by effect cleanup.
  useEffect(() => {
    if (!isAuthenticated) return undefined;
    return startProactiveTokenRefresh({
      getExpiryMs: () => parseStoredTokenExpiryMs(useAppStore.getState().tokenExpiresAt) || getStoredTokenExpiryMs(),
      getToken: getStoredAuthToken,
      refresh: () => brokerApi.refreshTokenAhead(),
      shouldRetry: (error) => Boolean(
        getRefreshToken()
        && !isTerminalTokenRefreshError(error)
        && !isSessionChangedError(error)
      ),
    });
  }, [isAuthenticated, storeTokenExpiresAt, tokenSessionVersion]);

  useEffect(() => {
    if (sessionRestoreStartedRef.current) return;
    sessionRestoreStartedRef.current = true;
    if (freshSessionHandoff) {
      setIsAutoAuthenticating(false);
      return;
    }

    const restoreSession = async (retryAttempt = 0) => {
      const sessionGeneration = authSessionGenerationRef.current;
      setIsAutoAuthenticating(true);
      setAutoAuthError(null);
      if (!ensureConfiguredWebSession()) {
        performSessionExpiredLogout('broker_deployment_changed');
        return;
      }
      updateDynamicUrls();

      const token = getAccessToken();
      const refreshToken = getRefreshToken();
      const storedActiveLogin = readStoredActiveAccountLogin();
      const rememberedLogin = localStorage.getItem('rtx_saved_username') || localStorage.getItem('rtx_last_login');
      localStorage.removeItem('rtx_saved_password');

      const storeState = useAppStore.getState();
      const savedAccounts = storeState.savedAccounts || [];
      if (savedAccounts.some((savedAccount) => 'password' in savedAccount)) {
        useAppStore.setState({
          savedAccounts: savedAccounts.map((savedAccount) => {
            const sanitized = { ...savedAccount } as typeof savedAccount & { password?: unknown };
            delete sanitized.password;
            return sanitized;
          }),
        });
      }
      const lastAccountId = storeState.accountId;
      const restoredExpiryMs = storeState.tokenExpiresAt || getStoredTokenExpiryMs();
      const restoreScope = getCommittedBrokerAccountSessionScope();
      const isCurrentRestore = () => {
        const currentState = useAppStore.getState();
        return getCommittedBrokerAccountSessionScope() === restoreScope
          && currentState.isAuthenticated === storeState.isAuthenticated
          && currentState.accountId === lastAccountId;
      };
      const scheduleColdStartRetry = () => {
        if (isUnmountedRef.current || retryAttempt >= COLD_START_RESTORE_MAX_RETRIES) return;
        if (
          authSessionGenerationRef.current !== sessionGeneration
          || !isCurrentRestore()
          || useAppStore.getState().isAuthenticated
          || (!getAccessToken() && !getRefreshToken())
        ) {
          return;
        }
        if (coldStartRetryTimerRef.current !== null) {
          window.clearTimeout(coldStartRetryTimerRef.current);
        }
        coldStartRetryTimerRef.current = window.setTimeout(() => {
          coldStartRetryTimerRef.current = null;
          if (
            isUnmountedRef.current
            || authSessionGenerationRef.current !== sessionGeneration
            || !isCurrentRestore()
            || useAppStore.getState().isAuthenticated
            || (!getAccessToken() && !getRefreshToken())
          ) {
            return;
          }
          void restoreSession(retryAttempt + 1);
        }, PROACTIVE_REFRESH_RETRY_MS);
      };

      if (hasTokenExpiryElapsed(restoredExpiryMs)) {
        if (!refreshToken) {
          if (!hasRecoverablePasswordRoute()) {
            performSessionExpiredLogout('token_expired');
            setIsAutoAuthenticating(false);
            return;
          }
        } else {
          try {
            const refreshed = await brokerApi.checkAndProactiveRefresh();
            if (!isCurrentRestore() || authSessionGenerationRef.current !== sessionGeneration) return;
            if (!refreshed && !hasRecoverablePasswordRoute()) {
              performSessionExpiredLogout('token_expired');
              setIsAutoAuthenticating(false);
              return;
            }
            syncStoreTokensFromStorage();
          } catch (error) {
            if (!isCurrentRestore() || authSessionGenerationRef.current !== sessionGeneration || isSessionChangedError(error)) return;
            if (isTerminalTokenRefreshError(error) || !getRefreshToken()) {
              if (!hasRecoverablePasswordRoute()) {
                performSessionExpiredLogout('token_expired');
                setIsAutoAuthenticating(false);
                return;
              }
            } else {
              console.warn('[Session] Startup refresh hit transient failure; keeping session for retry:', error);
              if (!storeState.isAuthenticated) {
                scheduleColdStartRetry();
                setIsAutoAuthenticating(false);
                return;
              }
            }
          }
        }
      }
      if (storeState.isAuthenticated) {
        const authenticatedLogin = parsePositiveLogin(lastAccountId || undefined);
        if (authenticatedLogin) {
          const restoredAccountId = String(authenticatedLogin);
          commitBrokerAccountSessionScope({
            authenticated: true,
            accountId: restoredAccountId,
          });
          setIsAuthenticated(true);
          setAccountId(restoredAccountId);
          console.log('[Session] Restored active authenticated store session for:', restoredAccountId);
          setIsAutoAuthenticating(false);
          return;
        }
      }

      const targetLogin = storedActiveLogin || lastAccountId || rememberedLogin;
      if (!targetLogin || (!token && !refreshToken)) {
        setIsAutoAuthenticating(false);
        return;
      }
      const loginId = parsePositiveLogin(String(targetLogin));
      if (!loginId) {
        setIsAutoAuthenticating(false);
        return;
      }

      try {
        const accountData = await api.account.getAccountSummary(loginId);
        if (!isCurrentRestore()
          || authSessionGenerationRef.current !== sessionGeneration
          || !getStoredAuthToken()) return;
        const restoredAccountId = accountData.id || String(loginId);
        const expiresAt = parseStoredTokenExpiryMs(localStorage.getItem('token_expires_at')) ?? undefined;
        const activeToken = getAccessToken();
        const activeRefresh = getRefreshToken();
        if (!activeToken) throw new Error('Session restore did not produce an access token');

        useAppStore.getState().setAuthTokens(activeToken, activeRefresh || undefined, expiresAt);
        if (restoredAccountId === storedActiveLogin) {
          useAppStore.getState().setAuthenticated(
            true, restoredAccountId, activeToken, activeRefresh || undefined, expiresAt,
            undefined, 'web-terminal-sso',
          );
        } else {
          useAppStore.getState().setAuthenticated(
            true, restoredAccountId, activeToken, activeRefresh || undefined, expiresAt,
          );
        }
        seedValidatedSessionAccountSummary(loginId, accountData, activeToken);
        chartDataService.preloadStartupHistory();
        setIsAuthenticated(true);
        setAccountId(restoredAccountId);
        console.log('[Session] Restored via token for:', restoredAccountId);
      } catch (error) {
        if (!isCurrentRestore() || authSessionGenerationRef.current !== sessionGeneration || isSessionChangedError(error)) return;
        const message = getErrorMessage(error);
        if (!isTerminalTokenRefreshError(error) && (getRefreshToken() || hasRecoverablePasswordRoute())) {
          console.warn('[Session] Restore hit transient failure; keeping session:', message);
          setAutoAuthError(message || 'Session restore temporarily unavailable');
          if (!storeState.isAuthenticated) {
            scheduleColdStartRetry();
          }
          return;
        }
        console.log('[Session] Restore failed:', message);
        performSessionExpiredLogout('restore_failed');
        setAutoAuthError(message || 'Session restore failed');
      } finally {
        if (authSessionGenerationRef.current === sessionGeneration) setIsAutoAuthenticating(false);
      }
    };

    void restoreSession();
  }, [
    authSessionGenerationRef,
    freshSessionHandoff,
    performSessionExpiredLogout,
    sessionRestoreStartedRef,
    setAccountId,
    setIsAuthenticated,
    setIsAutoAuthenticating,
    syncStoreTokensFromStorage,
  ]);

  useEffect(() => {
    let inFlightForeground: Promise<void> | null = null;
    let lastForegroundSuccessAt = 0;
    let lastForegroundGeneration = authSessionGenerationRef.current;

    const runForegroundSync = async () => {
      if (!isAuthenticatedRef.current || !validateStoredAuthSession('auth_token_removed')) return;
      const sessionGeneration = authSessionGenerationRef.current;
      try {
        const activeToken = await brokerApi.checkAndProactiveRefresh();
        if (authSessionGenerationRef.current !== sessionGeneration) return;
        if (!activeToken) {
          performSessionExpiredLogout('auth_token_missing');
          return;
        }
        syncStoreTokensFromStorage();
        lastForegroundGeneration = sessionGeneration;
        lastForegroundSuccessAt = Date.now();
        window.dispatchEvent(new CustomEvent('rtx:reconnect-ws'));
        window.dispatchEvent(new Event('rtx:force-refresh-positions'));
      } catch (error) {
        if (authSessionGenerationRef.current !== sessionGeneration || isSessionChangedError(error)) return;
        if (isTerminalTokenRefreshError(error) || !getRefreshToken()) {
          console.error('[App] Terminal token refresh failure on foreground:', error);
          performSessionExpiredLogout('refresh_failed');
          return;
        }
        console.warn('[App] Transient failure refreshing token on foreground; keeping session:', error);
      }
    };

    const handleForeground = () => {
      if (inFlightForeground) return inFlightForeground;
      const now = Date.now();
      if (
        lastForegroundGeneration === authSessionGenerationRef.current
        && now - lastForegroundSuccessAt < 500
      ) {
        return Promise.resolve();
      }
      const pending = runForegroundSync().finally(() => {
        if (inFlightForeground === pending) {
          inFlightForeground = null;
        }
      });
      inFlightForeground = pending;
      return pending;
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void handleForeground();
    };
    window.addEventListener('focus', handleForeground);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', handleForeground);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [authSessionGenerationRef, isAuthenticatedRef, performSessionExpiredLogout, syncStoreTokensFromStorage, validateStoredAuthSession]);

  useEffect(() => {
    if (!storeIsAuthenticated || !storeAccountId) {
      if (isAuthenticated || accountId) {
        authSessionGenerationRef.current += 1;
        isAuthenticatedRef.current = false;
        accountIdRef.current = '';
        lastObservedAuthTokenRef.current = null;
        clearLocalAccountState();
        setIsAuthenticated(false);
        setAccountId('');
      }
      return;
    }
    if (!isAuthenticated || accountId !== storeAccountId) {
      authSessionGenerationRef.current += 1;
      lastObservedAuthTokenRef.current = getStoredAuthToken();
      isAuthenticatedRef.current = true;
      accountIdRef.current = storeAccountId;
      setIsAuthenticated(true);
      setAccountId(storeAccountId);
    }
  }, [
    accountId,
    accountIdRef,
    authSessionGenerationRef,
    clearLocalAccountState,
    isAuthenticated,
    isAuthenticatedRef,
    lastObservedAuthTokenRef,
    setAccountId,
    setIsAuthenticated,
    storeAccountId,
    storeIsAuthenticated,
  ]);

  return { handleLoginSuccess };
};
