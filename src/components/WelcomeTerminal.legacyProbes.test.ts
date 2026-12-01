/**
 * Permanent legacy-install probes (round-13 release gate).
 *
 * Probe 1: legacy alias lookup. A saved handle that no longer names a row by its display
 *          name must still find exactly one directory row, without the handle ever being
 *          rendered and without the neutral platform labels matching anything.
 * Probe 2: saved-account ownership with the session ID and endpoint fixed. A legacy
 *          bookmark saved under the old handle stays owned by its broker, a bookmark under
 *          the neutral platform label never is, and another broker's handle never is.
 *          After the one-time backfill the ownership no longer depends on the deployment
 *          still publishing the alias.
 *
 * Both probes run against the runtime shapes a host can serve (handle as the default
 * server, handle as a configured alias, handle as the default route's legacy handle), so
 * they give the same answers whether the legacy handle is a built-in default or config.
 *
 * Fixtures are neutral: no real broker, host, handle or account literals.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractBrokerDiscoveryList, filterBrokerDirectory } from '../services/brokerDiscovery';
import { commitBrokerAccountSessionScope } from '../services/brokerSession';
import { getSavedAccountServerCaption } from '../services/savedAccountServerCaption';
import { applySavedAccountServerMigration, readSavedAccountBackfillMarker, SAVED_ACCOUNT_BACKFILL_MARKER_KEY } from '../services/savedAccountServerMigration';
import { getSavedAccountServerIdentities, isSavedAccountInBrokerSession } from '../services/savedAccountScope';
import { SAVED_ACCOUNTS_STORAGE_KEY, useAppStore, type SavedAccount } from '../store/useAppStore';
import { pickDiscoveryBroker, type BrokerServerItem } from './WelcomeTerminal';

type RuntimeWindow = Window & { __RTX_RUNTIME_CONFIG__?: Record<string, unknown> };
const runtimeWindow = window as RuntimeWindow;

const ALIAS = 'LegacyHandle-Live';
const OLD_ALIAS = 'LegacyHandle-Old';
const BROKER_ID = 'route-a';
const OTHER_ID = 'route-b';
const ENDPOINT = 'https://broker.example.test';
const PUBLIC_NAME = 'Public Desk';
const TCP = '192.0.2.10:4443';
const OTHER_HANDLE = 'OtherBroker-Live';

const baseConfig = {
  CONFIG_SOURCE: 'build', BACKEND_TARGET: 'web', BROKER_ID, API_HOST: ENDPOINT, API_HOST_EXT: ENDPOINT,
  WS_HOST: 'wss://broker.example.test', DISCOVERY_BASE_URL: ENDPOINT,
};

/** The runtime shapes under which the same probes must give the same answers. */
const RUNTIME_SHAPES: Array<[string, Record<string, unknown>]> = [
  ['handle served as the default server (current host payload)', {
    BROKER_NAME: ALIAS, DEFAULT_MT5_SERVER: ALIAS, BROKER_LOOKUP_ALIAS: ALIAS,
    lookupOnlyHandles: [ALIAS, OTHER_HANDLE],
  }],
  ['handle served as a configured lookup alias', {
    BROKER_NAME: PUBLIC_NAME, DEFAULT_MT5_SERVER: PUBLIC_NAME, BROKER_LOOKUP_ALIAS: ALIAS,
    lookupOnlyHandles: [ALIAS, OTHER_HANDLE],
  }],
  ['handle served as an owner-scoped alias list', {
    BROKER_NAME: PUBLIC_NAME, DEFAULT_MT5_SERVER: PUBLIC_NAME, aliases: [ALIAS, OLD_ALIAS],
    lookupOnlyHandles: [ALIAS, OTHER_HANDLE],
  }],
  ['handle served as the default route legacy handle', {
    BROKER_NAME: PUBLIC_NAME, DEFAULT_MT5_SERVER: PUBLIC_NAME,
    BROKER_DEFAULT_ROUTE_ID: BROKER_ID, BROKER_FALLBACK_DIRECTORY_HANDLE: ALIAS,
    BROKER_LEGACY_LOOKUP_ALIASES: [OLD_ALIAS], lookupOnlyHandles: [ALIAS, OTHER_HANDLE],
  }],
];

const desk = (row: { broker_id: string; broker_name: string; [key: string]: unknown }): BrokerServerItem =>
  ({ logo_url: '', ...row }) as BrokerServerItem;

