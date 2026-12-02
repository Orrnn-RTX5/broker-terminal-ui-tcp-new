// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { useRef, useState } from 'react';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoginDialog } from './LoginDialog';
import { ToastContainer } from './notifications/Toast';
import { useNotifications } from '../hooks/useNotifications';
import { useAppStore } from '../store/useAppStore';
import { useTerminalToastStore } from '../store/useTerminalToastStore';
import { loadSavedLogin, saveLogin, savedLoginScopeKey } from '../services/savedLogins';
import { saveLogin as savePreviousLogin } from '../test/fixtures/savedLogins.1.2.20';
import { failVaultOpen, legacyLoginKey, readVaultKeys } from '../test/fixtures/savedLoginVaultKeys';
import { captureBrokerPasswordRoute } from '../services/brokerPasswordRoute';
import { createWebCredentialDeployment } from '../services/webCredentialDeployment';
import { getCommittedBrokerAccountSessionScope, onSessionChange, persistBrokerSessionDiscovery } from '../services/brokerSession';
import { useAppSessionLifecycle } from '../app/session/useAppSessionLifecycle';
import type { AuthTokenResponse } from '../types/api';

const runtime = vi.hoisted(() => ({ login: vi.fn() }));
const scope = { brokerId: 'runtime-broker', serverUrl: 'https://broker.test' };
const currentScope = () => captureBrokerPasswordRoute(scope.brokerId, scope.serverUrl).scope;
vi.mock('../api/trade', () => ({ authV2Api: { login: runtime.login } }));
vi.mock('../services/brokerSession', async importOriginal => ({
  ...await importOriginal<typeof import('../services/brokerSession')>(),
  persistBrokerSessionDiscovery: vi.fn(),
}));
vi.mock('../services/brokerDirectory', () => ({ loadAppBrokerDirectory: async () => [{ broker_id: 'runtime-broker', broker_name: 'Runtime Broker', server_url: 'https://broker.test' }] }));
vi.mock('../hooks/useUiTranslation', () => ({ useUiTranslation: () => (text: string) => text }));
vi.mock('../config/backendTarget.js', async importOriginal => ({
  ...await importOriginal<typeof import('../config/backendTarget.js')>(),
  isDesktopBackendTarget: () => false,
  getBackendTarget: () => 'https://broker.test',
  resolveBrokerExtApiUrl: () => 'https://broker.test',
  resolveBrokerBackendUrl: () => 'https://broker.test',
}));

beforeEach(() => {
  (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__ = { CONFIG_SOURCE: 'deployment', API_HOST: 'https://broker.test', WS_HOST: 'wss://broker.test', BROKER_ID: 'runtime-broker', DEFAULT_MT5_SERVER: 'Runtime Broker' };
  localStorage.clear();
  sessionStorage.clear();
  useAppStore.getState().reset();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
  runtime.login.mockReset().mockResolvedValue({ access_token: 'fixture-token', account_login: 12345, broker_id: 'runtime-broker' });
});
afterEach(() => {
  delete (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__;
  useTerminalToastStore.setState({ toasts: [], owner: null });
  vi.unstubAllGlobals();
});

const openDialog = () => render(<LoginDialog isOpen onClose={vi.fn()} lockedBrokerId="runtime-broker" />);
const ready = async () => {
  await screen.findByText('Server online');
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeEnabled());
};
const enterCredentials = () => {
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '12345' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
};

const previousScope = { ...scope, serverUrl: 'https://previous.broker.test' };
const reentryNotice = 'Please re-enter your password once after this update.';

function LoginWithNotifications({ onClose }: { onClose?: () => void }) {
  const [isOpen, setOpen] = useState(true);
  const { activeToasts } = useNotifications({ wsConnection: null });
  return (
    <>
      {isOpen && <LoginDialog isOpen onClose={() => { setOpen(false); onClose?.(); }} lockedBrokerId="runtime-broker" />}
      <ToastContainer notifications={activeToasts} />
    </>
  );
}

it.each([
  ['unavailable', true],
  ['blocked', true],
  ['unavailable', false],
  ['blocked', false],
] as const)('publishes manual login and warns only on opt-in when the vault is %s (Save password %s)', async (failure, optedIn) => {
  const open = vi.spyOn(indexedDB, 'open');
  runtime.login.mockImplementationOnce(async () => {
    open.mockClear().mockImplementation(() => failVaultOpen(failure));
    return { access_token: 'fixture-token', account_login: 12345, broker_id: 'runtime-broker' };
  });
  try {
    render(<LoginWithNotifications />);
    enterCredentials();
    await ready();
    const save = screen.getByRole('checkbox', { name: 'Save password' });
    expect(save).not.toBeChecked();
    if (optedIn) fireEvent.click(save);
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(screen.queryByLabelText('Account ID')).not.toBeInTheDocument());
    expect(useAppStore.getState().isAuthenticated).toBe(true);
    expect(open).toHaveBeenCalled();
    if (optedIn) {
      const toast = await screen.findByText('Your password was not saved.');
      expect(toast).toBeVisible();
      expect(toast.closest('.rtx-notification-toast-region')).not.toBeNull();
      act(() => useAppStore.getState().logout());
      expect(screen.queryByText('Your password was not saved.')).not.toBeInTheDocument();
    } else {
      expect(open).toHaveBeenCalledOnce();
      expect(screen.queryByText('Your password was not saved.')).not.toBeInTheDocument();
    }
  } finally {
    open.mockRestore();
  }
});

