import { getRuntimeBrokerConfiguration, isDesktopBackendTarget } from '../config/backendTarget.js';
import { getSignInCaptionName, isCaptionSignedIn } from './brokerSignInCaption';
import { BROKER_PLACEHOLDER_NAME, cleanBrokerName, cleanVerifiedBrokerNameForEndpoint, isBrokerName, PLATFORM_TITLE } from './brokerNames';
import {
  getBuildFallbackServer, getCurrentBrokerServerIdentityScope, getCurrentScopedBrokerServerName,
  getKnownBrokerServerName, normalizeBrokerIdentityEndpoint, resolveServerDisplayLabel,
} from './brokerServerIdentity';

const text = (value: unknown): string => String(value ?? '').trim();
const identity = (value: unknown): string => text(value).replace(/\/+$/, '').toLowerCase();

export { BROKER_PLACEHOLDER_NAME, cleanBrokerName, cleanVerifiedBrokerName, cleanVerifiedBrokerNameForEndpoint, isBrokerName, PLATFORM_TITLE, sanitizeBrokerDisplayName } from './brokerNames';

/** Reject routing identifiers after replacing a build fallback with a published label. */
export function cleanResolvedBrokerName(value: unknown, ...routingIds: unknown[]): string {
  const fallback = identity(getBuildFallbackServer());
  const published = fallback && identity(value) === fallback ? getCurrentScopedBrokerServerName() : '';
  if (!published) return cleanBrokerName(value, ...routingIds);
  const owner = getCurrentBrokerServerIdentityScope();
  return cleanVerifiedBrokerNameForEndpoint(published, owner.brokerId, owner.serverUrl, ...routingIds);
}

/** Feed IDs used only to screen captions for the matching primary broker. */
export function getBrokerCaptionFeedIds(brokerId?: string | null, config = getRuntimeBrokerConfiguration(), endpoint?: unknown) {
  return getOwnedBrokerCaptionFeedIds(config, brokerId, Boolean(endpoint), endpoint);
}

type BrokerConfiguration = ReturnType<typeof getRuntimeBrokerConfiguration>;

function getOwnedBrokerCaptionFeedIds(config: BrokerConfiguration, brokerId?: string | null, exact = false, endpoint?: unknown) {
  const storedBrokerId = typeof localStorage === 'undefined' ? '' :
    localStorage.getItem('broker_id') || localStorage.getItem('rtx_broker_id');
  const ownerKey = (value: unknown) => exact ? text(value) : text(value).toLowerCase();
  const owner = ownerKey(brokerId);
  const matchesStorage = Boolean(owner && owner === ownerKey(storedBrokerId)
    && (!endpoint || normalizeBrokerIdentityEndpoint(endpoint) === getCurrentBrokerServerIdentityScope().serverUrl));
  return {
    configured: owner && owner === ownerKey(config.brokerId) && matchesCaptionConfigEndpoint(config, endpoint) ? config.feedBrokerId : '',
    stored: matchesStorage ? localStorage.getItem('feed_broker_id') : '',
    selected: matchesStorage ? localStorage.getItem('rtx_broker_caption_feed_id') : '',
  };
}

function matchesCaptionConfigEndpoint(config: BrokerConfiguration, endpoint?: unknown): boolean {
  const normalized = normalizeBrokerIdentityEndpoint(endpoint);
  return !endpoint || Boolean(normalized && [config.apiHost, config.apiHostExt].map(normalizeBrokerIdentityEndpoint).includes(normalized));
}

export function getConfiguredBrokerRoutingAlias(config: BrokerConfiguration, brokerId?: string | null, exact = false, endpoint?: unknown): string {
  const ownerKey = (value: unknown) => exact ? text(value) : text(value).toLowerCase();
  const owner = ownerKey(brokerId);
  if (!owner || owner !== ownerKey(config.brokerId) || !matchesCaptionConfigEndpoint(config, endpoint)) return '';
  if (config.lookupAlias || config.lookupOnlyHandles?.length) return config.lookupAlias || '';
  if (config.valid && identity(config.explicitBrokerName)
    && identity(config.explicitBrokerName) === identity(config.defaultMt5Server)) return '';
  // The default server is the legacy lookup marker before hosts publish an explicit list.
  return config.pinned ? config.defaultMt5Server : '';
}

