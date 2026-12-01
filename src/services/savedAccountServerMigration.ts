import { useEffect } from 'react';
import { getRuntimeBrokerConfiguration } from '../config/backendTarget.js';
import { useAppStore, type SavedAccount } from '../store/useAppStore';
import { getCommittedBrokerAccountSessionScope, onCommittedBrokerAccountSessionScopeChange } from './brokerSession';
import { isNeutralPlatformLabel } from './brokerNames';
import { isKnownBrokerRoutingHandle, normalizeBrokerRoutingHandle } from './brokerRoutingHandles';
import {
  getOwnerScopedLookupHandles,
  getOwnerStampIdentities,
  getVerifiedSavedAccountOwner,
  normalizeSavedAccountServer,
  type SavedAccountOwner,
} from './savedAccountScope';
import {
  getBuildFallbackServer,
  getCurrentBrokerId,
  getKnownBrokerServerName,
  subscribeKnownBrokerServerName,
  useKnownBrokerServerName,
} from './brokerServerIdentity';

/**
 * Saved accounts written under the build fallback server key.
 *
 * A login made while only the build fallback DEFAULT_MT5_SERVER was known
 * saved its account under that label, so the Navigator showed a second group
 * for the same broker. Once the broker config is available, those accounts
 * move to the broker's real key: the key its other saved accounts already
 * use, otherwise the broker-published server name.
 *
 * Guarantees: only fallback-key rows of the current broker change; no saved
 * login is ever dropped; a same-login row is merged only into a row with a
 * compatible broker id and endpoint, keeping its name, favourite, account
 * type and endpoint; running again changes nothing. Passwords are not part of
 * a saved account (they live in a separate encrypted vault keyed by broker id
 * and endpoint) and are never read here.
 */