const directoryRows = () => extractBrokerDiscoveryList({ brokers: [
  { broker_id: OTHER_ID, broker_name: 'Second Desk', server_url: 'https://second.example.test', tcp_addr: '192.0.2.20:4443' },
  {
    broker_id: BROKER_ID, broker_name: PUBLIC_NAME, lookup_alias: ALIAS, aliases: [ALIAS, OLD_ALIAS, ` ${OLD_ALIAS} `, 'RTX5'],
    tcp_addr: TCP, server_url: ENDPOINT,
  },
] }) as BrokerServerItem[];

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({ savedAccounts: [] });
});

afterEach(() => {
  delete runtimeWindow.__RTX_RUNTIME_CONFIG__;
  commitBrokerAccountSessionScope({ authenticated: false, accountId: null, brokerId: '', serverUrl: '' });
  useAppStore.setState({ savedAccounts: [] });
  localStorage.clear();
});

describe('probe 1: legacy alias lookup', () => {
  it('does not make hidden handles searchable and never renders them', () => {
    const rows = directoryRows();
    expect(rows[1].aliases).toEqual([ALIAS, OLD_ALIAS, OLD_ALIAS, 'RTX5']);

    // Search behaves exactly as at the baseline: names, ids, endpoints and regions only.
    for (const query of [ALIAS, `${ALIAS} (${TCP})`, OLD_ALIAS, 'RTX5', 'RTX5 Terminal 64-Bit', 'Broker']) {
      expect(filterBrokerDirectory(rows, query, null)).toHaveLength(0);
    }
    expect(filterBrokerDirectory(rows, PUBLIC_NAME, null)).toHaveLength(1);
    expect(rows[1].broker_name).toBe(PUBLIC_NAME);
    expect(rows[1].display_server).toBe(`${PUBLIC_NAME} (${TCP})`);
  });

  it('a lookup_alias alone, or a neutral alias, never newly resolves a saved handle', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, BROKER_ID: OTHER_ID };
    const rows = [
      desk({ broker_id: OTHER_ID, broker_name: 'Second Desk', server_url: 'https://second.example.test' }),
      desk({ broker_id: BROKER_ID, broker_name: PUBLIC_NAME, server_url: ENDPOINT, lookup_alias: ALIAS, aliases: ['RTX5', 'Broker'] }),
    ];
    const options = { isDesktopBrokerSelection: true };
    for (const saved of [ALIAS, 'RTX5', 'Broker', 'rtx5 terminal 64-bit']) {
      expect(pickDiscoveryBroker(rows, { ...options, savedBrokerId: saved, lastAuthenticatedBrokerId: saved })?.broker_id).toBe(OTHER_ID);
    }
  });

  // Published aliases are for ownership and screening only; they never pick a broker, so the
  // selection is exactly the baseline's (the config broker) whatever the directory publishes.
  it.each(RUNTIME_SHAPES)('published aliases never change the selection: %s', (_shape, config) => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, BROKER_ID: OTHER_ID, ...config };
    const rows = directoryRows();
    const options = { isDesktopBrokerSelection: true };

    for (const saved of [ALIAS, ALIAS.toLowerCase(), OLD_ALIAS, 'RTX5', 'Broker']) {
      expect(pickDiscoveryBroker(rows, { ...options, savedBrokerId: saved, lastAuthenticatedBrokerId: saved })?.broker_id).toBe(OTHER_ID);
    }
    expect(pickDiscoveryBroker(rows, { ...options, savedBrokerId: BROKER_ID, lastAuthenticatedBrokerId: BROKER_ID })?.broker_id).toBe(BROKER_ID);
  });

  it('regression: a row publishing aliases does not beat the config broker on a desktop selection', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, BROKER_ID: OTHER_ID };
    const rows = [
      desk({ broker_id: BROKER_ID, broker_name: PUBLIC_NAME, server_url: ENDPOINT, aliases: ['OldHandle', 'Older'] }),
      desk({ broker_id: OTHER_ID, broker_name: 'Second Desk', server_url: 'https://second.example.test' }),
    ];
    for (const saved of ['OldHandle', 'Older']) {
      expect(pickDiscoveryBroker(rows, { isDesktopBrokerSelection: true, savedBrokerId: saved, lastAuthenticatedBrokerId: saved })?.broker_id).toBe(OTHER_ID);
    }
  });

  // Baseline-parity case: the host's own fallback row carries the handle as its name and
  // server (what a host without a published name serves today). Its answers are the ones the
  // round-13 probe recorded at the baseline, with no alias field involved.
  it('answers exactly as the baseline for a host fallback row named by the handle', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, BROKER_ID: OTHER_ID, BROKER_NAME: ALIAS, DEFAULT_MT5_SERVER: ALIAS, BROKER_LOOKUP_ALIAS: ALIAS };
    const rows = extractBrokerDiscoveryList({ brokers: [
      { broker_id: OTHER_ID, broker_name: 'Second Desk', server_url: 'https://second.example.test', tcp_addr: '192.0.2.20:4443' },
      { broker_id: BROKER_ID, broker_name: ALIAS, server: ALIAS, lookup_alias: ALIAS, server_url: ENDPOINT, tcp_addr: TCP },
    ] }) as BrokerServerItem[];

    expect(filterBrokerDirectory(rows, ALIAS, null)).toHaveLength(1);
    expect(filterBrokerDirectory(rows, `${ALIAS} (${TCP})`, null)).toHaveLength(1);
    expect(filterBrokerDirectory(rows, 'RTX5', null)).toHaveLength(0);
    expect(filterBrokerDirectory(rows, 'Broker', null)).toHaveLength(0);
    const options = { isDesktopBrokerSelection: true };
    expect(pickDiscoveryBroker(rows, { ...options, savedBrokerId: ALIAS, lastAuthenticatedBrokerId: ALIAS })?.broker_id).toBe(BROKER_ID);
    expect(pickDiscoveryBroker(rows, { ...options, savedBrokerId: 'RTX5', lastAuthenticatedBrokerId: 'RTX5' })?.broker_id).toBe(OTHER_ID);
  });

  it('keeps a handle that names a row by its server exactly as before', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, BROKER_ID: OTHER_ID };
    const rows = [
      desk({ broker_id: OTHER_ID, broker_name: 'Second Desk', server_url: 'https://second.example.test', lookup_alias: 'x-unrelated' }),
      desk({ broker_id: BROKER_ID, broker_name: PUBLIC_NAME, server: ALIAS, server_url: ENDPOINT }),
      desk({ broker_id: 'route-c', broker_name: 'Third Desk', server_url: 'https://third.example.test', aliases: [ALIAS] }),
    ];
    const picked = pickDiscoveryBroker(rows, { isDesktopBrokerSelection: true, savedBrokerId: ALIAS, lastAuthenticatedBrokerId: ALIAS });
    expect(picked?.broker_id).toBe(BROKER_ID);
  });

});

