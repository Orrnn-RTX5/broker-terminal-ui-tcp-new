import { normalizeSavedLoginServerUrl } from './savedLogins';

export interface CachedAccountSession {
  login: string;
  brokerId: string;
  serverUrl: string;
  expiresAt?: number;
  updatedAt: number;
}

// Passwords never enter this cache, localStorage or sessionStorage. They are kept only in the
// encrypted vault (savedLogins: AES-GCM, non-extractable key). Older releases stored an
// XOR-obfuscated copy (password / authSecret) in rtx_account_sessions_v2. Cleanup
// discards it because v2 cannot establish password ownership.
interface StoredAccountSessionRecord extends Partial<CachedAccountSession> {
  password?: unknown;
  authSecret?: unknown;
}

const LEGACY_SESSION_STORAGE_KEY = 'rtx_account_sessions_v1';
const XOR_STORAGE_KEY = 'rtx_account_sessions_v2';
const REENTRY_NOTICE_PREFIX = 'rtx_legacy_password_reentry_v1:';
const SESSION_STORAGE_KEY = 'rtx_account_sessions_v3';

type StorageAreaName = 'localStorage' | 'sessionStorage';

const memorySessions = new Map<string, CachedAccountSession>();
let hasStorageWritten = false;

const normalizeKeyPart = (value: string | undefined | null): string =>
  String(value || '').trim();

const getStorageArea = (name: StorageAreaName): Storage | null => {
  try {
    if (typeof window === 'undefined') return null;
    return name === 'localStorage' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
};

const normalizeSessionServerUrl = (value: string): string => {
  try {
    const normalized = normalizeSavedLoginServerUrl(value);
    return new URL(normalized).search ? '' : normalized;
  } catch {
    return '';
  }
};

const buildExactKey = (brokerId: string, serverUrl: string, login: string): string =>
  JSON.stringify([brokerId, normalizeSessionServerUrl(serverUrl), login]);

const ownsSession = (record: CachedAccountSession, brokerId: string, serverUrl: string, login: string): boolean =>
  record.brokerId === brokerId && record.login === login
  && normalizeSessionServerUrl(record.serverUrl || '') === normalizeSessionServerUrl(serverUrl);

const syncMemoryWithStorage = (): void => {
  if (!hasStorageWritten || typeof window === 'undefined') return;
  try {
    const hasSession = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(SESSION_STORAGE_KEY) !== null;
    const hasLocal = typeof localStorage !== 'undefined' && localStorage.getItem(SESSION_STORAGE_KEY) !== null;
    if (!hasSession && !hasLocal) {
      memorySessions.clear();
      hasStorageWritten = false;
    }
  } catch {
    // Ignore storage access errors
  }
};

const toSessionRecord = (raw: Partial<CachedAccountSession> | undefined): CachedAccountSession | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const { login, brokerId, expiresAt, updatedAt } = raw;
  const serverUrl = typeof raw.serverUrl === 'string' ? normalizeSessionServerUrl(raw.serverUrl) : '';
  if (typeof login !== 'string' || !login || typeof brokerId !== 'string' || !brokerId || !serverUrl) return undefined;
  return { login, brokerId, serverUrl,
    expiresAt: typeof expiresAt === 'number' && Number.isFinite(expiresAt) ? expiresAt : undefined,
    updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0 };
};

/** Rewrite earlier v3 rows in place using only the allowed reference fields. */
const readStorageArea = (name: StorageAreaName): Record<string, CachedAccountSession> => {
  const storage = getStorageArea(name);
  const records: Record<string, CachedAccountSession> = {};
  if (!storage) return records;
  try {
    storage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (raw === null) return records;

    try {
      const parsed = JSON.parse(raw) as Record<string, Partial<CachedAccountSession>> | null;
      for (const [key, value] of Object.entries(parsed ?? {})) {
        const record = toSessionRecord(value);
        if (record && key === buildExactKey(record.brokerId, record.serverUrl, record.login)) records[key] = record;
      }
    } finally {
      const sanitized = JSON.stringify(records);
      if (sanitized !== raw) {
        try {
          storage.setItem(SESSION_STORAGE_KEY, sanitized);
        } catch {
          storage.removeItem(SESSION_STORAGE_KEY);
        }
      }
    }
  } catch {
    // Malformed data or unavailable storage.
  }
  return records;
};

