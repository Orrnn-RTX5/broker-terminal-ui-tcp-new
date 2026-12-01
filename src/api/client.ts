import {
  API_V2_BASE_URL,
  BROKER_DISCOVERY_URL,
  DEV_BROKER_API_PROXY_PREFIX,
  DEV_BROKER_DISCOVERY_PROXY_PREFIX,
  normalizeBrokerServerUrl,
  toLocalDevProxyUrl,
} from '../config/api';
import { getBackendTarget, getRuntimeBrokerConfiguration, isDesktopBackendTarget, normalizeBrokerInfoForTarget } from '../config/backendTarget.js';
import { assertLiveOrdersAllowed } from '../features/bar-replay/liveOrderGuard';
import { WEB_TERMINAL_SSO_SESSION_KEY } from '../app/session/sessionIdentity';
import { debugLog, redactUrlForDebugLog } from '../utils/debugLogging';
import { commitBrokerAccountSessionScope, getAccessToken, getCommittedBrokerAccountSessionGeneration, getCommittedBrokerAccountSessionScope, getCommittedPasswordServerUrl, getRefreshToken as getBoundRefreshToken } from '../services/brokerSession';
import { captureBrokerPasswordRoute } from '../services/brokerPasswordRoute';
import { CONFIGURED_WEB_SESSION_KEY } from '../services/webCredentialDeployment';
import { clearCachedAccountSessions, getCachedAccountSession, migrateLegacyAccountSessionPasswords, rememberAccountSession } from '../services/accountSessionCache';
import { hasPersistedSavedAccount } from '../services/savedAccountBookmarks';
import { loadSavedLogin, readSavedLoginRevision, runAtSavedLoginRevision, subscribeToSavedLoginRevision, supportsSavedLogins } from '../services/savedLogins';
import { desktopCredentialRouteHeaders, desktopLoginRouteHeaders, desktopPipelineSuspended, getDesktopTcpRoute, hasWebTcpCredentialRoute, invalidateBrokerLoginOperations, nativeCredentialEndpointMatchesPage, webTcpCredentialRouteHeaders } from '../services/desktopBrokerRouting';
import { assertBrokerRequestAllowed } from './brokerRequestGuard';
import { classifyPasswordApiError } from '../utils/passwordValidation';

type DynamicBrokerTarget = {
  backend_url?: string;
  market_api_url?: string;
  server_url?: string;
  ws_url?: string;
  feed_url?: string;
};

type QueryParams = object;

const getDiscoveryHost = (): string => {
  try {
    return new URL(BROKER_DISCOVERY_URL).hostname || '';
  } catch {
    return '';
  }
};

export const getDynamicUrl = (url: string): string => {
  if (typeof window === 'undefined') return url;
  if (url.startsWith(DEV_BROKER_API_PROXY_PREFIX) || url.startsWith(DEV_BROKER_DISCOVERY_PROXY_PREFIX)) {
    return url;
  }

  const proxiedUrl = toLocalDevProxyUrl(url);
  if (proxiedUrl !== url) {
    return proxiedUrl;
  }

  const discoveryHost = getDiscoveryHost();
  if (discoveryHost && url.includes(discoveryHost)) {
    return url;
  }
  const targetBroker = normalizeBrokerInfoForTarget({
    backend_url: localStorage.getItem('backend_url') || '',
    market_api_url: localStorage.getItem('market_api_url') || '',
    server_url: localStorage.getItem('server_url') || localStorage.getItem('rtx_broker_server') || '',
    ws_url: localStorage.getItem('ws_url') || '',
    feed_url: localStorage.getItem('feed_url') || '',
  }) as DynamicBrokerTarget;
  const serverUrl = isDesktopBackendTarget()
    ? normalizeBrokerServerUrl(targetBroker.server_url || '')
    : String(targetBroker.server_url || '').trim().replace(/\/+$/, '');
  if (!serverUrl) return url;

  try {
    // If the URL is relative, prepend the serverUrl
    if (url.startsWith('/')) {
      const cleanServer = serverUrl.replace(/\/$/, '');
      return toLocalDevProxyUrl(`${cleanServer}${url}`);
    }

    // If it's a full URL, parse it
    const parsedUrl = new URL(url);
    const parsedServer = new URL(serverUrl);

    // Replace the protocol, host (hostname + port)
    parsedUrl.protocol = parsedServer.protocol;
    parsedUrl.host = parsedServer.host;

    return toLocalDevProxyUrl(parsedUrl.toString());
  } catch (e) {
    console.error('[Dynamic URL] Failed to parse URL:', url, e);
    return url;
  }
};


// Custom error class for API errors
export class ApiError extends Error {
  constructor(
    public status: number,
    public message: string,
    public data?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Get auth token from localStorage
export const getToken = (): string | null => {
  return getAccessToken();
};

export const getAuthToken = getToken;

const getRefreshToken = (): string | null => {
  return getBoundRefreshToken();
};

export const parseTokenExpiresAt = (expiresAt: unknown): number | null => {
  if (expiresAt === undefined || expiresAt === null || expiresAt === '') return null;

  if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
    return expiresAt < 100000000000 ? expiresAt * 1000 : expiresAt;
  }

  const raw = String(expiresAt).trim();
  if (/^\d+$/.test(raw)) {
    const numeric = Number(raw);
    return numeric < 100000000000 ? numeric * 1000 : numeric;
  }

  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : parsed;
};

export const getStoredTokenExpiresAt = (): number | null => {
  if (typeof window === 'undefined') return null;
  return parseTokenExpiresAt(localStorage.getItem('token_expires_at') || sessionStorage.getItem('token_expires_at'));
};

export const isStoredTokenExpired = (skewMs = 0): boolean => {
  const expiresAt = getStoredTokenExpiresAt();
  return Boolean(expiresAt && expiresAt <= Date.now() + skewMs);
};

const dispatchTokenUpdated = (): void => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('auth:token-updated'));
};

// Set auth token in localStorage
export const setToken = (token: string): void => {
  if (typeof window === 'undefined') return;
  localStorage.setItem('auth_token', token);
  dispatchTokenUpdated();
};

export const setRefreshToken = (token: string): void => {
  if (typeof window === 'undefined') return;
  localStorage.setItem('refresh_token', token);
  dispatchTokenUpdated();
};