export interface SavedAccountServerMigrationContext {
  fallbackServer: string;
  brokerId: string;
  serverName: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const sameLabel = (a: unknown, b: unknown): boolean => {
  const x = text(a).toLowerCase();
  return Boolean(x) && x === text(b).toLowerCase();
};
const compatible = (a?: string, b?: string): boolean => !a || !b || a === b;

const MAX_BACKFILLED_HANDLES = 16;

/**
 * One-time, durable backfill of legacy saved-account rows (no brokerId and no serverUrl).
 *
 * A row the current verified owner owns today (its server is one of the owner's identities)
 * gets that owner recorded on the row (legacyOwner) and the routing handles it was owned
 * through appended to captionRoutingIds. Afterwards ownership and caption screening come from
 * the row itself, so they survive a deployment that stops publishing the legacy handles.
 *
 * Guarantees: pure; returns the same array when nothing changes (idempotent, replay-safe);
 * never drops, reorders or merges rows; never changes login, server, brokerId, serverUrl or
 * any other field of a row (routing fields are only read); a row that already has an owner
 * record, a brokerId or a serverUrl is skipped; a row owned by another broker or endpoint is
 * skipped; a server that is a public name (not a routing handle) is owned but never added to
 * the screening list, so its caption does not change. Passwords are not read.
 */
export const backfillLegacySavedAccountOwners = (
  accounts: readonly SavedAccount[],
  owner: SavedAccountOwner,
  ownedIdentities: ReadonlySet<string>,
  ownerHandles: readonly string[],
  isRoutingHandle: (normalized: string) => boolean,
): SavedAccount[] => {
  const source = accounts as SavedAccount[];
  if (!owner.brokerId || !owner.serverUrl) return source;
  let changed = false;
  const next = accounts.map((account): SavedAccount => {
    if (account.brokerId || account.serverUrl || account.legacyOwner) return account;
    const key = normalizeSavedAccountServer(account.server);
    // A neutral platform label can be owned today but never becomes a durable stamp key.
    if (!key || isNeutralPlatformLabel(key) || !ownedIdentities.has(key)) return account;
    // Handles already on the row are kept as they are; new ones are appended after them.
    const recorded: string[] = [...(account.captionRoutingIds ?? [])];
    const seen = new Set<string>([normalizeBrokerRoutingHandle(owner.brokerId), 'broker',
      ...recorded.map(normalizeBrokerRoutingHandle)]);
    const record = (value: unknown) => {
      const handle = typeof value === 'string' ? value.trim() : '';
      const normalized = normalizeBrokerRoutingHandle(handle);
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      recorded.push(handle);
    };
    // The row's own server is recorded only when it is a routing handle, never a public name.
    if (isRoutingHandle(normalizeBrokerRoutingHandle(account.server))) record(account.server);
    ownerHandles.forEach(record);
    changed = true;
    return {
      ...account,
      legacyOwner: { brokerId: owner.brokerId, serverUrl: owner.serverUrl },
      ...(recorded.length ? { captionRoutingIds: recorded.slice(0, Math.max(MAX_BACKFILLED_HANDLES, account.captionRoutingIds?.length ?? 0)) } : {}),
    };
  });
  return changed ? next : source;
};

/** Context for the current broker, or null while the broker config is unavailable. */
export const getSavedAccountServerMigrationContext = (): SavedAccountServerMigrationContext | null => {
  const fallbackServer = getBuildFallbackServer();
  const serverName = getKnownBrokerServerName();
  // A broker whose published name equals the fallback has nothing to migrate.
  if (!fallbackServer || !serverName || sameLabel(serverName, fallbackServer)) return null;
  return { fallbackServer, brokerId: getCurrentBrokerId(), serverName };
};

const isFallbackRow = (account: SavedAccount, ctx: SavedAccountServerMigrationContext): boolean => (
  sameLabel(account.server, ctx.fallbackServer)
  && (!account.brokerId || !ctx.brokerId || account.brokerId === ctx.brokerId)
);

/** The key the broker's other saved accounts use most, else the published server name. */
const resolveTargetKey = (accounts: readonly SavedAccount[], ctx: SavedAccountServerMigrationContext): string => {
  const usage = new Map<string, { count: number; lastUsed: number; order: number }>();
  accounts.forEach((account, order) => {
    if (sameLabel(account.server, ctx.fallbackServer)) return;
    const sameBroker = account.brokerId
      ? Boolean(ctx.brokerId) && account.brokerId === ctx.brokerId
      : sameLabel(account.server, ctx.brokerId) || sameLabel(account.server, ctx.serverName);
    if (!sameBroker) return;
    const entry = usage.get(account.server) ?? { count: 0, lastUsed: 0, order };
    entry.count += 1;
    entry.lastUsed = Math.max(entry.lastUsed, account.lastUsed ?? 0);
    usage.set(account.server, entry);
  });
  const [best] = [...usage.entries()].sort(([, a], [, b]) => (
    b.count - a.count || b.lastUsed - a.lastUsed || a.order - b.order
  ));
  return best?.[0] ?? ctx.serverName;
};

const mergeRows = (rows: readonly SavedAccount[]): SavedAccount => {
  // The most recently used row wins; empty fields are filled from the others.
  const [primary, ...others] = [...rows].sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
  const pick = <K extends keyof SavedAccount>(key: K): SavedAccount[K] | undefined => (
    [primary, ...others].map(row => row[key]).find(value => value !== undefined && value !== '')
  );
  const merged: SavedAccount = { ...primary };
  const name = pick('name');
  if (name !== undefined) merged.name = name;
  const brokerId = pick('brokerId');
  if (brokerId !== undefined) merged.brokerId = brokerId;
  const serverUrl = pick('serverUrl');
  if (serverUrl !== undefined) merged.serverUrl = serverUrl;
  const accountType = pick('accountType');
  if (accountType !== undefined) {
    merged.accountType = accountType;
    merged.isLive = accountType === 'real';
  } else {
    const isLive = pick('isLive');
    if (isLive !== undefined) merged.isLive = isLive;
  }
  if (rows.some(row => row.isFavorite === true)) merged.isFavorite = true;
  else if (rows.some(row => row.isFavorite === false)) merged.isFavorite = false;
  const lastUsed = Math.max(...rows.map(row => row.lastUsed ?? Number.NEGATIVE_INFINITY));
  if (Number.isFinite(lastUsed)) merged.lastUsed = lastUsed;
  return merged;
};

/**
 * Pure migration. Returns the same array when nothing changes (idempotent).
 */
export const migrateFallbackServerAccounts = (
  accounts: readonly SavedAccount[],
  ctx: SavedAccountServerMigrationContext,
): SavedAccount[] => {
  const source = accounts as SavedAccount[];
  if (!text(ctx.fallbackServer) || !text(ctx.serverName) || sameLabel(ctx.serverName, ctx.fallbackServer)) return source;
  if (!accounts.some(account => isFallbackRow(account, ctx))) return source;
  const target = resolveTargetKey(accounts, ctx);

  // Output slots in original order; a migrated row either joins a compatible
  // same-login slot under the target key or keeps its own slot.
  const slots: SavedAccount[][] = [];
  const migratedSlots = new Set<number>();
  accounts.forEach((account) => {
    if (!isFallbackRow(account, ctx)) {
      slots.push([account]);
      return;
    }
    const moved: SavedAccount = { ...account, server: target };
    const joinIndex = slots.findIndex(rows => {
      const head = rows[0];
      return head.login === moved.login
        && head.server === target
        && rows.every(row => compatible(row.brokerId, moved.brokerId) && compatible(row.serverUrl, moved.serverUrl));
    });
    if (joinIndex >= 0) {
      slots[joinIndex].push(moved);
      migratedSlots.add(joinIndex);
    } else {
      slots.push([moved]);
      migratedSlots.add(slots.length - 1);
    }
  });
  return slots.map((rows, index) => (migratedSlots.has(index) && rows.length > 1 ? mergeRows(rows) : rows[0]));
};

const needsOwnerBackfill = (account: SavedAccount): boolean => (
  !account.brokerId && !account.serverUrl && !account.legacyOwner
);

/**
 * Durable, versioned record that the backfill has run for an owner, so a later release can
 * verify readiness before it drops a legacy handle. Content is deterministic (no timestamp):
 * the verified owners the backfill has evaluated and how many legacy rows were still not
 * ownable at the last evaluation. Written only when it changes.
 */
export const SAVED_ACCOUNT_BACKFILL_MARKER_KEY = 'rtx5_saved_account_backfill_v1';
export interface SavedAccountBackfillMarker { version: 1; owners: string[]; pending: number }

export const readSavedAccountBackfillMarker = (): SavedAccountBackfillMarker | null => {
  try {
    const parsed = JSON.parse(localStorage.getItem(SAVED_ACCOUNT_BACKFILL_MARKER_KEY) || 'null') as Partial<SavedAccountBackfillMarker> | null;
    return parsed && parsed.version === 1 && Array.isArray(parsed.owners) && typeof parsed.pending === 'number'
      ? { version: 1, owners: parsed.owners.filter((owner): owner is string => typeof owner === 'string'), pending: parsed.pending }
      : null;
  } catch {
    return null;
  }
};

const recordBackfillMarker = (owner: SavedAccountOwner, accounts: readonly SavedAccount[]): void => {
  try {
    const previous = readSavedAccountBackfillMarker();
    const key = JSON.stringify([owner.brokerId, owner.serverUrl]);
    const owners = [...new Set([...(previous?.owners ?? []), key])].sort();
    const next = JSON.stringify({ version: 1, owners, pending: accounts.filter(needsOwnerBackfill).length });
    if (localStorage.getItem(SAVED_ACCOUNT_BACKFILL_MARKER_KEY) !== next) localStorage.setItem(SAVED_ACCOUNT_BACKFILL_MARKER_KEY, next);
  } catch {
    // Readiness metadata only: a storage failure must not interrupt the terminal.
  }
};

/** Backfill against the current verified owner. Returns the same array when nothing applies. */
const backfillCurrentOwner = (accounts: SavedAccount[]): { rows: SavedAccount[]; owner: SavedAccountOwner | null } => {
  const config = getRuntimeBrokerConfiguration();
  const scope = getCommittedBrokerAccountSessionScope();
  const owner = getVerifiedSavedAccountOwner(scope, config);
  if (!owner) return { rows: accounts, owner: null };
  // Cheap exit first: nothing to do once every row has an owner or an owner record.
  if (!accounts.some(needsOwnerBackfill)) return { rows: accounts, owner };
  // Owner-scoped sources only: never the storage-derived identities the Navigator uses.
  const identities = getOwnerStampIdentities(owner, config);
  const ownerHandles = getOwnerScopedLookupHandles(owner, config);
  const screened = new Set<string>([...ownerHandles, ...(config.lookupOnlyHandles ?? [])].map(normalizeBrokerRoutingHandle));
  const isRoutingHandle = (normalized: string): boolean => Boolean(normalized)
    && (screened.has(normalized) || isKnownBrokerRoutingHandle(normalized, [], owner.brokerId, owner.serverUrl));
  return { rows: backfillLegacySavedAccountOwners(accounts, owner, identities, ownerHandles, isRoutingHandle), owner };
};

/**
 * Apply the migration to the saved-account store. Returns true when it changed.
 * The legacy-owner backfill is part of it unless `backfill` is false (the Navigator hook
 * keeps its original fallback-label scope; the app-wide installation does the backfill).
 */
export const applySavedAccountServerMigration = ({ backfill = true }: { backfill?: boolean } = {}): boolean => {
  const ctx = getSavedAccountServerMigrationContext();
  if (!ctx && !backfill) return false;
  const current = useAppStore.getState().savedAccounts;
  // One state write for both steps: the persisted record is replaced whole or not at all.
  const first = backfill ? backfillCurrentOwner(current) : { rows: current, owner: null };
  // Migrating a fallback label can turn a row into an owned one, so backfill runs again on
  // the result: one call reaches the fixed point and the next call changes nothing.
  const migrated = ctx ? migrateFallbackServerAccounts(first.rows, ctx) : first.rows;
  const second = backfill && ctx ? backfillCurrentOwner(migrated) : { rows: migrated, owner: first.owner };
  const next = second.rows;
  const changed = next !== current;
  if (changed) useAppStore.setState({ savedAccounts: next });
  // Marker after the rows are published: a crash in between only repeats the same pure run.
  if (backfill && second.owner) recordBackfillMarker(second.owner, next);
  return changed;
};

/**
 * Keep saved accounts on the broker's real key: runs when the broker config
 * becomes available and after every saved-account change (a login made while
 * only the fallback was known is merged right away). Idempotent.
 */
export const useSavedAccountServerMigration = (): void => {
  const serverName = useKnownBrokerServerName();
  const savedAccounts = useAppStore(state => state.savedAccounts);
  useEffect(() => {
    applySavedAccountServerMigration({ backfill: false });
  }, [serverName, savedAccounts]);
};

/**
 * App-wide installation without React re-renders: migrates now, when the
 * broker config becomes available, and after every saved-account change.
 * Returns the unsubscribe function.
 */
export const installSavedAccountServerMigration = (): (() => void) => {
  applySavedAccountServerMigration();
  const stopIdentity = subscribeKnownBrokerServerName(() => { applySavedAccountServerMigration(); });
  const stopStore = useAppStore.subscribe((state, previous) => {
    if (state.savedAccounts !== previous.savedAccounts) applySavedAccountServerMigration();
  });
  // A committed login is what verifies the owner of legacy rows.
  const stopScope = onCommittedBrokerAccountSessionScopeChange(() => { applySavedAccountServerMigration(); });
  return () => {
    stopIdentity();
    stopStore();
    stopScope();
  };
};