it('clears the prior warning when a different broker commits the same numeric account', async () => {
  const brokerSession = await vi.importActual<typeof import('../services/brokerSession')>('../services/brokerSession');
  vi.mocked(persistBrokerSessionDiscovery).mockImplementationOnce(brokerSession.persistBrokerSessionDiscovery);
  const open = vi.spyOn(indexedDB, 'open');
  runtime.login.mockImplementationOnce(async () => {
    open.mockImplementation(() => failVaultOpen('blocked'));
    return { access_token: 'first-token', account_login: 12345, broker_id: scope.brokerId };
  });
  const sessionChange = vi.fn();
  const unsubscribe = onSessionChange(sessionChange);
  try {
    render(<LoginWithNotifications />);
    enterCredentials();
    await ready();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(await screen.findByText('Your password was not saved.')).toBeVisible();
    expect(useTerminalToastStore.getState().toasts).toHaveLength(1);
    expect(getCommittedBrokerAccountSessionScope()).toMatchObject({ brokerId: scope.brokerId, accountId: '12345' });
    sessionChange.mockClear();

    const runtimeConfig = (window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> }).__RTX_RUNTIME_CONFIG__!;
    runtimeConfig.BROKER_ID = 'other-broker';
    const loginResponse = {
      broker_id: 'other-broker', server_url: scope.serverUrl, access_token: 'second-token', account_login: 12345,
    } satisfies AuthTokenResponse;
    act(() => {
      brokerSession.persistBrokerSessionDiscovery(loginResponse, { notifySessionChange: false, notifyAuthTokenUpdate: false });
      useAppStore.getState().setAuthenticated(true, String(loginResponse.account_login), loginResponse.access_token);
    });

    expect(getCommittedBrokerAccountSessionScope()).toMatchObject({ brokerId: 'other-broker', accountId: '12345' });
    expect(sessionChange).toHaveBeenCalledExactlyOnceWith('token_rotation');
    expect(useTerminalToastStore.getState().toasts).toHaveLength(0);
    expect(screen.queryByText('Your password was not saved.')).not.toBeInTheDocument();
  } finally {
    unsubscribe();
    open.mockRestore();
  }
});

