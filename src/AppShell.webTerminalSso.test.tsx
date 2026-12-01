// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { IDBFactory } from 'fake-indexeddb';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AppShell, { preloadAuthenticatedTerminal } from './AppShell';
import { removeToken } from './api/client';
import { DesktopWindowShell } from './components/layout/DesktopWindowShell';
import { ThemeProvider } from './contexts/ThemeContext';
import { loadSavedLogin } from './services/savedLogins';
import {
  WEB_TERMINAL_SSO_BROKER_WAIT_MS,
  WEB_TERMINAL_SSO_FAILURE_MESSAGES,
  WEB_TERMINAL_SSO_HANDOFF_KEY,
  WEB_TERMINAL_SSO_PENDING_MESSAGE,
  captureWebTerminalSsoAtStartup,
  hasPendingWebTerminalSso,
  takePendingWebTerminalSso,
} from './startup/webTerminalSso';

vi.mock('./hooks/useUiTranslation', () => {
  const translateUi = <T,>(message: T): T => message;
  return { useUiTranslation: () => translateUi, translateUi };
});

vi.mock('./services/savedLogins', async importOriginal => ({
  ...await importOriginal<typeof import('./services/savedLogins')>(),
  loadSavedLogin: vi.fn(async () => null),
}));

const BROKER_ID = 'test-broker';
const TCP_ADDRESS = '127.0.0.1:4443';
const ACCOUNT_ID = 12345;
const SAVED_ACCOUNT_ID = '67890';
const TICKET = 'fixture_sso_ticket_' + '0'.repeat(24);
const ACCESS = 'fixture-access-token';
const REFRESH = 'fixture-refresh-token';
const EXCHANGE = '/api/v2/auth/sso/exchange';
const PASSWORD_LOGIN = '/api/v2/auth/login';
const STREAM = '/__rtx5_binary_stream';
const SUBSCRIBE = '/__rtx5_binary_account_sub';
const TCP_STATUS = '/api/tcp-client/status';
const accountSummary = (accountId: number | string) => `/api/v2/account/${accountId}`;
const windowBag = window as unknown as Record<string, unknown>;
const TERMINAL_SELECTOR = '[data-rtx-authenticated-shell="true"]';
const inlineSso = readFileSync('index.html', 'utf8')
  .match(/<script>([\s\S]*?takeWebTerminalSsoFragment[\s\S]*?)<\/script>/)?.[1];

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
});
const session = () => json({
  access_token: ACCESS, refresh_token: REFRESH, expires_in: 600, account_login: ACCOUNT_ID, broker_id: BROKER_ID,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
};

class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const broker = () => ({
  broker_id: BROKER_ID,
  broker_name: 'Fixture Broker',
  active: true,
  enabled: true,
  tcp_addr: TCP_ADDRESS,
  server_url: window.location.origin,
});

const configureRuntime = (webTcp: boolean, pinned = true) => {
  windowBag.__RTX_RUNTIME_CONFIG__ = {
    CONFIG_SOURCE: 'runtime',
    BACKEND_TARGET: webTcp ? 'desktop' : 'web',
    BACKEND_MODE: webTcp ? 'desktop' : 'web',
    LOCAL_BACKEND: webTcp ? 'true' : 'false',
    ...(pinned && { BROKER_ID }),
    DISCOVERY_BASE_URL: window.location.origin,
    API_HOST: window.location.origin,
    API_HOST_EXT: window.location.origin,
    WS_HOST: window.location.origin.replace(/^http/, 'ws'),
    DEFAULT_MT5_SERVER: 'Fixture Broker',
    ...(webTcp && { TCP_SERVER_ADDR: TCP_ADDRESS }),
  };
  if (webTcp) {
    windowBag.rtx5Electron = { isDesktop: true, platform: 'web-tcp' };
    windowBag.__RTX5_TCP_STATUS__ = { ...broker(), target_tcp: TCP_ADDRESS, connected: true };
  }
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
};

const openLink = (ticket = TICKET) => {
  if (!inlineSso) throw new Error('Missing SSO startup script');
  window.history.replaceState(null, '', `/?lang=en#token=${ticket}`);
  new Function('window', inlineSso)(window);
  captureWebTerminalSsoAtStartup();
  expect(window.location.search).toBe('?lang=en');
  expect(window.location.hash).toBe('');
  expect(windowBag).not.toHaveProperty(WEB_TERMINAL_SSO_HANDOFF_KEY);
};

const fetchFixture = (
  exchange: () => Response | Promise<Response> = session,
  directory: () => Response | Promise<Response> = () => json([broker()]),
  health: () => Response | Promise<Response> = () => json({ status: 'ok' }),
) => vi.fn(
  async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, window.location.origin);
    if (pathname === EXCHANGE) return exchange();
    if (pathname === PASSWORD_LOGIN) return session();
    if (pathname.endsWith('/broker/servers')) return directory();
    if (pathname.endsWith('/health') || pathname === '/api/v2/time') return health();
    if (pathname === accountSummary(ACCOUNT_ID)) return json({ id: String(ACCOUNT_ID) });
    if (pathname === accountSummary(SAVED_ACCOUNT_ID)) return json({}, 403);
    if (pathname === TCP_STATUS) return json({ ...broker(), target_tcp: TCP_ADDRESS, connected: true, rtt_ms: 3 });
    if (pathname === SUBSCRIBE) return new Response(null);
    if (pathname === STREAM) {
      return new Response(new ReadableStream({
        start(controller) {
          if (init?.signal?.aborted) controller.close();
          else init?.signal?.addEventListener('abort', () => controller.close(), { once: true });
        },
      }));
    }
    return json([]);
  },
);