// Remove auth tokens from localStorage
export const removeToken = (): void => {
  if (typeof window === 'undefined') return;
  invalidateBrokerLoginOperations();
  clearCachedAccountSessions();
  for (const storage of [localStorage, sessionStorage]) {
    for (const key of ['auth_token', 'refresh_token', 'token_expires_at', 'account_login', WEB_TERMINAL_SSO_SESSION_KEY]) storage.removeItem(key);
  }
  commitBrokerAccountSessionScope({ authenticated: false, accountId: null });
  dispatchTokenUpdated();
};

// Build request headers
const buildHeaders = (
  customHeaders?: Record<string, string>,
  authorization?: string,
): Record<string, string> => {
  const headers: Record<string, string> = {
    ...customHeaders,
    'Content-Type': 'application/json',
  };

  if (authorization) headers['Authorization'] = authorization;

  return headers;
};

// Endpoints that should NOT carry an existing Bearer token
// (they authenticate via credentials in the body, not via the Authorization header)
const AUTH_ENDPOINTS = ['/api/login', '/api/refresh', '/api/v2/auth/login', '/api/v2/auth/refresh', '/api/v2/auth/sso/exchange', '/auth/login', '/auth/refresh', '/auth/sso/exchange'];

const authMessages: Readonly<Record<string, string>> = Object.freeze({
  INVALID_CREDENTIALS: 'Invalid login or password.',
  INVALID_LOGIN: 'Invalid login or password.',
  ACCOUNT_DISABLED: 'This account is disabled.',
  BROKER_MISMATCH: 'The account belongs to a different broker.',
  BROKER_SCOPE_UNAVAILABLE: 'The broker configuration is unavailable.',
});

const isAuthenticationUrl = (url: string): boolean => AUTH_ENDPOINTS.some(endpoint => {
  try {
    return new URL(url, 'http://localhost').pathname.endsWith(endpoint);
  } catch {
    return false;
  }
});

const readAuthError = async (response: Response, signal?: AbortSignal): Promise<ApiError> => {
  const body = await readResponseJson<Record<string, unknown> | null>(response, signal).catch(() => null);
  throwIfAborted(signal);
  const code = [body?.code, body?.error].find(value =>
    typeof value === 'string' && Object.hasOwn(authMessages, value)) as string | undefined;
  return new ApiError(response.status, code ? authMessages[code] : 'Authentication failed.', {
    code: code || 'AUTHENTICATION_FAILED',
  });
};

const registrationCodes = new Set(['DEMO_NETTING_NOT_CONFIGURED', 'DEMO_NETTING_UNAVAILABLE',
  'ACCOUNT_MODE_GROUP_MISMATCH', 'ACCOUNT_MODE_UNSUPPORTED']);

type CredentialOperation = 'registration' | 'master-password' | 'investor-password';

const credentialOperation = (endpoint: string): CredentialOperation | undefined => {
  if (endpoint.endsWith('/auth/register') || endpoint.endsWith('/public/demo-account')) return 'registration';
  if (endpoint.endsWith('/auth/change-password')) return 'master-password';
  if (endpoint.endsWith('/investor-password')) return 'investor-password';
  return undefined;
};

const readPasswordErrorPayload = async (
  response: Response,
  signal?: AbortSignal,
): Promise<{ body: Record<string, unknown> | null; text: string }> => {
  if (typeof response.text === 'function') {
    const raw = await awaitWithAbort(response.text(), signal).catch(() => '');
    throwIfAborted(signal);
    const trimmed = raw.trim();
    if (!trimmed) return { body: null, text: '' };
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { body: parsed as Record<string, unknown>, text: '' };
      }
      return { body: null, text: typeof parsed === 'string' ? parsed : '' };
    } catch {
      return { body: null, text: trimmed };
    }
  }
  const body = await readResponseJson<Record<string, unknown> | null>(response, signal).catch(() => null);
  throwIfAborted(signal);
  return { body: body && typeof body === 'object' && !Array.isArray(body) ? body : null, text: '' };
};

const readCredentialOperationError = async (response: Response, operation: CredentialOperation, signal?: AbortSignal) => {
  if (operation === 'master-password' || operation === 'investor-password') {
    const { body, text } = await readPasswordErrorPayload(response, signal);
    const issue = classifyPasswordApiError(
      response.status,
      operation === 'master-password' ? 'master' : 'investor',
      body,
      text,
    );
    return new ApiError(
      response.status,
      issue.message,
      issue.field ? { code: issue.code, field: issue.field } : { code: issue.code },
    );
  }
  const body = await readResponseJson<Record<string, unknown> | null>(response, signal).catch(() => null);
  throwIfAborted(signal);
  const code = [body?.code, body?.error, body?.error_code].find(value => typeof value === 'string' && registrationCodes.has(value));
  return new ApiError(response.status, 'Unable to create the demo account. Please try again.', code ? { code } : undefined);
};

const readAuthenticationRouting = () => JSON.stringify([
  getBackendTarget(), isDesktopBackendTarget() ? getDesktopTcpRoute() : getRuntimeBrokerConfiguration().apiHostExt,
  ...['broker_id', 'rtx_broker_id', 'server_url', 'backend_url', 'market_api_url', 'ws_url', 'feed_url',
    'rtx_broker_server', 'api_base_url', 'account_login', CONFIGURED_WEB_SESSION_KEY,
  ].map(key => [localStorage.getItem(key), sessionStorage.getItem(key)]),
]);

const captureAuthenticationRoute = (requestRouteGeneration: number) => {
  const scope = getCommittedBrokerAccountSessionScope();
  const nativeRoute = isDesktopBackendTarget() ? getDesktopTcpRoute() : null;
  const passwordServer = getCommittedPasswordServerUrl(scope);
  const passwordRoute = passwordServer && (!nativeRoute?.tcpAddr || nativeRoute.brokerId === scope.brokerId)
    ? captureBrokerPasswordRoute(scope.brokerId, passwordServer) : null;
  const accessToken = getToken();
  const refreshToken = getRefreshToken();
  return Object.freeze({
    scope,
    generation: getCommittedBrokerAccountSessionGeneration(),
    requestRouteGeneration,
    routing: readAuthenticationRouting(),
    accessToken,
    authorization: accessToken ? `Bearer ${accessToken}` : undefined,
    refreshToken,
    tokenExpiresAt: getStoredTokenExpiresAt(),
    nativeRoute,
    nativeTcpTarget: nativeRoute?.tcpAddr || '',
    nativeGeneration: nativeRoute?.generation || '',
    webTcp: Boolean(nativeRoute && hasWebTcpCredentialRoute(nativeRoute)),
    suspended: desktopPipelineSuspended(),
    requestBases: bindRequestBases(nativeRoute, scope.brokerId, accessToken, refreshToken),
    passwordRoute,
  });
};

