import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import { NavigatorPanel } from './NavigatorPanel';
import { SAVED_ACCOUNTS_STORAGE_KEY, useAppStore, type SavedAccount } from '../../store/useAppStore';
import { commitBrokerAccountSessionScope } from '../../services/brokerSession';
import { clearCachedAccountSessions } from '../../services/accountSessionCache';
import { saveLogin } from '../../services/savedLogins';
import * as brokerPasswordRoutes from '../../services/brokerPasswordRoute';
import { CONFIGURED_WEB_SESSION_KEY, createWebCredentialDeployment } from '../../services/webCredentialDeployment';

const loginMock = vi.hoisted(() => vi.fn());
vi.mock('../../api/trade', () => ({
  authV2Api: { login: loginMock },
  brokerV2Api: {
    getServers: vi.fn().mockResolvedValue([]),
    getBrokers: vi.fn().mockResolvedValue({ brokers: [], count: 0 }),
  },
}));
vi.mock('../../services/api', () => ({ api: { auth: { logout: vi.fn() } } }));
vi.mock('../../services/brokerDirectory', () => ({
  subscribeBrokerDirectoryCaptionMetadata: () => () => undefined,
  getCachedBrokerDirectory: () => null,
  loadAppBrokerDirectory: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../startup/runAfterTerminalReady', () => ({ runAfterTerminalReady: () => () => undefined }));
vi.mock('../../startup/terminalFeatures', () => ({ openAccountFeature: { Component: () => null } }));
vi.mock('../ChangePasswordDialog', () => ({ ChangePasswordDialog: () => null }));
vi.mock('../LoginDialog', () => ({
  LoginDialog: ({ isOpen, initialLogin, initialServer }: {
    isOpen: boolean;
    initialLogin?: string;
    initialServer?: string;
  }) => isOpen ? <div role="dialog" aria-label="Account login">{initialLogin} {initialServer}</div> : null,
}));

type BrokerFixture = { id: string; name: string; server: string; url: string; backend?: string };

const brokerA: BrokerFixture = {
  id: 'Broker-A', name: 'Alpha Trading', server: 'Alpha-Live', url: 'https://alpha.example:8443/trading',
};
const brokerB: BrokerFixture = {
  id: 'Broker-B', name: 'Beta Trading', server: 'Beta-Live', url: 'https://beta.example:9443/trading',
};

const saved = (name: string, server: string, login = 200003, isFavorite = true): SavedAccount => ({
  login, name, server, isFavorite, isLive: true, lastUsed: 1,
});

const storeBroker = (broker: BrokerFixture) => {
  Object.entries({
    rtx_broker_server: broker.server,
    server_url: broker.url,
    backend_url: broker.backend ?? broker.url,
    broker_id: broker.id,
    rtx_broker_id: broker.id,
    broker_name: broker.name,
  }).forEach(([key, value]) => localStorage.setItem(key, value));
};

const authenticate = (broker: BrokerFixture, accounts: SavedAccount[]) => {
  storeBroker(broker);
  useAppStore.setState({
    isAuthenticated: true, accountId: '200003', authToken: 'shared-test-token', savedAccounts: accounts,
  });
  commitBrokerAccountSessionScope({
    authenticated: true, accountId: '200003', brokerId: broker.id, serverUrl: broker.url,
  });
};

const favorites = () => within(screen.getByRole('region', { name: 'Favorites' }));

describe('Navigator authenticated broker account visibility', () => {
  beforeEach(() => {
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    localStorage.clear();
    sessionStorage.clear();
    clearCachedAccountSessions();
    useAppStore.setState({ isAuthenticated: false, accountId: null, authToken: null, savedAccounts: [] });
    commitBrokerAccountSessionScope({ authenticated: false, accountId: null, brokerId: '', serverUrl: '' });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    loginMock.mockReset();
    clearCachedAccountSessions();
    useAppStore.setState({ isAuthenticated: false, accountId: null, authToken: null, savedAccounts: [] });
    commitBrokerAccountSessionScope({ authenticated: false, accountId: null, brokerId: '', serverUrl: '' });
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
    localStorage.clear();
  });

  it('shows every account and only Favorites from the active broker while retaining all saved records', () => {
    const accounts = [
      saved('Alpha owner', brokerA.server),
      saved('Alpha second account', brokerA.server, 200004, false),
      saved('Alpha second favorite', brokerA.server, 200005),
      saved('Beta same login', brokerB.server),
      saved('Beta other account', brokerB.server, 200006, false),
    ];
    authenticate(brokerA, accounts);
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);

    render(<NavigatorPanel />);

    expect(screen.getByText('200003: Alpha owner')).toBeInTheDocument();
    expect(screen.getByText('200004: Alpha second account')).toBeInTheDocument();
    expect(screen.getByText('200005: Alpha second favorite')).toBeInTheDocument();
    expect(favorites().getByText(/Alpha owner/)).toBeInTheDocument();
    expect(favorites().getByText(/Alpha second favorite/)).toBeInTheDocument();
    expect(favorites().queryByText(/Alpha second account/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Beta same login/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Beta other account/)).not.toBeInTheDocument();
    expect(screen.queryByText(brokerB.server)).not.toBeInTheDocument();
    expect(useAppStore.getState().savedAccounts).toEqual(accounts);
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
    expect(JSON.parse(persisted!)).toEqual(accounts);
  });

  it('recognizes saved broker names, opaque IDs, and complete authenticated endpoint aliases', () => {
    const broker = { ...brokerA, backend: 'https://api.alpha.example:9443/execution' };
    const accounts = [
      saved('Server alias', broker.server),
      saved('Name alias', broker.name, 200004),
      saved('ID alias', broker.id, 200005),
      saved('URL alias', 'https://ALPHA.example:8443/trading/', 200006),
      saved('Backend alias', broker.backend, 200007),
      saved('Other broker', brokerB.name, 200008),
    ];
    authenticate(broker, accounts);

    render(<NavigatorPanel />);

    for (const account of accounts.slice(0, -1)) {
      expect(screen.getByText(`${account.login}: ${account.name}`)).toBeInTheDocument();
      expect(favorites().getByText(new RegExp(account.name))).toBeInTheDocument();
    }
    expect(screen.queryByText(/Other broker/)).not.toBeInTheDocument();
  });

  it('does not confuse servers sharing a host, endpoint prefix, broker prefix, or case-distinct opaque ID', () => {
    authenticate(brokerA, [
      saved('Allowed account', brokerA.server),
      saved('Different port', 'https://alpha.example:9443/trading', 200004),
      saved('Different path', 'https://alpha.example:8443/other', 200005),
      saved('Endpoint prefix', 'https://alpha.example:8443/trading-other', 200006),
      saved('Broker prefix', `${brokerA.id}-other`, 200007),
      saved('Case distinct ID', brokerA.id.toLowerCase(), 200008),
    ]);

    render(<NavigatorPanel />);

    expect(screen.getByText('200003: Allowed account')).toBeInTheDocument();
    for (const name of ['Different port', 'Different path', 'Endpoint prefix', 'Broker prefix', 'Case distinct ID']) {
      expect(screen.queryByText(new RegExp(name))).not.toBeInTheDocument();
    }
  });

  it('does not admit another broker through a stale market API URL', () => {
    authenticate(brokerA, [
      saved('Alpha account', brokerA.server),
      saved('Stale market broker', brokerB.url),
    ]);
    localStorage.setItem('market_api_url', brokerB.url);

    render(<NavigatorPanel />);

    expect(screen.getByText('200003: Alpha account')).toBeInTheDocument();
    expect(screen.queryByText(/Stale market broker/)).not.toBeInTheDocument();
    expect(localStorage.getItem('market_api_url')).toBe(brokerB.url);
  });

  it('does not let incomplete bookmark ownership bypass a conflicting broker or server label', () => {
    authenticate(brokerA, [
      saved('Allowed account', brokerA.server),
      { ...saved('Different server with matching ID', brokerB.url, 200004), brokerId: brokerA.id },
      { ...saved('Different broker on shared endpoint', brokerB.id, 200005), serverUrl: brokerA.url },
    ]);

    render(<NavigatorPanel />);

    expect(screen.getByText('200003: Allowed account')).toBeInTheDocument();
    expect(screen.queryByText(/Different server with matching ID|Different broker on shared endpoint/)).not.toBeInTheDocument();
  });

  it('updates Accounts and Favorites when the committed broker changes without any selected store value changing', () => {
    const accounts = [saved('Alpha owner', brokerA.server), saved('Beta owner', brokerB.server)];
    authenticate(brokerA, accounts);
    const stateBefore = useAppStore.getState();
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);
    render(<NavigatorPanel />);
    expect(screen.getByText('200003: Alpha owner')).toBeInTheDocument();
    expect(screen.queryByText(/Beta owner/)).not.toBeInTheDocument();

    act(() => {
      storeBroker(brokerB);
      commitBrokerAccountSessionScope({
        authenticated: true, accountId: '200003', brokerId: brokerB.id, serverUrl: brokerB.url,
      });
    });

    expect(screen.getByText('200003: Beta owner')).toBeInTheDocument();
    expect(favorites().getByText(/Beta owner/)).toBeInTheDocument();
    expect(screen.queryByText(/Alpha owner/)).not.toBeInTheDocument();
    const stateAfter = useAppStore.getState();
    expect(stateAfter.accountId).toBe(stateBefore.accountId);
    expect(stateAfter.authToken).toBe(stateBefore.authToken);
    expect(stateAfter.isAuthenticated).toBe(stateBefore.isAuthenticated);
    expect(stateAfter.savedAccounts).toBe(stateBefore.savedAccounts);
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
  });

  it('keeps committed broker accounts visible while another broker is only staged for login', () => {
    const accounts = [saved('Alpha owner', brokerA.name), saved('Beta owner', brokerB.name)];
    authenticate(brokerA, accounts);
    const { rerender } = render(<NavigatorPanel />);

    storeBroker(brokerB);
    rerender(<NavigatorPanel />);

    expect(screen.getByText('200003: Alpha owner')).toBeInTheDocument();
    expect(favorites().getByText(/Alpha owner/)).toBeInTheDocument();
    expect(screen.queryByText(/Beta owner/)).not.toBeInTheDocument();

    const updatedAccounts = [...accounts, saved('Alpha added account', brokerA.name, 200004)];
    act(() => {
      useAppStore.setState({ savedAccounts: updatedAccounts });
    });

    expect(screen.getByText('200003: Alpha owner')).toBeInTheDocument();
    expect(screen.getByText('200004: Alpha added account')).toBeInTheDocument();
    expect(favorites().getByText(/Alpha added account/)).toBeInTheDocument();
    expect(screen.queryByText(/Beta owner/)).not.toBeInTheDocument();
    expect(useAppStore.getState().savedAccounts).toEqual(updatedAccounts);
    expect(JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)!)).toEqual(updatedAccounts);
  });

  it('uses the committed broker on remount when stored login metadata already belongs to another broker', () => {
    const accounts = [
      saved('Alpha endpoint account', brokerA.url),
      saved('Alpha ID account', brokerA.id, 200004),
      saved('Beta server account', brokerB.server),
      saved('Beta name account', brokerB.name, 200005),
      saved('Beta endpoint account', brokerB.url, 200006),
    ];
    authenticate(brokerA, accounts);
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);
    const { unmount } = render(<NavigatorPanel />);
    unmount();

    storeBroker(brokerB);
    render(<NavigatorPanel />);

    expect(screen.getByText('200003: Alpha endpoint account')).toBeInTheDocument();
    expect(screen.getByText('200004: Alpha ID account')).toBeInTheDocument();
    expect(favorites().getByText(/Alpha endpoint account/)).toBeInTheDocument();
    expect(favorites().getByText(/Alpha ID account/)).toBeInTheDocument();
    expect(screen.queryByText(/Beta .* account/)).not.toBeInTheDocument();
    expect(useAppStore.getState().savedAccounts).toEqual(accounts);
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
  });

  it('shows the authenticated account without borrowing another broker bookmark or Favorites', () => {
    const accounts = [saved('Beta owner', brokerB.server), saved('Beta other account', brokerB.name, 200004)];
    authenticate(brokerA, accounts);
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);

    render(<NavigatorPanel />);

    expect(screen.getByText('200003')).toBeInTheDocument();
    expect(screen.queryByText('Click to login...')).not.toBeInTheDocument();
    expect(favorites().getByText('No favorite accounts yet')).toBeInTheDocument();
    expect(screen.queryByText(/Beta owner/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Beta other account/)).not.toBeInTheDocument();
    expect(useAppStore.getState().savedAccounts).toEqual(accounts);
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
  });

  it('shows the authenticated account after restoring a legacy bookmark with an unmatched display name', () => {
    const accounts = [saved('Unproven legacy name', 'ORRNN')];
    authenticate({ id: 'Orrnn', name: 'Orrnn', server: 'Orrnn', url: 'https://service.example' }, accounts);
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);

    render(<NavigatorPanel />);

    expect(screen.getByText('200003')).toBeInTheDocument();
    expect(screen.queryByText('Click to login...')).not.toBeInTheDocument();
    expect(screen.queryByText(/Unproven legacy name/)).not.toBeInTheDocument();
    expect(favorites().getByText('No favorite accounts yet')).toBeInTheDocument();
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
  });

  it('shows the account and Favorites after real login when its display label differs from the broker ID', () => {
    const broker = { id: 'Orrnn', name: 'Orrnn', server: 'Orrnn', url: 'https://service.example' };
    const bookmark = saved('Account owner', 'ORRNN');
    const foreign = { ...saved('Foreign same-label owner', 'ORRNN'), brokerId: 'ORRNN', serverUrl: broker.url };
    const otherServer = { ...saved('Foreign server owner', 'ORRNN', 200004), brokerId: broker.id, serverUrl: 'https://other.example' };
    storeBroker(broker);
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment', API_HOST: broker.url, API_HOST_EXT: broker.url,
      WS_HOST: 'wss://service.example', BROKER_ID: broker.id, DEFAULT_MT5_SERVER: broker.name,
      DISCOVERY_BASE_URL: 'https://directory.example',
    };
    useAppStore.setState({ savedAccounts: [bookmark, foreign, otherServer] });
    render(<NavigatorPanel />);
    expect(screen.getByText('Click to login...')).toBeInTheDocument();

    act(() => {
      useAppStore.getState().setAuthenticated(true, '200003', 'test-token', undefined, undefined, bookmark);
    });

    expect(screen.getByText('200003: Account owner')).toBeInTheDocument();
    expect(favorites().getByText(/Account owner/)).toBeInTheDocument();
    expect(screen.queryByText('Click to login...')).not.toBeInTheDocument();
    expect(screen.queryByText(/Foreign same-label owner|Foreign server owner/)).not.toBeInTheDocument();
    expect(useAppStore.getState().savedAccounts).toHaveLength(3);
    expect(useAppStore.getState().savedAccounts).toContainEqual(foreign);
    expect(useAppStore.getState().savedAccounts).toContainEqual(otherServer);
    expect(useAppStore.getState().savedAccounts[0]).toMatchObject({ brokerId: broker.id, serverUrl: broker.url });
  });

  it.each([
    { description: 'accepts runtime aliases when the committed endpoint matches', port: 8443, showAliases: true },
    { description: 'rejects runtime aliases for the same broker ID on a different endpoint', port: 9443, showAliases: false },
  ])('$description', ({ port, showAliases }) => {
    const broker = { ...brokerA, url: 'https://alpha.example:8443' };
    const configuredUrl = `https://alpha.example:${port}`;
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      API_HOST: configuredUrl,
      WS_HOST: configuredUrl.replace('https:', 'wss:'),
      BROKER_ID: broker.id,
      BROKER_NAME: 'Configured Alpha Trading',
      DEFAULT_MT5_SERVER: 'Configured-Alpha-Live',
      DISCOVERY_BASE_URL: 'https://directory.example',
    };
    const accounts = [
      saved('Committed endpoint account', broker.url),
      saved('Configured name account', 'Configured Alpha Trading', 200004),
      saved('Configured server account', 'Configured-Alpha-Live', 200005),
    ];
    authenticate(broker, accounts);
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);

    render(<NavigatorPanel />);

    expect(screen.getByText('200003: Committed endpoint account')).toBeInTheDocument();
    for (const account of accounts.slice(1)) {
      if (showAliases) {
        expect(screen.getByText(`${account.login}: ${account.name}`)).toBeInTheDocument();
        expect(favorites().getByText(new RegExp(account.name))).toBeInTheDocument();
      } else {
        expect(screen.queryByText(new RegExp(account.name))).not.toBeInTheDocument();
      }
    }
    expect(useAppStore.getState().savedAccounts).toEqual(accounts);
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
  });

  it('keeps an already authenticated Favorite selected without reopening login', async () => {
    const accounts = [saved('Alpha owner', brokerA.server), saved('Beta owner', brokerB.server)];
    authenticate(brokerA, accounts);
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);
    render(<NavigatorPanel />);

    await act(async () => {
      fireEvent.click(favorites().getByText(/Alpha owner/));
    });

    expect(screen.queryByRole('dialog', { name: 'Account login' })).not.toBeInTheDocument();
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: true, accountId: '200003' });
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
  });

  it('opens a prefilled login for an inactive Favorite from the authenticated broker', async () => {
    authenticate(brokerA, [saved('Alpha owner', brokerA.server), saved('Alpha other', brokerA.server, 200004)]);
    render(<NavigatorPanel />);

    fireEvent.click(favorites().getByText(/Alpha other/));

    expect(await screen.findByRole('dialog', { name: 'Account login' })).toHaveTextContent('200004 Alpha-Live');
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: true, accountId: '200003' });
  });

  it('adds and removes Favorites with the real store, retaining the preference on reload and across brokers', async () => {
    const foreign = { ...saved('Beta owner', 'Shared label'), brokerId: brokerB.id, serverUrl: brokerB.url };
    const local = { ...saved('Alpha owner', 'Shared label', 200003, false), brokerId: brokerA.id, serverUrl: brokerA.url };
    authenticate(brokerA, [local, foreign]);
    const firstRender = render(<NavigatorPanel />);

    fireEvent.contextMenu(screen.getByText('200003: Alpha owner'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add to Favorites' }));
    expect(favorites().getByText(/Alpha owner/)).toBeInTheDocument();
    expect(screen.queryByText(/Beta owner/)).not.toBeInTheDocument();
    firstRender.unmount();
    await act(async () => { await useAppStore.persist.rehydrate(); });
    const secondRender = render(<NavigatorPanel />);
    expect(favorites().getByText(/Alpha owner/)).toBeInTheDocument();

    fireEvent.contextMenu(favorites().getByText(/Alpha owner/));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from Favorites' }));
    expect(favorites().getByText('No favorite accounts yet')).toBeInTheDocument();
    secondRender.unmount();
    await act(async () => { await useAppStore.persist.rehydrate(); });
    render(<NavigatorPanel />);
    expect(favorites().getByText('No favorite accounts yet')).toBeInTheDocument();
    expect(useAppStore.getState().savedAccounts).toEqual([
      expect.objectContaining({ ...local, isFavorite: false, lastUsed: expect.any(Number) }), foreign,
    ]);

    act(() => {
      storeBroker(brokerB);
      commitBrokerAccountSessionScope({ authenticated: true, accountId: '200003', brokerId: brokerB.id, serverUrl: brokerB.url });
    });
    expect(favorites().getByText(/Beta owner/)).toBeInTheDocument();
    expect(screen.queryByText(/Alpha owner/)).not.toBeInTheDocument();
  });

  it('keeps saved Favorites and the saved account list available after logout (other-deployment accounts marked, not hidden)', async () => {
    const accounts = [saved('Alpha owner', brokerA.server), saved('Beta owner', brokerB.server)];
    authenticate(brokerA, accounts);
    const persisted = localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY);
    render(<NavigatorPanel />);

    act(() => {
      useAppStore.getState().setAuthenticated(false);
    });

    expect(screen.getByText('Click to login...')).toBeInTheDocument();
    expect(screen.getByText('200003: Alpha owner')).toBeInTheDocument();
    expect(screen.getByText('200003: Beta owner')).toBeInTheDocument();
    expect(favorites().getByText(/Alpha owner/)).toBeInTheDocument();
    fireEvent.click(favorites().getByText(/Beta owner/));
    expect(await screen.findByRole('dialog', { name: 'Account login' })).toHaveTextContent('200003 Beta-Live');
    expect(useAppStore.getState().savedAccounts).toEqual(accounts);
    expect(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY)).toBe(persisted);
  });

  it('opens interactive login even when a legacy cache contains an unexpired token', async () => {
    authenticate(brokerA, [saved('Alpha owner', brokerA.server), saved('Alpha other', brokerA.server, 200004)]);
    localStorage.setItem('rtx_account_sessions_v3', JSON.stringify({
      [JSON.stringify([brokerA.id, brokerA.url, '200004'])]: {
        brokerId: brokerA.id,
        serverUrl: brokerA.url,
        login: '200004',
        authToken: 'cached-token-200004',
        expiresAt: Date.now() + 60_000,
        updatedAt: Date.now(),
      },
    }));
    render(<NavigatorPanel />);

    await act(async () => {
      fireEvent.click(favorites().getByText(/Alpha other/));
    });

    expect(await screen.findByRole('dialog', { name: 'Account login' })).toHaveTextContent('200004 Alpha-Live');
    expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: true,
      accountId: '200003',
      authToken: 'shared-test-token',
    });
  });

  it.each([
    { name: 'switches to a vault-only saved account on a verified split API deployment', provableScope: true },
    { name: 'opens interactive login when the committed account lacks a provable vault route', provableScope: false },
  ])('$name', async ({ provableScope }) => {
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('indexedDB', new IDBFactory());
    const broker = { ...brokerA, url: 'https://primary.example' };
    const apiHostExt = 'https://external.example';
    const wsHost = 'wss://primary.example';
    const deployment = { brokerId: broker.id, apiHost: broker.url, apiHostExt, wsHost };
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', BROKER_ID: broker.id, API_HOST: broker.url, API_HOST_EXT: apiHostExt,
      WS_HOST: wsHost, DEFAULT_MT5_SERVER: broker.server, BROKER_ALLOWED_ORIGINS: apiHostExt,
    };
    localStorage.setItem('market_api_url', apiHostExt);
    localStorage.setItem(CONFIGURED_WEB_SESSION_KEY, JSON.stringify(createWebCredentialDeployment(deployment)));
    localStorage.setItem('auth_token', 'shared-test-token');
    localStorage.setItem('account_login', '200003');
    authenticate(broker, [
      { ...saved('Active account', broker.server), brokerId: broker.id, serverUrl: broker.url },
      { ...saved('Vault account', broker.server, 200004), brokerId: broker.id, serverUrl: broker.url },
    ]);
    await saveLogin({ brokerId: broker.id, serverUrl: apiHostExt, webDeployment: createWebCredentialDeployment(deployment) }, '200004', 'vault-only-fixture');
    loginMock.mockResolvedValue({ access_token: 'switched-fixture-token', broker_id: broker.id, account_login: 200004 });
    render(<NavigatorPanel />);
    if (!provableScope) {
      const unprovable = vi.spyOn(brokerPasswordRoutes, 'captureBrokerPasswordRoute').mockReturnValue({
        scope: { brokerId: broker.id, serverUrl: '' }, baseUrl: apiHostExt + '/api/v2',
        loginEndpoint: apiHostExt + '/api/v2/auth/login', isScopeCurrent: () => false,
      });
      try {
        await act(async () => { fireEvent.doubleClick(favorites().getByText(/Vault account/)); });
        expect(await screen.findByRole('dialog', { name: 'Account login' })).toHaveTextContent(`200004 ${broker.id}`);
        expect(unprovable).toHaveBeenCalled();
        expect(loginMock).not.toHaveBeenCalled();
      } finally {
        unprovable.mockRestore();
      }
      return;
    }
    await act(async () => { fireEvent.doubleClick(favorites().getByText(/Vault account/)); });
    await vi.waitFor(() => expect(useAppStore.getState().accountId).toBe('200004'));
    expect(loginMock).toHaveBeenCalledExactlyOnceWith(
      { username: '200004', password: 'vault-only-fixture', broker_id: broker.id },
      expect.objectContaining({ baseUrl: apiHostExt + '/api/v2', persistSession: false }),
    );
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain('vault-only-fixture');
  });
});
