import type { createWebCredentialDeployment } from './webCredentialDeployment';

export interface SavedLoginScope {
  brokerId: string;
  serverUrl: string;
  tcpAddr?: string;
  webDeployment?: ReturnType<typeof createWebCredentialDeployment>;
}

interface EncryptedLogin {
  kind: 'login';
  scope: string;
  login: string;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
  lastUsed: number;
}

const DATABASE = 'rtx-saved-logins-v1';
const STORE = 'vault';
const KEY = 'encryption-key';
const VAULT_REVISION = 'vault-revision';
// Account forgets invalidate every open form without changing migration markers for other accounts.
const AUTOFILL_REVISION = 'autofill-revision';
const REVISION_EVENT = 'rtx5_saved_login_revision';
const encoder = new TextEncoder();
let pendingVaultWipe: Promise<void> | undefined;

export const supportsSavedLogins = (): boolean =>
  typeof indexedDB !== 'undefined' && Boolean(globalThis.crypto?.subtle);

export const savedLoginScopeKey = ({ brokerId, serverUrl, tcpAddr, webDeployment }: SavedLoginScope): string => {
  const endpoint = [brokerId.trim(), normalizeSavedLoginServerUrl(serverUrl)];
  if (!tcpAddr && !webDeployment) return JSON.stringify(endpoint);
  const deployment = webDeployment && {
    brokerId: webDeployment.brokerId,
    backendUrl: webDeployment.backendUrl,
    externalApiUrl: webDeployment.externalApiUrl,
    marketApiUrl: webDeployment.marketApiUrl,
    wsOrigin: webDeployment.wsOrigin,
  };
  return JSON.stringify([...endpoint, { tcpAddr, webDeployment: deployment }]);
};

export const normalizeSavedLoginServerUrl = (serverUrl: string): string => {
  const url = new URL(serverUrl);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid saved login server.');
  }
  url.hash = '';
  return url.href.replace(/\/$/, '');
};

const LOGIN_PREFIX = 'login:';
const DIRECT_LOGIN_PREFIX = 'direct-login:';
// The two-part scope was also used by 1.2.20 for routes it could not bind.
const exactRecordKey = (scope: string, login: string): string => {
  const prefix = JSON.parse(scope).length === 2 ? DIRECT_LOGIN_PREFIX : LOGIN_PREFIX;
  return prefix + JSON.stringify([scope, login.trim()]);
};

const brokerIdOf = (scope: SavedLoginScope): string => scope.brokerId.trim();

const loginKeyMetadata = (key: IDBValidKey) => {
  if (typeof key !== 'string') return;
  const direct = key.startsWith(DIRECT_LOGIN_PREFIX);
  const prefix = direct ? DIRECT_LOGIN_PREFIX : LOGIN_PREFIX;
  if (!key.startsWith(prefix)) return;
  try {
    const parts: unknown = JSON.parse(key.slice(prefix.length));
    if (!Array.isArray(parts) || parts.length !== 2) return;
    const [scope, login] = parts;
    if (typeof scope !== 'string' || typeof login !== 'string') return;
    const scopeParts: unknown = JSON.parse(scope);
    if (!Array.isArray(scopeParts) || (direct ? scopeParts.length !== 2 : ![2, 3].includes(scopeParts.length))) return;
    const [brokerId, serverUrl] = scopeParts;
    if (typeof brokerId !== 'string' || typeof serverUrl !== 'string') return;
    return { key, scope, login, brokerId, legacy: !direct && scopeParts.length === 2 };
  } catch {
    // Ignore keys outside the vault's login format.
    return;
  }
};

const accountLoginKeys = (keys: IDBValidKey[], brokerId: string, login: string) =>
  keys.map(loginKeyMetadata).filter(item => item !== undefined)
    .filter(item => item.brokerId === brokerId && item.login === login);

const deleteLegacyLoginKeys = (store: IDBObjectStore, keys: IDBValidKey[], brokerId: string, login: string): void => {
  for (const item of accountLoginKeys(keys, brokerId, login)) {
    if (item.legacy) store.delete(item.key);
  }
};

