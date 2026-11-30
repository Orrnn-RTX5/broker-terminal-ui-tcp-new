import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, removeToken } from '../api/client';
import { applyBrokerChrome } from '../services/brokerPresentation';
import { getCommittedBrokerAccountSessionScope, persistBrokerSessionDiscovery } from '../services/brokerSession';
import { saveLogin } from '../services/savedLogins';
import { beginLoginPerformanceMeasurement } from '../startup/performanceBudget';
import {
  WEB_TERMINAL_SSO_HANDOFF_KEY,
  captureWebTerminalSsoAtStartup,
  hasPendingWebTerminalSso,
  takePendingWebTerminalSso,
} from '../startup/webTerminalSso';
import { WelcomeTerminal, type BrokerServerItem } from './WelcomeTerminal';

// The web-tcp terminal (web-terminal-server) is a desktop backend target pinned to one broker.
// Its broker comes from the desktop directory and its health check. Real Electron builds never
// start SSO. The directory, health check, exchange and saved-login hook are mocked, so no request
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
    auth.mockResolvedValue({ access_token: loginAccess, account_login: 12345, broker_id: BROKER_ID,
      ...(withRefresh ? { refresh_token: loginRefresh, expires_at: expiry } : { expires_at: 'invalid-expiry' }),
    });
    if (mode === 'SSO') armLink();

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
      }
      await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
      expect(tokenUpdates).toHaveBeenCalledOnce();
      expect(tokenUpdates.mock.results[0]?.value).toEqual({
        accountId: '12345', access: loginAccess, refresh: withRefresh ? loginRefresh : null, expiry: withRefresh ? String(expiry) : null,
      });
      expect(sessionStorage.getItem('token_expires_at')).toBeNull();
      expectOnlyCanonicalCopies(loginAccess, withRefresh ? loginRefresh : undefined);
      if (withRefresh) {
        fetchMock.mockClear();
        const result = await Promise.allSettled([apiClient.get('/api/v2/account', { baseUrl: origin, skipDynamicUrl: true })]);
        expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url)).toEqual([refreshEndpoint]);
        expect(result).toEqual([{ status: 'fulfilled', value: { ok: true } }]);
        expect(fetchMock).toHaveBeenCalledWith(refreshEndpoint, expect.objectContaining({
          method: 'POST', body: JSON.stringify({ refresh_token: loginRefresh }),
        }));
        expectOnlyCanonicalCopies(rotatedAccess, rotatedRefresh);
      }
    } finally {
      window.removeEventListener('auth:token-updated', tokenUpdates);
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

  it('does not spend the link while the broker health check has not passed', async () => {
    healthStatus = 500;
    armLink();

    render(<WelcomeTerminal onLogin={vi.fn()} />);

    await waitForHealthCheck();
    await settle();
    expect(runtime.exchange).not.toHaveBeenCalled();
    expect(hasPendingWebTerminalSso()).toBe(true);
  });

  it('keeps the link pending when a broker guard fails, then exchanges it once the guard passes', async () => {
    // The health check is held open so the broker search text can change after the broker is
    // selected and before the check passes. The guard then sees a search text that does not match.
    let releaseHealth: () => void = () => undefined;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) return json([webTcpBroker]);
      if (url.endsWith('/health')) {
        await new Promise<void>(resolve => { releaseHealth = resolve; });
        return json({ status: 'ok' }, 200);
      }
      return json({}, 404);
    });
    armLink();

    render(<WelcomeTerminal onLogin={vi.fn()} />);

    await waitForHealthCheck();
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: 'Another broker' } });
    await act(async () => { releaseHealth(); });
    await settle();

    expect(runtime.exchange).not.toHaveBeenCalled();
    expect(hasPendingWebTerminalSso()).toBe(true);

    // Each guard pass starts with beginLoginPerformanceMeasurement. The failed pass sets loading and
    // error state, which re-renders the form. That must not start another pass while the search text
    // still mismatches, so the count stays at one after a wait.
    const passesAfterFailure = vi.mocked(beginLoginPerformanceMeasurement).mock.calls.length;
    expect(passesAfterFailure).toBe(1);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 200));
    });
    expect(vi.mocked(beginLoginPerformanceMeasurement).mock.calls.length).toBe(passesAfterFailure);
    expect(runtime.exchange).not.toHaveBeenCalled();

    fireEvent.change(search, { target: { value: webTcpBroker.broker_name } });

    await waitFor(() => expect(runtime.exchange).toHaveBeenCalledOnce());
    expect(runtime.exchange).toHaveBeenCalledWith(TOKEN, expect.objectContaining({ skipDynamicUrl: true }), BROKER_ID);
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
