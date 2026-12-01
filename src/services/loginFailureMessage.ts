import { getRuntimeBrokerConfiguration } from '../config/backendTarget.js';
import { BROKER_PLACEHOLDER_NAME, cleanBrokerName } from './brokerNames';
import {
  isKnownBrokerRoutingHandle,
  normalizeBrokerRoutingHandle,
  replaceKnownBrokerRoutingHandles,
} from './brokerRoutingHandles';
import { isServerUnreachableError } from './serverReachability';

const GENERIC_AUTH_FAILURE_RE = /^(?:authentication failed|invalid (?:credentials|login)|unauthorized)[.!]?$/i;
const GENERIC_HTTP_STATUS_RE = /^http error:\s*\d+[.!]?$/i;
const GENERIC_GATEWAY_STATUS_RE = /^(?:bad gateway|service unavailable|gateway timeout)[.!]?$/i;

function isBrokerNotFoundMessage(message: string, extraHandles: readonly unknown[]): boolean {
  if (/^broker(?:\s+(?:'[^'\r\n]+'|"[^"\r\n]+"|[^\s'"]+))?\s+not found[.!]?$/i.test(message)) {
    return true;
  }
  const match = /^broker\s+(.+?)\s+not found[.!]?$/i.exec(message);
  if (!match) return false;
  const unwrapped = match[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  return isKnownBrokerRoutingHandle(normalizeBrokerRoutingHandle(unwrapped), extraHandles);
}

export function getLoginFailureMessage(
  error: unknown,
  tr: (key: string) => string,
  { fallback = 'Authentication failed', routingHandles = [], brokerName }: {
    fallback?: string;
    routingHandles?: readonly unknown[];
    brokerName?: string;
  } = {},
): string {
  const message = error instanceof Error
    ? error.message.trim()
    : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? error.message.trim()
      : '';
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;

  const config = getRuntimeBrokerConfiguration();
  const extraHandles = [
    config.brokerId, config.feedBrokerId, config.lookupAlias, ...(config.lookupOnlyHandles ?? []),
  ];
  const allHandles = [...routingHandles, ...extraHandles];

  if (isBrokerNotFoundMessage(message, allHandles)) {
    return tr('Broker temporarily unavailable');
  }

  switch (message) {
    case 'Please select a broker server.':
      return tr('Please select a broker server.');
    case 'Select an available broker and wait for the server check before logging in.':
      return tr('Select an available broker and wait for the server check before logging in.');
    case 'Unable to save the password. Turn off Save password to log in without saving it.':
      return tr('Password saving is unavailable on this device.');
    case 'No authentication token received':
      return tr('No authentication token received.');
    case 'The account belongs to a different broker.':
    case 'Authentication session handoff is invalid':
      return tr('Authentication failed');
  }

  if (GENERIC_AUTH_FAILURE_RE.test(message)) {
    return tr('Authentication failed');
  }

  const isEmptyOrHttpStatus = !message || GENERIC_HTTP_STATUS_RE.test(message);
  if (
    isServerUnreachableError({ message })
    || GENERIC_GATEWAY_STATUS_RE.test(message)
    || ((status === 0 || status === 502 || status === 503 || status === 504) && isEmptyOrHttpStatus)
  ) {
    return tr('Broker temporarily unavailable');
  }

  if (isEmptyOrHttpStatus && (status === 401 || status === 403 || !message)) {
    if (fallback) return tr(fallback);
    return status === 401 || status === 403 ? tr('Authentication failed') : '';
  }

  const explicitOwners = routingHandles.filter(value => Boolean(normalizeBrokerRoutingHandle(value)));
  const ownerHandles = explicitOwners.length > 0
    ? explicitOwners
    : [config.brokerId, config.feedBrokerId, config.lookupAlias];
  const ownerReplacement = cleanBrokerName(brokerName, ...allHandles) || BROKER_PLACEHOLDER_NAME;
  const screen = (keep?: (start: number, end: number) => boolean) => replaceKnownBrokerRoutingHandles(message, {
    ownerHandles,
    ownerReplacement,
    extraHandles,
    fallbackReplacement: BROKER_PLACEHOLDER_NAME,
    keep,
  });
  if (ownerReplacement === BROKER_PLACEHOLDER_NAME) return screen();
  // Handle matches are found first (longest wins). A match is left alone only
  // when it lies entirely inside an occurrence of the verified public name (an
  // id that is one word of the name); any match that extends past the name, or
  // contains it, is a routing id and is replaced whole.
  const escapedName = ownerReplacement.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameSpans = Array.from(message.matchAll(new RegExp(escapedName, 'giu')), m => [m.index, m.index + m[0].length]);
  if (!nameSpans.length) return screen();
  return screen((start, end) => nameSpans.some(([from, to]) => start >= from && end <= to));
}