const readMostRecentLogin = (store: IDBObjectStore, scope: string, done: (record?: EncryptedLogin) => void): void => {
  const keys = store.getAllKeys();
  keys.onsuccess = () => {
    let latest: EncryptedLogin | undefined;
    for (const key of keys.result) {
      const item = loginKeyMetadata(key);
      if (!item || item.legacy || item.scope !== scope) continue;
      const request = store.get(item.key);
      request.onsuccess = () => {
        const record = request.result as EncryptedLogin | undefined;
        if (record?.kind === 'login' && record.scope === scope && record.login === item.login
          && (!latest || record.lastUsed > latest.lastUsed)) latest = record;
        done(latest);
      };
    }
  };
};

// IndexedDB can persist a non-extractable CryptoKey. Passwords never enter
// localStorage, sessionStorage, account metadata, or application logs.
export class SavedLoginOpenError extends Error {}

const transact = async <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Saved password storage is unavailable.'));
  }).catch(() => {
    throw new SavedLoginOpenError('Saved password storage is unavailable.');
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let result: T;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error || new Error('Saved password storage is unavailable.'));
      transaction.onerror = () => reject(transaction.error);
      work(transaction.objectStore(STORE), value => { result = value; });
    });
  } finally {
    db.close();
  }
};

const read = <T>(key: string) => transact<T | undefined>('readonly', (store, done) => {
  const request = store.get(key);
  request.onsuccess = () => done(request.result);
});

export const hasLegacySavedLogin = (brokerId: string, login: string): Promise<boolean> =>
  typeof indexedDB === 'undefined' ? Promise.resolve(false) : transact<boolean>('readonly', (store, done) => {
    const keys = store.getAllKeys();
    keys.onsuccess = () => done(accountLoginKeys(keys.result, brokerId.trim(), login.trim()).some(item => item.legacy));
  });

export const removeLegacySavedLogins = (brokerId: string, login: string, stillCurrent: () => boolean): Promise<void> => {
  const broker = brokerId.trim();
  const account = login.trim();
  if (!broker || !account || !stillCurrent() || typeof indexedDB === 'undefined') return Promise.resolve();
  return transact<void>('readwrite', (store, done) => {
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      if (stillCurrent()) deleteLegacyLoginKeys(store, keys.result, broker, account);
      done();
    };
  });
};

const readRevisions = (store: IDBObjectStore) => {
  const vault = store.get(VAULT_REVISION);
  const autofill = store.get(AUTOFILL_REVISION);
  return { vault, autofill, formRevision: () => JSON.stringify([vault.result, autofill.result]) };
};

export const readSavedLoginRevision = () => transact<string>('readonly', (store, done) => {
  const { autofill, formRevision } = readRevisions(store);
  autofill.onsuccess = () => done(formRevision());
});

// Apply synchronously while this transaction still excludes concurrent vault writes.
export const runAtSavedLoginRevision = (expected: string, apply: () => boolean): Promise<boolean> =>
  transact<boolean>('readonly', (store, done) => {
    const { autofill, formRevision } = readRevisions(store);
    autofill.onsuccess = () => done(!pendingVaultWipe && formRevision() === expected && apply());
  });

export const subscribeToSavedLoginRevision = (invalidate: () => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key === REVISION_EVENT && event.storageArea === window.localStorage) invalidate();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(REVISION_EVENT, invalidate);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(REVISION_EVENT, invalidate);
  };
};

const notifySavedLoginRevision = (revision: string): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(REVISION_EVENT, revision);
  } catch {
    // IndexedDB still fences writes and submissions when Web Storage is unavailable.
  }
  // Storage events only reach the other tabs.
  window.dispatchEvent(new Event(REVISION_EVENT));
};

