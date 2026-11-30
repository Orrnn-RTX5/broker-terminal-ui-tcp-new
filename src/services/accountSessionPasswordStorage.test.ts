import { IDBFactory } from 'fake-indexeddb';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Passwords must never reach localStorage or sessionStorage. They live only in the encrypted vault.

const PASSWORD = 'fixture-password-zq-7731';
const BROKER = 'broker-a';
const SERVER = 'https://service.broker-a.example';
const LOGIN = '200001';
const OTHER_LOGIN = '200002';
const SESSION_KEY = 'rtx_account_sessions_v2';
const SAVED_ACCOUNTS = JSON.stringify([
  { login: 200001, name: 'demo', server: 'Broker A Live', brokerId: BROKER, serverUrl: SERVER, isLive: false, lastUsed: 1 },
]);

const xorBase64 = (text: string): string => {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte ^ 0x5a);
  return btoa(binary);
};

const passwordForms = (): string[] => [
  PASSWORD,
  btoa(PASSWORD),
  xorBase64(PASSWORD),
  Buffer.from(PASSWORD).toString('hex'),
  Array.from(Buffer.from(PASSWORD), byte => (byte ^ 0x5a).toString(16).padStart(2, '0')).join(''),
];

const everyStorageValue = (): string[] => {
  const values: string[] = [];
  for (const storage of [localStorage, sessionStorage]) {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null) continue;
      values.push(key, storage.getItem(key) ?? '');
    }
  }
  return values;
};

const expectNoPasswordInBrowserStorage = (): void => {
  const everything = everyStorageValue().join('\n');
  for (const form of passwordForms()) {
    expect(everything.includes(form)).toBe(false);
  }
};

const legacyEntryKey = (login: string) => JSON.stringify([BROKER, SERVER.toLowerCase(), login]);

const seedLegacyXorPassword = (): void => {
  const legacyRecord = {
    login: LOGIN,
    brokerId: BROKER,
    serverUrl: SERVER,
    authToken: 'fixture-access-token',
    updatedAt: 1,
    authSecret: xorBase64(PASSWORD),
  };
  const serialized = JSON.stringify({ [legacyEntryKey(LOGIN)]: legacyRecord });
  localStorage.setItem(SESSION_KEY, serialized);
  sessionStorage.setItem(SESSION_KEY, serialized);
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
  vi.resetModules();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('account passwords never reach browser storage', () => {
  it('keeps the password out of every storage value after login, saving an account, reads and migration', async () => {
    const cache = await import('./accountSessionCache');
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };

    // The account reference does not create a vault record.
    cache.rememberAccountSession({ ...scope, login: LOGIN });
    expect(await vault.loadSavedLogin(scope, LOGIN)).toBeNull();
    expect(cache.getCachedAccountSession({ ...scope, login: LOGIN })).not.toHaveProperty('password');
    expectNoPasswordInBrowserStorage();

    // The explicit "save password" choice goes through savedLogins only.
    await vault.saveLogin(scope, LOGIN, PASSWORD);
    expect(await vault.loadSavedLogin(scope, LOGIN)).toEqual({ login: LOGIN, password: PASSWORD });
    expectNoPasswordInBrowserStorage();

    await vault.saveLogin(scope, OTHER_LOGIN, PASSWORD);
    expectNoPasswordInBrowserStorage();

    const cached = cache.getCachedAccountSession({ ...scope, login: LOGIN });
    expect(cached).toMatchObject({ ...scope, login: LOGIN });
    expect(cached).not.toHaveProperty('password');
    expectNoPasswordInBrowserStorage();

    localStorage.setItem(SESSION_KEY, JSON.stringify({ [legacyEntryKey(OTHER_LOGIN)]: {
      login: OTHER_LOGIN, brokerId: BROKER, serverUrl: SERVER, authToken: 'fixture-access-token', updatedAt: 1, authSecret: xorBase64(PASSWORD),
    } }));
    await cache.migrateLegacyAccountSessionPasswords();
    expectNoPasswordInBrowserStorage();
  });
});

