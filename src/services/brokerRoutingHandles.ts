export const BROKER_ROUTING_HANDLES_STORAGE_KEY = 'rtx5_broker_routing_handles_v1';
const BROKER_ROUTING_PROVENANCE_STORAGE_KEY = 'rtx5_broker_routing_provenance_v1';
const BROKER_ROUTING_HANDLES_EVENT = 'rtx:broker-routing-handles';

export const normalizeBrokerRoutingHandle = (value: unknown): string =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
    ? String(value).trim().replace(/\/+$/, '').toLowerCase() : '';

function normalizeRoutingEndpoint(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value.trim());
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;
    }
  } catch { /* Host rows may carry a bare TCP endpoint. */ }
  return /^(?:\[[\da-f:]+\]|[\w.-]+):\d+$/i.test(value.trim()) ? value.trim().toLowerCase() : '';
}

const ownerKey = (brokerId: string, endpoint: string): string => JSON.stringify([brokerId, endpoint]);

const handles = new Set<string>();
const rowHandleOwners = new Map<string, Set<string>>();
const unscopedHandles = new Set<string>();
const listeners = new Set<() => void>();
let initialized = false;
let revision = 0;

interface RoutingHandleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface RoutingHandleEvent {
  key?: string | null;
  newValue?: string | null;
  detail?: unknown;
}

interface RoutingHandleWindow {
  __RTX5_TCP_STATUS__?: unknown;
  localStorage: RoutingHandleStorage;
  addEventListener?(name: string, listener: (event: RoutingHandleEvent) => void): void;
  dispatchEvent?(event: Event): boolean;
}

// The name classifier is also imported by build tooling without DOM types.
const getBrowserWindow = (): RoutingHandleWindow | undefined =>
  (globalThis as { window?: RoutingHandleWindow }).window;

function addHandles(values: readonly unknown[], unscoped = false): boolean {
  const previousCount = handles.size;
  const previousUnscopedCount = unscopedHandles.size;
  for (const value of values) {
    if (Array.isArray(value)) {
      for (const handle of value) addHandle(handle, unscoped);
    } else {
      addHandle(value, unscoped);
    }
  }
  return handles.size !== previousCount || unscopedHandles.size !== previousUnscopedCount;
}

function addHandle(value: unknown, unscoped: boolean): void {
  const handle = normalizeBrokerRoutingHandle(value);
  if (handle) {
    handles.add(handle);
    if (unscoped) unscopedHandles.add(handle);
  }
}

