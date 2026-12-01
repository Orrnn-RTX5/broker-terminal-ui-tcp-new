// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoginDialog } from './LoginDialog';
import { getCommittedBrokerAccountSessionGeneration } from '../services/brokerSession';
import { useAppStore } from '../store/useAppStore';

const { login, storageDescriptor } = vi.hoisted(() => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')!;
  Object.defineProperty(Storage.prototype, 'setItem', { ...storageDescriptor, writable: false });
  return { login: vi.fn(), storageDescriptor };
});
const serverUrl = 'https://broker.test';
const brokerId = 'runtime-broker';
const runtimeWindow = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };

vi.mock('../api/trade', () => ({ authV2Api: { login } }));
vi.mock('../services/brokerDirectory', () => ({ subscribeBrokerDirectoryCaptionMetadata: () => () => undefined, loadAppBrokerDirectory: async () => [{ broker_id: 'runtime-broker', broker_name: 'Runtime Broker', server_url: 'https://broker.test' }] }));
vi.mock('../hooks/useUiTranslation', () => ({ useUiTranslation: () => (text: string) => text }));

beforeEach(() => {
  expect(Object.hasOwn(Storage.prototype, Symbol.for('rtx5.brokerSession.storageHooked'))).toBe(false);
  expect(Storage.prototype.setItem).toBe(storageDescriptor.value);
  runtimeWindow.__RTX_RUNTIME_CONFIG__ = { CONFIG_SOURCE: 'deployment', API_HOST: serverUrl, API_HOST_EXT: serverUrl, WS_HOST: 'wss://broker.test', BROKER_ID: brokerId, DEFAULT_MT5_SERVER: 'Runtime Broker' };
  useAppStore.getState().reset();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
  login.mockReset();
});

afterEach(() => {
  delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
  Object.defineProperty(Storage.prototype, 'setItem', storageDescriptor);
  vi.unstubAllGlobals();
});

it.each(['rotation', 'access-only'] as const)('publishes final %s credentials for the same account with the storage observer unavailable', async mode => {
  const oldExpiry = String(Date.now() + 60_000);
  const newExpiry = Date.now() + 120_000;
  for (const [key, value] of Object.entries({ broker_id: brokerId, server_url: serverUrl, backend_url: serverUrl, market_api_url: serverUrl })) {
    localStorage.setItem(key, value);
  }
  for (const [key, value] of Object.entries({ auth_token: 'fixture-old-access', refresh_token: 'fixture-old-refresh', token_expires_at: oldExpiry })) {
    localStorage.setItem(key, value);
    sessionStorage.setItem(key, value);
  }
  useAppStore.getState().setAuthenticated(true, '12345', 'fixture-old-access', 'fixture-old-refresh', Number(oldExpiry));
  const generation = getCommittedBrokerAccountSessionGeneration();
  const refresh = mode === 'rotation' ? 'fixture-new-refresh' : undefined;
  const expiry = mode === 'rotation' ? newExpiry : undefined;
  login.mockResolvedValue({ access_token: 'fixture-new-access', refresh_token: refresh, expires_at: expiry, account_login: 12345, broker_id: brokerId });
  const published = vi.fn(() => ({
    access: localStorage.getItem('auth_token'),
    refresh: localStorage.getItem('refresh_token'),
    expiry: localStorage.getItem('token_expires_at'),
    storeAccess: useAppStore.getState().authToken,
    sessionCopy: ['auth_token', 'refresh_token', 'token_expires_at'].map(key => sessionStorage.getItem(key)),
  }));
  window.addEventListener('auth:token-updated', published);
  try {
    const onLoginSuccess = vi.fn();
    render(<LoginDialog isOpen initialLogin="12345" onClose={vi.fn()} onLoginSuccess={onLoginSuccess} lockedBrokerId={brokerId} />);
    await screen.findByText('Server online');
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(onLoginSuccess).toHaveBeenCalledExactlyOnceWith('12345'));

    expect(published).toHaveBeenCalledOnce();
    expect(getCommittedBrokerAccountSessionGeneration()).toBe(generation);
    expect(published).toHaveReturnedWith({
      access: 'fixture-new-access', refresh: refresh ?? null, expiry: expiry ? String(expiry) : null,
      storeAccess: 'fixture-new-access', sessionCopy: [null, null, null],
    });
  } finally {
    window.removeEventListener('auth:token-updated', published);
  }
});
