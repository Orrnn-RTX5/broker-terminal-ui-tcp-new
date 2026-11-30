import {
  getBrokerConfigurationError,
  isConfiguredBrokerEndpoint,
  isDesktopBackendTarget,
} from '../config/backendTarget.js';
import { desktopCredentialRouteHeaders, desktopPipelineSuspended, getDesktopTcpRoute, hasWebTcpCredentialRoute, webTcpCredentialRouteHeaders } from '../services/desktopBrokerRouting';
import { getAccessToken } from '../services/brokerSession';

/** Resolve the existing development proxy format before checking broker ownership. */
export const brokerRequestTarget = (url: string): string => {
  const match = url.match(/^\/__broker_api\/([^/]+)(\/.*)?$/);
  if (!match) return url;
  try {
    return `${decodeURIComponent(match[1])}${match[2] || ''}`;
  } catch {
    return '';
  }
};

/** Routing validation complements, and never replaces, gateway authorization. */
export const assertBrokerRequestAllowed = (url: string, carriesCredentials = false): void => {
  if (isDesktopBackendTarget()) return;
  const error = getBrokerConfigurationError();
  if (error) throw new Error(error);
  if (!url || !isConfiguredBrokerEndpoint(brokerRequestTarget(url), carriesCredentials ? 'credential-http' : 'http')) {
    throw new Error('Broker configuration error: request does not belong to the configured deployment broker.');
  }
};

/** Direct fetch callers bind the bearer to the same native route as the shared API client. */
export const brokerBearerHeaders = (url: string, token: string): Record<string, string> => {
  assertBrokerRequestAllowed(url, true);
  const route = getDesktopTcpRoute();
  const nativeHeaders = desktopCredentialRouteHeaders(url, route.generation) || webTcpCredentialRouteHeaders(url, route);
  if (desktopPipelineSuspended() || ((route.generation || hasWebTcpCredentialRoute(route))
    && (!nativeHeaders || token !== getAccessToken()))) {
    throw new Error('The broker route changed.');
  }
  return { Authorization: `Bearer ${token}`, ...nativeHeaders };
};
