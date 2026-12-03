import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigatorPanel } from './NavigatorPanel';
import { rememberAccountSession, SAVED_ACCOUNTS_STORAGE_KEY, useAppStore, type SavedAccount } from '../../store/useAppStore';
import { clearCachedAccountSessions } from '../../services/accountSessionCache';
import { commitBrokerAccountSessionScope } from '../../services/brokerSession';
import { forgetSavedLoginsForBroker, saveLogin } from '../../services/savedLogins';
import { createWebCredentialDeployment } from '../../services/webCredentialDeployment';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';

const tradeMocks = vi.hoisted(() => ({
  login: vi.fn(),
  directory: vi.fn(),
}));

vi.mock('../../api/trade', () => ({
  brokerV2Api: { getServers: vi.fn(), getBrokers: vi.fn() },
  authV2Api: { login: tradeMocks.login },
}));
vi.mock('../../services/api', () => ({ api: { auth: { logout: vi.fn() } } }));
vi.mock('../../services/brokerDirectory', () => ({ getCachedBrokerDirectory: tradeMocks.directory, loadAppBrokerDirectory: vi.fn() }));
vi.mock('../../startup/runAfterTerminalReady', () => ({ runAfterTerminalReady: () => () => undefined }));
vi.mock('../../startup/terminalFeatures', () => ({ openAccountFeature: { Component: () => null } }));
vi.mock('../LoginDialog', () => ({
  LoginDialog: ({ isOpen }: { isOpen: boolean }) => (isOpen ? <div role="dialog" aria-label="Account login" /> : null),
}));
vi.mock('../ChangePasswordDialog', () => ({ ChangePasswordDialog: () => null }));

const css = readFileSync(resolve(process.cwd(), 'src/components/layout/NavigatorPanel.css'), 'utf8');

const webPasswordScope = (brokerId: string, serverUrl: string) => ({
  brokerId, serverUrl,
  webDeployment: createWebCredentialDeployment({ brokerId, apiHost: serverUrl, apiHostExt: serverUrl, wsHost: serverUrl.replace(/^https:/, 'wss:') }),
});

const installDesktopScope = (brokerId: string, serverUrl: string) => {
  const runtime = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> };
  runtime.__RTX_RUNTIME_CONFIG__ = { BACKEND_TARGET: 'desktop', BROKER_ID: brokerId, API_HOST: serverUrl };
  tradeMocks.directory.mockReturnValue([{ broker_id: brokerId, server_url: serverUrl, active: true }]);
};

const authenticate = (login: string, token: string, refreshToken?: string, expiresAt?: number, account?: SavedAccount) => {
  localStorage.setItem('auth_token', token);
  useAppStore.getState().setAuthenticated(true, login, token, refreshToken, expiresAt, account);
};