let publishedAuthenticationRoute: ReturnType<typeof captureAuthenticationRoute> | null = null;
let requestRouteGeneration = 0;
const publishAuthenticationRoute = () => {
  publishedAuthenticationRoute = captureAuthenticationRoute(++requestRouteGeneration);
};

const ownsAuthenticationRoute = (captured: ReturnType<typeof captureAuthenticationRoute> | null | undefined): boolean =>
  Boolean(captured && captured.scope === getCommittedBrokerAccountSessionScope()
    && captured.generation === getCommittedBrokerAccountSessionGeneration()
    && captured.routing === readAuthenticationRouting() && !desktopPipelineSuspended());

// Build query string from params object
const buildQueryString = (params?: QueryParams): string => {
  if (!params || Object.keys(params).length === 0) return '';
  const searchParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      searchParams.append(key, String(value));
    }
  });
  const qs = searchParams.toString();
  return qs ? `?${qs}` : '';
};

export interface ApiRequestContext {
  /** Opaque identity for one backend + broker + authenticated session. */
  readonly key: string;
  readonly backendOrigin: string;
  readonly refreshEndpoint: string;
  readonly refreshToken: string | null;
}

interface RefreshState {
  promise: Promise<string>;
  controller: AbortController;
}

const refreshStates = new Map<string, RefreshState>();
const requestContextFingerprintSeed = Math.floor(Math.random() * 0xffffffff) >>> 0;

const getOpaqueRequestContextFingerprint = (...parts: Array<string | null>): string => {
  let hash = (0x811c9dc5 ^ requestContextFingerprintSeed) >>> 0;
  parts.forEach((part) => {
    const value = part ?? '';
    for (let index = 0; index < value.length; index += 1) {
      hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0;
    }
    hash = Math.imul(hash ^ 0xff, 0x01000193) >>> 0;
  });
  return hash.toString(36);
};

const getHeaderValue = (headers: HeadersInit | undefined, key: string): string | null => {
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(key);
  if (Array.isArray(headers)) {
    const found = headers.find(([name]) => name.toLowerCase() === key.toLowerCase());
    return found?.[1] ?? null;
  }
  return headers[key] ?? headers[key.toLowerCase()] ?? null;
};

const getRequestBearerToken = (request?: RequestInit): string | null => {
  const authHeader = getHeaderValue(request?.headers, 'Authorization');
  const match = authHeader?.match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? null;
};

const isStaleUnauthorized = (request?: RequestInit): boolean => {
  const requestToken = getRequestBearerToken(request);
  const currentToken = getToken();
  return Boolean(requestToken && currentToken && requestToken !== currentToken);
};

const dispatchUnauthorized = (request?: RequestInit): void => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('auth:unauthorized', {
    detail: {
      staleRequest: isStaleUnauthorized(request),
    },
  }));
};

const getAbortReason = (signal: AbortSignal): Error => {
  if (signal.reason instanceof Error) return signal.reason;
  return new DOMException('The operation was aborted', 'AbortError');
};

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw getAbortReason(signal);
};

const awaitWithAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  throwIfAborted(signal);

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(getAbortReason(signal));
    };
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
};

const readResponseJson = <T>(response: Response, signal?: AbortSignal): Promise<T> =>
  awaitWithAbort(response.json() as Promise<T>, signal);

interface CapturedRequest {
  readonly url: string;
  readonly init: RequestInit;
  readonly context: ApiRequestContext | null;
  readonly authRecoveryEnabled: boolean;
  readonly credentialOperation?: ReturnType<typeof credentialOperation>;
  readonly authenticationRoute?: ReturnType<typeof captureAuthenticationRoute> | null;
}

