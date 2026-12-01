import { reconcileDesktopTcpRoute, switchDesktopTcpBroker as requestDesktopTcpBrokerSwitch } from './brokerDiscovery';
import { isWebTcpTerminal } from '../startup/webTerminalSso';
import { isLocalViteDevServer } from '../config/localDevProxy';

export type NativeRoute = Readonly<{ brokerId: string; tcpAddr: string; generation: string }>;
let nativeRoute: NativeRoute = Object.freeze({ brokerId: '', tcpAddr: '', generation: '' });
export let desktopRouteGeneration = '';
type PipelineState = 'verified' | 'switching' | 'unverified';
let pipelineState: PipelineState = 'verified';
let statusRetry: Promise<boolean> | null = null;
let sessionEpoch = 0;
const loginOperations = new Set<AbortController>();

export const invalidateBrokerLoginOperations = (): void => {
  sessionEpoch++;
  loginOperations.forEach(controller => controller.abort());
  loginOperations.clear();
};

const publishRuntimeRoute = (): void => {
  if (typeof window === 'undefined') return;
  type NativeRuntime = { BROKER_ID?: string; TCP_SERVER_ADDR?: string; TCP_ROUTE_GENERATION?: string | number };
  const runtime = window as Window & { __RTX5_RUNTIME_CONFIG__?: NativeRuntime; __RTX_RUNTIME_CONFIG__?: NativeRuntime };
  const config = runtime.__RTX5_RUNTIME_CONFIG__ || runtime.__RTX_RUNTIME_CONFIG__;
  const brokerId = config?.BROKER_ID || '';
  const tcpAddr = config?.TCP_SERVER_ADDR || '';
  const generation = String(config?.TCP_ROUTE_GENERATION ?? '');
  if (nativeRoute.brokerId !== brokerId || nativeRoute.tcpAddr !== tcpAddr || nativeRoute.generation !== generation) {
    nativeRoute = Object.freeze({ brokerId, tcpAddr, generation });
    desktopRouteGeneration = generation;
  }
};

if (typeof window !== 'undefined') {
  publishRuntimeRoute();
  window.addEventListener?.('rtx5:login-owner-changed', invalidateBrokerLoginOperations);
  window.addEventListener?.('rtx5:broker-routing-changed', publishRuntimeRoute);
  window.addEventListener?.('rtx5:native-route-acknowledged', publishRuntimeRoute);
}

export const getDesktopTcpRoute = (): NativeRoute => nativeRoute;

export const assertWebTcpLoginRoute = (brokerId: string): void => {
  if (!isWebTcpTerminal()) return;
  if (getDesktopTcpRoute().brokerId !== brokerId) {
    throw new Error('Sign in with an account for the broker this terminal is connected to.');
  }
};

export const desktopPipelineSuspended = (): boolean => pipelineState !== 'verified';

const setPipelineState = (state: PipelineState): void => {
  const wasSuspended = desktopPipelineSuspended();
  pipelineState = state;
  if (wasSuspended !== desktopPipelineSuspended() && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('rtx5:broker-routing-changed'));
  }
};

const isPublishedRoute = (acknowledged: NativeRoute | null): boolean =>
  acknowledged !== null && acknowledged.generation === nativeRoute.generation
  && acknowledged.brokerId === nativeRoute.brokerId && acknowledged.tcpAddr === nativeRoute.tcpAddr;

export const retryDesktopRouteStatus = (): Promise<boolean> => {
  if (pipelineState !== 'unverified') return Promise.resolve(pipelineState === 'verified');
  statusRetry ??= reconcileDesktopTcpRoute().then(acknowledged => {
    const verified = isPublishedRoute(acknowledged);
    if (verified) setPipelineState('verified');
    return verified;
  }).finally(() => { statusRetry = null; });
  return statusRetry;
};

export const captureBrokerLoginOperation = () => {
  let route = getDesktopTcpRoute();
  const epoch = sessionEpoch;
  const controller = new AbortController();
  loginOperations.add(controller);
  return {
    retryDesktopRoute: async () => {
      if (controller.signal.aborted || epoch !== sessionEpoch || route !== getDesktopTcpRoute()) return false;
      if (!await retryDesktopRouteStatus() || controller.signal.aborted || epoch !== sessionEpoch) return false;
      route = getDesktopTcpRoute();
      return true;
    },
    isCurrent: () => !controller.signal.aborted && !desktopPipelineSuspended()
      && epoch === sessionEpoch && route === getDesktopTcpRoute(),
    signal: controller.signal,
    dispose: () => { loginOperations.delete(controller); },
  };
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

const getLocalDevBridgeOrigin = (): string => {
  if (!isLocalViteDevServer() || typeof window === 'undefined') return '';
  type BridgeRuntime = { API_HOST?: string; API_URL?: string; BACKEND_URL?: string };
  const runtime = window as Window & { __RTX5_RUNTIME_CONFIG__?: BridgeRuntime; __RTX_RUNTIME_CONFIG__?: BridgeRuntime };
  const config = runtime.__RTX5_RUNTIME_CONFIG__ || runtime.__RTX_RUNTIME_CONFIG__;
  const configuredApi = String(config?.API_HOST ?? config?.API_URL ?? config?.BACKEND_URL ?? '').trim();
  if (!configuredApi) return '';
  try {
    const parsed = new URL(configuredApi);
    return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()) ? parsed.origin : '';
  } catch {
    return '';
  }
};