it('does not queue a warning when an expired login response triggers logout during commit', async () => {
  const brokerSession = await vi.importActual<typeof import('../services/brokerSession')>('../services/brokerSession');
  vi.mocked(persistBrokerSessionDiscovery).mockImplementationOnce(brokerSession.persistBrokerSessionDiscovery);
  const open = vi.spyOn(indexedDB, 'open');
  runtime.login.mockImplementationOnce(async () => {
    open.mockClear().mockImplementation(() => failVaultOpen('blocked'));
    return { access_token: 'expired-token', account_login: 12345, broker_id: scope.brokerId, expires_at: Date.now() - 1000 };
  });
  const onSessionEnded = vi.fn();
  const onClose = vi.fn();
  const noop = () => {};
  function LoginWithSessionLifecycle() {
    useAppSessionLifecycle({
      freshSessionHandoff: null,
      isAuthenticated: false,
      setIsAuthenticated: noop,
      setIsAutoAuthenticating: noop,
      accountId: '',
      setAccountId: noop,
      accountIdRef: useRef(''),
      isAuthenticatedRef: useRef(false),
      lastObservedAuthTokenRef: useRef<string | null>(null),
      sessionRestoreStartedRef: useRef(true),
      authSessionGenerationRef: useRef(0),
      clearLocalAccountState: noop,
      onSessionEnded,
    });
    return <LoginWithNotifications onClose={onClose} />;
  }
  try {
    render(<LoginWithSessionLifecycle />);
    enterCredentials();
    await ready();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(open).toHaveBeenCalled();
    expect(onSessionEnded).toHaveBeenCalledOnce();
    expect(onSessionEnded.mock.invocationCallOrder[0]).toBeLessThan(onClose.mock.invocationCallOrder[0]);
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(useTerminalToastStore.getState().toasts).toHaveLength(0);
    expect(screen.queryByText('Your password was not saved.')).not.toBeInTheDocument();
  } finally {
    open.mockRestore();
  }
});

it.each(['checked', 'unchecked'] as const)('clears all 1.2.20 rows after manual sign-in with Save password %s', async choice => {
  const account = {
    ...scope, login: 12345, name: 'Saved trader', server: 'Runtime Broker', isLive: true, lastUsed: 1,
  };
  useAppStore.setState({ savedAccounts: [account] });
  await savePreviousLogin(scope, '12345', 'previous-fixture');
  await savePreviousLogin(previousScope, '12345', 'previous-fixture');
  await savePreviousLogin(scope, '54321', 'other-account-fixture');
  const read = vi.spyOn(IDBObjectStore.prototype, 'get');
  const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll');
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor');
  const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
  const legacyKeys = [legacyLoginKey(scope, '12345'), legacyLoginKey(previousScope, '12345')];
  const first = render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} lockedBrokerId="runtime-broker" />);
  try {
    await ready();
    await screen.findByText(reentryNotice);
    expect(useAppStore.getState().savedAccounts).toContainEqual(account);
    expect(screen.getByLabelText('Account ID')).toHaveValue('12345');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Save password' })).not.toBeChecked();
    fireEvent.submit(screen.getByRole('button', { name: 'Log in' }).closest('form')!);
    expect(runtime.login).not.toHaveBeenCalled();
    expect(decrypt).not.toHaveBeenCalled();
    for (const key of legacyKeys) expect(read).not.toHaveBeenCalledWith(key);
    expect(scan).not.toHaveBeenCalled();
    expect(cursor).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    scan.mockRestore();
    cursor.mockRestore();
    decrypt.mockRestore();
  }
  first.unmount();

  render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} lockedBrokerId="runtime-broker" />);
  await ready();
  expect(screen.queryByText(reentryNotice)).toBeNull();
  enterCredentials();
  if (choice === 'checked') fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(useAppStore.getState().isAuthenticated).toBe(true));
  expect(runtime.login).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ password: 'fixture-password' }), expect.any(Object));
  const keys = await readVaultKeys();
  const exactKey = `login:${JSON.stringify([savedLoginScopeKey(currentScope()), '12345'])}`;
  expect(keys.filter(key => typeof key === 'string' && /^(?:direct-)?login:/.test(key))).toEqual([
    legacyLoginKey(scope, '54321'),
    ...(choice === 'checked' ? [exactKey] : []),
  ].sort());
  expect(await loadSavedLogin(currentScope(), '12345')).toEqual(
    choice === 'checked' ? { login: '12345', password: 'fixture-password' } : null,
  );
});