describe('legacy password cleanup', () => {
  it('discards an exact legacy row without importing it and is idempotent', async () => {
    seedLegacyXorPassword();
    const cache = await import('./accountSessionCache');
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };

    expect(await cache.migrateLegacyAccountSessionPasswords()).toEqual({ migrated: 0, failed: 0 });
    expect(await vault.loadSavedLogin(scope, LOGIN)).toBeNull();
    expect(cache.getCachedAccountSession({ ...scope, login: LOGIN })).toBeNull();
    expect(await cache.migrateLegacyAccountSessionPasswords()).toEqual({ migrated: 0, failed: 0 });
    expectNoPasswordInBrowserStorage();
  });

  it('cleans a replacement snapshot while cleanup is pending and preserves the verified vault record', async () => {
    const cache = await import('./accountSessionCache');
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };
    await vault.saveLogin(scope, LOGIN, 'verified-fixture');
    seedLegacyXorPassword();
    const cleanup = cache.migrateLegacyAccountSessionPasswords();
    const replacement = {
      [legacyEntryKey(LOGIN)]: { ...scope, login: LOGIN, updatedAt: 2, password: PASSWORD },
    };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(replacement));
    expect(cache.migrateLegacyAccountSessionPasswords()).toBe(cleanup);

    await cleanup;
    expect(await vault.loadSavedLogin(scope, LOGIN)).toEqual({ login: LOGIN, password: 'verified-fixture' });
    expect(localStorage.getItem(SESSION_KEY)).toBeNull();
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
    expectNoPasswordInBrowserStorage();
  });

  it.each([false, true])('rejects base-shaped cross-broker password aliases and preserves verified vault records (%s)', async verified => {
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };
    const relabeledBroker = 'broker-b';
    if (verified) await vault.saveLogin(scope, LOGIN, 'verified-fixture');
    const original = { login: LOGIN, brokerId: BROKER, serverUrl: SERVER, updatedAt: 10, authSecret: xorBase64(PASSWORD) };
    const relabeled = { ...original, brokerId: relabeledBroker, updatedAt: 11 };
    const serverAlias = JSON.stringify(['', SERVER, LOGIN]);
    const entries = {
      [legacyEntryKey(LOGIN)]: original,
      [JSON.stringify([BROKER, '', LOGIN])]: original,
      [JSON.stringify([relabeledBroker, SERVER, LOGIN])]: relabeled,
      [JSON.stringify([relabeledBroker, '', LOGIN])]: relabeled,
      [serverAlias]: relabeled,
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(entries));
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(entries));

    const cache = await import('./accountSessionCache');
    await cache.migrateLegacyAccountSessionPasswords();
    expect(await vault.loadSavedLogin({ brokerId: relabeledBroker, serverUrl: SERVER }, LOGIN)).toBeNull();
    expect(await vault.loadSavedLogin(scope, LOGIN)).toEqual(verified ? { login: LOGIN, password: 'verified-fixture' } : null);
    expectNoPasswordInBrowserStorage();
  });

  it('discards a surviving relabeled password when its source broker is absent and keeps the saved row', async () => {
    const scope = { brokerId: 'broker-b', serverUrl: SERVER };
    const row = [{ ...JSON.parse(SAVED_ACCOUNTS)[0], ...scope }];
    const savedRows = JSON.stringify(row);
    localStorage.setItem('rtx_saved_accounts_v1', savedRows);
    const relabeled = { ...scope, login: LOGIN, updatedAt: 11, authSecret: xorBase64(PASSWORD) };
    const entries = {
      [JSON.stringify([scope.brokerId, SERVER, LOGIN])]: relabeled,
      [JSON.stringify([scope.brokerId, '', LOGIN])]: relabeled,
      [JSON.stringify(['', SERVER, LOGIN])]: relabeled,
    };
    for (const storage of [localStorage, sessionStorage]) {
      storage.setItem(SESSION_KEY, JSON.stringify(entries));
    }

    const cache = await import('./accountSessionCache');
    const vault = await import('./savedLogins');
    await cache.migrateLegacyAccountSessionPasswords();
    expect(await vault.loadSavedLogin(scope, LOGIN)).toBeNull();
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(savedRows);
    expectNoPasswordInBrowserStorage();
  });

  it('refuses token fallback across either deployment dimension and never inherits a refresh token', async () => {
    const cache = await import('./accountSessionCache');
    const scope = { brokerId: BROKER, serverUrl: SERVER, login: LOGIN };
    cache.rememberAccountSession(scope);
    expect(cache.getCachedAccountSession({ ...scope, serverUrl: 'https://other.example' })).toBeNull();
    expect(cache.getCachedAccountSession({ ...scope, brokerId: 'other-broker' })).toBeNull();
    expect(cache.getCachedAccountSession({ ...scope, brokerId: BROKER.toUpperCase() })).toBeNull();
    expect(cache.getCachedAccountSession(scope)).toMatchObject(scope);
    expectNoPasswordInBrowserStorage();
  });

  it('removes the legacy copy even when the vault is unavailable', async () => {
    const cache = await import('./accountSessionCache');
    vi.stubGlobal('indexedDB', undefined);
    seedLegacyXorPassword();

    expect(await cache.migrateLegacyAccountSessionPasswords()).toEqual({ migrated: 0, failed: 0 });
    expectNoPasswordInBrowserStorage();
  });
});

