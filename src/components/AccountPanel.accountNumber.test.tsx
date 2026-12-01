import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The account number is the broker login as issued, with no vendor prefix.
const gateway = vi.hoisted(() => ({ getAccount: vi.fn(), getBalanceHistory: vi.fn() }));
const directory = vi.hoisted(() => ({ getCachedBrokerDirectory: vi.fn() }));
vi.mock('../api/tradeGateway', () => ({
  getStoredAccountLogin: () => 0,
  tradeGatewayApi: gateway,
}));
vi.mock('../services/brokerDirectory', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/brokerDirectory')>(),
  ...directory,
}));

import { AccountPanel } from './AccountPanel';
import { SAVED_ACCOUNTS_STORAGE_KEY, useAppStore } from '../store/useAppStore';
import { recordBrokerServerIdentity } from '../services/brokerServerIdentity';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';

const runtimeWindow = window as Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };

afterEach(() => {
  cleanup();
  gateway.getAccount.mockReset();
  gateway.getBalanceHistory.mockReset();
  directory.getCachedBrokerDirectory.mockReset();
  useAppStore.setState({ accountId: null, savedAccounts: [], ticks: {}, tickLookup: {} });
  commitBrokerAccountSessionScope({ authenticated: false, brokerId: '', serverUrl: '' });
  localStorage.removeItem('rtx_broker_server_identity_v1');
  delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
});