function parseStoredArray(value: string | null): unknown[] {
  try {
    const parsed: unknown = JSON.parse(value || 'null');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function addOwner(handle: string, owner: string): boolean {
  const owners = rowHandleOwners.get(handle) ?? new Set<string>();
  if (owners.has(owner)) return false;
  owners.add(owner);
  rowHandleOwners.set(handle, owners);
  return true;
}

function mergeStoredHandles(storage: RoutingHandleStorage, requireMatchingProvenance = false): boolean {
  const snapshot = storage.getItem(BROKER_ROUTING_HANDLES_STORAGE_KEY);
  const known = parseStoredArray(snapshot).map(normalizeBrokerRoutingHandle).filter(Boolean);
  const knownSet = new Set(known);
  let evidenced = new Set<string>();
  let evidence: Record<string, unknown> = {};
  let globalHandles: ReadonlySet<string> | undefined;
  let matched = false;
  try {
    const parsed = JSON.parse(storage.getItem(BROKER_ROUTING_PROVENANCE_STORAGE_KEY) || 'null');
    if (typeof parsed?.snapshot === 'string' && parsed.owners && typeof parsed.owners === 'object') {
      const prior = new Set(parseStoredArray(parsed.snapshot).map(normalizeBrokerRoutingHandle).filter(Boolean));
      matched = prior.size > 0 && ([...prior].every(handle => knownSet.has(handle))
        || known.every(handle => prior.has(handle)));
      if (matched) {
        evidenced = prior;
        evidence = parsed.owners;
        if (Array.isArray(parsed.globalHandles)) globalHandles = new Set(parsed.globalHandles);
      }
    }
  } catch { /* A legacy journal has no owner evidence. */ }
  if (requireMatchingProvenance && !matched) return false;
  let changed = false;
  for (const handle of known) {
    const claims = evidenced.has(handle) && Object.hasOwn(evidence, handle) ? evidence[handle] : undefined;
    const owners = Array.isArray(claims) ? claims.filter((owner): owner is string => typeof owner === 'string' && Boolean(owner.trim())) : [];
    // Old tabs and releases wrote flat snapshots. Retain any scope already
    // learned from a verified row or a saved bookmark when replaying them.
    const unscoped = globalHandles?.has(handle) || (!owners.length && !rowHandleOwners.has(handle));
    changed = addHandles([handle], Boolean(unscoped)) || changed;
    for (const owner of owners) changed = addOwner(handle, owner) || changed;
  }
  return changed;
}

function persistHandles(storage: RoutingHandleStorage): void {
  mergeStoredHandles(storage);
  const serialized = JSON.stringify([...handles].sort());
  if (!handles.size) return;
  const owners = Object.fromEntries([...rowHandleOwners]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([handle, values]) => [handle, [...values].sort()]));
  const provenance = JSON.stringify({ snapshot: serialized, owners, globalHandles: [...unscopedHandles].sort() });
  if (storage.getItem(BROKER_ROUTING_PROVENANCE_STORAGE_KEY) !== provenance) {
    storage.setItem(BROKER_ROUTING_PROVENANCE_STORAGE_KEY, provenance);
  }
  if (storage.getItem(BROKER_ROUTING_HANDLES_STORAGE_KEY) !== serialized) {
    storage.setItem(BROKER_ROUTING_HANDLES_STORAGE_KEY, serialized);
  }
}

function publishHandles(browser: RoutingHandleWindow): void {
  browser.dispatchEvent?.(new CustomEvent(BROKER_ROUTING_HANDLES_EVENT, { detail: [...handles] }));
}

function notifyListeners(): void {
  revision += 1;
  listeners.forEach(listener => listener());
}

function mergeAndPublish(browser: RoutingHandleWindow, values: readonly unknown[], echo: boolean, unscoped: boolean, ownershipChanged = false): void {
  if (!addHandles(values, unscoped) && !ownershipChanged) return;
  try { persistHandles(browser.localStorage); } catch { /* Keep in-memory exclusions. */ }
  notifyListeners();
  if (echo) publishHandles(browser);
}

function initializeHandles(browser = getBrowserWindow()): void {
  if (initialized || !browser) return;
  initialized = true;
  browser.addEventListener?.('storage', event => {
    if (event.key === BROKER_ROUTING_HANDLES_STORAGE_KEY || event.key === BROKER_ROUTING_PROVENANCE_STORAGE_KEY) {
      try {
        if (mergeStoredHandles(browser.localStorage, event.key === BROKER_ROUTING_PROVENANCE_STORAGE_KEY)) notifyListeners();
      } catch { /* Keep in-memory exclusions. */ }
    }
  });
  browser.addEventListener?.(BROKER_ROUTING_HANDLES_EVENT, event => {
    if (!Array.isArray(event.detail)) return;
    try {
      if (mergeStoredHandles(browser.localStorage)) notifyListeners();
    } catch { /* The broadcast can outlive storage access. */ }
    mergeAndPublish(browser, event.detail.filter(value => !handles.has(normalizeBrokerRoutingHandle(value))), false, true);
  });
  browser.addEventListener?.('rtx5-tcp-status', event => {
    rememberCurrentBrokerRoutingMetadata(event.detail);
  });
  const startup = browser.__RTX5_TCP_STATUS__;
  if (startup && typeof startup === 'object') {
    const { scoped, unscoped } = routingMetadata([startup]);
    addHandles(scoped);
    addHandles([...unscoped, ...currentRoutingIds(startup)], true);
  }
  try {
    const storage = browser.localStorage;
    addHandles(['broker_id', 'rtx_broker_id', 'feed_broker_id', 'rtx_broker_caption_feed_id'].map(key => storage.getItem(key)), true);
    const { scoped, unscoped } = routingMetadata(parseStoredArray(storage.getItem('rtx_saved_accounts_v1')));
    addHandles(scoped);
    addHandles(unscoped, true);
    persistHandles(storage);
  } catch {
    // Display screening can still use handles learned during the current session.
  }
  if (handles.size) {
    revision += 1;
    publishHandles(browser);
  }
}

export function rememberBrokerRoutingHandles(...values: unknown[]): void {
  const browser = getBrowserWindow();
  initializeHandles(browser);
  if (browser) mergeAndPublish(browser, values, true, true);
  else if (addHandles(values, true)) notifyListeners();
}

/**
 * Routing handles the provenance journal attributes to one broker at one endpoint
 * (lowercase, sorted). Handles learned without an owner, and handles owned by another
 * broker or endpoint, are never returned, so the result is safe to use as an ownership key.
 */
export function getOwnedBrokerRoutingHandles(brokerId: string, endpoint?: unknown): string[] {
  const owner = typeof brokerId === 'string' ? brokerId.trim() : '';
  if (!owner) return [];
  initializeHandles();
  const keys = new Set([ownerKey(owner, ''), ownerKey(owner, normalizeRoutingEndpoint(endpoint))]);
  const owned: string[] = [];
  for (const [handle, owners] of rowHandleOwners) {
    if (handle && handle !== 'broker' && [...keys].some(key => owners.has(key))) owned.push(handle);
  }
  return owned.sort();
}

export const getBrokerRoutingHandleRevision = (): number => revision;

export function subscribeBrokerRoutingHandles(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function currentRoutingIds(row: object): unknown[] {
  const source = row as Record<string, unknown>;
  return [
    source.brokerId, source.broker_id, source.BROKER_ID, source.VITE_BROKER_ID,
    source.feedBrokerId, source.feed_broker_id, source.FEED_BROKER_ID, source.VITE_FEED_BROKER_ID,
  ];
}

function routingMetadata(rows: readonly unknown[]) {
  const scoped: unknown[] = [];
  const unscoped: unknown[] = [];
  let ownershipChanged = false;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const source = row as Record<string, unknown>;
    const brokerId = String(source.broker_id ?? source.brokerId ?? source.BROKER_ID ?? source.VITE_BROKER_ID ?? '').trim();
    const endpoint = [source.server_url, source.serverUrl, source.apiHost, source.API_HOST, source.backend_url,
      source.tcp_addr, source.target_tcp].map(normalizeRoutingEndpoint).find(Boolean) || '';
    unscoped.push(source.lookupOnlyHandles, source.lookup_only_handles, source.BROKER_LOOKUP_ONLY_HANDLES);
    const aliases = [...currentRoutingIds(row),
      source.lookupAlias, source.lookup_alias, source.BROKER_LOOKUP_ALIAS,
      ...(Array.isArray(source.aliases) ? source.aliases : [source.aliases]),
      ...(Array.isArray(source.captionRoutingIds) ? source.captionRoutingIds : [source.captionRoutingIds])];
    if (!brokerId) {
      unscoped.push(...aliases);
      continue;
    }
    for (const alias of aliases) {
      const handle = normalizeBrokerRoutingHandle(alias);
      if (!handle) continue;
      ownershipChanged = addOwner(handle, ownerKey(brokerId, endpoint)) || ownershipChanged;
      scoped.push(alias);
    }
  }
  return { scoped, unscoped, ownershipChanged };
}

function rememberMetadata(rows: readonly unknown[], currentIds: readonly unknown[] = []): void {
  const browser = getBrowserWindow();
  initializeHandles(browser);
  const { scoped, unscoped, ownershipChanged } = routingMetadata(rows);
  const unscopedChanged = addHandles([...unscoped, ...currentIds], true);
  if (browser) mergeAndPublish(browser, scoped, true, false, ownershipChanged || unscopedChanged);
  else if (addHandles(scoped) || ownershipChanged || unscopedChanged) notifyListeners();
}

export function rememberBrokerRoutingMetadata(...rows: unknown[]): void {
  rememberMetadata(rows);
}

export function rememberCurrentBrokerRoutingMetadata(row: unknown): void {
  if (row && typeof row === 'object') rememberMetadata([row], currentRoutingIds(row));
}

export function containsKnownBrokerRoutingHandle(message: string, extraHandles: readonly unknown[] = []): boolean {
  initializeHandles();
  const candidates = [...handles, ...extraHandles.map(normalizeBrokerRoutingHandle)];
  return candidates.some(handle => {
    if (!handle) return false;
    const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?:^|[^\\p{L}\\p{N}_])' + escaped + '(?=$|[^\\p{L}\\p{N}_])', 'iu').test(message);
  });
}

