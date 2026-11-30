/**
 * High-Performance BrokerAPI Client Singleton
 * Enforces dynamic broker server routing, proactive token refreshes (<60s expiry),
 * coalesced requests, reactive 401 retries, and custom trading error mappings.
 */

import { useAppStore } from '../store/useAppStore';
import { normalizeBrokerServerUrl, normalizeServerUrl, toLocalDevProxyUrl } from '../config/api';
import { getBackendTarget, isDesktopBackendTarget, normalizeBrokerInfoForTarget } from '../config/backendTarget.js';
import { getAccessToken, getCommittedBrokerAccountSessionGeneration, getRefreshToken } from '../services/brokerSession';
import { desktopCredentialRouteHeaders, desktopPipelineSuspended, getDesktopTcpRoute, hasWebTcpCredentialRoute, webTcpCredentialRouteHeaders } from '../services/desktopBrokerRouting';
import { assertBrokerRequestAllowed } from './brokerRequestGuard';

type DynamicBrokerTarget = {
  backend_url?: string;
  market_api_url?: string;
  server_url?: string;
  ws_url?: string;
  feed_url?: string;
};

type BrokerQueryParams = object;

export interface BrokerApiRequestOptions extends RequestInit {
  params?: BrokerQueryParams;
  skipAuth?: boolean;
}

export class BrokerApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public data?: unknown
  ) {
    super(message);
    this.name = 'BrokerApiError';
  }
}

// Maps server-side error keys to customer-friendly messages
export function mapBrokerError(errorStrOrCode: string): string {
  const code = String(errorStrOrCode || '').toUpperCase().trim();
  switch (code) {
    case 'UNAUTHORIZED':
      return 'Session expired or invalid credentials. Please log in again.';
    case 'BROKER_INACTIVE':
    case 'BROKER_OFFLINE':
      return 'The selected broker server is currently offline. Please try again later.';
    case 'BINARY_TCP_UNAVAILABLE':
    case 'BINARY_TRANSPORT_UNREACHABLE':
    case 'BINARY_TUNNEL_UNAVAILABLE':
    case 'GATEWAY_UNAVAILABLE':
    case 'SERVICE_UNAVAILABLE':
    case 'BAD_GATEWAY':
      return 'Trading backend server is currently unreachable. Please check your connection and try again.';
    case 'BINARY_TCP_TIMEOUT':
    case 'GATEWAY_TIMEOUT':
      return 'Trading backend server timed out before confirming the order.';
    case 'LICENSE_EXPIRED':
      return 'Your license has expired. Please renew your trading license to proceed.';
    case 'INSUFFICIENT_MARGIN':
    case 'MARGIN_INSUFFICIENT':
    case 'FREE_MARGIN_INSUFFICIENT':
      return 'Insufficient margin. You do not have enough funds to open this position.';
    case 'INSUFFICIENT_FUNDS':
    case 'INSUFFICIENT_BALANCE':
    case 'ACCOUNT_BALANCE_INSUFFICIENT':
    case 'NO_MONEY':
    case 'NOT_ENOUGH_MONEY':
      return 'Insufficient account balance or free margin to place this order.';
    case 'ZERO_BALANCE':
      return 'Account balance is zero. Please fund your account before placing an order.';
    case 'ROUTE_NOT_FOUND':
    case 'ROUTING_ERROR':
    case 'NO_ROUTE':
      return 'Order routing failed — no execution route is available for this symbol.';
    case 'SYMBOL_NOT_FOUND':
      return 'This symbol was not found on the trading server.';
    case 'NO_LIQUIDITY':
      return 'Insufficient market liquidity to fill this order right now.';
    case 'MARKET_CLOSED':
      return 'Trading is disabled. The market is currently closed for this symbol.';
    case 'TRADE_DISABLED':
    case 'SYMBOL_DISABLED':
      return 'Trading is disabled for this symbol on the current account.';
    case 'CLOSE_ONLY':
      return 'This symbol is set to Close-Only mode — new positions cannot be opened.';
    case 'OFF_QUOTES':
    case 'NO_PRICE_AVAILABLE':
      return 'No live quote is available for this symbol right now.';
    case 'QUOTE_STALE':
    case 'STALE_QUOTE':
    case 'SYMBOL_STALE':
      return 'Live market quote is stale — waiting for a fresh price tick.';
    case 'INVALID_SL_TP':
    case 'INVALID_STOPS':
      return 'Invalid Stop Loss or Take Profit levels. Please check your price offsets.';
    default:
      return errorStrOrCode || 'An unexpected trading error occurred.';
  }
}