const withBearerToken = (
  request: CapturedRequest,
  token: string,
): CapturedRequest => {
  const headers = new Headers(request.init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return { ...request, init: { ...request.init, headers } };
};

const isRequestContextCurrent = (request: CapturedRequest): boolean => {
  const requestAccessToken = getRequestBearerToken(request.init);
  return Boolean(
    requestAccessToken
    && requestAccessToken === getToken()
    && (request.authenticationRoute == null || ownsAuthenticationRoute(request.authenticationRoute))
    && request.context?.refreshToken
    && request.context.refreshToken === getRefreshToken()
  );
};

const ownsStoredAccountLogin = (login: string): boolean => {
  const storedLogin = localStorage.getItem('account_login') || sessionStorage.getItem('account_login');
  return !storedLogin || storedLogin === login;
};

// Handle HTTP response while retaining the caller's abort lifecycle through
// response parsing, refresh, and any authenticated retry.
const handleResponse = async <T>(
  response: Response,
  originalRequest?: CapturedRequest,
): Promise<T> => {
  const signal = originalRequest?.init.signal ?? undefined;
  throwIfAborted(signal);

  if (!response.ok) {
    const responseUrl = response.url || originalRequest?.url || '';
    if (originalRequest?.credentialOperation) throw await readCredentialOperationError(response, originalRequest.credentialOperation, signal);
    if (isAuthenticationUrl(originalRequest?.url || responseUrl)) throw await readAuthError(response, signal);
    if (response.status === 401) {
      throwIfAborted(signal);
      const refreshToken = originalRequest?.context?.refreshToken ?? null;

      if (isStaleUnauthorized(originalRequest?.init)) {
        throw new ApiError(response.status, 'Stale unauthorized response ignored');
      }

      if (originalRequest && !originalRequest.authRecoveryEnabled) {
        throw new ApiError(response.status, 'Unauthorized');
      }

      const requestLogin = originalRequest?.authenticationRoute?.scope.accountId;
      if (requestLogin && !ownsStoredAccountLogin(requestLogin)) {
        throw new ApiError(response.status, 'The request belongs to a previous account session.');
      }

      if (!originalRequest?.context || !refreshToken || responseUrl.includes('/api/refresh')) {
        throwIfAborted(signal);
        if (!responseUrl.includes('/api/refresh') && originalRequest && typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
          const requestAccessToken = getRequestBearerToken(originalRequest.init);
          const route = originalRequest.authenticationRoute;
          const { accountId: activeLogin, brokerId, serverUrl } = route?.scope || {};
          const passwordRoute = route?.passwordRoute;
          const cachedSession = activeLogin && /^[1-9]\d*$/.test(activeLogin) && Number.isSafeInteger(Number(activeLogin)) && brokerId && serverUrl && requestAccessToken
            && passwordRoute && ownsAuthenticationRoute(route) && requestAccessToken === getToken()
            && (!isDesktopBackendTarget() || getUrlOrigin(passwordRoute.loginEndpoint) === getUrlOrigin(originalRequest.url))
            ? getCachedAccountSession({ brokerId, serverUrl, login: activeLogin })
            : null;
          if (cachedSession && activeLogin && brokerId && serverUrl && route && passwordRoute && supportsSavedLogins()) {
            assertBrokerRequestAllowed(originalRequest.url, true);
            assertBrokerRequestAllowed(passwordRoute.loginEndpoint, true);
            const stillCurrent = (token: string | null) => ownsAuthenticationRoute(route) && getToken() === token
              && ownsStoredAccountLogin(activeLogin)
              && getCommittedPasswordServerUrl(route.scope) === passwordRoute.scope.serverUrl && passwordRoute.isScopeCurrent()
              && hasPersistedSavedAccount(brokerId, serverUrl, activeLogin);
            const reloginKey = JSON.stringify(['relogin', route.generation, passwordRoute.loginEndpoint, route.routing, brokerId, serverUrl, activeLogin, requestAccessToken]);
            let reloginState = refreshStates.get(reloginKey);
            if (!reloginState) {
              const reloginController = new AbortController();
              const reloginTimeoutId = setTimeout(() => reloginController.abort(), 30000);
              const unsubscribeVault = subscribeToSavedLoginRevision(() => reloginController.abort());
              const ownsPasswordRoute = () => !reloginController.signal.aborted && stillCurrent(requestAccessToken);
              const reloginPromise = (async (): Promise<string> => {
                const revision = await readSavedLoginRevision();
                const validateSavedPassword = async () => {
                  if (!ownsPasswordRoute() || await readSavedLoginRevision() !== revision || !ownsPasswordRoute()) {
                    reloginController.abort();
                    throw new ApiError(401, 'The saved login is unavailable for this session.');
                  }
                };
                await migrateLegacyAccountSessionPasswords();
                if (!ownsPasswordRoute()) throw new ApiError(401, 'The broker session changed.');
                const storedCredential = await loadSavedLogin(passwordRoute.scope, activeLogin, ownsPasswordRoute);
                await validateSavedPassword();
                if (!storedCredential?.password || storedCredential.login !== activeLogin || !ownsPasswordRoute()) {
                  throw new ApiError(401, 'The saved login is unavailable for this session.');
                }
                const { loginEndpoint } = passwordRoute;
                assertBrokerRequestAllowed(loginEndpoint, true);
                if (route.nativeGeneration && !nativeCredentialEndpointMatchesPage(loginEndpoint)) {
                  throw new ApiError(401, 'The desktop broker route changed.');
                }
                const webTcpHeaders = route.nativeRoute && webTcpCredentialRouteHeaders(loginEndpoint, route.nativeRoute);
                if (route.webTcp && !webTcpHeaders) throw new ApiError(401, 'The web terminal route changed.');
                const loginResponse = await fetch(loginEndpoint, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    ...desktopLoginRouteHeaders(route.nativeTcpTarget, loginEndpoint),
                    ...webTcpHeaders,
                  },
                  body: JSON.stringify({
                    login: Number(activeLogin),
                    password: storedCredential.password,
                    broker_id: brokerId,
                  }),
                  signal: reloginController.signal,
                  redirect: 'error',
                });
                if (!loginResponse.ok) {
                  throw new Error('Relogin failed');
                }
                const data = await readResponseJson<Record<string, unknown>>(
                  loginResponse,
                  reloginController.signal,
                );
                const nextAccessToken = typeof data.access_token === 'string'
                  ? data.access_token
                  : typeof data.token === 'string'
                    ? data.token
                    : null;
                if (!nextAccessToken) {
                  throw new Error('No access token in relogin response');
                }
                let expiresAt: number | undefined;
                if (data.expires_at) {
                  expiresAt = parseTokenExpiresAt(data.expires_at) ?? undefined;
                } else if (data.expires_in) {
                  const expiresIn = Number(data.expires_in);
                  if (Number.isFinite(expiresIn)) {
                    expiresAt = Date.now() + expiresIn * 1000;
                  }
                }
                if ((data.broker_id && data.broker_id !== brokerId)
                  || (data.account_login != null && String(data.account_login) !== activeLogin)) {
                  throw new ApiError(401, 'The broker session changed during authentication.');
                }
                const nextRefreshToken = typeof data.refresh_token === 'string' ? data.refresh_token : undefined;
                const applied = await runAtSavedLoginRevision(revision, () => {
                  if (!ownsPasswordRoute()) return false;
                  for (const [key, value] of [['auth_token', nextAccessToken], ['refresh_token', nextRefreshToken],
                    ['token_expires_at', expiresAt]] as const) {
                    sessionStorage.removeItem(key);
                    if (value) localStorage.setItem(key, String(value));
                    else localStorage.removeItem(key);
                  }
                  rememberAccountSession({ brokerId, serverUrl, login: activeLogin, expiresAt });
                  dispatchTokenUpdated();
                  return true;
                });
                if (!applied) {
                  reloginController.abort();
                  throw new ApiError(401, 'The broker session changed during authentication.');
                }
                return nextAccessToken;
              })();
              reloginState = { promise: reloginPromise, controller: reloginController };
              refreshStates.set(reloginKey, reloginState);
              void reloginPromise.finally(() => {
                clearTimeout(reloginTimeoutId);
                unsubscribeVault();
                if (refreshStates.get(reloginKey)?.promise === reloginPromise) {
                  refreshStates.delete(reloginKey);
                }
              }).catch(() => undefined);
            }
            try {
              const reloginToken = await awaitWithAbort(reloginState.promise, signal);
              throwIfAborted(signal);
              assertBrokerRequestAllowed(originalRequest.url, true);
              if (!stillCurrent(reloginToken)) {
                throw new ApiError(401, 'The broker session changed during token refresh.');
              }
              const retryRequest = withBearerToken(originalRequest, reloginToken);
              const retryResponse = await fetch(retryRequest.url, retryRequest.init);
              throwIfAborted(signal);
              return handleResponse<T>(retryResponse, {
                ...retryRequest,
                authRecoveryEnabled: false,
              });
            } catch {
              if (signal?.aborted) throw getAbortReason(signal);
            }
          }
        }
        if (!originalRequest || (ownsAuthenticationRoute(originalRequest.authenticationRoute)
          && (!originalRequest.authenticationRoute?.scope.authenticated || Boolean(originalRequest.authenticationRoute.passwordRoute))
          && getRequestBearerToken(originalRequest.init) === getToken())) {
          removeToken();
          dispatchUnauthorized(originalRequest?.init);
        }
        throw new ApiError(response.status, 'Unauthorized / Session Expired');
      }

      const context = originalRequest.context;
      const route = originalRequest.authenticationRoute;
      const authRoute = !isDesktopBackendTarget() ? route?.passwordRoute : null;
      const refreshEndpoint = authRoute
        ? (context.refreshEndpoint.endsWith('/api/refresh')
          ? authRoute.baseUrl.replace(/\/api\/v2$/, '/api/refresh') : `${authRoute.baseUrl}/auth/refresh`)
        : context.refreshEndpoint;
      assertBrokerRequestAllowed(originalRequest.url, true);
      assertBrokerRequestAllowed(refreshEndpoint, true);
      if (authRoute ? !route || getCommittedPasswordServerUrl(route.scope) !== authRoute.scope.serverUrl
        : getUrlOrigin(originalRequest.url) !== getUrlOrigin(refreshEndpoint)
          || (!isDesktopBackendTarget() && route?.scope.authenticated)) {
        throw new ApiError(401, 'The refresh endpoint does not belong to this request.');
      }
      const refreshKey = JSON.stringify(['refresh', refreshEndpoint, refreshToken]);
      let refreshState = refreshStates.get(refreshKey);
      if (!refreshState) {
        const refreshController = new AbortController();
        const refreshTimeoutId = setTimeout(() => refreshController.abort(), 30000);
        const refreshPromise = (async (): Promise<string> => {
          const nativeGeneration = originalRequest.authenticationRoute?.nativeGeneration || '';
          const nativeRoute = originalRequest.authenticationRoute?.nativeRoute;
          const nativeHeaders = desktopCredentialRouteHeaders(refreshEndpoint, nativeGeneration)
            || (nativeRoute && webTcpCredentialRouteHeaders(refreshEndpoint, nativeRoute));
          if (!isRequestContextCurrent(originalRequest)) {
            throw new ApiError(401, 'The broker session changed before token refresh.');
          }
          if ((nativeGeneration || originalRequest.authenticationRoute?.webTcp) && !nativeHeaders) {
            throw new ApiError(401, 'The refresh endpoint does not belong to this request.');
          }
          const refreshResponse = await fetch(refreshEndpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...nativeHeaders },
            body: JSON.stringify({ refresh_token: refreshToken }),
            signal: refreshController.signal,
            redirect: 'error',
          });

          if (!refreshResponse.ok) {
            throw new Error('Refresh failed');
          }

          const data = await readResponseJson<Record<string, unknown>>(
            refreshResponse,
            refreshController.signal,
          );

          const nextAccessToken = typeof data.access_token === 'string'
            ? data.access_token
            : typeof data.token === 'string'
              ? data.token
              : null;
          if (!nextAccessToken) {
            throw new Error('No access token in refresh response');
          }

          if (isRequestContextCurrent(originalRequest)) {
            setToken(nextAccessToken);
            if (typeof data.refresh_token === 'string') {
              setRefreshToken(data.refresh_token);
            }
            if (data.expires_at) {
              const expiresAt = parseTokenExpiresAt(data.expires_at);
              localStorage.setItem('token_expires_at', String(expiresAt || data.expires_at));
            } else if (data.expires_in) {
              const expiresIn = Number(data.expires_in);
              if (Number.isFinite(expiresIn)) {
                localStorage.setItem('token_expires_at', String(Date.now() + expiresIn * 1000));
              }
            }
            dispatchTokenUpdated();
          }
          return nextAccessToken;
        })();
        refreshState = { promise: refreshPromise, controller: refreshController };
        refreshStates.set(refreshKey, refreshState);
        void refreshPromise.finally(() => {
          clearTimeout(refreshTimeoutId);
          if (refreshStates.get(refreshKey)?.promise === refreshPromise) {
            refreshStates.delete(refreshKey);
          }
        }).catch(() => undefined);
      }

      let accessToken: string;
      try {
        accessToken = await awaitWithAbort(refreshState.promise, signal);
      } catch (error) {
        if (signal?.aborted) throw getAbortReason(signal);
        if (error instanceof ApiError && error.message === 'Stale unauthorized response ignored') {
          throw error;
        }
        if (isRequestContextCurrent(originalRequest)) {
          removeToken();
          dispatchUnauthorized(originalRequest.init);
        }
        throw new ApiError(401, 'Session Expired');
      }

      throwIfAborted(signal);
      assertBrokerRequestAllowed(originalRequest.url, true);
      if (getToken() !== accessToken || (originalRequest.authenticationRoute && !ownsAuthenticationRoute(originalRequest.authenticationRoute))) {
        throw new ApiError(401, 'The broker session changed during token refresh.');
      }
      const retryRequest = withBearerToken(originalRequest, accessToken);
      const retryResponse = await fetch(retryRequest.url, retryRequest.init);
      throwIfAborted(signal);
      return handleResponse<T>(retryResponse, {
        ...retryRequest,
        authRecoveryEnabled: false,
      });
    }

    const errorData: Record<string, unknown> =
      await readResponseJson<Record<string, unknown>>(response, signal)
      .catch((error: unknown): Record<string, unknown> => {
        throwIfAborted(signal);
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
        return {};
      });
    const errorMessage = typeof errorData.message === 'string'
      ? errorData.message
      : typeof errorData.error === 'string'
        ? errorData.error
        : `HTTP Error: ${response.status}`;
    throwIfAborted(signal);
    throw new ApiError(
      response.status,
      errorMessage,
      errorData,
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return readResponseJson<T>(response, signal);
};

