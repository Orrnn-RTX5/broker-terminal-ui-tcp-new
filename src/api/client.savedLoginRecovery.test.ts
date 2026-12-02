// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { apiClient, removeToken } from './client';
import { clearCachedAccountSessions, forgetAccountSession, getCachedAccountSession, rememberAccountSession } from '../services/accountSessionCache';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';
import { captureBrokerLoginOperation, getDesktopTcpRoute, switchDesktopTcpBroker } from '../services/desktopBrokerRouting';
import { forgetSavedLoginsForBroker, loadSavedLogin } from '../services/savedLogins';
import { SAVED_ACCOUNTS_STORAGE_KEY } from '../services/savedAccountBookmarks';
import { CONFIGURED_WEB_SESSION_KEY, createWebCredentialDeployment } from '../services/webCredentialDeployment';

vi.mock('../services/savedLogins', async importOriginal => ({
  ...await importOriginal<typeof import('../services/savedLogins')>(),
  supportsSavedLogins: () => true,
  loadSavedLogin: vi.fn(),
}));

const broker = { brokerId: 'Broker-A', serverUrl: 'https://a.example', accountId: '12345', authenticated: true };
const configure = (brokerId: string, serverUrl: string, accountId = broker.accountId) => {
  localStorage.setItem('broker_id', brokerId);
  localStorage.setItem('server_url', serverUrl);
  localStorage.setItem('backend_url', serverUrl);
  localStorage.setItem('auth_token', 'fixture-token');
  commitBrokerAccountSessionScope({ authenticated: true, accountId, brokerId, serverUrl });
};
const runtime = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
const request = () => apiClient.get('/api/v2/account', { baseUrl: broker.serverUrl, skipDynamicUrl: true });
const respond = (body: object, status = 200) => new Response(JSON.stringify(body), { status });
const apiHostExt = 'https://external.example';
const splitDeployment = { brokerId: broker.brokerId, apiHost: broker.serverUrl, apiHostExt, wsHost: 'wss://a.example' };

const configureSplitDeployment = (withRefreshToken: boolean) => {
  runtime.__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'web', BROKER_ID: broker.brokerId, API_HOST: broker.serverUrl,
    API_HOST_EXT: apiHostExt, WS_HOST: splitDeployment.wsHost, DEFAULT_MT5_SERVER: 'Fixture-Live', BROKER_ALLOWED_ORIGINS: apiHostExt,
  };
  localStorage.setItem('market_api_url', apiHostExt);
  localStorage.setItem(CONFIGURED_WEB_SESSION_KEY, JSON.stringify(createWebCredentialDeployment(splitDeployment)));
  if (withRefreshToken) localStorage.setItem('refresh_token', 'fixture-refresh');
  window.dispatchEvent(new Event('rtx5:broker-routing-changed'));
};

const configureNative = (brokerId: string, target: string, generation: string) => {
  runtime.__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'desktop', API_HOST: window.location.origin, BROKER_ID: brokerId,
    TCP_SERVER_ADDR: target, TCP_ROUTE_GENERATION: generation,
  };
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
  localStorage.setItem('rtx_native_credential_target_v1', target);
  localStorage.setItem('refresh_token', 'fixture-refresh');
  configure(brokerId, window.location.origin);
};

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  sessionStorage.clear();
  clearCachedAccountSessions();
  vi.mocked(loadSavedLogin).mockReset();
  runtime.__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'desktop', API_HOST: broker.serverUrl, BROKER_ID: broker.brokerId };
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
  configure(broker.brokerId, broker.serverUrl);
  rememberAccountSession({ ...broker, login: broker.accountId });
  localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, JSON.stringify([{ ...broker, login: Number(broker.accountId) }]));
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete runtime.__RTX_RUNTIME_CONFIG__;
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
  commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
});

