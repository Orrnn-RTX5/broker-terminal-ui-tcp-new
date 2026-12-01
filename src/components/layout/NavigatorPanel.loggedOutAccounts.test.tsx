import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigatorPanel } from './NavigatorPanel';

const brokerApiMocks = vi.hoisted(() => ({
  getServers: vi.fn(),
  getBrokers: vi.fn(),
}));

const storeState = vi.hoisted(() => ({
  accountId: '',
  savedAccounts: [] as Array<{
    login: number;
    name: string;
    server: string;
    brokerId?: string;
    serverUrl?: string;
    isLive: boolean;
    lastUsed: number;
  }>,
  removeSavedAccount: vi.fn(),
  addSavedAccount: vi.fn(),
  isAuthenticated: false,
}));

const loginDialogProps = vi.hoisted(() => ({ last: null as null | { isOpen: boolean; initialLogin?: string } }));

vi.mock('../../store/useAppStore', () => ({
  useAppStore: (selector: (store: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock('../../api/trade', () => ({
  brokerV2Api: brokerApiMocks,
}));

vi.mock('../../services/api', () => ({
  api: { auth: { logout: vi.fn() } },
}));

vi.mock('../../services/brokerServers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/brokerServers')>(),
  getStoredBrokerServer: () => 'https://test-broker.example',
  getRawStoredBrokerServer: () => 'https://test-broker.example',
}));

vi.mock('../ui/ContextMenu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('../LoginDialog', () => ({
  LoginDialog: (props: { isOpen: boolean; initialLogin?: string }) => {
    loginDialogProps.last = { isOpen: props.isOpen, initialLogin: props.initialLogin };
    return null;
  },
}));
vi.mock('../ChangePasswordDialog', () => ({ ChangePasswordDialog: () => null }));

describe('Navigator accounts across the session boundary', () => {
  beforeEach(() => {
    localStorage.clear();
    loginDialogProps.last = null;
    brokerApiMocks.getServers.mockReset().mockResolvedValue([]);
    brokerApiMocks.getBrokers.mockReset().mockResolvedValue({ brokers: [], count: 0 });
    storeState.savedAccounts = [
      { login: 200001, name: 'demo demo', server: 'https://test-broker.example', isLive: false, lastUsed: 1 },
    ];
  });

  it('lists the saved account while its session is authenticated', async () => {
    storeState.isAuthenticated = true;
    storeState.accountId = '200001';

    render(<NavigatorPanel />);

    expect(await screen.findByText('200001: demo demo')).toBeInTheDocument();
    expect(screen.queryByText('Click to login...')).not.toBeInTheDocument();
  });

  it('keeps saved accounts visible after logout (an update or forced logout never looks like a deletion)', async () => {
    storeState.isAuthenticated = false;
    storeState.accountId = '';

    render(<NavigatorPanel />);

    expect(await screen.findByText('200001: demo demo')).toBeInTheDocument();
    expect(screen.getByText('Click to login...')).toBeInTheDocument();
  });

  it('marks, but does not hide, an account from another server while logged out', async () => {
    localStorage.setItem('broker_id', 'current-broker');
    localStorage.setItem('server_url', 'https://test-broker.example');
    storeState.savedAccounts = [
      { login: 200001, name: 'demo demo', server: 'https://test-broker.example', brokerId: 'current-broker', serverUrl: 'https://test-broker.example', isLive: false, lastUsed: 1 },
      { login: 300002, name: 'other', server: 'https://other.example', brokerId: 'other-broker', serverUrl: 'https://other.example', isLive: false, lastUsed: 2 },
    ];

    render(<NavigatorPanel />);

    expect(await screen.findByText('300002: other')).toBeInTheDocument();
    expect(screen.getByText('other server')).toBeInTheDocument();
    expect(screen.getByText('200001: demo demo')).toBeInTheDocument();
    expect(screen.getAllByText('other server')).toHaveLength(1);
  });

  it('opens the login with the clicked saved account prefilled and never logs in silently', async () => {
    render(<NavigatorPanel />);

    fireEvent.click(await screen.findByText('200001: demo demo'));

    await waitFor(() => expect(loginDialogProps.last).toEqual({ isOpen: true, initialLogin: '200001' }));
    expect(localStorage.getItem('rtx_saved_username')).toBe('200001');
    expect(localStorage.getItem('rtx_last_login')).toBe('200001');
  });

  it('hides unrelated other-broker accounts when running as a broker-configured desktop client', async () => {
    const win = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, string> };
    win.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'desktop',
      BROKER_ID: 'flexy',
      BROKER_NAME: 'Flexy_Market',
    };
    localStorage.setItem('broker_id', 'flexy');
    storeState.isAuthenticated = false;
    storeState.accountId = '';
    storeState.savedAccounts = [
      { login: 200012, name: 'Flexy Live', server: 'Flexy_Market', brokerId: 'flexy', isLive: true, lastUsed: 2 },
      { login: 200025, name: 'Yo4x Test', server: 'yo4x', brokerId: 'yo4x', isLive: false, lastUsed: 1 },
      { login: 200003, name: 'Demo Check', server: 'tradex', brokerId: 'tradex', isLive: false, lastUsed: 1 },
    ];

    try {
      render(<NavigatorPanel />);
      expect(await screen.findByText('200012: Flexy Live')).toBeInTheDocument();
      expect(screen.queryByText(/200025/)).not.toBeInTheDocument();
      expect(screen.queryByText(/200003/)).not.toBeInTheDocument();
      expect(screen.queryByText('other server')).not.toBeInTheDocument();
    } finally {
      delete win.__RTX_RUNTIME_CONFIG__;
    }
  });
});