/** Owner-specific handles that can accompany a saved account. */
export function getBrokerCaptionOwnerRoutingIds(
  brokerId?: string | null,
  knownRoutingIds: readonly unknown[] = [],
  config = getRuntimeBrokerConfiguration(),
  endpoint?: unknown,
): unknown[] {
  return [
    brokerId,
    ...Object.values(getOwnedBrokerCaptionFeedIds(config, brokerId, true, endpoint)),
    getConfiguredBrokerRoutingAlias(config, brokerId, true, endpoint),
    ...(brokerId === config.brokerId && matchesCaptionConfigEndpoint(config, endpoint) ? config.aliases ?? [] : []),
    ...knownRoutingIds,
  ];
}

export function getBrokerCaptionRoutingIds(
  brokerId?: string | null,
  knownRoutingIds: readonly unknown[] = [],
  config = getRuntimeBrokerConfiguration(),
  endpoint?: unknown,
): unknown[] {
  return endpoint ? [
    ...getBrokerCaptionOwnerRoutingIds(brokerId, knownRoutingIds, config, endpoint),
    ...(config.lookupOnlyHandles ?? []),
  ] : [
    brokerId,
    ...Object.values(getOwnedBrokerCaptionFeedIds(config, brokerId)),
    getConfiguredBrokerRoutingAlias(config, brokerId),
    ...(brokerId === config.brokerId ? config.aliases ?? [] : []),
    ...knownRoutingIds,
    ...(config.lookupOnlyHandles ?? []),
  ];
}

const lookupName = (value: unknown): string => isBrokerName(value) ? text(value) : '';

/** Preserve labels used by older saved-account and session lookups. */
export function legacyBrokerDisplayName(server: string, ...names: unknown[]): string {
  const published = getKnownBrokerServerName();
  if (published && identity(server) === identity(published)) return published;
  return resolveServerDisplayLabel(resolveBrokerLabel(server, names, getRuntimeBrokerConfiguration(), lookupName, true));
}

export function brokerDisplayName(server: string, ...names: unknown[]): string {
  return brokerNameForServer(server, names, true);
}

/**
 * Caption variant. While signed out (signedIn false) the stored broker_name and the stored presentation are not
 * name sources: sign-in writes them and logout keeps them for saved logins and the remembered broker, so a
 * logged-out caption falls back to the configured brand or the placeholder. Signed-in callers get brokerDisplayName.
 */
export function brokerCaptionDisplayName(server: string, signedIn: boolean, ...names: unknown[]): string {
  return brokerNameForServer(server, names, signedIn);
}

function brokerNameForServer(server: string, names: unknown[], readSessionNames: boolean): string {
  const config = getRuntimeBrokerConfiguration();
  const storedId = typeof localStorage === 'undefined' ? '' :
    localStorage.getItem('broker_id') || localStorage.getItem('rtx_broker_id');
  const { brokerId: activeId, serverUrl } = getCurrentBrokerServerIdentityScope();
  const routingIds = getBrokerCaptionRoutingIds(activeId, [config.brokerId, storedId, ...(config.lookupOnlyHandles ?? [])], config, serverUrl);
  const configuredName = cleanVerifiedBrokerNameForEndpoint(config.explicitBrokerName, config.brokerId, config.apiHost, ...routingIds);
  if (!isDesktopBackendTarget() && config.valid && configuredName
    && [config.apiHost, config.apiHostExt, config.brokerId].some(value => value && identity(value) === identity(server))) {
    return configuredName;
  }
  const published = getCurrentScopedBrokerServerName();
  const buildLabel = identity(config.defaultMt5Server);
  const publishedName = cleanVerifiedBrokerNameForEndpoint(published, activeId, serverUrl, ...routingIds);
  const clean = (value: unknown, brokerId?: unknown) => published && buildLabel && identity(value) === buildLabel
    ? publishedName : cleanBrokerName(value, ...routingIds, brokerId);
  if (published && identity(server) === identity(published)) return publishedName || BROKER_PLACEHOLDER_NAME;
  return resolveBrokerLabel(server, names, config, clean, false, readSessionNames) || BROKER_PLACEHOLDER_NAME;
}

