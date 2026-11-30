import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIGURED_WEB_SESSION_KEY, ensureConfiguredWebSession } from './configuredWebSession';
import { onSessionChange } from '../services/brokerSession';

const runtimeWindow = window as Window & {
  __RTX_RUNTIME_CONFIG__?: Record<string, unknown>;
  RUNTIME_CONFIG?: Record<string, unknown>;
  electronAPI?: unknown;
};
const TEST_URL = 'https://fxtrustbrokerbackend.orrnn.com';
const ACHIEVER_URL = 'https://service.achieverfinancials.com';
const configure = (brokerId = 'achiever-financials', apiUrl = ACHIEVER_URL, externalApiUrl = apiUrl) => {
  runtimeWindow.__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'web', BROKER_ID: brokerId, API_HOST: apiUrl,
    API_HOST_EXT: externalApiUrl, BROKER_ALLOWED_ORIGINS: externalApiUrl,
    WS_HOST: apiUrl.replace(/^https:/, 'wss:'), DEFAULT_MT5_SERVER: `${brokerId}-Live` };
};
const storeSession = (brokerId = 'TEST', backendUrl = TEST_URL, marketUrl = backendUrl) => {
  localStorage.setItem('broker_id', brokerId);
  localStorage.setItem('server_url', backendUrl);
  localStorage.setItem('market_api_url', marketUrl);
  localStorage.setItem('auth_token', 'old-access');
  localStorage.setItem('refresh_token', 'old-refresh');
  localStorage.setItem('rtx_last_login', '200001');
  localStorage.setItem('rtx_saved_username', '200001');
  localStorage.setItem('rtx_last_authenticated_broker_id', brokerId);
  localStorage.setItem('feed_broker_id', brokerId);
  sessionStorage.setItem('auth_token', 'session-access');
  sessionStorage.setItem('feed_broker_id', brokerId);
};