// Main API client
// Delay utility for retries
const delay = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (!signal) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
  throwIfAborted(signal);

  return new Promise<void>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(getAbortReason(signal));
    };
    const cleanup = () => {
      clearTimeout(timeoutId);
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
};

const RETRY_ATTEMPTS = 3;

// Main API client
export interface ApiRequestOptions extends RequestInit {
  params?: QueryParams;
  headers?: Record<string, string>;
  baseUrl?: string;
  apiKey?: string;
  /** Per-request deadline. Defaults to 30 seconds. */
  timeoutMs?: number;
  /** If true, do NOT attach the stored Bearer token to this request */
  skipAuth?: boolean;
  /** If true, use the provided baseUrl exactly without proxying or replacing its host from localStorage.server_url */
  skipDynamicUrl?: boolean;
  /**
   * Immutable token captured for a scoped request. `undefined` keeps the
   * default dynamic token lookup; `null` explicitly sends no Bearer token.
   */
  authToken?: string | null;
  /** Immutable refresh/session inputs captured with the request. */
  requestContext?: ApiRequestContext;
}

// Use the backend URL directly only in Electron; in the browser, use
// relative paths so requests go through the Vite dev-server proxy and avoid CORS.
const BACKEND_URL = getBackendTarget();

const getBaseUrl = (): string => {
  if (typeof window === 'undefined') return BACKEND_URL;
  if (!isDesktopBackendTarget()) return getBackendTarget();
  // Use URL stored by Login (setBaseUrl) if available
  const stored = localStorage.getItem('api_base_url');
  if (stored) return stored;
  return getBackendTarget();
};

