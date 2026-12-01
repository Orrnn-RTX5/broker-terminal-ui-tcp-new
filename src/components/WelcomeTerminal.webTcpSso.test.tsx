import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, removeToken } from '../api/client';
import { readStoredActiveAccountLogin, WEB_TERMINAL_SSO_SESSION_KEY } from '../app/session/sessionIdentity';
import { applyBrokerChrome } from '../services/brokerPresentation';
import { getAccountLogin, getCommittedBrokerAccountSessionScope, persistBrokerSessionDiscovery } from '../services/brokerSession';
import { saveLogin } from '../services/savedLogins';
import {
  WEB_TERMINAL_SSO_HANDOFF_KEY,
  WEB_TERMINAL_SSO_PENDING_MESSAGE,
  captureWebTerminalSsoAtStartup,
  hasPendingWebTerminalSso,
  takePendingWebTerminalSso,
} from '../startup/webTerminalSso';
import { WelcomeTerminal, type BrokerServerItem } from './WelcomeTerminal';

// The web-tcp terminal (web-terminal-server) is a desktop backend target pinned to one broker.
// Real Electron builds never start SSO. The directory, health check, exchange
// and saved-login hook are mocked, so no request
// leaves the test.
const runtime = vi.hoisted(() => ({
  login: vi.fn(),
  exchange: vi.fn(),
  persist: vi.fn(),
  loadStore: vi.fn(),
  restoring: false as boolean | undefined,
}));

vi.mock('../hooks/useUiTranslation', () => ({ useUiTranslation: () => (text: string) => text }));
vi.mock('../config/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config/api')>();
  return {
    ...actual,
    BROKER_DISCOVERY_URL: 'https://directory.example.test',
    get API_V2_BASE_URL() { return actual.API_V2_BASE_URL; },
  };
});
vi.mock('../hooks/useSavedLogin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useSavedLogin')>();
  return {
    useSavedLogin: (...args: Parameters<typeof actual.useSavedLogin>) => {
      const login = actual.useSavedLogin(...args);
      return { ...login, restoring: runtime.restoring ?? login.restoring };
    },
  };
});
vi.mock('../startup/loginRuntime', () => ({
  preloadLoginTransportRuntime: async () => ({
    authV2Api: { login: runtime.login, exchangeWebTerminalSso: runtime.exchange },
    persistBrokerSessionDiscovery: runtime.persist,
  }),
  loadAuthenticatedLoginStoreRuntime: () => runtime.loadStore(),
}));
vi.mock('../startup/performanceBudget', () => ({
  beginLoginPerformanceMeasurement: vi.fn(), markAuthenticationAccepted: vi.fn(),
  markAuthenticationRequestStarted: vi.fn(), markPostAuthenticationPhase: vi.fn(),
  scheduleAuthenticatedShellPaintMeasurement: vi.fn(), waitForLoginFeedbackPaint: async () => {},
}));

const TOKEN = 'Xk3_pQ9-vT2bLm8zRw4nYc7hJd1sFg6uAe0iOqN5tKa';
const BROKER_ID = 'test-broker';
const SERVER_URL = 'https://service.example.test';
const TCP_ADDR = '192.0.2.10:4443';
const webTcpBroker: BrokerServerItem = {
  broker_id: BROKER_ID,
  broker_name: 'Test Broker',
  logo_url: '',
  server_url: SERVER_URL,
  tcp_addr: TCP_ADDR,
  active: true,
  enabled: true,
};
const webTcpRuntimeConfig = (): Record<string, unknown> => ({
  CONFIG_SOURCE: 'runtime',
  BACKEND_TARGET: 'desktop',
  BACKEND_MODE: 'desktop',
  BROKER_ID,
  TCP_SERVER_ADDR: '127.0.0.1:4443',
  DEFAULT_MT5_SERVER: 'Configured-Live',
  API_HOST: SERVER_URL,
  API_HOST_EXT: SERVER_URL,
  WS_HOST: 'wss://service.example.test',
});
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

const runtimeWindow = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
const windowBag = () => window as unknown as Record<string, unknown>;
const fetchMock = vi.fn();
let healthStatus = 200;

const serveWebTcpBroker = () => fetchMock.mockImplementation(async (url: string) => {
  if (url.endsWith('/broker/servers')) return json([webTcpBroker]);
  if (url.endsWith('/health')) return json({ status: 'ok' }, healthStatus);
  return json({}, 404);
});

