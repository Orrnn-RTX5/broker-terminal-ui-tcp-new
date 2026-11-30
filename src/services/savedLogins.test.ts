// @vitest-environment node
import { webcrypto } from 'node:crypto';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetAllSavedLogins, forgetSavedLogin, loadSavedLogin, prepareSavedLoginWrite, readSavedLoginRevision, saveLogin, savedLoginScopeKey, supportsSavedLogins } from './savedLogins';
import { createWebCredentialDeployment } from './webCredentialDeployment';
import { saveLogin as savePreviousLogin } from '../test/fixtures/savedLogins.1.2.20';
import { legacyLoginKey, readVaultKeys } from '../test/fixtures/savedLoginVaultKeys';

const scope = { brokerId: 'Nexa', serverUrl: 'https://broker.example' };
const inspectVault = async () => {
  const db = await new Promise<IDBDatabase>(resolve => {
    const request = indexedDB.open('rtx-saved-logins-v1', 1);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<unknown[]>(resolve => {
      const request = db.transaction('vault').objectStore('vault').getAll();
      request.onsuccess = () => resolve(request.result);
    });
  } finally { db.close(); }
};

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => vi.unstubAllGlobals());

describe('saved account passwords', () => {
  it('never reads 1.2.20 login values for direct exact or blank-login lookups', async () => {
    await savePreviousLogin(scope, '12345', 'previous-fixture');
    const read = vi.spyOn(IDBObjectStore.prototype, 'get');
    const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor');
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    try {
      expect(await loadSavedLogin(scope, '12345')).toBeNull();
      expect(await loadSavedLogin(scope)).toBeNull();
      expect(read).not.toHaveBeenCalledWith(legacyLoginKey(scope, '12345'));
      expect(scan).not.toHaveBeenCalled();
      expect(cursor).not.toHaveBeenCalled();
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      scan.mockRestore();
      cursor.mockRestore();
      decrypt.mockRestore();
    }
    await saveLogin(scope, '12345', 'current-fixture');
    expect(await loadSavedLogin(scope)).toEqual({ login: '12345', password: 'current-fixture' });
    expect(await readVaultKeys()).toContain(legacyLoginKey(scope, '12345'));
  });

  it('keeps the 1.2.20 rows if the transaction replacing them is aborted', async () => {
    const moved = { ...scope, serverUrl: 'https://moved.example' };
    await savePreviousLogin(scope, '12345', 'previous-fixture');
    await savePreviousLogin(moved, '12345', 'previous-fixture');
    const originalKeys = await readVaultKeys();
    const deleteRecord = IDBObjectStore.prototype.delete;
    const remove = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (this: IDBObjectStore, key) {
      // Abort after the delete requests have been queued, before commit.
      const transaction = this.transaction;
      const pending = deleteRecord.call(this, key);
      pending.onsuccess = () => transaction.abort();
      return pending;
    });
    try {
      const replaceAfterAuthentication = prepareSavedLoginWrite(moved, '12345', false, false, undefined, true);
      await expect(replaceAfterAuthentication('current-fixture')).rejects.toThrow();
      expect(await readVaultKeys()).toEqual(originalKeys);
      expect(await loadSavedLogin(moved, '12345')).toBeNull();
    } finally {
      remove.mockRestore();
    }
  });

  it('rejects a 1.2.20 replacement fenced by another account being forgotten', async () => {
    await savePreviousLogin(scope, '12345', 'previous-fixture');
    await savePreviousLogin(scope, '54321', 'other-account-fixture');
    const formRevision = readSavedLoginRevision();
    await formRevision;
    const replaceAfterAuthentication = prepareSavedLoginWrite(scope, '12345', false, false, formRevision, true);
    await forgetSavedLogin(scope, '54321');

    await expect(replaceAfterAuthentication('current-fixture')).rejects.toThrow('The old saved password could not be replaced.');
    expect((await readVaultKeys()).filter(key => typeof key === 'string' && /^(?:direct-)?login:/.test(key)))
      .toEqual([legacyLoginKey(scope, '12345')]);
    expect(await loadSavedLogin(scope, '12345')).toBeNull();
  });

  it('forgets only the selected 1.2.20 account across auth URLs and wipes the remaining vault', async () => {
    const moved = { ...scope, serverUrl: 'https://moved.example' };
    const other = { ...scope, brokerId: 'Other' };
    await savePreviousLogin(scope, '12345', 'previous-fixture');
    await savePreviousLogin(moved, '12345', 'previous-fixture');
    await savePreviousLogin(scope, '54321', 'previous-fixture');
    await savePreviousLogin(other, '12345', 'previous-fixture');
    await forgetSavedLogin(moved, '12345');
    const keys = await readVaultKeys();
    expect(keys.filter(key => typeof key === 'string' && key.startsWith('login:'))).toEqual([
      legacyLoginKey(scope, '54321'),
      legacyLoginKey(other, '12345'),
    ].sort());
    await forgetAllSavedLogins();
    expect(await readVaultKeys()).toEqual(['vault-revision']);
  });
  it('persists encrypted passwords across module reloads with a non-extractable key', async () => {
    await saveLogin(scope, '12345', 'fixture-password');
    const records = await inspectVault();
    expect(JSON.stringify(records)).not.toContain('fixture-password');
    const key = records.find(record => (record as CryptoKey).type === 'secret') as CryptoKey;
    const encrypted = records.find(record => (record as { kind: string }).kind === 'login') as { ciphertext: ArrayBuffer };
    expect(Buffer.from(encrypted.ciphertext).includes(Buffer.from('fixture-password'))).toBe(false);
    expect(encrypted.ciphertext.byteLength).toBe(Buffer.byteLength('fixture-password') + 16);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
    vi.resetModules();
    const reloaded = await import('./savedLogins');
    expect(await reloaded.loadSavedLogin(scope, '12345')).toEqual({ login: '12345', password: 'fixture-password' });
  });

  it('isolates account, broker identity including case, and server endpoint', async () => {
    await saveLogin(scope, '12345', 'fixture-password');
    expect(await loadSavedLogin(scope, '54321')).toBeNull();
    expect(await loadSavedLogin({ ...scope, brokerId: 'nexa' }, '12345')).toBeNull();
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    try {
      expect(await loadSavedLogin({ ...scope, serverUrl: 'https://other.example' }, '12345')).toBeNull();
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      decrypt.mockRestore();
    }
    expect(await loadSavedLogin({ ...scope, serverUrl: 'https://broker.example?tenant=other' }, '12345')).toBeNull();
    expect(await loadSavedLogin({ ...scope, serverUrl: 'https://other.example' }, '54321')).toBeNull();
    expect(await loadSavedLogin({ ...scope, serverUrl: 'https://broker.example/' }, '12345')).toEqual({ login: '12345', password: 'fixture-password' });
  });

  it('remembers the last account when the login field is empty and updates its password', async () => {
    await saveLogin(scope, '12345', 'old-fixture');
    await saveLogin(scope, '12345', 'new-fixture');
    expect(await loadSavedLogin(scope)).toEqual({ login: '12345', password: 'new-fixture' });
  });

  it('does not decrypt a matching record if its route changes during the vault read', async () => {
    await saveLogin(scope, '12345', 'fixture-password');
    let routeIsCurrent = true;
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    try {
      const pending = loadSavedLogin(scope, '12345', () => routeIsCurrent);
      routeIsCurrent = false;
      await expect(pending).resolves.toBeNull();
      expect(decrypt).not.toHaveBeenCalled();
    } finally {
      decrypt.mockRestore();
    }
  });

  it('requires the full configured web deployment even when the authentication URL matches', async () => {
    const configuration = { brokerId: scope.brokerId, apiHost: 'https://primary.example', apiHostExt: scope.serverUrl, wsHost: 'wss://feed.example' };
    const configured = { ...scope, webDeployment: createWebCredentialDeployment(configuration) };
    const changedPrimary = { ...scope, webDeployment: createWebCredentialDeployment({ ...configuration, apiHost: 'https://new-primary.example' }) };
    const changedWebSocket = { ...scope, webDeployment: createWebCredentialDeployment({ ...configuration, wsHost: 'wss://new-feed.example' }) };
    await saveLogin(scope, '12345', 'legacy-endpoint-password');
    await saveLogin(configured, '12345', 'configured-endpoint-password');

    expect(await loadSavedLogin(changedPrimary, '12345')).toBeNull();
    expect(await loadSavedLogin(changedWebSocket, '12345')).toBeNull();
    expect(await loadSavedLogin(scope, '12345')).toEqual({ login: '12345', password: 'legacy-endpoint-password' });
    expect(await loadSavedLogin(configured, '12345')).toEqual({ login: '12345', password: 'configured-endpoint-password' });
  });

  it('isolates distinct broker TCP endpoints behind a shared relay URL', async () => {
    const relay = { ...scope, serverUrl: 'http://127.0.0.1:8194' };
    const bound = { ...relay, tcpAddr: '192.0.2.10:4443' };
    await saveLogin(relay, '12345', 'legacy-unbound-password');

    expect(await loadSavedLogin(bound, '12345')).toBeNull();
    await saveLogin(bound, '12345', 'bound-endpoint-password');
    expect(await loadSavedLogin({ ...bound, tcpAddr: '192.0.2.11:4443' }, '12345')).toBeNull();
    expect(await loadSavedLogin(bound, '12345')).toEqual({ login: '12345', password: 'bound-endpoint-password' });
  });

  it('deletes only the matching saved account', async () => {
    await saveLogin(scope, '12345', 'fixture-one');
    await saveLogin(scope, '54321', 'fixture-two');
    await forgetSavedLogin(scope, '12345');
    expect(await loadSavedLogin(scope, '12345')).toBeNull();
    expect(await loadSavedLogin(scope, '54321')).toEqual({ login: '54321', password: 'fixture-two' });
  });

  it('wipes all accounts and the vault key while invalidating writes prepared before the wipe', async () => {
    const otherBroker = { ...scope, brokerId: 'Other' };
    await saveLogin(scope, '12345', 'fixture-one');
    await saveLogin(otherBroker, '54321', 'fixture-two');
    const staleWrite = prepareSavedLoginWrite(scope, '12345');
    vi.resetModules();
    const secondTab = await import('./savedLogins');
    await secondTab.forgetAllSavedLogins();

    await staleWrite('late-fixture');
    expect(await inspectVault()).toEqual(['1']);
    expect(await loadSavedLogin(scope, '12345')).toBeNull();
    expect(await loadSavedLogin(otherBroker, '54321')).toBeNull();

    await saveLogin(scope, '12345', 'new-consent');
    expect(await loadSavedLogin(scope, '12345')).toEqual({ login: '12345', password: 'new-consent' });
  });

  it('can wipe saved logins when WebCrypto is unavailable', async () => {
    await saveLogin(scope, '12345', 'fixture-one');
    vi.stubGlobal('crypto', undefined);
    await forgetAllSavedLogins();
    expect(await inspectVault()).toEqual(['1']);
  });

  it.each(['account forget', 'vault wipe'] as const)('rejects a prefilled password save prepared after another tab performs %s', async (action) => {
    await saveLogin(scope, '12345', 'fixture-password');
    const formRevision = readSavedLoginRevision();
    const filled = await loadSavedLogin(scope, '12345');
    expect(filled).not.toBeNull();

    vi.resetModules();
    const otherTab = await import('./savedLogins');
    if (action === 'account forget') await otherTab.forgetSavedLogin(scope, '12345');
    else await otherTab.forgetAllSavedLogins();

    await prepareSavedLoginWrite(scope, '12345', false, false, formRevision)(filled!.password);
    expect(await loadSavedLogin(scope, '12345')).toBeNull();
  });

  it('blocks login form restoration while an explicit wipe is pending', async () => {
    await saveLogin(scope, '12345', 'fixture-one');
    const open = vi.spyOn(indexedDB, 'open');
    try {
      const wipe = forgetAllSavedLogins();
      const restoration = loadSavedLogin(scope, '12345');
      expect(open).toHaveBeenCalledOnce();
      await wipe;
      await expect(restoration).resolves.toBeNull();
    } finally {
      open.mockRestore();
    }
  });

  it('keeps concurrent first saves decryptable', async () => {
    await Promise.all([saveLogin(scope, '12345', 'fixture-one'), saveLogin(scope, '54321', 'fixture-two')]);
    expect((await loadSavedLogin(scope, '12345'))?.password).toBe('fixture-one');
    expect((await loadSavedLogin(scope, '54321'))?.password).toBe('fixture-two');
  });

  it('saves a separate endpoint record only after the prepared authenticated write', async () => {
    const movedScope = { brokerId: 'Nexa', serverUrl: 'https://moved.example' };
    await saveLogin(scope, '12345', 'old-fixture');
    expect(await loadSavedLogin(movedScope)).toBeNull();
    expect(await loadSavedLogin(movedScope, '12345')).toBeNull();
    expect((await inspectVault()).filter(record => (record as { kind?: string }).kind === 'login'))
      .toEqual([expect.objectContaining({ scope: savedLoginScopeKey(scope) })]);
    expect(await loadSavedLogin(movedScope)).toBeNull();

    const commitAfterAuthentication = prepareSavedLoginWrite(movedScope, '12345');
    await commitAfterAuthentication('new-fixture');
    const logins = (await inspectVault()).filter(record => (record as { kind?: string }).kind === 'login') as Array<{ scope: string; login: string }>;
    expect(logins.map(record => record.scope)).toEqual(expect.arrayContaining([savedLoginScopeKey(scope), savedLoginScopeKey(movedScope)]));
    expect(logins).toHaveLength(2);
    expect(await loadSavedLogin(movedScope, '12345')).toEqual({ login: '12345', password: 'new-fixture' });
    expect(await loadSavedLogin(scope, '12345')).toEqual({ login: '12345', password: 'old-fixture' });
  });

  it('keeps the existing vault scope when a login goes stale during encryption', async () => {
    const movedScope = { brokerId: scope.brokerId, serverUrl: 'https://moved.example' };
    await saveLogin(scope, '12345', 'previous-fixture');
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    let resume!: () => void;
    const delaying = vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      await new Promise<void>(resolve => { resume = resolve; });
      return encrypt(...args);
    });
    let current = true;
    const writing = prepareSavedLoginWrite(movedScope, '12345')('next-fixture', '12345', () => current);
    await vi.waitFor(() => expect(delaying).toHaveBeenCalledOnce());
    current = false;
    resume();
    await writing;
    delaying.mockRestore();
    expect(await loadSavedLogin(movedScope, '12345')).toBeNull();
    expect(await loadSavedLogin(scope, '12345')).toEqual({ login: '12345', password: 'previous-fixture' });
  });

  it('never returns or decrypts a record of another brokerId, even with the same login and URL', async () => {
    await saveLogin({ brokerId: 'Other', serverUrl: scope.serverUrl }, '12345', 'other-fixture');
    expect(await loadSavedLogin({ brokerId: 'Nexa', serverUrl: 'https://elsewhere.example' }, '12345')).toBeNull();
    expect(await loadSavedLogin({ brokerId: 'Nexa', serverUrl: 'https://elsewhere.example' })).toBeNull();
    expect(await loadSavedLogin({ brokerId: 'Other', serverUrl: 'https://elsewhere.example' }, '12345')).toBeNull();
  });

  it('keeps each endpoint isolated across a module reload', async () => {
    const oldScope = { brokerId: 'Nexa', serverUrl: 'https://old.example' };
    const newScope = { brokerId: 'Nexa', serverUrl: 'https://new.example' };
    await saveLogin(oldScope, '12345', 'legacy-fixture');
    vi.resetModules();
    const reloaded = await import('./savedLogins');
    expect(await reloaded.loadSavedLogin(newScope, '12345')).toBeNull();
    await reloaded.saveLogin(newScope, '12345', 'current-fixture');
    const logins = (await inspectVault()).filter(record => (record as { kind?: string }).kind === 'login') as Array<{ scope: string }>;
    expect(logins).toHaveLength(2);
    expect(await reloaded.loadSavedLogin(oldScope, '12345')).toEqual({ login: '12345', password: 'legacy-fixture' });
    expect(await reloaded.loadSavedLogin(newScope, '12345')).toEqual({ login: '12345', password: 'current-fixture' });
  });

  it('forgets every endpoint record for the account', async () => {
    const movedScope = { brokerId: 'Nexa', serverUrl: 'https://moved.example' };
    await saveLogin(scope, '12345', 'fixture-one');
    await saveLogin(movedScope, '12345', 'fixture-two');
    await forgetSavedLogin(movedScope, '12345');
    expect(await loadSavedLogin(scope, '12345')).toBeNull();
    expect(await loadSavedLogin(movedScope, '12345')).toBeNull();
  });

  it('uses live IndexedDB across runtimes for reads, deletes and migration replay', async () => {
    await saveLogin(scope, '12345', 'first-fixture');
    expect(await loadSavedLogin(scope, '12345')).not.toBeNull();
    vi.resetModules();
    const secondTab = await import('./savedLogins');
    await secondTab.saveLogin({ ...scope, serverUrl: 'https://moved.test' }, '12345', 'second-fixture');
    await forgetSavedLogin(scope, '12345');
    expect(await secondTab.loadSavedLogin(scope, '12345')).toBeNull();
    await secondTab.saveLogin(scope, '12345', 'legacy-fixture', true);
    expect(await loadSavedLogin(scope, '12345')).toBeNull();
    await secondTab.saveLogin(scope, '12345', 'consented-later');
    expect(await loadSavedLogin(scope, '12345')).toEqual({ login: '12345', password: 'consented-later' });
  });

  it('does not save when the account was forgotten while authentication was pending', async () => {
    await saveLogin(scope, '12345', 'previous-fixture');
    const writeAfterAuthentication = prepareSavedLoginWrite(scope, '12345');
    vi.resetModules();
    const secondTab = await import('./savedLogins');
    await secondTab.forgetSavedLogin(scope, '12345');
    await writeAfterAuthentication('late-fixture');
    expect(await secondTab.loadSavedLogin(scope, '12345')).toBeNull();
  });

  it('keeps canonical account saves compatible with username sign-in and rejects an intervening forget', async () => {
    const first = prepareSavedLoginWrite(scope, 'fixture-alias', false, true);
    await first('initial-fixture', '12345');
    expect(await loadSavedLogin(scope, '12345')).toEqual({ login: '12345', password: 'initial-fixture' });
    const late = prepareSavedLoginWrite(scope, 'fixture-alias', false, true);
    await forgetSavedLogin(scope, '12345');
    await late('late-fixture', '12345');
    expect(await loadSavedLogin(scope, '12345')).toBeNull();
  });

  it('rejects an in-flight decrypt and an in-flight save after another runtime forgets', async () => {
    await saveLogin(scope, '12345', 'first-fixture');
    vi.resetModules();
    const secondTab = await import('./savedLogins');
    let finishRead!: () => void;
    let finishSave!: () => void;
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const reading = vi.spyOn(crypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      await new Promise<void>(resolve => { finishRead = resolve; });
      return decrypt(...args);
    });
    const saving = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      await new Promise<void>(resolve => { finishSave = resolve; });
      return encrypt(...args);
    });
    const readInFlight = loadSavedLogin(scope, '12345');
    const saveInFlight = saveLogin(scope, '12345', 'pending-fixture');
    await vi.waitFor(() => { expect(reading).toHaveBeenCalled(); expect(saving).toHaveBeenCalled(); });
    await secondTab.forgetSavedLogin(scope, '12345');
    finishRead();
    finishSave();
    await expect(readInFlight).resolves.toBeNull();
    await saveInFlight;
    expect(await secondTab.loadSavedLogin(scope, '12345')).toBeNull();
    reading.mockRestore();
    saving.mockRestore();
  });

  it('does not offer persistence when encrypted storage is unavailable', async () => {
    vi.stubGlobal('indexedDB', undefined);
    expect(supportsSavedLogins()).toBe(false);
    expect(await loadSavedLogin(scope)).toBeNull();
    await expect(saveLogin(scope, '12345', 'fixture')).rejects.toThrow('unavailable');
    await expect(forgetAllSavedLogins()).rejects.toThrow('unavailable');
  });
});
