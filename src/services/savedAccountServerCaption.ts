import { getRuntimeBrokerConfiguration } from '../config/backendTarget.js';
import type { SavedAccount } from '../store/useAppStore';
import { getCachedBrokerDirectory } from './brokerDirectory';
import { BROKER_PLACEHOLDER_NAME, cleanVerifiedBrokerNameForEndpoint, getBrokerCaptionOwnerRoutingIds } from './brokerDisplayName';
import { getCurrentBrokerServerIdentityScope, getKnownBrokerServerNameForOwner, normalizeBrokerIdentityEndpoint } from './brokerServerIdentity';

const identity = (value: unknown): string => String(value ?? '').trim().toLowerCase();
const ownerId = (value: unknown): string => String(value ?? '').trim();

function getCaptionMetadata(brokerId: string, serverUrl?: string) {
  const config = getRuntimeBrokerConfiguration();
  const endpoint = normalizeBrokerIdentityEndpoint(serverUrl);
  const rows = brokerId ? getCachedBrokerDirectory() ?? [] : [];
  const exact = rows.filter(broker => ownerId(broker.broker_id) === brokerId);
  const matching = exact.length || !endpoint ? exact : rows.filter(broker => identity(broker.broker_id) === identity(brokerId));
  const eligible = endpoint ? matching.filter(broker => normalizeBrokerIdentityEndpoint(broker.server_url) === endpoint) : matching;
  const row = eligible.length === 1 ? eligible[0] : undefined;
  const matchesConfig = config.valid && brokerId === config.brokerId && (!endpoint
    || [config.apiHost, config.apiHostExt].some(value => normalizeBrokerIdentityEndpoint(value) === endpoint));
  const ownerRoutingIds = getBrokerCaptionOwnerRoutingIds(brokerId, [], config, endpoint);
  return {
    routingIds: [...ownerRoutingIds, row?.broker_id, row?.feed_broker_id, row?.feedBrokerId, row?.lookup_alias],
    verifiedOwner: ownerId(row?.broker_id) || brokerId,
    hostRoutingIds: config.lookupOnlyHandles ?? [],
    names: [row?.broker_name, row?.name, matchesConfig ? config.explicitBrokerName : ''],
  };
}

export function getSavedAccountCaptionRoutingIds(brokerId?: string, serverUrl?: string): string[] {
  if (!brokerId) return [];
  try {
    return getCaptionMetadata(brokerId, serverUrl).routingIds
      .map(value => String(value ?? '').trim())
      .filter(value => value && identity(value) !== identity(brokerId));
  } catch {
    // Display metadata must not interrupt account persistence or login.
    return [];
  }
}

export function getSavedAccountServerCaption(account?: SavedAccount): string {
  if (!account?.server) return '';
  const current = getCurrentBrokerServerIdentityScope();
  const brokerId = account.brokerId || current.brokerId;
  if (!brokerId) return BROKER_PLACEHOLDER_NAME;
  const savedEndpoint = account.serverUrl || normalizeBrokerIdentityEndpoint(account.server);
  const { routingIds, hostRoutingIds, names, verifiedOwner } = getCaptionMetadata(
    brokerId, savedEndpoint || (!account.brokerId ? current.serverUrl : ''),
  );
  const ids = [...routingIds, ...hostRoutingIds, ...(account.captionRoutingIds ?? [])];
  const endpoint = savedEndpoint || (current.brokerId === brokerId ? current.serverUrl : '');
  const published = cleanVerifiedBrokerNameForEndpoint(getKnownBrokerServerNameForOwner(brokerId, endpoint), brokerId, endpoint, ...ids);
  if (published) return published;
  // Older records saved a routing handle without recording whether it was a
  // public name. Only current, owner-scoped metadata can verify that handle.
  const handle = identity(account.server);
  const publicName = names.map(name => cleanVerifiedBrokerNameForEndpoint(name, verifiedOwner, endpoint, ...ids)).find(name => {
    const normalized = identity(name);
    return normalized && (handle === normalized || (
      handle.startsWith(normalized + ' (') && /^ \([^()\s]+:\d+\)$/.test(handle.slice(normalized.length))
    ));
  });
  return publicName || BROKER_PLACEHOLDER_NAME;
}