describe('saved account removal and logout', () => {
  it('deletes the saved password for the stored broker before removing the bookmark', async () => {
    const { useAppStore } = await import('../store/useAppStore');
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };
    const previousScope = { ...scope, serverUrl: 'https://previous.example' };
    await vault.saveLogin(previousScope, LOGIN, PASSWORD);
    expect(await vault.loadSavedLogin(previousScope, LOGIN)).not.toBeNull();

    useAppStore.getState().addSavedAccount(JSON.parse(SAVED_ACCOUNTS)[0]);
    const bookmark = JSON.parse(SAVED_ACCOUNTS)[0];
    const removal = useAppStore.getState().removeSavedAccount(Number(LOGIN), bookmark.server, scope);
    expect(useAppStore.getState().savedAccounts).toEqual([expect.objectContaining(scope)]);
    await expect(removal).resolves.toBe('removed');
    expect(useAppStore.getState().savedAccounts).toEqual([]);
    expect(await vault.loadSavedLogin(previousScope, LOGIN)).toBeNull();
    expectNoPasswordInBrowserStorage();
  });

  it('removes a hydrated bookmark for an unavailable historical alias without touching the same login in the vault', async () => {
    const server = 'Retired alias';
    localStorage.setItem('rtx_saved_accounts_v1', JSON.stringify([{ login: Number(LOGIN), name: 'Legacy', server }]));
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };
    await vault.saveLogin(scope, LOGIN, PASSWORD);
    const { useAppStore } = await import('../store/useAppStore');
    expect(useAppStore.getState().savedAccounts).toEqual([expect.objectContaining({ server })]);
    await expect(useAppStore.getState().removeSavedAccount(Number(LOGIN), server)).resolves.toBe('bookmark-only');
    await useAppStore.persist.rehydrate();
    expect(useAppStore.getState().savedAccounts).toEqual([]);
    expect(await vault.loadSavedLogin(scope, LOGIN)).toEqual({ login: LOGIN, password: PASSWORD });
  });

  it.each(['retained alias', 'shared URL'])('removes a brokerless bookmark at a %s without touching another broker’s vault record', async source => {
    const directory = await import('./brokerDirectory');
    const vault = await import('./savedLogins');
    const { useAppStore } = await import('../store/useAppStore');
    const otherBroker = { brokerId: 'broker-b', serverUrl: SERVER };
    vi.spyOn(directory, 'getCachedBrokerDirectory').mockReturnValue(source === 'retained alias' ? [
      { broker_id: otherBroker.brokerId, broker_name: 'Legacy label', server_url: SERVER, active: false },
    ] : []);
    await vault.saveLogin(otherBroker, LOGIN, PASSWORD);
    const server = source === 'retained alias' ? 'Legacy label' : SERVER;
    useAppStore.getState().addSavedAccount({ login: Number(LOGIN), name: 'Legacy', server, isLive: false, lastUsed: 1 });
    expect(useAppStore.getState().savedAccounts[0].brokerId).toBeUndefined();
    await expect(useAppStore.getState().removeSavedAccount(Number(LOGIN), server)).resolves.toBe('bookmark-only');
    expect(useAppStore.getState().savedAccounts).toEqual([]);
    expect(await vault.loadSavedLogin(otherBroker, LOGIN)).toEqual({ login: LOGIN, password: PASSWORD });
    expectNoPasswordInBrowserStorage();
  });

  it('keeps the bookmark and credential when IndexedDB deletion fails', async () => {
    const { useAppStore } = await import('../store/useAppStore');
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };
    await vault.saveLogin(scope, LOGIN, PASSWORD);
    useAppStore.getState().addSavedAccount(JSON.parse(SAVED_ACCOUNTS)[0]);
    const failure = vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('unavailable'); });
    await expect(useAppStore.getState().removeSavedAccount(Number(LOGIN), 'Broker A Live', scope)).rejects.toThrow();
    failure.mockRestore();
    expect(useAppStore.getState().savedAccounts).toHaveLength(1);
    expect(await vault.loadSavedLogin(scope, LOGIN)).toEqual({ login: LOGIN, password: PASSWORD });
    expectNoPasswordInBrowserStorage();
  });

  it('keeps the bookmark when IndexedDB is absent', async () => {
    const { useAppStore } = await import('../store/useAppStore');
    const scope = { brokerId: BROKER, serverUrl: SERVER };
    useAppStore.getState().addSavedAccount(JSON.parse(SAVED_ACCOUNTS)[0]);
    vi.stubGlobal('indexedDB', undefined);
    await expect(useAppStore.getState().removeSavedAccount(Number(LOGIN), 'Broker A Live', scope)).rejects.toThrow('unavailable');
    expect(useAppStore.getState().savedAccounts).toHaveLength(1);
  });

  it('logout clears tokens only and keeps the remembered login and the saved list', async () => {
    const { useAppStore } = await import('../store/useAppStore');
    localStorage.setItem('auth_token', 'fixture-access-token');
    localStorage.setItem('refresh_token', 'fixture-refresh-token');
    localStorage.setItem('rtx_saved_username', LOGIN);
    localStorage.setItem('rtx_last_login', LOGIN);
    localStorage.setItem('rtx_saved_accounts_v1', SAVED_ACCOUNTS);

    const cache = await import('./accountSessionCache');
    const vault = await import('./savedLogins');
    const scope = { brokerId: BROKER, serverUrl: SERVER };
    await vault.saveLogin(scope, LOGIN, PASSWORD);
    cache.rememberAccountSession({ ...scope, login: LOGIN });
    cache.rememberAccountSession({ ...scope, login: OTHER_LOGIN });
    for (const storage of [localStorage, sessionStorage]) {
      storage.setItem('account_login', LOGIN);
      storage.setItem('rtx_account_sessions_v1', '{"legacy":"fixture-access"}');
    }

    useAppStore.getState().logout();

    for (const storage of [localStorage, sessionStorage]) {
      expect(storage.getItem('account_login')).toBeNull();
      expect(storage.getItem(SESSION_KEY)).toBeNull();
      expect(storage.getItem('rtx_account_sessions_v3')).toBeNull();
      expect(storage.getItem('rtx_account_sessions_v1')).toBeNull();
    }
    expect(cache.getCachedAccountSession({ ...scope, login: LOGIN })).toBeNull();
    expect(cache.getCachedAccountSession({ ...scope, login: OTHER_LOGIN })).toBeNull();
    expect(await vault.loadSavedLogin(scope, LOGIN)).toEqual({ login: LOGIN, password: PASSWORD });
    expectNoPasswordInBrowserStorage();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
    expect(localStorage.getItem('rtx_saved_username')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_last_login')).toBe(LOGIN);
    expect(localStorage.getItem('rtx_saved_accounts_v1')).toBe(SAVED_ACCOUNTS);
  });
});