describe('AccountPanel account number', () => {
  it('shows the plain login before and after the profile loads', async () => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    useAppStore.setState({ accountId: '4242' });

    const view = render(<AccountPanel onClose={() => undefined} wsConnection={null} />);

    expect(screen.getAllByText('4242').length).toBeGreaterThan(0);
    await waitFor(() => expect(gateway.getAccount).toHaveBeenCalledWith(4242));
    expect(screen.getAllByText('4242').length).toBeGreaterThan(0);
    expect(view.container.textContent).not.toMatch(/RTX-?\d/);
  });

  it.each([
    ['desk', 'Broker'],
    ['desk-feed', 'Broker'],
    ['directory-snake-feed', 'Broker'],
    ['directory-camel-feed', 'Broker'],
    ['Legacy Trading-Live', 'Broker'],
    ['Example Markets-Live', 'Example Markets-Live'],
    ['Example Markets-Live (desk.example:4443)', 'Example Markets-Live'],
  ])('keeps saved server %s for routing and displays %s', async (server, caption) => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    gateway.getBalanceHistory.mockResolvedValue([]);
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web', BROKER_ID: 'desk', FEED_BROKER_ID: 'desk-feed',
      DEFAULT_MT5_SERVER: 'Legacy Trading-Live', BROKER_LOOKUP_ALIAS: 'Legacy Trading-Live',
    };
    directory.getCachedBrokerDirectory.mockReturnValue([
      { broker_id: 'unrelated', feedBrokerId: 'Example Markets-Live' },
      {
        broker_id: 'desk', broker_name: 'Example Markets-Live',
        feed_broker_id: 'directory-snake-feed', feedBrokerId: 'directory-camel-feed',
      },
    ]);
    useAppStore.setState({ accountId: '4242', savedAccounts: [{ login: 4242, name: 'Trader', brokerId: 'desk', server }] });

    render(<AccountPanel onClose={() => undefined} wsConnection={null} />);

    expect(screen.getByTitle(caption)).toHaveTextContent(caption);
    expect(useAppStore.getState().savedAccounts[0].server).toBe(server);
    await waitFor(() => expect(screen.getByText('1:200')).toBeInTheDocument());
  });

  it.each(['desktop', 'web'])('masks a legacy %s account handle after its owner adopts a public name', async (target) => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    gateway.getBalanceHistory.mockResolvedValue([]);
    const server = 'Former Desk-Live';
    const saved = { login: 4242, name: 'Trader', brokerId: 'desk', server };
    localStorage.setItem('rtx_broker_server_identity_v1', JSON.stringify({ brokerId: 'desk', serverName: server }));
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: target, BROKER_ID: 'desk', BROKER_NAME: 'Desk Markets', DEFAULT_MT5_SERVER: 'Desk Markets',
    };
    directory.getCachedBrokerDirectory.mockReturnValue([
      { broker_id: 'another', broker_name: server },
      { broker_id: 'desk', broker_name: 'Desk Markets' },
    ]);
    useAppStore.setState({ accountId: '4242', savedAccounts: [saved] });

    render(<AccountPanel onClose={() => undefined} wsConnection={null} />);

    expect(screen.getByTitle('Broker')).toHaveTextContent('Broker');
    expect(screen.queryByTitle(server)).toBeNull();
    expect(useAppStore.getState().savedAccounts).toEqual([saved]);
    await waitFor(() => expect(screen.getByText('1:200')).toBeInTheDocument());
  });

  it('persists routing exclusions through same-owner bookmark updates and screens a historical alias', async () => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    gateway.getBalanceHistory.mockResolvedValue([]);
    const server = 'Former Desk-Live';
    const saved = { login: 4242, name: 'Trader', brokerId: 'desk', serverUrl: 'https://desk.example', server };
    directory.getCachedBrokerDirectory.mockReturnValue(null);
    useAppStore.getState().addSavedAccount({ ...saved, captionRoutingIds: [server] });
    directory.getCachedBrokerDirectory.mockReturnValue([{ broker_id: 'desk', broker_name: server }]);
    useAppStore.getState().addSavedAccount({ ...saved, isFavorite: true });
    useAppStore.setState({ accountId: '4242' });
    const persisted = JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY) || '[]');
    expect(persisted).toEqual([expect.objectContaining({ server, isFavorite: true, captionRoutingIds: [server] })]);

    render(<AccountPanel onClose={() => undefined} wsConnection={null} />);

    expect(screen.getByTitle('Broker')).toHaveTextContent('Broker');
    await waitFor(() => expect(screen.getByText('1:200')).toBeInTheDocument());
  });

  it.each([true, false])('prefers the exact owner and endpoint with legacy-first order %s', async legacyFirst => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    gateway.getBalanceHistory.mockResolvedValue([]);
    const brokerId = 'panel-owner';
    const serverUrl = 'https://active-desk.example';
    const legacy = { login: 4242, name: 'Trader', server: brokerId };
    const exact = { ...legacy, brokerId, serverUrl: `${serverUrl}/`, server: 'Active Desk Markets' };
    directory.getCachedBrokerDirectory.mockReturnValue([{ broker_id: brokerId, server_url: serverUrl, broker_name: exact.server }]);
    commitBrokerAccountSessionScope({ authenticated: true, brokerId, serverUrl });
    useAppStore.setState({ accountId: '4242', savedAccounts: legacyFirst ? [legacy, exact] : [exact, legacy] });

    render(<AccountPanel onClose={() => undefined} wsConnection={null} />);

    expect(screen.getByTitle(exact.server)).toHaveTextContent(exact.server);
    await waitFor(() => expect(screen.getByText('1:200')).toBeInTheDocument());
  });

  it.each([
    ['desk', 'https://desk.example', 'Actual Markets', 'Actual Markets'],
    ['desk', 'https://desk.example', 'Other Markets', 'Broker'],
    ['desk', 'https://desk.example/other', 'Actual Markets', 'Broker'],
    ['REGISTERED', 'https://other.example', 'Fallback Markets', 'Fallback Markets'],
    ['REGISTERED', undefined, 'Fallback Markets', 'Broker'],
    ['DESK', 'https://desk.example', 'Actual Markets', 'Broker'],
  ])('resolves bookmark caption for %s at %s using its owner', async (brokerId, serverUrl, server, expected) => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    gateway.getBalanceHistory.mockResolvedValue([]);
    directory.getCachedBrokerDirectory.mockReturnValue([
      { broker_id: 'Desk', server_url: 'https://desk.example', broker_name: 'Other Markets' },
      { broker_id: 'desk', server_url: 'https://desk.example/other', broker_name: 'Wrong Endpoint Markets' },
      { broker_id: 'desk', server_url: 'https://desk.example/', broker_name: 'Actual Markets' },
      { broker_id: 'registered', server_url: 'https://other.example', broker_name: 'Fallback Markets' },
    ]);
    useAppStore.setState({
      accountId: '4242', savedAccounts: [{ login: 4242, name: 'Trader', brokerId, serverUrl, server }],
    });
    render(<AccountPanel onClose={() => undefined} wsConnection={null} />);
    expect(screen.getByTitle(expected)).toHaveTextContent(expected);
    await waitFor(() => expect(screen.getByText('1:200')).toBeInTheDocument());
  });

  it.each(['Build Desk Route', 'Previous Desk Route'])('reacts to a public name published for saved alias %s at the same endpoint', async server => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    gateway.getBalanceHistory.mockResolvedValue([]);
    directory.getCachedBrokerDirectory.mockReturnValue(null);
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'web',
      BROKER_ID: 'published-owner',
      API_HOST: 'https://published.example',
      WS_HOST: 'wss://published.example',
      DISCOVERY_BASE_URL: 'https://published.example',
      DEFAULT_MT5_SERVER: 'Build Desk Route',
      BROKER_LOOKUP_ALIAS: 'Build Desk Route',
    };
    useAppStore.setState({
      accountId: '4242',
      savedAccounts: [{
        login: 4242, name: 'Trader', brokerId: 'published-owner',
        serverUrl: 'https://published.example', server,
      }],
    });
    render(<AccountPanel onClose={() => undefined} wsConnection={null} />);
    expect(screen.getByTitle('Broker')).toHaveTextContent('Broker');
    act(() => { recordBrokerServerIdentity({ broker_id: 'published-owner', server_name: 'Published Desk Markets' }); });
    expect(screen.getByTitle('Published Desk Markets')).toHaveTextContent('Published Desk Markets');
    expect(useAppStore.getState().savedAccounts[0].server).toBe(server);
    await waitFor(() => expect(screen.getByText('1:200')).toBeInTheDocument());
  });

  it('does zero panel commits or broker-directory reads for quote-only tick updates', async () => {
    gateway.getAccount.mockResolvedValue({ leverage: 200 });
    gateway.getBalanceHistory.mockResolvedValue([]);
    directory.getCachedBrokerDirectory.mockReturnValue([{ broker_id: 'desk', broker_name: 'Desk Markets' }]);
    useAppStore.setState({
      accountId: '4242',
      savedAccounts: [{ login: 4242, name: 'Trader', brokerId: 'desk', server: 'Desk Markets' }],
    });
    const onRender = vi.fn();
    render(
      <Profiler id="AccountPanel" onRender={onRender}>
        <AccountPanel onClose={() => undefined} wsConnection={null} />
      </Profiler>,
    );
    await waitFor(() => expect(screen.getByText('1:200')).toBeInTheDocument());
    onRender.mockClear();
    directory.getCachedBrokerDirectory.mockClear();

    for (let tick = 1; tick <= 20; tick++) {
      act(() => useAppStore.getState().setTicks({
        EURUSD: { symbol: 'EURUSD', bid: tick, ask: tick + 0.01, spread: 0.01, timestamp: tick },
      }));
    }

    expect(useAppStore.getState().ticks.EURUSD.bid).toBe(20);
    expect({
      commits: onRender.mock.calls.length,
      captionDirectoryReads: directory.getCachedBrokerDirectory.mock.calls.length,
    }).toEqual({ commits: 0, captionDirectoryReads: 0 });
  });
});
