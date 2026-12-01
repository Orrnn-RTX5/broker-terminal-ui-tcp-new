// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type RuntimeWindow = Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };

const originalRuntimeConfig = (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;

const DIRECTORY_URL = 'https://directory.example.test';
const FIXTURE_TOKEN = 'accepted-fixture-token';

interface FixtureBroker {
  id: string;
  name: string;
  url: string;
}

const BROKER_A: FixtureBroker = { id: 'fixture-routing', name: 'Fixture Markets', url: 'https://fixture-a.example.test' };
const BROKER_B: FixtureBroker = { id: 'fixture-two-routing', name: 'Fixture Two Markets', url: 'https://fixture-b.example.test' };

// Every module is imported after vi.resetModules(), so the spies, the hook, the session module,
// the store and the directory all share one module graph per test.
let mods!: {
  useActiveBrokerBrand: typeof import('./useActiveBrokerBrand').useActiveBrokerBrand;
  session: typeof import('../services/brokerSession');
  directory: typeof import('../services/brokerDirectory');
  useAppStore: typeof import('../store/useAppStore').useAppStore;
};

/** The same sequence LoginDialog and WelcomeTerminal run: persist the broker session, then commit the store. */
const signIn = (broker: FixtureBroker, accountId: string, source?: 'web-terminal-sso'): void => {
  mods.session.persistBrokerSessionDiscovery({
    broker_id: broker.id,
    broker_name: broker.name,
    backend_url: broker.url,
    market_api_url: broker.url,
    server_url: broker.url,
    access_token: FIXTURE_TOKEN,
  }, {
    notifySessionChange: false,
    notifyAuthTokenUpdate: false,
    captionBrokerName: broker.name,
    publishedCaptionScope: { brokerId: broker.id, serverUrl: broker.url },
  });
  mods.useAppStore.getState().setAuthenticated(
    true,
    accountId,
    FIXTURE_TOKEN,
    undefined,
    undefined,
    { login: Number(accountId), name: 'Fixture Account', server: broker.name, lastUsed: Date.now() },
    ...(source ? [source] as const : [] as const),
  );
};

/** Sign-in with no caption published: the broker session is persisted without a caption, then the store commits. */
const signInWithoutCaption = (broker: FixtureBroker, accountId: string): void => {
  mods.session.persistBrokerSessionDiscovery({
    broker_id: broker.id,
    broker_name: broker.name,
    backend_url: broker.url,
    market_api_url: broker.url,
    server_url: broker.url,
    access_token: FIXTURE_TOKEN,
  }, { notifySessionChange: false, notifyAuthTokenUpdate: false });
  mods.useAppStore.getState().setAuthenticated(
    true, accountId, FIXTURE_TOKEN, undefined, undefined,
    { login: Number(accountId), name: 'Fixture Account', server: broker.name, lastUsed: Date.now() },
  );
};

const directoryPayload = (name: string) => [{
  broker_id: BROKER_A.id,
  broker_name: name,
  server_url: BROKER_A.url,
}];

const mockDirectoryFetch = (name: string) => {
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => directoryPayload(name) }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('useActiveBrokerBrand caption invalidation', () => {
  beforeEach(async () => {
    // Production mode: the test-only legacy scope probe of the session module is off.
    vi.stubEnv('MODE', 'production');
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
      BACKEND_TARGET: 'desktop',
      DISCOVERY_BASE_URL: DIRECTORY_URL,
    };

    const { configApi } = await import('../services/api');
    const { brokerV2Api } = await import('../api/trade');
    vi.spyOn(configApi, 'getConfig').mockResolvedValue({ brokerName: 'Broker' } as never);
    vi.spyOn(brokerV2Api, 'getServers').mockResolvedValue([]);
    vi.spyOn(brokerV2Api, 'getBrokers').mockResolvedValue({ brokers: [], count: 0 } as never);

    mods = {
      useActiveBrokerBrand: (await import('./useActiveBrokerBrand')).useActiveBrokerBrand,
      session: await import('../services/brokerSession'),
      directory: await import('../services/brokerDirectory'),
      useAppStore: (await import('../store/useAppStore')).useAppStore,
    };
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    if (originalRuntimeConfig === undefined) delete (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__;
    else (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = originalRuntimeConfig;
  });

  it('login: the caption shows the verified name of broker A', async () => {
    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    expect(result.current.brokerName).not.toBe(BROKER_A.name);

    act(() => { signIn(BROKER_A, '1001'); });

    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
      expect(result.current.verifiedBrokerName).toBe(BROKER_A.name);
    });
    expect(result.current.brokerId).toBe(BROKER_A.id);
  });

  it('logout: the caption no longer shows the old broker name, even when the directory holds it', async () => {
    // The public directory is loaded with the broker that is about to be signed out of.
    mockDirectoryFetch(BROKER_A.name);
    await mods.directory.loadBrokerDirectory();
    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    act(() => { signIn(BROKER_A, '1001'); });
    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
    });

    act(() => { mods.useAppStore.getState().logout(); });

    await waitFor(() => {
      expect(result.current.brokerName).not.toBe(BROKER_A.name);
      expect(result.current.brandTitle).not.toBe(BROKER_A.name);
    });
    expect(result.current.matchedDirectoryBroker).toBeUndefined();
    expect(result.current.verifiedBrokerName).toBeUndefined();
    expect(mods.session.getCommittedBrokerAccountSessionScope().authenticated).toBe(false);
  });

  it('account switch: the caption shows the name of the broker the new account belongs to', async () => {
    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    act(() => { signIn(BROKER_A, '1001'); });
    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
    });

    act(() => { signIn(BROKER_B, '2002'); });

    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_B.name);
      expect(result.current.brandTitle).toBe(BROKER_B.name);
      expect(result.current.verifiedBrokerName).toBe(BROKER_B.name);
    });
    expect(result.current.brokerId).toBe(BROKER_B.id);
  });

  it('SSO handoff: the caption shows the handed-off broker name', async () => {
    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    expect(result.current.brokerName).not.toBe(BROKER_B.name);

    act(() => { signIn(BROKER_B, '3003', 'web-terminal-sso'); });

    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_B.name);
      expect(result.current.brandTitle).toBe(BROKER_B.name);
      expect(result.current.verifiedBrokerName).toBe(BROKER_B.name);
    });
    expect(result.current.brokerId).toBe(BROKER_B.id);
  });

  it('directory refresh with a rename: the caption shows the new broker_name for the same broker_id', async () => {
    // The directory is the only name source here: no stored broker_name, no signed-in session.
    // The broker is the deployment's configured broker (branding config), the only broker a logged-out page names.
    (window as RuntimeWindow).__RTX_RUNTIME_CONFIG__ = {
      ...(window as RuntimeWindow).__RTX_RUNTIME_CONFIG__,
      BROKER_ID: BROKER_A.id, API_HOST: BROKER_A.url, WS_HOST: BROKER_A.url.replace(/^https:/, 'wss:'),
      DEFAULT_MT5_SERVER: 'Fixture Default Server',
    };
    localStorage.setItem('broker_id', BROKER_A.id);
    mockDirectoryFetch(BROKER_A.name);
    await mods.directory.loadBrokerDirectory();

    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_A.name);
      // A directory name is not a verified name, so the title carries the -Live suffix.
      expect(result.current.brandTitle).toBe(`${BROKER_A.name}-Live`);
    });
    expect(result.current.matchedDirectoryBroker?.broker_id).toBe(BROKER_A.id);

    mockDirectoryFetch(BROKER_B.name);
    await act(async () => { await mods.directory.loadBrokerDirectory({ forceRefresh: true }); });

    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_B.name);
      expect(result.current.brandTitle).toBe(`${BROKER_B.name}-Live`);
    });
    expect(result.current.matchedDirectoryBroker?.broker_id).toBe(BROKER_A.id);
    expect(result.current.matchedDirectoryBroker?.broker_name).toBe(BROKER_B.name);
  });

  it('a foreign broker_name change in another tab does not replace the verified sign-in name', async () => {
    // A signed-in session. The server is the authority for the session; a storage write from another tab
    // may belong to a different account, so the verified sign-in name stays.
    act(() => { signIn(BROKER_A, '1001'); });
    localStorage.setItem('broker_id', BROKER_A.id);
    localStorage.setItem('broker_name', BROKER_A.name);
    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
    });

    localStorage.setItem('broker_name', BROKER_B.name);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'broker_name' })); });
    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
      expect(result.current.verifiedBrokerName).toBe(BROKER_A.name);
    });
  });

  it('logout and reload: a broker that is not configured is not named from the public broker lists', async () => {
    const { brokerV2Api } = await import('../api/trade');
    const row = { broker_id: BROKER_A.id, broker_name: BROKER_A.name, name: BROKER_A.name, server_url: BROKER_A.url };
    vi.spyOn(brokerV2Api, 'getServers').mockResolvedValue([row] as never);
    const getBrokers = vi.spyOn(brokerV2Api, 'getBrokers').mockResolvedValue({ brokers: [row], count: 1 } as never);

    const first = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    act(() => { signIn(BROKER_A, '1001'); });
    await waitFor(() => {
      expect(first.result.current.brokerName).toBe(BROKER_A.name);
    });

    act(() => { mods.useAppStore.getState().logout(); });
    await waitFor(() => {
      expect(first.result.current.brokerName).not.toBe(BROKER_A.name);
      expect(first.result.current.brandTitle).not.toBe(BROKER_A.name);
    });
    first.unmount();

    // A reload: a fresh mount with the stored broker_id of A (logout keeps it) and the public lists again.
    getBrokers.mockClear();
    const second = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    await waitFor(() => {
      expect(getBrokers).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(second.result.current.brokerName).not.toBe(BROKER_A.name);
      expect(second.result.current.brandTitle).not.toBe(BROKER_A.name);
      expect(second.result.current.verifiedBrokerName).toBeUndefined();
    });
  });

  it('signed in with no published caption: a foreign tab broker_name write does not rename the caption', async () => {
    // No caption is published, so the sign-in name comes only from the in-memory capture taken at the sign-in commit.
    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    act(() => { signInWithoutCaption(BROKER_A, '1001'); });
    await waitFor(() => {
      expect(result.current.verifiedBrokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
    });

    localStorage.setItem('broker_name', BROKER_B.name);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'broker_name' })); });

    await waitFor(() => {
      expect(result.current.brokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
      expect(result.current.verifiedBrokerName).toBe(BROKER_A.name);
    });
  });

  it('signed in: a foreign tab that changes broker_id and server_url does not move the caption of this tab', async () => {
    const { result } = renderHook(() => mods.useActiveBrokerBrand({ symbol: 'EURUSD' }));
    act(() => { signInWithoutCaption(BROKER_A, '1001'); });
    await waitFor(() => {
      expect(result.current.verifiedBrokerName).toBe(BROKER_A.name);
    });

    localStorage.setItem('broker_id', BROKER_B.id);
    localStorage.setItem('server_url', BROKER_B.url);
    localStorage.setItem('rtx_broker_server', BROKER_B.url);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'broker_id' })); });

    await waitFor(() => {
      expect(result.current.verifiedBrokerName).toBe(BROKER_A.name);
      expect(result.current.brandTitle).toBe(BROKER_A.name);
    });
  });
});