// Set base URL in localStorage
export const setBaseUrl = (url: string): void => {
  if (typeof window === 'undefined') return;
  localStorage.setItem('api_base_url', url);
};

const normalizeEndpoint = (endpoint: string): string =>
  endpoint.startsWith('/') ? endpoint : `/${endpoint}`;

const withApiKey = (headers: Record<string, string> | undefined, apiKey?: string): Record<string, string> | undefined => {
  if (!apiKey) return headers;
  return { ...headers, 'X-API-Key': apiKey };
};

const toRequestInit = (options?: ApiRequestOptions): RequestInit => {
  if (!options) return {};
  const requestInit: ApiRequestOptions = { ...options };
  delete requestInit.params;
  delete requestInit.baseUrl;
  delete requestInit.apiKey;
  delete requestInit.skipAuth;
  delete requestInit.skipDynamicUrl;
  delete requestInit.authToken;
  delete requestInit.requestContext;
  delete requestInit.timeoutMs;
  return requestInit;
};

const buildRequestUrl = (
  baseUrl: string,
  normalizedEndpoint: string,
  options?: ApiRequestOptions
): string => {
  const rawUrl = `${baseUrl}${normalizedEndpoint}${buildQueryString(options?.params)}`;
  return options?.skipDynamicUrl ? rawUrl : getDynamicUrl(rawUrl);
};

