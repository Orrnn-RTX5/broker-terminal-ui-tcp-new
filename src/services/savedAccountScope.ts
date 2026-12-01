import { getRuntimeBrokerConfiguration } from '../config/backendTarget.js';
import type { SavedAccount } from '../store/useAppStore';
import { getCommittedBrokerAccountSessionScope, type CommittedBrokerAccountSessionScope } from './brokerSession';
import { getCachedBrokerDirectory } from './brokerDirectory';
import { getBrokerLookupHandles } from './brokerDiscovery';
import { getOwnedBrokerRoutingHandles } from './brokerRoutingHandles';
import { getRawStoredBrokerServer, isDefaultBrokerServerValue } from './brokerServers';
import { isNeutralPlatformLabel } from './brokerNames';
import { getKnownBrokerServerName, getKnownBrokerServerNameForOwner, normalizeBrokerIdentityEndpoint } from './brokerServerIdentity';

// Account ownership needs full identities. The logo resolver's hostname-only
// matching would merge servers on different ports or broker-specific paths.
export const normalizeSavedAccountServer = (value: string): string => {
    const text = value.trim();
    if (!text || isDefaultBrokerServerValue(text)) return '';
    try {
        const url = new URL(text);
        if (url.protocol === 'https:' || url.protocol === 'http:') {
            return `${url.origin}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;
        }
    } catch {
        // Named servers and opaque broker IDs keep their exact identity.
    }
    return text;
};

type RuntimeConfig = ReturnType<typeof getRuntimeBrokerConfiguration>;
export interface SavedAccountOwner { brokerId: string; serverUrl: string }

/**
 * The broker and endpoint that can vouch for legacy handles right now: the committed
 * session, or the pinned and valid web deployment. A desktop selection that is only staged
 * (not yet logged in) is not a verified owner.
 */
export const getVerifiedSavedAccountOwner = (
  scope: CommittedBrokerAccountSessionScope,
  config: RuntimeConfig = getRuntimeBrokerConfiguration(),
): SavedAccountOwner | null => {
  if (scope.authenticated) {
    return scope.brokerId && scope.serverUrl ? { brokerId: scope.brokerId, serverUrl: scope.serverUrl } : null;
  }
  if (config.valid && config.pinned && config.brokerId) {
    const serverUrl = normalizeBrokerIdentityEndpoint(config.apiHost);
    return serverUrl ? { brokerId: config.brokerId, serverUrl } : null;
  }
  return null;
};

/** True when the runtime config is the config OF this broker: same id and the same endpoint. */
export const configBelongsToOwner = (config: RuntimeConfig, owner: SavedAccountOwner): boolean => {
  if (!config.valid || !config.brokerId || config.brokerId !== owner.brokerId) return false;
  const endpoint = normalizeBrokerIdentityEndpoint(owner.serverUrl);
  return Boolean(endpoint) && [config.apiHost, config.apiHostExt].some(host => normalizeBrokerIdentityEndpoint(host) === endpoint);
};

const cleanNewHandles = (values: readonly unknown[]): string[] => values
  .filter((value): value is string => typeof value === 'string')
  .map(value => value.trim())
  .filter(value => value && !isNeutralPlatformLabel(value));

/**
 * Handles the deployment config assigns to ITS OWN broker: its lookup alias, its owner-scoped
 * aliases, and, only when that broker is the default route, the legacy lookup aliases and the
 * fallback directory handle. The global lookup-only list is never included: it holds other
 * brokers' ids, which must be screened but never owned. Neutral platform labels never count.
 */
export const getConfigOwnedLookupHandles = (config: RuntimeConfig, brokerId: string): string[] => {
  const handles: unknown[] = [config.lookupAlias, ...(config.aliases ?? [])];
  const route = (config.defaultRouteId ?? '').trim().toLowerCase();
  if (route && route === brokerId.trim().toLowerCase()) {
    handles.push(config.fallbackDirectoryHandle, ...(config.legacyLookupAliases ?? []));
  }
  return cleanNewHandles(handles);
};

/**
 * Handles that belong to exactly this owner (broker id AND endpoint): the config only when it
 * is this broker's own config, the directory row of this broker at this endpoint, and the
 * provenance journal entries owned by this broker and endpoint. Another broker's handles are
 * never returned, whatever the session is logged in to.
 */
export const getOwnerScopedLookupHandles = (owner: SavedAccountOwner, config: RuntimeConfig): string[] => {
  const handles: unknown[] = configBelongsToOwner(config, owner) ? getConfigOwnedLookupHandles(config, owner.brokerId) : [];
  const endpoint = normalizeBrokerIdentityEndpoint(owner.serverUrl);
  for (const row of getCachedBrokerDirectory() ?? []) {
    if (String(row.broker_id ?? '').trim() !== owner.brokerId
      || !endpoint || normalizeBrokerIdentityEndpoint(row.server_url) !== endpoint) continue;
    handles.push(...getBrokerLookupHandles(row));
  }
  handles.push(...getOwnedBrokerRoutingHandles(owner.brokerId, owner.serverUrl));
  return cleanNewHandles(handles);
};

/**
 * Identities the DURABLE backfill may stamp on: only sources that belong to the verified owner
 * (its own id and endpoint, its own config names, its published server name, its owner-scoped
 * handles). Storage-derived values (remembered server, broker_name, server_url...) are never
 * used here: they are transient and can be stale or staged for another broker.
 */
export const getOwnerStampIdentities = (owner: SavedAccountOwner, config: RuntimeConfig): Set<string> => {
  const identities = new Set<string>();
  const add = (value: unknown) => {
    const identity = typeof value === 'string' ? normalizeSavedAccountServer(value) : '';
    if (identity && !isNeutralPlatformLabel(identity)) identities.add(identity);
  };
  add(owner.brokerId);
  add(owner.serverUrl);
  if (configBelongsToOwner(config, owner)) {
    add(config.brokerName);
    add(config.defaultMt5Server);
    add(getKnownBrokerServerNameForOwner(owner.brokerId, owner.serverUrl));
  }
  getOwnerScopedLookupHandles(owner, config).forEach(add);
  return identities;
};

export const getSavedAccountServerIdentities = (): Set<string> => {
    const stored = (key: string) => typeof window === 'undefined' ? '' : localStorage.getItem(key) || '';
    const scope = getCommittedBrokerAccountSessionScope();
    const identities = new Set<string>();
    const add = (value: string) => {
        const identity = normalizeSavedAccountServer(value);
        if (identity) identities.add(identity);
    };
    if (scope.authenticated) {
        add(scope.brokerId);
        add(scope.serverUrl);
    }

    const storedBrokerId = stored('broker_id').trim() || stored('rtx_broker_id').trim();
    // market_api_url can survive an older session; it is not committed by the
    // login discovery flow and must not grant visibility to saved accounts.
    // Ownership matching uses the verbatim remembered server (base behaviour);
    // login/display paths use the validated getStoredBrokerServer() instead.
    const storedServers = [getRawStoredBrokerServer(), stored('server_url'), stored('backend_url')];
    const storageMatchesSession = !scope.authenticated || (
        (!scope.brokerId || storedBrokerId === scope.brokerId)
        && (!scope.serverUrl || storedServers.some(server => (
            normalizeSavedAccountServer(server) === normalizeSavedAccountServer(scope.serverUrl)
        )))
    );
    // Broker selection can stage new storage metadata before login succeeds.
    // Never let those aliases describe the previous authenticated session.
    if (storageMatchesSession) {
        storedServers.forEach(add);
        add(storedBrokerId);
        add(stored('broker_name'));
    }

    const config = getRuntimeBrokerConfiguration();
    const activeBrokerId = scope.authenticated ? scope.brokerId : storedBrokerId;
    const configuredEndpoints = [config.apiHost, config.apiHostExt]
        .map(value => normalizeSavedAccountServer(value || '')).filter(Boolean);
    const committedServer = scope.authenticated ? normalizeSavedAccountServer(scope.serverUrl) : '';
    const matchesConfiguredServer = committedServer
        ? configuredEndpoints.includes(committedServer)
        : configuredEndpoints.some(endpoint => identities.has(endpoint)) || identities.has(config.brokerId);
    if (config.valid && (!activeBrokerId || activeBrokerId === config.brokerId)
        && matchesConfiguredServer) {
        add(config.brokerName || '');
        add(config.defaultMt5Server || '');
        // The server name this broker publishes (broker config server_name):
        // the key fallback-label accounts are migrated to.
        add(getKnownBrokerServerName());
        // Handles the config assigns to this very broker (never the global lookup-only list).
        getConfigOwnedLookupHandles(config, config.brokerId).forEach(add);
    }
    // Directory-published and provenance-journal handles count only for a verified owner.
    const owner = getVerifiedSavedAccountOwner(scope, config);
    if (owner && (!activeBrokerId || activeBrokerId === owner.brokerId)) {
        getOwnerScopedLookupHandles(owner, config).forEach(add);
    }
    return identities;
};

export const isSavedAccountInBrokerSession = (
    account: SavedAccount,
    scope: CommittedBrokerAccountSessionScope,
    serverIdentities: ReadonlySet<string>,
): boolean => {
    // A display label is not an ownership key: discovery and login may spell
    // it differently. Explicit login ownership takes precedence over aliases.
    if (account.brokerId || account.serverUrl) {
        return scope.authenticated
            && (!account.brokerId || account.brokerId === scope.brokerId)
            && (!account.serverUrl || normalizeSavedAccountServer(account.serverUrl) === normalizeSavedAccountServer(scope.serverUrl))
            && (Boolean(account.brokerId && account.serverUrl)
                || serverIdentities.has(normalizeSavedAccountServer(account.server)));
    }
    // Keep legacy matching exact. Folding case could expose an unrelated
    // opaque broker ID that differs only by case.
    if (serverIdentities.has(normalizeSavedAccountServer(account.server))) return true;
    // A row whose owner the one-time backfill recorded stays owned by that broker and
    // endpoint, even after the deployment stops publishing the legacy handles.
    const owner = account.legacyOwner;
    return Boolean(owner && owner.brokerId === scope.brokerId && scope.serverUrl
        && normalizeSavedAccountServer(owner.serverUrl) === normalizeSavedAccountServer(scope.serverUrl)
        && normalizeSavedAccountServer(account.server));
};