describe('configured web broker session ownership', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    delete runtimeWindow.RUNTIME_CONFIG;
    delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
    delete runtimeWindow.electronAPI;
    vi.stubEnv('VITE_BROKER_ID', '');
    configure();
  });
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    delete runtimeWindow.RUNTIME_CONFIG;
    delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
    delete runtimeWindow.electronAPI;
    vi.unstubAllEnvs();
  });

  it('clears TEST credentials before opening Achiever on the same browser origin', () => {
    storeSession();
    localStorage.setItem('feed_url', 'wss://fxtrustbrokerbackend.orrnn.com/ws/feed');
    expect(ensureConfiguredWebSession()).toBe(false);
    for (const key of ['auth_token', 'refresh_token', 'rtx_last_authenticated_broker_id']) {
      expect(localStorage.getItem(key)).toBeNull();
    }
    // The remembered login is not a credential: it stays so the login form remains prefilled.
    expect(localStorage.getItem('rtx_saved_username')).toBe('200001');
    expect(localStorage.getItem('rtx_last_login')).toBe('200001');
    expect(localStorage.getItem('feed_broker_id')).toBe('achiever-financials');
    expect(sessionStorage.getItem('auth_token')).toBeNull();
    expect(sessionStorage.getItem('feed_broker_id')).toBeNull();
    expect(localStorage.getItem('broker_id')).toBe('achiever-financials');
    expect(localStorage.getItem('server_url')).toBe(ACHIEVER_URL);
    expect(localStorage.getItem('feed_url')).toBe('wss://service.achieverfinancials.com/ws/feed');
  });

  it('clears the active-session login identity (account_login) on a deployment change but keeps the remembered login', () => {
    storeSession();
    localStorage.setItem('account_login', '200001');
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('account_login')).toBeNull();
    expect(localStorage.getItem('rtx_saved_username')).toBe('200001');
    expect(localStorage.getItem('rtx_last_login')).toBe('200001');
  });

  it('preserves matching legacy sessions and subsequent same-broker reloads', () => {
    storeSession('achiever-financials', `${ACHIEVER_URL}/`);
    localStorage.setItem('rtx_broker_server', 'Preferred Server Label');
    expect(ensureConfiguredWebSession()).toBe(true);
    expect(ensureConfiguredWebSession()).toBe(true);
    expect(localStorage.getItem('auth_token')).toBe('old-access');
    expect(localStorage.getItem('refresh_token')).toBe('old-refresh');
    expect(localStorage.getItem('rtx_last_login')).toBe('200001');
  });

  it('retains credentials for the canonical backend broker id', () => {
    const gtaUrl = 'https://services.growtradingacademy.com';
    configure('gta_broker', gtaUrl);
    storeSession('gta_broker', gtaUrl);
    expect(ensureConfiguredWebSession()).toBe(true);
    expect(ensureConfiguredWebSession()).toBe(true);
    expect(localStorage.getItem('auth_token')).toBe('old-access');
    expect(localStorage.getItem('broker_id')).toBe('gta_broker');
  });

  it('accepts a matching backend broker id after anonymous initialization', () => {
    const gtaUrl = 'https://services.growtradingacademy.com';
    configure('gta_broker', gtaUrl);
    expect(ensureConfiguredWebSession()).toBe(true);
    storeSession('gta_broker', gtaUrl);
    expect(ensureConfiguredWebSession()).toBe(true);
    expect(localStorage.getItem('auth_token')).toBe('old-access');
  });

  it('rejects a different backend identity even on a matching API host', () => {
    configure('grow-trading-academy', 'https://services.growtradingacademy.com');
    storeSession('gta_broker', 'https://services.growtradingacademy.com');
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('rejects a changed API host even when the broker id stays the same', () => {
    configure('TEST', TEST_URL);
    storeSession();
    expect(ensureConfiguredWebSession()).toBe(true);
    configure('TEST', ACHIEVER_URL);
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('clears both access and refresh tokens when only the configured external API changes', () => {
    const oldExternal = 'https://previous-ext.example';
    const newExternal = 'https://next-ext.example';
    configure('TEST', TEST_URL, oldExternal);
    storeSession('TEST', TEST_URL, oldExternal);
    sessionStorage.setItem('refresh_token', 'session-refresh');
    expect(ensureConfiguredWebSession()).toBe(true);
    configure('TEST', TEST_URL, newExternal);

    expect(ensureConfiguredWebSession()).toBe(false);
    for (const area of [localStorage, sessionStorage]) {
      expect(area.getItem('auth_token')).toBeNull();
      expect(area.getItem('refresh_token')).toBeNull();
    }
    expect(localStorage.getItem('market_api_url')).toBe(newExternal);
    expect(JSON.parse(localStorage.getItem(CONFIGURED_WEB_SESSION_KEY)!)).toMatchObject({
      backendUrl: TEST_URL, externalApiUrl: newExternal, marketApiUrl: newExternal,
    });
  });

  it.each([undefined, 'https://previous-ext.example'])('rejects a legacy fingerprint without matching market ownership (%s)', (previousMarketUrl) => {
    const external = 'https://next-ext.example';
    configure('TEST', TEST_URL, external);
    storeSession();
    localStorage.setItem(CONFIGURED_WEB_SESSION_KEY, JSON.stringify({ brokerId: 'TEST', backendUrl: TEST_URL }));
    if (previousMarketUrl) localStorage.setItem('market_api_url', previousMarketUrl);
    else localStorage.removeItem('market_api_url');

    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
  });

  it('rejects a conflicting persisted market API even when the deployment fingerprint is current', () => {
    configure('TEST', TEST_URL);
    storeSession();
    expect(ensureConfiguredWebSession()).toBe(true);
    sessionStorage.setItem('market_api_url', 'https://unexpected-ext.example');

    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(sessionStorage.getItem('market_api_url')).toBeNull();
  });

  it('rejects a changed broker id even when the API host stays the same', () => {
    configure('TEST', TEST_URL);
    storeSession();
    expect(ensureConfiguredWebSession()).toBe(true);
    configure('another-broker', TEST_URL);
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('rejects another tab overwriting the broker session after deployment was selected', () => {
    expect(ensureConfiguredWebSession()).toBe(true);
    storeSession('TEST', ACHIEVER_URL);
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('clears old credentials before broker transition listeners can observe the new routing', () => {
    storeSession();
    const tokensAtTransition: Array<string | null> = [];
    const unsubscribe = onSessionChange(() => tokensAtTransition.push(localStorage.getItem('auth_token')));
    try {
      expect(ensureConfiguredWebSession()).toBe(false);
      expect(tokensAtTransition.length).toBeGreaterThan(0);
      expect(tokensAtTransition.every((token) => token === null)).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('retains preferences and saved accounts while removing the active persisted account', () => {
    storeSession();
    const savedAccounts = [{ login: 200001, server: 'FX Trust' }];
    localStorage.setItem('trading-app-storage', JSON.stringify({ version: 1, state: {
      accountId: '200001', isAuthenticated: true, authToken: 'legacy-token',
      savedAccounts: [{ ...savedAccounts[0], password: 'legacy-fixture', authSecret: 'legacy-secret-fixture' }],
      timeframe: 'M5', selectedSymbol: 'XAUUSD',
    } }));
    localStorage.setItem('i18nextLng', 'hi');
    localStorage.setItem('rtx5_chart_type', 'candles');
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(JSON.parse(localStorage.getItem('trading-app-storage')!)).toEqual({ version: 1, state: {
      savedAccounts, timeframe: 'M5', selectedSymbol: 'XAUUSD',
    } });
    expect(localStorage.getItem('i18nextLng')).toBe('hi');
    expect(localStorage.getItem('rtx5_chart_type')).toBe('candles');
  });

  it('requires a fresh login for credentials without known broker ownership', () => {
    localStorage.setItem('auth_token', 'unscoped-access');
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('rejects and clears sessions without an explicit configured broker', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { CONFIG_SOURCE: 'deployment' };
    storeSession();
    expect(ensureConfiguredWebSession()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem(CONFIGURED_WEB_SESSION_KEY)).toBeNull();
  });

  it('preserves Electron broker selection even when web runtime configuration exists', () => {
    runtimeWindow.electronAPI = {};
    storeSession();
    expect(ensureConfiguredWebSession()).toBe(true);
    expect(localStorage.getItem('auth_token')).toBe('old-access');
    expect(localStorage.getItem('broker_id')).toBe('TEST');
    expect(localStorage.getItem(CONFIGURED_WEB_SESSION_KEY)).toBeNull();
  });
});
