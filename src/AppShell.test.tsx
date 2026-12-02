
// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AppShell, { hasStoredSessionCandidate } from './AppShell';

const runtimeWindow = window as Window & {
  __RTX_RUNTIME_CONFIG__?: Record<string, unknown>;
  RUNTIME_CONFIG?: Record<string, unknown>;
};

const shellMocks = vi.hoisted(() => ({
  terminalRender: vi.fn(),
  terminalUnmount: vi.fn(),
}));

vi.mock('./App', () => ({
  default: function MockAuthenticatedTerminal({
    initialSessionHandoff,
    onSessionEnded,
  }: {
    initialSessionHandoff?: unknown;
    onSessionEnded?: () => void;
  }) {
    shellMocks.terminalRender(initialSessionHandoff);
    React.useEffect(() => () => shellMocks.terminalUnmount(), []);
    return (
      <div data-testid="authenticated-terminal">
        <button data-testid="terminal-logout" onClick={onSessionEnded}>Log Out</button>
      </div>
    );
  },
}));

vi.mock('./services/screenshotService', () => ({}));
vi.mock('./i18n', async (importOriginal) => ({
  ...await importOriginal<typeof import('./i18n')>(),
  i18nReady: Promise.resolve(),
}));
vi.mock('./authenticatedStyles', () => ({}));
vi.mock('./startup/tradingChartRuntime', () => ({
  preloadTradingChartRuntime: vi.fn().mockResolvedValue({}),
}));

vi.mock('./components/WelcomeTerminal', () => ({
  WelcomeTerminal: ({ onLogin, onPrepareTerminal }: {
    onLogin: (accountId: string, handoff: {
      accountId: string;
      token: string;
      expiresAt: number;
      committedAt: number;
    }) => void;
    onPrepareTerminal?: () => Promise<unknown>;
  }) => (
    <>
      <input data-testid="login-input" onFocus={onPrepareTerminal} />
      <button
        data-testid="login-success"
        onClick={async () => {
          await onPrepareTerminal?.();
          onLogin('200002', {
            accountId: '200002',
            token: 'fresh-token',
            expiresAt: Date.now() + 60_000,
            committedAt: Date.now(),
          });
        }}
      >
        Login
      </button>
    </>
  ),
}));

