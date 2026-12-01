import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { webcrypto } from 'node:crypto';
import { useState } from 'react';
import { IDBFactory } from 'fake-indexeddb';
import { loadSavedLogin, saveLogin } from '../services/savedLogins';
import * as savedLogins from '../services/savedLogins';
import { markAuthenticationAccepted } from '../startup/performanceBudget';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyBrokerChrome } from '../services/brokerPresentation';
import { desktopPipelineSuspended, getDesktopTcpRoute, switchDesktopTcpBroker } from '../services/desktopBrokerRouting';
import { LAST_AUTHENTICATED_BROKER_ID_KEY, WelcomeTerminal, type BrokerServerItem } from './WelcomeTerminal';
import { failVaultOpen } from '../test/fixtures/savedLoginVaultKeys';
import { ToastContainer } from './notifications/Toast';
import { useNotifications } from '../hooks/useNotifications';
import { useTerminalToastStore } from '../store/useTerminalToastStore';
import { useAppStore } from '../store/useAppStore';
import { persistBrokerSessionDiscovery } from '../services/brokerSession';

const runtime = vi.hoisted(() => ({
  login: vi.fn(), persist: vi.fn(), setAuthenticated: vi.fn(), loadStore: vi.fn(),
}));
const runtimeWindow = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
vi.mock('../hooks/useUiTranslation', () => ({ useUiTranslation: () => (text: string) => text }));
vi.mock('../config/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../config/api')>(),
  BROKER_DISCOVERY_URL: 'https://directory.example.test',
}));
vi.mock('../startup/loginRuntime', () => ({
  preloadLoginTransportRuntime: async () => ({ authV2Api: { login: runtime.login }, persistBrokerSessionDiscovery: runtime.persist }),
  loadAuthenticatedLoginStoreRuntime: () => runtime.loadStore(),
}));
vi.mock('../startup/performanceBudget', () => ({
  beginLoginPerformanceMeasurement: vi.fn(), markAuthenticationAccepted: vi.fn(),
  markAuthenticationRequestStarted: vi.fn(), markPostAuthenticationPhase: vi.fn(),
  scheduleAuthenticatedShellPaintMeasurement: vi.fn(), waitForLoginFeedbackPaint: async () => {},
}));

const achiever: BrokerServerItem = {
  broker_id: 'achiever-financials', broker_name: 'Achiever Financials', logo_url: '',
  server_url: 'https://service.achieverfinancials.com', active: true, enabled: true,
  server_ip: '192.0.2.1', server_port: 8091,
};
const gta: BrokerServerItem = {
  broker_id: 'gta_broker', broker_name: 'Grow Trading Academy', logo_url: '', login_hero_url: 'https://cdn.example/gta-hero.webp',
  server_url: 'https://services.growtradingacademy.com', active: true, enabled: true,
};
const myprop: BrokerServerItem = {
  broker_id: 'myprop-trade', broker_name: 'MyProp', logo_url: '', login_hero_url: 'https://cdn.example/myprop-hero.webp',
  server_url: 'https://services.myprop.test', active: true, enabled: true,
};
const nexa: BrokerServerItem = {
  broker_id: 'nexa-routing', broker_name: 'Nexa', logo_url: 'https://directory.example.test/nexa.ico',
  server_url: 'https://nexa.orrnn.com', active: true, enabled: true,
};
const directory = [achiever, gta, myprop, nexa];
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const pending = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};
const fetchMock = vi.fn();
const loginButton = () => screen.getByRole('button', { name: 'Login' });
const selectBroker = (name: string | RegExp) => {
  if (!screen.queryByRole('option', { name })) fireEvent.click(screen.getByRole('combobox'));
  fireEvent.click(screen.getByRole('option', { name }));
};
const fillCredentials = (login = '12345') => {
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: login } });
  fireEvent.change(screen.getByLabelText('Password', { selector: 'input' }), { target: { value: 'test-password' } });
};
const submit = () => fireEvent.submit(loginButton().closest('form')!);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  runtimeWindow.__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'desktop', BROKER_ID: achiever.broker_id, API_HOST: achiever.server_url };
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    if (url.endsWith('/broker/servers')) return json(directory);
    if (url === `${nexa.server_url}/api/v2/broker/config?broker_id=${nexa.broker_id}`) {
      return json({ theme_color: '#6D4AFF' });
    }
    return json({ status: 'ok' });
  });
  vi.stubGlobal('fetch', fetchMock);
  runtime.login.mockReset().mockResolvedValue({ access_token: 'test-token', account_login: 12345 });
  runtime.loadStore.mockReset().mockResolvedValue({ useAppStore: { getState: () => ({ setAuthenticated: runtime.setAuthenticated }) } });
});

afterEach(() => {
  vi.restoreAllMocks();
  useTerminalToastStore.setState({ toasts: [], owner: null });
  if (useAppStore.getState().isAuthenticated) useAppStore.getState().logout();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
  window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
  applyBrokerChrome({});
  document.title = '';
});