const getEncryptionKey = async (vaultRevision: string | undefined): Promise<CryptoKey | undefined> => {
  const stored = await read<CryptoKey>(KEY);
  if (stored) return stored;
  const candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return transact<CryptoKey | undefined>('readwrite', (store, done) => {
    const revision = store.get(VAULT_REVISION);
    const request = store.get(KEY);
    request.onsuccess = () => {
      if (revision.result !== vaultRevision) return done(undefined);
      if (!request.result) store.put(candidate, KEY);
      done(request.result || candidate);
    };
  });
};

// The revision survives deletion and blocks saves started before a forget, including in another tab.
const forgetKey = (brokerId: string, login: string) => 'forgot:' + JSON.stringify([brokerId, login]);
const brokerForgetKey = (brokerId: string) => 'broker-forgot:' + JSON.stringify(brokerId);

const encryptLogin = async (key: CryptoKey, scope: string, login: string, password: string): Promise<EncryptedLogin> => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: encoder.encode(exactRecordKey(scope, login)),
  }, key, encoder.encode(password));
  return { kind: 'login', scope, login, iv, ciphertext, lastUsed: Date.now() };
};

export const prepareSavedLoginWrite = (
  scope: SavedLoginScope, login: string, migration = false, resolveCanonicalLogin = false,
  expectedFormRevision?: Promise<string>, replaceLegacy = false,
) => {
  const brokerId = brokerIdOf(scope);
  const trimmedLogin = login.trim();
  const marker = resolveCanonicalLogin ? brokerForgetKey(brokerId) : forgetKey(brokerId, trimmedLogin);
  const revisionAtStart = supportsSavedLogins() && brokerId && trimmedLogin
    ? transact<[string | undefined, string | undefined]>('readonly', (store, done) => {
      const account = store.get(marker);
      const vault = store.get(VAULT_REVISION);
      vault.onsuccess = () => done([account.result, vault.result]);
    }) : null;
  // Authentication may fail before using the write. Handle its promise while retaining the error for callers.
  void revisionAtStart?.catch(() => undefined);
  return async (password: string, canonicalLogin = trimmedLogin, stillCurrent = () => true): Promise<void> => {
    if (!stillCurrent()) return;
    if (!revisionAtStart) throw new Error('Saving passwords is unavailable for this account.');
    if (!canonicalLogin || (!resolveCanonicalLogin && canonicalLogin !== trimmedLogin)) {
      throw new Error('The saved login identity could not be verified.');
    }
    const scopeKey = savedLoginScopeKey(scope);
    const checkSkippedReplacement = async () => {
      if (replaceLegacy && stillCurrent() && await hasLegacySavedLogin(brokerId, canonicalLogin) && stillCurrent()) {
        throw new Error('The old saved password could not be replaced.');
      }
    };
    const [revision, vaultRevision] = await revisionAtStart;
    const formRevisionAtEdit = await expectedFormRevision;
    if (formRevisionAtEdit !== undefined && formRevisionAtEdit !== await readSavedLoginRevision()) return checkSkippedReplacement();
    if ((revision || vaultRevision) && migration) return;
    const key = await getEncryptionKey(vaultRevision);
    if (!key) return checkSkippedReplacement();
    const record = await encryptLogin(key, scopeKey, canonicalLogin, password);
    const written = await transact<boolean>('readwrite', (store, done) => {
      const currentRevision = store.get(marker);
      const currentRevisions = readRevisions(store);
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        if (stillCurrent() && currentRevision.result === revision && currentRevisions.vault.result === vaultRevision
          && (formRevisionAtEdit === undefined || currentRevisions.formRevision() === formRevisionAtEdit)
          && (!migration || accountLoginKeys(keys.result, brokerId, canonicalLogin).length === 0)) {
          // The new value and the legacy deletion commit or roll back together.
          store.put(record, exactRecordKey(scopeKey, canonicalLogin));
          if (replaceLegacy) deleteLegacyLoginKeys(store, keys.result, brokerId, canonicalLogin);
          return done(true);
        }
        done(false);
      };
    });
    if (!written) await checkSkippedReplacement();
  };
};

