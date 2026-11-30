import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIGURED_WEB_SESSION_KEY, ensureConfiguredWebSession } from './configuredWebSession';
import { reconcileWebTcpRouting } from './webTcpRoutingReconcile';
import { loadSavedLogin, saveLogin } from '../services/savedLogins';
import { captureBrokerPasswordRoute } from '../services/brokerPasswordRoute';
import { createWebCredentialDeployment } from '../services/webCredentialDeployment';
import { useAppStore } from '../store/useAppStore';
// Byte-for-byte snapshot of the saved-login module at 15ae422 (terminal 1.2.20).
import * as previousVault from '../test/fixtures/savedLogins.1.2.20';

// Saved accounts, the remembered login and the password vault must survive an OTA update,
// a restart and a server URL change. Only tokens and stale routing may be cleared.

type RuntimeWindow = Window & {
  __RTX_RUNTIME_CONFIG__?: Record<string, unknown>;
  rtx5Electron?: unknown;
};
const runtimeWindow = window as RuntimeWindow;

const BROKER = 'broker-a';
const URL_BEFORE_UPDATE = 'https://service.broker-a.example';
const URL_AFTER_UPDATE = 'https://service2.broker-a.example';
const LOGIN = '200001';
const PASSWORD = 'fixture-password-not-real';
const SAVED_ACCOUNTS = JSON.stringify([
  { login: 200001, name: 'demo', server: 'Broker A Live', brokerId: BROKER, serverUrl: URL_BEFORE_UPDATE, isLive: false, lastUsed: 1 },
]);

const passwordScope = (serverUrl: string) => ({
  brokerId: BROKER, serverUrl,
  webDeployment: createWebCredentialDeployment({ brokerId: BROKER, apiHost: serverUrl, apiHostExt: serverUrl, wsHost: serverUrl.replace(/^https:/, 'wss:') }),
});

const configureDeployment = (apiUrl: string, authUrl = apiUrl, wsUrl = apiUrl.replace(/^https:/, 'wss:')) => {
  runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
    BACKEND_TARGET: 'web',
    BROKER_ID: BROKER,
    API_HOST: apiUrl,
    API_HOST_EXT: authUrl,
    WS_HOST: wsUrl,
    BROKER_ALLOWED_ORIGINS: `${authUrl},${wsUrl.replace(/^wss:/, 'https:')}`,
    DEFAULT_MT5_SERVER: `${BROKER}-Live`,
  };
};

const seedSignedInSession = () => {
  localStorage.setItem('broker_id', BROKER);
  localStorage.setItem('rtx_broker_id', BROKER);
  localStorage.setItem('rtx_last_authenticated_broker_id', BROKER);
  localStorage.setItem('server_url', URL_BEFORE_UPDATE);
  localStorage.setItem('backend_url', URL_BEFORE_UPDATE);
  localStorage.setItem('market_api_url', URL_BEFORE_UPDATE);
  localStorage.setItem('auth_token', 'fixture-access-token');
  localStorage.setItem('refresh_token', 'fixture-refresh-token');
  sessionStorage.setItem('auth_token', 'fixture-session-token');
  localStorage.setItem('rtx_last_login', LOGIN);
  localStorage.setItem('rtx_saved_username', LOGIN);
  localStorage.setItem('rtx_saved_accounts_v1', SAVED_ACCOUNTS);
};

const previousScope = { brokerId: BROKER, serverUrl: 'HTTPS://SERVICE.BROKER-A.EXAMPLE:443/#discarded-by-head' };

const seedPreviousDeployment = async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  localStorage.setItem(CONFIGURED_WEB_SESSION_KEY, JSON.stringify({ brokerId: BROKER, backendUrl: URL_BEFORE_UPDATE }));
  localStorage.setItem('ws_url', 'wss://service.broker-a.example/ws/v2');
  await previousVault.saveLogin(previousScope, LOGIN, PASSWORD);
};