it('keeps every 1.2.20 row after rejected manual sign-in', async () => {
  await savePreviousLogin(scope, '12345', 'previous-fixture');
  await savePreviousLogin(previousScope, '12345', 'previous-fixture');
  const originalKeys = await readVaultKeys();
  runtime.login.mockRejectedValue(new Error('Invalid login'));

  render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} lockedBrokerId="runtime-broker" />);
  await ready();
  await screen.findByText(reentryNotice);
  enterCredentials();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await screen.findByText('Invalid login');
  expect(runtime.login).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ password: 'fixture-password' }), expect.any(Object));
  expect(await readVaultKeys()).toEqual(originalKeys);
});

// Deterministic vault: every hook restore resolves in microtasks (null —
// nothing saved yet in these flows), so every ready() below is independent of
// vault timing under load. Direct loadSavedLogin assertions keep using the
// real vault (restore the spy first); reopen flows are untouched. saveLogin is
// a different function and is never mocked: saves still hit the real vault.
const steadyVault = async () => {
  const savedLogins = await import('../services/savedLogins');
  const spy = vi.spyOn(savedLogins, 'loadSavedLogin').mockResolvedValue(null);
  return () => spy.mockRestore();
};

it('saves on successful opt-in login and fills the masked password on reopening', async () => {
  const unvault = await steadyVault();
  const first = openDialog();
  await ready();
  expect(screen.getByRole('checkbox', { name: 'Save password' })).not.toBeChecked();
  enterCredentials();
  await ready();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(useAppStore.getState().isAuthenticated).toBe(true));
  unvault();
  expect(await loadSavedLogin(currentScope(), '12345')).toEqual({ login: '12345', password: 'fixture-password' });
  expect(localStorage.getItem('rtx_saved_password')).toBeNull();
  first.unmount();
  openDialog();
  await ready();
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue('fixture-password'));
  expect(screen.getByLabelText('Password')).toHaveClass('rtx-secret-input');
  expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
  expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'off');
  expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeChecked();
});

it.each([
  { change: 'HTTPS host with an older vault record', previousUrl: 'https://previous.broker.test', configured: false },
  { change: 'HTTPS host with a deployment-bound vault record', previousUrl: 'https://previous.broker.test', configured: true },
  { change: 'WebSocket origin', previousUrl: scope.serverUrl, configured: true },
])('requires a fresh password after the same broker and login change $change', async ({ previousUrl, configured }) => {
  const previousScope = configured ? {
    ...scope, serverUrl: previousUrl,
    webDeployment: createWebCredentialDeployment({ brokerId: scope.brokerId, apiHost: previousUrl, apiHostExt: previousUrl, wsHost: 'wss://previous.broker.test' }),
  } : { ...scope, serverUrl: previousUrl };
  await saveLogin(previousScope, '12345', 'previous-endpoint-password');
  render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} lockedBrokerId="runtime-broker" />);
  await ready();

  expect(screen.getByLabelText('Account ID')).toHaveValue('12345');
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(screen.getByRole('checkbox', { name: 'Save password' })).not.toBeChecked();
  fireEvent.submit(screen.getByRole('button', { name: 'Log in' }).closest('form')!);
  expect(runtime.login).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'current-endpoint-password' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(useAppStore.getState().isAuthenticated).toBe(true));
  expect(runtime.login).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ password: 'current-endpoint-password' }), expect.any(Object));
  expect(await loadSavedLogin(currentScope(), '12345')).toEqual({ login: '12345', password: 'current-endpoint-password' });
  expect(await loadSavedLogin(previousScope, '12345')).toEqual({ login: '12345', password: 'previous-endpoint-password' });
});

it('aborts a deferred interactive login on logout and never commits its stale response', async () => {
  const unvault = await steadyVault();
  let finish!: (data: { access_token: string; account_login: number; broker_id: string }) => void;
  runtime.login.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const onLoginSuccess = vi.fn();
  render(<LoginDialog isOpen onClose={vi.fn()} onLoginSuccess={onLoginSuccess} lockedBrokerId="runtime-broker" />);
  await ready();
  enterCredentials();
  await ready();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(runtime.login).toHaveBeenCalledOnce());

  act(() => useAppStore.getState().logout());
  expect(runtime.login.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => finish({ access_token: 'stale-token', account_login: 12345, broker_id: 'runtime-broker' }));

  expect(useAppStore.getState().isAuthenticated).toBe(false);
  expect(localStorage.getItem('auth_token')).toBeNull();
  expect(onLoginSuccess).not.toHaveBeenCalled();
  unvault();
  expect(await loadSavedLogin(currentScope(), '12345')).toBeNull();
});