const armLink = () => {
  windowBag()[WEB_TERMINAL_SSO_HANDOFF_KEY] = TOKEN;
  captureWebTerminalSsoAtStartup();
};

const waitForHealthCheck = () => waitFor(() => expect(
  fetchMock.mock.calls.some(([url]) => String(url).endsWith('/health')),
).toBe(true));

const settle = () => act(async () => {
  await new Promise(resolve => setTimeout(resolve, 20));
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', fetchMock);
  healthStatus = 200;
  runtime.restoring = false;
  runtimeWindow.__RTX_RUNTIME_CONFIG__ = webTcpRuntimeConfig();
  windowBag().rtx5Electron = { isDesktop: true, platform: 'web-tcp' };
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
  serveWebTcpBroker();
  runtime.exchange.mockReset().mockResolvedValue({ access_token: 'sso-access-token', account_login: 12345, broker_id: BROKER_ID });
  runtime.login.mockReset();
  runtime.persist.mockReset();
  runtime.loadStore.mockReset().mockResolvedValue({
    useAppStore: { getState: () => ({ setAuthenticated: vi.fn() }) },
  });
});

afterEach(() => {
  delete windowBag()[WEB_TERMINAL_SSO_HANDOFF_KEY];
  takePendingWebTerminalSso();
  delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
  delete windowBag().rtx5Electron;
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  applyBrokerChrome({});
  document.title = '';
});