const REQUEST_BASE_PROBE_PATH = '/__rtx5_request_base_probe';
const SAFE_BOUND_ENDPOINT = /^\/(?!\/)(?![^?#]*\/(?:\.{1,2})(?=[/?#]|$))(?!\.{1,2}(?=[/?#]|$))[^\\%\r\n\t]*$/;
const PROXY_DOT_SEGMENT = /\/(?:\.|%2e){1,2}(?=\/|$)/i;

const ORDER_ENDPOINTS = ['/orders', '/orders/pending', '/orders/oco', '/positions/close-by',
  '/orders/pending/', '/orders/oco/', '/positions/'] as const;
type OrderEndpoint = typeof ORDER_ENDPOINTS[number];

const orderEndpointPrefix = (method: string, endpoint: string): OrderEndpoint | undefined => {
  if (method === 'POST' && (endpoint === '/orders' || endpoint === '/orders/pending'
    || endpoint === '/orders/oco' || endpoint === '/positions/close-by')) return endpoint;
  const prefix = method === 'DELETE' || method === 'PUT'
    ? endpoint.startsWith('/orders/pending/') ? '/orders/pending/'
      : method === 'DELETE' && endpoint.startsWith('/orders/oco/') ? '/orders/oco/'
      : method === 'PUT' && endpoint.startsWith('/positions/') ? '/positions/' : undefined
    : method === 'POST' && endpoint.startsWith('/positions/') && endpoint.endsWith('/close') ? '/positions/' : undefined;
  if (!prefix) return undefined;
  const end = method === 'POST' ? endpoint.length - '/close'.length : endpoint.length;
  if (end <= prefix.length) return undefined;
  for (let index = prefix.length; index < end; index += 1) {
    const digit = endpoint.charCodeAt(index);
    if (digit < 48 || digit > 57) return undefined;
  }
  return prefix;
};

const bindRequestBase = (base: string, direct: boolean, route: ReturnType<typeof getDesktopTcpRoute> | null) => {
  const sample = direct ? base + REQUEST_BASE_PROBE_PATH : getDynamicUrl(base + REQUEST_BASE_PROBE_PATH);
  if (!sample.endsWith(REQUEST_BASE_PROBE_PATH)) return null;
  try {
    assertBrokerRequestAllowed(sample, true);
  } catch { return null; }
  const headers = route?.generation
    ? desktopCredentialRouteHeaders(sample, route.generation)
    : route && hasWebTcpCredentialRoute(route) ? webTcpCredentialRouteHeaders(sample, route) : undefined;
  if (route && (route.generation || hasWebTcpCredentialRoute(route)) && !headers) return null;
  return { url: sample.slice(0, -REQUEST_BASE_PROBE_PATH.length), headers };
};

const bindRequestBases = (
  route: ReturnType<typeof getDesktopTcpRoute> | null,
  brokerId: string,
  accessToken: string | null,
  refreshToken: string | null,
) => {
  const defaultBase = getBaseUrl();
  const bind = (base: string, direct: boolean) => {
    const binding = bindRequestBase(base, direct, route);
    if (!binding) return null;
    const nativeGeneration = route?.generation || '';
    const context = (endpoint: string) => accessToken && refreshToken
      ? createLegacyRequestContext(binding.url + endpoint, endpoint, accessToken, brokerId, nativeGeneration, refreshToken)
      : null;
    return {
      ...binding,
      orders: Object.fromEntries(ORDER_ENDPOINTS.map(endpoint => [endpoint, binding.url + endpoint])) as Record<OrderEndpoint, string>,
      usesV2: binding.url.includes('/api/v2'),
      v2Context: context('/api/v2/'),
      legacyContext: context('/api/'),
    };
  };
  return {
    defaultBase,
    v2Base: API_V2_BASE_URL,
    defaultDynamic: bind(defaultBase, false),
    defaultDirect: bind(defaultBase, true),
    v2Dynamic: bind(API_V2_BASE_URL, false),
    v2Direct: bind(API_V2_BASE_URL, true),
  };
};

const buildRequestConfig = (
  method: string,
  options: ApiRequestOptions | undefined,
  authorization: string | undefined,
  signal: AbortSignal,
  body?: unknown
): RequestInit => {
  const requestInit = toRequestInit(options);
  const config: RequestInit = {
    ...requestInit,
    method,
    redirect: 'error',
    headers: buildHeaders(
      withApiKey(options?.headers, options?.apiKey),
      authorization,
    ),
    signal,
  };

  if (body !== undefined) {
    config.body = JSON.stringify(body);
  }

  return config;
};

const getUrlOrigin = (url: string): string => {
  try {
    return new URL(url, typeof window === 'undefined' ? 'http://localhost' : window.location.origin).origin;
  } catch {
    return '';
  }
};

const createLegacyRequestContext = (
  url: string,
  normalizedEndpoint: string,
  accessToken: string,
  brokerId: string,
  nativeGeneration: string,
  refreshToken = getRefreshToken(),
): ApiRequestContext | null => {
  if (!refreshToken) return null;
  const backendOrigin = getUrlOrigin(url);
  const usesV2 = normalizedEndpoint.startsWith('/api/v2/') || url.includes('/api/v2/');
  const refreshEndpoint = nativeGeneration
    ? `${backendOrigin}${usesV2 ? '/api/v2/auth/refresh' : '/api/refresh'}`
    : getDynamicUrl(usesV2 ? `${API_V2_BASE_URL}/auth/refresh` : `${getBaseUrl()}/api/refresh`);
  return Object.freeze({
    key: `legacy:${getOpaqueRequestContextFingerprint(backendOrigin, brokerId, accessToken, refreshToken)}`,
    backendOrigin,
    refreshEndpoint,
    refreshToken,
  });
};

if (typeof window !== 'undefined') {
  window.addEventListener('rtx5:broker-routing-changed', publishAuthenticationRoute);
  window.addEventListener('rtx5:native-route-acknowledged', publishAuthenticationRoute);
  window.addEventListener('auth:token-updated', publishAuthenticationRoute);
  publishAuthenticationRoute();
}

const createRequestController = (externalSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} => {
  const controller = new AbortController();
  const relayAbort = () => controller.abort(externalSignal?.reason);

  if (externalSignal?.aborted) {
    relayAbort();
  } else {
    externalSignal?.addEventListener('abort', relayAbort, { once: true });
  }

  return {
    controller,
    cleanup: () => externalSignal?.removeEventListener('abort', relayAbort),
  };
};

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

const resolveRequestTimeoutMs = (value: number | undefined): number => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : DEFAULT_REQUEST_TIMEOUT_MS
);

const requestTimeoutMessage = (timeoutMs: number): string => {
  const seconds = timeoutMs / 1_000;
  return `Request timed out after ${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} seconds`;
};

const createRequestTimeoutError = (timeoutMs: number): DOMException => (
  new DOMException(requestTimeoutMessage(timeoutMs), 'TimeoutError')
);

const isAccountCloseAllEndpoint = (method: string, endpoint: string): boolean => (
  method === 'POST' && /^\/accounts\/[^/]+\/close-all\/?$/i.test(endpoint)
);

const executeRequest = async <T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  endpoint: string,
  options?: ApiRequestOptions,
  body?: unknown,
): Promise<T> => {
  const authenticationRoute = publishedAuthenticationRoute;
  const orderPrefix = orderEndpointPrefix(method, endpoint);
  const normalizedEndpoint = orderPrefix ? endpoint : normalizeEndpoint(endpoint);
  if (orderPrefix || isAccountCloseAllEndpoint(method, normalizedEndpoint)) {
    assertLiveOrdersAllowed(`http-rest:${method}:${normalizedEndpoint}`);
  }
  const isAuthEndpoint = !orderPrefix && AUTH_ENDPOINTS.includes(normalizedEndpoint);
  const operation = orderPrefix || method === 'GET' ? undefined : credentialOperation(normalizedEndpoint);
  const shouldSkipAuth = Boolean(options?.skipAuth || isAuthEndpoint);
  const explicitToken = options?.authToken;
  const implicitToken = authenticationRoute ? authenticationRoute.accessToken : getToken();
  const usesImplicitToken = !shouldSkipAuth && explicitToken === undefined;
  const generatedBearer = shouldSkipAuth ? null : usesImplicitToken ? implicitToken : explicitToken;
  const authorization = generatedBearer
    ? (usesImplicitToken && authenticationRoute ? authenticationRoute.authorization : `Bearer ${generatedBearer}`)
    : undefined;
  const bearer = generatedBearer || (options?.headers ? getRequestBearerToken(options) : null);
  const carriesCredentials = Boolean(bearer || isAuthEndpoint || operation);
  const requestBases = authenticationRoute?.requestBases;
  const baseUrl = options?.baseUrl || requestBases?.defaultBase || getBaseUrl();
  const boundBase = carriesCredentials && requestBases && (orderPrefix || SAFE_BOUND_ENDPOINT.test(normalizedEndpoint))
    ? baseUrl === requestBases.defaultBase
      ? (options?.skipDynamicUrl ? requestBases.defaultDirect : requestBases.defaultDynamic)
      : baseUrl === requestBases.v2Base ? (options?.skipDynamicUrl ? requestBases.v2Direct : requestBases.v2Dynamic) : null
    : null;
  const boundOrder = orderPrefix && boundBase?.orders[orderPrefix];
  const url = boundBase
    ? (boundOrder ? boundOrder + endpoint.slice(orderPrefix!.length) : boundBase.url + normalizedEndpoint)
      + buildQueryString(options?.params)
    : buildRequestUrl(baseUrl, normalizedEndpoint, options);
  if (!boundOrder && (method === 'GET' || method === 'POST')) {
    debugLog(`[API Client] ${method} URL:`, redactUrlForDebugLog(url));
  }
  if (!boundBase) {
    if (carriesCredentials && url.startsWith(DEV_BROKER_API_PROXY_PREFIX)) {
      const path = url.split(/[?#]/, 1)[0].replace(/[\r\n\t]/g, '').replace(/\\/g, '/');
      if (PROXY_DOT_SEGMENT.test(path)) throw new ApiError(401, 'Credentials do not belong to this broker route.');
    }
    if (isAuthEndpoint || operation) assertBrokerRequestAllowed(url, carriesCredentials);
  }
  const { controller, cleanup } = createRequestController(options?.signal);
  const timeoutMs = resolveRequestTimeoutMs(options?.timeoutMs);
  let didTimeOut = false;
  const timeoutId = setTimeout(() => {
    didTimeOut = true;
    controller.abort(createRequestTimeoutError(timeoutMs));
  }, timeoutMs);

  try {
    if (!boundBase && !isAuthEndpoint && !operation) assertBrokerRequestAllowed(url, carriesCredentials);
    const expiresAt = authenticationRoute?.tokenExpiresAt;
    if (usesImplicitToken && implicitToken && (expiresAt ? expiresAt <= Date.now() : !authenticationRoute && isStoredTokenExpired())) {
      removeToken();
      dispatchUnauthorized();
      throw new ApiError(401, 'Session Expired');
    }
    const requestConfig = buildRequestConfig(
      method, options, authorization, controller.signal, body,
    );
    const nativeGeneration = authenticationRoute?.nativeGeneration || '';
    if (!(usesImplicitToken && generatedBearer) && bearer && ((nativeGeneration || authenticationRoute?.webTcp)
      ? bearer !== authenticationRoute?.accessToken : !isDesktopBackendTarget() && bearer !== implicitToken)) {
      throw new ApiError(401, 'Credentials do not belong to the active deployment broker session.');
    }
    const suspended = authenticationRoute?.suspended;
    if (carriesCredentials && (nativeGeneration || suspended)) {
      if (suspended || (!boundBase && !nativeCredentialEndpointMatchesPage(url))) throw new ApiError(401, 'The desktop broker route changed.');
      if (isAuthEndpoint && (normalizedEndpoint.endsWith('/auth/refresh') || normalizedEndpoint === '/api/refresh')) {
        const submitted = (body as { refresh_token?: unknown } | null)?.refresh_token;
        if (!submitted || submitted !== authenticationRoute?.refreshToken) throw new ApiError(401, 'The desktop broker session changed.');
      }
      const headers = requestConfig.headers as Record<string, string>;
      const suppliedGeneration = headers['X-RTX5-Route-Generation'];
      if (suppliedGeneration && suppliedGeneration !== nativeGeneration) throw new ApiError(401, 'The desktop broker route changed.');
      headers['X-RTX5-Route-Generation'] = nativeGeneration;
      if (isAuthEndpoint && (normalizedEndpoint.endsWith('/auth/login') || normalizedEndpoint === '/api/login')) {
        headers['X-RTX5-Expected-TCP'] ??= authenticationRoute?.nativeTcpTarget || '';
      }
    } else if (carriesCredentials && authenticationRoute?.webTcp && authenticationRoute.nativeRoute) {
      const binding = boundBase?.headers ?? webTcpCredentialRouteHeaders(url, authenticationRoute.nativeRoute);
      if (!binding) throw new ApiError(401, 'Credentials do not belong to this web terminal route.');
      Object.assign(requestConfig.headers as Record<string, string>, binding);
    }
    const requestContext = !bearer || options?.authToken === null
      ? null
      : options?.requestContext
        ?? (boundBase && bearer === implicitToken
          ? (boundBase.usesV2 || normalizedEndpoint.startsWith('/api/v2/') ? boundBase.v2Context : boundBase.legacyContext)
          : createLegacyRequestContext(url, normalizedEndpoint, bearer, authenticationRoute?.scope.brokerId || '', nativeGeneration));
    if (boundOrder && authenticationRoute?.requestRouteGeneration !== requestRouteGeneration) {
      throw new ApiError(401, 'The broker route changed before this order was sent.');
    }
    const response = await fetch(url, requestConfig);
    return await handleResponse<T>(response, {
      url,
      init: requestConfig,
      context: requestContext,
      authenticationRoute: bearer ? authenticationRoute : null,
      credentialOperation: operation,
      authRecoveryEnabled: !shouldSkipAuth && options?.authToken !== null,
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (didTimeOut) {
      throw new ApiError(0, requestTimeoutMessage(timeoutMs));
    }
    throw new ApiError(0, operation === 'registration' ? 'Unable to create the demo account. Please try again.'
      : operation === 'master-password' || operation === 'investor-password' ? 'Unable to change the password.'
      : isAuthEndpoint ? 'Authentication request failed.'
      : error instanceof Error ? error.message : 'Network error');
  } finally {
    clearTimeout(timeoutId);
    cleanup();
  }
};

export const apiClient = {
  // GET request
  get: <T>(endpoint: string, options?: ApiRequestOptions): Promise<T> =>
    executeRequest<T>('GET', endpoint, options),

  // POST request
  post: <T>(endpoint: string, body: unknown, options?: ApiRequestOptions): Promise<T> =>
    executeRequest<T>('POST', endpoint, options, body),

  // PUT request
  put: <T>(endpoint: string, body: unknown, options?: ApiRequestOptions): Promise<T> =>
    executeRequest<T>('PUT', endpoint, options, body),

  // PATCH request
  patch: <T>(endpoint: string, body: unknown, options?: ApiRequestOptions): Promise<T> =>
    executeRequest<T>('PATCH', endpoint, options, body),

  // DELETE request
  delete: <T>(endpoint: string, options?: ApiRequestOptions, body?: unknown): Promise<T> =>
    executeRequest<T>('DELETE', endpoint, options, body),

  // Request with retry logic
  requestWithRetry: async <T>(
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    endpoint: string,
    body?: unknown,
    options?: ApiRequestOptions
  ): Promise<T> => {
    let lastError: ApiError | Error | undefined;

    for (let attempt = 0; attempt < RETRY_ATTEMPTS; attempt++) {
      throwIfAborted(options?.signal);
      try {
        switch (method) {
          case 'get':
            return await apiClient.get<T>(endpoint, options);
          case 'post':
            return await apiClient.post<T>(endpoint, body, options);
          case 'put':
            return await apiClient.put<T>(endpoint, body, options);
          case 'patch':
            return await apiClient.patch<T>(endpoint, body, options);
          case 'delete':
            return await apiClient.delete<T>(endpoint, options);
        }
      } catch (error) {
        lastError = error as Error;
        throwIfAborted(options?.signal);

        // Don't retry on 401 or 403
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          throw error;
        }

        // Don't retry on the last attempt
        if (attempt < RETRY_ATTEMPTS - 1) {
          await delay(1000 * Math.pow(2, attempt), options?.signal); // Exponential backoff
        }
      }
    }
    throw lastError instanceof ApiError ? lastError : new ApiError(0, lastError?.message || 'Request failed');
  },
};

export default apiClient;
