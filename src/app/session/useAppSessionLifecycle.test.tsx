// @vitest-environment jsdom
import { act, render, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { brokerApi } from '../../api/brokerApi';
import { commitBrokerAccountSessionScope } from '../../services/brokerSession';
import { useAppStore } from '../../store/useAppStore';
import { PROACTIVE_REFRESH_RETRY_MS } from './proactiveTokenRefresh';
import { useAppSessionLifecycle } from './useAppSessionLifecycle';

vi.mock('../../services/api', () => ({
  api: {
    account: {
      getAccountSummary: vi.fn(async (loginId: number) => ({ id: String(loginId) })),
    },
  },
}));

vi.mock('../../services/chartDataService', () => ({
  chartDataService: { preloadStartupHistory: vi.fn() },
}));

vi.mock('../../services/tradeStartupSnapshot', () => ({
  seedValidatedSessionAccountSummary: vi.fn(),
}));

vi.mock('../../startup/configuredWebSession', () => ({
  ensureConfiguredWebSession: () => true,
}));

const setRuntimeConfig = () => {
  (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'web',
    API_HOST: 'https://broker.example',
    API_HOST_EXT: 'https://broker.example',
    WS_HOST: 'wss://broker.example',
    BROKER_ID: 'Fixture',
    DEFAULT_MT5_SERVER: 'Fixture-Live',
  };
};

function Harness({
  initialAuthenticated = true,
  initialAccountId = '200010',
  restoreStarted = true,
  onSessionEnded,
  onSnapshot,
}: {
  initialAuthenticated?: boolean;
  initialAccountId?: string;
  restoreStarted?: boolean;
  onSessionEnded?: () => void;
  onSnapshot?: (snapshot: {
    isAuthenticated: boolean;
    accountId: string;
    isAuthenticatedRef: boolean;
    accountIdRef: string;
    lastObservedAuthToken: string | null;
    authSessionGeneration: number;
  }) => void;
}) {
  const [isAuthenticated, setIsAuthenticated] = useState(initialAuthenticated);
  const [isAutoAuthenticating, setIsAutoAuthenticating] = useState(false);
  const [accountId, setAccountId] = useState(initialAccountId);
  const accountIdRef = useRef(initialAccountId);
  const isAuthenticatedRef = useRef(initialAuthenticated);
  const lastObservedAuthTokenRef = useRef<string | null>(localStorage.getItem('auth_token'));
  const sessionRestoreStartedRef = useRef(restoreStarted);
  const authSessionGenerationRef = useRef(0);

  void isAutoAuthenticating;

  useAppSessionLifecycle({
    freshSessionHandoff: null,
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
    clearLocalAccountState: () => undefined,
    onSessionEnded,
  });

  useEffect(() => {
    onSnapshot?.({
      isAuthenticated,
      accountId,
      isAuthenticatedRef: isAuthenticatedRef.current,
      accountIdRef: accountIdRef.current,
      lastObservedAuthToken: lastObservedAuthTokenRef.current,
      authSessionGeneration: authSessionGenerationRef.current,
    });
  });

  return null;
}

describe('useAppSessionLifecycle P0 200010 session retention', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    localStorage.clear();
    sessionStorage.clear();
    setRuntimeConfig();
    localStorage.setItem('broker_id', 'Fixture');
    localStorage.setItem('server_url', 'https://broker.example');
    useAppStore.getState().reset();
    commitBrokerAccountSessionScope({
      authenticated: true,
      accountId: '200010',
      brokerId: 'Fixture',
      serverUrl: 'https://broker.example',
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
  });

  const setSession = (access: string, refresh: string, expiresAt: number) => {
    useAppStore.getState().setAuthenticated(true, '200010', access, refresh, expiresAt);
    useAppStore.getState().setAuthTokens(access, refresh, expiresAt);
  };

  it('syncs tokenExpiresAt and refreshToken on auth:token-updated so old expiry timer does not log out after refresh', async () => {
    const oldExpiry = Date.now() + 20_000;
    const newExpiry = Date.now() + 3_600_000;
    setSession('access-1', 'refresh-1', oldExpiry);
    const onSessionEnded = vi.fn();

    render(<Harness onSessionEnded={onSessionEnded} />);

    act(() => {
      localStorage.setItem('auth_token', 'access-2');
      localStorage.setItem('refresh_token', 'refresh-2');
      localStorage.setItem('token_expires_at', String(newExpiry));
      window.dispatchEvent(new Event('auth:token-updated'));
    });

    expect(useAppStore.getState()).toMatchObject({
      authToken: 'access-2',
      refreshToken: 'refresh-2',
      tokenExpiresAt: newExpiry,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });

    expect(onSessionEnded).not.toHaveBeenCalled();
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('refreshes instead of forcing logout when access token is already expired on mount or wake-up and refreshToken exists', async () => {
    const expiredAt = Date.now() - 10_000;
    const nextExpiry = Date.now() + 3_600_000;
    setSession('expired-access', 'valid-refresh', expiredAt);
    const onSessionEnded = vi.fn();

    const refreshSpy = vi.spyOn(brokerApi, 'checkAndProactiveRefresh').mockImplementation(async () => {
      localStorage.setItem('auth_token', 'fresh-access');
      localStorage.setItem('refresh_token', 'fresh-refresh');
      localStorage.setItem('token_expires_at', String(nextExpiry));
      window.dispatchEvent(new Event('auth:token-updated'));
      return 'fresh-access';
    });

    render(<Harness onSessionEnded={onSessionEnded} />);

    await waitFor(() => expect(refreshSpy).toHaveBeenCalled());
    expect(onSessionEnded).not.toHaveBeenCalled();
    expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: true,
      authToken: 'fresh-access',
      refreshToken: 'fresh-refresh',
      tokenExpiresAt: nextExpiry,
    });
  });

  it('deduplicates simultaneous focus and visibilitychange triggers and survives transient network failures', async () => {
    const futureExpiry = Date.now() + 3_600_000;
    setSession('access-1', 'refresh-1', futureExpiry);
    const onSessionEnded = vi.fn();
    const reconnectSpy = vi.fn();
    const refreshPosSpy = vi.fn();
    window.addEventListener('rtx:reconnect-ws', reconnectSpy);
    window.addEventListener('rtx:force-refresh-positions', refreshPosSpy);

    const refreshSpy = vi.spyOn(brokerApi, 'checkAndProactiveRefresh').mockResolvedValue('access-1');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });

    try {
      render(<Harness onSessionEnded={onSessionEnded} />);

      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
      });

      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(reconnectSpy).toHaveBeenCalledTimes(1);
      expect(refreshPosSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });

      refreshSpy.mockRejectedValueOnce(new ApiError(0, 'Network error'));
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });

      expect(onSessionEnded).not.toHaveBeenCalled();
      expect(useAppStore.getState().isAuthenticated).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });

      refreshSpy.mockRejectedValueOnce(new ApiError(401, 'Refresh failed', { terminalAuthError: true }));
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });

      expect(onSessionEnded).toHaveBeenCalledOnce();
      expect(useAppStore.getState().isAuthenticated).toBe(false);
    } finally {
      window.removeEventListener('rtx:reconnect-ws', reconnectSpy);
      window.removeEventListener('rtx:force-refresh-positions', refreshPosSpy);
    }
  });

  it('recovers via coordinated refresh during restoreSession when access token is expired but refresh token exists', async () => {
    const expiredAt = Date.now() - 30_000;
    const nextExpiry = Date.now() + 3_600_000;
    setSession('expired-access', 'valid-refresh', expiredAt);
    const onSessionEnded = vi.fn();

    const refreshSpy = vi.spyOn(brokerApi, 'checkAndProactiveRefresh').mockImplementation(async () => {
      localStorage.setItem('auth_token', 'restored-access');
      localStorage.setItem('refresh_token', 'restored-refresh');
      localStorage.setItem('token_expires_at', String(nextExpiry));
      window.dispatchEvent(new Event('auth:token-updated'));
      return 'restored-access';
    });

    render(<Harness initialAuthenticated={false} initialAccountId="" restoreStarted={false} onSessionEnded={onSessionEnded} />);

    await waitFor(() => expect(refreshSpy).toHaveBeenCalled());
    await waitFor(() => expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: true,
      authToken: 'restored-access',
      refreshToken: 'restored-refresh',
      tokenExpiresAt: nextExpiry,
    }));
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('does not adopt foreign tokens and logs out stale tab when storage reflects another account', () => {
    const futureExpiry = Date.now() + 3_600_000;
    setSession('access-1', 'refresh-1', futureExpiry);
    const onSessionEnded = vi.fn();

    render(<Harness onSessionEnded={onSessionEnded} />);

    act(() => {
      localStorage.setItem('account_login', '999999');
      localStorage.setItem('auth_token', 'foreign-access');
      localStorage.setItem('refresh_token', 'foreign-refresh');
      localStorage.setItem('token_expires_at', String(futureExpiry + 60_000));
      window.dispatchEvent(new Event('auth:token-updated'));
    });

    expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: true,
      accountId: '200010',
      authToken: 'access-1',
      refreshToken: 'refresh-1',
      tokenExpiresAt: futureExpiry,
    });
    expect(onSessionEnded).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', {
        storageArea: localStorage,
        key: 'account_login',
        oldValue: '200010',
        newValue: '999999',
      }));
    });

    expect(onSessionEnded).toHaveBeenCalledOnce();
    expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: false,
      accountId: null,
      authToken: null,
      refreshToken: null,
    });
  });

  it('retries cold-start restore after transient refresh failure and restores authentication when retry succeeds', async () => {
    const expiredAt = Date.now() - 30_000;
    const nextExpiry = Date.now() + 3_600_000;
    commitBrokerAccountSessionScope({
      authenticated: false,
      accountId: null,
      brokerId: 'Fixture',
      serverUrl: 'https://broker.example',
    });
    localStorage.setItem('auth_token', 'expired-access');
    localStorage.setItem('refresh_token', 'valid-refresh');
    localStorage.setItem('token_expires_at', String(expiredAt));
    localStorage.setItem('rtx_last_login', '200010');
    const onSessionEnded = vi.fn();

    const refreshSpy = vi.spyOn(brokerApi, 'checkAndProactiveRefresh')
      .mockRejectedValueOnce(new ApiError(0, 'Network error'))
      .mockImplementationOnce(async () => {
        localStorage.setItem('auth_token', 'restored-access');
        localStorage.setItem('refresh_token', 'restored-refresh');
        localStorage.setItem('token_expires_at', String(nextExpiry));
        window.dispatchEvent(new Event('auth:token-updated'));
        return 'restored-access';
      });

    render(<Harness initialAuthenticated={false} initialAccountId="" restoreStarted={false} onSessionEnded={onSessionEnded} />);

    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(onSessionEnded).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROACTIVE_REFRESH_RETRY_MS);
    });

    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: true,
      accountId: '200010',
      authToken: 'restored-access',
      refreshToken: 'restored-refresh',
      tokenExpiresAt: nextExpiry,
    }));
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('syncs App auth state, refs, and session generation on logout and store-only Navigator/MenuBar re-login', async () => {
    const futureExpiry = Date.now() + 3_600_000;
    setSession('access-1', 'refresh-1', futureExpiry);
    let latest = {
      isAuthenticated: false,
      accountId: '',
      isAuthenticatedRef: false,
      accountIdRef: '',
      lastObservedAuthToken: null as string | null,
      authSessionGeneration: 0,
    };

    render(<Harness onSnapshot={(snapshot) => { latest = snapshot; }} />);
    expect(latest).toMatchObject({
      isAuthenticated: true,
      accountId: '200010',
      isAuthenticatedRef: true,
      accountIdRef: '200010',
    });

    // Logout
    act(() => {
      window.dispatchEvent(new Event('rtx:logout'));
    });
    expect(latest).toMatchObject({
      isAuthenticated: false,
      accountId: '',
      isAuthenticatedRef: false,
      accountIdRef: '',
      lastObservedAuthToken: null,
    });
    const logoutGeneration = latest.authSessionGeneration;

    // Re-login to the SAME account via store-only LoginDialog (Navigator / MenuBar / ConnectionStatus — no onLoginSuccess)
    act(() => {
      localStorage.setItem('auth_token', 'relogin-token-1');
      localStorage.setItem('refresh_token', 'relogin-refresh-1');
      localStorage.setItem('token_expires_at', String(futureExpiry));
      useAppStore.getState().setAuthenticated(true, '200010', 'relogin-token-1', 'relogin-refresh-1', futureExpiry);
      window.dispatchEvent(new Event('auth:token-updated'));
    });

    expect(latest).toMatchObject({
      isAuthenticated: true,
      accountId: '200010',
      isAuthenticatedRef: true,
      accountIdRef: '200010',
      lastObservedAuthToken: 'relogin-token-1',
    });
    expect(latest.authSessionGeneration).toBeGreaterThan(logoutGeneration);
    const reloginGeneration = latest.authSessionGeneration;

    // Switch directly to a different account via store-only LoginDialog
    act(() => {
      localStorage.setItem('auth_token', 'account-2-token');
      localStorage.setItem('refresh_token', 'account-2-refresh');
      localStorage.setItem('token_expires_at', String(futureExpiry));
      useAppStore.getState().setAuthenticated(true, '200034', 'account-2-token', 'account-2-refresh', futureExpiry);
      window.dispatchEvent(new Event('auth:token-updated'));
    });

    expect(latest).toMatchObject({
      isAuthenticated: true,
      accountId: '200034',
      isAuthenticatedRef: true,
      accountIdRef: '200034',
      lastObservedAuthToken: 'account-2-token',
    });
    expect(latest.authSessionGeneration).toBeGreaterThan(reloginGeneration);
  });
});
