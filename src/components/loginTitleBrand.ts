import { BROKER_PLACEHOLDER_NAME, PLATFORM_TITLE, cleanResolvedBrokerName } from '../services/brokerDisplayName';

/**
 * Display name used by the login heading.
 * - No broker selected: the RTX5 platform title. The configured BROKER_NAME is never used here.
 * - Broker selected: the selected broker's display name (from the broker config / directory).
 *   A selected broker with no usable name shows the generic placeholder.
 * Build-fallback server names yield to the broker-published server name, as everywhere else.
 */
export function resolveLoginTitleBrandName(selectedBrokerName: unknown, hasSelectedBroker: boolean, ...routingIds: unknown[]): string {
  if (!hasSelectedBroker) return PLATFORM_TITLE;
  return cleanResolvedBrokerName(selectedBrokerName, ...routingIds) || BROKER_PLACEHOLDER_NAME;
}

export function resolveLoginHeading(selectedBrokerName: unknown, hasSelectedBroker: boolean, ...routingIds: unknown[]): string {
  return formatScreenedLoginHeading(resolveLoginTitleBrandName(selectedBrokerName, hasSelectedBroker, ...routingIds), hasSelectedBroker);
}

/** Initial shown when a selected broker has no usable logo. */
export function resolveLoginTitleBrandFallback(selectedBrokerName: unknown, hasSelectedBroker: boolean, ...routingIds: unknown[]): string {
  return formatScreenedLoginMark(resolveLoginTitleBrandName(selectedBrokerName, hasSelectedBroker, ...routingIds), hasSelectedBroker);
}

export function formatScreenedLoginHeading(name: string, hasSelectedBroker: boolean): string {
  return hasSelectedBroker ? `Sign in to ${name || BROKER_PLACEHOLDER_NAME}` : PLATFORM_TITLE;
}

export function formatScreenedLoginMark(name: string, hasSelectedBroker: boolean): string {
  return hasSelectedBroker ? (name || BROKER_PLACEHOLDER_NAME).charAt(0).toUpperCase() : PLATFORM_TITLE;
}