function resolveBrokerLabel(
  server: string,
  names: unknown[],
  config: BrokerConfiguration,
  nameFor: (value: unknown, brokerId?: unknown) => string,
  useLegacyCachedName = false,
  readSessionNames = true,
): string {
  const desktop = isDesktopBackendTarget();
  const matchesConfig = [config.apiHost, config.apiHostExt, config.brokerId]
    .some(value => Boolean(value) && identity(server) === identity(value));
  const configuredName = nameFor(config.brokerName);
  if (!desktop && config.valid && matchesConfig && configuredName) return configuredName;

  const suppliedName = names.map(value => nameFor(value)).find(Boolean);
  if (suppliedName) return suppliedName;

  // The stored broker_name and presentation are sign-in values; a caller that is signed out passes readSessionNames false.
  if (readSessionNames && typeof localStorage !== 'undefined') {
    const matches = ['rtx_broker_server', 'server_url', 'backend_url', 'market_api_url', 'broker_id', 'rtx_broker_id']
      .some(key => !!identity(server) && identity(localStorage.getItem(key)) === identity(server));
    // Signed in, the caption name comes from memory: the stored broker_name and presentation are not read.
    const signedIn = isCaptionSignedIn();
    const storedName = nameFor(signedIn ? getSignInCaptionName() : localStorage.getItem('broker_name'));
    if (matches && storedName && useLegacyCachedName) return storedName;

    try {
      const presentation = signedIn ? null : JSON.parse(localStorage.getItem('rtx_broker_presentation_v1') || 'null');
      if (useLegacyCachedName && presentation?.brokerId && identity(server) === identity(presentation.brokerId)) {
        const cachedName = nameFor(presentation.brokerName, presentation.brokerId);
        if (cachedName) return cachedName;
      }
      if (!useLegacyCachedName && presentation?.brokerId) {
        const owner = getCurrentBrokerServerIdentityScope();
        const endpoint = normalizeBrokerIdentityEndpoint(server);
        if (server === presentation.brokerId && server !== owner.brokerId) return BROKER_PLACEHOLDER_NAME;
        if (server === owner.brokerId || (endpoint && endpoint === owner.serverUrl)) {
          if (presentation.brokerId !== owner.brokerId || !owner.serverUrl
            || normalizeBrokerIdentityEndpoint(presentation.serverUrl) !== owner.serverUrl) return BROKER_PLACEHOLDER_NAME;
          return cleanVerifiedBrokerNameForEndpoint(presentation.displayName, owner.brokerId, owner.serverUrl, ...getBrokerCaptionRoutingIds(owner.brokerId, [], config, owner.serverUrl))
            || BROKER_PLACEHOLDER_NAME;
        }
      }
    } catch {
      // The cached presentation may be absent or malformed.
    }

    if ((matches || !server) && storedName) return storedName;
  }

  const fallback = nameFor(config.brokerName || config.defaultMt5Server);
  if (matchesConfig && fallback) return fallback;
  if (desktop) return BROKER_PLACEHOLDER_NAME;

  // 6. Named servers (e.g. 'MetaQuotes-Demo', 'ICMarkets-Live') keep their name.
  return nameFor(server) || BROKER_PLACEHOLDER_NAME;
}

/** Neutral terminal title: the same single platform constant as PLATFORM_TITLE. */
export const NEUTRAL_TERMINAL_TITLE = PLATFORM_TITLE;

/** Routing identifiers only exclude matching display values. */
export interface BrokerTitleSource {
  brokerId?: unknown;
  broker_id?: unknown;
  id?: unknown;
  displayName?: unknown;
  brokerName?: unknown;
  broker_name?: unknown;
  name?: unknown;
  defaultMt5Server?: unknown;
  default_mt5_server?: unknown;
  server?: unknown;
}

/**
 * Terminal window title: the broker display name when configured, the
 * platform title otherwise.
 */
export function resolveTerminalTitle(broker?: BrokerTitleSource | null): string {
  if (!broker || typeof broker !== 'object') return NEUTRAL_TERMINAL_TITLE;
  const configured = [
    broker.displayName,
    broker.brokerName,
    broker.broker_name,
    broker.name,
    broker.defaultMt5Server,
    broker.default_mt5_server,
    broker.server,
  ].map(value => cleanBrokerName(value, broker.brokerId, broker.broker_id, broker.id)).find(Boolean);
  return configured || NEUTRAL_TERMINAL_TITLE;
}