const requestsTo = (fetchMock: ReturnType<typeof fetchFixture>, path: string) =>
  fetchMock.mock.calls.filter(([url]) => new URL(url, window.location.origin).pathname === path);

const renderShell = () => render(
  <StrictMode><ThemeProvider><DesktopWindowShell><AppShell /></DesktopWindowShell></ThemeProvider></StrictMode>,
);

const expectPendingHandoff = () => {
  expect(screen.getByText(WEB_TERMINAL_SSO_PENDING_MESSAGE)).toBeVisible();
  expect(document.querySelector('[data-terminal-loading-message-visible="true"]')).toBeInTheDocument();
  expect(document.querySelector('[data-rtx-login-form]')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Account ID')).not.toBeInTheDocument();
  expect(screen.queryByText('Loading broker servers...')).not.toBeInTheDocument();
};

const expectAuthenticated = async () => {
  await act(async () => { await preloadAuthenticatedTerminal(); });
  await waitFor(() => {
    const loginError = document.querySelector('.rtx-login-error')?.textContent;
    expect(loginError).toBeUndefined();
    expect(document.querySelector(TERMINAL_SELECTOR)).toBeInTheDocument();
  }, { timeout: 10_000 });
  expect(document.querySelector('.rtx-login-overlay')).not.toBeInTheDocument();
};

const expectWebTcpConnection = async (fetchMock: ReturnType<typeof fetchFixture>) => {
  await waitFor(() => {
    expect(requestsTo(fetchMock, STREAM)).not.toHaveLength(0);
    expect(requestsTo(fetchMock, SUBSCRIBE).some(([, init]) => {
      const body = init?.body;
      if (!ArrayBuffer.isView(body) && !(body instanceof ArrayBuffer)) return false;
      const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      return bytes.length >= 10
        && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigInt64(0, true) === BigInt(ACCOUNT_ID)
        && new TextDecoder().decode(bytes.subarray(10)) === ACCESS;
    })).toBe(true);
  }, { timeout: 10_000 });

  // The authenticated connection menu refreshes the native status on demand.
  const statusRequestsBeforeOpening = requestsTo(fetchMock, TCP_STATUS).length;
  fireEvent.click(screen.getByTitle('Click for connection details'));
  fireEvent.click(screen.getByRole('button', { name: /^Check OTA Update/ }));
  await waitFor(() => expect(requestsTo(fetchMock, TCP_STATUS)).toHaveLength(statusRequestsBeforeOpening + 1));
};

const expectCanonicalTokens = () => {
  const matches = [localStorage, sessionStorage].map(storage => Object.entries(storage)
    .filter(([, value]) => [TICKET, ACCESS, REFRESH].some(token => String(value).includes(token))));
  expect(matches).toEqual([[['auth_token', ACCESS], ['refresh_token', REFRESH]], []]);
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('ResizeObserver', NoopObserver);
  vi.stubGlobal('IntersectionObserver', NoopObserver);
  vi.stubGlobal('Audio', class {
    play() { return Promise.resolve(); }
  });
  vi.stubGlobal('WebSocket', class {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    readonly readyState = 0;
    addEventListener() {}
    removeEventListener() {}
    close() {}
  });
  vi.mocked(loadSavedLogin).mockReset().mockResolvedValue(null);
});