const readPersistedSessions = (): Record<string, CachedAccountSession> => {
  const merged: Record<string, CachedAccountSession> = {};
  for (const area of storageAreas) {
    for (const [key, record] of Object.entries(readStorageArea(area))) {
      if (!merged[key] || record.updatedAt >= merged[key].updatedAt) merged[key] = record;
    }
  }
  return merged;
};

const writePersistedSessions = (records: Record<string, CachedAccountSession>): void => {
  if (typeof window === 'undefined') return;
  const sanitized: Record<string, CachedAccountSession> = {};
  for (const [key, value] of Object.entries(records)) {
    const record = toSessionRecord(value);
    if (record) sanitized[key] = record;
  }
  const serialized = JSON.stringify(sanitized);
  for (const name of ['sessionStorage', 'localStorage'] as const) {
    const storage = getStorageArea(name);
    if (!storage) continue;
    try {
      storage.setItem(SESSION_STORAGE_KEY, serialized);
      hasStorageWritten = true;
    } catch {
      // Ignore storage quota or security errors
    }
  }
};

type MigrationResult = { migrated: number; failed: number };
const storageAreas = ['localStorage', 'sessionStorage'] as const;
let migration: Promise<MigrationResult> | undefined;

const reentryNoticeKey = (brokerId: string, login: string): string =>
  REENTRY_NOTICE_PREFIX + JSON.stringify([brokerId, login]);

export const consumeLegacyPasswordReentryNotice = (
  brokerId: string, login: string, hasSavedPassword: boolean, hasLegacyVaultRecord = false,
): boolean => {
  const key = reentryNoticeKey(brokerId, login);
  let showNotice = false;
  let alreadyNotified = false;
  for (const area of storageAreas) {
    const storage = getStorageArea(area);
    try {
      const state = storage?.getItem(key);
      if (state === 'notified') alreadyNotified = true;
      if (!storage || state !== 'pending') continue;
      if (hasSavedPassword) storage.removeItem(key);
      else {
        storage.setItem(key, 'notified');
        showNotice = true;
      }
    } catch {
      // Another storage area may be available.
    }
  }
  if (!hasSavedPassword && hasLegacyVaultRecord && !alreadyNotified && !showNotice) {
    try {
      (getStorageArea('localStorage') ?? getStorageArea('sessionStorage'))?.setItem(key, 'notified');
    } catch {
      // The current form can still show the notice.
    }
    showNotice = true;
  }
  return showNotice;
};

export const migrateLegacyAccountSessionPasswords = (): Promise<MigrationResult> => {
  if (!migration) {
    migration = Promise.resolve().then(() => {
      // V2 could copy a password between brokers sharing a server/login. Even an
      // exact surviving row cannot establish its origin. Record only the account
      // identity for the notice, then discard v2 without decoding any password.
      let failed = 0;
      for (const area of storageAreas) {
        const storage = getStorageArea(area);
        try {
          const serialized = storage?.getItem(XOR_STORAGE_KEY);
          if (serialized) {
            const records = JSON.parse(serialized) as Record<string, StoredAccountSessionRecord>;
            for (const record of Object.values(records ?? {})) {
              if (!record || typeof record.brokerId !== 'string' || !record.brokerId.trim()
                || typeof record.login !== 'string' || !/^\d+$/.test(record.login)
                || ![record.authSecret, record.password].some(value => typeof value === 'string' && value.length > 0)) continue;
              const key = reentryNoticeKey(record.brokerId.trim(), record.login);
              const notices = getStorageArea('localStorage') ?? storage;
              if (!notices?.getItem(key)) notices?.setItem(key, 'pending');
            }
          }
        } catch {
          // Invalid legacy data or unavailable notice storage must not prevent cleanup.
        }
        try {
          storage?.removeItem(XOR_STORAGE_KEY);
        } catch {
          failed += 1;
        }
      }
      if (failed) console.warn('[accountSession] Legacy password cleanup failed.');
      return { migrated: 0, failed };
    }).finally(() => { migration = undefined; });
  }
  return migration;
};

