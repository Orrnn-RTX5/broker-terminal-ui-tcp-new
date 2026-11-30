import { normalizeBrokerServerUrl, toLocalDevProxyUrl } from '../config/api';
import { getRuntimeBrokerConfiguration, isDesktopBackendTarget } from '../config/backendTarget.js';
import { isWebTcpTerminal } from '../startup/webTerminalSso';
import { getDesktopTcpRoute, nativeCredentialEndpointMatchesPage } from './desktopBrokerRouting';
import { savedLoginScopeKey, type SavedLoginScope } from './savedLogins';
import { createWebCredentialDeployment, normalizeConfiguredHttpBase } from './webCredentialDeployment';

const resolvePasswordScope = (brokerId: string, serverUrl: string, expectedTcpAddr?: string): SavedLoginScope => {
  const normalizedUrl = normalizeConfiguredHttpBase(serverUrl);
  if (!normalizedUrl) return { brokerId, serverUrl: '' };
  const scope: SavedLoginScope = { brokerId, serverUrl };
  if (!isDesktopBackendTarget()) {
    const config = getRuntimeBrokerConfiguration();
    const deployment = createWebCredentialDeployment(config);
    if (!config.valid || deployment.brokerId !== brokerId || deployment.externalApiUrl !== normalizedUrl) {
      return { brokerId, serverUrl: '' };
    }
    return { ...scope, webDeployment: deployment };
  }
  const native = getDesktopTcpRoute();
  const desktopPlatform = typeof window === 'undefined' ? undefined
    : (window as Window & { rtx5Electron?: { platform?: unknown } }).rtx5Electron?.platform;
  const hasNativeRelay = Boolean(native.tcpAddr || native.generation || desktopPlatform === 'win32');
  const isNativeRelay = hasNativeRelay && nativeCredentialEndpointMatchesPage(`${normalizedUrl}/`);
  const isWebRelay = isWebTcpTerminal() && new URL(normalizedUrl).origin === window.location.origin;
  if (isWebRelay) {
    if (native.brokerId === brokerId && native.tcpAddr && (!expectedTcpAddr || native.tcpAddr === expectedTcpAddr.trim())) {
      return { ...scope, tcpAddr: native.tcpAddr };
    }
    return { brokerId, serverUrl: '' };
  }
  if (isNativeRelay) {
    // The native proxy validates an explicitly selected isolated target against its directory.
    // Without an explicit target, only the active broker's acknowledged endpoint is usable.
    const tcpAddr = expectedTcpAddr?.trim() || (native.brokerId === brokerId ? native.tcpAddr : '');
    return native.generation && tcpAddr ? { ...scope, tcpAddr } : { brokerId, serverUrl: '' };
  }
  return scope;
};

export const captureBrokerPasswordRoute = (brokerId: string, authServerUrl: string, expectedTcpAddr?: string) => {
  const serverUrl = normalizeBrokerServerUrl(authServerUrl).replace(/\/+$/, '');
  const baseUrl = `${toLocalDevProxyUrl(serverUrl)}/api/v2`;
  const loginEndpoint = `${baseUrl}/auth/login`;
  const scope = resolvePasswordScope(brokerId, serverUrl, expectedTcpAddr);
  const isScopeCurrent = () => {
    const current = resolvePasswordScope(brokerId, serverUrl, expectedTcpAddr);
    return Boolean(scope.serverUrl && current.serverUrl && savedLoginScopeKey(scope) === savedLoginScopeKey(current));
  };
  return { scope, baseUrl, loginEndpoint, isScopeCurrent };
};