afterEach(async () => {
  vi.useRealTimers();
  cleanup();
  document.documentElement.removeAttribute('data-rtx-boot-brand');
  const { useAppStore } = await import('./store/useAppStore');
  removeToken();
  useAppStore.getState().setAuthenticated(false);
  takePendingWebTerminalSso();
  delete windowBag.__RTX_RUNTIME_CONFIG__;
  delete windowBag.__RTX5_RUNTIME_CONFIG__;
  delete windowBag.rtx5Electron;
  delete windowBag.__RTX5_TCP_STATUS__;
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
  const { binaryTcpMarketStream } = await import('./services/binaryTcpMarketStream');
  binaryTcpMarketStream.forceReconnect();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('web-terminal SSO startup', () => {
  it('opens the pinned web-tcp terminal while broker discovery stalls without prefilling saved credentials', async () => {
    configureRuntime(true);
    localStorage.setItem('rtx_saved_username', SAVED_ACCOUNT_ID);
    vi.mocked(loadSavedLogin).mockResolvedValue({ login: SAVED_ACCOUNT_ID, password: 'fixture-vault-password' });
    openLink();
    const exchange = deferred<Response>();
    const directory = deferred<Response>();
    const fetchMock = fetchFixture(() => exchange.promise, () => directory.promise);
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expectPendingHandoff();
    await waitFor(() => expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1), { timeout: 10_000 });
    expectPendingHandoff();
    expect(loadSavedLogin).not.toHaveBeenCalled();
    const [[url, request]] = requestsTo(fetchMock, EXCHANGE);
    expect(new URL(url, window.location.origin).origin).toBe(window.location.origin);
    expect(new URL(url, window.location.origin).search).toBe('');
    expect(request?.method).toBe('POST');
    expect(JSON.parse(String(request?.body))).toEqual({ token: TICKET, broker_id: BROKER_ID });

    await act(async () => exchange.resolve(session()));

    await expectAuthenticated();
    await expectWebTcpConnection(fetchMock);
    expect(loadSavedLogin).not.toHaveBeenCalled();
    expect(localStorage.getItem('rtx_saved_username')).toBe(SAVED_ACCOUNT_ID);
    expect(localStorage.getItem('account_login')).toBe(String(ACCOUNT_ID));
    expect(requestsTo(fetchMock, PASSWORD_LOGIN)).toHaveLength(0);
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1);
    expect(hasPendingWebTerminalSso()).toBe(false);
    expectCanonicalTokens();
    await act(async () => directory.resolve(json([broker()])));
  }, 20_000);

  it.each([false, true])('keeps non-SSO startup unchanged without an SSO ticket (web-tcp=%s)', async webTcp => {
    configureRuntime(webTcp);
    const fetchMock = fetchFixture();
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    await waitFor(() => expect(document.querySelector('[data-rtx-guest-shell="true"]')).toBeInTheDocument(), { timeout: 10_000 });
    expect(screen.queryByText(WEB_TERMINAL_SSO_PENDING_MESSAGE)).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
  }, 15_000);

  it.each([undefined, 'Fixture Markets'])('renders the RTX5 platform brand on the signing-in screen and never a boot brand attribute (%j)', async configuredBrand => {
    configureRuntime(false);
    if (configuredBrand) document.documentElement.setAttribute('data-rtx-boot-brand', configuredBrand);
    openLink();
    const exchange = deferred<Response>();
    const fetchMock = fetchFixture(() => exchange.promise);
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expectPendingHandoff();
    expect(screen.getByText('RTX5')).toBeInTheDocument();
    if (configuredBrand) expect(screen.queryByText(configuredBrand)).not.toBeInTheDocument();
    await act(async () => exchange.resolve(session()));
    await expectAuthenticated();
  }, 15_000);

  it.each([
    { failure: 'HTTP 401', status: 401 },
    { failure: 'HTTP 403', status: 403 },
    { failure: 'HTTP 502', status: 502 },
    { failure: 'missing account', status: 200, identity: {} },
    { failure: 'wrong broker', status: 200,
      identity: { account_login: ACCOUNT_ID, broker_id: 'other-broker' } },
    { failure: 'malformed access token', status: 200,
      identity: { account_login: ACCOUNT_ID, access_token: 123 } },
  ])('shows the expired link screen with a return action after exchange failure ($failure)', async ({ status, identity }) => {
    configureRuntime(true);
    openLink();
    localStorage.setItem('rtx_saved_username', SAVED_ACCOUNT_ID);
    const serverMessage = `fixture-private-response ${TICKET}`;
    const fetchMock = fetchFixture(() => json(status === 200
      ? { access_token: ACCESS, broker_id: BROKER_ID, ...identity }
      : { error: { message: serverMessage } }, status));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = renderShell();

    expect(await screen.findByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired, undefined, { timeout: 10_000 })).toBeVisible();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(document.querySelector(TERMINAL_SELECTOR)).not.toBeInTheDocument();
    expect(document.querySelector('[data-rtx-login-form]')).not.toBeInTheDocument();
    expect(loadSavedLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Login' })).toBeEnabled());
    expect(screen.getByLabelText('Account ID')).toHaveValue(SAVED_ACCOUNT_ID);
    await waitFor(() => expect(loadSavedLogin).toHaveBeenCalled());
    expect(hasPendingWebTerminalSso()).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1);
    expect(requestsTo(fetchMock, PASSWORD_LOGIN)).toHaveLength(0);
    expect(window.location.hash).toBe('');

    unmount();
    captureWebTerminalSsoAtStartup();
    renderShell();
    await waitFor(() => expect(document.querySelector('[data-rtx-guest-shell="true"]')).toBeInTheDocument(), { timeout: 10_000 });
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1);
  }, 20_000);

  it('offers a return to sign in for a malformed ticket without posting it', async () => {
    configureRuntime(true);
    openLink('malformed-fixture');
    const fetchMock = fetchFixture();
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    await screen.findByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired);
    expect(document.querySelector('[data-rtx-login-form]')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('still signs in with a password from the web-tcp login form after a rejected link', async () => {
    configureRuntime(true);
    openLink();
    const fetchMock = fetchFixture(() => json({}, 401));
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expect(await screen.findByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired, undefined, { timeout: 10_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    const login = screen.getByRole('button', { name: 'Login' });
    await waitFor(() => expect(login).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: String(ACCOUNT_ID) } });
    fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'fixture-password' } });
    fireEvent.submit(login.closest('form')!);

    await expectAuthenticated();
    await expectWebTcpConnection(fetchMock);
    expect(requestsTo(fetchMock, PASSWORD_LOGIN)).toHaveLength(1);
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1);
    expectCanonicalTokens();
  }, 20_000);

  it('shows the pending handoff and then opens the signed-in terminal on plain web', async () => {
    configureRuntime(false);
    openLink();
    const exchange = deferred<Response>();
    const directory = deferred<Response>();
    const fetchMock = fetchFixture(() => exchange.promise, () => directory.promise);
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expectPendingHandoff();
    await waitFor(() => expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1));
    expectPendingHandoff();
    await act(async () => exchange.resolve(session()));
    await expectAuthenticated();
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1);
    expect(requestsTo(fetchMock, PASSWORD_LOGIN)).toHaveLength(0);
    expectCanonicalTokens();
    await act(async () => directory.resolve(json([broker()])));
  }, 15_000);

  it('returns to the plain web login form after exchange failure', async () => {
    configureRuntime(false);
    openLink();
    const fetchMock = fetchFixture(() => json({}, 502));
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expectPendingHandoff();
    await screen.findByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired);
    expect(document.querySelector('[data-rtx-login-form]')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1);
  });

  it('waits for discovery and health without a runtime pin and exchanges on the acknowledged web-tcp route', async () => {
    configureRuntime(true, false);
    windowBag.__RTX5_RUNTIME_CONFIG__ = { BROKER_ID, TCP_SERVER_ADDR: TCP_ADDRESS };
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    openLink();
    const directory = deferred<Response>();
    const health = deferred<Response>();
    const fetchMock = fetchFixture(session, () => directory.promise, () => health.promise);
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/broker/servers'))).toBe(true));
    expectPendingHandoff();
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    await act(async () => directory.resolve(json([broker()])));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/health'))).toBe(true));
    expectPendingHandoff();
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    await act(async () => health.resolve(json({ status: 'ok' })));

    await waitFor(() => expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(1));
    const [[url, request]] = requestsTo(fetchMock, EXCHANGE);
    expect(new URL(url, window.location.origin).origin).toBe(window.location.origin);
    expect(JSON.parse(String(request?.body))).toEqual({ token: TICKET, broker_id: BROKER_ID });
    expect(new Headers(request?.headers).get('X-RTX5-Expected-Broker')).toBe(BROKER_ID);
    expect(new Headers(request?.headers).get('X-RTX5-Expected-TCP')).toBe(TCP_ADDRESS);
    await expectAuthenticated();
    expectCanonicalTokens();
  }, 15_000);

  it('returns to sign in when web-tcp discovery cannot verify a native broker route', async () => {
    configureRuntime(true, false);
    openLink();
    const fetchMock = fetchFixture();
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expectPendingHandoff();
    await screen.findByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired);
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument();
  });

  it('returns to sign in when unpinned web-tcp broker list fails', async () => {
    configureRuntime(true, false);
    windowBag.__RTX5_RUNTIME_CONFIG__ = { BROKER_ID, TCP_SERVER_ADDR: TCP_ADDRESS };
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    openLink();
    const fetchMock = fetchFixture(session, () => json({}, 500));
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expectPendingHandoff();
    expect(await screen.findByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired)).toBeVisible();
    expect(document.querySelector('[data-rtx-login-form]')).not.toBeInTheDocument();
    expect(hasPendingWebTerminalSso()).toBe(false);
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument();
  });

  it('returns to sign in when unpinned web-tcp health check fails', async () => {
    configureRuntime(true, false);
    windowBag.__RTX5_RUNTIME_CONFIG__ = { BROKER_ID, TCP_SERVER_ADDR: TCP_ADDRESS };
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    openLink();
    const fetchMock = fetchFixture(session, () => json([broker()]), () => json({ status: 'offline' }, 500));
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    expectPendingHandoff();
    expect(await screen.findByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired)).toBeVisible();
    expect(document.querySelector('[data-rtx-login-form]')).not.toBeInTheDocument();
    expect(hasPendingWebTerminalSso()).toBe(false);
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument();
  });

  it.each(['directory', 'health'] as const)('expires the pending handoff after ~15s when unpinned web-tcp %s never resolves', async stalledGuard => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    configureRuntime(true, false);
    windowBag.__RTX5_RUNTIME_CONFIG__ = { BROKER_ID, TCP_SERVER_ADDR: TCP_ADDRESS };
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    openLink();
    const directory = deferred<Response>();
    const health = deferred<Response>();
    const fetchMock = fetchFixture(
      session,
      stalledGuard === 'directory' ? () => directory.promise : () => json([broker()]),
      stalledGuard === 'health' ? () => health.promise : () => json({ status: 'ok' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderShell();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expectPendingHandoff();
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });
    expectPendingHandoff();
    await act(async () => { await vi.advanceTimersByTimeAsync(WEB_TERMINAL_SSO_BROKER_WAIT_MS - 7_100); });
    expect(screen.getByText(WEB_TERMINAL_SSO_FAILURE_MESSAGES.expired)).toBeVisible();
    expect(document.querySelector('[data-rtx-login-form]')).not.toBeInTheDocument();
    expect(hasPendingWebTerminalSso()).toBe(false);
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    await act(async () => {
      directory.resolve(json([broker()]));
      health.resolve(json({ status: 'ok' }));
    });
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
  });

  it('restores the committed account instead of the remembered form account on a fresh mount', async () => {
    configureRuntime(true);
    openLink();
    const fetchMock = fetchFixture();
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem('rtx_saved_username', SAVED_ACCOUNT_ID);

    const { unmount } = renderShell();
    await expectAuthenticated();
    expect(localStorage.getItem('rtx_saved_username')).toBe(SAVED_ACCOUNT_ID);
    expect(localStorage.getItem('account_login')).toBe(String(ACCOUNT_ID));

    unmount();
    const { useAppStore } = await import('./store/useAppStore');
    useAppStore.getState().setAuthenticated(false);
    fetchMock.mockClear();
    renderShell();

    await expectAuthenticated();
    expect(requestsTo(fetchMock, accountSummary(ACCOUNT_ID))).not.toHaveLength(0);
    expect(requestsTo(fetchMock, accountSummary(SAVED_ACCOUNT_ID))).toHaveLength(0);
    expect(requestsTo(fetchMock, EXCHANGE)).toHaveLength(0);
    expect(requestsTo(fetchMock, PASSWORD_LOGIN)).toHaveLength(0);
  }, 20_000);
});