const startLegacyMigration = () => {
  void migrateLegacyAccountSessionPasswords().catch(() => console.warn('[accountSession] Legacy password cleanup failed.'));
};

if (typeof window !== 'undefined') {
  readPersistedSessions();
  startLegacyMigration();
}

export const rememberAccountSession = (input: {
  brokerId?: string | null;
  serverUrl?: string | null;
  login?: string | number | null;
  expiresAt?: number | null;
}): void => {
  syncMemoryWithStorage();
  const login = normalizeKeyPart(input.login != null ? String(input.login) : '');
  const brokerId = normalizeKeyPart(input.brokerId);
  const serverUrl = normalizeSessionServerUrl(normalizeKeyPart(input.serverUrl));
  if (!login || !brokerId || !serverUrl) return;

  const exactKey = buildExactKey(brokerId, serverUrl, login);
  const entry = { login, brokerId, serverUrl, expiresAt: input.expiresAt ?? undefined, updatedAt: Date.now() };

  memorySessions.set(exactKey, entry);
  const persisted = readPersistedSessions();
  persisted[exactKey] = entry;
  writePersistedSessions(persisted);
};

interface AccountSessionQuery {
  brokerId?: string | null;
  serverUrl?: string | null;
  login: string | number;
}

export const getCachedAccountSession = (query: AccountSessionQuery): CachedAccountSession | null => {
  syncMemoryWithStorage();
  const login = normalizeKeyPart(String(query.login));
  const brokerId = normalizeKeyPart(query.brokerId);
  const serverUrl = normalizeSessionServerUrl(normalizeKeyPart(query.serverUrl));
  if (!login || !brokerId || !serverUrl) return null;

  const exactKey = buildExactKey(brokerId, serverUrl, login);
  const persisted = readPersistedSessions();
  const session = memorySessions.get(exactKey) || persisted[exactKey];
  if (!session || !ownsSession(session, brokerId, serverUrl, login)) return null;
  return session;
};

export const forgetAccountSession = (query: AccountSessionQuery): void => {
  const login = normalizeKeyPart(String(query.login));
  const brokerId = normalizeKeyPart(query.brokerId);
  const serverUrl = normalizeSessionServerUrl(normalizeKeyPart(query.serverUrl));
  if (!login || !brokerId) return;
  const matches = (record: CachedAccountSession) =>
    record.login === login && record.brokerId === brokerId && (!serverUrl || ownsSession(record, brokerId, serverUrl, login));

  for (const [key, record] of memorySessions) {
    if (matches(record)) memorySessions.delete(key);
  }
  const persisted = readPersistedSessions();
  for (const [key, record] of Object.entries(persisted)) {
    if (matches(record)) delete persisted[key];
  }
  writePersistedSessions(persisted);
};


export const clearCachedAccountSessions = (): void => {
  memorySessions.clear();
  hasStorageWritten = false;
  for (const area of storageAreas) {
    const storage = getStorageArea(area);
    if (!storage) continue;
    try {
      storage.removeItem(SESSION_STORAGE_KEY);
      storage.removeItem(LEGACY_SESSION_STORAGE_KEY);
    } catch {
      // Storage can be unavailable in restricted browser contexts.
    }
  }
  startLegacyMigration();
};