it('shows the migration notice once per affected account and keeps its marker across reopening', async () => {
  const legacyKey = 'rtx_account_sessions_v2';
  const legacyRows = Object.fromEntries(['12345', '54321', '98765'].map(login => [login, {
    ...scope, login, authSecret: 'fixture-xor-blob',
  }]));
  await saveLogin(currentScope(), '98765', 'vault-fixture');
  localStorage.setItem(legacyKey, JSON.stringify(legacyRows));
  const notice = 'Please re-enter your password once after this update.';
  const first = render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} lockedBrokerId="runtime-broker" />);

  await screen.findByText(notice);
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(localStorage.getItem(legacyKey)).toBeNull();
  expect(localStorage.getItem('rtx_legacy_password_reentry_v1:["runtime-broker","12345"]')).toBe('notified');

  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '98765' } });
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue('vault-fixture'));
  expect(screen.queryByText(notice)).toBeNull();
  expect(localStorage.getItem('rtx_legacy_password_reentry_v1:["runtime-broker","98765"]')).toBeNull();
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '54321' } });
  await screen.findByText(notice);
  first.unmount();

  render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} lockedBrokerId="runtime-broker" />);
  await ready();
  expect(screen.queryByText(notice)).toBeNull();
});

it('does not save passwords from unchecked or rejected logins', async () => {
  const unvault = await steadyVault();
  const first = openDialog();
  await ready();
  enterCredentials();
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(useAppStore.getState().isAuthenticated).toBe(true));
  unvault();
  expect(await loadSavedLogin(currentScope(), '12345')).toBeNull();
  first.unmount();
  runtime.login.mockRejectedValue(new Error('Invalid login'));
  const unvault2 = await steadyVault();
  openDialog();
  await ready();
  enterCredentials();
  await ready();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await screen.findByText('Invalid login');
  unvault2();
  expect(await loadSavedLogin(currentScope(), '12345')).toBeNull();
});

it('forgets the saved password when unchecked without requiring another login', async () => {
  await saveLogin(currentScope(), '12345', 'fixture-password');
  openDialog();
  await ready();
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue('fixture-password'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));
  await waitFor(async () => expect(await loadSavedLogin(currentScope(), '12345')).toBeNull());
  expect(runtime.login).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue(''));
});

it('drops the password when removing characters or changing the account ID', async () => {
  await saveLogin(currentScope(), '12345', 'fixture-password');
  openDialog();
  await ready();
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue('fixture-password'));
  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '1234' } });
  expect(screen.getByLabelText('Account ID')).toHaveValue('1234');
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(screen.getByRole('checkbox', { name: 'Save password' })).not.toBeChecked();

  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '54321' } });
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(screen.getByRole('checkbox', { name: 'Save password' })).not.toBeChecked();
});

it('keeps Account ID and password empty after the user deletes the previous saved ID', async () => {
  await saveLogin(currentScope(), '12345', 'fixture-password');
  openDialog();
  await ready();
  await waitFor(() => expect(screen.getByLabelText('Account ID')).toHaveValue('12345'));
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue('fixture-password'));

  fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '' } });
  await ready();
  expect(screen.getByLabelText('Account ID')).toHaveValue('');
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(screen.getByRole('checkbox', { name: 'Save password' })).not.toBeChecked();
});