describe('401 saved-password recovery', () => {
  it.each(['broker', 'routing-only', 'login'] as const)('does not POST a saved password after %s changes while reading the vault', async change => {
    let complete!: (value: { login: string; password: string }) => void;
    vi.mocked(loadSavedLogin).mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const fetchMock = vi.fn().mockResolvedValue(respond({}, 401));
    vi.stubGlobal('fetch', fetchMock);
    const recover = expect(request()).rejects.toMatchObject({ status: 401 });
    await vi.waitFor(() => expect(loadSavedLogin).toHaveBeenCalledOnce());
    if (change === 'routing-only') localStorage.setItem('server_url', 'https://b.example');
    else configure(change === 'broker' ? 'Broker-B' : broker.brokerId,
      change === 'broker' ? 'https://b.example' : broker.serverUrl, change === 'login' ? '12346' : broker.accountId);
    expect(vi.mocked(loadSavedLogin).mock.calls[0][2]?.()).toBe(false);
    complete({ login: broker.accountId, password: 'fixture-password' });
    await recover;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://a.example/api/v2/account');
    expect(localStorage.getItem('auth_token')).toBe('fixture-token');
  });

  it('does not start a vault read when another broker endpoint was staged before the request', async () => {
    localStorage.setItem('server_url', 'https://staged.example');
    const fetchMock = vi.fn().mockResolvedValue(respond({}, 401));
    vi.stubGlobal('fetch', fetchMock);
    await expect(request()).rejects.toMatchObject({ status: 401 });
    expect(loadSavedLogin).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not recover this tab’s account using a token now owned by another login', async () => {
    localStorage.setItem('account_login', '12346');
    localStorage.setItem('auth_token', 'other-fixture-token');
    window.dispatchEvent(new Event('auth:token-updated'));
    const fetchMock = vi.fn().mockResolvedValue(respond({}, 401));
    vi.stubGlobal('fetch', fetchMock);

    await expect(request()).rejects.toMatchObject({ status: 401 });
    expect(loadSavedLogin).not.toHaveBeenCalled();
    expect(localStorage.getItem('auth_token')).toBe('other-fixture-token');
  });

  it('replays with the new bearer at the captured endpoint when the desktop scope remains current', async () => {
    vi.mocked(loadSavedLogin).mockResolvedValue({ login: broker.accountId, password: 'fixture-password' });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond({}, 401))
      .mockResolvedValueOnce(respond({ access_token: 'replacement-token', broker_id: broker.brokerId, account_login: 12345 }))
      .mockResolvedValueOnce(respond({ result: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(request()).resolves.toEqual({ result: 'ok' });
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://a.example/api/v2/auth/login', expect.objectContaining({
      redirect: 'error', body: JSON.stringify({ login: 12345, password: 'fixture-password', broker_id: broker.brokerId }),
    }));
    expect(new Headers(fetchMock.mock.calls[2][1].headers).get('Authorization')).toBe('Bearer replacement-token');
    expect([localStorage, sessionStorage].map(storage => JSON.stringify(storage)).join('')).not.toContain('fixture-password');
  });

  it.each([
    ['primary', 'refresh'], ['external', 'refresh'], ['primary', 'vault'], ['external', 'vault'],
  ])('recovers a %s API request using split deployment %s credentials', async (requestHost, recovery) => {
    configureSplitDeployment(recovery === 'refresh');
    const passwordScope = { brokerId: broker.brokerId, serverUrl: apiHostExt, webDeployment: createWebCredentialDeployment(splitDeployment) };
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('indexedDB', new IDBFactory());
    const vault = await vi.importActual<typeof import('../services/savedLogins')>('../services/savedLogins');
    await vault.saveLogin(passwordScope, broker.accountId, 'vault-only-fixture');
    vi.mocked(loadSavedLogin).mockImplementation(vault.loadSavedLogin);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond({}, 401))
      .mockResolvedValueOnce(respond({ access_token: 'replacement-token', broker_id: broker.brokerId, account_login: 12345, expires_in: 60 }))
      .mockResolvedValueOnce(respond({ result: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);
    const baseUrl = requestHost === 'primary' ? broker.serverUrl : apiHostExt;
    await expect(apiClient.get('/api/v2/account', { baseUrl, skipDynamicUrl: true })).resolves.toEqual({ result: 'ok' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      baseUrl + '/api/v2/account', apiHostExt + '/api/v2/auth/' + (recovery === 'refresh' ? 'refresh' : 'login'),
      baseUrl + '/api/v2/account',
    ]);
    expect(fetchMock.mock.calls[1][1].redirect).toBe('error');
    expect(new Headers(fetchMock.mock.calls[2][1].headers).get('Authorization')).toBe('Bearer replacement-token');
    if (recovery === 'refresh') {
      expect(loadSavedLogin).not.toHaveBeenCalled();
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ refresh_token: 'fixture-refresh' });
      expect(localStorage.getItem('auth_token')).toBe('replacement-token');
      return;
    }
    expect(loadSavedLogin).toHaveBeenCalledExactlyOnceWith(passwordScope, broker.accountId, expect.any(Function));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      login: 12345, password: 'vault-only-fixture', broker_id: broker.brokerId,
    });
    expect(getCachedAccountSession({ ...broker, login: broker.accountId })).toMatchObject({
      brokerId: broker.brokerId, serverUrl: broker.serverUrl, login: broker.accountId, expiresAt: expect.any(Number),
    });
    expect(localStorage.getItem('auth_token')).toBe('replacement-token');
    expect(getCachedAccountSession({ ...passwordScope, login: broker.accountId })).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain('vault-only-fixture');
  });

  it.each(['rotates the token', 'fails'] as const)('coalesces concurrent split API 401s when the refresh %s', async outcome => {
    configureSplitDeployment(true);
    const unauthorized = vi.fn();
    window.addEventListener('auth:unauthorized', unauthorized);
    const refreshEndpoint = `${apiHostExt}/api/v2/auth/refresh`;
    let complete!: (response: Response) => void;
    const refresh = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }))
      .mockImplementation(() => Promise.resolve(respond({}, 401)));
    const retriedUrls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (url === refreshEndpoint) return refresh(init);
      if (new Headers(init?.headers).get('Authorization') !== 'Bearer replacement-token') return respond({}, 401);
      retriedUrls.push(String(url));
      return respond({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = Promise.allSettled([request(), apiClient.get('/api/v2/account', { baseUrl: apiHostExt, skipDynamicUrl: true })]);
      await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
      if (outcome === 'rotates the token') {
        complete(respond({ access_token: 'replacement-token', refresh_token: 'rotated-refresh' }));
        expect(await pending).toEqual(Array(2).fill({ status: 'fulfilled', value: { ok: true } }));
        expect(retriedUrls.sort()).toEqual([`${broker.serverUrl}/api/v2/account`, `${apiHostExt}/api/v2/account`].sort());
        expect(unauthorized).not.toHaveBeenCalled();
        expect(localStorage.getItem('refresh_token')).toBe('rotated-refresh');
      } else {
        complete(respond({}, 401));
        expect(await pending).toEqual(Array(2).fill({ status: 'rejected', reason: expect.objectContaining({ status: 401, message: 'Session Expired' }) }));
        expect(retriedUrls).toEqual([]);
        expect(unauthorized).toHaveBeenCalledOnce();
        expect(localStorage.getItem('auth_token')).toBeNull();
      }
      expect(refresh).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: 'POST', redirect: 'error' }));
    } finally {
      window.removeEventListener('auth:unauthorized', unauthorized);
    }
  });

  it('does not replay on desktop after a transition during the login response', async () => {
    vi.mocked(loadSavedLogin).mockResolvedValue({ login: broker.accountId, password: 'fixture-password' });
    let complete!: (value: Response) => void;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond({}, 401))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const recover = expect(request()).rejects.toMatchObject({ status: 401 });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    configure('Broker-B', 'https://b.example');
    complete(respond({ access_token: 'stale-fixture-token' }));
    await recover;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('auth_token')).toBe('fixture-token');
  });

  it.each(['vault event', 'delayed vault event', 'missing bookmark'] as const)(
    'discards a delayed 401 saved-login response after Forget via %s', async mode => {
      const vault = await vi.importActual<typeof import('../services/savedLogins')>('../services/savedLogins');
      await vault.saveLogin(broker, broker.accountId, 'fixture-password');
      vi.mocked(loadSavedLogin).mockImplementation(vault.loadSavedLogin);
      let complete!: (value: Response) => void;
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(respond({}, 401))
        .mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }));
      vi.stubGlobal('fetch', fetchMock);
      const recover = expect(request()).rejects.toMatchObject({ status: 401 });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      const dispatch = window.dispatchEvent.bind(window);
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent').mockImplementation(event => (
        event.type === 'rtx5_saved_login_revision' ? true : dispatch(event)
      ));
      try {
        if (mode !== 'missing bookmark') await forgetSavedLoginsForBroker(broker.brokerId, broker.accountId);
        if (mode === 'vault event') {
          dispatch(new StorageEvent('storage', { key: 'rtx5_saved_login_revision', storageArea: localStorage }));
          expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
        }
        if (mode !== 'delayed vault event') localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, '[]');
        if (mode === 'vault event') forgetAccountSession({ brokerId: broker.brokerId, login: broker.accountId });
        complete(respond({ access_token: 'late-fixture-token', broker_id: broker.brokerId, account_login: 12345 }));
        await recover;
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(localStorage.getItem('auth_token')).toBeNull();
        expect(getCachedAccountSession({ ...broker, login: broker.accountId })).toBeNull();
      } finally {
        dispatchSpy.mockRestore();
      }
    },
  );

  it('clears an expired session on its verified route when no vault password is available', async () => {
    vi.mocked(loadSavedLogin).mockResolvedValue(null);
    const fetchMock = vi.fn().mockResolvedValue(respond({}, 401));
    vi.stubGlobal('fetch', fetchMock);
    await expect(request()).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('falls back to saved-login recovery when refresh fails with 401 on a recoverable passwordRoute', async () => {
    configureSplitDeployment(true);
    const passwordScope = { brokerId: broker.brokerId, serverUrl: apiHostExt, webDeployment: createWebCredentialDeployment(splitDeployment) };
    const vault = await vi.importActual<typeof import('../services/savedLogins')>('../services/savedLogins');
    await vault.saveLogin(passwordScope, broker.accountId, 'vault-fallback-fixture');
    vi.mocked(loadSavedLogin).mockImplementation(vault.loadSavedLogin);

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(respond({}, 401))
      .mockResolvedValueOnce(respond({}, 401))
      .mockResolvedValueOnce(respond({ access_token: 'vault-recovered-token', broker_id: broker.brokerId, account_login: 12345, expires_in: 3600 }))
      .mockResolvedValueOnce(respond({ result: 'recovered' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(request()).resolves.toEqual({ result: 'recovered' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${broker.serverUrl}/api/v2/account`,
      `${apiHostExt}/api/v2/auth/refresh`,
      `${apiHostExt}/api/v2/auth/login`,
      `${broker.serverUrl}/api/v2/account`,
    ]);
    expect(localStorage.getItem('auth_token')).toBe('vault-recovered-token');
  });
});

describe('native credential forwarding', () => {
  const requestNative = () => apiClient.get('/api/v2/account', { baseUrl: window.location.origin, skipDynamicUrl: true });

  it('fences a prebound REST place after a route change during serialization', async () => {
    localStorage.setItem('api_base_url', window.location.origin + '/api/v2');
    configureNative('Broker-A', 'a.example:4443', 'test-a');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiClient.post('/orders', {
      toJSON() {
        configureNative('Broker-B', 'b.example:4443', 'test-b');
        return { symbol: 'EURUSD' };
      },
    }, { baseUrl: window.location.origin + '/api/v2', skipDynamicUrl: true })).rejects.toMatchObject({
      status: 401, message: 'The broker route changed before this order was sent.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a queued bearer on its old generation and does not refresh after the route commits', async () => {
    configureNative('Broker-A', 'a.example:4443', 'test-a');
    let complete!: (response: Response) => void;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(() => new Promise<Response>(resolve => { complete = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    const pending = expect(requestNative()).rejects.toMatchObject({ status: 401 });
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('X-RTX5-Route-Generation')).toBe('test-a');
    configureNative('Broker-B', 'b.example:4443', 'test-b');
    complete(respond({}, 401));
    await pending;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('binds a refresh and its retried bearer to the same acknowledged native generation', async () => {
    configureNative('Broker-A', 'a.example:4443', 'test-a');
    const fetchMock = vi.fn().mockResolvedValueOnce(respond({}, 401))
      .mockResolvedValueOnce(respond({ access_token: 'replacement-token' }))
      .mockResolvedValueOnce(respond({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestNative()).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls.map(([, init]) => new Headers(init.headers).get('X-RTX5-Route-Generation')))
      .toEqual(['test-a', 'test-a', 'test-a']);
    expect(fetchMock.mock.calls[1][0]).toContain('/api/v2/auth/refresh');
  });

  it('suspends old credentials before requesting a native switch and publishes only the acknowledged route', async () => {
    configureNative('Broker-A', 'a.example:4443', 'test-a');
    let acknowledge!: (response: Response) => void;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((url) => url === '/api/tcp-client/switch-broker'
      ? new Promise<Response>(resolve => { acknowledge = resolve; })
      : Promise.resolve(respond({ ok: true })));
    const nativeSwitchCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/tcp-client/switch-broker');
    vi.stubGlobal('fetch', fetchMock);
    const operation = captureBrokerLoginOperation();
    const commit = vi.fn();
    try {
      const transition = switchDesktopTcpBroker({ broker_id: 'Broker-B', tcp_addr: 'b.example:4443' },
        operation.isCurrent, commit, () => true);
      await vi.waitFor(() => expect(nativeSwitchCalls()).toHaveLength(1));
      expect(localStorage.getItem('auth_token')).toBeNull();
      expect(localStorage.getItem('refresh_token')).toBeNull();
      expect(getDesktopTcpRoute().generation).toBe('test-a');
      expect(commit).not.toHaveBeenCalled();
      expect(new Headers(nativeSwitchCalls()[0][1]?.headers).get('X-RTX5-Route-Generation')).toBe('test-a');
      acknowledge(respond({ broker_id: 'Broker-B', tcp_addr: 'b.example:4443', route_generation: 'test-b' }));
      await expect(transition).resolves.toBe(true);
      expect(getDesktopTcpRoute()).toMatchObject({ brokerId: 'Broker-B', generation: 'test-b' });
      expect(commit).toHaveBeenCalledOnce();
    } finally {
      operation.dispose();
    }
  });

  it('purges both storage areas and the cached account session on local token removal', () => {
    for (const area of [localStorage, sessionStorage]) {
      area.setItem('account_login', broker.accountId);
      area.setItem('refresh_token', 'fixture-refresh');
    }
    removeToken();
    expect(getCachedAccountSession({ ...broker, login: broker.accountId })).toBeNull();
    for (const area of [localStorage, sessionStorage]) {
      expect(area.getItem('account_login')).toBeNull();
      expect(area.getItem('auth_token')).toBeNull();
      expect(area.getItem('refresh_token')).toBeNull();
    }
  });
});

it.each([401, 403, 422, 502])('maps HTTP %s login failures without exposing a credential echo', async status => {
  const password = 'test-password-echo';
  const fetchMock = vi.fn().mockResolvedValue(respond({
    message: password, error: password, password, nested: { password },
  }, status));
  vi.stubGlobal('fetch', fetchMock);
  await expect(apiClient.post('/api/v2/auth/login', { password }, { baseUrl: broker.serverUrl, skipDynamicUrl: true }))
    .rejects.toMatchObject({ status, message: 'Authentication failed.', data: { code: 'AUTHENTICATION_FAILED' } });
});