describe('saved accounts survive an update', () => {
  beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('crypto', webcrypto);
    vi.stubEnv('VITE_BROKER_ID', '');
    configureDeployment(URL_BEFORE_UPDATE);
    seedSignedInSession();
    await saveLogin(passwordScope(URL_BEFORE_UPDATE), LOGIN, PASSWORD);
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
    delete runtimeWindow.rtx5Electron;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('keeps tokens, accounts, remembered login and vault across a restart of the same build', async () => {
    expect(ensureConfiguredWebSession()).toBe(true);

    // A new module instance simulates the app booting again after an update.
    vi.resetModules();
    const rebooted = await import('./configuredWebSession');
    expect(rebooted.ensureConfiguredWebSession()).toBe(true);

    expect(localStorage.getItem('auth_token')).toBe('fixture-access-token');
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(SAVED_ACCOUNTS);
    expect(localStorage.getItem('rtx_saved_username')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_last_login')).toBe(LOGIN);
    expect(await loadSavedLogin(passwordScope(URL_BEFORE_UPDATE), LOGIN))
      .toEqual({ login: LOGIN, password: PASSWORD });
  });

  it.each(['auth host', 'WebSocket origin before upgrading'] as const)('leaves the 1.2.20 password untouched after changing the %s', async (changed) => {
    await seedPreviousDeployment();
    const authUrl = changed === 'auth host' ? URL_AFTER_UPDATE : URL_BEFORE_UPDATE;
    const wsUrl = changed === 'WebSocket origin before upgrading' ? 'wss://changed-feed.example' : undefined;
    configureDeployment(URL_BEFORE_UPDATE, authUrl, wsUrl);
    // HEAD boot repairs shared public routes even if the account password was
    // saved under a different deployment. The persisted socket alone cannot
    // attest the scope of a particular 1.2.20 record.
    if (wsUrl) localStorage.setItem('ws_url', `${wsUrl}/ws/v2`);
    ensureConfiguredWebSession();

    const read = vi.spyOn(IDBObjectStore.prototype, 'get');
    const readAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    const route = captureBrokerPasswordRoute(BROKER, authUrl);
    try {
      expect(route.isScopeCurrent()).toBe(true);
      expect(await loadSavedLogin(route.scope, LOGIN, route.isScopeCurrent)).toBeNull();
      expect(read).not.toHaveBeenCalledWith(`login:${JSON.stringify([previousVault.savedLoginScopeKey(previousScope), LOGIN])}`);
      expect(readAll).not.toHaveBeenCalled();
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      readAll.mockRestore();
      decrypt.mockRestore();
    }

    vi.resetModules();
    const previousBuild = await import('../test/fixtures/savedLogins.1.2.20');
    expect(await previousBuild.loadSavedLogin(previousScope, LOGIN)).toEqual({ login: LOGIN, password: PASSWORD });
  });

  it('clears only tokens when the server URL changed, and keeps accounts, remembered login and vault', async () => {
    configureDeployment(URL_AFTER_UPDATE);
    vi.resetModules();
    const updated = await import('./configuredWebSession');

    expect(updated.ensureConfiguredWebSession()).toBe(false);

    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(SAVED_ACCOUNTS);
    expect(localStorage.getItem('rtx_saved_username')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_last_login')).toBe(LOGIN);
    expect(localStorage.getItem('server_url')).toBe(URL_AFTER_UPDATE);

    expect(await loadSavedLogin(passwordScope(URL_AFTER_UPDATE), LOGIN)).toBeNull();
    expect(await loadSavedLogin(passwordScope(URL_BEFORE_UPDATE), LOGIN))
      .toEqual({ login: LOGIN, password: PASSWORD });
    expect(await loadSavedLogin({ ...passwordScope(URL_AFTER_UPDATE), brokerId: 'broker-b' }, LOGIN)).toBeNull();
  });

  it('keeps the saved accounts and the remembered login when web-tcp routing is rewritten', () => {
    runtimeWindow.rtx5Electron = { platform: 'web-tcp' };
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'desktop',
      BROKER_ID: BROKER,
      API_HOST: window.location.origin,
      WS_HOST: window.location.origin.replace(/^http/, 'ws'),
      DEFAULT_MT5_SERVER: `${BROKER}-Live`,
    };

    expect(reconcileWebTcpRouting()).toBe(true);

    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(SAVED_ACCOUNTS);
    expect(localStorage.getItem('rtx_saved_username')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_last_login')).toBe(LOGIN);
  });

  it('logout clears tokens only and keeps the remembered login and saved accounts', () => {
    localStorage.setItem('rtx_saved_password', 'legacy-plaintext-fixture');

    useAppStore.getState().logout();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(localStorage.getItem('rtx_saved_password')).toBeNull();
    expect(localStorage.getItem('rtx_saved_username')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_last_login')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(SAVED_ACCOUNTS);

    localStorage.setItem('auth_token', 'fixture-access-token');
    localStorage.setItem('refresh_token', 'fixture-refresh-token');
    useAppStore.getState().logout();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('rtx_saved_username')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_last_login')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(SAVED_ACCOUNTS);
  });
});