export const saveLogin = (scope: SavedLoginScope, login: string, password: string, migration = false): Promise<void> =>
  prepareSavedLoginWrite(scope, login, migration)(password);

const sameRecord = (left: EncryptedLogin | undefined, right: EncryptedLogin): boolean =>
  Boolean(left && left.scope === right.scope && left.login === right.login
    && left.iv.length === right.iv.length && left.iv.every((byte, index) => byte === right.iv[index]));

export const loadSavedLogin = async (
  scope: SavedLoginScope,
  login = '',
  isScopeCurrent?: () => boolean,
): Promise<{ login: string; password: string } | null> => {
  if (pendingVaultWipe) {
    await pendingVaultWipe;
    return null;
  }
  if (!supportsSavedLogins() || !brokerIdOf(scope) || !scope.serverUrl) return null;
  const scopeKey = savedLoginScopeKey(scope);
  const trimmedLogin = login.trim();
  const readExactLogin = () => trimmedLogin
    ? read<EncryptedLogin>(exactRecordKey(scopeKey, trimmedLogin))
    : transact<EncryptedLogin | undefined>('readonly', (store, done) => readMostRecentLogin(store, scopeKey, done));
  const record = await readExactLogin();
  if (record?.kind !== 'login' || record.scope !== scopeKey || (trimmedLogin && record.login !== trimmedLogin)) return null;
  const key = await read<CryptoKey>(KEY);
  if (isScopeCurrent?.() === false) return null;
  if (!key) throw new Error('Saved password is unavailable. Please enter it again.');
  const plaintext = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: record.iv, additionalData: encoder.encode(exactRecordKey(record.scope, record.login)),
  }, key, record.ciphertext);
  const password = new TextDecoder().decode(plaintext);
  // Revalidate the live record after decryption. A concurrent forget or save wins.
  const current = sameRecord(await readExactLogin(), record);
  if (pendingVaultWipe) {
    await pendingVaultWipe;
    return null;
  }
  return current && isScopeCurrent?.() !== false ? { login: record.login, password } : null;
};

export const forgetSavedLoginsForBroker = async (brokerId: string, login: string, keepLegacy = false): Promise<void> => {
  const broker = brokerId.trim();
  const account = login.trim();
  if (!broker || !account) throw new Error('The saved login identity could not be verified.');
  if (typeof indexedDB === 'undefined') throw new Error('Saved password storage is unavailable.');
  const formRevision = await transact<string>('readwrite', (store, done) => {
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const item of accountLoginKeys(keys.result, broker, account)) {
        if (!keepLegacy || !item.legacy) store.delete(item.key);
      }
      for (const marker of [forgetKey(broker, account), brokerForgetKey(broker)]) {
        const revision = store.get(marker);
        revision.onsuccess = () => store.put((BigInt(revision.result || '0') + 1n).toString(), marker);
      }
      const { vault, autofill } = readRevisions(store);
      autofill.onsuccess = () => {
        const next = (BigInt(autofill.result || '0') + 1n).toString();
        store.put(next, AUTOFILL_REVISION);
        done(JSON.stringify([vault.result, next]));
      };
    };
  });
  notifySavedLoginRevision(formRevision);
};

export const forgetSavedLogin = (scope: SavedLoginScope, login: string, keepLegacy = false): Promise<void> =>
  login.trim() ? forgetSavedLoginsForBroker(scope.brokerId, login, keepLegacy) : Promise.resolve();

export const forgetAllSavedLogins = (): Promise<void> => {
  if (pendingVaultWipe) return pendingVaultWipe;
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('Saved password storage is unavailable.'));
  pendingVaultWipe = transact<string>('readwrite', (store, done) => {
    const revision = store.get(VAULT_REVISION);
    revision.onsuccess = () => {
      store.clear();
      const next = (BigInt(revision.result || '0') + 1n).toString();
      store.put(next, VAULT_REVISION);
      done(JSON.stringify([next, undefined]));
    };
  }).then(notifySavedLoginRevision).finally(() => { pendingVaultWipe = undefined; });
  return pendingVaultWipe;
};