describe('probe 2: saved-account ownership with a fixed session', () => {
  const bookmark = (login: number, server: string, extra: Partial<SavedAccount> = {}): SavedAccount => ({
    login, name: 'Trader', server, isLive: true, ...extra,
  });
  const legacy = () => bookmark(200010, ALIAS);
  const neutral = () => bookmark(999999, 'RTX5');
  const other = () => bookmark(888888, OTHER_HANDLE);

  const commit = () => commitBrokerAccountSessionScope({
    authenticated: true, accountId: '200010', brokerId: BROKER_ID, serverUrl: ENDPOINT,
  });

  it.each(RUNTIME_SHAPES)('admits the legacy handle, never the neutral label or another broker: %s', (_shape, config) => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, ...config };
    const scope = commit();
    const identities = getSavedAccountServerIdentities();

    expect(isSavedAccountInBrokerSession(legacy(), scope, identities)).toBe(true);
    expect(isSavedAccountInBrokerSession(neutral(), scope, identities)).toBe(false);
    expect(isSavedAccountInBrokerSession(bookmark(1, 'Broker'), scope, identities)).toBe(false);
    expect(isSavedAccountInBrokerSession(bookmark(2, 'RTX5 Terminal 64-Bit'), scope, identities)).toBe(false);
    expect(isSavedAccountInBrokerSession(other(), scope, identities)).toBe(false);
  });

  it.each(RUNTIME_SHAPES)('records the owner once and keeps ownership after the alias is gone: %s', (_shape, config) => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, ...config };
    const scope = commit();
    const named = bookmark(200011, PUBLIC_NAME);
    const rows = [legacy(), neutral(), other(), named];
    useAppStore.setState({ savedAccounts: rows });

    expect(applySavedAccountServerMigration()).toBe(true);
    const migrated = useAppStore.getState().savedAccounts;

    // Routing fields are untouched and no row is dropped or reordered.
    expect(migrated.map(row => [row.login, row.server, row.brokerId, row.serverUrl]))
      .toEqual(rows.map(row => [row.login, row.server, undefined, undefined]));
    expect(migrated[0]).toMatchObject({ legacyOwner: { brokerId: BROKER_ID, serverUrl: ENDPOINT } });
    expect(migrated[0].captionRoutingIds).toContain(ALIAS);
    // Not owned today, so never stamped.
    expect(migrated[1].legacyOwner).toBeUndefined();
    expect(migrated[2].legacyOwner).toBeUndefined();
    // A public name is owned but is not a routing handle: its caption list is not extended.
    expect(migrated[3].captionRoutingIds ?? []).not.toContain(PUBLIC_NAME);
    // Persisted in one record, whole.
    expect(JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY) || '[]')).toEqual(migrated);

    // Idempotent and replay-safe: nothing changes, not even the array identity.
    expect(applySavedAccountServerMigration()).toBe(false);
    expect(useAppStore.getState().savedAccounts).toBe(migrated);
    const replayed = JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_STORAGE_KEY) || '[]') as SavedAccount[];
    useAppStore.setState({ savedAccounts: replayed });
    expect(applySavedAccountServerMigration()).toBe(false);

    // The deployment stops publishing every legacy handle.
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      ...baseConfig, BROKER_NAME: PUBLIC_NAME, DEFAULT_MT5_SERVER: PUBLIC_NAME, lookupOnlyHandles: [OTHER_HANDLE],
    };
    localStorage.removeItem('rtx5_broker_routing_handles_v1');
    const identities = getSavedAccountServerIdentities();
    expect(identities.has(ALIAS)).toBe(false);
    expect(isSavedAccountInBrokerSession(replayed[0], scope, identities)).toBe(true);
    expect(isSavedAccountInBrokerSession(replayed[1], scope, identities)).toBe(false);
    expect(isSavedAccountInBrokerSession(replayed[2], scope, identities)).toBe(false);
    expect(getSavedAccountServerCaption(replayed[0])).toBe('Broker');

    // Another broker, or the same broker at another endpoint, never owns the stamped row.
    const elsewhere = commitBrokerAccountSessionScope({
      authenticated: true, accountId: '1', brokerId: OTHER_ID, serverUrl: 'https://second.example.test',
    });
    expect(isSavedAccountInBrokerSession(replayed[0], elsewhere, getSavedAccountServerIdentities())).toBe(false);
    const sameIdOtherEndpoint = commitBrokerAccountSessionScope({
      authenticated: true, accountId: '1', brokerId: BROKER_ID, serverUrl: 'https://second.example.test',
    });
    expect(isSavedAccountInBrokerSession(replayed[0], sameIdOtherEndpoint, getSavedAccountServerIdentities())).toBe(false);
  });

  it('does not stamp a row for a staged, unverified selection', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      ...baseConfig, BACKEND_TARGET: 'desktop', BROKER_NAME: ALIAS, DEFAULT_MT5_SERVER: ALIAS, BROKER_LOOKUP_ALIAS: ALIAS,
      API_HOST: 'http://127.0.0.1:4455', API_HOST_EXT: 'http://127.0.0.1:4455', WS_HOST: 'ws://127.0.0.1:4455',
    };
    useAppStore.setState({ savedAccounts: [legacy()] });
    expect(applySavedAccountServerMigration()).toBe(false);
    expect(useAppStore.getState().savedAccounts[0].legacyOwner).toBeUndefined();
  });

  it('never rewrites a row that already has a broker, an endpoint or an owner record', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, ...RUNTIME_SHAPES[0][1] };
    commit();
    const rows = [
      bookmark(1, ALIAS, { brokerId: BROKER_ID }),
      bookmark(2, ALIAS, { serverUrl: ENDPOINT }),
      bookmark(3, ALIAS, { legacyOwner: { brokerId: OTHER_ID, serverUrl: 'https://second.example.test' } }),
    ];
    useAppStore.setState({ savedAccounts: rows });
    expect(applySavedAccountServerMigration()).toBe(false);
    expect(useAppStore.getState().savedAccounts).toBe(rows);
  });

  it('never gives another broker the handles of the config broker, and never stamps for it', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = {
      ...baseConfig, BROKER_NAME: PUBLIC_NAME, DEFAULT_MT5_SERVER: PUBLIC_NAME, BROKER_LOOKUP_ALIAS: ALIAS, aliases: [OLD_ALIAS],
    };
    for (const session of [
      { brokerId: OTHER_ID, serverUrl: 'https://second.example.test' },
      { brokerId: BROKER_ID, serverUrl: 'https://second.example.test' },
    ]) {
      const scope = commitBrokerAccountSessionScope({ authenticated: true, accountId: '7', ...session });
      const rows = [legacy(), bookmark(5, OLD_ALIAS)];
      useAppStore.setState({ savedAccounts: rows });
      const identities = getSavedAccountServerIdentities();
      expect(identities.has(ALIAS) || identities.has(OLD_ALIAS)).toBe(false);
      expect(rows.map(row => isSavedAccountInBrokerSession(row, scope, identities))).toEqual([false, false]);
      expect(applySavedAccountServerMigration()).toBe(false);
      expect(useAppStore.getState().savedAccounts).toBe(rows);
    }
    // The config broker itself still owns them.
    const own = commit();
    expect(isSavedAccountInBrokerSession(legacy(), own, getSavedAccountServerIdentities())).toBe(true);
  });

  it('keeps a row owned under a neutral label as at the baseline, but never stamps it', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, BROKER_NAME: 'RTX5', DEFAULT_MT5_SERVER: 'RTX5' };
    const scope = commit();
    const rows = [neutral(), bookmark(2, 'RTX5 Terminal 64-Bit')];
    useAppStore.setState({ savedAccounts: rows });
    expect(getSavedAccountServerIdentities().has('RTX5')).toBe(true);
    expect(isSavedAccountInBrokerSession(rows[0], scope, getSavedAccountServerIdentities())).toBe(true);
    expect(applySavedAccountServerMigration()).toBe(false);
    expect(useAppStore.getState().savedAccounts).toBe(rows);
  });

  it('stamps only from owner-scoped sources, never from stale storage', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, BROKER_NAME: PUBLIC_NAME, DEFAULT_MT5_SERVER: PUBLIC_NAME };
    localStorage.setItem('broker_name', 'Stale-Handle');
    localStorage.setItem('server_url', 'https://stale.example.test');
    const rows = [bookmark(1, 'Stale-Handle'), bookmark(2, 'https://stale.example.test'), bookmark(3, PUBLIC_NAME)];
    useAppStore.setState({ savedAccounts: rows });
    // Unauthenticated pinned web: the storage values own the rows transiently, as at the baseline...
    const scope = commitBrokerAccountSessionScope({ authenticated: false, accountId: null, brokerId: '', serverUrl: '' });
    const identities = getSavedAccountServerIdentities();
    expect(identities.has('Stale-Handle')).toBe(true);
    expect(isSavedAccountInBrokerSession(rows[0], scope, identities)).toBe(true);
    // ...but only the row the pinned broker itself vouches for is stamped.
    expect(applySavedAccountServerMigration()).toBe(true);
    const next = useAppStore.getState().savedAccounts;
    expect(next.map(row => row.legacyOwner !== undefined)).toEqual([false, false, true]);
  });

  it('records a versioned, idempotent readiness marker', () => {
    runtimeWindow.__RTX_RUNTIME_CONFIG__ = { ...baseConfig, ...RUNTIME_SHAPES[0][1] };
    commit();
    expect(readSavedAccountBackfillMarker()).toBeNull();
    useAppStore.setState({ savedAccounts: [legacy(), other()] });
    expect(applySavedAccountServerMigration({ backfill: false })).toBe(false);
    expect(readSavedAccountBackfillMarker()).toBeNull();

    expect(applySavedAccountServerMigration()).toBe(true);
    const raw = localStorage.getItem(SAVED_ACCOUNT_BACKFILL_MARKER_KEY);
    expect(JSON.parse(raw || 'null')).toEqual({ version: 1, owners: [JSON.stringify([BROKER_ID, ENDPOINT])], pending: 1 });
    expect(applySavedAccountServerMigration()).toBe(false);
    expect(localStorage.getItem(SAVED_ACCOUNT_BACKFILL_MARKER_KEY)).toBe(raw);
  });
});
