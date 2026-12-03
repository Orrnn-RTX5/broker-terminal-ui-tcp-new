// @vitest-environment jsdom

import { IDBFactory } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrokerAPI } from './brokerApi';
import { apiClient, coordinateTokenRefresh } from './client';
import { WEB_TERMINAL_SSO_SESSION_KEY } from '../app/session/sessionIdentity';
import { useAppStore } from '../store/useAppStore';
import { getCachedAccountSession, rememberAccountSession } from '../services/accountSessionCache';
import { loadSavedLogin, saveLogin } from '../services/savedLogins';

const refreshRequests = (response: () => Promise<Response>) => {
  const refresh = vi.fn(response);
  vi.stubGlobal('fetch', vi.fn((url: string | URL | Request) => String(url).includes('/api/v2/auth/refresh')
    ? refresh() : Promise.resolve(new Response('{}'))));
  return refresh;
};

describe('logout during broker token refresh', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('broker_id', 'Fixture');
    localStorage.setItem('server_url', 'https://broker.example');
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      backendTarget: 'desktop', API_HOST: 'https://broker.example', WS_HOST: 'wss://broker.example',
      BROKER_ID: 'Fixture', DEFAULT_MT5_SERVER: 'Fixture-Live',
    };
    useAppStore.getState().reset();
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    useAppStore.getState().setAuthenticated(true, '200001', 'old-access', 'old-refresh', Date.now() + 30_000);
    useAppStore.getState().setAuthTokens('old-access', 'old-refresh', Date.now() + 30_000);
  });

  afterEach(() => {
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    vi.unstubAllGlobals();
  });

  it('does not restore credentials when a pending refresh finishes after logout', async () => {
    let complete!: (response: Response) => void;
    refreshRequests(() => new Promise<Response>(resolve => { complete = resolve; }));
    const pending = new BrokerAPI().checkAndProactiveRefresh();

    useAppStore.getState().logout();
    complete(new Response(JSON.stringify({ access_token: 'late-access', refresh_token: 'late-refresh', expires_in: 3600 })));

    await expect(pending).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: false, authToken: null });
  });

  it('does not clear a new login when the previous session refresh fails', async () => {
    let complete!: (response: Response) => void;
    refreshRequests(() => new Promise<Response>(resolve => { complete = resolve; }));
    const pending = new BrokerAPI().checkAndProactiveRefresh();

    useAppStore.getState().logout();
    useAppStore.getState().setAuthenticated(true, '200002', 'new-access', 'new-refresh', Date.now() + 3600_000);
    useAppStore.getState().setAuthTokens('new-access', 'new-refresh', Date.now() + 3600_000);
    complete(new Response('{}', { status: 401 }));

    await expect(pending).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    expect(localStorage.getItem('auth_token')).toBe('new-access');
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: true, accountId: '200002', authToken: 'new-access' });
  });

  it('still coalesces a valid refresh and commits its tokens', async () => {
    let complete!: (response: Response) => void;
    const fetchMock = refreshRequests(() => new Promise<Response>(resolve => { complete = resolve; }));
    const api = new BrokerAPI();
    const first = api.checkAndProactiveRefresh();
    const second = api.checkAndProactiveRefresh();
    expect(fetchMock).toHaveBeenCalledOnce();

    complete(new Response(JSON.stringify({ access_token: 'renewed-access', refresh_token: 'renewed-refresh', expires_in: 3600 })));

    await expect(Promise.all([first, second])).resolves.toEqual(['renewed-access', 'renewed-access']);
    expect(localStorage.getItem('auth_token')).toBe('renewed-access');
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: true, accountId: '200001', authToken: 'renewed-access' });
  });

  it('gives a newly signed-in account its own refresh while the old refresh is still pending', async () => {
    const completions: Array<(response: Response) => void> = [];
    const fetchMock = refreshRequests(() => new Promise<Response>(resolve => { completions.push(resolve); }));
    const api = new BrokerAPI();
    const previous = api.checkAndProactiveRefresh();
    useAppStore.getState().logout();
    useAppStore.getState().setAuthenticated(true, '200002', 'new-access', 'new-refresh', Date.now() + 30_000);
    useAppStore.getState().setAuthTokens('new-access', 'new-refresh', Date.now() + 30_000);
    const current = api.checkAndProactiveRefresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    completions[0](new Response(JSON.stringify({ access_token: 'obsolete-access' })));
    await expect(previous).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    const joined = api.checkAndProactiveRefresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    completions[1](new Response(JSON.stringify({ access_token: 'renewed-access', refresh_token: 'renewed-refresh', expires_in: 3600 })));

    await expect(Promise.all([current, joined])).resolves.toEqual(['renewed-access', 'renewed-access']);
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: true, accountId: '200002', authToken: 'renewed-access' });
  });

  it('a forced session-expired logout clears tokens only and keeps the remembered login, saved accounts and the vault password', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('crypto', webcrypto);
    const scope = { brokerId: 'Fixture', serverUrl: 'https://broker.example' };
    const savedAccounts = JSON.stringify([
      { login: 200001, name: 'demo', server: 'Fixture', brokerId: 'Fixture', serverUrl: 'https://broker.example', isLive: false, lastUsed: 1 },
    ]);
    localStorage.setItem('rtx_saved_accounts_v1', savedAccounts);
    localStorage.setItem('rtx_saved_username', '200001');
    localStorage.setItem('rtx_last_login', '200001');
    await saveLogin(scope, '200001', 'fixture-password-not-real');

    const foreign = { brokerId: 'Other', serverUrl: 'https://other.example', login: '200002' };
    rememberAccountSession({ ...scope, login: '200001' });
    rememberAccountSession(foreign);
    for (const storage of [localStorage, sessionStorage]) {
      storage.setItem('account_login', '200001');
      storage.setItem('rtx_account_sessions_v1', '{"fixture":true}');
    }

    (new BrokerAPI() as unknown as { forceLogout: (reason?: string) => void }).forceLogout('session_expired');

    for (const storage of [localStorage, sessionStorage]) {
      expect(storage.getItem('account_login')).toBeNull();
      expect(storage.getItem('rtx_account_sessions_v1')).toBeNull();
      expect(storage.getItem('rtx_account_sessions_v2')).toBeNull();
      expect(storage.getItem('rtx_account_sessions_v3')).toBeNull();
    }
    expect(getCachedAccountSession({ ...scope, login: '200001' })).toBeNull();
    expect(getCachedAccountSession(foreign)).toBeNull();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('rtx_saved_username')).toBe('200001');
    expect(localStorage.getItem('rtx_last_login')).toBe('200001');
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(savedAccounts);
    expect(await loadSavedLogin(scope, '200001')).toEqual({ login: '200001', password: 'fixture-password-not-real' });
  });

  it('unifies concurrent 401 refresh in apiClient with BrokerAPI.checkAndProactiveRefresh into a single refresh request', async () => {
    let completeRefresh!: (response: Response) => void;
    let refreshCalls = 0;
    let accountCalls = 0;
    vi.stubGlobal('fetch', vi.fn((url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/api/v2/auth/refresh')) {
        refreshCalls += 1;
        return new Promise<Response>((resolve) => {
          completeRefresh = resolve;
        });
      }
      accountCalls += 1;
      const auth = new Headers(init?.headers).get('Authorization');
      if (auth === 'Bearer unified-access') {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'expired' }), { status: 401 }));
    }));

    const clientCall = apiClient.get<{ ok: boolean }>('/api/v2/account', {
      baseUrl: 'https://broker.example',
      skipDynamicUrl: true,
    });
    await vi.waitFor(() => expect(refreshCalls).toBe(1));

    const brokerCall = new BrokerAPI().checkAndProactiveRefresh();
    expect(refreshCalls).toBe(1);

    completeRefresh(new Response(JSON.stringify({
      access_token: 'unified-access',
      refresh_token: 'unified-refresh',
      expires_in: 3600,
    }), { status: 200 }));

    await expect(brokerCall).resolves.toBe('unified-access');
    await expect(clientCall).resolves.toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
    expect(accountCalls).toBe(2);
    expect(localStorage.getItem('refresh_token')).toBe('unified-refresh');
  });

  it('adopts a token rotated by another tab while waiting on navigator.locks without re-sending the old refresh token', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);
    const lockRequests: string[] = [];
    const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: vi.fn(async (
          name: string,
          optionsOrCallback: { signal?: AbortSignal } | (() => Promise<unknown>),
          maybeCallback?: () => Promise<unknown>,
        ) => {
          lockRequests.push(name);
          const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!;
          localStorage.setItem('auth_token', 'other-tab-access');
          localStorage.setItem('refresh_token', 'other-tab-refresh');
          localStorage.setItem('token_expires_at', String(Date.now() + 3_600_000));
          return callback();
        }),
      },
    });

    try {
      const token = await new BrokerAPI().checkAndProactiveRefresh();

      expect(token).toBe('other-tab-access');
      expect(lockRequests).toHaveLength(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(useAppStore.getState()).toMatchObject({
        isAuthenticated: true,
        authToken: 'other-tab-access',
        refreshToken: 'other-tab-refresh',
      });
    } finally {
      if (originalLocksDescriptor) {
        Object.defineProperty(navigator, 'locks', originalLocksDescriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>).locks;
      }
    }
  });

  it('attempts coordinated refresh instead of forcing logout when access token expiry has elapsed but refresh token exists', async () => {
    localStorage.setItem('token_expires_at', String(Date.now() - 60_000));
    useAppStore.setState({ tokenExpiresAt: Date.now() - 60_000 });
    const fetchMock = refreshRequests(() => Promise.resolve(new Response(JSON.stringify({
      access_token: 'recovered-access',
      refresh_token: 'recovered-refresh',
      expires_in: 3600,
    }), { status: 200 })));

    const token = await new BrokerAPI().checkAndProactiveRefresh();

    expect(token).toBe('recovered-access');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: true,
      authToken: 'recovered-access',
      refreshToken: 'recovered-refresh',
    });
  });

  it('does not log out on transient 503 or 409 refresh failure when refresh token is still valid', async () => {
    refreshRequests(() => Promise.resolve(new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 })));

    await expect(new BrokerAPI().checkAndProactiveRefresh()).rejects.toThrow();
    expect(localStorage.getItem('auth_token')).toBe('old-access');
    expect(localStorage.getItem('refresh_token')).toBe('old-refresh');
    expect(useAppStore.getState().isAuthenticated).toBe(true);

    refreshRequests(() => Promise.resolve(new Response(JSON.stringify({ error: 'conflict' }), { status: 409 })));
    await expect(new BrokerAPI().checkAndProactiveRefresh()).rejects.toThrow();
    expect(localStorage.getItem('auth_token')).toBe('old-access');
    expect(localStorage.getItem('refresh_token')).toBe('old-refresh');
    expect(useAppStore.getState().isAuthenticated).toBe(true);
  });

  it('uses localStorage lease fallback when navigator.locks is unavailable and adopts concurrent rotation', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);
    const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });

    const originalGetItem = Storage.prototype.getItem;
    let simulatedOtherTab = false;
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (this === localStorage && key.startsWith('rtx5_lock_rtx5_token_refresh_') && !simulatedOtherTab) {
        simulatedOtherTab = true;
        setTimeout(() => {
          localStorage.setItem('auth_token', 'ls-rotated-access');
          localStorage.setItem('refresh_token', 'ls-rotated-refresh');
          localStorage.setItem('token_expires_at', String(Date.now() + 3_600_000));
          localStorage.removeItem(key);
        }, 15);
        return JSON.stringify({ owner: 'other_tab', expiresAt: Date.now() + 5_000 });
      }
      return originalGetItem.call(this, key);
    });

    try {
      const token = await new BrokerAPI().checkAndProactiveRefresh();
      expect(token).toBe('ls-rotated-access');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(useAppStore.getState()).toMatchObject({
        isAuthenticated: true,
        authToken: 'ls-rotated-access',
        refreshToken: 'ls-rotated-refresh',
      });
    } finally {
      getItemSpy.mockRestore();
      if (originalLocksDescriptor) {
        Object.defineProperty(navigator, 'locks', originalLocksDescriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>).locks;
      }
    }
  });

  it('derives deterministic cross-tab lock names and does not fall back to localStorage when aborted', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({
      access_token: 'fresh-access',
      refresh_token: 'fresh-refresh',
      expires_in: 3600,
    }), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    const lockNames: string[] = [];
    const receivedSignals: Array<AbortSignal | undefined> = [];
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');

    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: vi.fn((
          name: string,
          optionsOrCallback: { signal?: AbortSignal } | (() => Promise<unknown>),
          maybeCallback?: () => Promise<unknown>,
        ) => {
          lockNames.push(name);
          const options = typeof optionsOrCallback === 'function' ? undefined : optionsOrCallback;
          const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!;
          receivedSignals.push(options?.signal);
          if (lockNames.length === 1) {
            return callback();
          }
          return new Promise((_, reject) => {
            options?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The request was aborted.', 'AbortError'));
            }, { once: true });
          });
        }),
      },
    });

    try {
      await coordinateTokenRefresh({
        refreshEndpoint: 'https://broker.example/api/v2/auth/refresh',
        refreshToken: 'old-refresh',
        brokerId: 'Fixture',
        accountId: '200001',
        isCurrent: () => true,
      });

      const pendingAborted = coordinateTokenRefresh({
        refreshEndpoint: 'https://broker.example/api/v2/auth/refresh',
        refreshToken: 'refresh-b',
        brokerId: 'Fixture',
        accountId: '200001',
        isCurrent: () => true,
      });
      const assertion = expect(pendingAborted).rejects.toMatchObject({ name: 'AbortError' });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;

      expect(lockNames).toHaveLength(2);
      expect(lockNames[0]).toMatch(/^rtx5_token_refresh_[0-9a-z]+$/);
      expect(lockNames[1]).toBe(lockNames[0]);
      expect(receivedSignals[1]).toBeInstanceOf(AbortSignal);
      expect(receivedSignals[1]?.aborted).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(setItemSpy.mock.calls.some(([key]) => key.startsWith('rtx5_lock_'))).toBe(false);
    } finally {
      setItemSpy.mockRestore();
      vi.useRealTimers();
      if (originalLocksDescriptor) {
        Object.defineProperty(navigator, 'locks', originalLocksDescriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>).locks;
      }
    }
  });

  it('refuses to adopt rotated tokens written when another tab switched account_login', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);
    const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: vi.fn(async (
          _name: string,
          optionsOrCallback: { signal?: AbortSignal } | (() => Promise<unknown>),
          maybeCallback?: () => Promise<unknown>,
        ) => {
          const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!;
          localStorage.setItem('account_login', '200002');
          localStorage.setItem(WEB_TERMINAL_SSO_SESSION_KEY, JSON.stringify(['Fixture', '200002']));
          localStorage.setItem('auth_token', 'tab2-access');
          localStorage.setItem('refresh_token', 'tab2-refresh');
          return callback();
        }),
      },
    });

    try {
      await expect(new BrokerAPI().checkAndProactiveRefresh()).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(useAppStore.getState()).toMatchObject({
        isAuthenticated: true,
        accountId: '200001',
        authToken: 'old-access',
        refreshToken: 'old-refresh',
      });
      expect(localStorage.getItem('auth_token')).toBe('tab2-access');
    } finally {
      if (originalLocksDescriptor) {
        Object.defineProperty(navigator, 'locks', originalLocksDescriptor);
      } else {
        delete (navigator as unknown as Record<string, unknown>).locks;
      }
    }
  });

  it('aborts in-flight authenticated trade polling requests immediately on logout (T2746)', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      capturedSignal = init?.signal;
      init?.signal?.addEventListener('abort', () => {
        reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    })));

    const pendingOrderPoll = apiClient.get('/api/v2/orders/pending/200001');
    await Promise.resolve();
    expect(capturedSignal?.aborted).toBe(false);

    useAppStore.getState().logout();
    expect(capturedSignal?.aborted).toBe(true);
    await expect(pendingOrderPoll).rejects.toMatchObject({ data: { code: 'REQUEST_ABORTED' } });
  });
});
