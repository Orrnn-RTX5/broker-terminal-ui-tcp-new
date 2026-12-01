import { isKnownBrokerRoutingHandle, normalizeBrokerRoutingHandle } from './brokerRoutingHandles';

export const PLATFORM_TITLE = 'RTX5 Terminal 64-Bit';
export const BROKER_PLACEHOLDER_NAME = 'Broker';

const NEUTRAL_PLATFORM_LABELS = new Set([BROKER_PLACEHOLDER_NAME, 'RTX5', PLATFORM_TITLE].map(value => value.toLowerCase()));
/** True for the neutral platform labels (broker placeholder, product short name, platform title). */
export const isNeutralPlatformLabel = (value: unknown): boolean =>
  NEUTRAL_PLATFORM_LABELS.has(String(value ?? '').trim().toLowerCase());

export const isBrokerName = (value: unknown): boolean => {
  const label = String(value ?? '').trim();
  if (!label || /^broker$/i.test(label)) return false;
  if (/^rtx\s*5?\s*(?:web\s*)?terminal$/i.test(label)) return false;
  if (/^(?:https?:|wss?:|\/\/)/i.test(label)) return false;
  return !/^[^\s/]+\.[a-z]{2,}(?:[/:]|$)/i.test(label);
};

function cleanName(value: unknown, routingIds: unknown[], verifiedOwner = '', endpoint?: unknown): string {
  const label = String(value ?? '').trim();
  const normalized = normalizeBrokerRoutingHandle(label);
  return isBrokerName(label) && normalized !== 'rtx5' && normalized !== PLATFORM_TITLE.toLowerCase()
    && !isKnownBrokerRoutingHandle(normalized, routingIds, verifiedOwner, endpoint) ? label : '';
}

export function cleanBrokerName(value: unknown, ...routingIds: unknown[]): string {
  return cleanName(value, routingIds);
}

/** Accept only owner-confirmed public labels on this path. */
export function cleanVerifiedBrokerName(value: unknown, brokerId: string, ...routingIds: unknown[]): string {
  return cleanName(value, routingIds, brokerId.trim());
}

export function cleanVerifiedBrokerNameForEndpoint(value: unknown, brokerId: string, endpoint: unknown, ...routingIds: unknown[]): string {
  return cleanName(value, routingIds, brokerId.trim(), endpoint);
}

export function sanitizeBrokerDisplayName(value: unknown, ...routingIds: unknown[]): string {
  return cleanBrokerName(value, ...routingIds) || BROKER_PLACEHOLDER_NAME;
}