it('keeps a manually typed password when editing or clearing Account ID and saves it on login', async () => {
  const unvault = await steadyVault();
  try {
    openDialog();
    await ready();
    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '20003' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'manual-secret' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Save password' }));

    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '2000' } });
    expect(screen.getByLabelText('Password')).toHaveValue('manual-secret');
    expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeChecked();

    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '' } });
    expect(screen.getByLabelText('Password')).toHaveValue('manual-secret');

    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: '20004' } });
    expect(screen.getByLabelText('Password')).toHaveValue('manual-secret');
    expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeChecked();

    runtime.login.mockResolvedValueOnce({ access_token: 'tok-20004', account_login: 20004, broker_id: 'runtime-broker' });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(useAppStore.getState().isAuthenticated).toBe(true));
    expect(runtime.login).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ username: '20004', password: 'manual-secret' }),
      expect.any(Object),
    );
  } finally {
    unvault();
  }
  expect(await loadSavedLogin(currentScope(), '20004')).toEqual({ login: '20004', password: 'manual-secret' });
});

// Deterministic restore-race regression test: no timeout options anywhere —
// every wait uses default budgets and targets a locally-controlled state
// transition. The vault restore is held pending behind a manual gate, so the
// test ENTERS the exact race window the full suite hits under load (restore
// in-flight while waiting on the checkbox) and then releases it. If the gate
// never resolved, the final wait would time out and fail — the test is
// sensitive to the race by construction.
it('keeps Save password disabled until the vault restore settles', async () => {
  const savedLogins = await import('../services/savedLogins');
  let resolveRestore!: (value: Awaited<ReturnType<typeof loadSavedLogin>>) => void;
  const restoreGate = new Promise<Awaited<ReturnType<typeof loadSavedLogin>>>((resolve) => { resolveRestore = resolve; });
  const restoreSpy = vi.spyOn(savedLogins, 'loadSavedLogin').mockReturnValue(restoreGate);
  try {
    openDialog();
    await screen.findByText('Server online');
    // Restore effect has started (spy called ⇒ setRestoring(true) queued)...
    await waitFor(() => expect(restoreSpy).toHaveBeenCalled());
    // ...and once React re-renders, the checkbox reflects it. Waiting (not a
    // sync assert) because the re-render lands on a later microtask.
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeDisabled());
    // End the restore; the checkbox must enable on the real readiness signal.
    resolveRestore(null);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Save password' })).toBeEnabled());
  } finally {
    restoreSpy.mockRestore();
  }
});

it.each([502, 200])('rejects a held %s after another vault instance forgets the autofilled password', async status => {
  const { authV2Api } = await vi.importActual<typeof import('../api/trade')>('../api/trade');
  runtime.login.mockImplementation(authV2Api.login);
  let complete!: (response: Response) => void;
  const held = new Promise<Response>(resolve => { complete = resolve; });
  const requestLogin = vi.fn().mockReturnValueOnce(held).mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', vi.fn((url: string) => String(url).endsWith('/auth/login')
    ? requestLogin()
    : Promise.resolve({ ok: true })));
  await saveLogin(currentScope(), '12345', 'fixture-password');
  const onLoginSuccess = vi.fn();
  render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} onLoginSuccess={onLoginSuccess} lockedBrokerId="runtime-broker" />);
  await ready();
  await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue('fixture-password'));
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(requestLogin).toHaveBeenCalledOnce());

  const dispatch = window.dispatchEvent.bind(window);
  const dispatchSpy = vi.spyOn(window, 'dispatchEvent').mockImplementation(event => (
    event.type === 'rtx5_saved_login_revision' ? true : dispatch(event)
  ));
  try {
    vi.resetModules();
    const remoteVault = await import('../services/savedLogins');
    expect(remoteVault.saveLogin).not.toBe(saveLogin);
    await remoteVault.forgetSavedLogin(currentScope(), '12345');
    const { signal } = runtime.login.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    await act(async () => complete(new Response(JSON.stringify({
      access_token: 'fixture-token', account_login: 12345, broker_id: 'runtime-broker',
    }), { status, headers: { 'Content-Type': 'application/json' } })));
    await screen.findByRole('button', { name: 'Log in' });

    expect(signal.aborted).toBe(true);
    expect(requestLogin).toHaveBeenCalledOnce();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(useAppStore.getState().isAuthenticated).toBe(false);
    expect(onLoginSuccess).not.toHaveBeenCalled();
  } finally {
    dispatchSpy.mockRestore();
  }
});