describe('web-tcp SSO link on the login screen', () => {
  it.each(['password', 'SSO', 'access-only'] as const)('commits the canonical credentials after %s sign-in', async mode => {
    const origin = window.location.origin;
    const accountEndpoint = `${origin}/api/v2/account`;
    const refreshEndpoint = `${origin}/api/v2/auth/refresh`;
    const loginAccess = 'fixture-welcome-access';
    const loginRefresh = 'fixture-welcome-refresh';
    const rotatedAccess = 'fixture-rotated-access';
    const rotatedRefresh = 'fixture-rotated-refresh';
    const withRefresh = mode !== 'access-only';
    const expiry = Date.now() + 120_000;
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...webTcpRuntimeConfig(), API_HOST: origin, API_HOST_EXT: origin, TCP_SERVER_ADDR: TCP_ADDR };
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    for (const [key, value] of Object.entries({
      broker_id: BROKER_ID, server_url: origin, backend_url: origin, rtx_native_credential_target_v1: TCP_ADDR,
      account_login: '54321', auth_token: 'fixture-old-access', refresh_token: 'fixture-old-refresh', token_expires_at: String(expiry),
    })) localStorage.setItem(key, value);
    for (const key of ['auth_token', 'refresh_token', 'token_expires_at', 'account_login']) {
      sessionStorage.setItem(key, localStorage.getItem(key)!);
    }
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/broker/servers')) return json([{ ...webTcpBroker, server_url: origin }]);
      if (url.endsWith('/health')) return json({ status: 'ok' });
      if (url === refreshEndpoint) return json({ access_token: rotatedAccess, refresh_token: rotatedRefresh });
      if (url === accountEndpoint) {
        return new Headers(init?.headers).get('Authorization') === `Bearer ${rotatedAccess}` ? json({ ok: true }) : json({}, 401);
      }
      return json({}, 404);
    });
    const { useAppStore } = await import('../store/useAppStore');
    runtime.loadStore.mockResolvedValue({ useAppStore });
    runtime.persist.mockImplementation(persistBrokerSessionDiscovery);
    const auth = mode === 'SSO' ? runtime.exchange : runtime.login;
    const response = { access_token: loginAccess, account_login: 12345, broker_id: BROKER_ID,
      ...(withRefresh ? { refresh_token: loginRefresh, expires_at: expiry } : { expires_at: 'invalid-expiry' }),
    };
    let finishPasswordLogin: (() => void) | undefined;
    if (mode === 'password') {
      auth.mockImplementation(() => new Promise(resolve => {
        finishPasswordLogin = () => resolve(response);
      }));
    } else {
      auth.mockResolvedValue(response);
    }
    if (mode === 'SSO') armLink();
    else localStorage.setItem(WEB_TERMINAL_SSO_SESSION_KEY, JSON.stringify([BROKER_ID, '54321']));

    const tokenUpdates = vi.fn(() => ({
      accountId: getCommittedBrokerAccountSessionScope().accountId,
      access: localStorage.getItem('auth_token'),
      refresh: localStorage.getItem('refresh_token'),
      expiry: localStorage.getItem('token_expires_at'),
    }));
    const expectOnlyCanonicalCopies = (access: string, refresh?: string) => {
      const values = [TOKEN, loginAccess, loginRefresh, rotatedAccess, rotatedRefresh, 'fixture-old-access', 'fixture-old-refresh'];
      const copies = [localStorage, sessionStorage].map(storage => Object.entries(storage)
        .filter(([, value]) => values.some(token => String(value).includes(token))));
      expect(copies).toEqual([[['auth_token', access], ...(refresh ? [['refresh_token', refresh]] : [])], []]);
    };
    window.addEventListener('auth:token-updated', tokenUpdates);
    try {
      const onLogin = vi.fn();
      render(<WelcomeTerminal onLogin={onLogin} />);
      if (mode !== 'SSO') {
        const login = screen.getByRole('button', { name: 'Login' });
        await waitFor(() => expect(login).toBeEnabled());
        fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '12345' } });
        fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'fixture-password' } });
        fireEvent.submit(login.closest('form')!);
        if (mode === 'password') {
          await waitFor(() => expect(auth).toHaveBeenCalledOnce());
          localStorage.setItem('rtx_saved_username', '67890');
          localStorage.setItem('rtx_last_login', '98765');
          localStorage.setItem('account_login', '54321');
          await act(async () => finishPasswordLogin?.());
        }
      }
      await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
      expect(onLogin).toHaveBeenCalledWith('12345', expect.objectContaining({ accountId: '12345' }));
      expect(getAccountLogin()).toBe(12345);
      expect(tokenUpdates).toHaveBeenCalledOnce();
      expect(tokenUpdates.mock.results[0]?.value).toEqual({
        accountId: '12345', access: loginAccess, refresh: withRefresh ? loginRefresh : null, expiry: withRefresh ? String(expiry) : null,
      });
      expect(sessionStorage.getItem('token_expires_at')).toBeNull();
      expectOnlyCanonicalCopies(loginAccess, withRefresh ? loginRefresh : undefined);
      expect(readStoredActiveAccountLogin()).toBe(mode === 'SSO' ? '12345' : null);
      if (withRefresh) {
        fetchMock.mockClear();
        const result = await Promise.allSettled([apiClient.get('/api/v2/account', { baseUrl: origin, skipDynamicUrl: true })]);
        expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url)).toEqual([refreshEndpoint]);
        expect(result).toEqual([{ status: 'fulfilled', value: { ok: true } }]);
        expect(fetchMock).toHaveBeenCalledWith(refreshEndpoint, expect.objectContaining({
          method: 'POST', body: JSON.stringify({ refresh_token: loginRefresh }),
        }));
        expectOnlyCanonicalCopies(rotatedAccess, rotatedRefresh);
        expect(readStoredActiveAccountLogin()).toBe(mode === 'SSO' ? '12345' : null);
      }
      if (mode === 'password') {
        expect(localStorage.getItem(WEB_TERMINAL_SSO_SESSION_KEY)).toBeNull();
        localStorage.setItem('trading-app-storage', JSON.stringify({ state: { accountId: '67890' } }));
        localStorage.setItem('rtx_saved_username', '98765');
        expect(getAccountLogin()).toBe(67890);
        localStorage.removeItem('trading-app-storage');
        expect(getAccountLogin()).toBe(98765);
      }
    } finally {
      window.removeEventListener('auth:token-updated', tokenUpdates);
      removeToken();
      useAppStore.getState().setAuthenticated(false);
    }
  });

  it.each([` ${BROKER_ID} `, 'other-broker'])('rejects password login with response broker ID %j', async brokerId => {
    runtime.login.mockResolvedValue({ access_token: 'fixture-password-access', account_login: 12345, broker_id: brokerId });
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    const login = screen.getByRole('button', { name: 'Login' });
    await waitFor(() => expect(login).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '12345' } });
    fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'fixture-password' } });
    fireEvent.submit(login.closest('form')!);

    await screen.findByText('The broker did not return the requested account.');
    expect(runtime.login).toHaveBeenCalledOnce();
    expect(runtime.exchange).not.toHaveBeenCalled();
    expect(runtime.loadStore).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('chooses the response account on password login when stored identities disagree, matching base', async () => {
    const origin = window.location.origin;
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...webTcpRuntimeConfig(), API_HOST: origin, API_HOST_EXT: origin, TCP_SERVER_ADDR: TCP_ADDR };
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) return json([{ ...webTcpBroker, server_url: origin }]);
      if (url.endsWith('/health')) return json({ status: 'ok' });
      return json({}, 404);
    });
    const { useAppStore } = await import('../store/useAppStore');
    runtime.loadStore.mockResolvedValue({ useAppStore });
    runtime.persist.mockImplementation(persistBrokerSessionDiscovery);
    localStorage.setItem('broker_id', BROKER_ID);
    localStorage.setItem('account_login', '54321');
    localStorage.setItem(WEB_TERMINAL_SSO_SESSION_KEY, JSON.stringify([BROKER_ID, '54321']));
    localStorage.setItem('rtx_saved_username', '67890');
    localStorage.setItem('rtx_last_login', '98765');
    localStorage.setItem('trading-app-storage', JSON.stringify({ state: { accountId: '44444' } }));
    runtime.login.mockResolvedValue({ access_token: 'fixture-password-access', account_login: 12345, broker_id: BROKER_ID });

    const onLogin = vi.fn();
    try {
      render(<WelcomeTerminal onLogin={onLogin} />);
      const login = screen.getByRole('button', { name: 'Login' });
      await waitFor(() => expect(login).toBeEnabled());
      fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: 'fixture-user' } });
      fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'fixture-password' } });
      fireEvent.submit(login.closest('form')!);

      await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
      expect(onLogin).toHaveBeenCalledWith('12345', expect.objectContaining({ accountId: '12345' }));
      expect(getAccountLogin()).toBe(12345);
      expect(readStoredActiveAccountLogin()).toBeNull();
      expect(localStorage.getItem(WEB_TERMINAL_SSO_SESSION_KEY)).toBeNull();
    } finally {
      removeToken();
      useAppStore.getState().setAuthenticated(false);
    }
  });

  it('never posts a password to the legacy shared URL for a different broker', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) {
        return json([webTcpBroker, { ...webTcpBroker, broker_id: 'other-broker', broker_name: 'Other Broker' }]);
      }
      return json({ status: 'ok' });
    });
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    const login = screen.getByRole('button', { name: 'Login' });
    await waitFor(() => expect(login).toBeEnabled());
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: /Other Broker/ }));
    await waitFor(() => expect(login).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '12345' } });
    fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'fixture-password' } });
    fireEvent.submit(login.closest('form')!);
    await screen.findByText('Sign in with an account for the broker this terminal is connected to.');
    expect(runtime.login).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/tcp-client/switch-broker', expect.anything());
  });

  it.each([SERVER_URL, 'https://previous.service.example.test'])('only fills the vault password at its saved HTTPS endpoint (%s)', async savedUrl => {
    runtime.restoring = undefined;
    await saveLogin({ brokerId: BROKER_ID, serverUrl: savedUrl }, '12345', 'fixture-vault-password');
    localStorage.setItem('rtx_saved_username', '12345');
    runtime.login.mockResolvedValue({ access_token: 'fixture-access', account_login: 12345, broker_id: BROKER_ID });
    render(<WelcomeTerminal onLogin={vi.fn()} />);

    const login = screen.getByRole('button', { name: 'Login' });
    const password = screen.getByLabelText('Password', { selector: 'input' });
    const sameEndpoint = savedUrl === SERVER_URL;
    await waitForHealthCheck();
    await waitFor(() => expect(login).toBeEnabled());
    expect(screen.getByLabelText('Account ID')).toHaveValue('12345');
    expect(password).toHaveValue(sameEndpoint ? 'fixture-vault-password' : '');
    expect(runtime.login).not.toHaveBeenCalled();

    const form = login.closest('form')!;
    if (!sameEndpoint) {
      await act(async () => { fireEvent.submit(form); });
      expect(runtime.login).not.toHaveBeenCalled();
      fireEvent.change(password, { target: { value: 'fixture-interactive-password' } });
    }
    fireEvent.submit(form);
    await waitFor(() => expect(runtime.login).toHaveBeenCalledOnce());
    expect(runtime.login.mock.calls[0][0]).toMatchObject({ password: sameEndpoint ? 'fixture-vault-password' : 'fixture-interactive-password' });
  });

  it.each([
    { name: 'AnimeshFX-Live', caption: 'Broker' },
    { name: 'FXTrust-TCP-Live', caption: 'Broker' },
    { name: 'Desk-Live', caption: 'Broker', lookupAlias: 'desk-live' },
    { name: 'Desk Markets', caption: 'Desk Markets' },
  ])('screens the configured web-tcp label $name before discovery', async ({ name, caption, lookupAlias }) => {
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
      BROKER_NAME: name, DEFAULT_MT5_SERVER: name, BROKER_LOOKUP_ALIAS: lookupAlias,
      BROKER_LOOKUP_ONLY_HANDLES: ['AnimeshFX-Live', 'FXTrust-TCP-Live'],
    });
    let resolveDirectory!: (response: Response) => void;
    const directory = new Promise<Response>(resolve => { resolveDirectory = resolve; });
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? directory : json({}));

    render(<WelcomeTerminal onLogin={vi.fn()} />);

    expect(screen.getByRole('heading', { name: `Sign in to ${caption}` })).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveValue(caption);
    expect(runtimeWindow.__RTX_RUNTIME_CONFIG__!.BROKER_NAME).toBe(name);
    await act(async () => { resolveDirectory(json([webTcpBroker])); });
    expect(screen.getByRole('heading', { name: 'Sign in to Test Broker' })).toBeInTheDocument();
  });

  it('exchanges the link once, with the broker the terminal selected', async () => {
    armLink();
    const onLogin = vi.fn();

    render(<WelcomeTerminal onLogin={onLogin} />);

    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.exchange).toHaveBeenCalledOnce();
    expect(runtime.exchange).toHaveBeenCalledWith(TOKEN, expect.objectContaining({ skipDynamicUrl: true }), BROKER_ID);
    expect(runtime.login).not.toHaveBeenCalled();
    expect(hasPendingWebTerminalSso()).toBe(false);
  });

  it('uses the pinned web-tcp route even when the password form health check fails', async () => {
    healthStatus = 500;
    armLink();
    const onLogin = vi.fn();

    render(<WelcomeTerminal onLogin={onLogin} />);

    expect(screen.getByText(WEB_TERMINAL_SSO_PENDING_MESSAGE)).toBeVisible();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.exchange).toHaveBeenCalledOnce();
    expect(hasPendingWebTerminalSso()).toBe(false);
  });

  it('keeps a pinned exchange current when discovery returns a different form URL', async () => {
    let finishDirectory!: () => void;
    let finishExchange!: () => void;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) {
        await new Promise<void>(resolve => { finishDirectory = resolve; });
        return json([{ ...webTcpBroker, server_url: 'https://directory-broker.example.test' }]);
      }
      if (url.endsWith('/health')) return json({ status: 'ok' });
      return json({}, 404);
    });
    runtime.exchange.mockImplementation(() => new Promise(resolve => {
      finishExchange = () => resolve({ access_token: 'fixture-access', account_login: 12345, broker_id: BROKER_ID });
    }));
    armLink();
    const onLogin = vi.fn();

    render(<WelcomeTerminal onLogin={onLogin} />);

    await waitFor(() => expect(runtime.exchange).toHaveBeenCalledOnce());
    await waitFor(() => expect(finishDirectory).toBeTypeOf('function'));
    await act(async () => finishDirectory());
    await waitForHealthCheck();
    expect(screen.getByText(WEB_TERMINAL_SSO_PENDING_MESSAGE)).toBeVisible();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    await act(async () => finishExchange());

    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.exchange).toHaveBeenCalledOnce();
    expect(hasPendingWebTerminalSso()).toBe(false);
  });

  it('still signs in from the link while a saved-login restore is in flight', async () => {
    runtime.restoring = true;
    armLink();
    const onLogin = vi.fn();

    render(<WelcomeTerminal onLogin={onLogin} />);

    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.exchange).toHaveBeenCalledOnce();
    expect(runtime.exchange.mock.calls[0]?.[0]).toBe(TOKEN);
  });

  it('does not start SSO on a real Electron desktop build', async () => {
    windowBag().rtx5Electron = { isDesktop: true, platform: 'win32' };
    armLink();

    render(<WelcomeTerminal onLogin={vi.fn()} />);

    await waitForHealthCheck();
    await settle();
    expect(runtime.exchange).not.toHaveBeenCalled();
    expect(hasPendingWebTerminalSso()).toBe(true);
  });
});