const parseTokenExpiryMs = (expiresAt: unknown): number | null => {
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

export class BrokerAPI {
  private refreshPromise: Promise<string> | null = null;
  private refreshSessionKey: string | null = null;
  private refreshAttempt: object | null = null;

  private getSessionKey(): string {
    return JSON.stringify([
      this.getBaseUrl(),
      getCommittedBrokerAccountSessionGeneration(),
      getDesktopTcpRoute().generation,
      useAppStore.getState().accountId,
      getAccessToken(),
      getRefreshToken(),
    ]);
  }

  private sessionChangedError(): BrokerApiError {
    return new BrokerApiError(401, 'SESSION_CHANGED', 'The account session changed during the request.');
  }

  // Resolve base server URL from localStorage dynamically
  private getBaseUrl(): string {
    const targetBroker = normalizeBrokerInfoForTarget({
      backend_url: localStorage.getItem('backend_url') || '',
      market_api_url: localStorage.getItem('market_api_url') || '',
      server_url: localStorage.getItem('server_url') || localStorage.getItem('rtx_broker_server') || '',
      ws_url: localStorage.getItem('ws_url') || '',
      feed_url: localStorage.getItem('feed_url') || '',
    }) as DynamicBrokerTarget;
    if (targetBroker.server_url) {
      const normalized = isDesktopBackendTarget()
        ? normalizeBrokerServerUrl(targetBroker.server_url)
        : normalizeServerUrl(targetBroker.server_url);
      return toLocalDevProxyUrl(normalized);
    }

    const fallback = (isDesktopBackendTarget() ? localStorage.getItem('api_base_url') : '')
      || getBackendTarget();

    return toLocalDevProxyUrl(normalizeServerUrl(fallback));
  }

  // Prepend base URL to relative endpoints, append query params
  private buildUrl(endpoint: string, params?: BrokerQueryParams): string {
    const base = this.getBaseUrl();
    const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    
    let url = `${base}${cleanEndpoint}`;
    if (params && Object.keys(params).length > 0) {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          qs.append(key, String(value));
        }
      });
      const str = qs.toString();
      if (str) {
        url += `?${str}`;
      }
    }
    return url;
  }

  // Check if JWT token is expiring within 60s and refresh proactively
  public async checkAndProactiveRefresh(): Promise<string | null> {
    if (typeof window === 'undefined') return null;

    const expiresAtStr = localStorage.getItem('token_expires_at') || sessionStorage.getItem('token_expires_at');
    const refreshToken = getRefreshToken();
    const accessToken = getAccessToken();

    if (!expiresAtStr || !refreshToken || !accessToken) {
      return accessToken;
    }

    const expiresAtMs = parseTokenExpiryMs(expiresAtStr);
    if (!expiresAtMs) return accessToken;

    const timeRemaining = expiresAtMs - Date.now();
    if (timeRemaining <= 0) {
      this.forceLogout('token_expired');
      throw new Error('Session expired. Please log in again.');
    }

    if (timeRemaining < 60 * 1000) {
      console.log(`[BrokerAPI] Proactive token refresh triggered. Time remaining: ${Math.round(timeRemaining / 1000)}s`);
      return this.coalesceRefresh(refreshToken);
    }

    return accessToken;
  }

  /**
   * Renews the token ahead of expiry (timer-driven, see proactiveTokenRefresh).
   * Same refresh flow and propagation as the 60 s check, but a failure does NOT
   * log the user out: the token is still valid and the caller retries.
   */
  public refreshTokenAhead(): Promise<string | null> {
    if (typeof window === 'undefined') return Promise.resolve(null);
    const refreshToken = getRefreshToken();
    const accessToken = getAccessToken();
    if (!refreshToken || !accessToken) return Promise.resolve(accessToken);
    return this.coalesceRefresh(refreshToken, false);
  }

  // Coalesce concurrent refresh triggers into a single shared Promise
  private coalesceRefresh(refreshToken: string, logoutOnFailure = true): Promise<string> {
    const sessionKey = this.getSessionKey();
    const route = getDesktopTcpRoute();
    if (this.refreshPromise && this.refreshSessionKey === sessionKey) {
      return this.refreshPromise;
    }

    const attempt = {};
    this.refreshAttempt = attempt;
    const refreshPromise: Promise<string> = (async () => {
      try {
        const url = `${this.getBaseUrl()}/api/v2/auth/refresh`;
        assertBrokerRequestAllowed(url, true);
        const routeHeaders = desktopCredentialRouteHeaders(url, route.generation) || webTcpCredentialRouteHeaders(url, route);
        if (desktopPipelineSuspended() || ((route.generation || hasWebTcpCredentialRoute(route)) && !routeHeaders)
          || refreshToken !== getRefreshToken()) {
          throw this.sessionChangedError();
        }
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...routeHeaders },
          body: JSON.stringify({ refresh_token: refreshToken }),
          redirect: 'error',
        });

        if (!response.ok) {
          throw new Error(`Refresh request failed with HTTP ${response.status}`);
        }

        const data = await response.json();
        // Logout and account/broker changes invalidate the old refresh even
        // when its HTTP response succeeds after the user has already moved on.
        if (this.getSessionKey() !== sessionKey) throw this.sessionChangedError();
        const nextToken = data.access_token || data.token;
        if (!nextToken) {
          throw new Error('Refresh response did not return an access token');
        }

        // Store tokens securely
        localStorage.setItem('auth_token', nextToken);
        if (data.refresh_token) {
          localStorage.setItem('refresh_token', data.refresh_token);
        }
        const nextExpiresAt = parseTokenExpiryMs(data.expires_at) ||
          (data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : null);
        if (nextExpiresAt) {
          localStorage.setItem('token_expires_at', String(nextExpiresAt));
        }

        // Update global Zustand store
        useAppStore.getState().setAuthTokens(nextToken, data.refresh_token, nextExpiresAt || undefined);

        console.log('[BrokerAPI] Proactive token refresh succeeded');
        return nextToken;
      } catch (err) {
        if (this.getSessionKey() !== sessionKey) throw this.sessionChangedError();
        if (err instanceof BrokerApiError && err.code === 'SESSION_CHANGED') throw err;
        if (logoutOnFailure) {
          console.error('[BrokerAPI] Token refresh failed. Logging out.');
          this.forceLogout('refresh_failed');
        } else {
          console.warn('[BrokerAPI] Proactive token refresh failed; will retry.');
        }
        throw err;
      } finally {
        if (this.refreshAttempt === attempt) {
          this.refreshPromise = null;
          this.refreshSessionKey = null;
          this.refreshAttempt = null;
        }
      }
    })();

    this.refreshSessionKey = sessionKey;
    this.refreshPromise = refreshPromise;
    return refreshPromise;
  }

  private forceLogout(reason = 'session_expired') {
    useAppStore.getState().logout();
    window.dispatchEvent(new CustomEvent('auth:unauthorized', { detail: { reason } }));
  }

  // Handle Response Parsing & Error Code Mapping
  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      let errCode = 'HTTP_ERROR';
      let errMsg = `HTTP Error: ${response.status}`;
      let errData: unknown = null;

      try {
        errData = await response.json();
        if (errData && typeof errData === 'object') {
          const record = errData as { error?: unknown; code?: unknown; message?: unknown };
          errCode = String(record.error || record.code || errCode);
          errMsg = String(record.message || record.error || errMsg);
        }
      } catch {
        // Fallback for non-JSON or blank responses
      }

      const friendlyMessage = mapBrokerError(errCode || errMsg);
      throw new BrokerApiError(response.status, errCode, friendlyMessage, errData);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return response.json() as Promise<T>;
  }

  // Execute Core HTTP Fetch
  private async executeFetch(
    url: string,
    options: RequestInit,
    skipAuth: boolean,
    isCurrent: () => boolean,
  ): Promise<Response> {
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }

    if (!skipAuth) {
      // 1. Proactive Refresh Check
      const activeToken = await this.checkAndProactiveRefresh();
      if (!isCurrent()) throw this.sessionChangedError();
      if (activeToken) {
        headers.set('Authorization', `Bearer ${activeToken}`);
      }
    }

    const mergedOptions: RequestInit = {
      ...options,
      headers,
      redirect: 'error',
    };
    const hasBearer = headers.has('Authorization');
    assertBrokerRequestAllowed(url, hasBearer);
    if (hasBearer) {
      const route = getDesktopTcpRoute();
      const webTcp = hasWebTcpCredentialRoute(route);
      const routeHeaders = desktopCredentialRouteHeaders(url, route.generation) || webTcpCredentialRouteHeaders(url, route);
      if (desktopPipelineSuspended() || ((route.generation || webTcp) && !routeHeaders)
        || ((route.generation || webTcp || !isDesktopBackendTarget()) && headers.get('Authorization') !== `Bearer ${getAccessToken()}`)) {
        throw this.sessionChangedError();
      }
      for (const [key, value] of Object.entries(routeHeaders || {})) headers.set(key, value);
    }

    return fetch(url, mergedOptions);
  }

  // Master Request pipeline with dynamic base, proactive refresh, and reactive 401 retry
  public async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
    endpoint: string,
    body?: unknown,
    options?: BrokerApiRequestOptions
  ): Promise<T> {
    const url = this.buildUrl(endpoint, options?.params);
    const skipAuth = options?.skipAuth ?? false;
    const nativeRoute = getDesktopTcpRoute();
    const generation = getCommittedBrokerAccountSessionGeneration();
    const base = this.getBaseUrl();
    const isCurrent = () => nativeRoute === getDesktopTcpRoute() && generation === getCommittedBrokerAccountSessionGeneration()
      && base === this.getBaseUrl() && !desktopPipelineSuspended();

    const requestInit: RequestInit = {
      method,
      ...options,
    };
    if (body !== undefined) {
      requestInit.body = body instanceof FormData ? body : JSON.stringify(body);
    }

    try {
      let response = await this.executeFetch(url, requestInit, skipAuth, isCurrent);

      // Reactive 401 Handling & Retry Exactly Once
      if (response.status === 401 && !skipAuth) {
        if (!isCurrent()) throw this.sessionChangedError();
        console.warn(`[BrokerAPI] 401 Unauthorized received on ${endpoint}. Attempting reactive refresh...`);
        const refreshToken = getRefreshToken();
        if (refreshToken) {
          try {
            await this.coalesceRefresh(refreshToken);
            // Retry the original request
            response = await this.executeFetch(url, requestInit, skipAuth, isCurrent);
          } catch (refreshErr) {
            if (refreshErr instanceof BrokerApiError && refreshErr.code === 'SESSION_CHANGED') throw refreshErr;
            console.error('[BrokerAPI] Reactive refresh failed, throwing 401 error.', refreshErr);
            this.forceLogout();
            throw new BrokerApiError(401, 'UNAUTHORIZED', mapBrokerError('UNAUTHORIZED'));
          }
        } else {
          this.forceLogout();
          throw new BrokerApiError(401, 'UNAUTHORIZED', mapBrokerError('UNAUTHORIZED'));
        }
      }

      return await this.handleResponse<T>(response);
    } catch (err) {
      if (err instanceof BrokerApiError) throw err;
      const message = err instanceof Error ? err.message : 'Network communication failure';
      throw new BrokerApiError(0, 'NETWORK_ERROR', message);
    }
  }

  public get<T>(endpoint: string, options?: BrokerApiRequestOptions): Promise<T> {
    return this.request<T>('GET', endpoint, undefined, options);
  }

  public post<T>(endpoint: string, body?: unknown, options?: BrokerApiRequestOptions): Promise<T> {
    return this.request<T>('POST', endpoint, body, options);
  }

  public put<T>(endpoint: string, body?: unknown, options?: BrokerApiRequestOptions): Promise<T> {
    return this.request<T>('PUT', endpoint, body, options);
  }

  public delete<T>(endpoint: string, options?: BrokerApiRequestOptions): Promise<T> {
    return this.request<T>('DELETE', endpoint, undefined, options);
  }
}

export const brokerApi = new BrokerAPI();
export default brokerApi;