export function replaceKnownBrokerRoutingHandles(
  message: string,
  {
    ownerHandles = [],
    ownerReplacement = 'Broker',
    extraHandles = [],
    fallbackReplacement = 'Broker',
    keep,
  }: {
    ownerHandles?: readonly unknown[];
    ownerReplacement?: string;
    extraHandles?: readonly unknown[];
    fallbackReplacement?: string;
    /** Return true to leave the handle match at [start, end) untouched. */
    keep?: (start: number, end: number) => boolean;
  } = {},
): string {
  if (!message) return message;
  initializeHandles();
  const normalizedOwners = new Set(
    ownerHandles.map(normalizeBrokerRoutingHandle).filter(handle => Boolean(handle) && handle !== 'broker'),
  );
  const candidates = new Set<string>();
  for (const handle of unscopedHandles) {
    if (handle && handle !== 'broker') candidates.add(handle);
  }
  for (const value of [...ownerHandles, ...extraHandles]) {
    const handle = normalizeBrokerRoutingHandle(value);
    if (handle && handle !== 'broker') candidates.add(handle);
  }
  if (!candidates.size) return message;
  const ordered = [...candidates].sort((a, b) => b.length - a.length);
  const pattern = ordered.map(handle => handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const matcher = new RegExp(`(?<=^|[^\\p{L}\\p{N}_])(?:${pattern})(?=$|[^\\p{L}\\p{N}_])`, 'giu');
  return message.replace(matcher, (matched, offset: number) => {
    if (keep && keep(offset, offset + matched.length)) return matched;
    return normalizedOwners.has(normalizeBrokerRoutingHandle(matched))
      ? ownerReplacement
      : fallbackReplacement;
  });
}

export function isKnownBrokerRoutingHandle(normalized: string, extraHandles: readonly unknown[] = [], verifiedOwner = '', verifiedEndpoint?: unknown): boolean {
  initializeHandles();
  const endpoint = normalizeRoutingEndpoint(verifiedEndpoint);
  const ownerPrefix = `[${JSON.stringify(verifiedOwner)},`;
  const isHandle = (candidate: string) => {
    if (!candidate) return false;
    const owners = rowHandleOwners.get(candidate);
    return extraHandles.some(handle => normalizeBrokerRoutingHandle(handle) === candidate)
      || (handles.has(candidate) && (!verifiedOwner || unscopedHandles.has(candidate) || !owners
        || owners.has(verifiedOwner) || owners.has(ownerKey(verifiedOwner, ''))
        || (endpoint ? owners.has(ownerKey(verifiedOwner, endpoint))
          : [...owners].some(owner => owner.startsWith(ownerPrefix)))));
  };
  if (isHandle(normalized)) return true;
  for (let index = normalized.indexOf('('); index !== -1; index = normalized.indexOf('(', index + 1)) {
    if (isHandle(normalizeBrokerRoutingHandle(normalized.slice(0, index)))) return true;
  }
  return false;
}