describe('Navigator account type icons', () => {
  beforeEach(() => {
    tradeMocks.login.mockReset();
    tradeMocks.directory.mockReset().mockReturnValue(null);
    // Passwords live in the encrypted vault (IndexedDB), never in the session cache.
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('crypto', webcrypto);
    clearCachedAccountSessions();
    localStorage.clear();
    sessionStorage.clear();
    useAppStore.setState({ isAuthenticated: false, accountId: null, savedAccounts: [] });
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> }).__RTX_RUNTIME_CONFIG__;
    document.documentElement.classList.remove('rtx-skin-untitled-light');
    clearCachedAccountSessions();
    useAppStore.setState({ isAuthenticated: false, accountId: null, savedAccounts: [] });
    commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each(['Alpha', 'Beta'])('uses each %s account type in both Accounts and Favorites, independent of sibling or active account', brokerId => {
    const serverUrl = `https://${brokerId.toLowerCase()}.example`;
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('server_url', serverUrl);
    localStorage.setItem('rtx_broker_server', 'Shared server');
    const accounts: SavedAccount[] = (['demo', 'real', 'contest'] as const).map((accountType, index) => ({
      login: 200001 + index, name: `${accountType} owner`, server: 'Shared server', brokerId, serverUrl,
      accountType, isLive: true, isFavorite: true, lastUsed: 1,
    }));
    useAppStore.setState({ isAuthenticated: true, accountId: '200002', savedAccounts: accounts });
    commitBrokerAccountSessionScope({ authenticated: true, accountId: '200002', brokerId, serverUrl });
    render(<NavigatorPanel />);

    const favorites = within(screen.getByRole('region', { name: 'Favorites' }));
    for (const [index, type] of ['demo', 'real', 'contest'].entries()) {
      const label = `${type[0].toUpperCase()}${type.slice(1)} account`;
      expect(screen.getAllByRole('img', { name: label })).toHaveLength(2);
      const row = screen.getByText(`${200001 + index}: ${type} owner`).closest('.navigator-tree-item__row')!;
      const icon = within(row as HTMLElement).getByRole('img', { name: label });
      expect(icon).toHaveAttribute('data-account-type', type);
      expect(icon).toHaveAttribute('data-active', String(type === 'real'));
      expect(icon.querySelector('circle')).toHaveAttribute('fill', 'currentColor');
      expect(favorites.getByRole('img', { name: label })).toHaveAttribute('data-account-type', type);
    }
  });

  it('renders demo bookmarks as green Demo account icons and real bookmarks as yellow Real account icons', () => {
    const brokerId = 'Unknown-type-broker';
    const serverUrl = 'https://unknown.example';
    useAppStore.setState({ isAuthenticated: true, accountId: '200001', savedAccounts: [
      { login: 200002, name: 'Real Trader', server: 'Server', brokerId, serverUrl, isLive: true, isFavorite: true, lastUsed: 1 },
      { login: 200003, name: 'demo acc1', server: 'Server', brokerId, serverUrl, isLive: true, isFavorite: true, lastUsed: 2 },
    ] });
    commitBrokerAccountSessionScope({ authenticated: true, accountId: '200001', brokerId, serverUrl });
    render(<NavigatorPanel />);
    const realIcons = screen.getAllByRole('img', { name: 'Real account' });
    const demoIcons = screen.getAllByRole('img', { name: 'Demo account' });
    expect(realIcons).toHaveLength(3);
    expect(demoIcons).toHaveLength(2);
    for (const icon of realIcons) expect(icon).toHaveAttribute('data-account-type', 'real');
    for (const icon of demoIcons) expect(icon).toHaveAttribute('data-account-type', 'demo');
  });

  it.each([
    ['dark', '.navigator-panel', '#4ade80', '#facc15', '#60a5fa'],
    ['light', 'html.rtx-skin-untitled-light .navigator-panel', '#15803d', '#a16207', '#2563eb'],
  ])('keeps green Demo, yellow Real, and blue Contest colors in the %s theme', (_theme, selector, demo, real, contest) => {
    const block = css.slice(css.indexOf(`${selector} {`)).split('}')[0];
    expect(block).toContain(`--navigator-account-demo: ${demo};`);
    expect(block).toContain(`--navigator-account-real: ${real};`);
    expect(block).toContain(`--navigator-account-contest: ${contest};`);
    for (const type of ['demo', 'real', 'contest']) {
      expect(css).toContain(`[data-account-type="${type}"] { color: var(--navigator-account-${type}); }`);
    }
    expect(css).toContain('[data-active="true"] { opacity: 1; }');
  });

  it('groups demo-created and credential-login accounts under one broker node and styles non-connected accounts in grey', () => {
    const brokerId = 'alpha-broker';
    const serverUrl = 'https://alpha.example';
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('broker_name', 'Alpha');
    localStorage.setItem('server_url', serverUrl);
    useAppStore.setState({
      isAuthenticated: true,
      accountId: '200003',
      savedAccounts: [
        { login: 200003, name: 'demo acc1', server: 'Alpha', brokerId, serverUrl, accountType: 'demo', isLive: false, lastUsed: 2 },
        { login: 200091, name: 'Demo Trader', server: 'alpha-broker', brokerId, serverUrl, accountType: 'demo', isLive: false, lastUsed: 1 },
      ],
    });
    commitBrokerAccountSessionScope({ authenticated: true, accountId: '200003', brokerId, serverUrl });
    render(<NavigatorPanel />);

    expect(screen.getAllByText('Alpha')).toHaveLength(1);
    const activeLabel = screen.getByText('200003: demo acc1');
    const inactiveLabel = screen.getByText('200091: Demo Trader');
    const activeRow = activeLabel.closest('.navigator-tree-item__row')!;
    const inactiveRow = inactiveLabel.closest('.navigator-tree-item__row')!;
    expect(activeRow).toHaveAttribute('data-account-active', 'true');
    expect(inactiveRow).toHaveAttribute('data-account-active', 'false');
    expect(activeLabel).toHaveAttribute('data-account-active', 'true');
    expect(inactiveLabel).toHaveAttribute('data-account-active', 'false');
    expect(inactiveLabel).toHaveClass('navigator-tree-item__label--inactive');
    expect(within(activeRow as HTMLElement).getByRole('img', { name: 'Demo account' })).toHaveAttribute('data-active', 'true');
    expect(within(inactiveRow as HTMLElement).getByRole('img', { name: 'Demo account' })).toHaveAttribute('data-active', 'false');
    expect(css).toContain('.navigator-panel .navigator-account-icon[data-active="false"]');
    expect(css).toContain('color: var(--navigator-account-inactive, #71717a) !important;');
    expect(css).toContain('.navigator-panel .navigator-tree-item__row[data-account-active="false"] .navigator-tree-item__label');
    expect(css).toContain('color: var(--navigator-account-inactive-text, #71717a) !important;');

    const indexCss = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    const enterpriseLightCss = readFileSync(resolve(process.cwd(), 'src/styles/enterprise-light.css'), 'utf8');
    expect(indexCss).toContain('.navigator-tree-item__row:not([data-account-active="false"]):not([aria-disabled="true"]) .navigator-tree-item__label');
    expect(indexCss).toContain('.navigator-tree-item__row[data-account-active="false"] .navigator-tree-item__label');
    expect(enterpriseLightCss).toContain('.navigator-tree-item__row:not([data-account-active="false"]):not([aria-disabled="true"]) .navigator-tree-item__label');
    expect(enterpriseLightCss).toContain('.navigator-tree-item__row[data-account-active="false"] .navigator-tree-item__label');
  });

  it('switches between demo and real accounts using their opted-in passwords', async () => {
    const brokerId = 'alpha-broker';
    const serverUrl = 'https://alpha.example';
    installDesktopScope(brokerId, serverUrl);
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('broker_name', 'Alpha');
    localStorage.setItem('server_url', serverUrl);
    localStorage.setItem('rtx_broker_server', 'Alpha');

    await saveLogin({ brokerId, serverUrl }, '200003', 'demo-fixture');
    await saveLogin({ brokerId, serverUrl }, '200091', 'real-fixture');
    tradeMocks.login.mockImplementation(async ({ username }: { username: string }) => ({
      access_token: `issued-${username}`, account_login: Number(username), broker_id: brokerId,
    }));

    authenticate('200003', 'token-demo-200003', 'refresh-200003', Date.now() + 3600_000, {
      login: 200003,
      name: 'Demo Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'demo',
      isLive: false,
      lastUsed: 1,
    });
    authenticate('200091', 'token-real-200091', 'refresh-200091', Date.now() + 3600_000, {
      login: 200091,
      name: 'Real Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'real',
      isLive: true,
      lastUsed: 2,
    });

    render(<NavigatorPanel />);

    const demoRow = screen.getByText('200003: Demo Trader').closest('.navigator-tree-item__row')!;
    const realRow = screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')!;
    expect(demoRow).toHaveAttribute('data-account-active', 'false');
    expect(realRow).toHaveAttribute('data-account-active', 'true');

    fireEvent.doubleClick(demoRow);
    await waitFor(() => expect(useAppStore.getState().accountId).toBe('200003'));
    expect(useAppStore.getState().authToken).toBe('issued-200003');
    expect(screen.getByText('200003: Demo Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'true');
    expect(screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'false');

    fireEvent.doubleClick(screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')!);
    await waitFor(() => expect(useAppStore.getState().accountId).toBe('200091'));
    expect(useAppStore.getState().authToken).toBe('issued-200091');
    expect(screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'true');
    expect(screen.getByText('200003: Demo Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'false');
    expect(screen.queryByRole('dialog', { name: 'Account login' })).not.toBeInTheDocument();
  });

  it.each(['alpha-broker', 'beta-broker'])(
    'supports 10 accounts on %s where switching from account 1 to account 10 enables 10 and disables 1..9 in grey without login dialog',
    async brokerId => {
      const brokerLabel = `${brokerId.toUpperCase()} Server`;
      const serverUrl = `https://${brokerId}.example`;
      installDesktopScope(brokerId, serverUrl);
      localStorage.setItem('broker_id', brokerId);
      localStorage.setItem('broker_name', brokerLabel);
      localStorage.setItem('server_url', serverUrl);
      localStorage.setItem('rtx_broker_server', brokerLabel);

      const logins = Array.from({ length: 10 }, (_, idx) => 300001 + idx);
      await saveLogin({ brokerId, serverUrl }, String(logins[0]), 'first-fixture');
      await saveLogin({ brokerId, serverUrl }, String(logins[9]), 'tenth-fixture');
      tradeMocks.login.mockImplementation(async ({ username }: { username: string }) => ({
        access_token: `issued-${brokerId}-${username}`, account_login: Number(username), broker_id: brokerId,
      }));
      for (const [idx, login] of logins.entries()) {
        const isReal = idx % 2 === 0;
        authenticate(
          String(login),
          `token-${brokerId}-${login}`,
          `refresh-${brokerId}-${login}`,
          Date.now() + 3600_000,
          {
            login,
            name: `Account ${idx + 1}`,
            server: brokerLabel,
            brokerId,
            serverUrl,
            accountType: isReal ? 'real' : 'demo',
            isLive: isReal,
            lastUsed: idx + 1,
          },
        );
      }

      // Connect to Account 1 initially
      const firstLogin = logins[0];
      authenticate(
        String(firstLogin),
        `token-${brokerId}-${firstLogin}`,
        `refresh-${brokerId}-${firstLogin}`,
        Date.now() + 3600_000,
      );

      render(<NavigatorPanel />);

      const getRow = (idx: number) =>
        screen.getByText(`${logins[idx]}: Account ${idx + 1}`).closest('.navigator-tree-item__row') as HTMLElement;

      // Initially Account 1 is active, Accounts 2..10 are visible and disabled in grey
      for (let i = 0; i < 10; i++) {
        const row = getRow(i);
        const expectedActive = i === 0 ? 'true' : 'false';
        expect(row).toHaveAttribute('data-account-active', expectedActive);
        expect(within(row).getByRole('img')).toHaveAttribute('data-active', expectedActive);
      }

      // Single-clicking Account 10 must NOT switch or open the login dialog
      fireEvent.click(getRow(9));
      expect(useAppStore.getState().accountId).toBe(String(firstLogin));
      expect(screen.queryByRole('dialog', { name: 'Account login' })).not.toBeInTheDocument();

      // Double-clicking Account 10 connects Account 10 and disables Accounts 1..9 in grey
      fireEvent.doubleClick(getRow(9));
      const tenthLogin = logins[9];
      await waitFor(() => expect(useAppStore.getState().accountId).toBe(String(tenthLogin)));
      expect(useAppStore.getState().authToken).toBe(`issued-${brokerId}-${tenthLogin}`);
      expect(screen.queryByRole('dialog', { name: 'Account login' })).not.toBeInTheDocument();

      for (let i = 0; i < 10; i++) {
        const row = getRow(i);
        const expectedActive = i === 9 ? 'true' : 'false';
        expect(row).toHaveAttribute('data-account-active', expectedActive);
        expect(within(row).getByRole('img')).toHaveAttribute('data-active', expectedActive);
      }

      // Double-clicking Account 1 switches back to Account 1 and disables Accounts 2..10 in grey
      fireEvent.doubleClick(getRow(0));
      await waitFor(() => expect(useAppStore.getState().accountId).toBe(String(firstLogin)));
      expect(useAppStore.getState().authToken).toBe(`issued-${brokerId}-${firstLogin}`);
      expect(screen.queryByRole('dialog', { name: 'Account login' })).not.toBeInTheDocument();

      for (let i = 0; i < 10; i++) {
        const row = getRow(i);
        const expectedActive = i === 0 ? 'true' : 'false';
        expect(row).toHaveAttribute('data-account-active', expectedActive);
        expect(within(row).getByRole('img')).toHaveAttribute('data-active', expectedActive);
      }
    },
  );

  it('connects a demo with an opted-in password and prompts for an account without one', async () => {
    const brokerId = 'alpha-broker';
    const serverUrl = 'https://alpha.example';
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      BACKEND_TARGET: 'web',
      BROKER_ID: brokerId,
      API_HOST: serverUrl,
      API_HOST_EXT: serverUrl,
      WS_HOST: 'wss://alpha.example',
      DEFAULT_MT5_SERVER: 'Alpha',
      DISCOVERY_BASE_URL: 'https://directory.example',
    };
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('broker_name', 'Alpha');
    localStorage.setItem('server_url', serverUrl);
    localStorage.setItem('rtx_broker_server', 'Alpha');

    // User logged in with a Real account
    authenticate('200091', 'token-real-200091', 'refresh-200091', Date.now() + 3600_000, {
      login: 200091,
      name: 'Real Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'real',
      isLive: true,
      lastUsed: 2,
    });

    // The account is bookmarked and its password was saved by an explicit opt-in.
    await saveLogin(webPasswordScope(brokerId, serverUrl), '400001', 'Demo-Master-Pass-1');
    useAppStore.getState().addSavedAccount({
      login: 400001,
      name: 'New Demo',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'demo',
      isLive: false,
      lastUsed: 3,
    });

    tradeMocks.login.mockResolvedValue({
      access_token: 'issued-demo-token-400001',
      refresh_token: 'issued-demo-refresh-400001',
      expires_at: Math.floor((Date.now() + 3600_000) / 1000),
      account_login: 400001,
      broker_id: brokerId,
      user: { username: 'New Demo', account_type: 'demo' },
    });

    render(<NavigatorPanel />);

    const realRow = screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')!;
    const demoRow = screen.getByText('400001: New Demo').closest('.navigator-tree-item__row')!;
    expect(realRow).toHaveAttribute('data-account-active', 'true');
    expect(demoRow).toHaveAttribute('data-account-active', 'false');

    fireEvent.doubleClick(demoRow);

    await waitFor(() => expect(useAppStore.getState().accountId).toBe('400001'));
    expect(tradeMocks.login).toHaveBeenCalledOnce();
    expect(useAppStore.getState().authToken).toBe('issued-demo-token-400001');
    expect(screen.queryByRole('dialog', { name: 'Account login' })).not.toBeInTheDocument();
    expect(screen.getByText('400001: New Demo').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'true');
    expect(screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'false');

    // The former real session has no opted-in password.
    fireEvent.doubleClick(screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')!);
    expect(await screen.findByRole('dialog', { name: 'Account login' })).toBeInTheDocument();
    expect(useAppStore.getState().accountId).toBe('400001');
    expect(useAppStore.getState().authToken).toBe('issued-demo-token-400001');
    expect(tradeMocks.login).toHaveBeenCalledOnce();
    expect(screen.getByText('200091: Real Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'false');
    expect(screen.getByText('400001: New Demo').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'true');
  });

  it('signs in with the remembered password when switching to a saved account reference', async () => {
    const brokerId = 'alpha-broker';
    const serverUrl = 'https://alpha.example';
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      BACKEND_TARGET: 'web',
      BROKER_ID: brokerId,
      API_HOST: serverUrl,
      API_HOST_EXT: serverUrl,
      WS_HOST: 'wss://alpha.example',
      DEFAULT_MT5_SERVER: 'Alpha',
      DISCOVERY_BASE_URL: 'https://directory.example',
    };
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('broker_name', 'Alpha');
    localStorage.setItem('server_url', serverUrl);
    localStorage.setItem('rtx_broker_server', 'Alpha');

    // Account 200091 has a saved reference and a remembered password.
    rememberAccountSession({
      brokerId,
      serverUrl,
      login: 200091,
    });
    await saveLogin(webPasswordScope(brokerId, serverUrl), '200091', 'DemoPassword123');
    sessionStorage.clear(); // Simulate browser tab reload clearing sessionStorage

    useAppStore.getState().addSavedAccount({
      login: 200091,
      name: 'Demo Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'demo',
      isLive: false,
      lastUsed: 1,
    });

    // Account 200003 is currently connected
    authenticate('200003', 'valid-token-200003', 'refresh-200003', Date.now() + 3600_000, {
      login: 200003,
      name: 'Real Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'real',
      isLive: true,
      lastUsed: 2,
    });

    tradeMocks.login.mockResolvedValue({
      access_token: 'fresh-token-200091',
      expires_in: 3600,
      account_login: 200091,
      broker_id: brokerId,
      user: { username: 'Demo Trader', account_type: 'demo' },
    });

    render(<NavigatorPanel />);

    const demoRow = screen.getByText('200091: Demo Trader').closest('.navigator-tree-item__row')!;
    const realRow = screen.getByText('200003: Real Trader').closest('.navigator-tree-item__row')!;
    expect(demoRow).toHaveAttribute('data-account-active', 'false');
    expect(realRow).toHaveAttribute('data-account-active', 'true');

    fireEvent.doubleClick(demoRow);

    await waitFor(() => expect(useAppStore.getState().accountId).toBe('200091'));
    expect(tradeMocks.login).toHaveBeenCalledWith(
      { username: '200091', password: 'DemoPassword123', broker_id: brokerId },
      expect.objectContaining({ persistSession: false }),
    );
    expect(useAppStore.getState().isAuthenticated).toBe(true);
    expect(useAppStore.getState().authToken).toBe('fresh-token-200091');
    expect(localStorage.getItem('rtx_saved_username')).toBe('200091');
    expect(localStorage.getItem('rtx_last_login')).toBe('200091');
    expect(screen.queryByRole('dialog', { name: 'Account login' })).not.toBeInTheDocument();
    expect(screen.getByText('200091: Demo Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'true');
    expect(screen.getByText('200003: Real Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'false');
  });

  it('opens interactive login when the saved account password fails', async () => {
    const brokerId = 'alpha-broker';
    const serverUrl = 'https://alpha.example';
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      BACKEND_TARGET: 'web',
      BROKER_ID: brokerId,
      API_HOST: serverUrl,
      API_HOST_EXT: serverUrl,
      WS_HOST: 'wss://alpha.example',
      DEFAULT_MT5_SERVER: 'Alpha',
      DISCOVERY_BASE_URL: 'https://directory.example',
    };
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('broker_name', 'Alpha');
    localStorage.setItem('server_url', serverUrl);
    localStorage.setItem('rtx_broker_server', 'Alpha');
    localStorage.setItem('rtx_saved_username', '200003');
    localStorage.setItem('rtx_last_login', '200003');

    rememberAccountSession({
      brokerId,
      serverUrl,
      login: 200091,
    });
    await saveLogin(webPasswordScope(brokerId, serverUrl), '200091', 'DemoPassword123');

    useAppStore.getState().addSavedAccount({
      login: 200091,
      name: 'Demo Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'demo',
      isLive: false,
      lastUsed: 1,
    });
    authenticate('200003', 'valid-token-200003', 'refresh-200003', Date.now() + 3600_000, {
      login: 200003,
      name: 'Real Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'real',
      isLive: true,
      lastUsed: 2,
    });

    tradeMocks.login.mockRejectedValue(new Error('silent login failed'));

    render(<NavigatorPanel />);
    fireEvent.doubleClick(screen.getByText('200091: Demo Trader').closest('.navigator-tree-item__row')!);

    expect(await screen.findByRole('dialog', { name: 'Account login' })).toBeInTheDocument();
    await waitFor(() => expect(tradeMocks.login).toHaveBeenCalledOnce());
    expect(tradeMocks.login).toHaveBeenCalledWith(
      { username: '200091', password: 'DemoPassword123', broker_id: brokerId },
      expect.objectContaining({ persistSession: false }),
    );
    expect(useAppStore.getState()).toMatchObject({
      isAuthenticated: true,
      accountId: '200003',
      authToken: 'valid-token-200003',
    });
    expect(localStorage.getItem('rtx_saved_username')).toBe('200003');
    expect(localStorage.getItem('rtx_last_login')).toBe('200003');
    expect(screen.getByText('200003: Real Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'true');
    expect(screen.getByText('200091: Demo Trader').closest('.navigator-tree-item__row')).toHaveAttribute('data-account-active', 'false');
  });

  it('preserves remembered active login when switching routes directly to interactive login', async () => {
    const brokerId = 'alpha-broker';
    const serverUrl = 'https://alpha.example';
    (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> }).__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment',
      BACKEND_TARGET: 'web',
      BROKER_ID: brokerId,
      API_HOST: serverUrl,
      API_HOST_EXT: serverUrl,
      WS_HOST: 'wss://alpha.example',
      DEFAULT_MT5_SERVER: 'Alpha',
      DISCOVERY_BASE_URL: 'https://directory.example',
    };
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('broker_name', 'Alpha');
    localStorage.setItem('server_url', serverUrl);
    localStorage.setItem('rtx_broker_server', 'Alpha');
    localStorage.setItem('rtx_saved_username', '200003');
    localStorage.setItem('rtx_last_login', '200003');

    useAppStore.getState().addSavedAccount({
      login: 200091,
      name: 'Unscoped Demo',
      server: 'Alpha',
      accountType: 'demo',
      isLive: false,
      lastUsed: 1,
    });
    authenticate('200003', 'valid-token-200003', 'refresh-200003', Date.now() + 3600_000, {
      login: 200003,
      name: 'Real Trader',
      server: 'Alpha',
      brokerId,
      serverUrl,
      accountType: 'real',
      isLive: true,
      lastUsed: 2,
    });

    render(<NavigatorPanel />);
    fireEvent.doubleClick(screen.getByText('200091: Unscoped Demo').closest('.navigator-tree-item__row')!);

    expect(await screen.findByRole('dialog', { name: 'Account login' })).toBeInTheDocument();
    expect(tradeMocks.login).not.toHaveBeenCalled();
    expect(localStorage.getItem('rtx_saved_username')).toBe('200003');
    expect(localStorage.getItem('rtx_last_login')).toBe('200003');
  });
  const setupSwitchRace = async () => {
    const brokerId = 'Fixture';
    const serverUrl = 'https://switch.example';
    const runtime = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> };
    runtime.__RTX_RUNTIME_CONFIG__ = {
      CONFIG_SOURCE: 'deployment', BACKEND_TARGET: 'web', BROKER_ID: brokerId,
      API_HOST: serverUrl, API_HOST_EXT: serverUrl, WS_HOST: 'wss://switch.example',
      DEFAULT_MT5_SERVER: 'Fixture', DISCOVERY_BASE_URL: 'https://directory.example',
    };
    localStorage.setItem('broker_id', brokerId);
    localStorage.setItem('server_url', serverUrl);
    const account = (login: number, name: string) => ({ login, name, server: 'Fixture', brokerId, serverUrl, isLive: false, lastUsed: 1 });
    authenticate('10001', 'active-token', undefined, undefined, account(10001, 'Active'));
    useAppStore.getState().addSavedAccount(account(10002, 'First'));
    useAppStore.getState().addSavedAccount(account(10003, 'Second'));
    await saveLogin(webPasswordScope(brokerId, serverUrl), '10002', 'first-fixture');
    render(<NavigatorPanel />);
    return { brokerId, serverUrl };
  };

  const select = (name: string) => fireEvent.doubleClick(screen.getByText(name).closest('.navigator-tree-item__row')!);

  it('does not sign in using references from another broker or server', async () => {
    const { brokerId, serverUrl } = await setupSwitchRace();
    rememberAccountSession({ brokerId: 'Other', serverUrl, login: 10003, expiresAt: Date.now() + 60_000 });
    rememberAccountSession({ brokerId, serverUrl: 'https://elsewhere.example', login: 10003, expiresAt: Date.now() + 60_000 });
    select('10003: Second');
    expect(await screen.findByRole('dialog', { name: 'Account login' })).toBeInTheDocument();
    expect(useAppStore.getState()).toMatchObject({ accountId: '10001', authToken: 'active-token' });
    expect(tradeMocks.login).not.toHaveBeenCalled();
  });

  it('does not submit a saved password after logout during the vault read', async () => {
    await setupSwitchRace();
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let resume!: () => void;
    const read = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      await new Promise<void>(resolve => { resume = resolve; });
      return decrypt(...args);
    });
    select('10002: First');
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    act(() => useAppStore.getState().logout());
    await act(async () => resume());
    await screen.findByText('10002: First');
    expect(tradeMocks.login).not.toHaveBeenCalled();
    expect(useAppStore.getState()).toMatchObject({ isAuthenticated: false, authToken: null });
    read.mockRestore();
  });

  it('discards the pending login response after a competing switch commits', async () => {
    const { brokerId, serverUrl } = await setupSwitchRace();
    let complete!: (response: object) => void;
    await saveLogin(webPasswordScope(brokerId, serverUrl), '10003', 'second-fixture');
    tradeMocks.login
      .mockImplementationOnce(() => new Promise<object>(resolve => { complete = resolve; }))
      .mockResolvedValueOnce({ access_token: 'winning-token', broker_id: brokerId, account_login: 10003 });
    select('10002: First');
    await waitFor(() => expect(tradeMocks.login).toHaveBeenCalledOnce());
    select('10003: Second');
    await waitFor(() => expect(useAppStore.getState().accountId).toBe('10003'));
    await act(async () => complete({ access_token: 'obsolete-token', broker_id: brokerId, account_login: 10002 }));
    expect(useAppStore.getState()).toMatchObject({ accountId: '10003', authToken: 'winning-token' });
    expect(tradeMocks.login.mock.calls[0][1].signal.aborted).toBe(true);
    expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain('first-fixture');
  });

  it('discards a switch when cross-tab Logout and Forget clears the session before the vault transaction callback', async () => {
    const { brokerId } = await setupSwitchRace();
    vi.resetModules();
    const { forgetAllSavedLogins: remoteForget } = await import('../../services/savedLogins');
    let complete!: (response: object) => void;
    tradeMocks.login.mockImplementation(() => new Promise<object>(resolve => { complete = resolve; }));
    select('10002: First');
    await waitFor(() => expect(tradeMocks.login).toHaveBeenCalledOnce());
    const dispatch = window.dispatchEvent.bind(window);
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent').mockImplementation(event => (
      event.type === 'rtx5_saved_login_revision' ? true : dispatch(event)
    ));
    let wipe: Promise<void> | undefined;
    const get = IDBObjectStore.prototype.get;
    const getSpy = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key) {
      const request = get.call(this, key);
      if (key === 'autofill-revision') {
        getSpy.mockRestore();
        request.addEventListener('success', () => {
          localStorage.removeItem('auth_token');
          localStorage.removeItem('account_login');
          wipe = remoteForget();
        }, { once: true });
      }
      return request;
    });
    try {
      await act(async () => complete({ access_token: 'late-fixture-token', broker_id: brokerId, account_login: 10002 }));
      await waitFor(() => expect(tradeMocks.login.mock.calls[0][1].signal.aborted).toBe(true));
      expect(wipe).toBeDefined();
      await wipe;
      expect(localStorage.getItem('auth_token')).toBeNull();
      expect(localStorage.getItem('account_login')).toBeNull();
      expect(useAppStore.getState().accountId).toBe('10001');
    } finally {
      getSpy.mockRestore();
      dispatchSpy.mockRestore();
    }
  });

  it('cancels the matching switch as soon as Delete is confirmed', async () => {
    const { brokerId } = await setupSwitchRace();
    let complete!: (response: object) => void;
    tradeMocks.login.mockImplementation(() => new Promise<object>(resolve => { complete = resolve; }));
    const row = screen.getByText('10002: First').closest('.navigator-tree-item__row')!;
    fireEvent.doubleClick(row);
    await waitFor(() => expect(tradeMocks.login).toHaveBeenCalledOnce());
    const { signal } = tradeMocks.login.mock.calls[0][1];
    fireEvent.contextMenu(row);
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Delete' }));
    expect(signal.aborted).toBe(false);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    expect(signal.aborted).toBe(true);
    await act(async () => complete({ access_token: 'late-fixture-token', broker_id: brokerId, account_login: 10002 }));
    await waitFor(() => expect(useAppStore.getState().savedAccounts.some(account => account.login === 10002)).toBe(false));
    expect(localStorage.getItem('auth_token')).toBe('active-token');
  });

  it.each(['vault event', 'delayed vault event', 'missing bookmark'] as const)(
    'discards a delayed saved-account switch response after Forget via %s', async mode => {
      const { brokerId } = await setupSwitchRace();
      let complete!: (response: object) => void;
      tradeMocks.login.mockImplementation(() => new Promise<object>(resolve => { complete = resolve; }));
      select('10002: First');
      await waitFor(() => expect(tradeMocks.login).toHaveBeenCalledOnce());
      const dispatch = window.dispatchEvent.bind(window);
      const dispatchSpy = vi.spyOn(window, 'dispatchEvent').mockImplementation(event => (
        event.type === 'rtx5_saved_login_revision' ? true : dispatch(event)
      ));
      const remaining = () => JSON.stringify(useAppStore.getState().savedAccounts.filter(account => account.login !== 10002));
      try {
        if (mode !== 'missing bookmark') await forgetSavedLoginsForBroker(brokerId, '10002');
        if (mode === 'vault event') {
          dispatch(new StorageEvent('storage', { key: 'rtx5_saved_login_revision', storageArea: localStorage }));
          expect(tradeMocks.login.mock.calls[0][1].signal.aborted).toBe(true);
        }
        if (mode !== 'delayed vault event') localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, remaining());
        await act(async () => complete({ access_token: 'late-fixture-token', broker_id: brokerId, account_login: 10002 }));
        await waitFor(() => expect(tradeMocks.login.mock.calls[0][1].signal.aborted).toBe(true));
        await screen.findByText('10002: First');
        expect(useAppStore.getState()).toMatchObject({ accountId: '10001', authToken: 'active-token' });
        expect(localStorage.getItem('auth_token')).not.toBe('late-fixture-token');
        if (mode === 'delayed vault event') localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, remaining());
        act(() => {
          dispatch(new StorageEvent('storage', { key: SAVED_ACCOUNTS_STORAGE_KEY, storageArea: localStorage }));
        });
        expect(useAppStore.getState().savedAccounts.some(account => account.login === 10002)).toBe(false);
        expect(screen.queryByText('10002: First')).not.toBeInTheDocument();
      } finally {
        dispatchSpy.mockRestore();
      }
    },
  );

  it('deletes a guest dummy saved account via context menu Delete confirmation without native confirm (BUG-0159)', async () => {
    localStorage.setItem(SAVED_ACCOUNTS_STORAGE_KEY, JSON.stringify([{
      login: 999888,
      name: 'QA Dummy',
      server: 'Buldak_LTD-Live',
      brokerId: 'buldak',
      serverUrl: 'https://buldakwebterminal.orrnn.com',
      accountType: 'demo',
      isLive: false,
      lastUsed: 1_700_000_000_000,
    }]));
    const parsed = JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY) || '[]');
    useAppStore.setState({ isAuthenticated: false, accountId: '', savedAccounts: parsed });
    render(<NavigatorPanel />);

    const label = await screen.findByText('999888: QA Dummy');
    const row = label.closest('.navigator-tree-item__row')!;
    fireEvent.contextMenu(row);

    const menu = screen.getByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete' }));

    const popover = await screen.findByRole('alertdialog', { name: 'Remove account 999888 from saved list?' });
    fireEvent.click(within(popover).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(useAppStore.getState().savedAccounts.some(account => account.login === 999888)).toBe(false);
      expect(JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY) || '[]')).toEqual([]);
    });
  });
});