const matchesLocalDevBridgeTarget = (target: URL, bridgeOrigin: string): boolean => {
  if (!bridgeOrigin) return false;
  if (target.origin === bridgeOrigin) return true;
  try {
    const expected = new URL(bridgeOrigin);
    return target.protocol === 'http:' && expected.protocol === 'http:'
      && LOOPBACK_HOSTS.has(target.hostname.toLowerCase())
      && LOOPBACK_HOSTS.has(expected.hostname.toLowerCase())
      && (target.port || '80') === (expected.port || '80');
  } catch {
    return false;
  }
};

const isNativeEndpoint = (endpoint: string): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    const target = new URL(endpoint, window.location.origin);
    if (!LOOPBACK_HOSTS.has(target.hostname.toLowerCase())) return false;
    return target.origin === window.location.origin
      || matchesLocalDevBridgeTarget(target, getLocalDevBridgeOrigin());
  } catch {
    return false;
  }
};

export const desktopLoginRouteHeaders = (tcpAddr: unknown, endpoint: string, brokerId?: string): Record<string, string> | undefined => {
  if (!isNativeEndpoint(endpoint)) return undefined;
  const generation = getDesktopTcpRoute().generation;
  const headers: Record<string, string> = {};
  if (typeof tcpAddr === 'string' && tcpAddr.trim()) headers['X-RTX5-Expected-TCP'] = tcpAddr.trim();
  if (brokerId) headers['X-RTX5-Expected-Broker'] = brokerId;
  if (generation) headers['X-RTX5-Route-Generation'] = generation;
  return headers;
};

export const desktopCredentialRouteHeaders = (endpoint: string, generation: string): Record<string, string> | undefined =>
  generation && isNativeEndpoint(endpoint) ? { 'X-RTX5-Route-Generation': generation } : undefined;

export const webTcpCredentialRouteHeaders = (endpoint: string, route: NativeRoute): Record<string, string> | undefined => {
  if (route.generation || !route.brokerId || !route.tcpAddr || !isWebTcpTerminal()) return undefined;
  try {
    if (new URL(endpoint, window.location.origin).origin === window.location.origin) {
      return { 'X-RTX5-Expected-Broker': route.brokerId, 'X-RTX5-Expected-TCP': route.tcpAddr };
    }
  } catch { /* Fail closed at the caller if an endpoint is invalid. */ }
  return undefined;
};

export const hasWebTcpCredentialRoute = (route: NativeRoute): boolean => !route.generation && isWebTcpTerminal();

const nativePageOrigin = typeof window !== 'undefined'
  && ['localhost', '127.0.0.1', '[::1]'].includes(window.location?.hostname)
  ? window.location.origin : '';

export const nativeCredentialEndpointMatchesPage = (endpoint: string): boolean => {
  if (!nativePageOrigin) return false;
  if (endpoint.startsWith('/')) return endpoint[1] !== '/' && endpoint[1] !== '\\' && !/[\r\n\t]/.test(endpoint);
  if (endpoint.startsWith(nativePageOrigin) && endpoint[nativePageOrigin.length] === '/') return true;
  const bridgeOrigin = getLocalDevBridgeOrigin();
  if (!bridgeOrigin || /[\r\n\t]/.test(endpoint)) return false;
  try {
    const target = new URL(endpoint);
    return matchesLocalDevBridgeTarget(target, bridgeOrigin) && target.pathname.startsWith('/');
  } catch {
    return false;
  }
};

export const switchDesktopTcpBroker = async (
  broker: Parameters<typeof requestDesktopTcpBrokerSwitch>[0],
  isCurrent: () => boolean,
  commit: () => void,
  isFormCurrent: () => boolean,
  prepareCommit?: (isCommitCurrent: () => boolean) => Promise<boolean>,
  guardCommit?: (isCommitCurrent: () => boolean, publish: () => void) => Promise<boolean>,
): Promise<boolean> => {
  const previous = getDesktopTcpRoute();
  const brokerId = String(broker?.broker_id || '').trim();
  const tcpAddr = String(broker?.tcp_addr || '').trim();
  if (!brokerId || !tcpAddr || desktopPipelineSuspended() || !isCurrent()) return false;
  if (previous.tcpAddr === tcpAddr && previous.brokerId === brokerId) {
    if (prepareCommit && (!await prepareCommit(isCurrent) || !isCurrent())) return false;
    const publish = () => {
      invalidateBrokerLoginOperations();
      commit();
    };
    if (guardCommit) return await guardCommit(isCurrent, publish);
    publish();
    return true;
  }
  if (!previous.generation) return false;
  const { useAppStore } = await import('../store/useAppStore');
  if (desktopPipelineSuspended() || !isCurrent() || previous !== getDesktopTcpRoute()) return false;
  setPipelineState('switching');
  let verifiedRoute: NativeRoute | null = null;
  invalidateBrokerLoginOperations();
  try {
    useAppStore.getState().clearAuth();
    const epoch = sessionEpoch;
    const acknowledged = await requestDesktopTcpBrokerSwitch(broker, previous.generation);
    if (!isPublishedRoute(acknowledged)) {
      verifiedRoute = await reconcileDesktopTcpRoute();
      return false;
    }
    verifiedRoute = acknowledged;
    const isCommitCurrent = () => epoch === sessionEpoch && isFormCurrent() && isPublishedRoute(acknowledged);
    if (!isCommitCurrent()) return false;
    if (prepareCommit && (!await prepareCommit(isCommitCurrent) || !isCommitCurrent())) return false;
    const publish = () => {
      setPipelineState('verified');
      commit();
    };
    if (guardCommit) return await guardCommit(isCommitCurrent, publish);
    publish();
    return true;
  } finally {
    setPipelineState(isPublishedRoute(verifiedRoute) ? 'verified' : 'unverified');
  }
};