describe('desktop broker directory login', () => {
  it('renders only the platform title as the accessible heading without a selection', async () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'desktop' };
    fetchMock.mockResolvedValue(json([]));
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('No available broker servers.');
    const heading = screen.getByRole('heading', { name: 'RTX5 Terminal 64-Bit' });
    expect(heading).toHaveTextContent(/^RTX5 Terminal 64-Bit$/);
    expect(heading.querySelector('[data-rtx-login-title-brand]')).toBeNull();
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
  });

  it('shows configured branding while discovery is pending', async () => {
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
      BROKER_NAME: 'Configured Broker', DEFAULT_MT5_SERVER: 'Configured-Live',
      WS_HOST: 'wss://service.achieverfinancials.com',
    });
    const directoryResponse = pending<Response>();
    fetchMock.mockReturnValue(directoryResponse.promise);
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Sign in to Configured Broker' })).toBeInTheDocument();
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
    await act(async () => directoryResponse.resolve(json([])));
  });

  it.each([
    { source: 'matching runtime configuration', configured: true, cacheOwner: achiever.broker_id, cacheEndpoint: achiever.server_url, expected: 'Configured Markets' },
    { source: 'matching screened cache', configured: false, cacheOwner: achiever.broker_id, cacheEndpoint: achiever.server_url, expected: 'Cached Markets' },
    { source: 'case-distinct cache owner', configured: false, cacheOwner: achiever.broker_id.toUpperCase(), cacheEndpoint: achiever.server_url, expected: 'Broker' },
    { source: 'different cache endpoint', configured: false, cacheOwner: achiever.broker_id, cacheEndpoint: `${achiever.server_url}/other`, expected: 'Broker' },
    { source: 'legacy cache without an endpoint', configured: false, cacheOwner: achiever.broker_id, cacheEndpoint: undefined, expected: 'Broker' },
    { source: 'new exclusions for the matching cache', configured: false, cacheOwner: achiever.broker_id, cacheEndpoint: achiever.server_url, expected: 'Broker', exclusions: ['Cached Markets'] },
  ])('renders $source during authenticated desktop preselection', async ({ configured, cacheOwner, cacheEndpoint, expected, exclusions }) => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = configured ? {
      BACKEND_TARGET: 'desktop', BROKER_ID: achiever.broker_id, API_HOST: achiever.server_url,
      WS_HOST: achiever.server_url!.replace(/^https:/, 'wss:'), BROKER_NAME: 'Configured Markets',
      DEFAULT_MT5_SERVER: 'Configured Markets',
    } : { BACKEND_TARGET: 'desktop', BROKER_LOOKUP_ONLY_HANDLES: exclusions };
    localStorage.setItem('broker_id', achiever.broker_id);
    localStorage.setItem('server_url', achiever.server_url!);
    localStorage.setItem(LAST_AUTHENTICATED_BROKER_ID_KEY, achiever.broker_id);
    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify({
      version: 1, brokerId: cacheOwner, brokerName: 'Old Raw Label', displayName: 'Cached Markets', serverUrl: cacheEndpoint,
    }));
    const directoryResponse = pending<Response>();
    fetchMock.mockReturnValue(directoryResponse.promise);

    const view = render(<WelcomeTerminal onLogin={vi.fn()} />);
    expect(screen.getByRole('combobox')).toHaveValue(expected);
    expect(screen.getByRole('heading', { name: `Sign in to ${expected}` })).toBeInTheDocument();
    expect(view.container.querySelector('.rtx-login-broker-identity strong')).toHaveTextContent(expected);
    expect(screen.getByTitle(expected)).toHaveTextContent(expected);
    await act(async () => directoryResponse.resolve(json([])));
  });

  it('keeps the display name when TCP runtime mirrors it into the default server', async () => {
    const alias = 'Configured Markets Alias';
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
      BROKER_NAME: alias, DEFAULT_MT5_SERVER: alias, WS_HOST: 'wss://service.achieverfinancials.com',
    });
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers')
      ? json([{ ...achiever, broker_name: alias }, { ...gta, broker_name: alias }]) : json({}));
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());

    const picker = screen.getByRole('combobox');
    expect(picker).toHaveValue(alias);
    expect(screen.getByRole('heading', { name: `Sign in to ${alias}` })).toBeInTheDocument();
    fireEvent.click(picker);
    expect(screen.getAllByRole('option', { name: alias }).map(option => option.getAttribute('aria-selected')))
      .toEqual(['true', 'false']);
  });

  it('suppresses a configured feed ID even when the fallback selection has no feed field', async () => {
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
      BROKER_NAME: 'fixture-feed', FEED_BROKER_ID: 'fixture-feed', DEFAULT_MT5_SERVER: 'fixture-feed',
      WS_HOST: 'wss://service.achieverfinancials.com',
    });
    const directoryResponse = pending<Response>();
    fetchMock.mockReturnValue(directoryResponse.promise);
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    try {
      expect(screen.getByRole('heading', { name: 'Sign in to Broker' })).toBeInTheDocument();
    } finally {
      await act(async () => directoryResponse.resolve(json([])));
    }
  });

  it('keeps Login enabled for a typed broker name after the same endpoint is renamed in the directory', async () => {
    const broker = { ...achiever, tcp_addr: '192.0.2.15:4443' };
    const renamed = { ...broker, broker_name: 'Renamed Markets' };
    const refreshed = pending<Response>();
    let refresh = false;
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, { TCP_SERVER_ADDR: '192.0.2.1:4443', TCP_ROUTE_GENERATION: 1 });
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) return refresh ? refreshed.promise : json([broker]);
      if (url === '/api/tcp-client/switch-broker') {
        return json({ broker_id: broker.broker_id, broker_name: broker.broker_name, tcp_addr: broker.tcp_addr, route_generation: 2 });
      }
      return json({});
    });

    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    const picker = screen.getByRole('combobox');
    expect(picker).toHaveValue(`${broker.broker_name} (${broker.tcp_addr})`);
    fireEvent.input(picker, { target: { value: broker.broker_name } });
    expect(loginButton()).toBeEnabled();

    refresh = true;
    fireEvent.click(picker);
    await act(async () => refreshed.resolve(json([renamed])));
    expect(screen.getByRole('option', { name: /Renamed Markets/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: `Sign in to ${broker.broker_name}` })).toBeInTheDocument();
    expect(picker).toHaveValue(broker.broker_name);
    expect(loginButton()).toBeEnabled();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/health'))).toHaveLength(1);

    fillCredentials();
    fireEvent.click(loginButton());
    await waitFor(() => expect(runtime.login).toHaveBeenCalledWith(
      expect.objectContaining({ broker_id: broker.broker_id }),
      expect.objectContaining({ baseUrl: `${broker.server_url}/api/v2`, skipDynamicUrl: true }),
    ));
    await waitFor(() => expect(runtime.persist).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ captionBrokerName: broker.broker_name }),
    ));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/switch-broker')).at(-1)).toEqual([
      '/api/tcp-client/switch-broker', expect.objectContaining({
        body: JSON.stringify({ broker_id: broker.broker_id, broker_name: broker.broker_name, tcp_addr: broker.tcp_addr }),
      }),
    ]);
  });

  it('uses Broker for an unnamed runtime configuration and unnamed directory row', async () => {
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, { WS_HOST: 'wss://service.achieverfinancials.com' });
    const unnamed = { broker_id: achiever.broker_id, server_url: achiever.server_url };
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? json([unnamed]) : json({}));
    const view = render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('heading', { name: 'Sign in to Broker' })).toBeInTheDocument();
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
    expect(view.container).not.toHaveTextContent(achiever.broker_id);
  });

  it('masks the fallback lookup alias in the heading, selected server and directory option', async () => {
    const alias = 'Legacy Trading-Live';
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
      WS_HOST: 'wss://service.achieverfinancials.com',
      BROKER_NAME: alias, DEFAULT_MT5_SERVER: alias, BROKER_LOOKUP_ALIAS: alias,
    });
    const row = { ...achiever, broker_name: alias, name: alias, server: alias, lookup_alias: alias, display_server: 'Broker' };
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? json([row]) : json({}));
    render(<WelcomeTerminal onLogin={vi.fn()} />);

    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('heading', { name: 'Sign in to Broker' })).toBeInTheDocument();
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
    const picker = screen.getByRole('combobox');
    expect(picker).toHaveValue('Broker');
    fireEvent.input(picker, { target: { value: alias } });
    expect(screen.getByRole('option', { name: 'Broker' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: alias })).not.toBeInTheDocument();
  });

  it.each([true, false])('screens the assembled server caption when registered as a lookup handle (%s)', async registered => {
    const brokerName = registered ? 'Fixture Registered Clearing' : 'Fixture Public Clearing';
    const tcpAddr = '192.0.2.18:4443';
    const composed = `${brokerName} (${tcpAddr})`;
    const row = { ...achiever, broker_name: brokerName, tcp_addr: tcpAddr, ...(registered ? { lookup_alias: composed } : {}) };
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? json([row]) : json({}));

    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    const picker = screen.getByRole('combobox');
    const expected = registered ? brokerName : composed;
    expect(picker).toHaveValue(expected);
    expect(screen.getByTitle(expected)).toHaveTextContent(expected);
    fireEvent.click(picker);
    expect(screen.getByRole('option').querySelector('strong')).toHaveTextContent(expected);
    if (registered) expect(screen.getByRole('option')).not.toHaveTextContent(composed);
    expect(loginButton()).toBeEnabled();
  });

  it('uses the hydrated public caption while preserving the selected TCP lookup', async () => {
    const alias = 'Fixture Hydration-Live';
    const publicName = 'Fixture Published Markets';
    const row = { ...achiever, broker_name: alias, lookup_alias: alias, tcp_addr: '192.0.2.20:4443' };
    const health = pending<Response>();
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, { TCP_SERVER_ADDR: '192.0.2.1:4443', TCP_ROUTE_GENERATION: 1 });
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) return json([row]);
      if (url === '/api/tcp-client/switch-broker') {
        return json({ broker_id: row.broker_id, broker_name: alias, tcp_addr: row.tcp_addr, route_generation: 2 });
      }
      if (url.endsWith('/health')) return health.promise;
      if (url.includes('/broker/config?')) return json({ broker_id: row.broker_id, broker_name: publicName });
      return json({});
    });
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);

    await screen.findByRole('heading', { name: `Sign in to ${publicName}` });
    expect(screen.getByRole('combobox')).toHaveValue(`${publicName} (${row.tcp_addr})`);
    await act(async () => health.resolve(json({})));
    expect(loginButton()).toBeEnabled();
    expect(JSON.parse(localStorage.getItem('rtx_broker_presentation_v1')!)).toMatchObject({
      brokerId: row.broker_id, brokerName: alias, displayName: publicName, serverUrl: row.server_url,
    });
    fillCredentials();
    submit();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.persist).toHaveBeenCalledWith(
      expect.objectContaining({ broker_name: alias }),
      expect.objectContaining({ captionBrokerName: publicName }),
    );
  });

  it('searches the original prefix when appending to a masked broker and the literal prefix when replacing it', async () => {
    const desk = { ...gta, broker_id: 'desk', broker_name: '' };
    const next = { ...myprop, broker_id: 'desk-next', broker_name: 'desk next' };
    const brokerNext = { ...nexa, broker_name: 'Broker next' };
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers')
      ? json([achiever, desk, next, brokerNext]) : json({}));
    const user = userEvent.setup();
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());

    selectBroker('Broker');
    const picker = screen.getByRole('combobox');
    expect(picker).toHaveValue('Broker');
    await user.type(picker, ' next', { initialSelectionStart: 6, initialSelectionEnd: 6 });

    expect(picker).toHaveValue('Broker next');
    expect(screen.getByRole('option', { name: 'desk next' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Broker next' })).not.toBeInTheDocument();
    expect(loginButton()).toBeDisabled();

    await user.keyboard('{Control>}a{/Control}');
    await user.paste('Broker next');

    expect(picker).toHaveValue('Broker next');
    expect(screen.getByRole('option', { name: 'Broker next' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'desk next' })).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    await user.type(picker, ' next', { initialSelectionStart: 6, initialSelectionEnd: 6 });
    await user.click(screen.getByRole('option', { name: 'desk next' }));
    expect(picker).toHaveValue('desk next');
  });

  it('scrubs a remembered display name equal to its broker id before discovery', async () => {
    const brokerId = 'remembered-routing';
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('broker_name', brokerId);
    localStorage.setItem(LAST_AUTHENTICATED_BROKER_ID_KEY, brokerId);
    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify({ version: 1, brokerId, brokerName: brokerId }));
    const directoryResponse = pending<Response>();
    fetchMock.mockReturnValue(directoryResponse.promise);
    const view = render(<WelcomeTerminal onLogin={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Sign in to Broker' })).toBeInTheDocument();
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
    expect(view.container).not.toHaveTextContent(brokerId);
    await act(async () => directoryResponse.resolve(json([])));
  });

  it.each([
    { broker: achiever, accountType: 'demo' },
    { broker: gta, accountType: 'real' },
    { broker: myprop, accountType: 'contest' },
  ])('commits $accountType metadata returned by $broker.broker_id', async ({ broker, accountType }) => {
    runtime.login.mockResolvedValue({ access_token: 'type-token', account_login: 12345,
      account: { account_type: accountType }, broker_id: broker.broker_id });
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    selectBroker(broker.broker_name);
    fillCredentials();
    await waitFor(() => expect(loginButton()).toBeEnabled());
    submit();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.setAuthenticated).toHaveBeenCalledWith(
      true, '12345', 'type-token', undefined, undefined,
      expect.objectContaining({ login: 12345, accountType, isLive: accountType === 'real', server: broker.broker_name }),
    );
  });

  it('keeps selected lookup and feed exclusions with an account that has no type metadata', async () => {
    const row = { ...achiever, lookup_alias: 'Fixture Legacy-Live', feed_broker_id: 'fixture-feed' };
    const unrelatedAlias = 'Fixture Unrelated-Live';
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, { BROKER_LOOKUP_ONLY_HANDLES: [unrelatedAlias] });
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? json([row]) : json({}));
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('combobox')).toHaveValue(achiever.broker_name);
    fillCredentials();
    await waitFor(() => expect(loginButton()).toBeEnabled());
    submit();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    const bookmark = runtime.setAuthenticated.mock.calls[0][5];
    expect(bookmark.captionRoutingIds).toEqual(expect.arrayContaining([row.lookup_alias, row.feed_broker_id]));
    expect(bookmark.captionRoutingIds).not.toContain(unrelatedAlias);
    expect(bookmark.server).toBe(achiever.broker_name);
    expect(bookmark).not.toHaveProperty('accountType');
    expect(bookmark).not.toHaveProperty('isLive');
  });

  it('preserves the logo returned by authentication instead of the empty directory logo', async () => {
    runtime.login.mockResolvedValue({
      access_token: 'test-token', account_login: 200003, logo_url: '/branding/active-broker.svg',
    });
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials('200003');
    await waitFor(() => expect(loginButton()).toBeEnabled());
    submit();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.persist).toHaveBeenCalledWith(
      expect.objectContaining({ logo_url: '/branding/active-broker.svg' }),
      { notifySessionChange: false, notifyAuthTokenUpdate: false, captionBrokerName: achiever.broker_name },
    );
  });

  it.each([
    { name: 'Account Owner', expectedName: 'Account Owner' },
    { name: undefined, expectedName: '' },
  ])('commits the owner name without the email for name $name', async ({ name, expectedName }) => {
    runtime.login.mockResolvedValue({
      access_token: 'test-token', account_login: 200003,
      user: { username: 'owner@example.test', name },
    });
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials('200003');
    await waitFor(() => expect(loginButton()).toBeEnabled());
    submit();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.setAuthenticated).toHaveBeenCalledWith(
      true, '200003', 'test-token', undefined, undefined,
      expect.objectContaining({ login: 200003, name: expectedName }),
    );
  });

  it('loads the accepted account store concurrently with secure password storage', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('crypto', webcrypto);
    const authentication = pending<{ access_token: string; account_login: number }>();
    const passwordPersistence = pending<void>();
    const storeRuntime = pending<unknown>();
    runtime.login.mockReturnValue(authentication.promise);
    runtime.loadStore.mockReturnValue(storeRuntime.promise);
    const save = vi.fn(() => passwordPersistence.promise);
    vi.spyOn(savedLogins, 'prepareSavedLoginWrite').mockReturnValue(save);
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials();
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
    submit();
    await waitFor(() => expect(runtime.login).toHaveBeenCalledOnce());
    expect(runtime.loadStore).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();

    await act(async () => authentication.resolve({ access_token: 'accepted-token', account_login: 12345 }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(runtime.loadStore).toHaveBeenCalledOnce();
    expect(markAuthenticationAccepted).toHaveBeenCalledOnce();
    expect(runtime.persist).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();

    await act(async () => passwordPersistence.resolve(undefined));
    expect(runtime.setAuthenticated).not.toHaveBeenCalled();
    await act(async () => storeRuntime.resolve({ useAppStore: { getState: () => ({ setAuthenticated: runtime.setAuthenticated }) } }));
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.setAuthenticated).toHaveBeenCalledOnce();
    expect(runtime.persist).toHaveBeenCalledWith(expect.objectContaining({ access_token: 'accepted-token' }), { notifySessionChange: false, notifyAuthTokenUpdate: false, captionBrokerName: achiever.broker_name });
  });

  it.each([
    ['unavailable', true],
    ['blocked', true],
    ['unavailable', false],
    ['blocked', false],
  ] as const)('publishes Welcome login and warns only on opt-in when the vault is %s (Save password %s)', async (failure, optedIn) => {
    runtime.persist.mockImplementationOnce(persistBrokerSessionDiscovery);
    runtime.loadStore.mockResolvedValueOnce({ useAppStore });
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('crypto', webcrypto);
    const open = vi.spyOn(indexedDB, 'open');
    runtime.login.mockImplementationOnce(async () => {
      open.mockClear().mockImplementation(() => failVaultOpen(failure));
      return { access_token: 'test-token', account_login: 12345 };
    });
    const onLogin = vi.fn();
    function TerminalNotifications() {
      const { activeToasts } = useNotifications({ wsConnection: null });
      return <ToastContainer notifications={activeToasts} />;
    }
    function WelcomeWithHandoff() {
      const [signedIn, setSignedIn] = useState(false);
      if (signedIn) return <TerminalNotifications />;
      return <WelcomeTerminal onLogin={(...args) => {
        onLogin(...args);
        setSignedIn(true);
      }} />;
    }
    render(<WelcomeWithHandoff />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials();
    const save = screen.getByRole('checkbox', { name: 'Save password' });
    await waitFor(() => expect(save).toBeEnabled());
    expect(save).not.toBeChecked();
    if (optedIn) fireEvent.click(save);
    submit();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: true, accountId: '12345', authToken: 'test-token' });
    expect(screen.queryByRole('button', { name: 'Login' })).not.toBeInTheDocument();
    expect(open).toHaveBeenCalled();
    if (optedIn) {
      expect(await screen.findByText('Your password was not saved.')).toBeVisible();
    } else {
      expect(open).toHaveBeenCalledOnce();
      expect(screen.queryByText('Your password was not saved.')).not.toBeInTheDocument();
    }
  });

  it('restores a saved password on the welcome screen and forgets it when unchecked', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('crypto', webcrypto);
    const scope = { brokerId: achiever.broker_id, serverUrl: achiever.server_url! };
    await saveLogin(scope, '12345', 'fixture-password');
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText('Password', { selector: 'input' })).toHaveValue('fixture-password'));
    expect(screen.getByLabelText('Account ID')).toHaveValue('12345');
    expect(screen.getByLabelText('Password', { selector: 'input' })).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Password', { selector: 'input' })).toHaveClass('rtx-secret-input');
    expect(screen.getByLabelText('Password', { selector: 'input' })).toHaveAttribute('autocomplete', 'off');
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
    await waitFor(async () => expect(await loadSavedLogin(scope, '12345')).toBeNull());
    expect(runtime.login).not.toHaveBeenCalled();
  });

  it('saves the welcome-screen password only after a successful opted-in login', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('crypto', webcrypto);
    const loggedIn = vi.fn();
    render(<WelcomeTerminal onLogin={loggedIn} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeEnabled());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
    submit();
    await waitFor(() => expect(loggedIn).toHaveBeenCalled());
    expect(await loadSavedLogin({ brokerId: achiever.broker_id, serverUrl: achiever.server_url! }, '12345')).toEqual({ login: '12345', password: 'test-password' });
    expect(localStorage.getItem('rtx_saved_password')).toBeNull();
  });

  it.each(['logout-and-forget', 'forget-account'] as const)(
    'invalidates a signed-out Welcome tab after another tab runs %s', async (action) => {
      vi.stubGlobal('indexedDB', new IDBFactory());
      vi.stubGlobal('crypto', webcrypto);
      const scope = { brokerId: achiever.broker_id, serverUrl: achiever.server_url! };
      const passwordInput = () => screen.getByLabelText('Password', { selector: 'input' });
      const saveCheckbox = () => screen.getByRole('checkbox', { name: 'Save password' });
      await saveLogin(scope, '12345', 'fixture-password');
      render(<WelcomeTerminal onLogin={vi.fn()} />);
      await waitFor(() => expect(passwordInput()).toHaveValue('fixture-password'));
      await waitFor(() => expect(loginButton()).toBeEnabled());
      expect(saveCheckbox()).toBeChecked();

      vi.resetModules();
      const otherTab = await import('../services/savedLogins');
      const revisionKey = 'rtx5_saved_login_revision';
      const dispatch = window.dispatchEvent.bind(window);
      // The other runtime's same-document notification does not reach this tab.
      const eventSpy = vi.spyOn(window, 'dispatchEvent').mockImplementation(event =>
        event.type === revisionKey ? true : dispatch(event));
      try {
        if (action === 'forget-account') await otherTab.forgetSavedLogin(scope, '12345');
        else await otherTab.forgetAllSavedLogins();
      } finally {
        eventSpy.mockRestore();
      }
      expect(localStorage.getItem(revisionKey)).not.toBeNull();
      expect(passwordInput()).toHaveValue('fixture-password');

      act(() => window.dispatchEvent(new StorageEvent('storage', {
        key: revisionKey, newValue: localStorage.getItem(revisionKey), storageArea: localStorage,
      })));
      await waitFor(() => expect(passwordInput()).toHaveValue(''));
      expect(saveCheckbox()).not.toBeChecked();
      fireEvent.click(loginButton());
      expect(runtime.login).not.toHaveBeenCalled();
      expect(await loadSavedLogin(scope, '12345')).toBeNull();
    },
  );

  it('shows a neutral label for an older remembered preview until discovery verifies its name', async () => {
    const directoryResponse = pending<Response>();
    let directoryRequestCount = 0;
    localStorage.setItem('broker_id', nexa.broker_id);
    localStorage.setItem('rtx_broker_id', nexa.broker_id);
    localStorage.setItem(LAST_AUTHENTICATED_BROKER_ID_KEY, nexa.broker_id);
    localStorage.setItem('broker_name', nexa.broker_name);
    localStorage.setItem('logo_url', nexa.logo_url);
    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify({
      version: 1,
      brokerId: nexa.broker_id,
      brokerName: nexa.broker_name,
      logoUrl: nexa.logo_url,
    }));
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) {
        directoryRequestCount += 1;
        return directoryRequestCount === 1 ? directoryResponse.promise : json(directory);
      }
      return json({ status: 'ok' });
    });

    render(<WelcomeTerminal onLogin={vi.fn()} />);

    expect(screen.getByRole('combobox')).toHaveValue('Broker');
    expect(screen.getByRole('heading', { name: 'Sign in to Broker' })).toBeInTheDocument();
    expect(document.querySelector('.rtx-login-broker-identity strong')).toHaveTextContent(/^Broker$/);
    expect(screen.getByLabelText('Account ID')).toBeDisabled();
    expect(loginButton()).toBeDisabled();

    await act(async () => directoryResponse.resolve(json(directory)));
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('combobox')).toHaveValue(nexa.broker_name);
  });

  it.each(['same', 'different'])('screens a cached lookup alias after restarting with the %s configured broker', async restart => {
    const alias = 'Fixture Lookup-Live';
    const row = { ...achiever, broker_name: alias, lookup_alias: alias };
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, {
      BROKER_NAME: alias, DEFAULT_MT5_SERVER: alias, BROKER_LOOKUP_ALIAS: alias,
      WS_HOST: 'wss://service.achieverfinancials.com',
    });
    fetchMock.mockImplementation(async (url: string) => json(url.endsWith('/broker/servers') ? [row] : {}));
    const onLogin = vi.fn();
    const first = render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('combobox')).toHaveValue('Broker');
    expect(screen.getByRole('heading', { name: 'Sign in to Broker' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('rtx_broker_presentation_v1')!)).toMatchObject({
      brokerId: achiever.broker_id, brokerName: alias, displayName: 'Broker',
    });
    fillCredentials();
    submit();
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    // The mocked session writer does not populate the persisted broker ID.
    localStorage.setItem('broker_id', achiever.broker_id);
    localStorage.setItem('broker_name', alias);
    first.unmount();

    if (restart === 'different') {
      runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
        BACKEND_TARGET: 'desktop', BROKER_ID: gta.broker_id, BROKER_NAME: gta.broker_name, API_HOST: gta.server_url,
      };
    }
    const directoryResponse = pending<Response>();
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? directoryResponse.promise : json({}));
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    expect(screen.getByRole('combobox')).toHaveValue('Broker');
    expect(screen.getByRole('heading', { name: 'Sign in to Broker' })).toBeInTheDocument();
    expect(loginButton()).toBeDisabled();

    await act(async () => directoryResponse.resolve(json(directory)));
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('combobox')).toHaveValue(achiever.broker_name);
    expect(screen.getByRole('heading', { name: `Sign in to ${achiever.broker_name}` })).toBeInTheDocument();
  });

  it('brands the sign-in title with the broker logo, then the broker initial, never a vendor mark', async () => {
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('heading', { name: `Sign in to ${achiever.broker_name}` }))
      .toHaveTextContent(`Sign in to ${achiever.broker_name}`);
    const titleBrand = () => document.querySelector('[data-rtx-login-title-brand]')!;
    const failTitleLogos = () => {
      for (let attempt = 0; attempt < 6 && titleBrand().querySelector('img'); attempt++) {
        fireEvent.error(titleBrand().querySelector('img')!);
      }
    };

    selectBroker(nexa.broker_name);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('heading', { name: 'Sign in to Nexa' })).toHaveTextContent('Sign in to Nexa');
    expect(titleBrand().querySelector('img')).toHaveAttribute('src', nexa.logo_url);
    expect(titleBrand().querySelector('img')).toHaveClass('rtx-login-title-logo--broker');
    failTitleLogos();
    expect(titleBrand().querySelector('img')).toBeNull();
    // Owner rule: with no logo the selected broker's initial shows (the platform title only before selection).
    expect(titleBrand()).toHaveTextContent(/^N$/);

    selectBroker(achiever.broker_name);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    failTitleLogos();
    expect(titleBrand()).toHaveTextContent(/^A$/);
    expect(document.querySelector('img[src*="rtx5"], img[src*="wordmark"], img[src*="terminal-icon"]')).toBeNull();
  });

  it('shows every directory broker and changes branding and health target on selection', async () => {
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getAllByRole('option')).toHaveLength(4);
    fillCredentials();
    selectBroker(gta.broker_name);
    expect(screen.getByLabelText('Password', { selector: 'input' })).toHaveValue('');
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(document.querySelector('.rtx-login-visual img')).toHaveAttribute('src', expect.stringContaining('gta-hero'));
    expect(fetchMock).toHaveBeenCalledWith(`${gta.server_url}/health`, expect.objectContaining({ cache: 'no-store' }));
    selectBroker(myprop.broker_name);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(document.querySelector('.rtx-login-visual img')).toHaveAttribute('src', expect.stringContaining('myprop-hero'));
    selectBroker(nexa.broker_name);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    await waitFor(() => expect(document.querySelector('.rtx-login-overlay')).toHaveStyle('--rtx-broker-accent: #6D4AFF'));
    expect(document.querySelector('.rtx-login-overlay')).toHaveAttribute('data-broker-id', nexa.broker_id);
    expect(document.documentElement).toHaveAttribute('data-broker-id', nexa.broker_id);
    expect(document.documentElement).toHaveStyle('--rtx-broker-accent: #6D4AFF');
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
    expect(document.querySelector('.rtx-login-broker-identity')).toHaveTextContent(nexa.broker_name);
    expect(document.querySelector('.rtx-login-broker-identity-logo img')).toHaveAttribute('src', nexa.logo_url);
    expect(document.querySelector('.rtx-login-visual img')).toHaveAttribute('src', expect.stringContaining('trading-desk-hero'));
    expect(fetchMock).toHaveBeenCalledWith(
      `${nexa.server_url}/api/v2/broker/config?broker_id=${nexa.broker_id}`,
      expect.objectContaining({ cache: 'no-store' }),
    );
    selectBroker(gta.broker_name);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(document.title).toBe('RTX5 Terminal 64-Bit');
    expect(document.documentElement).toHaveAttribute('data-broker-id', gta.broker_id);
    expect(document.documentElement.style.getPropertyValue('--rtx-broker-accent')).toBe('');
    expect(document.querySelector('.rtx-login-broker-identity')).toHaveTextContent(gta.broker_name);
    expect(document.querySelector('.rtx-login-visual img')).toHaveAttribute('src', expect.stringContaining('gta-hero'));
  });

  it('leaves native routing untouched on selection and aborts a deferred login after another broker commits', async () => {
    const selected = { ...gta, tcp_addr: '192.0.2.2:4443' };
    const switched = { ...myprop, tcp_addr: '192.0.2.3:4443' };
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, { TCP_SERVER_ADDR: '192.0.2.1:4443', TCP_ROUTE_GENERATION: 1 });
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/broker/servers')) return json([achiever, selected, switched]);
      if (url === '/api/tcp-client/switch-broker') {
        return json({ broker_id: switched.broker_id, tcp_addr: switched.tcp_addr, route_generation: 2 });
      }
      return json({ status: 'ok' });
    });
    const authentication = pending<{ access_token: string; account_login: number }>();
    runtime.login.mockReturnValue(authentication.promise);
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    selectBroker(new RegExp(selected.broker_name));
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(fetchMock).not.toHaveBeenCalledWith('/api/tcp-client/switch-broker', expect.anything());

    fillCredentials();
    submit();
    await waitFor(() => expect(runtime.login).toHaveBeenCalledOnce());
    expect(fetchMock).not.toHaveBeenCalledWith('/api/tcp-client/switch-broker', expect.anything());

    await act(async () => {
      const commit = vi.fn();
      expect(await switchDesktopTcpBroker(switched, () => true, commit, () => true)).toBe(true);
      expect(commit).toHaveBeenCalledOnce();
    });
    expect(runtime.login.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => authentication.resolve({ access_token: 'stale-token', account_login: 12345 }));
    expect(runtime.persist).not.toHaveBeenCalled();
    expect(runtime.setAuthenticated).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
  });

  it('retries native status on the next login after both the switch and status requests fail', async () => {
    const selected = { ...gta, server_url: window.location.origin, tcp_addr: '192.0.2.2:4443' };
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, { TCP_SERVER_ADDR: '192.0.2.1:4443', TCP_ROUTE_GENERATION: 1 });
    window.dispatchEvent(new Event('rtx5:native-route-acknowledged'));
    const statusRetry = pending<Response>();
    const fetchStatus = vi.fn().mockRejectedValueOnce(new TypeError('Status request failed'))
      .mockReturnValue(statusRetry.promise);
    const fetchSwitch = vi.fn().mockRejectedValue(new TypeError('Switch request failed'));
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/broker/servers')) return json([achiever, selected]);
      if (url === '/api/tcp-client/switch-broker') return fetchSwitch(init);
      if (url === '/api/tcp-client/status') return fetchStatus(init);
      return json({ status: 'ok' });
    });
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    selectBroker(new RegExp(selected.broker_name));
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials();
    submit();

    await screen.findByText('Could not connect to the selected broker.');
    expect(fetchSwitch).toHaveBeenCalledOnce();
    expect(fetchStatus).toHaveBeenCalledOnce();
    expect(desktopPipelineSuspended()).toBe(true);
    expect(onLogin).not.toHaveBeenCalled();

    submit();
    await waitFor(() => expect(fetchStatus).toHaveBeenCalledTimes(2));
    expect(fetchStatus).toHaveBeenLastCalledWith({
      method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
    });
    expect(runtime.login).toHaveBeenCalledOnce();
    expect(desktopPipelineSuspended()).toBe(true);
    await act(async () => statusRetry.resolve(json({
      broker_id: selected.broker_id, target_tcp: selected.tcp_addr, route_generation: '2',
    })));

    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
    expect(runtime.login).toHaveBeenCalledTimes(2);
    expect(runtime.login).toHaveBeenLastCalledWith(expect.objectContaining({ broker_id: selected.broker_id }),
      expect.objectContaining({ headers: expect.objectContaining({
        'X-RTX5-Expected-Broker': selected.broker_id,
        'X-RTX5-Expected-TCP': selected.tcp_addr,
        'X-RTX5-Route-Generation': '2',
      }) }));
    expect(fetchSwitch).toHaveBeenCalledOnce();
    expect(getDesktopTcpRoute()).toMatchObject({ brokerId: selected.broker_id, generation: '2' });
    expect(desktopPipelineSuspended()).toBe(false);
  });

  it('requires fresh health even with a recent cached Online badge and blocks direct form submission', async () => {
    const health = pending<Response>();
    localStorage.setItem('rtx_broker_presentation_v1', JSON.stringify({ version: 1, brokerId: achiever.broker_id, healthVerifiedAt: Date.now() }));
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? json(directory) : health.promise);
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('Checking');
    expect(loginButton()).toBeDisabled();
    expect(screen.getByLabelText('Account ID')).toBeDisabled();
    submit();
    await screen.findByText('Select an available broker and wait for the server check before logging in.');
    expect(runtime.login).not.toHaveBeenCalled();
    await act(async () => health.resolve(json({ status: 'ok' })));
    expect(loginButton()).toBeEnabled();
  });

  it('ignores an old broker health response after selecting another broker', async () => {
    const oldHealth = pending<Response>();
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers') ? json(directory) : url.startsWith(achiever.server_url!) ? oldHealth.promise : json({}, 503));
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('Checking');
    selectBroker(gta.broker_name);
    await screen.findByText('Broker server unreachable');
    await act(async () => oldHealth.resolve(json({ status: 'ok' })));
    expect(loginButton()).toBeDisabled();
    expect(screen.getByText('Broker server unreachable')).toBeInTheDocument();
  });

  it('turns a timeout into Unavailable and allows a fresh retry', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url: string, options: RequestInit) => {
      if (url.endsWith('/broker/servers')) return json(directory);
      return new Promise<Response>((_, reject) => options.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    });
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await act(async () => {
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith(String(achiever.server_url) + '/health', expect.anything()));
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(screen.getByText('Broker server unreachable')).toBeInTheDocument();
    expect(loginButton()).toBeDisabled();
    fetchMock.mockResolvedValue(json({ status: 'ok' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })));
    expect(loginButton()).toBeEnabled();
  });

  it('does not fall back to the configured broker when the directory fails, and can retry', async () => {
    fetchMock.mockResolvedValueOnce(json({}, 503));
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('Broker list unavailable. Please try again.');
    expect(loginButton()).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('combobox')).toHaveValue(achiever.broker_name);
  });

  it.each([{ rows: [] }, { rows: [{ ...achiever, enabled: false }] }, { rows: [{ ...achiever, server_url: '' }] }])('blocks an empty or unusable directory without inventing a server (%j)', async ({ rows }) => {
    fetchMock.mockResolvedValue(json(rows));
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('No available broker servers.');
    expect(loginButton()).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.queryAllByRole('option').every(option => (option as HTMLButtonElement).disabled)).toBe(true);
  });

  it('authenticates and hands off only the selected, verified broker and locks selection in flight', async () => {
    const login = pending<Record<string, unknown>>();
    runtime.login.mockReturnValue(login.promise);
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    selectBroker(gta.broker_name);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials();
    await waitFor(() => expect(loginButton()).toBeEnabled());
    submit();
    submit();
    await waitFor(() => expect(runtime.login).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(runtime.login).toHaveBeenCalledWith({ username: '12345', password: 'test-password', broker_id: gta.broker_id }, expect.objectContaining({ baseUrl: `${gta.server_url}/api/v2`, skipDynamicUrl: true, persistSession: false }));
    await act(async () => login.resolve({ access_token: 'test-token', account_login: 12345, server_url: achiever.server_url }));
    expect(runtime.persist).toHaveBeenCalledWith(expect.objectContaining({ broker_id: gta.broker_id, server_url: gta.server_url, backend_url: gta.server_url, market_api_url: gta.server_url, ws_url: `${gta.server_url!.replace('https:', 'wss:')}/ws/v2`, feed_url: `${gta.server_url!.replace('https:', 'wss:')}/ws/feed` }), { notifySessionChange: false, notifyAuthTokenUpdate: false, captionBrokerName: gta.broker_name });
    expect(onLogin).toHaveBeenCalledWith('12345', expect.objectContaining({ token: 'test-token' }));
  });

  it.each([
    ['Invalid credentials', 'Authentication failed'],
    ['Login rejected for Fixture Private-Live', 'Login rejected for Broker'],
  ])('keeps rejected credentials on the selected broker login screen (%s)', async (diagnostic, expected) => {
    Object.assign(runtimeWindow.__RTX_RUNTIME_CONFIG__!, { BROKER_LOOKUP_ONLY_HANDLES: ['Fixture Private-Live'] });
    runtime.login.mockRejectedValue(new Error(diagnostic));
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials();
    await waitFor(() => expect(loginButton()).toBeEnabled());
    submit();
    await screen.findByText(expected);
    if (diagnostic !== expected) expect(screen.queryByText(diagnostic)).not.toBeInTheDocument();
    expect(runtime.persist).not.toHaveBeenCalled();
    expect(onLogin).not.toHaveBeenCalled();
    expect(loginButton()).toBeEnabled();
  });

  it('requires choosing the search result before logging in to another broker', async () => {
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fireEvent.input(screen.getByRole('combobox'), { target: { value: 'MyProp' } });
    expect(loginButton()).toBeDisabled();
    submit();
    await screen.findByText('Select an available broker and wait for the server check before logging in.');
    expect(runtime.login).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(screen.getByRole('combobox')).toHaveValue('MyProp');
  });

  it('fetches a fresh directory on remount and checks a changed URL for the same broker', async () => {
    const first = render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    first.unmount();
    const nextUrl = 'https://new-broker.example';
    fetchMock.mockImplementation(async (url: string) => json(url.endsWith('/broker/servers') ? [{ ...achiever, server_url: nextUrl }] : { status: 'ok' }));
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());
    expect(fetchMock).toHaveBeenCalledWith(`${nextUrl}/health`, expect.anything());
  });

  it.each(['web', 'desktop'])('keeps configured branding on an unnamed registered broker (%s)', async target => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: target, BROKER_ID: achiever.broker_id, BROKER_NAME: 'Configured Markets',
      API_HOST: achiever.server_url, WS_HOST: achiever.server_url!.replace(/^https:/, 'wss:'),
      DEFAULT_MT5_SERVER: 'Configured-Live', DISCOVERY_BASE_URL: 'https://directory.test',
    };
    fetchMock.mockImplementation(async (url: string) => url.endsWith('/broker/servers')
      ? json([{ ...achiever, broker_name: '' }])
      : json({}));

    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('Online');
    expect(screen.getByRole('heading', { name: 'Sign in to Configured Markets' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `${achiever.server_url}${target === 'web' ? '/api/v2/time' : '/health'}`, expect.anything(),
    );
  });

  it('keeps an explicit pinned web name matching the default server without lookup metadata', async () => {
    const name = 'Fixture Pinned Markets';
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', BROKER_ID: achiever.broker_id, BROKER_NAME: name, DEFAULT_MT5_SERVER: name,
      API_HOST: achiever.server_url, WS_HOST: achiever.server_url!.replace(/^https:/, 'wss:'),
    };
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('Online');
    expect(screen.getByRole('heading', { name: `Sign in to ${name}` })).toBeInTheDocument();
    expect(screen.getByLabelText('Broker Server')).toHaveValue(name);
  });

  it('replaces the pinned web name with the published caption from the selected endpoint', async () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', BROKER_ID: achiever.broker_id, BROKER_NAME: 'Fixture Markets',
      DEFAULT_MT5_SERVER: 'Fixture Markets', API_HOST: achiever.server_url,
      WS_HOST: achiever.server_url!.replace(/^https:/, 'wss:'),
    };
    const presentation = pending<Response>();
    const presentationUrl = `${achiever.server_url}/api/v2/broker/config?broker_id=${achiever.broker_id}`;
    fetchMock.mockImplementation(async (url: string) => url === presentationUrl ? presentation.promise : json({ status: 'ok' }));

    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(presentationUrl, expect.anything()));
    expect(screen.getByRole('heading', { name: 'Sign in to Fixture Markets' })).toBeInTheDocument();
    expect(screen.getByLabelText('Broker Server')).toHaveValue('Fixture Markets');

    await act(async () => presentation.resolve(json({ broker_id: achiever.broker_id, broker_name: 'Alpha Markets' })));
    expect(screen.getByRole('heading', { name: 'Sign in to Alpha Markets' })).toBeInTheDocument();
    expect(screen.getByLabelText('Broker Server')).toHaveValue('Alpha Markets');
    await waitFor(() => expect(loginButton()).toBeEnabled());
    fillCredentials();
    submit();
    await waitFor(() => expect(runtime.persist).toHaveBeenCalledWith(
      expect.objectContaining({ broker_id: achiever.broker_id, backend_url: achiever.server_url }),
      expect.objectContaining({ captionBrokerName: 'Alpha Markets' }),
    ));
  });

  it('keeps web broker selection locked to its configured deployment', async () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'web', BROKER_ID: achiever.broker_id, API_HOST: achiever.server_url, WS_HOST: achiever.server_url!.replace(/^https:/, 'wss:'), DEFAULT_MT5_SERVER: 'Achiever-Live', DISCOVERY_BASE_URL: 'https://directory.test' };
    render(<WelcomeTerminal onLogin={vi.fn()} />);
    await screen.findByText('Online');
    expect(screen.getByLabelText('Broker Server')).toHaveAttribute('readonly');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`${achiever.server_url}/api/v2/time`, expect.anything());
  });

  it('moves focus from Account ID to Password on Enter without logging in, then logs in on Enter in Password', async () => {
    const onLogin = vi.fn();
    render(<WelcomeTerminal onLogin={onLogin} />);
    await waitFor(() => expect(loginButton()).toBeEnabled());

    const accountInput = screen.getByLabelText('Account ID');
    const passwordInput = screen.getByLabelText('Password', { selector: 'input' });

    accountInput.focus();
    fireEvent.change(accountInput, { target: { value: '12345' } });
    await waitFor(() => expect(passwordInput).toBeEnabled());
    fireEvent.keyDown(accountInput, { key: 'Enter', code: 'Enter' });
    expect(passwordInput).toHaveFocus();
    expect(runtime.login).not.toHaveBeenCalled();

    fireEvent.change(passwordInput, { target: { value: 'test-password' } });
    fireEvent.keyDown(passwordInput, { key: 'Enter', code: 'Enter' });

    await waitFor(() => expect(runtime.login).toHaveBeenCalledOnce());
    await waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
  });

  it('toggles password visibility and copies the entered password on the login screen', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      render(<WelcomeTerminal onLogin={vi.fn()} />);
      await waitFor(() => expect(loginButton()).toBeEnabled());

      const passwordInput = screen.getByLabelText('Password', { selector: 'input' });
      const showButton = screen.getByRole('button', { name: 'Show password' });
      const copyButton = screen.getByRole('button', { name: 'Copy Password' });

      expect(passwordInput).toHaveClass('rtx-secret-input');
      expect(copyButton).toBeDisabled();

      fireEvent.change(passwordInput, { target: { value: 'WelcomePass1!' } });
      expect(copyButton).toBeEnabled();

      fireEvent.click(showButton);
      expect(passwordInput).not.toHaveClass('rtx-secret-input');
      expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(copyButton);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('WelcomePass1!'));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument());
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});