describe('AppShell startup boundary', () => {
  beforeEach(() => {
    vi.stubGlobal('electron', { window: {} });
    localStorage.clear();
    sessionStorage.clear();
    shellMocks.terminalRender.mockClear();
    shellMocks.terminalUnmount.mockClear();
    delete runtimeWindow.RUNTIME_CONFIG;
    delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
    vi.stubEnv('VITE_BROKER_ID', '');
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    sessionStorage.clear();
    delete runtimeWindow.RUNTIME_CONFIG;
    delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('opens the public workspace for a known-expired stored session on desktop', async () => {
    localStorage.setItem('rtx_last_login', '200002');
    localStorage.setItem('auth_token', 'expired-token');
    localStorage.setItem('token_expires_at', new Date(Date.now() - 60_000).toISOString());

    const view = render(<AppShell />);

    await waitFor(
      () => expect(view.getByTestId('authenticated-terminal')).toBeTruthy(),
      { timeout: 10_000 },
    );
    expect(view.queryByTestId('login-input')).toBeNull();
    expect(shellMocks.terminalRender).toHaveBeenCalledWith(null);
  });

  it('can retry a failed cold stored-session terminal load', async () => {
    localStorage.setItem('rtx_last_login', '200002');
    localStorage.setItem('auth_token', 'active-token');
    localStorage.setItem('token_expires_at', new Date(Date.now() + 60_000).toISOString());
    const retryableTerminalModule = {
      default: ({ initialSessionHandoff }: { initialSessionHandoff?: unknown }) => {
        shellMocks.terminalRender(initialSessionHandoff);
        return <div data-testid="authenticated-terminal" />;
      },
    } as unknown as typeof import('./App');
    const loadStoredSessionTerminal = vi.fn<() => Promise<typeof import('./App')>>()
      .mockRejectedValueOnce(new Error('temporary chunk failure'))
      .mockResolvedValue(retryableTerminalModule);
    // Earlier tests mount the terminal too (desktop opens the public workspace), which caches the App module at
    // module scope. Use a fresh AppShell module so this cold start really goes through loadStoredSessionTerminal.
    vi.resetModules();
    const { default: FreshAppShell } = await import('./AppShell');
    const view = render(
      <FreshAppShell loadStoredSessionTerminal={loadStoredSessionTerminal} />,
    );

    await waitFor(() => expect(view.getByRole('button', { name: 'Retry' })).toBeTruthy());
    expect(view.queryByTestId('authenticated-terminal')).toBeNull();
    expect(loadStoredSessionTerminal).toHaveBeenCalledTimes(1);

    fireEvent.click(view.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(view.getByTestId('authenticated-terminal')).toBeTruthy());
    expect(loadStoredSessionTerminal).toHaveBeenCalledTimes(2);
  });

  it('restores an unexpired stored session through the authenticated boundary', async () => {
    localStorage.setItem('rtx_last_login', '200002');
    localStorage.setItem('auth_token', 'active-token');
    localStorage.setItem('token_expires_at', new Date(Date.now() + 60_000).toISOString());

    const view = render(<AppShell />);

    await waitFor(
      () => expect(view.getByTestId('authenticated-terminal')).toBeTruthy(),
      { timeout: 5_000 },
    );
  });

  it('opens configured web markets after discarding a previous broker session', async () => {
    vi.stubGlobal('electron', undefined);
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', BROKER_ID: 'example-broker',
      API_HOST: 'https://service.example.test',
      WS_HOST: 'wss://service.example.test',
      DEFAULT_MT5_SERVER: 'Example-Live',
    };
    localStorage.setItem('broker_id', 'TEST');
    localStorage.setItem('server_url', 'https://previous.example.test');
    localStorage.setItem('rtx_last_login', '200002');
    localStorage.setItem('auth_token', 'previous-broker-token');
    localStorage.setItem('token_expires_at', new Date(Date.now() + 60_000).toISOString());
    const view = render(<AppShell />);

    await view.findByTestId('authenticated-terminal');
    expect(shellMocks.terminalRender).toHaveBeenCalledTimes(1);
    expect(shellMocks.terminalRender).toHaveBeenCalledWith(null);
    expect(localStorage.getItem('auth_token')).toBeNull();
    // The remembered login survives a broker change (MT5 behaviour); only the tokens belong to the old broker.
    expect(localStorage.getItem('rtx_last_login')).toBe('200002');
    expect(localStorage.getItem('broker_id')).toBe('example-broker');
    expect(localStorage.getItem('server_url')).toBe('https://service.example.test');
  });

  it('restores a matching configured broker session on reload', async () => {
    vi.stubGlobal('electron', undefined);
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', BROKER_ID: 'example-broker',
      API_HOST: 'https://service.example.test',
      WS_HOST: 'wss://service.example.test',
      DEFAULT_MT5_SERVER: 'Example-Live',
    };
    localStorage.setItem('broker_id', 'example-broker');
    localStorage.setItem('server_url', 'https://service.example.test');
    localStorage.setItem('market_api_url', 'https://service.example.test');
    localStorage.setItem('rtx_last_login', '200002');
    localStorage.setItem('auth_token', 'matching-broker-token');
    localStorage.setItem('token_expires_at', new Date(Date.now() + 60_000).toISOString());

    const view = render(<AppShell />);

    await waitFor(() => expect(view.getByTestId('authenticated-terminal')).toBeTruthy());
    expect(localStorage.getItem('auth_token')).toBe('matching-broker-token');
  });

  it('opens the public workspace on desktop before login (no login screen)', async () => {
    const view = render(<AppShell />);

    await waitFor(() => expect(view.getByTestId('authenticated-terminal')).toBeTruthy());
    expect(view.queryByTestId('login-input')).toBeNull();
    expect(shellMocks.terminalRender).toHaveBeenCalledWith(null);
  });

  it('keeps the public workspace on desktop logout and remounts a clean guest terminal', async () => {
    const view = render(<AppShell />);

    await waitFor(() => expect(view.getByTestId('terminal-logout')).toBeTruthy());
    const rendersBefore = shellMocks.terminalRender.mock.calls.length;

    fireEvent.click(view.getByTestId('terminal-logout'));

    await waitFor(() => expect(shellMocks.terminalUnmount).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.getByTestId('authenticated-terminal')).toBeTruthy());
    expect(shellMocks.terminalRender.mock.calls.length).toBeGreaterThan(rendersBefore);
    expect(shellMocks.terminalRender).toHaveBeenLastCalledWith(null);
    expect(view.queryByTestId('login-input')).toBeNull();
  });

  it('opens the real terminal for a web guest without an authenticated handoff', async () => {
    vi.stubGlobal('electron', undefined);
    const view = render(<AppShell />);
    await waitFor(() => expect(view.getByTestId('authenticated-terminal')).toBeTruthy());
    expect(view.queryByTestId('login-input')).toBeNull();
    expect(shellMocks.terminalRender).toHaveBeenCalledWith(null);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('discards the account terminal instance on web logout while keeping guest markets available', async () => {
    vi.stubGlobal('electron', undefined);
    localStorage.setItem('rtx_last_login', '200002');
    localStorage.setItem('auth_token', 'active-token');
    const view = render(<AppShell />);
    await view.findByTestId('authenticated-terminal');

    fireEvent.click(view.getByTestId('terminal-logout'));

    expect(shellMocks.terminalUnmount).toHaveBeenCalledOnce();
    expect(view.getByTestId('authenticated-terminal')).toBeTruthy();
    expect(view.queryByTestId('login-input')).toBeNull();
  });

  it('keeps web guests in the terminal after their session ends', async () => {
    vi.stubGlobal('electron', undefined);
    const view = render(<AppShell />);
    await waitFor(() => expect(view.getByTestId('terminal-logout')).toBeTruthy());
    fireEvent.click(view.getByTestId('terminal-logout'));
    expect(view.getByTestId('authenticated-terminal')).toBeTruthy();
    expect(view.queryByTestId('login-input')).toBeNull();
  });

  it('opens public charts for an expired web session without fabricating authentication', async () => {
    vi.stubGlobal('electron', undefined);
    localStorage.setItem('rtx_last_login', '200001');
    localStorage.setItem('auth_token', 'expired-token');
    localStorage.setItem('token_expires_at', String(Date.now() - 60000));
    const view = render(<AppShell />);
    await waitFor(() => expect(view.getByTestId('authenticated-terminal')).toBeTruthy());
    expect(shellMocks.terminalRender).toHaveBeenCalledWith(null);
    expect(view.queryByTestId('login-input')).toBeNull();
  });

  it('treats an expired access token with a refresh token as a restorable stored session candidate', () => {
    localStorage.setItem('rtx_last_login', '200001');
    localStorage.setItem('auth_token', 'expired-token');
    localStorage.setItem('token_expires_at', String(Date.now() - 60_000));
    expect(hasStoredSessionCandidate()).toBe(false);

    localStorage.setItem('refresh_token', 'valid-refresh-token');
    expect(hasStoredSessionCandidate()).toBe(true);
  });

  it('reloads once on vite:preloadError after mount without clearing auth state and avoids reload loops', async () => {
    localStorage.setItem('auth_token', 'active-token');
    localStorage.setItem('refresh_token', 'active-refresh');
    const reloadSpy = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, reload: reloadSpy },
    });

    try {
      const view = render(<AppShell />);
      await waitFor(() => expect(view.getByTestId('authenticated-terminal')).toBeTruthy());

      const firstEvent = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(firstEvent);

      expect(firstEvent.defaultPrevented).toBe(true);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem('rtx_terminal_load_autoreload')).toBe('1');
      expect(localStorage.getItem('auth_token')).toBe('active-token');
      expect(localStorage.getItem('refresh_token')).toBe('active-refresh');

      const secondEvent = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(secondEvent);
      expect(secondEvent.defaultPrevented).toBe(false);
      expect(reloadSpy).toHaveBeenCalledTimes(1);

      view.unmount();
      sessionStorage.removeItem('rtx_terminal_load_autoreload');
      const afterUnmountEvent = new Event('vite:preloadError', { cancelable: true });
      window.dispatchEvent(afterUnmountEvent);
      expect(reloadSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });
});
